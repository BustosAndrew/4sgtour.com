# 4sgtour.com — AI Agent Instructions

Golf trip booking platform: public browsing/booking (trips + tournament events) with Stripe
checkout, plus a protected admin dashboard. Next.js 16 App Router, React Server Components by
default. See [CLAUDE.md](../CLAUDE.md) at the repo root for the fuller guide.

> **Three repos, one product.** This is the 4sgtour.com repo (`v0-golf`). The same codebase also
> ships as `4sgtour-de` and `4sgtour-at` (both at `~/Documents/GitHub/`). **Ask before applying a
> change here to either sibling** — see [Three-repo workflow](#three-repo-workflow).

## Stack

- Next.js 16 (App Router) + React 19, TypeScript strict
- Supabase (Postgres + Auth + RLS) via `@supabase/ssr`
- Tailwind CSS v4 (no `tailwind.config` — theme lives in `app/globals.css`), shadcn/ui + Radix
- Stripe, Resend, Twilio, Vercel Blob, Vercel Cron
- AI SDK v6 through the Vercel AI Gateway for translations
- Path alias `@/*` → project root

## Commands

```powershell
pnpm dev          # dev server on :3000
pnpm build        # production build — the real correctness gate
npx tsc --noEmit  # type check only
```

`pnpm lint` is broken: eslint is not installed and there is no `eslint.config.*`. There are no
tests. Type errors **do** fail the build (`ignoreBuildErrors` is not set).

## Critical patterns

### Server vs client components

Default to Server Components, which query Supabase directly. Add `"use client"` only for
interactivity, browser APIs, or Radix wrappers (everything in `components/ui/`).

### Two Supabase clients — never mix them

```typescript
// Server Components, Route Handlers, Server Actions
import { createClient } from '@/lib/supabase/server'
const supabase = await createClient()   // async, cookie-bound

// Client Components only
import { createClient } from '@/lib/supabase/client'
const supabase = createClient()          // browser singleton
```

Cron routes are the exception: they construct a service-role client with `@supabase/supabase-js`
to bypass RLS.

### Auth and authorization

`proxy.ts` is the middleware entry point in Next.js 16 (not `middleware.ts`). It refreshes the
Supabase session, redirects anonymous users away from `/admin`, `/bookings`, `/dashboard`, and
seeds the `NEXT_LOCALE` cookie. It does **not** check roles — every admin page and
`/api/admin/*` route must re-check server-side:

```typescript
const { data: { user } } = await supabase.auth.getUser()
if (!user) redirect('/auth/login')
const userType = await getUserType()   // '@/lib/supabase/get-user-type'
if (userType !== 'admin') redirect('/')
```

`getUserType()` fails closed — it returns `'regular'` on missing profiles, RLS denials, and
thrown errors — so a non-admin result is not evidence the user is signed out.

### Internationalization

Locales are `en | ko | de`, selected by the `NEXT_LOCALE` cookie. There are **no `/[locale]`
route segments**.

- UI copy: `messages/{en,ko,de}.json`, namespaced. Server: `getServerTranslations(namespace)`
  from `@/lib/i18n/server`. Client: `I18nProvider` from `@/lib/i18n/provider`. All three files
  must stay key-compatible.
- DB content: translations live in suffixed columns on the same row (`title`, `title_ko`,
  `title_de`). Always read via `getLocalizedField(row, 'title', locale)`, which falls back to the
  English column — never read `_ko`/`_de` columns directly.
- Admin create/update routes call `lib/auto-translate.ts`, which fans out to `/api/translate` and
  `/api/translate/batch` (AI Gateway, `openai/gpt-5-mini`). Wrap fan-out in
  `runWithConcurrency()` to respect rate limits, and skip persisting a `null` translation.

Never treat German as an optional secondary locale — it is the default for two of the three sites
(below). Page metadata is localized too: `app/layout.tsx` uses `generateMetadata()` over the
`metadata` namespace in `messages/*.json`, with the OpenGraph locale following the visitor's
locale via `openGraphLocales` in `lib/i18n/config.ts`.

### Never hard-code a domain or an email address

Two helpers derive both from the running deployment — use them for anything absolute:

- `getSiteUrl()` (`lib/site-url.ts`) — `NEXT_PUBLIC_APP_URL || NEXT_PUBLIC_SITE_URL ||
  'https://4sgtour.com'`, no trailing slash. Backs Stripe return URLs, email links,
  `metadataBase`, the OpenGraph `url` and `app/sitemap.ts`.
- `getFromEmail()` / `getAdminEmail()` / `getSupportEmail()` (`lib/site-email.ts`) — derived from
  that hostname, so each site sends as `noreply@<its own domain>`. `RESEND_FROM_EMAIL`,
  `ADMIN_EMAIL`, `SUPPORT_EMAIL` override. Each accepts an optional site URL
  (`getFromEmail(booking.site_url)`) for code mailing on behalf of another site — the cron jobs
  do this; any new background job must too.

`stripe_bookings.site_url` / `inquiries.site_url` (nullable, migration `053`) record the origin
site. Set them on every new creation path, and pass the value through Stripe session metadata
when the webhook is the writer — it always runs on `.com` and cannot infer the origin otherwise.

`NEXT_PUBLIC_*` values are **inlined at build time** — changing one in Vercel does nothing until
that project redeploys. And Resend rejects a `from:` on an unverified domain (`.de`/`.at` are
verified as of 2026-08-14).

Auth callbacks derive their origin from the request, so they need no per-site code — but every
origin must be in the shared Supabase project's Redirect URLs allow-list, or it silently falls
back to the Site URL (`https://4sgtour.com`). Password reset points at
`/auth/callback?redirect=/auth/update-password` so the recovery code is exchanged for a session
before the form loads.

### Three-repo workflow

The product ships as three independent repos and three Vercel deployments — not a monorepo, no
sync automation, no domain-conditional logic:

| Site | Repo | Local path | Default locale |
| --- | --- | --- | --- |
| 4sgtour.com | `BustosAndrew/4sgtour.com` | `~/Documents/GitHub/v0-golf` | `en` |
| 4sgtour.de | `BustosAndrew/4sgtour-de` | `~/Documents/GitHub/4sgtour-de` | `de` |
| 4sgtour.at | `BustosAndrew/4sgtour-at` | `~/Documents/GitHub/4sgtour-at` | `de` |

The GitHub repo behind 4sgtour.com was renamed from `v0-golf` to `4sgtour.com`; the local folder
is still `v0-golf`, and `v0-golf` below always means that checkout.

The three are meant to stay in sync, but **never propagate a change on your own**. Make and verify
the change in the repo you were asked to work in, then **ask the user whether it should also go to
the other two** and wait for an answer. This covers code, `scripts/` migrations, `messages/*.json`
keys, config, and these AI docs alike.

If they say yes: re-apply the edit in each repo rather than copying whole files (a blind copy
clobbers the per-site differences below), type-check each one (`npx tsc --noEmit`), and commit in
each repo separately with the same message. If they say no, the repos have deliberately diverged —
note it instead of "fixing" it later.

The only intentional differences, which must never be "fixed" to match:

- `defaultLocale` in `lib/i18n/config.ts` — `'en'` on `.com`, `'de'` on `.de`/`.at`
- the `NEXT_LOCALE` cookie seeded in `proxy.ts` — same split
- `images.unoptimized: true` in `next.config.js` — `.de`/`.at` only
- `vercel.json` — this repo only; the cron routes exist in all three but are scheduled only here.
  **Never add `vercel.json` to `.de`/`.at`.** Both jobs query `stripe_bookings` with no site
  filter (all three sites share one Supabase project) and take no lock — they select unmarked
  rows, charge or send, and mark afterwards. Three schedules firing at 08:00 UTC would charge
  each customer up to three times.
- the `Sitemap:` line in `public/robots.txt` — each site points at its own domain
- the partner API — `/admin/api-access`, `/api/admin/api-keys`, `/api/v1/*`, `lib/api-keys.ts` and
  migrations `054`/`055` exist in this repo only, by the user's explicit decision (2026-08-15).
  All three sites share one Supabase project, so a key issued anywhere already reaches all three
  deployments; one issuing surface is enough. Their `components/admin/admin-sidebar.tsx` is
  otherwise byte-identical — it just omits the API Access `<Link>` and the `KeyRound` /
  `usePathname` imports. Do not "restore" it.
- the Pro-Recommended page (`/pro-recommended`), its admin question and the header's "Partners" item
  (`nav.partners`), this repo only. The header also switches to the menu button below `xl` here
  (`lg` on `.de`/`.at`), because five items don't fit
- git remote / Vercel project

Env vars are configured per Vercel project, not in code. Apart from the items above the three
repos are byte-identical, deliberately — a change can be moved between them as a patch
(`git diff` in one, `git apply` in the other) rather than retyped. If a file looks like it has
drifted, check whether the difference is only formatting before treating it as real: run both
versions through the shared `.prettierrc.json` and compare.

### Payments

Bank (ACH) payments use Stripe Checkout Sessions; card payments use our card form
(`components/payments/card-payment-form.tsx`: Stripe's Payment Element → ConfirmationToken → the
server quotes the exact total for that card, then charges it on Pay — `lib/card-payment.ts`,
`lib/card-payment-server.ts`). Deposit via `trips.deposit_percentage`, or full payment.
`/api/stripe/webhook` handles `checkout.session.completed` / `.expired`, records card-form
payments from `payment_intent.succeeded` (`metadata.card_payment = 'true'`), and is the only
writer that confirms a `stripe_bookings` row. A card-form row stores its PaymentIntent id
(`pi_…`) in `stripe_checkout_session_id`, so code reading that column must accept both. US bank (ACH) payments arrive as `completed` with `payment_status: 'unpaid'` and are stored
as `processing` until `checkout.session.async_payment_succeeded` / `_failed` (the balance cron's
bank debits settle via `payment_intent.succeeded` / `payment_failed`) — never treat `completed`
alone as paid. Declined balance charges retry on up to 3 daily runs (`charge_attempts`), then
stop. Messages belong to inquiries; the messages API maps a paid booking's id to its conversation
(`lib/booking-conversation.ts`). Never charge a price sent by the browser: `lib/booking-price.ts` holds the pricing rules
(shared with the booking form) and `lib/resolve-booking-price.ts` recomputes the total, deposit %
and package name server-side; the actions return `{ ok: false, code }` rather than throwing, and
the payment screen creates the session before mounting Stripe so it can explain a refusal. Trip saves update `packages` in place by id — never
delete-and-reinsert, which nulls `stripe_bookings.package_id`.

Custom packages are paid on `/package/[id]`: each bank Pay button posts to
`/api/package/[id]/checkout`, which creates a fresh Stripe session (never pre-create them — Stripe
caps sessions at 24 hours); card buttons open the card form (`/api/package/[id]/card`).
Payment state comes from `stripe_bookings.inquiry_id` rows via `lib/custom-package.ts`; the page
and route read with the service-role client because customers are signed out. All SMS numbers must
be E.164 — use `components/phone-input.tsx` and `normalizeE164()` from `lib/phone.ts`. Texts stay
English (Twilio A2P registration is in English). Two Vercel Cron jobs (`vercel.json`, this repo only — see above) run daily and authenticate
with `Bearer ${CRON_SECRET}`: `/api/cron/charge-remaining-balance` (08:00 UTC) and
`/api/cron/send-payment-reminders` (09:00 UTC). Both process bookings from all three sites, so
they resolve the sender and links from each row's `site_url` (migration `053`) rather than from
their own deployment — pass it through as `getFromEmail(booking.site_url)`.
Admin → Payments' *Charge now* (`/api/admin/bookings/[id]/charge-balance`) bills a balance to the
saved payment method at once through the cron's own charge in `lib/balance-charge.ts` — same
request and per-booking-per-day idempotency key, so the two can't double-charge; keep both on it.
Customers can ask for a Twilio SMS payment link at checkout (`app/actions/send-payment-link.ts`);
it points at `/pay/[id]` (id = the pending `stripe_bookings` row), where `/api/pay/[id]/checkout`
creates a bank-transfer session and `/api/pay/[id]/card` takes card payments.

**The credit card fee is an admin setting** (migration `062`): a default at Admin → Payments
(`app_settings`) and each trip's `trips.credit_card_fee_percent`, set on the trip forms — read it
with `getTripCardFeePercent()`, never hard-code it. A booking keeps its percentage in
`booking_details.card_fee_percent`. Only credit cards pay it: none for debit / prepaid cards or a
Québec billing address, at most 2.4% for a Canadian credit card (`cardFeePercentFor()` in
`lib/booking-price.ts`); bank (ACH) payments have none. Never take a card through Stripe
Checkout — it is priced before the card is entered; the card form reads the card first, so a
debit card is never charged the fee. (`settleCardFee()` in `lib/stripe-card-fee.ts` still refunds
the fee on card sessions made before the card form.) The balance cron decides from the
saved payment method (`cardFeePercentForPaymentMethod()`), not from `payment_method`, because
older SMS-link and custom-package rows say `'sms_link'`.

Cancellations follow the `/terms` policy, coded in `lib/cancellation-policy.ts` (shared by browser
and server). Customers cancel from My Bookings (`/api/bookings/[id]/cancel`): the server recomputes
the fee, cancels at once (charges and reminders stop) and freezes the fee on the row. Nothing is
refunded automatically — admins issue the refund from Admin → Inquiries
(`/api/admin/bookings/[id]/refund`). Fee = tier % × trip total by calendar days before departure
(US Eastern), per `trips.cancellation_schedule` (`standard` / `western_us`); refund = paid toward
the trip − fee, floored at 0; card refunds after the day of payment lose 8%.

### Database

Active tables: `profiles`, `trips`, `trip_images`, `trip_golf_courses`, `trip_meal_options`,
`trip_transportation_options`, `trip_service_options`, `packages`, `add_ons`, `inquiries`,
`stripe_bookings`, `messages`, `favorites`, `tournaments`, `tournament_events`,
`tournament_event_itinerary_days`, `tournament_event_pricing_tiers`,
`tournament_event_gallery_images`, `api_keys`. `destinations` is legacy.

Row types in `lib/types/database.ts` are hand-written, not generated — update them with every
migration. Fetch related data with nested selects:

```typescript
const { data } = await supabase.from('trips').select(`
  *,
  packages(id, name, price),
  trip_golf_courses(course_name, max_rounds, description)
`)
```

RLS is on everywhere (public reads, admin-only writes), so an empty result is more often a policy
issue than a query bug.

### Migrations

Numbered SQL files in `scripts/`, applied by hand in the Supabase SQL editor. No migration runner,
no local Supabase. Numbers have collided historically — pick the next unused number, and don't
assume ordering is total. `066` is the highest. `054`/`055` were applied on 2026-08-15;
`056`–`058` are applied (2026-11-16). `059` (tournament ticket inquiries, customer RLS) must run before the code that writes `inquiries.tournament_event_id` ships.
`060` (booking cancellations: `trips.cancellation_schedule`, `stripe_bookings` cancellation/refund
columns) must run before its code ships. `062` (`app_settings`, `trips.credit_card_fee_percent`)
must run before its code ships too. `063` (`home_videos`, Admin → Videos) should run before its
code ships; until then the homepage falls back to the original four videos.
`064` (`trips.pro_recommended_region`, this repo only) must run before its code ships: the trip
forms' Pro-Recommended question (first step) writes it, `/pro-recommended` lists those trips, and
the destination listings of all three sites hide them (the partner feed does not).
`065` (`trips.overview_intro` / `trip_includes` / `trip_excludes` with `_ko`/`_de`, and the
`trip_itinerary_days` table) must run before its code ships: the trip forms always send the new
columns. They feed the tournament-style trip page (`components/trip-detail-view.tsx`); itinerary
days are saved in place by id (`lib/trip-itinerary-server.ts`) so their translations survive.
`066` (the Pro-Recommended page's third section: `trips.pro_recommended_region` also accepts
`asia`, this repo only) must run before its code ships, or saving a trip under Asia fails.

### Partner API (this repo only)

Read-only trips feed for third-party partners, authenticated with a key issued at **Admin → API
Access**. Reference: `docs/partner-api.md`; partner-facing copy: `docs/partner-api-instructions.md`.

- Keys are `4sg_live_<32 random bytes>`; only `sha256(key)` is stored, so the plaintext is shown
  once and is unrecoverable. Revoking is a soft delete (`revoked_at`), effective next request.
- The admin page and `/api/admin/api-keys` use the **cookie-bound** client so RLS backs up the
  `getUserType()` check, and never select `key_hash` toward a browser. `authenticateApiKey()` and
  `/api/v1/*` use the **service-role** client — the caller has no session, so RLS would hide every
  row. Same exception the cron routes make.
- Custom trips need **both** `api_keys.allow_custom_trips` (granted per key by an admin) and
  `?include_custom=true` (per request). Otherwise the endpoint filters `.neq('is_custom', true)`
  like the public pages; parameter without grant returns 403 `custom_trips_not_permitted`. Custom
  trips are private per-customer itineraries — never widen this without asking.

## Conventions

- Prettier (`.prettierrc.json`): no semicolons, single quotes, trailing commas, 2-space indent,
  80 columns. Older files predate this — match the file you're editing.
- Log with a `[v0]` or `[feature-name]` prefix for grepping Vercel logs.
- Add UI primitives with `npx shadcn@latest add` so they land in `components/ui/`.
- `next/image` only. New remote hosts go in `remotePatterns` in `next.config.js`; any non-default
  `quality` value must be listed in `images.qualities` or Next 16 silently falls back to 75.

## Gotchas

1. Only `packages` have prices. Golf courses, meals, transportation, and service options carry
   descriptions and `is_included` flags — never prices.
2. `trips.continent` is current; `trips.destination_id` is nullable legacy. Filter on `continent`.
3. Trip slugs append a timestamp, so they aren't derivable from a title.
4. `/api/upload`, `/api/translate` and `/api/translate/batch` are admin-only (uploads: images
   only, ≤ 4.5 MB). Homepage videos (Admin → Videos, `home_videos`) upload from the browser
   straight to Vercel Blob via `/api/admin/home-videos/upload`; never commit video files. Customer RLS matches the confirmed sign-in email, never `profiles.email`;
   never take a role (`is_admin`) from a request body; escape visitor text in HTML emails.
5. Adding a trip/tournament field means editing three places: the create form, the edit form (both
   in `components/admin/`, 2400+ and 3000+ lines), and the API route handler. Miss one and the
   field silently fails to persist.
6. Migration `034` renamed the role to `basic`, but the code still compares against `'regular'`.
   Check the actual `profiles.user_type` values before changing either side.
7. `.env*` is gitignored — pull secrets from Vercel.

## Environment variables

`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`,
`NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_APP_URL`, `NEXT_PUBLIC_DEV_SUPABASE_REDIRECT_URL`,
`STRIPE_SECRET_KEY`, `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY`, `STRIPE_WEBHOOK_SECRET`,
`RESEND_API_KEY`, `ADMIN_EMAIL`, `SUPPORT_EMAIL`, `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`,
`TWILIO_PHONE_NUMBER`, `BLOB_READ_WRITE_TOKEN`, `CRON_SECRET`.

AI Gateway credentials come from Vercel at runtime; no key is read from `process.env`.
