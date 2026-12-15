import 'server-only'

import type Stripe from 'stripe'
import type { SupabaseClient } from '@supabase/supabase-js'
import { Resend } from 'resend'
import { getFromEmail, getAdminEmail } from '@/lib/site-email'
import { cardFeeCents, getBookingCardFeePercent } from '@/lib/booking-price'
import { cardFeePercentForMethod } from '@/lib/stripe-card-fee'
import {
  readExtraCharges,
  type ExtraCharge,
  type MissedCardFee,
  type MissedFeePayment,
} from '@/lib/admin-payments'

export type { MissedCardFee, MissedFeePayment }

// Card fees a booking should have paid but didn't (findMissedCardFee), and
// charging one on its own when there is no balance left to add it to
// (chargeExtra, from Admin → Payments → Charge now on a booking paid in
// full). Such a charge is recorded in booking_details.extra_charges only —
// never in total_paid / processing_fee / remaining_balance, so the trip
// figures and the cancellation refund are untouched. Refund one in Stripe.
//
// A missed fee on a booking with a balance due is added to the balance
// charge instead (lib/balance-charge.ts, metadata.missed_card_fee).
//
// Customers agree to later charges on the card form (cardPayment.saveConsent,
// from 2026-12-14). For bookings made before that, check with the customer
// first.

export type ExtraChargeKind = 'missed_card_fee' | 'other'

export interface ExtraChargeQuote {
  amountCents: number
  /** The card fee percentage applied (0 when not asked for, debit, bank…) */
  feePercent: number
  feeCents: number
  totalCents: number
  methodLabel: string
  method: { type: string; funding: string | null }
}

export function methodLabelFor(paymentMethod: Stripe.PaymentMethod): string {
  if (paymentMethod.card) {
    const brand = paymentMethod.card.brand
    const name = brand ? brand.charAt(0).toUpperCase() + brand.slice(1) : 'Card'
    return `${name} ••${paymentMethod.card.last4}${paymentMethod.card.funding ? ` (${paymentMethod.card.funding})` : ''}`
  }
  if (paymentMethod.us_bank_account) {
    return `${paymentMethod.us_bank_account.bank_name || 'Bank account'} ••${paymentMethod.us_bank_account.last4}`
  }
  return paymentMethod.type
}

const toCents = (dollars: unknown) =>
  Math.round(Math.max(0, parseFloat(String(dollars ?? '0')) || 0) * 100)

/**
 * The fee kept on a payment. The card form and the balance charge put it
 * on the PaymentIntent's metadata; a Checkout session keeps it on the
 * session, and a card session's fee may since have been partly refunded by
 * settleCardFee() — the only refund a confirmed booking's payment carries
 * (cancellation refunds move the row to cancelled / refunded).
 *
 * null when Stripe doesn't say: sessions from before 2026-11-22 charged the
 * fee as a line item without noting it in the metadata, and old SMS-link
 * sessions charged none. The booking row's own processing_fee tells those
 * apart — never take null as "no fee was paid".
 */
async function feeKeptOn(
  stripe: Stripe,
  paymentIntent: Stripe.PaymentIntent,
  refundedCents: number,
): Promise<number | null> {
  if (paymentIntent.metadata?.processing_fee !== undefined) {
    return toCents(paymentIntent.metadata.processing_fee)
  }
  const sessions = await stripe.checkout.sessions.list({
    payment_intent: paymentIntent.id,
    limit: 1,
  })
  const charged = sessions.data[0]?.metadata?.processing_fee
  if (charged === undefined) return null
  return Math.max(0, toCents(charged) - refundedCents)
}

/**
 * Was a payment on this booking made with a credit card but charged less
 * than the booking's card fee? Each payment already taken (the deposit or
 * full payment, and the balance once charged) is read from Stripe: the card
 * actually used decides the fee, by the same rule as checkout
 * (cardFeePercentFor: none for debit, prepaid or bank). A balance not yet
 * charged is left out — the balance charge adds the right fee itself, and
 * Admin → Payments' "Charge now" can add this shortfall to it.
 *
 * A charge that caught up a missed fee says so in metadata.missed_card_fee
 * (an extra charge, or a balance charge): that part counts as collected,
 * not as the fee of the payment it rode on.
 */
export async function findMissedCardFee(stripe: Stripe, booking: any): Promise<MissedCardFee> {
  const bookingPercent = getBookingCardFeePercent(booking.booking_details)
  const ids: { id: string; label: string }[] = []
  if (typeof booking.stripe_payment_intent_id === 'string' && booking.stripe_payment_intent_id.startsWith('pi_')) {
    ids.push({
      id: booking.stripe_payment_intent_id,
      label: Number(booking.deposit_percentage ?? 100) < 100 ? 'Deposit' : 'Full payment',
    })
  }
  const balanceId = booking.remaining_balance_payment_intent_id
  if (
    booking.remaining_balance_charged &&
    typeof balanceId === 'string' &&
    balanceId.startsWith('pi_') &&
    !ids.some((entry) => entry.id === balanceId)
  ) {
    ids.push({ id: balanceId, label: 'Balance' })
  }

  const taken: {
    id: string
    label: string
    paymentIntent: Stripe.PaymentIntent
    paidCents: number
    feeCents: number | null
  }[] = []
  for (const { id, label } of ids) {
    const paymentIntent = await stripe.paymentIntents.retrieve(id, {
      expand: ['payment_method', 'latest_charge'],
    })
    if (paymentIntent.status !== 'succeeded') continue
    const charge =
      paymentIntent.latest_charge && typeof paymentIntent.latest_charge === 'object'
        ? paymentIntent.latest_charge
        : null
    const refundedCents = charge?.amount_refunded ?? 0
    const paidCents = Math.max(0, paymentIntent.amount_received - refundedCents)
    const feeCents = await feeKeptOn(stripe, paymentIntent, refundedCents)
    taken.push({ id, label, paymentIntent, paidCents, feeCents })
  }

  // Fees the booking row records that no payment above accounts for: they
  // were paid on the payment whose fee Stripe doesn't say.
  let recordedCents = Math.max(
    0,
    toCents(booking.processing_fee) - taken.reduce((sum, t) => sum + (t.feeCents ?? 0), 0),
  )

  const payments: MissedFeePayment[] = []
  let caughtUpCents = 0
  for (const { id, label, paymentIntent, paidCents, feeCents } of taken) {
    const feeKeptCents = feeCents ?? Math.min(recordedCents, paidCents)
    if (feeCents === null) recordedCents -= feeKeptCents
    const catchUpCents = Math.min(feeKeptCents, toCents(paymentIntent.metadata?.missed_card_fee))
    caughtUpCents += catchUpCents
    const feeChargedCents = feeKeptCents - catchUpCents
    const baseCents = Math.max(0, paidCents - feeKeptCents)
    const paymentMethod =
      paymentIntent.payment_method && typeof paymentIntent.payment_method === 'object'
        ? paymentIntent.payment_method
        : null
    const feePercent = paymentMethod ? cardFeePercentForMethod(paymentMethod, bookingPercent) : 0
    const feeDueCents = cardFeeCents(baseCents, feePercent)
    payments.push({
      label,
      paymentIntentId: id,
      paidCents,
      baseCents,
      methodLabel: paymentMethod ? methodLabelFor(paymentMethod) : 'Unknown payment method',
      feePercent,
      feeDueCents,
      feeChargedCents,
      missingCents: Math.max(0, feeDueCents - feeChargedCents),
    })
  }

  const collectedCents =
    caughtUpCents +
    readExtraCharges(booking.booking_details)
      .filter((c) => c.kind === 'missed_card_fee' && c.status !== 'failed')
      .reduce((sum, c) => sum + (Number(c.totalCents) || 0), 0)
  const missing = payments.reduce((sum, p) => sum + p.missingCents, 0)
  return {
    bookingPercent,
    payments,
    collectedCents,
    shortfallCents: Math.max(0, missing - collectedCents),
  }
}

/** The receipt line for a missed fee: "Credit card fee (4%) not charged on the deposit". */
export function missedFeeReason(missed: MissedCardFee): string {
  const short = missed.payments.filter((p) => p.missingCents > 0)
  const what = short.map((p) => p.label.toLowerCase()).join(' and ') || 'an earlier payment'
  const rates = [...new Set(short.map((p) => `${p.feePercent}%`))].join(' / ')
  return `Credit card fee${rates ? ` (${rates})` : ''} not charged on the ${what}`.slice(0, 200)
}

/**
 * Charges the quote off-session and records it on the booking. The
 * idempotency key comes from the admin's dialog (one per opening), so a
 * double click or a retried request returns the same PaymentIntent instead
 * of charging twice. Stripe errors (declines, 3-D Secure required) are
 * thrown for the caller to explain.
 */
export async function chargeExtra(
  stripe: Stripe,
  supabase: SupabaseClient,
  booking: any,
  quote: ExtraChargeQuote,
  options: { reason: string; adminId: string; requestId: string; kind: ExtraChargeKind },
): Promise<{ charge: ExtraCharge; paymentIntent: Stripe.PaymentIntent }> {
  const trip = booking.booking_details?.trip_title || booking.trip_title || 'Golf Trip'
  const paymentIntent = await stripe.paymentIntents.create(
    {
      amount: quote.totalCents,
      currency: 'usd',
      customer: booking.stripe_customer_id,
      payment_method: booking.stripe_payment_method_id,
      off_session: true,
      confirm: true,
      description: `${options.reason} — ${trip}`.slice(0, 1000),
      metadata: {
        booking_id: booking.id,
        trip_id: booking.trip_id || '',
        type: 'extra_charge',
        extra_charge_kind: options.kind,
        reason: options.reason.slice(0, 450),
        amount: String(quote.amountCents / 100),
        processing_fee: String(quote.feeCents / 100),
      },
    },
    { idempotencyKey: `extra-charge-${booking.id}-${options.requestId}` },
  )

  const status: ExtraCharge['status'] =
    paymentIntent.status === 'succeeded'
      ? 'succeeded'
      : paymentIntent.status === 'processing'
        ? 'processing'
        : 'failed'
  const charge: ExtraCharge = {
    paymentIntentId: paymentIntent.id,
    amountCents: quote.amountCents,
    feeCents: quote.feeCents,
    totalCents: quote.totalCents,
    reason: options.reason,
    status,
    chargedAt: new Date().toISOString(),
    chargedBy: options.adminId,
    methodLabel: quote.methodLabel,
    ...(options.kind === 'missed_card_fee' ? { kind: 'missed_card_fee' as const } : {}),
  }

  if (status !== 'failed') {
    await saveExtraCharge(supabase, booking.id, charge)
    if (status === 'succeeded') await sendExtraChargeEmails(booking, charge)
  }
  return { charge, paymentIntent }
}

/** Adds or replaces (by PaymentIntent) an entry in booking_details.extra_charges. */
async function saveExtraCharge(supabase: SupabaseClient, bookingId: string, charge: ExtraCharge) {
  const { data: row, error: readError } = await supabase
    .from('stripe_bookings')
    .select('booking_details')
    .eq('id', bookingId)
    .maybeSingle()
  if (readError || !row) {
    console.error(`[extra-charge] Could not read booking ${bookingId} to record ${charge.paymentIntentId}:`, readError)
    return
  }
  const details = (row.booking_details as Record<string, any>) || {}
  const list = readExtraCharges(details).filter((c) => c.paymentIntentId !== charge.paymentIntentId)
  const { error } = await supabase
    .from('stripe_bookings')
    .update({
      booking_details: { ...details, extra_charges: [...list, charge] },
      updated_at: new Date().toISOString(),
    })
    .eq('id', bookingId)
  if (error) {
    console.error(`[extra-charge] Could not record ${charge.paymentIntentId} on ${bookingId}:`, error)
  }
}

/**
 * Webhook: a bank-debit extra charge settled or bounced
 * (payment_intent.succeeded / payment_failed with metadata.type
 * 'extra_charge'). Cards settle at once in chargeExtra.
 */
export async function settleExtraCharge(
  supabase: SupabaseClient,
  paymentIntent: Stripe.PaymentIntent,
  outcome: 'succeeded' | 'failed',
) {
  const bookingId = paymentIntent.metadata?.booking_id
  if (!bookingId) return
  const { data: booking } = await supabase
    .from('stripe_bookings')
    .select('*')
    .eq('id', bookingId)
    .maybeSingle()
  if (!booking) return
  const existing = readExtraCharges(booking.booking_details).find(
    (c) => c.paymentIntentId === paymentIntent.id,
  )
  if (!existing || existing.status === outcome) return
  const charge: ExtraCharge = { ...existing, status: outcome }
  await saveExtraCharge(supabase, bookingId, charge)
  if (outcome === 'succeeded') await sendExtraChargeEmails(booking, charge)
  else console.warn(`[extra-charge] Bank debit ${paymentIntent.id} for booking ${bookingId} failed`)
}

async function sendExtraChargeEmails(booking: any, charge: ExtraCharge) {
  const resend = new Resend(process.env.RESEND_API_KEY)
  const trip = booking.booking_details?.trip_title || booking.trip_title || 'your golf trip'
  const money = (cents: number) => `$${(cents / 100).toFixed(2)}`
  const date = new Date(charge.chargedAt).toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  })
  const lines = [
    `- ${charge.reason}: ${money(charge.amountCents)}`,
    ...(charge.feeCents > 0 ? [`- Credit card processing fee: ${money(charge.feeCents)}`] : []),
    `- Total charged: ${money(charge.totalCents)}`,
    `- Payment method: ${charge.methodLabel}`,
    `- Date: ${date}`,
  ].join('\n')

  try {
    await resend.emails.send({
      from: getFromEmail(booking.site_url),
      to: booking.customer_email,
      subject: `Payment receipt: ${trip}`,
      text: `Dear ${booking.customer_name},

We have charged the payment method on file for your booking.

Trip: ${trip}
Travel dates: ${booking.booking_details?.start_date || ''} to ${booking.booking_details?.end_date || ''}

${lines}

If you have any questions about this charge, please reply to this email.

Best regards,
4 Seasons Golf Tour Team`,
    })
  } catch (error) {
    console.error('[extra-charge] Error sending customer receipt:', error)
  }

  try {
    await resend.emails.send({
      from: getFromEmail(booking.site_url),
      to: getAdminEmail(booking.site_url),
      subject: `Extra charge: ${booking.customer_name} - ${trip}`,
      text: `EXTRA CHARGE

Customer: ${booking.customer_name}
Email: ${booking.customer_email}
Trip: ${trip}
Booking ID: ${booking.id}
Stripe: ${charge.paymentIntentId}

${lines}`,
    })
  } catch (error) {
    console.error('[extra-charge] Error sending admin notification:', error)
  }
}
