import { SiteHeaderWrapper } from '@/components/site-header-wrapper'
import { SiteFooter } from '@/components/site-footer'
import { AnimatedButton } from '@/components/ui/animated-button'
import { CardPayOption } from '@/components/payments/card-pay-option'
import { notFound } from 'next/navigation'
import { AlertCircle, Building2, CheckCircle2, CreditCard } from 'lucide-react'
import type { Metadata } from 'next'
import { stripe } from '@/lib/stripe'
import { getServerLocale, getServerTranslations } from '@/lib/i18n/server'
import {
  balanceLinkCharge,
  balanceLinkStage,
  loadBalanceLink,
  type BalanceLinkCharge,
} from '@/lib/balance-link-server'
import { cardFeeCents, formatFeePercent } from '@/lib/booking-price'
import { parseCalendarDate, toCalendarDate } from '@/lib/calendar-date'
import { getSupportEmail } from '@/lib/site-email'

// A balance payment link from Admin → Payments (lib/balance-link.ts), usually
// opened signed out. The customer pays the remaining balance by bank transfer
// (a Stripe Checkout page) or by card in the card form here, which reads the
// card first: a credit card adds the booking's fee on the balance, a debit or
// prepaid card none. A card fee an earlier payment missed is added either way.

export const metadata: Metadata = {
  title: 'Payment | 4 Seasons Golf Tour',
  robots: { index: false, follow: false, nocache: true },
}

export const dynamic = 'force-dynamic'

function formatMoney(cents: number) {
  return `$${(cents / 100).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`
}

const ERROR_KEYS: Record<string, string> = {
  already_paid: 'errorAlreadyPaid',
  expired: 'errorExpired',
  checkout_failed: 'errorCheckoutFailed',
}

export default async function BalancePaymentPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>
  searchParams: Promise<{ error?: string }>
}) {
  const { token } = await params
  const { error: errorCode } = await searchParams
  const loaded = await loadBalanceLink(token)
  if (!loaded) notFound()
  const { row, link } = loaded

  const t = await getServerTranslations('paymentLink')
  const locale = await getServerLocale()
  const dateFormat = new Intl.DateTimeFormat(
    locale === 'ko' ? 'ko-KR' : locale === 'de' ? 'de-DE' : 'en-US',
    { year: 'numeric', month: 'long', day: 'numeric' },
  )
  const formatDate = (value: unknown) => {
    const date = toCalendarDate(value)
    return date ? dateFormat.format(parseCalendarDate(date)) : ''
  }

  const stage = balanceLinkStage(row, link)
  let charge: BalanceLinkCharge | null = null
  if (stage === 'payable') {
    try {
      charge = await balanceLinkCharge(stripe, row, link)
    } catch (error) {
      console.error('[balance-link] Could not work out the balance for the page:', error)
    }
  }

  const details = row.booking_details || {}
  const supportEmail = getSupportEmail(row.site_url)
  const errorKey = errorCode ? ERROR_KEYS[errorCode] : undefined
  const travelDates = [formatDate(details.start_date), formatDate(details.end_date)]
    .filter(Boolean)
    .join(' – ')
  const bankCents = charge ? charge.balanceCents + charge.missedFeeCents : 0
  const feeCents = charge ? cardFeeCents(charge.balanceCents, charge.feePercent) : 0
  const rate = charge ? formatFeePercent(charge.feePercent) : ''
  // Bank transfer, debit and prepaid cards pay no fee on the balance; a
  // credit card pays the booking's fee on it. Both totals are shown up front.
  const creditTotalCents = bankCents + feeCents

  const optionNote = (Icon: typeof CreditCard, note: string) => (
    <p className="flex items-center gap-2 text-sm text-muted-foreground">
      <Icon className="h-4 w-4 shrink-0" />
      {note}
    </p>
  )

  const statusPanel = (title: string, message: string) => (
    <div className="rounded-lg bg-emerald-50 p-4 text-emerald-800">
      <div className="flex items-start gap-3">
        <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" />
        <div>
          <p className="font-semibold">{title}</p>
          <p className="mt-1 text-sm opacity-90">{message}</p>
        </div>
      </div>
    </div>
  )

  return (
    <div className="min-h-screen bg-background">
      <SiteHeaderWrapper />
      <main className="container max-w-xl px-4 pt-28 pb-16 sm:px-6 lg:pt-32">
        <p className="text-sm font-medium uppercase tracking-wider text-muted-foreground">
          {t('balanceEyebrow')}
        </p>
        <h1 className="mt-2 font-serif text-2xl font-bold sm:text-3xl">
          {row.trip_title || details.trip_title}
        </h1>
        {row.customer_name && (
          <p className="mt-1 text-sm text-muted-foreground">
            {t('preparedFor', { name: row.customer_name })}
          </p>
        )}

        <dl className="mt-6 space-y-2 border-y border-border py-4 text-sm">
          {details.package_name && (
            <div className="flex justify-between gap-4">
              <dt className="text-muted-foreground">{t('package')}</dt>
              <dd className="text-right font-medium">{details.package_name}</dd>
            </div>
          )}
          {travelDates && (
            <div className="flex justify-between gap-4">
              <dt className="text-muted-foreground">{t('travelDates')}</dt>
              <dd className="text-right font-medium">{travelDates}</dd>
            </div>
          )}
          {charge && (
            <>
              <div className="flex justify-between gap-4">
                <dt className="text-muted-foreground">{t('remainingBalance')}</dt>
                <dd className="text-right text-lg font-bold">{formatMoney(charge.balanceCents)}</dd>
              </div>
              {charge.missedFeeCents > 0 && (
                <div className="flex justify-between gap-4">
                  <dt className="text-muted-foreground">{t('missedFee')}</dt>
                  <dd className="text-right font-medium">{formatMoney(charge.missedFeeCents)}</dd>
                </div>
              )}
              {creditTotalCents > bankCents && (
                <>
                  <div className="flex justify-between gap-4 border-t border-border pt-2">
                    <dt className="font-medium">{t('totalNonCredit')}</dt>
                    <dd className="text-right text-lg font-bold">{formatMoney(bankCents)}</dd>
                  </div>
                  <div className="flex justify-between gap-4">
                    <dt className="font-medium">{t('totalCredit', { rate })}</dt>
                    <dd className="text-right text-lg font-bold">{formatMoney(creditTotalCents)}</dd>
                  </div>
                </>
              )}
            </>
          )}
        </dl>

        <div className="mt-6 space-y-5">
          {errorKey && (
            <div
              role="alert"
              className="flex gap-3 rounded border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800"
            >
              <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" />
              <p>{t(errorKey)}</p>
            </div>
          )}

          {stage === 'payable' && !charge && (
            <div role="alert" className="rounded border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
              {t('balanceUnavailable')}
            </div>
          )}

          {stage === 'payable' && charge && (
            <>
              {/* A plain form POST: works without JavaScript; the route
                  creates a Stripe bank-transfer session and redirects to it. */}
              <form action={`/api/pay/balance/${token}/checkout`} method="post" className="space-y-2">
                <AnimatedButton
                  type="submit"
                  startColor="#274C77"
                  endColor="#1a3a5c"
                  hoverText={t('letsGo')}
                  className="w-full"
                >
                  {t('payByBank', { amount: formatMoney(bankCents) })}
                </AnimatedButton>
                {optionNote(Building2, t('bankNote'))}
              </form>
              <div className="space-y-2">
                <CardPayOption
                  label={
                    creditTotalCents > bankCents
                      ? t('payByCardSplit', { debit: formatMoney(bankCents), credit: formatMoney(creditTotalCents) })
                      : t('payByCard', { amount: formatMoney(bankCents) })
                  }
                  hoverText={t('letsGo')}
                  colors={{ start: '#6096BA', end: '#4a7a9e' }}
                  buttonClassName="w-full"
                  endpoint={`/api/pay/balance/${token}/card`}
                  successUrl="/checkout/custom/success"
                  amountCents={charge.balanceCents}
                  feePercent={charge.feePercent}
                  billingName={row.customer_name || undefined}
                  billingEmail={row.customer_email || undefined}
                />
                {optionNote(
                  CreditCard,
                  feeCents > 0
                    ? t('cardSplitNote', {
                        debit: formatMoney(bankCents),
                        credit: formatMoney(creditTotalCents),
                        rate,
                      })
                    : t('cardNoteNoFee'),
                )}
              </div>
              <p className="text-xs text-muted-foreground">{t('secureNote')}</p>
            </>
          )}

          {stage === 'paid' && statusPanel(t('paidTitle'), t('balancePaidMessage'))}
          {stage === 'processing' && statusPanel(t('processingTitle'), t('processingMessage'))}
          {stage === 'expired' && (
            <div className="rounded-lg bg-muted p-4 text-sm">
              <p className="font-semibold">{t('balanceExpiredTitle')}</p>
              <p className="mt-1 text-muted-foreground">
                {t('balanceExpiredMessage')}{' '}
                <a href={`mailto:${supportEmail}`} className="text-[#274C77] underline">
                  {supportEmail}
                </a>
              </p>
            </div>
          )}
        </div>
      </main>
      <SiteFooter />
    </div>
  )
}
