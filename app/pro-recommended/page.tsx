import type { Metadata } from 'next'
import Image from 'next/image'
import Link from 'next/link'
import { ArrowDown, Flag } from 'lucide-react'
import { SiteHeaderWrapper } from '@/components/site-header-wrapper'
import { SiteFooter } from '@/components/site-footer'
import { CtaChevron } from '@/components/cta-chevron'
import { getServerLocale, getServerTranslations } from '@/lib/i18n/server'
import { getLocalizedField } from '@/lib/i18n/get-localized-field'
import { createClient } from '@/lib/supabase/server'
import type { ProRecommendedRegion } from '@/lib/types/database'

// "Golf Tours Recommended by Pro Golfer Na Yeon Choi".
//
// Trips are listed here by answering "Yes" on the first step of the admin
// trip create / edit forms, which sets trips.pro_recommended_region
// (migration 064). Each card opens the trip's normal page, /trips/[slug].
// A region with no trips yet keeps placeholder cards. Still planned: an
// API-key-authenticated route exposing the same list to a partner site in
// Korea.

// Kept out of search results while the portrait and message are placeholders.
export const metadata: Metadata = {
  robots: { index: false, follow: true },
}

type ProTrip = {
  id: string
  slug: string
  title: string
  location: string
  courses_photo_url: string | null
  show_from_price: boolean | null
  price_regular: number | null
  pro_recommended_region: ProRecommendedRegion
  packages: Array<{ name: string; price: number }> | null
}

/** The price a trip card shows: the Premium package, as on trip cards. */
function tripPrice(trip: ProTrip): number | null {
  const pkg =
    trip.packages?.find((p) => p.name === 'Premium') ?? trip.packages?.[0]
  const price = Number(pkg?.price ?? trip.price_regular)
  return Number.isFinite(price) && price > 0 ? price : null
}

// The two categories admins will upload packages under. The images are
// existing site photos standing in until each region has its own.
const REGIONS = [
  { key: 'europe', image: '/images/europ.png' },
  { key: 'americas', image: '/images/na4.png' },
] as const

// Placeholder cards per region until real packages exist.
const PLACEHOLDER_COUNT = 3

export default async function ProRecommendedPage() {
  const t = await getServerTranslations('proRecommended')
  const tCard = await getServerTranslations('tripCard')
  const locale = await getServerLocale()
  const supabase = await createClient()

  const { data, error } = await supabase
    .from('trips')
    .select(
      `id, slug, title, title_ko, title_de, location, location_ko, location_de,
      courses_photo_url, show_from_price, price_regular, pro_recommended_region,
      packages(name, price)`,
    )
    .not('pro_recommended_region', 'is', null)
    .neq('is_custom', true)
    .order('created_at', { ascending: false })
  if (error) {
    // Most likely migration 064 hasn't run: show the placeholders.
    console.error('[pro-recommended] Could not load trips:', error)
  }
  const trips = (data ?? []) as unknown as ProTrip[]

  return (
    <div className="min-h-screen bg-white">
      <SiteHeaderWrapper />

      {/* Hero */}
      <section className="relative h-[340px] sm:h-[500px] pt-16 sm:pt-20 flex items-end sm:items-center justify-center pb-8 sm:pb-0">
        <Image
          src="/images/contact-bg.jpg"
          alt=""
          fill
          className="object-cover"
          priority
        />
        <div className="absolute inset-0 bg-black/35" />
        <div className="relative z-10 text-center px-4 max-w-3xl">
          <h1
            className="text-3xl sm:text-5xl text-white mb-4"
            style={{ fontFamily: 'var(--font-display)' }}
          >
            {t('title')}
          </h1>
          <p
            className="text-white text-sm sm:text-lg leading-relaxed"
            style={{ fontFamily: 'var(--font-body)' }}
          >
            {t('subtitle')}
          </p>
          <div className="mt-6 w-12 h-0.5 bg-white mx-auto" />
        </div>
      </section>

      <main className="bg-white">
        {/* Message from the pro */}
        <section className="py-16 md:py-24">
          <div className="container">
            <div className="grid grid-cols-1 lg:grid-cols-[5fr_7fr] gap-10 lg:gap-20 items-center">
              {/* Portrait slot — swap for the real photo */}
              <div className="relative aspect-[4/5] w-full max-w-sm mx-auto lg:max-w-none bg-[#f4f1e6]">
                <div className="absolute inset-4 border border-[#735c38]/25 flex items-center justify-center">
                  <span
                    className="text-[#735c38]/70 text-xs font-semibold uppercase tracking-[0.25em]"
                    style={{ fontFamily: 'var(--font-body)' }}
                  >
                    {t('photoComingSoon')}
                  </span>
                </div>
              </div>

              <div>
                <p
                  className="flex items-center gap-3 text-[#735c38] uppercase tracking-[0.25em] text-xs md:text-sm font-semibold mb-5"
                  style={{ fontFamily: 'var(--font-body)' }}
                >
                  <span className="h-px w-10 bg-[#735c38]" />
                  {t('eyebrow')}
                </p>
                <h2
                  className="text-3xl md:text-4xl lg:text-5xl text-[#22333b] leading-tight mb-8"
                  style={{ fontFamily: 'var(--font-display)' }}
                >
                  {t('aboutHeading')}
                </h2>
                <blockquote
                  className="border-l-2 border-[#735c38] pl-6 text-xl md:text-2xl italic text-[#735c38] leading-relaxed"
                  style={{ fontFamily: 'var(--font-display)' }}
                >
                  {t('aboutBody')}
                </blockquote>
                <div className="mt-8 pl-6">
                  <p
                    className="text-2xl text-[#22333b]"
                    style={{ fontFamily: 'var(--font-display)' }}
                  >
                    {t('signatureName')}
                  </p>
                  <p
                    className="mt-1 text-[#735c38] text-xs font-semibold uppercase tracking-[0.2em]"
                    style={{ fontFamily: 'var(--font-body)' }}
                  >
                    {t('signatureRole')}
                  </p>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Region index — jumps to each chapter */}
        <nav
          aria-label={t('jumpTo')}
          className="border-y border-[#735c38]/20 bg-[#fffff8]"
        >
          <div className="container grid grid-cols-1 sm:grid-cols-2 sm:divide-x divide-y sm:divide-y-0 divide-[#735c38]/20">
            {REGIONS.map((region, i) => (
              <a
                key={region.key}
                href={`#${region.key}`}
                className="group flex items-center justify-between gap-6 px-2 sm:px-8 py-7 md:py-9 text-[#22333b] hover:text-[#735c38] transition-colors"
              >
                <span className="flex items-baseline gap-4">
                  <span
                    className="text-sm font-semibold tracking-[0.2em] text-[#735c38]"
                    style={{ fontFamily: 'var(--font-body)' }}
                  >
                    {String(i + 1).padStart(2, '0')}
                  </span>
                  <span
                    className="text-2xl md:text-3xl"
                    style={{ fontFamily: 'var(--font-display)' }}
                  >
                    {t(region.key)}
                  </span>
                </span>
                <ArrowDown
                  aria-hidden="true"
                  className="h-5 w-5 shrink-0 transition-transform group-hover:translate-y-1"
                />
              </a>
            ))}
          </div>
        </nav>

        {/* Region chapters */}
        {REGIONS.map((region, i) => {
          const flip = i % 2 === 1
          const regionTrips = trips.filter(
            (trip) => trip.pro_recommended_region === region.key,
          )
          return (
            <section
              key={region.key}
              id={region.key}
              className="py-16 md:py-24 scroll-mt-20"
            >
              <div className="container">
                {/* Image band, with the title card overlapping its lower edge */}
                <div className="relative h-56 sm:h-72 lg:h-96 overflow-hidden">
                  <Image
                    src={region.image}
                    alt=""
                    fill
                    className="object-cover"
                    sizes="(min-width: 1280px) 1280px, 100vw"
                  />
                </div>
                <div
                  className={`relative -mt-12 md:-mt-20 mx-4 md:mx-10 max-w-xl bg-white border border-[#735c38]/15 p-6 md:p-10 ${
                    flip ? 'md:ml-auto' : ''
                  }`}
                >
                  <p
                    className="text-sm font-semibold tracking-[0.2em] text-[#735c38] mb-3"
                    style={{ fontFamily: 'var(--font-body)' }}
                  >
                    {String(i + 1).padStart(2, '0')}
                  </p>
                  <h2
                    className="text-3xl md:text-4xl lg:text-5xl text-[#22333b] mb-4"
                    style={{ fontFamily: 'var(--font-display)' }}
                  >
                    {t(region.key)}
                  </h2>
                  <p
                    className="text-[#735c38] leading-relaxed"
                    style={{ fontFamily: 'var(--font-body)' }}
                  >
                    {regionTrips.length > 0
                      ? t('categoryDescriptionListed')
                      : t('categoryDescription')}
                  </p>
                </div>

                {/* Trip cards; placeholders until the region has trips */}
                <div className="mt-12 md:mt-16 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6 lg:gap-8">
                  {regionTrips.map((trip) => {
                    const title = getLocalizedField(
                      trip,
                      'title',
                      locale,
                    ) as string
                    const location = getLocalizedField(
                      trip,
                      'location',
                      locale,
                    ) as string
                    const price = tripPrice(trip)
                    return (
                      <Link
                        key={trip.id}
                        href={`/trips/${trip.slug}`}
                        className="group flex flex-col border border-[#735c38]/15 bg-white transition-shadow hover:shadow-md"
                      >
                        <div className="relative aspect-[4/3] overflow-hidden bg-[#f4f1e6] flex items-center justify-center">
                          {trip.courses_photo_url ? (
                            <Image
                              src={trip.courses_photo_url}
                              alt={title}
                              fill
                              className="object-cover transition-transform duration-500 group-hover:scale-105"
                              sizes="(min-width: 1024px) 33vw, (min-width: 640px) 50vw, 100vw"
                            />
                          ) : (
                            <Flag
                              aria-hidden="true"
                              strokeWidth={1}
                              className="h-10 w-10 text-[#735c38]/40"
                            />
                          )}
                        </div>
                        <div className="p-6 flex flex-col flex-1">
                          <p
                            className="text-[#735c38] text-xs font-semibold uppercase tracking-[0.2em] mb-2"
                            style={{ fontFamily: 'var(--font-body)' }}
                          >
                            {location}
                          </p>
                          <h3
                            className="text-2xl text-[#22333b]"
                            style={{ fontFamily: 'var(--font-display)' }}
                          >
                            {title}
                          </h3>
                          <div className="mt-auto pt-6">
                            <div className="border-t border-[#735c38]/15 pt-4 flex items-center justify-between gap-4">
                              <span
                                className="text-[#22333b] group-hover:text-[#735c38] text-sm font-semibold uppercase tracking-[0.15em] transition-colors"
                                style={{ fontFamily: 'var(--font-body)' }}
                              >
                                {t('viewDetails')}
                                <CtaChevron className="ml-1.5" />
                              </span>
                              {price !== null && (
                                <span
                                  className="text-[#22333b] text-lg font-semibold whitespace-nowrap"
                                  style={{ fontFamily: 'var(--font-body)' }}
                                >
                                  {trip.show_from_price && (
                                    <span className="text-xs font-semibold text-[#735c38] mr-1">
                                      {tCard('from')}
                                    </span>
                                  )}
                                  ${price.toFixed(2)}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                      </Link>
                    )
                  })}
                  {regionTrips.length === 0 &&
                    Array.from({ length: PLACEHOLDER_COUNT }).map((_, n) => (
                      <article
                        key={n}
                        className="flex flex-col border border-[#735c38]/15 bg-white"
                      >
                        <div className="relative aspect-[4/3] bg-[#f4f1e6] flex items-center justify-center">
                          <Flag
                            aria-hidden="true"
                            strokeWidth={1}
                            className="h-10 w-10 text-[#735c38]/40"
                          />
                          <span
                            className="absolute top-4 left-4 bg-white text-[#735c38] text-[11px] font-semibold uppercase tracking-[0.2em] px-3 py-1.5"
                            style={{ fontFamily: 'var(--font-body)' }}
                          >
                            {t('comingSoon')}
                          </span>
                        </div>
                        <div className="p-6 flex flex-col flex-1">
                          <p
                            className="text-[#735c38] text-xs font-semibold uppercase tracking-[0.2em] mb-2"
                            style={{ fontFamily: 'var(--font-body)' }}
                          >
                            {t('placeholderLocation')}
                          </p>
                          <h3
                            className="text-2xl text-[#22333b]"
                            style={{ fontFamily: 'var(--font-display)' }}
                          >
                            {t('placeholderTitle')}
                          </h3>
                          <div className="mt-auto pt-6">
                            <div className="border-t border-[#735c38]/15 pt-4">
                              <span
                                className="text-[#22333b]/40 text-sm font-semibold uppercase tracking-[0.15em]"
                                style={{ fontFamily: 'var(--font-body)' }}
                              >
                                {t('viewDetails')}
                                <CtaChevron className="ml-1.5" />
                              </span>
                            </div>
                          </div>
                        </div>
                      </article>
                    ))}
                </div>
              </div>
            </section>
          )
        })}

        {/* Contact */}
        <section className="border-t border-[#735c38]/20 bg-[#fffff8] py-16 md:py-24">
          <div className="container text-center">
            <p
              className="max-w-2xl mx-auto text-2xl md:text-3xl text-[#22333b] leading-snug mb-10"
              style={{ fontFamily: 'var(--font-display)' }}
            >
              {t('contactCta')}
            </p>
            <Link
              href="/contact"
              className="inline-block bg-[#735c38] hover:bg-[#5d4a2d] text-white px-8 py-3.5 uppercase tracking-[0.15em] text-sm font-semibold transition-colors"
              style={{ fontFamily: 'var(--font-body)' }}
            >
              {t('contactUs')}
              <CtaChevron className="ml-2" />
            </Link>
          </div>
        </section>
      </main>

      <SiteFooter />
    </div>
  )
}
