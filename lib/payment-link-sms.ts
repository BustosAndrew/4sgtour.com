import { bankOrCardAmountText } from '@/lib/booking-price'

/**
 * The text an SMS payment link goes out with (English only — Twilio's A2P
 * campaign is registered in English). Used when a customer asks for a link
 * at checkout (app/actions/send-payment-link.ts) and when an admin sends a
 * new one from Admin → Payments, so both read the same.
 */
export function paymentLinkSmsBody(options: {
  tripTitle: string
  payUrl: string
  /** Charged by this link (deposit or full price), before any card fee */
  amountCents: number
  /** Left after a deposit; 0 for a full payment */
  remainingCents: number
  cardFeePercent: number
  isFullPayment: boolean
  depositPercentage: number
  /** e.g. "February 15, 2027" — when the balance is auto-charged */
  autoChargeDateDisplay: string
}): string {
  const amountText = bankOrCardAmountText(options.amountCents, options.cardFeePercent)
  if (options.isFullPayment) {
    return `4 Seasons Golf Tour: Your payment link for ${options.tripTitle} is ready. Pay in full (${amountText}) here: ${options.payUrl} Reply STOP to opt out.`
  }
  const balanceText = bankOrCardAmountText(options.remainingCents, options.cardFeePercent)
  return `4 Seasons Golf Tour: Your payment link for ${options.tripTitle} is ready. Pay your ${options.depositPercentage}% deposit (${amountText}) here: ${options.payUrl} The remaining balance (${balanceText}) will be automatically charged to the same payment method on ${options.autoChargeDateDisplay}. Reply STOP to opt out.`
}
