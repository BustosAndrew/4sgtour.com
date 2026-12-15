import { NextResponse } from 'next/server'
import { stripe } from '@/lib/stripe'
import { createServiceClient } from '@/lib/supabase/service'
import { checkoutExpiresAt } from '@/lib/checkout-expiry'
import { closePaymentAttempt } from '@/lib/card-payment-server'
import {
  balanceLinkCharge,
  balanceLinkStage,
  type BalanceLinkCharge,
  loadBalanceLink,
  updateBalanceLink,
} from '@/lib/balance-link-server'

// Pays a balance link by US bank transfer (ACH): /pay/balance/[token] posts
// here, we create a Stripe Checkout Session for the balance (and any card fee
// an earlier payment missed; no fee on the balance itself) and redirect to
// it. The PaymentIntent carries the same metadata as the session, so the
// webhook can settle it (lib/balance-link-server.ts).

export async function POST(
  request: Request,
  { params }: { params: Promise<{ token: string }> },
) {
  const { token } = await params
  const loaded = await loadBalanceLink(token)
  if (!loaded) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const { row, link } = loaded

  let charge: BalanceLinkCharge
  try {
    charge = await balanceLinkCharge(stripe, row, link)
  } catch (error) {
    console.error('[balance-link] Could not work out the balance:', error)
    return NextResponse.redirect(new URL(`/pay/balance/${token}?error=checkout_failed`, request.url), 303)
  }
  const backWith = (error: string) =>
    NextResponse.redirect(`${charge.payUrl}?error=${error}`, 303)

  const stage = balanceLinkStage(row, link)
  if (stage !== 'payable') return backWith(stage === 'expired' ? 'expired' : 'already_paid')
  if (charge.balanceCents <= 0) return backWith('already_paid')

  // An earlier press (another tab) or card attempt: close it first so the
  // balance can't be paid twice — and stop if it was in fact paid.
  try {
    if ((await closePaymentAttempt(stripe, link.attemptId)) === 'paid') {
      return backWith('already_paid')
    }
  } catch (error) {
    console.error('[balance-link] Could not close the previous payment:', error)
    return backWith('checkout_failed')
  }

  const metadata = {
    ...charge.metadata,
    payment_method: 'ach',
    // The only fee here is a card fee an earlier payment missed.
    processing_fee: String(charge.missedFeeCents / 100),
  }
  let session
  try {
    session = await stripe.checkout.sessions.create({
      mode: 'payment',
      line_items: [
        {
          price_data: {
            currency: 'usd',
            product_data: { name: charge.description },
            unit_amount: charge.balanceCents,
          },
          quantity: 1,
        },
        ...(charge.missedFeeCents > 0
          ? [
              {
                price_data: {
                  currency: 'usd',
                  product_data: { name: 'Card fee not charged on an earlier payment' },
                  unit_amount: charge.missedFeeCents,
                },
                quantity: 1,
              },
            ]
          : []),
      ],
      expires_at: Math.min(checkoutExpiresAt(), Math.floor(Date.parse(link.expiresAt) / 1000)),
      success_url: `${charge.siteUrl}/checkout/custom/success`,
      cancel_url: charge.payUrl,
      customer_email: row.customer_email || undefined,
      payment_method_types: ['us_bank_account'],
      payment_method_options: {
        us_bank_account: {
          financial_connections: { permissions: ['payment_method' as const] },
        },
      },
      payment_intent_data: { description: charge.description, metadata },
      metadata,
    })
  } catch (error) {
    console.error('[balance-link] Failed to create checkout session:', error)
    return backWith('checkout_failed')
  }
  if (!session.url) return backWith('checkout_failed')

  if (!(await updateBalanceLink(createServiceClient(), row.id, link.token, { attemptId: session.id }))) {
    // A newer link replaced this one meanwhile.
    try {
      await stripe.checkout.sessions.expire(session.id)
    } catch (error) {
      console.error('[balance-link] Could not close session for a replaced link:', error)
    }
    return backWith('expired')
  }
  return NextResponse.redirect(session.url, 303)
}
