import { randomUUID } from 'node:crypto'
import { NextResponse } from 'next/server'
import Twilio from 'twilio'
import { createClient } from '@/lib/supabase/server'
import { createServiceClient } from '@/lib/supabase/service'
import { getUserType } from '@/lib/supabase/get-user-type'
import { stripe } from '@/lib/stripe'
import { closePaymentAttempt } from '@/lib/card-payment-server'
import { paymentLinkSessionKey } from '@/lib/payment-link-server'
import { paymentLinkSmsBody } from '@/lib/payment-link-sms'
import { getBookingCardFeePercent, toCents } from '@/lib/booking-price'
import { normalizeE164 } from '@/lib/phone'
import { getSiteUrl } from '@/lib/site-url'

/**
 * POST /api/admin/bookings/[id]/payment-link — admin only.
 * Body: { sendText?: boolean }
 *
 * "Retry payment" for a booking whose payment never went through — a card
 * the bank declined, a 3-D Secure check the customer left, a checkout or
 * link that lapsed. We can't charge the card again ourselves: the card form
 * only saves a card for a deposit whose balance is auto-charged, and a
 * declined one is never saved. So the retry is a fresh payment link
 * (/pay/[newId]) for the same booking and the same amount, which the
 * customer pays by bank transfer or card, as with a texted SMS link.
 *
 * The old attempt is closed in Stripe first (so it can't be paid alongside
 * the new one) — refused if Stripe says it was in fact paid. A new pending
 * row is written as an SMS link, and the old row becomes 'expired' with
 * `booking_details.replaced_by_payment_link`. With sendText the link is
 * texted to the customer (if Twilio refuses, the new row is removed and the
 * old one is left as it was); either way the URL is returned to copy.
 *
 * Custom packages aren't handled here: their /package/[id] page is always
 * payable, so the admin just sends that link.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if ((await getUserType()) !== 'admin') {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const body = await request.json().catch(() => ({}))
  const sendText = body?.sendText === true

  const service = createServiceClient()
  const { data: row, error: readError } = await service
    .from('stripe_bookings')
    .select('*')
    .eq('id', id)
    .maybeSingle()
  if (readError) {
    console.error('[admin-payments] Error reading booking:', readError)
    return NextResponse.json({ error: 'Failed to load payment' }, { status: 500 })
  }
  if (!row) return NextResponse.json({ error: 'Payment not found' }, { status: 404 })
  if (row.status !== 'pending') {
    return NextResponse.json(
      { error: 'This payment is no longer pending. Refresh to see its current state.' },
      { status: 409 },
    )
  }
  if (row.inquiry_id) {
    return NextResponse.json(
      { error: "This is a custom package — send the customer its package page link instead." },
      { status: 400 },
    )
  }
  if (!row.trip_id) {
    return NextResponse.json({ error: 'This booking has no trip attached.' }, { status: 400 })
  }

  const toPhone = sendText ? normalizeE164(row.customer_phone) : null
  if (sendText) {
    if (!toPhone) {
      return NextResponse.json(
        {
          error:
            "The customer's phone number can't be texted (it isn't in international format). Copy the link and send it another way.",
        },
        { status: 400 },
      )
    }
    if (
      !process.env.TWILIO_ACCOUNT_SID ||
      !process.env.TWILIO_AUTH_TOKEN ||
      !process.env.TWILIO_PHONE_NUMBER
    ) {
      return NextResponse.json(
        { error: 'Texting is not set up on this site. Copy the link and send it another way.' },
        { status: 500 },
      )
    }
  }

  // 1. Close the old attempt, so the customer can't pay twice.
  const oldAttempt: string | null = row.stripe_checkout_session_id
  if (oldAttempt && (oldAttempt.startsWith('cs_') || oldAttempt.startsWith('pi_'))) {
    try {
      if ((await closePaymentAttempt(stripe, oldAttempt)) === 'paid') {
        return NextResponse.json(
          {
            error:
              "Stripe says this payment went through, so the customer shouldn't pay again. It just wasn't recorded here — see the note on the booking for how to record it.",
          },
          { status: 409 },
        )
      }
    } catch (error) {
      console.error('[admin-payments] Could not close the old payment attempt:', error)
      return NextResponse.json(
        { error: 'Stripe could not close the earlier payment attempt. Nothing was changed; please try again.' },
        { status: 502 },
      )
    }
  }

  // 2. The new link: same booking, same amount, as an SMS-link row that
  // /pay/[id] opens (the row IS the link, valid 24 hours from now).
  const details = (row.booking_details as Record<string, any>) || {}
  const {
    stripe_session_completed_at: _flag,
    expired_unpaid_at: _expired,
    admin_cancelled_at: _cancelled,
    admin_cancelled_by: _cancelledBy,
    replaced_by_payment_link: _replaced,
    ...keptDetails
  } = details
  const newId = randomUUID()
  const siteUrl = String(row.site_url || getSiteUrl()).replace(/\/+$/, '')
  const payUrl = `${siteUrl}/pay/${newId}`
  const now = new Date().toISOString()
  const isFullPayment = !!row.remaining_balance_charged
  const amountCents = toCents(Number(row.deposit_amount) || 0)

  const { error: insertError } = await service.from('stripe_bookings').insert({
    id: newId,
    trip_id: row.trip_id,
    package_id: row.package_id,
    user_id: row.user_id,
    site_url: row.site_url || siteUrl,
    stripe_checkout_session_id: paymentLinkSessionKey(newId),
    customer_name: row.customer_name,
    customer_email: row.customer_email,
    customer_phone: toPhone || row.customer_phone,
    deposit_amount: row.deposit_amount,
    total_package_price: row.total_package_price,
    total_price: row.total_price,
    trip_title: row.trip_title,
    deposit_percentage: row.deposit_percentage,
    processing_fee: 0,
    total_paid: row.deposit_amount,
    payment_method: 'sms_link',
    status: 'pending',
    trip_start_date: row.trip_start_date,
    remaining_balance: row.remaining_balance,
    auto_charge_date: isFullPayment ? null : row.auto_charge_date,
    remaining_balance_charged: isFullPayment,
    booking_details: {
      ...keptDetails,
      sms_payment_link: true,
      resent_from_booking: row.id,
      resent_by: user.id,
      resent_at: now,
    },
  })
  if (insertError) {
    console.error('[admin-payments] Error creating the new payment link:', insertError)
    return NextResponse.json({ error: 'Failed to create the payment link' }, { status: 500 })
  }

  // 3. Text it. On failure remove the new row; the old one is untouched.
  if (sendText && toPhone) {
    const autoChargeDisplay = row.auto_charge_date
      ? new Date(`${row.auto_charge_date}T12:00:00Z`).toLocaleDateString('en-US', {
          year: 'numeric',
          month: 'long',
          day: 'numeric',
        })
      : 'the date shown on the payment page'
    try {
      await Twilio(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN).messages.create({
        to: toPhone,
        from: process.env.TWILIO_PHONE_NUMBER,
        body: paymentLinkSmsBody({
          tripTitle: row.trip_title || details.trip_title || 'your golf trip',
          payUrl,
          amountCents,
          remainingCents: toCents(Number(row.remaining_balance) || 0),
          cardFeePercent: getBookingCardFeePercent(details),
          isFullPayment,
          depositPercentage: Number(row.deposit_percentage) || 30,
          autoChargeDateDisplay: autoChargeDisplay,
        }),
      })
    } catch (smsError: any) {
      console.error('[admin-payments] Twilio refused the payment link text:', smsError)
      await service.from('stripe_bookings').delete().eq('id', newId).eq('status', 'pending')
      return NextResponse.json(
        {
          error: `The text couldn't be sent${smsError?.message ? ` (${smsError.message})` : ''}. Nothing was changed — try again without texting and send the link yourself.`,
        },
        { status: 502 },
      )
    }
  }

  // 4. Retire the old row: it drops out of the list, the new link replaces it.
  const { error: retireError } = await service
    .from('stripe_bookings')
    .update({
      status: 'expired',
      booking_details: { ...details, replaced_by_payment_link: newId, expired_unpaid_at: now },
      updated_at: now,
    })
    .eq('id', row.id)
    .eq('status', 'pending')
  if (retireError) {
    console.error('[admin-payments] Could not retire the old payment row:', retireError)
  }

  console.log(
    `[admin-payments] New payment link ${newId} for booking ${row.id} by ${user.id}${sendText ? ' (texted)' : ''}`,
  )
  return NextResponse.json({ success: true, id: newId, url: payUrl, texted: !!(sendText && toPhone) })
}
