// Payments made outside the site (a wire, cash, a check, another app) and
// marked as paid by an admin: Admin → Payments → Complete payment
// (/api/admin/bookings/[id]/complete-payment).
//
// Kept in stripe_bookings.booking_details.paid_outside. There is nothing in
// Stripe behind it, so it can't be refunded from here and no card fee applies.
// Pure, shared by the browser and the server.

export interface OutsidePayment {
  /**
   * 'full': the whole trip price, on a booking nothing was paid on here.
   * 'balance': what was left after a deposit paid through Stripe.
   */
  part: 'full' | 'balance'
  /** ISO time the admin marked it paid */
  at: string
  /** Admin user id */
  by: string
  /** Paid toward the trip, in dollars (a missed card fee is not in it) */
  amount: number
  /** How it was paid, in the admin's words; the customer sees it in the email */
  method: string | null
}

export const OUTSIDE_PAYMENT_METHOD_MAX = 100

export function readOutsidePayment(bookingDetails: unknown): OutsidePayment | null {
  const value = (bookingDetails as any)?.paid_outside
  return value && typeof value === 'object' && typeof value.at === 'string'
    ? (value as OutsidePayment)
    : null
}

/** Nothing on this booking went through Stripe. */
export function isPaidEntirelyOutside(bookingDetails: unknown): boolean {
  return readOutsidePayment(bookingDetails)?.part === 'full'
}
