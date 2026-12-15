import { NextResponse } from 'next/server'
import { headers } from 'next/headers'
import Stripe from 'stripe'
import {
  handleBalanceChargeFailed,
  handleBalanceChargeSucceeded,
  handleBalanceLinkSession,
  handleCheckoutComplete,
  handleCheckoutExpired,
  handleCheckoutPaymentFailed,
  isBalanceLinkPayment,
  sessionFromCardPayment,
} from '@/lib/stripe-webhook-handlers'

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!, {
  apiVersion: '2026-02-25.clover',
})

const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET

export async function POST(request: Request) {
  const body = await request.text()
  const headersList = await headers()
  const signature = headersList.get('stripe-signature')

  if (!signature || !webhookSecret) {
    console.error('[v0] Missing stripe signature or webhook secret')
    return NextResponse.json({ error: 'Missing signature' }, { status: 400 })
  }

  let event: Stripe.Event

  try {
    event = stripe.webhooks.constructEvent(body, signature, webhookSecret)
  } catch (err: any) {
    console.error('[v0] Webhook signature verification failed:', err.message)
    return NextResponse.json(
      { error: `Webhook Error: ${err.message}` },
      { status: 400 },
    )
  }

  // Handle the event
  switch (event.type) {
    case 'checkout.session.completed': {
      const session = event.data.object as Stripe.Checkout.Session
      // A balance payment link's bank transfer pays an existing booking.
      if (isBalanceLinkPayment(session)) await handleBalanceLinkSession(session)
      else await handleCheckoutComplete(session)
      break
    }
    // US bank (ACH) payments: `completed` arrives while the money is still
    // clearing (payment_status 'unpaid'). The outcome comes days later.
    // (A balance link's bank transfer settles through its PaymentIntent's
    // events instead, so these three leave it alone.)
    case 'checkout.session.async_payment_succeeded': {
      const session = event.data.object as Stripe.Checkout.Session
      if (!isBalanceLinkPayment(session)) await handleCheckoutComplete(session) // payment_status is now 'paid'
      break
    }
    case 'checkout.session.async_payment_failed': {
      const session = event.data.object as Stripe.Checkout.Session
      if (!isBalanceLinkPayment(session)) await handleCheckoutPaymentFailed(session)
      break
    }
    case 'checkout.session.expired': {
      const session = event.data.object as Stripe.Checkout.Session
      if (!isBalanceLinkPayment(session)) await handleCheckoutExpired(session)
      break
    }
    // Card payments made in the card form (lib/card-payment-server.ts), and
    // remaining-balance charges made by the cron (a bank account debit
    // returns 'processing' and settles here; card charges settle in the cron).
    case 'payment_intent.succeeded': {
      const paymentIntent = event.data.object as Stripe.PaymentIntent
      if (isBalanceLinkPayment(paymentIntent)) {
        // A balance payment link (card or bank): recorded on its booking.
        await handleBalanceChargeSucceeded(paymentIntent)
      } else if (paymentIntent.metadata?.card_payment === 'true') {
        await handleCheckoutComplete(sessionFromCardPayment(paymentIntent), {
          cardPayment: true,
        })
      } else {
        await handleBalanceChargeSucceeded(paymentIntent)
      }
      break
    }
    case 'payment_intent.payment_failed': {
      await handleBalanceChargeFailed(event.data.object as Stripe.PaymentIntent)
      break
    }
    default:
      console.log(`[v0] Unhandled event type: ${event.type}`)
  }

  return NextResponse.json({ received: true })
}
