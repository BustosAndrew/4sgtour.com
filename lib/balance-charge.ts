import 'server-only'

import Stripe from 'stripe'
import type { SupabaseClient } from '@supabase/supabase-js'
import { Resend } from 'resend'
import { getFromEmail, getAdminEmail } from '@/lib/site-email'
import { cardFeeCents, getBookingCardFeePercent } from '@/lib/booking-price'
import { cardFeePercentForMethod } from '@/lib/stripe-card-fee'

// Charging the remaining balance of a booking to the payment method saved
// with its deposit. Shared by the daily charge cron
// (app/api/cron/charge-remaining-balance) and the admin's "Charge now"
// (app/api/admin/bookings/[id]/charge-balance), so both send Stripe the
// *same* request under the same idempotency key: an admin clicking Charge now
// while the 08:00 run is billing the same booking gets that run's
// PaymentIntent back (or an "in progress" error) instead of a second charge.
// Keep it that way — don't add per-caller parameters to the PaymentIntent.

/** The API version the balance charges have always been made with. */
export const BALANCE_CHARGE_API_VERSION = '2026-02-25.clover' as const

export function createBalanceChargeStripe(): Stripe {
  return new Stripe(process.env.STRIPE_SECRET_KEY!, {
    apiVersion: BALANCE_CHARGE_API_VERSION,
  })
}

/** Today as "yyyy-MM-dd" in UTC — the cron's calendar. */
export function balanceChargeDay(now = new Date()): string {
  return now.toISOString().split('T')[0]
}

/**
 * One charge per booking per day: a re-run (or a run whose DB update failed)
 * gets the same PaymentIntent back from Stripe instead of charging again. A
 * declined card can be retried the next day under a new key. ('-fee' keeps a
 * key used before the card fee applied here from being replayed with a new
 * amount.)
 */
export function balanceChargeIdempotencyKey(bookingId: string, day: string): string {
  return `remaining-balance-${bookingId}-${day}-fee`
}

export interface BalanceChargeQuote {
  balanceCents: number
  /** The card fee percentage this payment method pays (0 for debit / bank) */
  feePercent: number
  feeCents: number
  totalCents: number
  method: {
    /** Stripe payment method type: 'card', 'us_bank_account', 'link', … */
    type: string
    brand: string | null
    last4: string | null
    /** Card funding: 'credit' | 'debit' | 'prepaid' | 'unknown' */
    funding: string | null
    bankName: string | null
  }
}

/**
 * What charging the balance now would take from the saved payment method:
 * the balance, plus the booking's credit card fee when it is a credit card
 * (at most 2.4% if Canadian, none for debit, prepaid, Québec or bank). Asked
 * of Stripe rather than read from payment_method, because SMS-link and
 * custom-package bookings are recorded as 'sms_link' whatever was used.
 */
export async function quoteBalanceCharge(
  stripe: Stripe,
  booking: any,
): Promise<BalanceChargeQuote> {
  const paymentMethod = await stripe.paymentMethods.retrieve(
    booking.stripe_payment_method_id,
  )
  const balanceCents = Math.round(Number(booking.remaining_balance || 0) * 100)
  const feePercent = cardFeePercentForMethod(
    paymentMethod,
    getBookingCardFeePercent(booking.booking_details),
  )
  const feeCents = cardFeeCents(balanceCents, feePercent)
  return {
    balanceCents,
    feePercent,
    feeCents,
    totalCents: balanceCents + feeCents,
    method: {
      type: paymentMethod.type,
      brand: paymentMethod.card?.brand ?? null,
      last4:
        paymentMethod.card?.last4 ?? paymentMethod.us_bank_account?.last4 ?? null,
      funding: paymentMethod.card?.funding ?? null,
      bankName: paymentMethod.us_bank_account?.bank_name ?? null,
    },
  }
}

export type BalanceChargeOutcome =
  /** Card: paid; the row is marked charged and the customer emailed */
  | 'succeeded'
  /** Bank debit: accepted, settling over days; the webhook finishes it */
  | 'processing'
  /** Anything else Stripe returned; nothing was recorded */
  | 'incomplete'

/**
 * Charges the quoted total off-session and records it on the booking row.
 * Stripe errors (a decline, 3-D Secure required, an idempotency conflict)
 * are thrown for the caller to handle.
 */
export async function chargeRemainingBalance(
  stripe: Stripe,
  supabase: SupabaseClient,
  booking: any,
  quote: BalanceChargeQuote,
  day = balanceChargeDay(),
): Promise<{ outcome: BalanceChargeOutcome; paymentIntent: Stripe.PaymentIntent }> {
  const { totalCents, feeCents } = quote

  const paymentIntent = await stripe.paymentIntents.create(
    {
      amount: totalCents,
      currency: 'usd',
      customer: booking.stripe_customer_id,
      payment_method: booking.stripe_payment_method_id,
      off_session: true,
      confirm: true,
      description: `Remaining balance for ${booking.booking_details?.trip_title || 'Golf Trip'} - ${booking.booking_details?.package_name || 'Package'}`,
      metadata: {
        booking_id: booking.id,
        trip_id: booking.trip_id,
        type: 'remaining_balance',
        original_remaining_balance: String(booking.remaining_balance),
        processing_fee: String(feeCents / 100),
      },
    },
    { idempotencyKey: balanceChargeIdempotencyKey(booking.id, day) },
  )

  if (paymentIntent.status === 'succeeded') {
    const { error } = await supabase
      .from('stripe_bookings')
      .update({
        remaining_balance_charged: true,
        remaining_balance_charged_at: new Date().toISOString(),
        remaining_balance_payment_intent_id: paymentIntent.id,
        total_paid: Number(booking.total_paid || 0) + totalCents / 100,
        // Every card fee collected, not only the deposit's.
        processing_fee: Number(booking.processing_fee || 0) + feeCents / 100,
      })
      .eq('id', booking.id)
    if (error) console.error(`[v0] Error updating booking ${booking.id}:`, error)

    await sendRemainingBalanceChargedEmail(booking, totalCents / 100, feeCents / 100)
    return { outcome: 'succeeded', paymentIntent }
  }

  if (paymentIntent.status === 'processing') {
    // A US bank account debit: accepted, settling over several days. Record
    // it NOW so the next run doesn't debit the customer a second time.
    // remaining_balance_charged_at stays null until the webhook's
    // payment_intent.succeeded fills it in (and emails the customer);
    // payment_intent.payment_failed re-opens the balance.
    const { error } = await supabase
      .from('stripe_bookings')
      .update({
        remaining_balance_charged: true,
        remaining_balance_charged_at: null,
        remaining_balance_payment_intent_id: paymentIntent.id,
      })
      .eq('id', booking.id)
    if (error) {
      console.error(`[v0] Error recording processing charge for ${booking.id}:`, error)
    }
    return { outcome: 'processing', paymentIntent }
  }

  return { outcome: 'incomplete', paymentIntent }
}

export async function sendRemainingBalanceChargedEmail(
  booking: any,
  amountCharged: number,
  processingFee: number,
) {
  const resend = new Resend(process.env.RESEND_API_KEY)
  const chargeDate = new Date().toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  })

  const customerEmailContent = `
Dear ${booking.customer_name},

Your remaining balance has been successfully charged for your upcoming golf trip.

PAYMENT CONFIRMATION
====================

Trip: ${booking.booking_details?.trip_title || 'Golf Trip'}
Package: ${booking.booking_details?.package_name || 'Package'}
Travel Dates: ${booking.booking_details?.start_date} to ${booking.booking_details?.end_date}

Payment Details:
- Remaining Balance: $${(amountCharged - processingFee).toFixed(2)}${processingFee > 0 ? `\n- Processing Fee: $${processingFee.toFixed(2)}` : ''}
- Total Charged: $${amountCharged.toFixed(2)}
- Payment Method: ${booking.payment_method === 'ach' ? 'Bank Transfer (ACH)' : 'Credit/Debit Card'}
- Date: ${chargeDate}

Your trip is now fully paid! We look forward to seeing you soon.

If you have any questions, please don't hesitate to contact us.

Best regards,
4 Seasons Golf Tour Team
  `.trim()

  try {
    await resend.emails.send({
      from: getFromEmail(booking.site_url),
      to: booking.customer_email,
      subject: `Payment Confirmed: Remaining Balance for ${booking.booking_details?.trip_title || 'Your Golf Trip'}`,
      text: customerEmailContent,
    })
    console.log(`[v0] Sent remaining balance charged email to ${booking.customer_email}`)
  } catch (error) {
    console.error('[v0] Error sending remaining balance charged email:', error)
  }

  // Also notify admin
  const adminEmail = getAdminEmail(booking.site_url)
  const adminEmailContent = `
REMAINING BALANCE CHARGED

Customer: ${booking.customer_name}
Email: ${booking.customer_email}
Phone: ${booking.customer_phone}

Trip: ${booking.booking_details?.trip_title || 'Golf Trip'}
Package: ${booking.booking_details?.package_name || 'Package'}
Travel Dates: ${booking.booking_details?.start_date} to ${booking.booking_details?.end_date}

Payment:
- Amount Charged: $${amountCharged.toFixed(2)}
- Payment Method: ${booking.payment_method === 'ach' ? 'ACH' : 'Card'}
- Booking ID: ${booking.id}

This booking is now fully paid.
  `.trim()

  try {
    await resend.emails.send({
      from: getFromEmail(booking.site_url),
      to: adminEmail,
      subject: `Remaining Balance Charged: ${booking.customer_name} - ${booking.booking_details?.trip_title || 'Golf Trip'}`,
      text: adminEmailContent,
    })
  } catch (error) {
    console.error('[v0] Error sending admin notification:', error)
  }
}
