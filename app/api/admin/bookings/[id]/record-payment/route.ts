import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createServiceClient } from '@/lib/supabase/service'
import { getUserType } from '@/lib/supabase/get-user-type'
import { stripe } from '@/lib/stripe'
import {
  handleCheckoutComplete,
  sessionFromCardPayment,
} from '@/lib/stripe-webhook-handlers'

/**
 * POST /api/admin/bookings/[id]/record-payment — admin only.
 *
 * Records a payment Stripe took but the webhook never delivered ("Paid in
 * Stripe — not recorded" in Admin → Payments). It reads the payment from
 * Stripe — never from the request — checks it really succeeded and belongs
 * to this booking, and runs the webhook's own handler on it, so the booking
 * is confirmed, the card saved and the confirmation emails sent exactly as
 * if the event had arrived. The handler skips a payment that is already
 * recorded, so a late webhook can't record it twice.
 */
export async function POST(
  _request: Request,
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

  const service = createServiceClient()
  const { data: row, error: readError } = await service
    .from('stripe_bookings')
    .select('id, status, stripe_checkout_session_id')
    .eq('id', id)
    .maybeSingle()
  if (readError) {
    console.error('[admin-payments] Error reading booking:', readError)
    return NextResponse.json({ error: 'Failed to load payment' }, { status: 500 })
  }
  if (!row) return NextResponse.json({ error: 'Payment not found' }, { status: 404 })
  if (row.status !== 'pending') {
    return NextResponse.json(
      { error: 'This payment is no longer pending — it may already be recorded. Refresh to see.' },
      { status: 409 },
    )
  }

  const attemptId: string | null = row.stripe_checkout_session_id
  try {
    if (attemptId?.startsWith('pi_')) {
      const intent = await stripe.paymentIntents.retrieve(attemptId)
      if (intent.status !== 'succeeded') {
        return NextResponse.json(
          { error: `Stripe shows this payment as "${intent.status}", not paid, so there is nothing to record.` },
          { status: 409 },
        )
      }
      if (intent.metadata?.card_payment !== 'true') {
        return NextResponse.json(
          { error: "This isn't a booking payment from the card form; record it by hand." },
          { status: 409 },
        )
      }
      await handleCheckoutComplete(sessionFromCardPayment(intent), { cardPayment: true })
    } else if (attemptId?.startsWith('cs_')) {
      const session = await stripe.checkout.sessions.retrieve(attemptId)
      if (session.status !== 'complete') {
        return NextResponse.json(
          { error: `Stripe shows this checkout as "${session.status}", not paid, so there is nothing to record.` },
          { status: 409 },
        )
      }
      await handleCheckoutComplete(session)
    } else {
      return NextResponse.json(
        { error: 'This booking has no Stripe payment to record.' },
        { status: 409 },
      )
    }
  } catch (error: any) {
    console.error(`[admin-payments] Could not record payment for ${id}:`, error)
    return NextResponse.json(
      { error: `Recording failed: ${error?.message || 'unknown error'}. Nothing was charged; try again.` },
      { status: 502 },
    )
  }

  const { data: after } = await service
    .from('stripe_bookings')
    .select('status')
    .eq('id', id)
    .maybeSingle()
  if (!after || after.status === 'pending') {
    return NextResponse.json(
      { error: 'Stripe confirmed the payment, but the booking could not be updated. Check the logs.' },
      { status: 500 },
    )
  }

  console.log(`[admin-payments] Payment for ${id} (${attemptId}) recorded by ${user.id}: ${after.status}`)
  return NextResponse.json({ success: true, status: after.status })
}
