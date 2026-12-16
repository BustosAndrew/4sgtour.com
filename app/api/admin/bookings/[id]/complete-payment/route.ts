import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createServiceClient } from '@/lib/supabase/service'
import { getUserType } from '@/lib/supabase/get-user-type'
import { stripe } from '@/lib/stripe'
import { closePaymentAttempt } from '@/lib/card-payment-server'
import { paymentLinkSessionKey } from '@/lib/payment-link-server'
import {
  mayHaveMissedCardFee,
  PAYMENT_COLUMNS,
  paymentStage,
  readExtraCharges,
  toAdminPayment,
  type ExtraCharge,
  type MissedCardFee,
} from '@/lib/admin-payments'
import { findMissedCardFee, missedFeeReason } from '@/lib/extra-charge'
import { readBalanceLink } from '@/lib/balance-link'
import { bookingTripTotal } from '@/lib/cancellation-policy'
import { OUTSIDE_PAYMENT_METHOD_MAX, type OutsidePayment } from '@/lib/outside-payment'
import {
  sendOutsideBalanceConfirmation,
  sendOutsidePaymentConfirmation,
} from '@/lib/stripe-webhook-handlers'

/**
 * POST /api/admin/bookings/[id]/complete-payment — admin only.
 * Body: { confirmTotalCents, method?, includeMissedFee?, notifyCustomer? }
 *
 * Completes a payment the customer made some other way (a wire, cash, a
 * check…). Nothing is charged; the admin vouches for it, and it always means
 * everything still owed was paid:
 *
 *  - A 'pending' row: the WHOLE trip price, even if the checkout was for a
 *    deposit. The booking is confirmed with no balance left.
 *  - A booking with its deposit paid: the remaining balance, plus (with
 *    includeMissedFee) a card fee an earlier payment missed.
 *
 * Whatever the customer could still pay online is closed in Stripe first, so
 * they can't pay twice — refused if Stripe says it was in fact paid.
 * confirmTotalCents is the amount the admin saw; refused if it has changed.
 */

const refuse = (error: string, status = 409) => NextResponse.json({ error }, { status })
const toCents = (amount: number) => Math.round(amount * 100)

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return refuse('Unauthorized', 401)
  if ((await getUserType()) !== 'admin') return refuse('Forbidden', 403)

  const body = await request.json().catch(() => ({}))
  const method =
    typeof body?.method === 'string'
      ? body.method.replace(/\s+/g, ' ').trim().slice(0, OUTSIDE_PAYMENT_METHOD_MAX) || null
      : null
  const notifyCustomer = body?.notifyCustomer === true
  const includeMissedFee = body?.includeMissedFee === true

  const service = createServiceClient()
  const { data: row, error: readError } = await service
    .from('stripe_bookings')
    .select('*')
    .eq('id', id)
    .maybeSingle()
  if (readError) {
    console.error('[admin-payments] Error reading booking:', readError)
    return refuse('Failed to load payment', 500)
  }
  if (!row) return refuse('Payment not found', 404)

  const pending = row.status === 'pending'
  const balanceDue =
    ['confirmed', 'completed'].includes(row.status) && paymentStage(row) === 'balance_due'
  if (!pending && !balanceDue) {
    return refuse('Nothing is waiting to be paid on this booking. Refresh to see its current state.')
  }

  const amountCents = toCents(pending ? bookingTripTotal(row) : Number(row.remaining_balance) || 0)
  if (amountCents <= 0) {
    return refuse('This booking has no trip price recorded, so it can’t be marked as paid in full.')
  }
  let missed: MissedCardFee | null = null
  if (balanceDue && mayHaveMissedCardFee(row)) {
    try {
      const found = await findMissedCardFee(stripe, row)
      if (found.shortfallCents > 0) missed = found
    } catch (error) {
      console.error(`[admin-payments] Could not check the card fee of ${id}:`, error)
      return refuse('Stripe could not be reached. Nothing was changed; please try again.', 502)
    }
  }
  const missedFeeCents = missed && includeMissedFee ? missed.shortfallCents : 0
  if (Number(body?.confirmTotalCents) !== amountCents + missedFeeCents) {
    return refuse('The amount changed since you opened this. Refresh and check it before completing.')
  }

  // 1. Close what could still be paid online: the checkout / SMS link of a
  // pending row, or the last payment started from a balance payment link.
  const attemptId: string | null = pending
    ? row.stripe_checkout_session_id
    : readBalanceLink(row.booking_details)?.attemptId || null
  try {
    if ((await closePaymentAttempt(stripe, attemptId)) === 'paid') {
      return refuse(
        pending
          ? 'Stripe says the customer already paid this online (or a bank payment is clearing), so it wasn’t marked as paid another way. Refresh: it will show as paid, or offer Record payment.'
          : 'Stripe says the customer already paid this balance online (or a bank payment is clearing), so it wasn’t marked as paid another way. Refresh to see it.',
      )
    }
  } catch (error) {
    console.error('[admin-payments] Could not close the payment in Stripe:', error)
    return refuse('Stripe could not close the open checkout. Nothing was changed; please try again.', 502)
  }

  // 2. Record it. Each update only matches the state read above, so a
  // payment that arrived (or was started) in between is never overwritten.
  const now = new Date().toISOString()
  const amount = amountCents / 100
  const paidOutside: OutsidePayment = {
    part: pending ? 'full' : 'balance',
    at: now,
    by: user.id,
    amount,
    method,
  }
  const { stripe_session_completed_at: _flag, ...details } =
    (row.booking_details as Record<string, unknown>) || {}

  let update
  if (pending) {
    update = service
      .from('stripe_bookings')
      .update({
        status: 'confirmed',
        // No Stripe payment behind it: no method, no fee, nothing refundable.
        payment_method: null,
        deposit_amount: amount,
        deposit_percentage: 100,
        processing_fee: 0,
        total_paid: amount,
        remaining_balance: 0,
        remaining_balance_charged: true,
        auto_charge_date: null,
        remainder_due_date: null,
        booking_details: { ...details, paid_outside: paidOutside },
        updated_at: now,
      })
      .eq('id', id)
      .eq('status', 'pending')
    // The customer pressing Pay on the link points the row at a new attempt.
    update = attemptId
      ? update.eq('stripe_checkout_session_id', attemptId)
      : update.is('stripe_checkout_session_id', null)
  } else {
    // A missed card fee is kept apart, as when Charge now collects one: it
    // is not part of the trip price.
    const fee: ExtraCharge | null =
      missed && missedFeeCents > 0
        ? {
            paymentIntentId: `outside_${id}`,
            amountCents: missedFeeCents,
            feeCents: 0,
            totalCents: missedFeeCents,
            reason: missedFeeReason(missed),
            status: 'succeeded',
            chargedAt: now,
            chargedBy: user.id,
            methodLabel: method || 'Paid outside the site',
            kind: 'missed_card_fee',
          }
        : null
    update = service
      .from('stripe_bookings')
      .update({
        remaining_balance_charged: true,
        remaining_balance_charged_at: now,
        total_paid: (toCents(Number(row.total_paid) || 0) + amountCents) / 100,
        auto_charge_date: null,
        last_charge_error: null,
        booking_details: {
          ...details,
          paid_outside: paidOutside,
          ...(fee ? { extra_charges: [...readExtraCharges(details), fee] } : {}),
        },
        updated_at: now,
      })
      .eq('id', id)
      .eq('status', row.status)
      .eq('remaining_balance', row.remaining_balance)
      .not('remaining_balance_charged', 'is', true)
      .is('remaining_balance_payment_intent_id', null)
  }
  const { data: updated, error: updateError } = await update.select(PAYMENT_COLUMNS)
  if (updateError) {
    console.error('[admin-payments] Error completing payment:', updateError)
    return refuse('Failed to complete the payment', 500)
  }
  if (!updated || updated.length === 0) {
    return refuse(
      'This payment changed while completing it — the customer may be paying online right now. Refresh to see its current state.',
    )
  }

  // 3. The inquiry an SMS link wrote beside the booking (same attempt id), or
  // a custom package's own, as the webhook does when a payment arrives.
  if (pending) {
    const inquiryUpdate = service
      .from('inquiries')
      .update({ status: 'converted', updated_at: now })
    const { error: inquiryError } = await (row.inquiry_id
      ? inquiryUpdate.eq('id', row.inquiry_id)
      : inquiryUpdate.in(
          'stripe_session_id',
          [attemptId, paymentLinkSessionKey(id)].filter((key): key is string => !!key),
        ))
    if (inquiryError) {
      console.error('[admin-payments] Error updating inquiry status:', inquiryError)
    }
  }

  console.log(
    `[admin-payments] ${paidOutside.part} payment of ${id} completed by ${user.id}: $${((amountCents + missedFeeCents) / 100).toFixed(2)} paid outside Stripe`,
  )

  // 4. The payment is recorded whatever happens to the emails.
  let notified = false
  if (notifyCustomer) {
    try {
      if (pending) await sendOutsidePaymentConfirmation(row, paidOutside)
      else await sendOutsideBalanceConfirmation(row, paidOutside, missedFeeCents / 100)
      notified = true
    } catch (error) {
      console.error('[admin-payments] Could not send the confirmation:', error)
    }
  }

  const payment = toAdminPayment(updated[0])
  // A missed card fee the payment didn't cover is still owed.
  if (missed && missedFeeCents === 0) payment.missedCardFee = missed
  return NextResponse.json({ success: true, notified, payment })
}
