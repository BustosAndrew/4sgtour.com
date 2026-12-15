import { getSiteUrl } from '@/lib/site-url'

// A link an admin gives a customer to pay a booking's remaining balance
// themselves (Admin → Payments → "Balance payment link"): for a saved card
// that was declined, a customer who wants to pay another way, or a booking
// with no saved card. The page is /pay/balance/[token]; the token is the
// credential, like /pay/[id]. Kept in booking_details.balance_link; making a
// new link replaces it, so only the newest one works. The server side is in
// lib/balance-link-server.ts. Pure: safe in the browser.

/** How long a balance link can be used. */
export const BALANCE_LINK_TTL_MS = 7 * 24 * 60 * 60 * 1000

export interface BalanceLink {
  token: string
  createdAt: string
  expiresAt: string
  createdBy: string | null
  /** When the admin last texted it, if ever */
  textedAt?: string | null
  /** The last bank session / card PaymentIntent started from it */
  attemptId?: string | null
}

/** What Admin → Payments shows about a booking's balance link. */
export interface AdminBalanceLink {
  url: string
  createdAt: string
  expiresAt: string
  textedAt: string | null
  expired: boolean
}

export const BALANCE_LINK_TOKEN = /^[A-Za-z0-9_-]{32,64}$/

export function readBalanceLink(bookingDetails: unknown): BalanceLink | null {
  const link = (bookingDetails as any)?.balance_link
  return link && typeof link.token === 'string' && BALANCE_LINK_TOKEN.test(link.token)
    ? (link as BalanceLink)
    : null
}

export function balanceLinkUrl(siteUrl: string | null | undefined, token: string): string {
  return `${(siteUrl || getSiteUrl()).replace(/\/+$/, '')}/pay/balance/${token}`
}

export function toAdminBalanceLink(
  bookingDetails: unknown,
  siteUrl: string | null | undefined,
  now = Date.now(),
): AdminBalanceLink | null {
  const link = readBalanceLink(bookingDetails)
  if (!link) return null
  return {
    url: balanceLinkUrl(siteUrl, link.token),
    createdAt: link.createdAt,
    expiresAt: link.expiresAt,
    textedAt: link.textedAt || null,
    expired: now > Date.parse(link.expiresAt),
  }
}
