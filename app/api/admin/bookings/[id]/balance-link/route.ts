import { NextResponse } from 'next/server'
import Twilio from 'twilio'
import { requireAdminApi } from '@/lib/require-admin-api'
import { createServiceClient } from '@/lib/supabase/service'
import { stripe } from '@/lib/stripe'
import { normalizeE164 } from '@/lib/phone'
import { paymentStage } from '@/lib/admin-payments'
import { closePaymentAttempt } from '@/lib/card-payment-server'
import { newBalanceLink, updateBalanceLink } from '@/lib/balance-link-server'
import { readBalanceLink, toAdminBalanceLink } from '@/lib/balance-link'
import { toCents } from '@/lib/booking-price'

/**
 * Admin → Payments → "Balance payment link" — admin only. Nothing is sent
 * unless the admin asks:
 *
 *  POST { action: 'create' } → makes a new link for the booking's remaining
 *       balance (replacing any earlier one, whose open payment is closed) and
 *       returns it to copy. Nothing is texted.
 *  POST { action: 'text' }   → texts the current link to the customer's phone.
 *
 * Standard trips only: a custom package's balance is paid on /package/[id].
 * See lib/balance-link.ts.
 */

type Params = { params: Promise<{ id: string }> }

export async function POST(request: Request, { params }: Params) {
  const auth = await requireAdminApi()
  if ('error' in auth) return auth.error
  const { id } = await params
  const body = await request.json().catch(() => null)
  const action = body?.action === 'text' ? 'text' : body?.action === 'create' ? 'create' : null
  if (!action) return NextResponse.json({ error: 'Unknown action.' }, { status: 400 })

  const service = createServiceClient()
  const { data: row, error } = await service
    .from('stripe_bookings')
    .select(
      'id, status, site_url, inquiry_id, customer_name, customer_phone, trip_title, booking_details, remaining_balance, remaining_balance_charged, remaining_balance_charged_at, remaining_balance_payment_intent_id',
    )
    .eq('id', id)
    .maybeSingle()
  if (error) {
    console.error('[balance-link] Error reading booking:', error)
    return NextResponse.json({ error: 'Failed to load the booking.' }, { status: 500 })
  }
  if (!row) return NextResponse.json({ error: 'Booking not found.' }, { status: 404 })
  const booking = row as any
  const refuse = (message: string, status = 409) => NextResponse.json({ error: message }, { status })

  if (booking.inquiry_id) {
    return refuse('This is a custom package: its balance is paid on the package page. Copy that link instead.')
  }
  if (paymentStage(booking) !== 'balance_due') {
    return refuse('Nothing is left to pay on this booking (or a bank payment for the balance is clearing).')
  }

  if (action === 'create') {
    const previous = readBalanceLink(booking.booking_details)
    // A payment left open on the old link (a bank page in another tab) must
    // not be payable next to the new one.
    try {
      if ((await closePaymentAttempt(stripe, previous?.attemptId)) === 'paid') {
        return refuse('A payment from the earlier link has just gone through. Refresh to see it.')
      }
    } catch (closeError) {
      console.error('[balance-link] Could not close the earlier link\'s payment:', closeError)
      return refuse('Could not reach Stripe to close the earlier link. Nothing was changed; try again.', 502)
    }
    const link = newBalanceLink(auth.user.id)
    const { error: saveError } = await service
      .from('stripe_bookings')
      .update({
        booking_details: { ...(booking.booking_details || {}), balance_link: link },
        updated_at: new Date().toISOString(),
      })
      .eq('id', id)
    if (saveError) {
      console.error('[balance-link] Could not save the link:', saveError)
      return NextResponse.json({ error: 'Could not save the link.' }, { status: 500 })
    }
    console.log(`[balance-link] New link for ${id} by ${auth.user.id}`)
    return NextResponse.json({ link: toAdminBalanceLink({ balance_link: link }, booking.site_url) })
  }

  // action === 'text'
  const link = readBalanceLink(booking.booking_details)
  const adminLink = toAdminBalanceLink(booking.booking_details, booking.site_url)
  if (!link || !adminLink) return refuse('Create the link first.')
  if (adminLink.expired) return refuse('This link has expired. Create a new one first.')
  const toPhone = normalizeE164(booking.customer_phone)
  if (!toPhone) {
    return refuse(
      "The customer's phone number can't be texted (it isn't in international format). Copy the link and send it another way.",
      400,
    )
  }
  if (!process.env.TWILIO_ACCOUNT_SID || !process.env.TWILIO_AUTH_TOKEN || !process.env.TWILIO_PHONE_NUMBER) {
    return refuse('Texting is not set up on this site. Copy the link and send it another way.', 500)
  }
  const trip = booking.trip_title || booking.booking_details?.trip_title || 'your golf trip'
  const balance = (toCents(Number(booking.remaining_balance) || 0) / 100).toFixed(2)
  try {
    await Twilio(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN).messages.create({
      to: toPhone,
      from: process.env.TWILIO_PHONE_NUMBER,
      // English only (Twilio's A2P campaign is registered in English).
      body: `4 Seasons Golf Tour: Pay the remaining balance for ${trip} ($${balance} plus any card fee) by card or bank transfer here: ${adminLink.url} Reply STOP to opt out.`,
    })
  } catch (smsError: any) {
    console.error('[balance-link] Twilio refused the text:', smsError)
    return refuse(
      `The text couldn't be sent${smsError?.message ? ` (${smsError.message})` : ''}. Copy the link and send it another way.`,
      502,
    )
  }
  const textedAt = new Date().toISOString()
  await updateBalanceLink(service, id, link.token, { textedAt })
  return NextResponse.json({ link: { ...adminLink, textedAt } })
}
