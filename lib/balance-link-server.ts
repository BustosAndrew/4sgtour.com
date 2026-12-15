import 'server-only'

import { randomBytes } from 'node:crypto'
import { cache } from 'react'
import type Stripe from 'stripe'
import type { SupabaseClient } from '@supabase/supabase-js'
import { Resend } from 'resend'
import { createServiceClient } from '@/lib/supabase/service'
import { getAdminEmail, getFromEmail } from '@/lib/site-email'
import { getBookingCardFeePercent, toCents } from '@/lib/booking-price'
import { findMissedCardFee } from '@/lib/extra-charge'
import {
  BALANCE_LINK_TOKEN,
  BALANCE_LINK_TTL_MS,
  balanceLinkUrl,
  readBalanceLink,
  type BalanceLink,
} from '@/lib/balance-link'

// Server side of balance payment links (see lib/balance-link.ts).
//
// The customer pays the balance — plus any card fee an earlier payment
// missed (findMissedCardFee) — by card in the card form (the card fee for
// that card on the balance, none for debit) or by bank transfer (a Checkout
// Session). Both carry metadata.type = 'balance_payment' and booking_id, on
// the PaymentIntent too, and are recorded on the same booking row by
// recordBalancePayment(): from the webhook's payment_intent.succeeded, and
// at once by the card route when the card is charged without 3-D Secure.
// A bank payment is marked as clearing first (remaining_balance_charged =
// true, settled time empty — the daily charge then leaves it alone), as the
// balance cron's own bank debits are.

/** Columns read for a balance link: the page, the routes and the webhook. */
const BALANCE_LINK_COLUMNS = `
  id, status, site_url, trip_id, inquiry_id, customer_name, customer_email,
  customer_phone, trip_title, booking_details, deposit_percentage,
  remaining_balance, remaining_balance_charged, remaining_balance_charged_at,
  remaining_balance_payment_intent_id, stripe_payment_intent_id,
  stripe_customer_id, stripe_payment_method_id, total_paid, processing_fee
`

export type BalanceLinkStage = 'payable' | 'processing' | 'paid' | 'expired'

export function newBalanceLink(adminId: string | null, now = Date.now()): BalanceLink {
  return {
    token: randomBytes(32).toString('base64url'),
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + BALANCE_LINK_TTL_MS).toISOString(),
    createdBy: adminId,
    textedAt: null,
    attemptId: null,
  }
}

/** The booking a balance link token belongs to (service role: guests open it). */
export const loadBalanceLink = cache(async (token: string) => {
  if (!BALANCE_LINK_TOKEN.test(token)) return null
  const { data, error } = await createServiceClient()
    .from('stripe_bookings')
    .select(BALANCE_LINK_COLUMNS)
    .eq('booking_details->balance_link->>token', token)
    .limit(1)
    .maybeSingle()
  if (error) {
    console.error('[balance-link] Error loading link:', error)
    return null
  }
  const row = data as any
  const link = row ? readBalanceLink(row.booking_details) : null
  return row && link?.token === token ? { row, link } : null
})

export function balanceLinkStage(row: any, link: BalanceLink, now = Date.now()): BalanceLinkStage {
  if (!['confirmed', 'completed'].includes(row.status)) return 'expired'
  if (row.remaining_balance_payment_intent_id && !row.remaining_balance_charged_at && row.remaining_balance_charged) {
    return 'processing'
  }
  if (row.remaining_balance_charged || toCents(Number(row.remaining_balance) || 0) <= 0) return 'paid'
  if (row.inquiry_id) return 'expired' // custom packages pay on /package/[id]
  if (now > Date.parse(link.expiresAt)) return 'expired'
  return 'payable'
}

export interface BalanceLinkCharge {
  balanceCents: number
  /** A card fee an earlier payment missed, added to either way of paying */
  missedFeeCents: number
  /** The booking's credit card fee, on the balance only */
  feePercent: number
  tripTitle: string
  description: string
  siteUrl: string
  payUrl: string
  metadata: Record<string, string>
}

/** What the link charges. Reads Stripe (the missed fee); throws if it can't. */
export async function balanceLinkCharge(
  stripe: Stripe,
  row: any,
  link: BalanceLink,
): Promise<BalanceLinkCharge> {
  const balanceCents = toCents(Number(row.remaining_balance) || 0)
  const missed = await findMissedCardFee(stripe, row)
  const tripTitle = row.trip_title || row.booking_details?.trip_title || 'Golf Trip'
  const payUrl = balanceLinkUrl(row.site_url, link.token)
  return {
    balanceCents,
    missedFeeCents: missed.shortfallCents,
    feePercent: getBookingCardFeePercent(row.booking_details),
    tripTitle,
    description: `Remaining balance — ${tripTitle}`,
    siteUrl: payUrl.replace(/\/pay\/balance\/.*$/, ''),
    payUrl,
    metadata: {
      type: 'balance_payment',
      booking_id: row.id,
      trip_id: row.trip_id || '',
      site_url: row.site_url || '',
      customer_name: row.customer_name || '',
      customer_email: row.customer_email || '',
      trip_title: tripTitle.slice(0, 400),
      original_remaining_balance: String(balanceCents / 100),
      ...(missed.shortfallCents > 0 ? { missed_card_fee: String(missed.shortfallCents / 100) } : {}),
    },
  }
}

/**
 * Updates booking_details.balance_link (read fresh, merged) — only while it
 * is still the link with `token`, so a newer link is never overwritten.
 */
export async function updateBalanceLink(
  supabase: SupabaseClient,
  bookingId: string,
  token: string,
  patch: Partial<BalanceLink>,
): Promise<boolean> {
  const { data: row } = await supabase
    .from('stripe_bookings')
    .select('booking_details')
    .eq('id', bookingId)
    .maybeSingle()
  const details = (row?.booking_details as Record<string, any>) || null
  const link = readBalanceLink(details)
  if (!details || link?.token !== token) return false
  const { error } = await supabase
    .from('stripe_bookings')
    .update({
      booking_details: { ...details, balance_link: { ...link, ...patch } },
      updated_at: new Date().toISOString(),
    })
    .eq('id', bookingId)
  if (error) {
    console.error(`[balance-link] Could not update the link on ${bookingId}:`, error)
    return false
  }
  return true
}

const dollars = (value: unknown) => Math.max(0, parseFloat(String(value ?? '0')) || 0)
const money = (amount: number) => `$${amount.toFixed(2)}`

/**
 * Records a balance-link payment that has gone through. Safe to run twice
 * (the webhook and the card route both may): only the first update matches.
 * A second payment for a balance already paid another way is not recorded —
 * the admin is emailed to refund one.
 */
export async function recordBalancePayment(
  stripe: Stripe,
  supabase: SupabaseClient,
  paymentIntent: Stripe.PaymentIntent,
) {
  const bookingId = paymentIntent.metadata?.booking_id
  if (!bookingId || paymentIntent.status !== 'succeeded') return
  const { data: row } = await supabase
    .from('stripe_bookings')
    .select(BALANCE_LINK_COLUMNS)
    .eq('id', bookingId)
    .maybeSingle()
  const booking = row as any
  if (!booking) {
    console.error(`[balance-link] Payment ${paymentIntent.id} for unknown booking ${bookingId}`)
    return
  }
  if (booking.remaining_balance_payment_intent_id === paymentIntent.id && booking.remaining_balance_charged_at) {
    return // already recorded
  }

  const amount = paymentIntent.amount_received / 100
  const fees = dollars(paymentIntent.metadata?.processing_fee)
  const missedFee = dollars(paymentIntent.metadata?.missed_card_fee)
  const otherPayment =
    booking.remaining_balance_charged &&
    booking.remaining_balance_payment_intent_id !== paymentIntent.id
  if (otherPayment || !['confirmed', 'completed'].includes(booking.status)) {
    console.error(
      `[balance-link] ${paymentIntent.id} paid booking ${bookingId}, which is ${otherPayment ? 'already paid another way' : booking.status} — not recorded`,
    )
    await sendBalanceEmails(booking, {
      adminSubject: `REFUND NEEDED? Balance paid twice: ${booking.customer_name}`,
      adminText: `A balance payment came in through the balance payment link for a booking that ${
        otherPayment ? 'had its balance paid already (or a bank payment for it clearing)' : `is ${booking.status}`
      }. It was NOT recorded on the booking. Check both payments in Stripe and refund one if the customer paid twice.

Customer: ${booking.customer_name} (${booking.customer_email})
Trip: ${booking.trip_title || booking.booking_details?.trip_title || ''}
Booking ID: ${booking.id}
This payment: ${paymentIntent.id} (${money(amount)})
Earlier balance payment: ${booking.remaining_balance_payment_intent_id || 'n/a'}`,
    })
    return
  }

  const now = new Date().toISOString()
  const { data: updated, error } = await supabase
    .from('stripe_bookings')
    .update({
      remaining_balance_charged: true,
      remaining_balance_charged_at: now,
      remaining_balance_payment_intent_id: paymentIntent.id,
      total_paid: Number(booking.total_paid || 0) + amount,
      processing_fee: Number(booking.processing_fee || 0) + fees,
      last_charge_error: null,
      auto_charge_date: null,
      updated_at: now,
    })
    .eq('id', booking.id)
    .is('remaining_balance_charged_at', null)
    .select('id')
  if (error) {
    console.error(`[balance-link] Error recording ${paymentIntent.id} on ${booking.id}:`, error)
    return
  }
  if (!updated?.length) return // recorded meanwhile by the other caller

  // A card paid here is saved (the card form always sets setup_future_usage):
  // keep it as the booking's card, replacing one that was declined.
  if (paymentIntent.metadata?.card_payment === 'true' && booking.stripe_customer_id) {
    const paymentMethodId =
      typeof paymentIntent.payment_method === 'string'
        ? paymentIntent.payment_method
        : paymentIntent.payment_method?.id
    if (paymentMethodId && paymentMethodId !== booking.stripe_payment_method_id) {
      try {
        await stripe.paymentMethods.attach(paymentMethodId, { customer: booking.stripe_customer_id })
        await supabase
          .from('stripe_bookings')
          .update({ stripe_payment_method_id: paymentMethodId })
          .eq('id', booking.id)
      } catch (attachError) {
        console.warn(`[balance-link] Could not save the card from ${paymentIntent.id}:`, attachError)
      }
    }
  }

  const ownFee = Math.max(0, fees - missedFee)
  const lines = [
    `- Remaining balance: ${money(amount - fees)}`,
    ...(ownFee > 0 ? [`- Credit card fee: ${money(ownFee)}`] : []),
    ...(missedFee > 0 ? [`- Card fee not charged on an earlier payment: ${money(missedFee)}`] : []),
    `- Total paid: ${money(amount)}`,
  ].join('\n')
  const trip = booking.trip_title || booking.booking_details?.trip_title || 'your golf trip'
  await sendBalanceEmails(booking, {
    customerSubject: `Payment Confirmed: Remaining Balance for ${trip}`,
    customerText: `Dear ${booking.customer_name},

We've received the remaining balance for ${trip}. Your trip is now fully paid — we look forward to seeing you soon.

${lines}

Best regards,
4 Seasons Golf Tour Team`,
    adminSubject: `Remaining Balance Paid: ${booking.customer_name} - ${trip}`,
    adminText: `REMAINING BALANCE PAID (balance payment link)

Customer: ${booking.customer_name}
Email: ${booking.customer_email}
Trip: ${trip}
Booking ID: ${booking.id}
Stripe: ${paymentIntent.id}

${lines}`,
  })
}

/** checkout.session.completed for a balance link's bank transfer. */
export async function recordBalanceBankSession(
  stripe: Stripe,
  supabase: SupabaseClient,
  session: Stripe.Checkout.Session,
) {
  const paymentIntentId =
    typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id
  if (!paymentIntentId) return
  if (session.payment_status === 'paid') {
    await recordBalancePayment(stripe, supabase, await stripe.paymentIntents.retrieve(paymentIntentId))
    return
  }
  // Clearing: mark it so the daily charge leaves the balance alone; the
  // PaymentIntent's succeeded / failed event settles it.
  const bookingId = session.metadata?.booking_id
  if (!bookingId) return
  const { data: updated, error } = await supabase
    .from('stripe_bookings')
    .update({
      remaining_balance_charged: true,
      remaining_balance_charged_at: null,
      remaining_balance_payment_intent_id: paymentIntentId,
      updated_at: new Date().toISOString(),
    })
    .eq('id', bookingId)
    .eq('remaining_balance_charged', false)
    .select(BALANCE_LINK_COLUMNS)
  if (error) {
    console.error(`[balance-link] Error marking bank payment ${paymentIntentId} clearing:`, error)
    return
  }
  const booking = (updated as any[] | null)?.[0]
  if (!booking) {
    console.warn(`[balance-link] Bank payment ${paymentIntentId}: balance of ${bookingId} already paid or clearing`)
    return
  }
  const trip = booking.trip_title || booking.booking_details?.trip_title || 'your golf trip'
  const amount = money((session.amount_total || 0) / 100)
  await sendBalanceEmails(booking, {
    customerSubject: `Payment received, now processing: ${trip}`,
    customerText: `Dear ${booking.customer_name},

Thank you — we've received your bank payment of ${amount} for the remaining balance of ${trip}.

Bank transfers take up to 4 business days to clear. We'll email you as soon as it's confirmed; there's nothing else you need to do.

Best regards,
4 Seasons Golf Tour Team`,
    adminSubject: `Balance bank payment clearing: ${booking.customer_name} - ${trip}`,
    adminText: `REMAINING BALANCE — BANK PAYMENT CLEARING (balance payment link)

Customer: ${booking.customer_name}
Trip: ${trip}
Amount: ${amount}
Booking ID: ${booking.id}
Stripe: ${paymentIntentId}`,
  })
}

/**
 * payment_intent.payment_failed for a balance link payment. A declined card
 * was never recorded (nothing to undo); a bank transfer that bounced re-opens
 * the balance.
 */
export async function failBalancePayment(supabase: SupabaseClient, paymentIntent: Stripe.PaymentIntent) {
  const bookingId = paymentIntent.metadata?.booking_id
  if (!bookingId) return
  const { data: reopened, error } = await supabase
    .from('stripe_bookings')
    .update({
      remaining_balance_charged: false,
      remaining_balance_charged_at: null,
      remaining_balance_payment_intent_id: null,
      updated_at: new Date().toISOString(),
    })
    .eq('id', bookingId)
    .eq('remaining_balance_payment_intent_id', paymentIntent.id)
    .is('remaining_balance_charged_at', null)
    .select(BALANCE_LINK_COLUMNS)
  if (error) {
    console.error(`[balance-link] Error re-opening ${bookingId} after ${paymentIntent.id}:`, error)
    return
  }
  const booking = (reopened as any[] | null)?.[0]
  if (!booking) return // a card decline: nothing was recorded
  const trip = booking.trip_title || booking.booking_details?.trip_title || 'your golf trip'
  const link = readBalanceLink(booking.booking_details)
  const usable = link && Date.now() < Date.parse(link.expiresAt)
  await sendBalanceEmails(booking, {
    customerSubject: `Action needed: remaining balance for ${trip}`,
    customerText: `Dear ${booking.customer_name},

Your bank payment for the remaining balance of ${trip} did not go through.

${usable ? `You can pay it again here, by card or another bank account:\n${balanceLinkUrl(booking.site_url, link!.token)}` : 'Please reply to this email or contact us so we can arrange payment.'}

Best regards,
4 Seasons Golf Tour Team`,
    adminSubject: `Balance bank payment FAILED: ${booking.customer_name} - ${trip}`,
    adminText: `REMAINING BALANCE — BANK PAYMENT FAILED (balance payment link)

The balance is open again in Admin → Payments.

Customer: ${booking.customer_name} (${booking.customer_email})
Trip: ${trip}
Booking ID: ${booking.id}
Stripe: ${paymentIntent.id}
Reason: ${paymentIntent.last_payment_error?.message || 'n/a'}`,
  })
}

async function sendBalanceEmails(
  booking: any,
  mail: { customerSubject?: string; customerText?: string; adminSubject: string; adminText: string },
) {
  const from = getFromEmail(booking.site_url)
  if (mail.customerSubject && mail.customerText && booking.customer_email) {
    try {
      await new Resend(process.env.RESEND_API_KEY).emails.send({
        from,
        to: booking.customer_email,
        subject: mail.customerSubject,
        text: mail.customerText,
      })
    } catch (error) {
      console.error('[balance-link] Error emailing the customer:', error)
    }
  }
  try {
    await new Resend(process.env.RESEND_API_KEY).emails.send({
      from,
      to: getAdminEmail(booking.site_url),
      subject: mail.adminSubject,
      text: mail.adminText,
    })
  } catch (error) {
    console.error('[balance-link] Error emailing the admin:', error)
  }
}
