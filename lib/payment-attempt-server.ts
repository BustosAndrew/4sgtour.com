import 'server-only'

import type Stripe from 'stripe'
import {
  describeDecline,
  stripeDashboardUrl,
  type PaymentAttemptInfo,
  type PaymentAttemptState,
} from '@/lib/payment-attempt'

/**
 * Asks Stripe what became of a payment attempt that is still 'pending' here,
 * and says why in words an admin can act on. `attemptId` is the row's
 * `stripe_checkout_session_id`: a Checkout Session (cs_…, bank transfers and
 * older card checkouts), a card-form PaymentIntent (pi_…), or the
 * `paylink_…` placeholder of an SMS link no one has used.
 *
 * Read-only. Never throws: a lookup that fails comes back as 'unknown'.
 */
export async function describePaymentAttempt(
  stripe: Stripe,
  attemptId: string | null | undefined,
): Promise<PaymentAttemptInfo> {
  if (!attemptId || attemptId.startsWith('paylink_')) {
    return info('link_not_used', {
      title: 'Payment link not used yet',
      detail:
        "The customer was texted a payment link but hasn't chosen bank transfer or card on it, so no payment was attempted.",
      advice:
        'Links work for 24 hours. If it has lapsed, send a new payment link.',
    })
  }

  try {
    if (attemptId.startsWith('pi_')) {
      const intent = await stripe.paymentIntents.retrieve(attemptId, {
        expand: ['latest_charge'],
      })
      return fromPaymentIntent(intent)
    }
    if (attemptId.startsWith('cs_')) {
      const session = await stripe.checkout.sessions.retrieve(attemptId, {
        expand: ['payment_intent', 'payment_intent.latest_charge'],
      })
      return fromCheckoutSession(session)
    }
  } catch (error: any) {
    if (error?.code === 'resource_missing') {
      return info('unknown', {
        title: 'Not found in Stripe',
        detail:
          "This payment isn't in the Stripe account this site uses (it may have been made in test mode or with another key), so it was never charged here.",
        advice: 'Cancel it, or send the customer a new payment link.',
        stripeId: attemptId,
      })
    }
    console.error(`[payment-attempt] Could not look up ${attemptId}:`, error?.message || error)
    return info('unknown', {
      title: "Couldn't check with Stripe",
      detail: 'Stripe could not be reached to see what happened to this payment.',
      advice: 'Refresh in a minute.',
      stripeId: attemptId,
    })
  }

  return info('unknown', {
    title: 'No payment attempt recorded',
    detail: 'This booking has no Stripe payment attached to it.',
    advice: 'Send the customer a new payment link, or cancel it.',
  })
}

function fromPaymentIntent(intent: Stripe.PaymentIntent): PaymentAttemptInfo {
  const stripeId = intent.id
  const stripeUrl = stripeDashboardUrl(intent.id, intent.livemode)
  const base = { stripeId, stripeUrl }
  const charge =
    intent.latest_charge && typeof intent.latest_charge === 'object'
      ? (intent.latest_charge as Stripe.Charge)
      : null

  if (['succeeded', 'processing', 'requires_capture'].includes(intent.status)) {
    return info('paid', {
      ...base,
      title: 'Paid in Stripe — not recorded here',
      detail:
        intent.status === 'processing'
          ? `Stripe has the customer's payment of ${usd(intent.amount)} and it is still clearing, but it was never recorded on this booking.`
          : `Stripe took the customer's payment of ${usd(intent.amount)}, but it was never recorded on this booking — Stripe's webhook message didn't reach the site.`,
      advice:
        "Don't ask the customer to pay again. In Stripe → Developers → Webhooks, check the endpoint listens to payment_intent.succeeded, then resend this payment's event so the booking is recorded.",
      at: charge?.created ? iso(charge.created) : iso(intent.created),
    })
  }

  if (intent.status === 'requires_action') {
    return info('authentication_pending', {
      ...base,
      title: "Waiting on the bank's security check",
      detail:
        "The customer's bank asked them to confirm the payment (3-D Secure — a code or an app prompt), and they didn't finish. Nothing has been charged.",
      advice:
        'Send the customer a new payment link and ask them to complete the bank check when it appears.',
      at: iso(intent.created),
    })
  }

  // Declined (we cancel a declined card-form payment straight away, so most
  // are 'canceled'; the reason survives on the failed charge).
  const error = intent.last_payment_error
  const outcome = charge?.status === 'failed' ? charge.outcome : null
  const declineCode =
    error?.decline_code || charge?.outcome?.reason || error?.code || charge?.failure_code || null

  if (outcome?.type === 'blocked') {
    return info('blocked', {
      ...base,
      title: "Blocked by Stripe's fraud screening",
      detail: `Stripe Radar blocked the card as high risk${outcome.reason ? ` (${outcome.reason.replace(/_/g, ' ')})` : ''}. Nothing was charged.`,
      advice: 'Check the payment in Stripe before asking the customer to pay again.',
      code: outcome.reason || 'blocked',
      at: charge?.created ? iso(charge.created) : iso(intent.created),
    })
  }

  if (error?.code === 'payment_intent_authentication_failure') {
    return info('authentication_failed', {
      ...base,
      title: "Failed the bank's security check",
      detail:
        "The customer didn't pass or cancelled their bank's 3-D Secure check, so the bank refused the payment. Nothing was charged.",
      advice: 'Send the customer a new payment link and ask them to complete the bank check.',
      code: error.code,
      at: charge?.created ? iso(charge.created) : iso(intent.created),
    })
  }

  if (error || charge?.status === 'failed') {
    const { reason, advice } = describeDecline(
      declineCode,
      error?.message || charge?.outcome?.seller_message || charge?.failure_message,
    )
    const card = charge?.payment_method_details?.card
    const cardText = card ? ` (${capitalize(card.brand)} ending ${card.last4}${card.funding ? `, ${card.funding}` : ''})` : ''
    return info('declined', {
      ...base,
      title: 'Card declined',
      detail: `The payment of ${usd(intent.amount)} was declined${cardText}: ${reason}. Nothing was charged, and the card wasn't saved, so it can't be charged again from here.`,
      advice,
      code: declineCode,
      at: charge?.created ? iso(charge.created) : iso(intent.created),
    })
  }

  if (intent.status === 'canceled') {
    return info('cancelled', {
      ...base,
      title: 'Closed before any charge',
      detail:
        'This payment attempt was closed before the card was charged — the customer left, or a newer attempt replaced it.',
      advice: 'Send the customer a new payment link if they still want to book.',
      at: intent.canceled_at ? iso(intent.canceled_at) : iso(intent.created),
    })
  }

  return info('cancelled', {
    ...base,
    title: 'Not completed',
    detail: "The customer started paying but didn't finish, and no charge was attempted.",
    advice: 'Send the customer a new payment link if they still want to book.',
    at: iso(intent.created),
  })
}

function fromCheckoutSession(session: Stripe.Checkout.Session): PaymentAttemptInfo {
  const intent =
    session.payment_intent && typeof session.payment_intent === 'object'
      ? (session.payment_intent as Stripe.PaymentIntent)
      : null
  const stripeId = intent?.id || session.id
  const stripeUrl = stripeDashboardUrl(intent?.id, session.livemode)
  const base = { stripeId, stripeUrl }

  if (session.status === 'complete') {
    const clearing = session.payment_status === 'unpaid'
    return info('paid', {
      ...base,
      title: 'Paid in Stripe — not recorded here',
      detail: clearing
        ? `The customer completed Stripe's checkout (${usd(session.amount_total || 0)}, bank transfer still clearing), but it was never recorded on this booking — Stripe's webhook message didn't reach the site.`
        : `The customer completed Stripe's checkout and paid ${usd(session.amount_total || 0)}, but it was never recorded on this booking — Stripe's webhook message didn't reach the site.`,
      advice:
        "Don't ask the customer to pay again. In Stripe → Developers → Webhooks, check the endpoint's delivery log and resend checkout.session.completed for this payment.",
      at: iso(session.created),
    })
  }

  // A failed attempt inside the checkout (cards on older checkouts).
  if (intent) {
    const described = fromPaymentIntent(intent)
    if (['declined', 'blocked', 'authentication_failed'].includes(described.state)) {
      return described
    }
  }

  if (session.status === 'open') {
    return info('checkout_open', {
      ...base,
      title: 'Checkout open, not paid yet',
      detail: `The customer opened Stripe's payment page (${usd(session.amount_total || 0)}) but hasn't paid. It closes on its own after 24 hours.`,
      advice: 'Give them time, or contact them. If it lapses, send a new payment link.',
      at: iso(session.created),
    })
  }

  return info('checkout_expired', {
    ...base,
    title: 'Checkout expired unpaid',
    detail:
      "The customer opened Stripe's payment page but didn't pay before it expired. Nothing was charged.",
    advice: 'Send the customer a new payment link if they still want to book.',
    at: session.expires_at ? iso(session.expires_at) : iso(session.created),
  })
}

function info(
  state: PaymentAttemptState,
  fields: Partial<PaymentAttemptInfo> & Pick<PaymentAttemptInfo, 'title' | 'detail' | 'advice'>,
): PaymentAttemptInfo {
  return {
    state,
    code: null,
    at: null,
    stripeId: null,
    stripeUrl: null,
    ...fields,
  }
}

function iso(seconds: number) {
  return new Date(seconds * 1000).toISOString()
}

function usd(cents: number) {
  return `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

function capitalize(text: string | null | undefined) {
  if (!text) return 'Card'
  return text.charAt(0).toUpperCase() + text.slice(1)
}
