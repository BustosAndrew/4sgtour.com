import { NextResponse } from 'next/server'
import { requireAdminApi } from '@/lib/require-admin-api'
import { createServiceClient } from '@/lib/supabase/service'
import { PAYMENT_COLUMNS, paymentStage, toAdminPayment } from '@/lib/admin-payments'
import {
  balanceChargeDay,
  chargeRemainingBalance,
  createBalanceChargeStripe,
  quoteBalanceCharge,
} from '@/lib/balance-charge'
import { chargeExtra, missedFeeReason } from '@/lib/extra-charge'

/**
 * Admin → Payments → "Charge now": charge the whole remaining balance of a
 * booking to the payment method saved with its deposit, today, instead of
 * waiting for its charge date. Admin only.
 *
 *  GET  → { quote }  what it would charge: the balance plus the booking's
 *         credit card fee if the saved method is a credit card (none for
 *         debit, prepaid or bank), plus any card fee an earlier payment
 *         should have carried but didn't (findMissedCardFee). Nothing is
 *         charged.
 *  POST { confirmTotalCents } → charges only if the total still matches the
 *         quote the admin confirmed; otherwise 409 { code: 'quote_changed',
 *         quote } with the new figure.
 *
 * A booking paid in full can still owe a missed card fee: then the charge
 * is that fee alone, made with chargeExtra() (recorded as an extra charge of
 * kind 'missed_card_fee', one idempotency key per booking per day) so the
 * balance's own records are left as they are.
 *
 * The charge is the cron's own (lib/balance-charge.ts): same request, same
 * per-booking-per-day idempotency key, so it can't double-charge a booking the
 * 08:00 run is billing at the same moment. A card charge is recorded at once
 * and the customer emailed; a bank debit is recorded as clearing and settled
 * by the webhook, as the cron's are. A decline is recorded as the last charge
 * error and shown to the admin; the charge date and the cron's retry count
 * are left as they were.
 */

type Params = { params: Promise<{ id: string }> }

const stripe = createBalanceChargeStripe()

async function loadChargeable(id: string) {
  const service = createServiceClient()
  const { data: row, error } = await service
    .from('stripe_bookings')
    .select(PAYMENT_COLUMNS)
    .eq('id', id)
    .maybeSingle()
  if (error) {
    console.error('[admin-payments] Error reading booking:', error)
    return { error: NextResponse.json({ error: 'Failed to load booking' }, { status: 500 }) }
  }
  if (!row) {
    return { error: NextResponse.json({ error: 'Booking not found' }, { status: 404 }) }
  }

  const booking = row as any
  const refuse = (message: string, status = 409) => ({
    error: NextResponse.json({ error: message }, { status }),
  })
  if (!['confirmed', 'completed'].includes(booking.status)) {
    return refuse('Only a booking with a paid deposit has a balance to charge.')
  }
  const stage = paymentStage(booking)
  if (stage === 'balance_clearing') {
    return refuse('A bank payment for the balance is already clearing.')
  }
  if (stage !== 'balance_due' && stage !== 'paid_in_full') {
    return refuse('Nothing is left to pay on this booking.')
  }
  if (!booking.stripe_customer_id || !booking.stripe_payment_method_id) {
    return refuse(
      'No card or bank account was saved with the deposit, so there is nothing to charge. Set a due date instead.',
    )
  }
  return { service, booking }
}

export async function GET(_request: Request, { params }: Params) {
  const auth = await requireAdminApi()
  if ('error' in auth) return auth.error
  const { id } = await params

  const loaded = await loadChargeable(id)
  if ('error' in loaded) return loaded.error

  try {
    const quote = await quoteBalanceCharge(stripe, loaded.booking, {
      checkMissedFee: true,
      includeMissedFee: true,
    })
    if (quote.totalCents <= 0) {
      return NextResponse.json({ error: 'Nothing is left to pay on this booking.' }, { status: 409 })
    }
    return NextResponse.json({ quote })
  } catch (error: any) {
    console.error(`[admin-payments] Could not quote balance charge for ${id}:`, error)
    return NextResponse.json(
      { error: 'Could not read the saved payment method from Stripe.' },
      { status: 502 },
    )
  }
}

export async function POST(request: Request, { params }: Params) {
  const auth = await requireAdminApi()
  if ('error' in auth) return auth.error
  const { id } = await params

  const body = await request.json().catch(() => null)
  const confirmTotalCents = Number(body?.confirmTotalCents)
  if (!Number.isInteger(confirmTotalCents) || confirmTotalCents <= 0) {
    return NextResponse.json({ error: 'Confirm the amount to charge.' }, { status: 400 })
  }

  const loaded = await loadChargeable(id)
  if ('error' in loaded) return loaded.error
  const { service, booking } = loaded

  let quote
  try {
    quote = await quoteBalanceCharge(stripe, booking, {
      checkMissedFee: true,
      includeMissedFee: true,
    })
  } catch (error: any) {
    console.error(`[admin-payments] Could not quote balance charge for ${id}:`, error)
    return NextResponse.json(
      { error: 'Could not read the saved payment method from Stripe.' },
      { status: 502 },
    )
  }
  if (quote.totalCents !== confirmTotalCents) {
    return NextResponse.json(
      {
        error: 'The amount changed since you opened this. Check the new total and confirm again.',
        code: 'quote_changed',
        quote,
      },
      { status: 409 },
    )
  }

  const reload = async () => {
    const { data } = await service
      .from('stripe_bookings')
      .select(PAYMENT_COLUMNS)
      .eq('id', id)
      .maybeSingle()
    return data ? toAdminPayment(data) : null
  }

  // Paid in full: only a missed card fee is left, charged on its own.
  if (quote.balanceCents === 0) {
    if (quote.missedFeeCents <= 0 || !quote.missedFee) {
      return NextResponse.json({ error: 'Nothing is left to pay on this booking.' }, { status: 409 })
    }
    try {
      const { charge } = await chargeExtra(
        stripe,
        service,
        booking,
        {
          amountCents: quote.missedFeeCents,
          feePercent: 0,
          feeCents: 0,
          totalCents: quote.missedFeeCents,
          methodLabel: quote.methodLabel,
          method: { type: quote.method.type, funding: quote.method.funding },
        },
        {
          reason: missedFeeReason(quote.missedFee),
          adminId: auth.user.id,
          requestId: `missed-fee-${balanceChargeDay()}`,
          kind: 'missed_card_fee',
        },
      )
      if (charge.status === 'failed') {
        return NextResponse.json(
          {
            error: 'Stripe did not complete the charge. Nothing was taken; check the payment in Stripe.',
            payment: await reload(),
          },
          { status: 502 },
        )
      }
      console.log(
        `[admin-payments] Missed card fee of ${id} charged (${charge.status}, ${charge.paymentIntentId}, ${(charge.totalCents / 100).toFixed(2)}) by ${auth.user.id}`,
      )
      return NextResponse.json({ outcome: charge.status, payment: await reload() })
    } catch (error: any) {
      if (error?.type === 'StripeCardError' || error?.code === 'authentication_required') {
        return NextResponse.json(
          {
            error:
              error.code === 'authentication_required'
                ? 'The card needs the customer to approve this payment (3-D Secure), which can’t be done without them.'
                : `The charge was declined: ${String(error.message || error.code || 'declined').slice(0, 300)}`,
            code: 'declined',
            payment: await reload(),
          },
          { status: 402 },
        )
      }
      if (error?.type === 'StripeIdempotencyError') {
        return NextResponse.json(
          { error: 'This fee was already charged today, or is being charged right now. Refresh in a minute.', payment: await reload() },
          { status: 409 },
        )
      }
      console.error(`[admin-payments] Error charging missed card fee for ${id}:`, error)
      return NextResponse.json(
        {
          error: `Stripe returned an error: ${error?.message || 'unknown error'}. Check the customer's payments in Stripe before trying again.`,
          payment: await reload(),
        },
        { status: 502 },
      )
    }
  }

  try {
    const { outcome, paymentIntent } = await chargeRemainingBalance(
      stripe,
      service,
      booking,
      quote,
    )
    if (outcome === 'incomplete') {
      console.error(
        `[admin-payments] Balance charge for ${id} ended ${paymentIntent.status} (${paymentIntent.id})`,
      )
      return NextResponse.json(
        {
          error: `Stripe did not complete the charge (status: ${paymentIntent.status}). Nothing was recorded; check the payment in Stripe.`,
          payment: await reload(),
        },
        { status: 502 },
      )
    }
    console.log(
      `[admin-payments] Balance of ${id} charged now (${outcome}, ${paymentIntent.id}, $${(quote.totalCents / 100).toFixed(2)}) by ${auth.user.id}`,
    )
    return NextResponse.json({ outcome, payment: await reload() })
  } catch (error: any) {
    if (error?.type === 'StripeIdempotencyError') {
      // The daily run is charging this booking right now, or charged it
      // earlier today with a different amount (the balance was edited since).
      console.warn(`[admin-payments] Balance charge for ${id} hit the daily key:`, error.message)
      return NextResponse.json(
        {
          error:
            quote.missedFeeCents > 0
              ? 'The daily run already tried to charge this booking today (or is charging it right now) without the missed card fee, so Stripe refused a second request with a different amount. Nothing more was charged. Refresh in a minute to see the result: if the balance is still due, try again tomorrow; if it was paid, Charge now then collects the missed fee on its own.'
              : 'This booking was already charged today by the daily run (or is being charged right now). Refresh in a minute to see the result; if the balance is still due, try again tomorrow.',
          payment: await reload(),
        },
        { status: 409 },
      )
    }
    if (error?.type === 'StripeCardError' || error?.code === 'authentication_required') {
      const message = String(error.message || error.code || 'declined').slice(0, 500)
      const { error: updateError } = await service
        .from('stripe_bookings')
        .update({ last_charge_error: message, updated_at: new Date().toISOString() })
        .eq('id', id)
      if (updateError) {
        console.error(`[admin-payments] Error recording declined charge for ${id}:`, updateError)
      }
      console.warn(`[admin-payments] Balance charge for ${id} declined: ${message}`)
      return NextResponse.json(
        {
          error:
            error.code === 'authentication_required'
              ? 'The card needs the customer to approve this payment (3-D Secure), which can’t be done without them. Ask them to pay the balance another way.'
              : `The charge was declined: ${message}`,
          code: 'declined',
          payment: await reload(),
        },
        { status: 402 },
      )
    }
    console.error(`[admin-payments] Error charging balance for ${id}:`, error)
    return NextResponse.json(
      {
        error: `Stripe returned an error: ${error?.message || 'unknown error'}. Check the customer's payments in Stripe before trying again.`,
        payment: await reload(),
      },
      { status: 502 },
    )
  }
}
