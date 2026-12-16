"use client"

import { useEffect, useMemo, useState } from "react"
import { Card } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle,
  Copy,
  CreditCard,
  ExternalLink,
  Info,
  Link2,
  Mail,
  RefreshCw,
  Search,
  Send,
  XCircle,
} from "lucide-react"
import { parseCalendarDate } from "@/lib/calendar-date"
import { todayUtc, type AdminPayment, type PaymentStage } from "@/lib/admin-payments"
import type { AdminBalanceLink } from "@/lib/balance-link"
import { describeChargeError, type PaymentAttemptInfo } from "@/lib/payment-attempt"
import type { BalanceChargeQuote } from "@/lib/balance-charge"
import { OUTSIDE_PAYMENT_METHOD_MAX } from "@/lib/outside-payment"
import { CardFeeSettings } from "@/components/admin/card-fee-settings"

type Filter = "pending" | "balance_due" | "clearing" | "paid" | "all"

const FILTERS: { value: Filter; label: string }[] = [
  { value: "pending", label: "Pending" },
  { value: "balance_due", label: "Balance due" },
  { value: "clearing", label: "Clearing" },
  { value: "paid", label: "Paid in full" },
  { value: "all", label: "All" },
]

function inFilter(stage: PaymentStage, filter: Filter) {
  switch (filter) {
    case "pending":
      return stage === "awaiting_payment" || stage === "stale" || stage === "unrecorded_payment"
    case "balance_due":
      return stage === "balance_due"
    case "clearing":
      return stage === "clearing" || stage === "balance_clearing"
    case "paid":
      return stage === "paid_in_full"
    default:
      return true
  }
}

const STAGE_BADGE: Record<PaymentStage, { label: string; className: string }> = {
  unrecorded_payment: {
    label: "Paid in Stripe — not recorded",
    className: "bg-red-500/10 text-red-700 border-red-500/20",
  },
  awaiting_payment: {
    label: "Awaiting payment",
    className: "bg-yellow-500/10 text-yellow-700 border-yellow-500/20",
  },
  stale: {
    label: "Not paid — lapsed",
    className: "bg-gray-500/10 text-gray-700 border-gray-500/20",
  },
  clearing: {
    label: "Bank payment clearing",
    className: "bg-amber-500/10 text-amber-700 border-amber-500/20",
  },
  balance_clearing: {
    label: "Balance clearing",
    className: "bg-amber-500/10 text-amber-700 border-amber-500/20",
  },
  balance_due: {
    label: "Balance due",
    className: "bg-blue-500/10 text-blue-700 border-blue-500/20",
  },
  paid_in_full: {
    label: "Paid in full",
    className: "bg-green-500/10 text-green-700 border-green-500/20",
  },
}

function money(amount: number) {
  return `$${Number(amount || 0).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`
}

function formatDate(value: string | null) {
  if (!value) return null
  const date = /^\d{4}-\d{2}-\d{2}$/.test(value) ? parseCalendarDate(value) : new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" })
}

function methodLabel(payment: AdminPayment) {
  if (payment.paidOutside?.part === "full") return payment.paidOutside.method || "Paid outside the site"
  if (payment.isSmsLink && payment.paymentMethod === "sms_link") return "SMS link (method not chosen yet)"
  switch (payment.paymentMethod) {
    case "card":
      return "Card"
    case "us_bank_account":
    case "ach":
      return "Bank transfer (ACH)"
    case "sms_link":
      return "Payment link"
    default:
      return payment.paymentMethod || "—"
  }
}

/**
 * A pending attempt for the whole trip price, not a deposit. The row keeps the
 * trip's deposit percentage even when the customer chose to pay in full, so
 * go by the amount.
 */
function isFullPaymentAttempt(payment: AdminPayment) {
  return !payment.depositPercentage || payment.depositPercentage >= 100 || payment.paymentAmount >= payment.tripTotal - 0.005
}

/** A card fee an earlier payment missed, still owed (0 if none), in dollars. */
function missedFeeDollars(payment: AdminPayment) {
  return (payment.missedCardFee?.shortfallCents ?? 0) / 100
}

/** How the remaining balance will be collected, in a sentence. */
function scheduleText(payment: AdminPayment) {
  if (payment.stage !== "balance_due") return null
  if (payment.autoChargeDate && payment.hasSavedPaymentMethod) {
    // Not charged yet in either case — the balance above is still owed.
    return payment.autoChargeDate <= todayUtc()
      ? `Not charged yet — it was scheduled for ${formatDate(payment.autoChargeDate)}, so the next daily run (08:00 UTC) charges it to the saved payment method. Change the charge date to stop that.`
      : `Will be charged automatically on ${formatDate(payment.autoChargeDate)} to the saved payment method (not charged yet)`
  }
  if (payment.hasSavedPaymentMethod) {
    return payment.chargeAttempts > 0
      ? "Automatic charging stopped after declined attempts — set a new date to try again"
      : payment.dueDate
        ? `Not charged automatically — due ${formatDate(payment.dueDate)}`
        : "Not charged automatically, and no due date set"
  }
  return payment.dueDate
    ? `Due ${formatDate(payment.dueDate)} — the customer pays it (no saved card)`
    : "No saved card and no due date — set one so the customer is reminded"
}

export function PaymentsList() {
  const [payments, setPayments] = useState<AdminPayment[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [filter, setFilter] = useState<Filter>("pending")
  const [query, setQuery] = useState("")

  const [cancelTarget, setCancelTarget] = useState<AdminPayment | null>(null)
  const [scheduleTarget, setScheduleTarget] = useState<AdminPayment | null>(null)
  const [chargeTarget, setChargeTarget] = useState<AdminPayment | null>(null)
  const [linkTarget, setLinkTarget] = useState<AdminPayment | null>(null)
  const [recordTarget, setRecordTarget] = useState<AdminPayment | null>(null)
  const [completeTarget, setCompleteTarget] = useState<AdminPayment | null>(null)
  const [balanceLinkTarget, setBalanceLinkTarget] = useState<AdminPayment | null>(null)

  const load = async () => {
    // (also called after a refused cancel, which may have flagged a row)
    setLoading(true)
    setLoadError(null)
    try {
      const response = await fetch("/api/admin/payments", { cache: "no-store" })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(data.error || "Failed to load payments")
      setPayments(data.payments || [])
    } catch (error: any) {
      console.error("[admin-payments] Load failed:", error)
      setLoadError(error?.message || "Failed to load payments")
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    load()
  }, [])

  const totals = useMemo(() => {
    let pendingCount = 0
    let pendingAmount = 0
    let clearing = 0
    let dueCount = 0
    let due = 0
    let received = 0
    for (const p of payments) {
      if (p.stage === "awaiting_payment") {
        pendingCount++
        pendingAmount += p.amountDueNow
      }
      clearing += p.clearingAmount
      if (p.stage === "balance_due") {
        dueCount++
        due += p.remaining + missedFeeDollars(p)
      }
      received += p.totalReceived
    }
    return { pendingCount, pendingAmount, clearing, dueCount, due, received }
  }, [payments])

  const counts = useMemo(() => {
    const result = {} as Record<Filter, number>
    for (const f of FILTERS) result[f.value] = payments.filter((p) => inFilter(p.stage, f.value)).length
    return result
  }, [payments])

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase()
    return payments.filter((p) => {
      if (!inFilter(p.stage, filter)) return false
      if (!q) return true
      return [p.customerName, p.customerEmail, p.customerPhone || "", p.tripTitle, p.packageName || ""]
        .join(" ")
        .toLowerCase()
        .includes(q)
    })
  }, [payments, filter, query])

  const replace = (updated: AdminPayment) =>
    setPayments((prev) => prev.map((p) => (p.id === updated.id ? updated : p)))

  if (loading && payments.length === 0) {
    return <div className="py-8 text-center">Loading payments...</div>
  }

  return (
    <>
      <CardFeeSettings />

      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <SummaryTile
          label="Awaiting payment"
          value={money(totals.pendingAmount)}
          hint={`${totals.pendingCount} open checkout${totals.pendingCount === 1 ? "" : "s"} or link${totals.pendingCount === 1 ? "" : "s"}`}
        />
        <SummaryTile label="Clearing (bank)" value={money(totals.clearing)} hint="Submitted, not settled" />
        <SummaryTile
          label="Balances still owed"
          value={money(totals.due)}
          hint={`${totals.dueCount} booking${totals.dueCount === 1 ? "" : "s"}`}
        />
        <SummaryTile label="Received" value={money(totals.received)} hint="Incl. card fees, active bookings" />
      </div>

      <div className="mb-4 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap rounded-lg border border-input bg-background p-1">
          {FILTERS.map((option) => (
            <button
              key={option.value}
              onClick={() => setFilter(option.value)}
              className={`rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
                filter === option.value
                  ? "bg-primary text-primary-foreground"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {option.label} ({counts[option.value]})
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2">
          <div className="relative flex-1 lg:w-72">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search name, email, trip"
              className="pl-9"
            />
          </div>
          <Button variant="outline" size="icon" onClick={load} disabled={loading} title="Refresh">
            <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
          </Button>
        </div>
      </div>

      {loadError && (
        <Card className="mb-4 border-red-500/30 bg-red-500/5 p-4 text-sm text-red-700">{loadError}</Card>
      )}

      <div className="space-y-4">
        {visible.length === 0 ? (
          <Card className="p-8 text-center text-muted-foreground">
            {query ? "Nothing matches your search." : "Nothing here right now."}
          </Card>
        ) : (
          visible.map((payment) => (
            <PaymentCard
              key={payment.id}
              payment={payment}
              onCancel={() => setCancelTarget(payment)}
              onSchedule={() => setScheduleTarget(payment)}
              onChargeNow={() => setChargeTarget(payment)}
              onSendLink={() => setLinkTarget(payment)}
              onRecord={() => setRecordTarget(payment)}
              onComplete={() => setCompleteTarget(payment)}
              onBalanceLink={() => setBalanceLinkTarget(payment)}
            />
          ))
        )}
      </div>

      <BalanceLinkDialog
        payment={balanceLinkTarget}
        onClose={() => setBalanceLinkTarget(null)}
        onChanged={(id, link) => {
          setPayments((prev) => prev.map((p) => (p.id === id ? { ...p, balanceLink: link } : p)))
          setBalanceLinkTarget((prev) => (prev && prev.id === id ? { ...prev, balanceLink: link } : prev))
        }}
      />

      <RecordPaymentDialog
        payment={recordTarget}
        onClose={() => setRecordTarget(null)}
        onRecorded={() => load()}
      />

      <CompletePaymentDialog
        payment={completeTarget}
        onClose={() => setCompleteTarget(null)}
        onCompleted={replace}
      />

      <PaymentLinkDialog
        payment={linkTarget}
        onClose={() => setLinkTarget(null)}
        onSent={() => load()}
      />

      <CancelPendingDialog
        payment={cancelTarget}
        onClose={() => setCancelTarget(null)}
        onFlagged={() => {
          setCancelTarget(null)
          load()
        }}
        onDone={(id) => {
          setPayments((prev) => prev.filter((p) => p.id !== id))
          setCancelTarget(null)
        }}
      />

      <ScheduleDialog
        payment={scheduleTarget}
        onClose={() => setScheduleTarget(null)}
        onDone={(updated) => {
          replace(updated)
          setScheduleTarget(null)
        }}
      />

      <ChargeNowDialog
        payment={chargeTarget}
        onClose={() => setChargeTarget(null)}
        onUpdated={replace}
      />
    </>
  )
}

function SummaryTile({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <Card className="p-4">
      <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className="mt-1 text-xl font-semibold tabular-nums sm:text-2xl">{value}</div>
      <div className="mt-0.5 text-xs text-muted-foreground">{hint}</div>
    </Card>
  )
}

function PaymentCard({
  payment,
  onCancel,
  onSchedule,
  onChargeNow,
  onSendLink,
  onRecord,
  onComplete,
  onBalanceLink,
}: {
  payment: AdminPayment
  onCancel: () => void
  onSchedule: () => void
  onChargeNow: () => void
  onSendLink: () => void
  onRecord: () => void
  onComplete: () => void
  onBalanceLink: () => void
}) {
  const badge = STAGE_BADGE[payment.stage]
  const unrecorded = payment.stage === "unrecorded_payment"
  const pending = payment.stage === "awaiting_payment" || payment.stage === "stale"
  const paidInStripe = unrecorded || payment.attempt?.state === "paid"
  // A new link can replace any unpaid attempt — not one Stripe says was paid.
  const canSendLink = pending && !paidInStripe && !payment.inquiryId && !!payment.tripId
  const packageUrl =
    (pending || payment.stage === "balance_due") && payment.inquiryId
      ? `${(payment.siteUrl || (typeof window !== "undefined" ? window.location.origin : "")).replace(/\/+$/, "")}/package/${payment.inquiryId}`
      : null
  const missedFee = missedFeeDollars(payment)
  const owed = payment.remaining + missedFee
  // The remaining balance is shown before its own card fee, which is only
  // known once it is charged (credit card or not).
  const feeExcluded = payment.remaining > 0 && payment.cardFeePercent > 0
  // Charge now: the balance (plus any missed fee), or a missed fee alone on a
  // booking paid in full.
  const canSendBalanceLink = payment.stage === "balance_due" && !payment.inquiryId
  const balanceLink = payment.balanceLink && !payment.balanceLink.expired ? payment.balanceLink : null
  const canChargeNow =
    payment.hasSavedPaymentMethod &&
    (payment.stage === "balance_due" || (payment.stage === "paid_in_full" && missedFee > 0))
  const chargeError = payment.stage === "balance_due" ? describeChargeError(payment.lastChargeError) : null
  const schedule = scheduleText(payment)
  const paidPercent =
    payment.tripTotal > 0 ? Math.min(100, Math.round((payment.paidTowardTrip / payment.tripTotal) * 100)) : 0
  const clearingPercent =
    payment.tripTotal > 0
      ? Math.min(100 - paidPercent, Math.round((payment.clearingAmount / payment.tripTotal) * 100))
      : 0

  return (
    <Card className="p-4 sm:p-6">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0 flex-1 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-lg font-semibold">{payment.tripTitle}</h3>
            <Badge className={badge.className}>{badge.label}</Badge>
            {payment.inquiryId && (
              <Badge variant="outline" className="border-purple-200 bg-purple-50 text-xs text-purple-700">
                Custom Package
              </Badge>
            )}
            {payment.isSmsLink && (
              <Badge variant="outline" className="text-xs">
                SMS link
              </Badge>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-x-2 text-sm">
            <Mail className="h-4 w-4 text-muted-foreground" />
            <span className="font-medium">{payment.customerName}</span>
            <span className="text-muted-foreground">({payment.customerEmail})</span>
            {payment.customerPhone && <span className="text-muted-foreground">· {payment.customerPhone}</span>}
          </div>
          <div className="text-sm text-muted-foreground">
            {payment.packageName && <span>{payment.packageName} · </span>}
            {payment.startDate && (
              <span>
                Departs {formatDate(payment.startDate)}
                {payment.endDate ? ` – ${formatDate(payment.endDate)}` : ""} ·{" "}
              </span>
            )}
            <span>{methodLabel(payment)}</span>
            <span> · Started {formatDate(payment.createdAt)}</span>
          </div>

          {pending && (
            <div className="text-sm">
              Would charge <span className="font-semibold">{money(payment.amountDueNow)}</span> now
              {isFullPaymentAttempt(payment) ? " (full payment)" : ` (${payment.depositPercentage}% deposit)`}{" "}
              — nothing has been paid yet.
            </div>
          )}

          {payment.attempt && (pending || unrecorded) && (
            <AttemptReason attempt={payment.attempt} lapsed={payment.stage === "stale"} />
          )}

          {unrecorded && !payment.attempt && (
            <div className="flex items-start gap-2 rounded border border-red-500/20 bg-red-500/5 p-2 text-sm text-red-700">
              <AlertTriangle className="mt-0.5 h-4 w-4 flex-shrink-0" />
              <span>
                Stripe says this checkout ({money(payment.amountDueNow)}) was completed, but the booking
                was never confirmed here, so it isn&apos;t in Inquiries or the customer&apos;s My Bookings.
                Look it up in Stripe (Payments, search {payment.customerEmail}) and check the webhook
                endpoint&apos;s delivery log.
              </span>
            </div>
          )}

          {payment.paidOutside && (
            <div className="flex items-start gap-2 text-sm">
              <CheckCircle className="mt-0.5 h-4 w-4 flex-shrink-0 text-green-700" />
              <span>
                {payment.paidOutside.part === "full"
                  ? "Paid outside the site"
                  : `Balance of ${money(payment.paidOutside.amount)} paid outside the site${payment.paidOutside.method ? ` (${payment.paidOutside.method})` : ""}`}
                , marked as paid by an admin on {formatDate(payment.paidOutside.at)}. It isn&apos;t in Stripe, so
                refunding it has to be done by hand.
              </span>
            </div>
          )}

          {schedule && (
            <div className="flex items-start gap-2 text-sm">
              <CalendarClock className="mt-0.5 h-4 w-4 flex-shrink-0 text-muted-foreground" />
              <span>{schedule}</span>
            </div>
          )}

          {balanceLink && payment.stage === "balance_due" && (
            <div className="flex items-start gap-2 text-sm">
              <Link2 className="mt-0.5 h-4 w-4 flex-shrink-0 text-muted-foreground" />
              <span>
                Balance payment link made {formatDateTime(balanceLink.createdAt)}
                {balanceLink.textedAt ? `, texted ${formatDateTime(balanceLink.textedAt)}` : ", not texted"} · works until{" "}
                {formatDateTime(balanceLink.expiresAt)}
              </span>
            </div>
          )}

          {payment.missedCardFee && (
            <div className="flex items-start gap-2 rounded border border-amber-300 bg-amber-50 p-2 text-sm text-amber-900">
              <AlertTriangle className="mt-0.5 h-4 w-4 flex-shrink-0" />
              <div className="space-y-0.5">
                <span className="block font-medium">
                  Card fee not charged earlier: {cents(payment.missedCardFee.shortfallCents)} still owed
                </span>
                {payment.missedCardFee.payments
                  .filter((p) => p.missingCents > 0)
                  .map((p) => (
                    <span key={p.paymentIntentId} className="block text-xs">
                      {p.label} {cents(p.baseCents)} by {p.methodLabel}: {p.feePercent}% fee due{" "}
                      {cents(p.feeDueCents)}, charged {cents(p.feeChargedCents)}
                    </span>
                  ))}
                <span className="block text-xs">
                  {payment.hasSavedPaymentMethod
                    ? payment.stage === "balance_due"
                      ? "Charge now collects it with the balance. The automatic charge on the due date collects the balance only."
                      : payment.stage === "paid_in_full"
                        ? "Charge now collects it on its own."
                        : "Charge now can collect it once the bank payment has cleared."
                    : "No card is saved on this booking, so it can't be charged from here."}{" "}
                  Tell the customer first if they booked before the fee was shown at checkout.
                </span>
              </div>
            </div>
          )}

          {payment.extraCharges.length > 0 && (
            <div className="space-y-0.5 text-sm">
              <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                Card fees collected separately
              </div>
              {payment.extraCharges.map((extra) => (
                <div key={extra.paymentIntentId} className="flex flex-wrap gap-x-2">
                  <span className="font-medium tabular-nums">{cents(extra.totalCents)}</span>
                  <span>{extra.reason}</span>
                  <span className="text-muted-foreground">
                    · {formatDate(extra.chargedAt)} · {extra.methodLabel}
                    {extra.feeCents > 0 ? ` · incl. ${cents(extra.feeCents)} card fee` : ""}
                  </span>
                  {extra.status !== "succeeded" && (
                    <span className={extra.status === "failed" ? "text-red-600" : "text-amber-700"}>
                      {extra.status === "failed" ? "· bank debit failed" : "· clearing"}
                    </span>
                  )}
                </div>
              ))}
            </div>
          )}

          {payment.lastChargeError && payment.stage === "balance_due" && (
            <div className="flex items-start gap-2 rounded border border-red-500/20 bg-red-500/5 p-2 text-sm text-red-700">
              <AlertTriangle className="mt-0.5 h-4 w-4 flex-shrink-0" />
              <div className="space-y-1">
                <span className="block font-medium">
                  Last charge declined{payment.chargeAttempts > 0 ? ` (attempt ${payment.chargeAttempts} of 3)` : ""}
                  {chargeError ? ` — ${chargeError.reason}` : ""}.
                </span>
                {chargeError && <span className="block">{chargeError.advice}</span>}
                <span className="block text-xs text-red-700/80">
                  Stripe said: &ldquo;{payment.lastChargeError}&rdquo;
                  {payment.hasSavedPaymentMethod
                    ? " · Retry charge tries the saved payment method again now."
                    : ""}
                </span>
              </div>
            </div>
          )}

          {payment.stage === "balance_due" && !payment.hasSavedPaymentMethod && (
            <div className="flex items-start gap-2 text-xs text-muted-foreground">
              <Info className="mt-0.5 h-3.5 w-3.5 flex-shrink-0" />
              <span>
                Can&apos;t be charged from here: no card or bank account was saved when the customer paid the
                deposit, so they pay the balance themselves.
              </span>
            </div>
          )}
        </div>

        <div className="w-full space-y-3 lg:w-80">
          <dl className="grid grid-cols-3 gap-2 text-center text-sm lg:text-right">
            <div>
              <dt className="text-xs text-muted-foreground">Trip total</dt>
              <dd className="font-semibold tabular-nums">{money(payment.tripTotal)}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Paid so far</dt>
              <dd className="font-semibold tabular-nums text-green-700">{money(payment.paidTowardTrip)}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Remaining{feeExcluded ? "*" : ""}</dt>
              <dd
                className={`font-semibold tabular-nums ${owed > 0 ? "text-blue-700" : "text-muted-foreground"}`}
              >
                {money(owed)}
              </dd>
            </div>
          </dl>
          <div className="flex h-2 overflow-hidden rounded-full bg-muted" aria-hidden>
            <div className="bg-green-600" style={{ width: `${paidPercent}%` }} />
            <div className="bg-amber-400" style={{ width: `${clearingPercent}%` }} />
          </div>
          <div className="space-y-0.5 text-xs text-muted-foreground lg:text-right">
            {feeExcluded && (
              <div>
                * Before the {payment.cardFeePercent}% credit card fee, added when the balance is charged to a
                credit card (none for debit or bank)
              </div>
            )}
            {missedFee > 0 && (
              <div className="text-amber-700">
                Remaining includes {money(missedFee)} card fee missed earlier
              </div>
            )}
            {payment.clearingAmount > 0 && <div>{money(payment.clearingAmount)} clearing by bank</div>}
            {payment.cardFeesPaid > 0 && (
              <div>
                + {money(payment.cardFeesPaid)} card fees · {money(payment.totalReceived)} received in all
              </div>
            )}
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            {payment.stage === "balance_due" && (
              <Button variant="outline" size="sm" onClick={onSchedule}>
                <CalendarClock className="mr-2 h-4 w-4" />
                Change charge date
              </Button>
            )}
            {canChargeNow && (
              <Button
                size="sm"
                onClick={onChargeNow}
                className="bg-[#274C77] text-white hover:bg-[#274C77]/90"
              >
                <CreditCard className="mr-2 h-4 w-4" />
                {payment.lastChargeError ? "Retry charge" : "Charge now"}
              </Button>
            )}
                        {canSendBalanceLink && (
              <Button variant="outline" size="sm" onClick={onBalanceLink}>
                <Link2 className="mr-2 h-4 w-4" />
                Balance payment link
              </Button>
            )}
            {paidInStripe && !payment.inquiryId && (
              <Button size="sm" onClick={onRecord} className="bg-green-700 text-white hover:bg-green-700/90">
                <CheckCircle className="mr-2 h-4 w-4" />
                Record payment
              </Button>
            )}
            {canSendLink && (
              <Button
                size="sm"
                onClick={onSendLink}
                className="bg-[#274C77] text-white hover:bg-[#274C77]/90"
              >
                <Send className="mr-2 h-4 w-4" />
                Retry — send new payment link
              </Button>
            )}
            {((pending && !paidInStripe) || payment.stage === "balance_due") && (
              <Button variant="outline" size="sm" onClick={onComplete}>
                <CheckCircle className="mr-2 h-4 w-4" />
                Complete payment
              </Button>
            )}
            {packageUrl && <CopyButton text={packageUrl} label="Copy package page link" />}
            {pending && !paidInStripe && (
              <Button
                variant="outline"
                size="sm"
                onClick={onCancel}
                className="text-red-600 hover:bg-red-50 hover:text-red-700"
              >
                <XCircle className="mr-2 h-4 w-4" />
                Cancel payment
              </Button>
            )}
          </div>
        </div>
      </div>
    </Card>
  )
}

const ATTEMPT_TONE: Record<PaymentAttemptInfo["state"], string> = {
  paid: "border-red-500/30 bg-red-500/5 text-red-800",
  declined: "border-orange-500/30 bg-orange-500/5 text-orange-900",
  blocked: "border-orange-500/30 bg-orange-500/5 text-orange-900",
  authentication_pending: "border-amber-500/30 bg-amber-500/5 text-amber-900",
  authentication_failed: "border-orange-500/30 bg-orange-500/5 text-orange-900",
  checkout_open: "border-yellow-500/30 bg-yellow-500/5 text-yellow-900",
  checkout_expired: "border-gray-300 bg-gray-50 text-gray-800",
  link_not_used: "border-gray-300 bg-gray-50 text-gray-800",
  cancelled: "border-gray-300 bg-gray-50 text-gray-800",
  unknown: "border-gray-300 bg-gray-50 text-gray-800",
}

/** "Why isn't this paid?" — what Stripe says happened, and what to do. */
function AttemptReason({ attempt, lapsed }: { attempt: PaymentAttemptInfo; lapsed: boolean }) {
  const when = attempt.at
    ? new Date(attempt.at).toLocaleString("en-US", {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      })
    : null
  return (
    <div className={`space-y-1 rounded border p-3 text-sm ${ATTEMPT_TONE[attempt.state]}`}>
      <div className="flex items-start gap-2 font-semibold">
        <AlertTriangle className="mt-0.5 h-4 w-4 flex-shrink-0" />
        <span>
          {attempt.title}
          {when && <span className="font-normal opacity-80"> · {when}</span>}
        </span>
      </div>
      <p className="pl-6">{attempt.detail}</p>
      <p className="pl-6">
        <span className="font-medium">What to do: </span>
        {attempt.advice}
      </p>
      {lapsed && attempt.state !== "paid" && (
        <p className="pl-6 text-xs opacity-80">
          This attempt is more than a day old. Unless you send a new link, the daily cleanup (07:00 UTC) closes it.
        </p>
      )}
      {(attempt.code || attempt.stripeUrl) && (
        <p className="flex flex-wrap items-center gap-x-3 pl-6 text-xs opacity-80">
          {attempt.code && <span>Stripe code: {attempt.code}</span>}
          {attempt.stripeUrl && (
            <a
              href={attempt.stripeUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 underline underline-offset-2"
            >
              Open in Stripe <ExternalLink className="h-3 w-3" />
            </a>
          )}
        </p>
      )}
    </div>
  )
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <Button
      variant="outline"
      size="sm"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text)
          setCopied(true)
          setTimeout(() => setCopied(false), 2000)
        } catch {
          window.prompt("Copy this link:", text)
        }
      }}
    >
      {copied ? <CheckCircle className="mr-2 h-4 w-4" /> : <Copy className="mr-2 h-4 w-4" />}
      {copied ? "Copied" : label}
    </Button>
  )
}

/**
 * Retry a payment that never went through: a new payment link for the same
 * booking and amount (POST /api/admin/bookings/[id]/payment-link), texted to
 * the customer and/or copied. The old attempt is closed.
 */
function PaymentLinkDialog({
  payment,
  onClose,
  onSent,
}: {
  payment: AdminPayment | null
  onClose: () => void
  /** A new link exists: reload, the old row has been replaced */
  onSent: () => void
}) {
  const [sendText, setSendText] = useState(true)
  const [working, setWorking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<{ url: string; texted: boolean } | null>(null)

  useEffect(() => {
    setSendText(!!payment?.customerPhone)
    setWorking(false)
    setError(null)
    setResult(null)
  }, [payment?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  const create = async () => {
    if (!payment) return
    setWorking(true)
    setError(null)
    try {
      const response = await fetch(`/api/admin/bookings/${payment.id}/payment-link`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sendText }),
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(data.error || "Could not create the payment link.")
      setResult({ url: data.url, texted: !!data.texted })
      onSent()
    } catch (e: any) {
      setError(e?.message || "Could not create the payment link.")
    } finally {
      setWorking(false)
    }
  }

  const reason = payment?.attempt
  const fullPayment = !!payment && isFullPaymentAttempt(payment)

  return (
    <Dialog open={!!payment} onOpenChange={(open) => !open && !working && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{result ? "New payment link ready" : "Retry payment"}</DialogTitle>
          <DialogDescription asChild>
            <div className="space-y-3 text-sm">
              <p>
                <span className="font-medium text-foreground">{payment?.customerName}</span> —{" "}
                <span className="font-medium text-foreground">{payment?.tripTitle}</span>,{" "}
                {payment ? money(payment.paymentAmount) : ""}
                {payment && !fullPayment ? ` (${payment.depositPercentage}% deposit)` : " (full payment)"}, plus the
                card fee if they pay by credit card
              </p>

              {result ? (
                <>
                  <p>
                    {result.texted
                      ? `Texted to ${payment?.customerPhone}. You can also send this link yourself:`
                      : "Send this link to the customer (email, WhatsApp, KakaoTalk…):"}
                  </p>
                  <div className="flex items-center gap-2">
                    <Input readOnly value={result.url} onFocus={(e) => e.currentTarget.select()} />
                    <CopyButton text={result.url} label="Copy" />
                  </div>
                  <p>
                    It works for 24 hours. The customer chooses bank transfer or card on it; the booking is
                    confirmed as soon as they pay. The earlier attempt has been closed so it can&apos;t also be paid.
                  </p>
                </>
              ) : (
                <>
                  {reason && (
                    <p>
                      <span className="font-medium text-foreground">Why it wasn&apos;t paid: </span>
                      {reason.detail}
                    </p>
                  )}
                  <p>
                    The card can&apos;t be charged again from here: cards are only saved when a deposit&apos;s
                    balance will be charged automatically, and a declined card is never saved. Instead, this
                    sends the customer a <span className="font-medium text-foreground">new payment link</span> for
                    the same booking and amount, so they can pay again with another card, after calling their
                    bank, or by bank transfer.
                  </p>
                  <label className="flex items-start gap-2 text-foreground">
                    <input
                      type="checkbox"
                      className="mt-1"
                      checked={sendText}
                      disabled={!payment?.customerPhone || working}
                      onChange={(e) => setSendText(e.target.checked)}
                    />
                    <span>
                      {payment?.customerPhone
                        ? `Text the link to ${payment.customerPhone}`
                        : "No phone number on file — copy the link and send it yourself"}
                      <span className="block text-xs text-muted-foreground">
                        Untick to only get the link to send yourself.
                      </span>
                    </span>
                  </label>
                </>
              )}
              {error && <p className="text-red-600">{error}</p>}
            </div>
          </DialogDescription>
        </DialogHeader>
        <DialogFooter className="gap-2 sm:gap-0">
          {result ? (
            <Button onClick={onClose}>Done</Button>
          ) : (
            <>
              <Button variant="outline" onClick={onClose} disabled={working}>
                Back
              </Button>
              <Button
                onClick={create}
                disabled={working}
                className="bg-[#274C77] text-white hover:bg-[#274C77]/90"
              >
                <Link2 className="mr-2 h-4 w-4" />
                {working ? "Creating..." : sendText ? "Create and text link" : "Create link"}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** "Dec 14, 2026, 3:05 PM" in the admin's own time zone */
function formatDateTime(iso: string) {
  const date = new Date(iso)
  return Number.isNaN(date.getTime())
    ? iso
    : date.toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })
}

/**
 * A link the customer can pay the remaining balance with themselves
 * (POST /api/admin/bookings/[id]/balance-link, lib/balance-link.ts) — after a
 * declined card, or for a booking with no saved card. Making it sends
 * nothing: the admin copies it, or texts it with a separate button.
 */
function BalanceLinkDialog({
  payment,
  onClose,
  onChanged,
}: {
  payment: AdminPayment | null
  onClose: () => void
  onChanged: (id: string, link: AdminBalanceLink) => void
}) {
  const [working, setWorking] = useState<null | "create" | "text">(null)
  const [error, setError] = useState<string | null>(null)
  const [confirmReplace, setConfirmReplace] = useState(false)

  useEffect(() => {
    setWorking(null)
    setError(null)
    setConfirmReplace(false)
  }, [payment?.id])

  const link = payment?.balanceLink && !payment.balanceLink.expired ? payment.balanceLink : null
  const missed = payment ? missedFeeDollars(payment) : 0

  const call = async (action: "create" | "text") => {
    if (!payment) return
    setWorking(action)
    setError(null)
    try {
      const response = await fetch(`/api/admin/bookings/${payment.id}/balance-link`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok || !data.link) throw new Error(data.error || "Something went wrong.")
      onChanged(payment.id, data.link)
      setConfirmReplace(false)
    } catch (e: any) {
      setError(e?.message || "Something went wrong.")
    } finally {
      setWorking(null)
    }
  }

  return (
    <Dialog open={!!payment} onOpenChange={(open) => !open && !working && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Balance payment link</DialogTitle>
          <DialogDescription asChild>
            <div className="space-y-3 text-sm">
              <p>
                <span className="font-medium text-foreground">{payment?.customerName}</span> —{" "}
                <span className="font-medium text-foreground">{payment?.tripTitle}</span>
              </p>
              <p>
                The customer pays the remaining balance of{" "}
                <span className="font-medium text-foreground">{payment ? money(payment.remaining) : ""}</span>
                {missed > 0 ? ` plus the ${money(missed)} card fee missed earlier` : ""} themselves, by card (plus
                the {payment?.cardFeePercent ?? 0}% fee on a credit card, none for debit) or by bank transfer. The
                card they use is saved on the booking. Nothing is sent unless you text it.
              </p>

              {link ? (
                <div className="space-y-2 rounded-md border p-3 text-foreground">
                  <div className="flex gap-2">
                    <Input readOnly value={link.url} onFocus={(e) => e.currentTarget.select()} className="font-mono text-xs" />
                    <CopyButton text={link.url} label="Copy" />
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Made {formatDateTime(link.createdAt)} · works until {formatDateTime(link.expiresAt)} or until the
                    balance is paid
                    {link.textedAt ? ` · texted ${formatDateTime(link.textedAt)}` : " · not texted"}
                  </p>
                </div>
              ) : (
                <p className="text-muted-foreground">
                  {payment?.balanceLink?.expired ? "The earlier link has expired. " : ""}Make a link to copy or text.
                  It works for 7 days.
                </p>
              )}

              {confirmReplace && (
                <p className="text-amber-700">
                  The current link will stop working, and any payment left open on it is closed. Make a new one?
                </p>
              )}
              {error && <p className="text-red-600">{error}</p>}
            </div>
          </DialogDescription>
        </DialogHeader>
        <DialogFooter className="gap-2 sm:gap-0">
          <Button variant="outline" onClick={onClose} disabled={!!working}>
            Close
          </Button>
          {link ? (
            <>
              <Button
                variant="outline"
                disabled={!!working}
                onClick={() => (confirmReplace ? call("create") : setConfirmReplace(true))}
              >
                <RefreshCw className="mr-2 h-4 w-4" />
                {working === "create" ? "Making..." : confirmReplace ? "Yes, make a new link" : "Make a new link"}
              </Button>
              <Button
                onClick={() => call("text")}
                disabled={!!working || !payment?.customerPhone}
                className="bg-[#274C77] text-white hover:bg-[#274C77]/90"
                title={payment?.customerPhone ? undefined : "No phone number on this booking"}
              >
                <Send className="mr-2 h-4 w-4" />
                {working === "text"
                  ? "Texting..."
                  : link.textedAt
                    ? `Text again to ${payment?.customerPhone || "customer"}`
                    : `Text to ${payment?.customerPhone || "customer"}`}
              </Button>
            </>
          ) : (
            <Button
              onClick={() => call("create")}
              disabled={!!working}
              className="bg-[#274C77] text-white hover:bg-[#274C77]/90"
            >
              <Link2 className="mr-2 h-4 w-4" />
              {working === "create" ? "Making..." : "Make link"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/**
 * Completes a payment the customer made another way — a wire, cash, a check
 * (POST /api/admin/bookings/[id]/complete-payment). Always everything still
 * owed: the whole trip price of a pending checkout (even one for a deposit),
 * or the remaining balance of a booking with its deposit paid.
 */
function CompletePaymentDialog({
  payment,
  onClose,
  onCompleted,
}: {
  payment: AdminPayment | null
  onClose: () => void
  onCompleted: (updated: AdminPayment) => void
}) {
  const [method, setMethod] = useState("")
  const [notify, setNotify] = useState(true)
  const [includeFee, setIncludeFee] = useState(true)
  const [working, setWorking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<{ notified: boolean } | null>(null)

  useEffect(() => {
    setMethod("")
    setNotify(true)
    setIncludeFee(true)
    setWorking(false)
    setError(null)
    setDone(null)
  }, [payment?.id])

  // After completing, `payment` is still the row as it was when opened.
  const balance = payment?.stage === "balance_due"
  const missedFee = payment && balance ? missedFeeDollars(payment) : 0
  const amount = payment ? (balance ? payment.remaining : payment.tripTotal) + (includeFee ? missedFee : 0) : 0
  const total = money(amount)

  const complete = async () => {
    if (!payment) return
    setWorking(true)
    setError(null)
    try {
      const response = await fetch(`/api/admin/bookings/${payment.id}/complete-payment`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          method,
          notifyCustomer: notify,
          includeMissedFee: missedFee > 0 && includeFee,
          confirmTotalCents: Math.round(amount * 100),
        }),
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok || !data.payment) throw new Error(data.error || "Could not complete the payment.")
      setDone({ notified: !!data.notified })
      onCompleted(data.payment)
    } catch (e: any) {
      setError(e?.message || "Could not complete the payment.")
    } finally {
      setWorking(false)
    }
  }

  return (
    <Dialog open={!!payment} onOpenChange={(open) => !open && !working && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{done ? "Payment completed" : "Complete payment"}</DialogTitle>
          <DialogDescription asChild>
            <div className="space-y-3 text-sm">
              <p>
                <span className="font-medium text-foreground">{payment?.customerName}</span> —{" "}
                <span className="font-medium text-foreground">{payment?.tripTitle}</span>
              </p>
              {done ? (
                <>
                  <p>
                    {balance
                      ? `The remaining balance is recorded as paid (${total}). The booking now shows under Paid in full, and the saved card will not be charged.`
                      : `The booking is confirmed with ${total} paid, nothing left to collect. It now shows under Paid in full, in Inquiries and in the customer's My Bookings.`}
                  </p>
                  {notify && !done.notified && (
                    <p className="text-amber-700">
                      The confirmation could not be sent, so let the customer know yourself.
                    </p>
                  )}
                </>
              ) : (
                <>
                  <p>
                    Use this when the customer has already paid you another way (wire, cash, check…). It marks the{" "}
                    <span className="font-medium text-foreground">
                      {balance ? `whole remaining balance of ${money(payment?.remaining ?? 0)}` : `full trip price of ${total}`}
                    </span>{" "}
                    as paid{balance ? "" : " and confirms the booking"}. Nothing is charged.
                  </p>
                  {missedFee > 0 && (
                    <label className="flex items-start gap-2 text-foreground">
                      <input
                        type="checkbox"
                        className="mt-1"
                        checked={includeFee}
                        disabled={working}
                        onChange={(e) => setIncludeFee(e.target.checked)}
                      />
                      <span>
                        They also paid the {money(missedFee)} card fee missed earlier
                        <span className="block text-xs text-muted-foreground">
                          Untick if they paid only the balance; the fee then stays owed.
                        </span>
                      </span>
                    </label>
                  )}
                  {payment && !balance && !isFullPaymentAttempt(payment) && (
                    <p className="text-amber-700">
                      This checkout was only for the {money(payment.paymentAmount)} deposit. Completing it records the
                      whole {total}, so the remaining balance will not be charged or asked for.
                    </p>
                  )}
                  <p>
                    {balance
                      ? "The automatic charge and reminders stop, and any balance payment link stops working, so they can't pay twice."
                      : "The open checkout or payment link is closed, so they can't pay twice."}{" "}
                    Because the money isn&apos;t in Stripe, refunding it would have to be done by hand.
                  </p>
                  <div className="space-y-1">
                    <Label htmlFor="complete-method" className="text-foreground">
                      How it was paid (optional)
                    </Label>
                    <Input
                      id="complete-method"
                      value={method}
                      maxLength={OUTSIDE_PAYMENT_METHOD_MAX}
                      disabled={working}
                      onChange={(e) => setMethod(e.target.value)}
                      placeholder="e.g. Wire transfer, Dec 15"
                    />
                    <p className="text-xs">The customer can see this.</p>
                  </div>
                  <label className="flex items-start gap-2 text-foreground">
                    <input
                      type="checkbox"
                      className="mt-1"
                      checked={notify}
                      disabled={working}
                      onChange={(e) => setNotify(e.target.checked)}
                    />
                    <span>
                      {balance ? "Send the payment confirmation" : "Send the booking confirmation"}
                      <span className="block text-xs text-muted-foreground">
                        By email to {payment?.customerEmail}
                        {payment?.customerPhone && !balance ? ` and text to ${payment.customerPhone}` : ""}, with a copy to you.
                      </span>
                    </span>
                  </label>
                </>
              )}
              {error && <p className="text-red-600">{error}</p>}
            </div>
          </DialogDescription>
        </DialogHeader>
        <DialogFooter className="gap-2 sm:gap-0">
          {done ? (
            <Button onClick={onClose}>Done</Button>
          ) : (
            <>
              <Button variant="outline" onClick={onClose} disabled={working}>
                Back
              </Button>
              <Button
                onClick={complete}
                disabled={working}
                className="bg-green-700 text-white hover:bg-green-700/90"
              >
                <CheckCircle className="mr-2 h-4 w-4" />
                {working ? "Completing..." : `Mark ${total} as paid`}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/**
 * Records a payment Stripe took but the webhook never delivered
 * (POST /api/admin/bookings/[id]/record-payment) — the same handling, and
 * the same confirmation emails, the webhook would have done.
 */
function RecordPaymentDialog({
  payment,
  onClose,
  onRecorded,
}: {
  payment: AdminPayment | null
  onClose: () => void
  onRecorded: () => void
}) {
  const [working, setWorking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)

  useEffect(() => {
    setWorking(false)
    setError(null)
    setDone(false)
  }, [payment?.id])

  const record = async () => {
    if (!payment) return
    setWorking(true)
    setError(null)
    try {
      const response = await fetch(`/api/admin/bookings/${payment.id}/record-payment`, { method: "POST" })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(data.error || "Could not record the payment.")
      setDone(true)
      onRecorded()
    } catch (e: any) {
      setError(e?.message || "Could not record the payment.")
    } finally {
      setWorking(false)
    }
  }

  return (
    <Dialog open={!!payment} onOpenChange={(open) => !open && !working && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{done ? "Payment recorded" : "Record payment from Stripe"}</DialogTitle>
          <DialogDescription asChild>
            <div className="space-y-2 text-sm">
              <p>
                <span className="font-medium text-foreground">{payment?.customerName}</span> —{" "}
                <span className="font-medium text-foreground">{payment?.tripTitle}</span>
              </p>
              {done ? (
                <p>
                  The booking is confirmed, and the confirmation emails have gone to the customer and to you. It
                  now shows under Paid in full (or Balance due for a deposit).
                </p>
              ) : (
                <>
                  <p>
                    Stripe already took this payment; it just never reached this site. This reads it from Stripe
                    and confirms the booking exactly as if it had arrived normally: the booking appears in
                    Inquiries and the customer&apos;s My Bookings, and the confirmation emails go to the customer
                    and to you.
                  </p>
                  <p>Nothing is charged.</p>
                </>
              )}
              {error && <p className="text-red-600">{error}</p>}
            </div>
          </DialogDescription>
        </DialogHeader>
        <DialogFooter className="gap-2 sm:gap-0">
          {done ? (
            <Button onClick={onClose}>Done</Button>
          ) : (
            <>
              <Button variant="outline" onClick={onClose} disabled={working}>
                Back
              </Button>
              <Button onClick={record} disabled={working} className="bg-green-700 text-white hover:bg-green-700/90">
                {working ? "Recording..." : "Record payment"}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function CancelPendingDialog({
  payment,
  onClose,
  onDone,
  onFlagged,
}: {
  payment: AdminPayment | null
  onClose: () => void
  onDone: (id: string) => void
  /** Stripe says it was paid; the row was flagged — reload the list */
  onFlagged: () => void
}) {
  const [working, setWorking] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setError(null)
    setWorking(false)
  }, [payment?.id])

  const confirm = async () => {
    if (!payment) return
    setWorking(true)
    setError(null)
    try {
      const response = await fetch(`/api/admin/bookings/${payment.id}/cancel-pending`, { method: "POST" })
      const data = await response.json().catch(() => ({}))
      if (data.unrecorded) {
        onFlagged()
        return
      }
      if (!response.ok) throw new Error(data.error || "Could not cancel this payment.")
      onDone(payment.id)
    } catch (e: any) {
      setError(e?.message || "Could not cancel this payment.")
    } finally {
      setWorking(false)
    }
  }

  return (
    <Dialog open={!!payment} onOpenChange={(open) => !open && !working && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Cancel pending payment</DialogTitle>
          <DialogDescription asChild>
            <div className="space-y-2">
              <p>
                <span className="font-medium">{payment?.customerName}</span> —{" "}
                <span className="font-medium">{payment?.tripTitle}</span>,{" "}
                {payment ? money(payment.amountDueNow) : ""}
              </p>
              <p>
                {payment?.isSmsLink
                  ? "The texted payment link stops working at once."
                  : "The customer's open checkout page is closed, so it can no longer be paid."}{" "}
                Nothing has been charged, so nothing needs refunding. The customer is not notified.
              </p>
              {error && <p className="text-red-600">{error}</p>}
            </div>
          </DialogDescription>
        </DialogHeader>
        <DialogFooter className="gap-2 sm:gap-0">
          <Button variant="outline" onClick={onClose} disabled={working}>
            Back
          </Button>
          <Button variant="destructive" onClick={confirm} disabled={working}>
            {working ? "Cancelling..." : "Cancel payment"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function ScheduleDialog({
  payment,
  onClose,
  onDone,
}: {
  payment: AdminPayment | null
  onClose: () => void
  onDone: (payment: AdminPayment) => void
}) {
  const [mode, setMode] = useState<"auto" | "stop">("auto")
  const [date, setDate] = useState("")
  const [working, setWorking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const today = todayUtc()

  useEffect(() => {
    if (!payment) return
    setError(null)
    setWorking(false)
    setMode("auto")
    const current = payment.hasSavedPaymentMethod ? payment.autoChargeDate || payment.dueDate : payment.dueDate
    setDate(current && current >= today ? current : "")
  }, [payment?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  const canAuto = !!payment?.hasSavedPaymentMethod
  const afterDeparture = !!(date && payment?.startDate && date > payment.startDate.slice(0, 10))

  const save = async () => {
    if (!payment) return
    const sendDate = canAuto && mode === "stop" ? null : date
    if (sendDate !== null && !sendDate) {
      setError("Choose a date.")
      return
    }
    setWorking(true)
    setError(null)
    try {
      const response = await fetch(`/api/admin/bookings/${payment.id}/schedule`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ date: sendDate }),
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(data.error || "Could not save the date.")
      onDone(data.payment)
    } catch (e: any) {
      setError(e?.message || "Could not save the date.")
    } finally {
      setWorking(false)
    }
  }

  return (
    <Dialog open={!!payment} onOpenChange={(open) => !open && !working && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{canAuto ? "When to charge the balance" : "Balance due date"}</DialogTitle>
          <DialogDescription asChild>
            <div className="space-y-1">
              <p>
                <span className="font-medium">{payment?.customerName}</span> — {payment?.tripTitle}
              </p>
              <p>
                Remaining balance <span className="font-medium">{payment ? money(payment.remaining) : ""}</span>
                {payment?.startDate ? `, departs ${formatDate(payment.startDate)}` : ""}.
              </p>
            </div>
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {canAuto && (
            <div className="space-y-2">
              <label
                className={`flex cursor-pointer items-start gap-3 rounded-md border px-3 py-2 text-sm ${
                  mode === "auto" ? "border-primary bg-primary/5" : "border-border"
                }`}
              >
                <input
                  type="radio"
                  name="charge-mode"
                  className="mt-1"
                  checked={mode === "auto"}
                  onChange={() => setMode("auto")}
                />
                <span>
                  <span className="font-medium">Charge the saved payment method automatically</span>
                  <span className="block text-muted-foreground">
                    Billed on the morning of the chosen date (08:00 UTC), with the booking's credit card fee if it is a credit card (none for debit).
                  </span>
                </span>
              </label>
              <label
                className={`flex cursor-pointer items-start gap-3 rounded-md border px-3 py-2 text-sm ${
                  mode === "stop" ? "border-primary bg-primary/5" : "border-border"
                }`}
              >
                <input
                  type="radio"
                  name="charge-mode"
                  className="mt-1"
                  checked={mode === "stop"}
                  onChange={() => setMode("stop")}
                />
                <span>
                  <span className="font-medium">Don&apos;t charge automatically</span>
                  <span className="block text-muted-foreground">
                    The balance stays owed; collect it another way.
                    {payment?.inquiryId ? " The package page shows a Pay remaining balance button." : ""}
                  </span>
                </span>
              </label>
            </div>
          )}

          {(!canAuto || mode === "auto") && (
            <div className="space-y-2">
              <Label htmlFor="charge-date">{canAuto ? "Charge on" : "Due on"}</Label>
              <Input
                id="charge-date"
                type="date"
                min={today}
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="w-48"
              />
              <p className="text-xs text-muted-foreground">
                {canAuto
                  ? "Choosing today charges it on the next daily run (use Charge now to charge it at once). A new date also restarts the 3 retry attempts."
                  : "No card was saved, so this isn't charged automatically. The customer is texted a reminder 5 days before."}
              </p>
              {afterDeparture && (
                <p className="text-xs text-amber-700">This date is after the trip departs.</p>
              )}
            </div>
          )}

          {error && <p className="text-sm text-red-600">{error}</p>}
        </div>

        <DialogFooter className="gap-2 sm:gap-0">
          <Button variant="outline" onClick={onClose} disabled={working}>
            Back
          </Button>
          <Button onClick={save} disabled={working} className="bg-[#274C77] text-white hover:bg-[#274C77]/90">
            {working ? "Saving..." : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function cents(value: number) {
  return money(value / 100)
}

/** "Visa credit card •••• 4242", "Bank account (Chase) •••• 6789" */
function savedMethodLabel(method: BalanceChargeQuote["method"]) {
  const last4 = method.last4 ? ` •••• ${method.last4}` : ""
  if (method.type === "card") {
    const brand = method.brand ? method.brand.charAt(0).toUpperCase() + method.brand.slice(1) : "Card"
    const funding = method.funding && method.funding !== "unknown" ? ` ${method.funding}` : ""
    return `${brand}${funding} card${last4}`
  }
  if (method.type === "us_bank_account") {
    return `Bank account${method.bankName ? ` (${method.bankName})` : ""}${last4}`
  }
  if (method.type === "link") return "Stripe Link"
  return `${method.type}${last4}`
}

function ChargeNowDialog({
  payment,
  onClose,
  onUpdated,
}: {
  payment: AdminPayment | null
  onClose: () => void
  /** The row as it stands after a charge (or a recorded decline) */
  onUpdated: (payment: AdminPayment) => void
}) {
  const [quote, setQuote] = useState<BalanceChargeQuote | null>(null)
  const [loadingQuote, setLoadingQuote] = useState(false)
  const [working, setWorking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<"succeeded" | "processing" | null>(null)
  useEffect(() => {
    if (!payment) return
    setQuote(null)
    setError(null)
    setDone(null)
    setWorking(false)
    setLoadingQuote(true)
    let cancelled = false
    fetch(`/api/admin/bookings/${payment.id}/charge-balance`, { cache: "no-store" })
      .then(async (response) => {
        const data = await response.json().catch(() => ({}))
        if (cancelled) return
        if (!response.ok) throw new Error(data.error || "Could not work out the amount.")
        setQuote(data.quote)
      })
      .catch((e: any) => {
        if (!cancelled) setError(e?.message || "Could not work out the amount.")
      })
      .finally(() => {
        if (!cancelled) setLoadingQuote(false)
      })
    return () => {
      cancelled = true
    }
  }, [payment?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  const missedAvailableCents = quote?.missedFee?.shortfallCents ?? 0
  const missedPayments = (quote?.missedFee?.payments ?? []).filter((p) => p.missingCents > 0)

  const charge = async () => {
    if (!payment || !quote) return
    setWorking(true)
    setError(null)
    try {
      const response = await fetch(`/api/admin/bookings/${payment.id}/charge-balance`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirmTotalCents: quote.totalCents }),
      })
      const data = await response.json().catch(() => ({}))
      if (data.payment) onUpdated(data.payment)
      if (data.code === "quote_changed" && data.quote) setQuote(data.quote)
      if (!response.ok) throw new Error(data.error || "Could not charge the balance.")
      setDone(data.outcome === "processing" ? "processing" : "succeeded")
    } catch (e: any) {
      setError(e?.message || "Could not charge the balance.")
    } finally {
      setWorking(false)
    }
  }

  const isBank = quote?.method.type === "us_bank_account"
  // Paid in full: only a missed card fee is left to charge.
  const feeOnly = payment?.stage === "paid_in_full"

  return (
    <Dialog open={!!payment} onOpenChange={(open) => !open && !working && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {done
              ? feeOnly
                ? "Card fee charged"
                : "Balance charged"
              : feeOnly
                ? "Charge the missed card fee now"
                : "Charge the remaining balance now"}
          </DialogTitle>
          <DialogDescription asChild>
            <div className="space-y-1">
              <p>
                <span className="font-medium">{payment?.customerName}</span> — {payment?.tripTitle}
              </p>
              {payment?.startDate && <p>Departs {formatDate(payment.startDate)}.</p>}
            </div>
          </DialogDescription>
        </DialogHeader>

        {done ? (
          <div className="flex items-start gap-2 rounded border border-green-500/20 bg-green-500/5 p-3 text-sm text-green-800">
            <CheckCircle className="mt-0.5 h-4 w-4 flex-shrink-0" />
            <span>
              {done === "processing"
                ? `The bank debit of ${quote ? cents(quote.totalCents) : ""} was submitted. It takes a few business days to clear and shows as "Balance clearing" until then; the customer is emailed when it does.`
                : feeOnly
                  ? `${quote ? cents(quote.totalCents) : "The fee"} was charged. The customer has been emailed a receipt.`
                  : `${quote ? cents(quote.totalCents) : "The balance"} was charged. The booking is paid in full and the customer has been emailed a receipt.`}
            </span>
          </div>
        ) : (
          <div className="space-y-4 text-sm">
            {loadingQuote && <p className="text-muted-foreground">Checking the saved payment method…</p>}

            {quote && (
              <>
                <dl className="space-y-1 rounded-md border p-3">
                  {quote.balanceCents > 0 && (
                    <div className="flex justify-between gap-4">
                      <dt className="text-muted-foreground">Remaining balance</dt>
                      <dd className="tabular-nums">{cents(quote.balanceCents)}</dd>
                    </div>
                  )}
                  {quote.feeCents > 0 && (
                    <div className="flex justify-between gap-4">
                      <dt className="text-muted-foreground">Credit card fee ({quote.feePercent}%)</dt>
                      <dd className="tabular-nums">{cents(quote.feeCents)}</dd>
                    </div>
                  )}
                  {quote.missedFeeCents > 0 && (
                    <div className="flex justify-between gap-4">
                      <dt className="text-muted-foreground">Card fee missed on earlier payments</dt>
                      <dd className="tabular-nums">{cents(quote.missedFeeCents)}</dd>
                    </div>
                  )}
                  <div className="flex justify-between gap-4 border-t pt-1 font-semibold">
                    <dt>Total to charge</dt>
                    <dd className="tabular-nums">{cents(quote.totalCents)}</dd>
                  </div>
                </dl>
                {missedAvailableCents > 0 && (
                  <div className="space-y-1 rounded-md border border-amber-300 bg-amber-50 p-3">
                    <p className="font-medium text-amber-900">
                      Includes {cents(missedAvailableCents)} card fee not charged on an earlier payment
                    </p>
                    <ul className="space-y-0.5 text-xs">
                      {missedPayments.map((p) => (
                        <li key={p.paymentIntentId}>
                          {p.label} {cents(p.baseCents)} by {p.methodLabel}: {p.feePercent}% fee due{" "}
                          {cents(p.feeDueCents)}, charged {cents(p.feeChargedCents)}
                        </li>
                      ))}
                    </ul>
                    <p className="text-xs text-muted-foreground">
                      Shown on the customer&apos;s receipt as its own line. Tell them first if they booked before the
                      fee was shown at checkout.
                    </p>
                  </div>
                )}
                <p>
                  Charged to <span className="font-medium">{savedMethodLabel(quote.method)}</span>, saved with the
                  deposit.
                  {quote.method.type === "card" && quote.balanceCents > 0 && quote.feeCents === 0
                    ? " No card fee applies to this card."
                    : ""}
                </p>
                <p className="text-muted-foreground">
                  {isBank
                    ? "A bank debit takes a few business days to clear. "
                    : "The customer is emailed a receipt. "}
                  The charge is made immediately
                  {payment?.autoChargeDate && !feeOnly
                    ? `, instead of on ${formatDate(payment.autoChargeDate)} as scheduled`
                    : ""}
                  , and can only be undone with a refund.
                </p>
              </>
            )}

            {error && (
              <div className="flex items-start gap-2 rounded border border-red-500/20 bg-red-500/5 p-2 text-red-700">
                <AlertTriangle className="mt-0.5 h-4 w-4 flex-shrink-0" />
                <span>{error}</span>
              </div>
            )}
          </div>
        )}

        <DialogFooter className="gap-2 sm:gap-0">
          {done ? (
            <Button onClick={onClose}>Done</Button>
          ) : (
            <>
              <Button variant="outline" onClick={onClose} disabled={working}>
                Back
              </Button>
              <Button
                onClick={charge}
                disabled={working || !quote}
                className="bg-[#274C77] text-white hover:bg-[#274C77]/90"
              >
                {working ? "Charging..." : quote ? `Charge ${cents(quote.totalCents)} now` : "Charge now"}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
