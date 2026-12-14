import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { getUserType } from '@/lib/supabase/get-user-type'
import { mayHaveMissedCardFee, PAYMENT_COLUMNS, toAdminPayment } from '@/lib/admin-payments'
import { findMissedCardFee } from '@/lib/extra-charge'
import { stripe } from '@/lib/stripe'
import { describePaymentAttempt } from '@/lib/payment-attempt-server'
import { runWithConcurrency } from '@/lib/run-with-concurrency'

/**
 * GET /api/admin/payments — Admin → Payments.
 *
 * Every stripe_bookings row that is waiting for money or still owes it, plus
 * the ones paid in full: pending checkouts and texted links, bank payments
 * clearing, balances due (with their charge / due date) and paid bookings.
 * Cancelled and refunded bookings are managed in Admin → Inquiries; expired
 * and failed checkouts never took money and are left out.
 *
 * Every pending row is looked up in Stripe (read-only, a few at a time) so
 * the list can say why it isn't paid — declined and why, a bank check left
 * unfinished, paid but not recorded — and what to do about it.
 *
 * Paid bookings whose recorded card fees look short (mayHaveMissedCardFee)
 * are checked the same way: findMissedCardFee() reads the card each payment
 * was made with, and a fee still owed is added to what the card shows as
 * remaining (Charge now collects it).
 *
 * Cookie-bound client: RLS lets admins read stripe_bookings, so it is a
 * second gate after getUserType().
 */
const LISTED_STATUSES = ['pending', 'processing', 'confirmed', 'completed']

export async function GET() {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if ((await getUserType()) !== 'admin') {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const { data, error } = await supabase
    .from('stripe_bookings')
    .select(PAYMENT_COLUMNS)
    .in('status', LISTED_STATUSES)
    .order('created_at', { ascending: false })
    .limit(1000)

  if (error) {
    console.error('[admin-payments] Error loading payments:', error)
    return NextResponse.json({ error: 'Failed to load payments' }, { status: 500 })
  }

  const now = Date.now()
  const payments = (data || []).map((row) => toAdminPayment(row, now))
  const pending = payments.filter((p) =>
    ['awaiting_payment', 'stale', 'unrecorded_payment'].includes(p.stage),
  )
  await runWithConcurrency(
    pending.map((p) => async () => {
      p.attempt = await describePaymentAttempt(stripe, p.attemptId)
    }),
    5,
  )

  const rows = new Map((data || []).map((row: any) => [row.id, row]))
  const feeChecks = payments.filter(
    (p) =>
      ['balance_due', 'balance_clearing', 'paid_in_full'].includes(p.stage) &&
      mayHaveMissedCardFee(rows.get(p.id)),
  )
  await runWithConcurrency(
    feeChecks.map((p) => async () => {
      try {
        const missed = await findMissedCardFee(stripe, rows.get(p.id))
        p.missedCardFee = missed.shortfallCents > 0 ? missed : null
      } catch (error) {
        console.error(`[admin-payments] Could not check the card fee of ${p.id}:`, error)
      }
    }),
    5,
  )

  return NextResponse.json({ payments })
}
