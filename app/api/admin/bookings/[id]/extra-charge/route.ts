import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createServiceClient } from '@/lib/supabase/service'
import { getUserType } from '@/lib/supabase/get-user-type'
import { createBalanceChargeStripe } from '@/lib/balance-charge'
import { describeDecline } from '@/lib/payment-attempt'
import {
  chargeExtra,
  EXTRA_CHARGE_MAX_CENTS,
  EXTRA_CHARGE_MIN_CENTS,
  findMissedCardFee,
  quoteExtraCharge,
} from '@/lib/extra-charge'

/**
 * Admin → Payments → "Charge extra amount" — admin only.
 *
 * GET  ?amount=<dollars>&fee=1  → the quote: amount, card fee (only with
 *      fee=1, and only for a credit card), total and the saved method.
 * GET  ?missedFee=1 → findMissedCardFee(): each payment taken, the fee its
 *      card owed, the fee charged, and the shortfall still owed.
 * POST { amountCents, applyFee, reason, requestId, confirmTotalCents, kind }
 *      → charges the saved payment method, only if the total still equals
 *      confirmTotalCents (otherwise returns the new quote, charging nothing).
 *      kind 'missed_card_fee' is re-checked here: never more than the
 *      shortfall, and never a fee on top of the fee.
 *
 * The amount comes from the admin, so it is bounded and the reason is
 * required (it goes on the customer's receipt). requestId is generated when
 * the dialog opens and becomes the Stripe idempotency key: one dialog can
 * charge at most once. See lib/extra-charge.ts.
 */
const CHARGEABLE_STATUSES = ['confirmed', 'completed']
const REQUEST_ID = /^[0-9a-f-]{16,64}$/i

async function loadBooking(id: string) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) }
  if ((await getUserType()) !== 'admin') {
    return { error: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) }
  }
  const service = createServiceClient()
  const { data: booking, error } = await service
    .from('stripe_bookings')
    .select('*')
    .eq('id', id)
    .maybeSingle()
  if (error) {
    console.error('[extra-charge] Error loading booking:', error)
    return { error: NextResponse.json({ error: 'Failed to load the booking' }, { status: 500 }) }
  }
  if (!booking) return { error: NextResponse.json({ error: 'Booking not found' }, { status: 404 }) }
  if (!CHARGEABLE_STATUSES.includes(booking.status)) {
    return {
      error: NextResponse.json(
        { error: 'Only paid bookings can be charged an extra amount.' },
        { status: 409 },
      ),
    }
  }
  if (!booking.stripe_customer_id || !booking.stripe_payment_method_id) {
    return {
      error: NextResponse.json(
        { error: 'No card or bank account is saved on this booking, so it cannot be charged from here.' },
        { status: 409 },
      ),
    }
  }
  return { user, service, booking }
}

function amountError(amountCents: number): string | null {
  if (!Number.isInteger(amountCents) || amountCents < EXTRA_CHARGE_MIN_CENTS) {
    return 'Enter an amount of at least $0.50.'
  }
  if (amountCents > EXTRA_CHARGE_MAX_CENTS) return 'That amount is too large to charge from here.'
  return null
}

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const loaded = await loadBooking(id)
  if (loaded.error) return loaded.error

  const url = new URL(request.url)
  if (url.searchParams.get('missedFee') === '1') {
    try {
      const missedFee = await findMissedCardFee(createBalanceChargeStripe(), loaded.booking)
      return NextResponse.json({ missedFee })
    } catch (error) {
      console.error('[extra-charge] Could not check for a missed card fee:', error)
      return NextResponse.json(
        { error: 'Could not read the payments from Stripe to check the card fee.' },
        { status: 502 },
      )
    }
  }

  const amountCents = Math.round(Number(url.searchParams.get('amount')) * 100)
  const problem = amountError(amountCents)
  if (problem) return NextResponse.json({ error: problem }, { status: 400 })

  try {
    const quote = await quoteExtraCharge(
      createBalanceChargeStripe(),
      loaded.booking,
      amountCents,
      url.searchParams.get('fee') === '1',
    )
    return NextResponse.json({ quote })
  } catch (error: any) {
    console.error('[extra-charge] Could not quote:', error)
    return NextResponse.json(
      { error: 'Could not look up the saved payment method in Stripe. Try again.' },
      { status: 502 },
    )
  }
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const loaded = await loadBooking(id)
  if (loaded.error) return loaded.error
  const { user, service, booking } = loaded

  const body = await request.json().catch(() => ({}))
  const amountCents = Number(body?.amountCents)
  const reason = String(body?.reason || '').trim()
  const requestId = String(body?.requestId || '')
  const kind = body?.kind === 'missed_card_fee' ? 'missed_card_fee' : 'other'
  // A missed fee is itself the fee: nothing is added on top of it.
  const applyFee = kind === 'other' && body?.applyFee === true
  const problem = amountError(amountCents)
  if (problem) return NextResponse.json({ error: problem }, { status: 400 })
  if (reason.length < 3 || reason.length > 200) {
    return NextResponse.json(
      { error: 'Enter what the charge is for (3–200 characters); the customer sees it on their receipt.' },
      { status: 400 },
    )
  }
  if (!REQUEST_ID.test(requestId)) {
    return NextResponse.json({ error: 'Reopen the dialog and try again.' }, { status: 400 })
  }

  const stripe = createBalanceChargeStripe()
  if (kind === 'missed_card_fee') {
    let shortfallCents: number
    try {
      shortfallCents = (await findMissedCardFee(stripe, booking)).shortfallCents
    } catch (error) {
      console.error('[extra-charge] Could not check for a missed card fee:', error)
      return NextResponse.json(
        { error: 'Could not read the payments from Stripe to check the card fee. Nothing was charged.' },
        { status: 502 },
      )
    }
    if (amountCents > shortfallCents) {
      return NextResponse.json(
        {
          error:
            shortfallCents > 0
              ? `Only ${(shortfallCents / 100).toFixed(2)} USD of card fee is still owed. Nothing was charged.`
              : 'No card fee is owed on this booking any more. Nothing was charged.',
          code: 'missed_fee_changed',
        },
        { status: 409 },
      )
    }
  }
  let quote
  try {
    quote = await quoteExtraCharge(stripe, booking, amountCents, applyFee)
  } catch (error) {
    console.error('[extra-charge] Could not quote:', error)
    return NextResponse.json(
      { error: 'Could not look up the saved payment method in Stripe. Nothing was charged.' },
      { status: 502 },
    )
  }
  if (quote.totalCents !== Number(body?.confirmTotalCents)) {
    return NextResponse.json(
      {
        error: 'The total changed (the saved payment method was updated). Check the new total and confirm again.',
        code: 'quote_changed',
        quote,
      },
      { status: 409 },
    )
  }

  try {
    const { charge } = await chargeExtra(stripe, service, booking, quote, {
      reason,
      adminId: user.id,
      requestId,
      kind,
    })
    if (charge.status === 'failed') {
      return NextResponse.json(
        { error: 'Stripe did not complete the charge. Nothing was taken; check the payment in Stripe.' },
        { status: 402 },
      )
    }
    console.log(
      `[extra-charge] ${charge.paymentIntentId} for booking ${id}: ${charge.totalCents} cents, ${charge.status}, by ${user.id}`,
    )
    return NextResponse.json({ success: true, charge })
  } catch (error: any) {
    const code = error?.decline_code || error?.code || null
    if (error?.type === 'StripeCardError' || error?.code === 'authentication_required') {
      const { reason: why, advice } =
        error?.code === 'authentication_required'
          ? {
              reason: "the customer's bank requires them to confirm this payment themselves (3-D Secure)",
              advice: 'It cannot be charged without the customer; ask them to pay another way.',
            }
          : describeDecline(code, error?.message)
      console.warn(`[extra-charge] Declined for booking ${id}: ${code}`)
      return NextResponse.json(
        { error: `Declined: ${why}. Nothing was charged. ${advice}`, code },
        { status: 402 },
      )
    }
    if (error?.type === 'StripeIdempotencyError') {
      return NextResponse.json(
        { error: 'This dialog already made a charge. Close it and refresh to see the result.' },
        { status: 409 },
      )
    }
    console.error(`[extra-charge] Charge failed for booking ${id}:`, error)
    return NextResponse.json(
      { error: `Stripe could not make the charge: ${error?.message || 'unknown error'}. Nothing was recorded.` },
      { status: 502 },
    )
  }
}
