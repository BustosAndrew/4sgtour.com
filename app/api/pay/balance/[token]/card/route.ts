import { NextResponse } from 'next/server'
import { stripe } from '@/lib/stripe'
import { createServiceClient } from '@/lib/supabase/service'
import {
  quoteCardPayment,
  type CardPaymentRequest,
  type CardPaymentResponse,
} from '@/lib/card-payment'
import {
  closePaymentAttempt,
  readConfirmationTokenCard,
  startCardPayment,
} from '@/lib/card-payment-server'
import {
  balanceLinkCharge,
  balanceLinkStage,
  loadBalanceLink,
  recordBalancePayment,
  updateBalanceLink,
} from '@/lib/balance-link-server'

// The card form on /pay/balance/[token]: quotes the card the customer
// entered — the remaining balance, the booking's credit card fee on it for a
// credit card (none for debit or prepaid), and any card fee an earlier
// payment missed — and, once they accept that total, charges it. Public, like
// the page: the unguessable token is the credential. See
// lib/balance-link-server.ts for how the payment is recorded.

export async function POST(
  request: Request,
  { params }: { params: Promise<{ token: string }> },
) {
  const { token } = await params
  const body = (await request.json().catch(() => null)) as CardPaymentRequest | null
  const reply = (response: CardPaymentResponse) => NextResponse.json(response)
  if (!body || typeof body.confirmationTokenId !== 'string') {
    return reply({ ok: false, code: 'failed' })
  }

  const loaded = await loadBalanceLink(token)
  if (!loaded) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const { row, link } = loaded
  const stage = balanceLinkStage(row, link)
  if (stage !== 'payable') {
    return reply({ ok: false, code: stage === 'expired' ? 'expired' : 'already_paid' })
  }

  try {
    const charge = await balanceLinkCharge(stripe, row, link)
    if (charge.balanceCents <= 0) return reply({ ok: false, code: 'already_paid' })
    const card = await readConfirmationTokenCard(stripe, body.confirmationTokenId)
    if (!card) return reply({ ok: false, code: 'not_a_card' })
    const base = quoteCardPayment(card, charge.balanceCents, charge.feePercent)
    const quote = {
      ...base,
      missedFeeCents: charge.missedFeeCents,
      totalCents: base.totalCents + charge.missedFeeCents,
    }
    if (body.confirmTotalCents !== quote.totalCents) {
      return reply({
        ok: true,
        status: 'quote',
        quote,
        changed: body.confirmTotalCents !== undefined,
      })
    }

    const service = createServiceClient()
    const result = await startCardPayment(stripe, {
      confirmationTokenId: body.confirmationTokenId,
      quote,
      bookingFeePercent: charge.feePercent,
      description: charge.description,
      metadata: charge.metadata,
      beforeConfirm: async (paymentIntentId) => {
        // A bank session or earlier card attempt from this link (another
        // tab): close it so the balance can't be paid twice.
        if ((await closePaymentAttempt(stripe, link.attemptId)) === 'paid') return 'already_paid'
        // Paid meanwhile another way (the daily charge, an admin)?
        const fresh = await loadFresh(service, row.id)
        if (!fresh || fresh.remaining_balance_charged) return 'already_paid'
        if (!(await updateBalanceLink(service, row.id, link.token, { attemptId: paymentIntentId }))) {
          return 'expired' // a newer link replaced this one
        }
        return null
      },
    })

    // Charged without 3-D Secure: record it now rather than wait for the
    // webhook (which records it too; only the first update applies).
    if (result.ok && result.status === 'succeeded' && result.paymentIntentId) {
      try {
        await recordBalancePayment(
          stripe,
          service,
          await stripe.paymentIntents.retrieve(result.paymentIntentId),
        )
      } catch (error) {
        console.error('[balance-link] Could not record the card payment now (the webhook will):', error)
      }
    }
    return reply(result)
  } catch (error) {
    console.error('[balance-link] Card payment failed:', error)
    return reply({ ok: false, code: 'failed' })
  }
}

async function loadFresh(service: ReturnType<typeof createServiceClient>, id: string) {
  const { data } = await service
    .from('stripe_bookings')
    .select('remaining_balance_charged')
    .eq('id', id)
    .maybeSingle()
  return data
}
