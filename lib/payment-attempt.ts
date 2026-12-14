// What happened to a payment the customer started but that never got
// recorded as paid — in words an admin can act on. Admin → Payments shows it
// on every pending row ("Why isn't this paid?").
//
// Pure (no server imports) so the API route and the client list share the
// types. The Stripe lookup that fills it in is lib/payment-attempt-server.ts.

export type PaymentAttemptState =
  /** Stripe has the money (or a bank payment submitted) — not recorded here */
  | 'paid'
  /** The card was declined by the customer's bank */
  | 'declined'
  /** Stripe's fraud screening (Radar) blocked the card */
  | 'blocked'
  /** Waiting for the bank's security check (3-D Secure) the customer left */
  | 'authentication_pending'
  /** The customer failed or cancelled the bank's security check */
  | 'authentication_failed'
  /** A Stripe Checkout page (bank transfer) is still open and unpaid */
  | 'checkout_open'
  /** The Stripe Checkout page expired without a payment */
  | 'checkout_expired'
  /** An SMS payment link no one has used yet (no method chosen) */
  | 'link_not_used'
  /** Closed before anything was charged (no error recorded) */
  | 'cancelled'
  /** Couldn't be checked (Stripe unreachable, or not in this account) */
  | 'unknown'

export interface PaymentAttemptInfo {
  state: PaymentAttemptState
  /** One line: what happened */
  title: string
  /** The reason, as specific as Stripe allows */
  detail: string
  /** What the admin can do about it */
  advice: string
  /** Stripe's decline code or error code, for reference */
  code: string | null
  /** When the attempt failed or was made (ISO), if Stripe says */
  at: string | null
  /** The Stripe object id (pi_… / cs_…) */
  stripeId: string | null
  /** Link to it in the Stripe dashboard */
  stripeUrl: string | null
}

/**
 * Card decline codes, in plain English, with what to tell the customer.
 * https://docs.stripe.com/declines/codes — anything not listed falls back to
 * Stripe's own message.
 */
const DECLINES: Record<string, { reason: string; advice: string }> = {
  insufficient_funds: {
    reason: 'the card has insufficient funds or credit available',
    advice: 'Ask the customer to use another card, or pay by bank transfer.',
  },
  try_again_later: {
    reason: 'the bank declined it for now and said to try again later — often a temporary block or a large-purchase check',
    advice: 'Ask the customer to call their bank to approve the payment, then pay again from a new link.',
  },
  do_not_honor: {
    reason: 'the bank declined it without giving a reason ("do not honor")',
    advice: 'Ask the customer to call their bank to approve the payment, or use another card.',
  },
  generic_decline: {
    reason: 'the bank declined it without giving a reason',
    advice: 'Ask the customer to call their bank to approve the payment, or use another card.',
  },
  call_issuer: {
    reason: 'the bank asked the cardholder to call them',
    advice: 'Ask the customer to call their bank to approve the payment, then pay again from a new link.',
  },
  card_velocity_exceeded: {
    reason: "the card went over its bank's spending or transaction limit",
    advice: 'Ask the customer to have the limit raised, use another card, or pay by bank transfer.',
  },
  withdrawal_count_limit_exceeded: {
    reason: "the card went over its bank's transaction limit",
    advice: 'Ask the customer to have the limit raised, use another card, or pay by bank transfer.',
  },
  transaction_not_allowed: {
    reason: 'the bank does not allow this kind of purchase on this card (often foreign or online purchases)',
    advice: 'Ask the customer to call their bank to allow it, or use another card.',
  },
  card_not_supported: {
    reason: 'this card does not support this kind of purchase',
    advice: 'Ask the customer to use another card, or pay by bank transfer.',
  },
  currency_not_supported: {
    reason: 'the card does not support payments in US dollars',
    advice: 'Ask the customer to use another card, or pay by bank transfer.',
  },
  expired_card: {
    reason: 'the card has expired',
    advice: 'Ask the customer to pay again with a current card.',
  },
  incorrect_cvc: {
    reason: 'the security code (CVC) was wrong',
    advice: 'Ask the customer to pay again and check the security code.',
  },
  invalid_cvc: {
    reason: 'the security code (CVC) was wrong',
    advice: 'Ask the customer to pay again and check the security code.',
  },
  incorrect_number: {
    reason: 'the card number was wrong',
    advice: 'Ask the customer to pay again and check the card number.',
  },
  invalid_number: {
    reason: 'the card number was wrong',
    advice: 'Ask the customer to pay again and check the card number.',
  },
  incorrect_zip: {
    reason: 'the billing postal code did not match the card',
    advice: 'Ask the customer to pay again with the billing address their bank has on file.',
  },
  invalid_expiry_month: {
    reason: 'the expiry date was wrong',
    advice: 'Ask the customer to pay again and check the expiry date.',
  },
  invalid_expiry_year: {
    reason: 'the expiry date was wrong',
    advice: 'Ask the customer to pay again and check the expiry date.',
  },
  authentication_required: {
    reason: "the bank required its security check (3-D Secure), which can't be done without the customer",
    advice: 'Send the customer a payment link so they can pay and complete the check themselves.',
  },
  approve_with_id: {
    reason: 'the bank could not authorize the payment',
    advice: 'Ask the customer to try again; if it keeps failing, to call their bank.',
  },
  issuer_not_available: {
    reason: "the card's bank could not be reached",
    advice: 'Ask the customer to try again in a little while.',
  },
  processing_error: {
    reason: 'an error occurred while processing the card',
    advice: 'Ask the customer to try again in a little while.',
  },
  reenter_transaction: {
    reason: 'the bank asked for the payment to be tried again',
    advice: 'Ask the customer to pay again.',
  },
  lost_card: {
    reason: 'the card was reported lost',
    advice: 'Ask the customer to use another card. Do not share the reason with them in detail.',
  },
  stolen_card: {
    reason: 'the card was reported stolen',
    advice: 'Ask the customer to use another card. Do not share the reason with them in detail.',
  },
  pickup_card: {
    reason: 'the bank asked for the card to be retained (it may be reported lost or stolen)',
    advice: 'Ask the customer to use another card. Do not share the reason with them in detail.',
  },
  restricted_card: {
    reason: 'the card is restricted (it may be reported lost or stolen)',
    advice: 'Ask the customer to use another card. Do not share the reason with them in detail.',
  },
  fraudulent: {
    reason: 'the bank or Stripe suspects fraud',
    advice: 'Contact the customer before asking for another payment. Do not share the reason with them in detail.',
  },
  merchant_blacklist: {
    reason: "the card matched a block list in this Stripe account",
    advice: 'Check Stripe Radar before asking for another payment.',
  },
  no_action_taken: {
    reason: 'the bank declined it without giving a reason',
    advice: 'Ask the customer to call their bank, or use another card.',
  },
  not_permitted: {
    reason: 'the bank does not permit this payment',
    advice: 'Ask the customer to call their bank, or use another card.',
  },
  revocation_of_authorization: {
    reason: 'the cardholder has stopped payments to this business',
    advice: 'Contact the customer before asking for another payment.',
  },
  security_violation: {
    reason: 'the bank flagged a security problem',
    advice: 'Ask the customer to call their bank, or use another card.',
  },
  service_not_allowed: {
    reason: 'the bank does not allow this kind of purchase on this card',
    advice: 'Ask the customer to call their bank to allow it, or use another card.',
  },
  stop_payment_order: {
    reason: 'the cardholder has stopped payments to this business',
    advice: 'Contact the customer before asking for another payment.',
  },
  testmode_decline: {
    reason: 'a Stripe test card was used',
    advice: 'This was a test, not a real payment.',
  },
}

/** A decline or error code from Stripe, in plain English. */
export function describeDecline(
  code: string | null | undefined,
  stripeMessage?: string | null,
): { reason: string; advice: string } {
  const known = code ? DECLINES[code] : undefined
  if (known) return known
  const message = (stripeMessage || '').trim().replace(/\.$/, '')
  return {
    reason: message
      ? `the bank declined it: "${message}"`
      : 'the bank declined it without giving a reason',
    advice: 'Ask the customer to try again or use another card; if it keeps failing, to call their bank.',
  }
}

/**
 * A balance auto-charge's stored error (`stripe_bookings.last_charge_error`),
 * which is Stripe's message. The code isn't stored, so match the common
 * messages; otherwise show Stripe's words.
 */
export function describeChargeError(message: string | null | undefined): {
  reason: string
  advice: string
} | null {
  if (!message) return null
  const m = message.toLowerCase()
  const match = (code: string) => DECLINES[code]
  if (m.includes('insufficient funds')) return match('insufficient_funds')
  if (m.includes('expired')) return match('expired_card')
  if (m.includes('security code') || m.includes('cvc')) return match('incorrect_cvc')
  if (m.includes('authentication')) return match('authentication_required')
  if (m.includes('velocity') || m.includes('limit')) return match('card_velocity_exceeded')
  if (m.includes('not support')) return match('card_not_supported')
  if (m.includes('lost') || m.includes('stolen')) return match('lost_card')
  return describeDecline(null, message)
}

export function stripeDashboardUrl(id: string | null | undefined, livemode: boolean): string | null {
  if (!id) return null
  const base = livemode ? 'https://dashboard.stripe.com' : 'https://dashboard.stripe.com/test'
  return id.startsWith('pi_') ? `${base}/payments/${id}` : null
}
