'use client'

import { useState } from 'react'
import Link from 'next/link'
import { ChevronRight, Flag, MapPin } from 'lucide-react'
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from '@/components/ui/accordion'
import { useTranslations } from '@/lib/i18n/provider'

// The trip page, laid out like a tournament event (components/
// event-detail-view.tsx): hero, a bar of "On This Page" links, then Trip
// Highlights, Golf Courses, a day-by-day Travel Itinerary, What's Included,
// Accommodations and Packages. Every section is optional — one with no data
// is left out, along with its link. The refund policy has no link.
//
// From lg up the text is on the left, and every photo with the refund policy
// under them on the right, below a strip of package prices. Below lg the two columns dissolve (`contents`) and
// the sections are put in one reading order with `order-*`.
//
// Receives text already localized by the server page (app/trips/[slug]).

export interface TripDetailCourse {
  name: string
  description: string | null
  holes: number | null
}

export interface TripDetailDay {
  title: string
  content: string | null
}

export interface TripDetailPackage {
  id: string
  name: string
  price: number
}

export interface TripDetailData {
  slug: string
  title: string
  location: string
  heroImage: string
  intro: string[]
  highlights: string[]
  courses: TripDetailCourse[]
  itinerary: TripDetailDay[]
  includes: string[]
  excludes: string[]
  galleryImages: string[]
  accommodationImage: string | null
  packages: TripDetailPackage[]
  showFromPrice: boolean
  refundPolicy: string | null
}

function ImageCarousel({ images, alt }: { images: string[]; alt: string }) {
  const [current, setCurrent] = useState(0)

  if (images.length === 0) return null

  return (
    <div className="relative">
      <div className="relative aspect-[16/10] w-full overflow-hidden">
        <img
          src={images[current]}
          alt={`${alt} ${current + 1}`}
          className="h-full w-full object-cover"
        />
      </div>
      {images.length > 1 && (
        <div className="mt-4 flex items-center justify-center gap-2.5">
          {images.map((_, idx) => (
            <button
              key={idx}
              type="button"
              onClick={() => setCurrent(idx)}
              className={`h-2.5 w-2.5 rounded-full transition-colors ${
                idx === current ? 'bg-foreground' : 'bg-border'
              }`}
              aria-label={`Go to image ${idx + 1}`}
            />
          ))}
        </div>
      )}
    </div>
  )
}

const body = { fontFamily: 'var(--font-body)' }
const display = { fontFamily: 'var(--font-display-alt)' }

function SectionHeading({ children }: { children: React.ReactNode }) {
  return (
    <h3
      className="text-base font-bold uppercase tracking-wide text-[#735c38] hyphens-auto sm:text-lg"
      style={body}
    >
      {children}
    </h3>
  )
}

/** The trip's refund policy, below the photos (last section on phones). */
function RefundPolicy({ title, text }: { title: string; text: string }) {
  return (
    <div>
      <SectionHeading>{title}</SectionHeading>
      <hr className="mt-3 border-[#d5d0c7]" />
      <p
        className="mt-4 whitespace-pre-wrap text-sm leading-relaxed text-[#735c38]/70 sm:text-base lg:text-sm"
        style={body}
      >
        {text}
      </p>
    </div>
  )
}

/** "From $995" — the "From" only on trips that ask for it. */
function PackagePrice({ price, from }: { price: number; from: string | null }) {
  return (
    <>
      {from && (
        <span className="mr-1 text-sm font-semibold text-[#735c38]/70">
          {from}
        </span>
      )}
      <span className="font-bold text-[#735c38]">
        ${Number(price || 0).toLocaleString('en-US', { maximumFractionDigits: 0 })}
      </span>
    </>
  )
}

function BulletList({ items }: { items: string[] }) {
  return (
    <ul className="mt-4 space-y-2">
      {items.map((item, idx) => (
        <li
          key={idx}
          className="flex items-start gap-3 text-sm leading-relaxed text-[#735c38]/80 sm:text-base"
          style={body}
        >
          <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-[#735c38]/60" />
          <span>{item}</span>
        </li>
      ))}
    </ul>
  )
}

export function TripDetailView({ trip }: { trip: TripDetailData }) {
  const t = useTranslations('tripDetails')

  const [openItems, setOpenItems] = useState<string[]>(
    trip.itinerary.length > 0 ? ['day-0'] : [],
  )
  const allExpanded =
    trip.itinerary.length > 0 && openItems.length === trip.itinerary.length

  const toggleAll = () =>
    setOpenItems(allExpanded ? [] : trip.itinerary.map((_, i) => `day-${i}`))

  const sections = [
    trip.highlights.length > 0 && { id: 'trip-highlights', label: t('tripHighlights') },
    trip.courses.length > 0 && { id: 'golf-courses', label: t('golfCourses') },
    trip.itinerary.length > 0 && { id: 'travel-itinerary', label: t('travelItinerary') },
    (trip.includes.length > 0 || trip.excludes.length > 0) && {
      id: 'whats-included',
      label: t('whatsIncluded'),
    },
    trip.accommodationImage && { id: 'accommodations', label: t('accommodations') },
    { id: 'packages', label: t('packages') },
  ].filter(Boolean) as { id: string; label: string }[]

  const bookHref = (packageId?: string) =>
    `/trips/${trip.slug}/book${packageId ? `?package=${packageId}` : ''}`

  return (
    // break-words: a word that still can't fit (no hyphenation point) breaks
    // rather than overflowing; long German compounds hyphenate via hyphens-auto.
    <div className="break-words">
      {/* Hero — 100px top padding for the fixed header */}
      <section className="relative h-[55vh] min-h-[22rem] w-full pt-[100px] sm:h-[50vh] md:h-[55vh]">
        <img
          src={trip.heroImage}
          alt={trip.title}
          className="absolute inset-0 h-full w-full object-cover"
        />
        <div className="absolute inset-0 bg-gradient-to-t from-black/60 via-black/30 to-black/20" />
        <div className="relative z-10 flex h-full flex-col items-center justify-center px-4">
          <p
            className="text-center text-xs font-bold uppercase tracking-[0.25em] text-white/90 sm:text-sm"
            style={body}
          >
            {trip.location}
          </p>
          <div className="mx-auto mt-3 h-[3px] w-[50px] bg-white" />
          <h1
            className="mt-4 max-w-5xl text-balance text-center text-3xl italic text-white hyphens-auto sm:text-4xl md:text-5xl"
            style={display}
          >
            {trip.title}
          </h1>
        </div>
      </section>

      {/* On This Page — below lg */}
      <div className="bg-[#f2f0eb] px-4 py-6 sm:px-6 lg:hidden">
        <p className="text-sm font-bold uppercase tracking-wider text-[#2c2c2c]" style={body}>
          {t('onThisPage')}
        </p>
        <hr className="mt-3 border-[#d5d0c7]" />
        <nav className="mt-4 flex flex-wrap gap-x-6 gap-y-3">
          {sections.map((item) => (
            <a
              key={item.id}
              href={`#${item.id}`}
              className="flex items-center gap-2 text-sm text-[#2c2c2c] transition-colors hover:text-[#495c48]"
              style={body}
            >
              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[#8a8272]" />
              <span className="min-w-0 underline decoration-[#8a8272] underline-offset-2 hyphens-auto">{item.label}</span>
            </a>
          ))}
        </nav>
        <div className="mt-5">
          <a
            href="#packages"
            className="inline-block bg-[#495c48] px-8 py-2.5 text-center text-sm font-semibold text-white transition-colors hover:bg-[#3a4a3b]"
            style={body}
          >
            {t('inquireNow')}
          </a>
        </div>
      </div>

      {/* On This Page — lg and up: one row that stays under the fixed 100px
          header while scrolling. The header (site-header.tsx) looks for
          data-sticky-subnav and turns white once this docks. */}
      <div
        data-sticky-subnav
        className="sticky top-[100px] z-30 hidden border-b border-[#d5d0c7] bg-[#f2f0eb] lg:block"
      >
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-6 px-8 py-3">
          <nav
            aria-label={t('onThisPage')}
            className="scrollbar-hide flex min-w-0 items-center gap-x-5 overflow-x-auto xl:gap-x-8"
          >
            {sections.map((item) => (
              <a
                key={item.id}
                href={`#${item.id}`}
                className="whitespace-nowrap text-sm text-[#2c2c2c] underline decoration-[#8a8272] underline-offset-4 transition-colors hover:text-[#495c48]"
                style={body}
              >
                {item.label}
              </a>
            ))}
          </nav>
          <div className="flex shrink-0 items-center gap-3">
            <Link
              href="/contact"
              className="hidden whitespace-nowrap border border-[#495c48] px-5 py-2 text-sm font-semibold text-[#495c48] transition-colors hover:bg-[#495c48]/10 xl:block"
              style={body}
            >
              {t('contactUs')}
            </Link>
            <a
              href="#packages"
              className="whitespace-nowrap border border-[#495c48] bg-[#495c48] px-5 py-2 text-sm font-semibold text-white transition-colors hover:bg-[#3a4a3b]"
              style={body}
            >
              {t('inquireNow')}
            </a>
          </div>
        </div>
      </div>

      <section className="bg-[#fffff8] py-10 sm:py-14 md:py-16">
        <div className="mx-auto flex max-w-3xl flex-col px-4 sm:px-6 lg:grid lg:max-w-7xl lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)] lg:gap-10 lg:px-8 xl:gap-12">
          {/* Prices at a glance, across the top of both columns; the Packages
              section further down repeats them */}
          {trip.packages.length > 0 && (
            <div
              className={`order-first mb-8 grid gap-4 lg:col-span-2 lg:mb-0 ${
                trip.packages.length > 1 ? 'sm:grid-cols-2' : ''
              }`}
            >
              {trip.packages.map((pkg) => (
                <div
                  key={pkg.id}
                  className="flex items-center justify-between gap-4 border border-l-4 border-[#e5e5e5] border-l-[#495c48] bg-white px-4 py-4 sm:px-6"
                >
                  <div className="min-w-0" style={body}>
                    <p className="text-sm font-bold uppercase tracking-wide text-[#735c38] hyphens-auto">
                      {pkg.name}
                    </p>
                    <p className="mt-1 text-xl sm:text-2xl">
                      <PackagePrice
                        price={pkg.price}
                        from={trip.showFromPrice ? t('from') : null}
                      />
                    </p>
                  </div>
                  <Link
                    href={bookHref(pkg.id)}
                    className="shrink-0 whitespace-nowrap bg-[#495c48] px-5 py-2.5 text-center text-sm font-semibold text-white transition-colors hover:bg-[#3a4a3b] sm:px-8 sm:py-3"
                    style={body}
                  >
                    {t('inquireNow')}
                  </Link>
                </div>
              ))}
            </div>
          )}

          {/* Left column — text */}
          <div className="contents lg:block">
            <div className="order-1">
              <h2 className="text-2xl text-[#735c38] hyphens-auto sm:text-3xl md:text-4xl" style={display}>
                {trip.title}
              </h2>
              <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2 text-sm text-[#735c38]">
                <span className="flex items-center gap-1.5">
                  <MapPin className="h-4 w-4" />
                  {trip.location}
                </span>
                {trip.courses.length > 0 && (
                  <span className="flex items-center gap-1.5">
                    <Flag className="h-4 w-4" />
                    {trip.courses.length} {t('golfCourses').toLowerCase()}
                  </span>
                )}
              </div>

              {trip.intro.length > 0 && (
                <div className="mt-6 flex flex-col gap-4">
                  {trip.intro.map((paragraph, idx) => (
                    <p
                      key={idx}
                      className="whitespace-pre-line text-sm leading-relaxed text-[#735c38] sm:text-base"
                      style={body}
                    >
                      {paragraph}
                    </p>
                  ))}
                </div>
              )}
            </div>

            <div className="order-3">
              {trip.highlights.length > 0 && (
                <div id="trip-highlights" className="mt-12 scroll-mt-28 lg:scroll-mt-44">
                  <SectionHeading>{t('tripHighlights')}:</SectionHeading>
                  <BulletList items={trip.highlights} />
                </div>
              )}

              {trip.courses.length > 0 && (
                <div id="golf-courses" className="mt-12 scroll-mt-28 lg:scroll-mt-44">
                  <SectionHeading>{t('golfCourses')}:</SectionHeading>
                  <div className="mt-4 flex flex-col gap-3">
                    {trip.courses.map((course, idx) => (
                      <div
                        key={idx}
                        className="border border-l-4 border-[#e5e5e5] border-l-[#735c38]/60 bg-white px-5 py-4"
                      >
                        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                          <p
                            className="min-w-0 text-sm font-bold uppercase tracking-wide text-[#735c38] hyphens-auto sm:text-base"
                            style={body}
                          >
                            {course.name}
                          </p>
                          {course.holes && (
                            <p className="text-xs text-[#735c38]/70 sm:text-sm" style={body}>
                              {t('holes', { count: course.holes })}
                            </p>
                          )}
                        </div>
                        {course.description && (
                          <p
                            className="mt-2 whitespace-pre-line text-sm leading-relaxed text-[#735c38]/80"
                            style={body}
                          >
                            {course.description}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {trip.itinerary.length > 0 && (
                <div id="travel-itinerary" className="mt-12 scroll-mt-28 lg:scroll-mt-44">
                  <SectionHeading>{t('travelItinerary')}:</SectionHeading>
                  <div className="mt-5 flex justify-end">
                    <button
                      type="button"
                      onClick={toggleAll}
                      className="text-sm font-medium text-[#735c38] underline underline-offset-2 transition-colors hover:text-[#735c38]/80"
                      style={body}
                    >
                      {allExpanded ? t('collapseAllDays') : t('expandAllDays')}
                    </button>
                  </div>
                  <Accordion
                    type="multiple"
                    value={openItems}
                    onValueChange={setOpenItems}
                    className="mt-2"
                  >
                    {trip.itinerary.map((day, i) => (
                      <AccordionItem key={i} value={`day-${i}`} className="border-border">
                        <AccordionTrigger
                          className="text-left text-sm font-semibold text-[#735c38] sm:text-base"
                          style={body}
                        >
                          {t('dayNumber', { n: i + 1 })}: {day.title}
                        </AccordionTrigger>
                        <AccordionContent>
                          <p
                            className="whitespace-pre-line text-sm leading-relaxed text-[#735c38]/80 sm:text-base"
                            style={body}
                          >
                            {day.content || t('detailsComingSoon')}
                          </p>
                        </AccordionContent>
                      </AccordionItem>
                    ))}
                  </Accordion>
                </div>
              )}

              {(trip.includes.length > 0 || trip.excludes.length > 0) && (
                <div id="whats-included" className="mt-12 scroll-mt-28 lg:scroll-mt-44">
                  {trip.includes.length > 0 && (
                    <>
                      <SectionHeading>{t('whatsIncluded')}:</SectionHeading>
                      <ul className="mt-4 space-y-2">
                        {trip.includes.map((item, idx) => (
                          <li
                            key={idx}
                            className="flex items-start gap-3 text-sm leading-relaxed text-[#735c38]/80 sm:text-base"
                            style={body}
                          >
                            <span className="mt-0.5 text-green-600">&#10003;</span>
                            <span>{item}</span>
                          </li>
                        ))}
                      </ul>
                    </>
                  )}
                  {trip.excludes.length > 0 && (
                    <>
                      <div className={trip.includes.length > 0 ? 'mt-8' : ''}>
                        <SectionHeading>{t('whatsNotIncluded')}:</SectionHeading>
                      </div>
                      <ul className="mt-4 space-y-2">
                        {trip.excludes.map((item, idx) => (
                          <li
                            key={idx}
                            className="flex items-start gap-3 text-sm leading-relaxed text-[#735c38]/80 sm:text-base"
                            style={body}
                          >
                            <span className="mt-0.5 text-red-600">&#10007;</span>
                            <span>{item}</span>
                          </li>
                        ))}
                      </ul>
                    </>
                  )}
                </div>
              )}
            </div>

            <div id="packages" className="order-5 mt-12 scroll-mt-28 lg:scroll-mt-44">
              <SectionHeading>{t('packages')}</SectionHeading>
              <p
                className="mt-3 text-sm leading-relaxed text-[#735c38]/80 sm:text-base"
                style={body}
              >
                {t('choosePackage')}
              </p>
              <div className="mt-6 flex flex-col gap-4">
                {trip.packages.length > 0 ? (
                  trip.packages.map((pkg) => (
                    <div
                      key={pkg.id}
                      className="flex flex-col gap-4 border border-l-4 border-[#e5e5e5] border-l-[#495c48] bg-white px-6 py-6 sm:flex-row sm:items-center sm:justify-between sm:px-8 sm:py-7"
                    >
                      <div className="min-w-0 flex-1">
                        <p
                          className="text-lg font-bold uppercase tracking-wide text-[#735c38] hyphens-auto sm:text-xl"
                          style={body}
                        >
                          {pkg.name}
                        </p>
                        <p className="mt-2 text-base sm:text-lg" style={body}>
                          <PackagePrice
                            price={pkg.price}
                            from={trip.showFromPrice ? t('from') : null}
                          />
                        </p>
                      </div>
                      <Link
                        href={bookHref(pkg.id)}
                        className="inline-block whitespace-nowrap bg-[#495c48] px-8 py-3 text-center text-sm font-semibold text-white transition-colors hover:bg-[#3a4a3b] sm:px-10 sm:py-3.5 sm:text-base"
                        style={body}
                      >
                        {t('inquireNow')}
                      </Link>
                    </div>
                  ))
                ) : (
                  <Link
                    href={bookHref()}
                    className="inline-block w-fit bg-[#495c48] px-10 py-3.5 text-sm font-semibold text-white transition-colors hover:bg-[#3a4a3b] sm:text-base"
                    style={body}
                  >
                    {t('inquireNow')}
                  </Link>
                )}
              </div>
            </div>
          </div>

          {/* Right column — every photo, then the refund policy */}
          <div className="contents lg:flex lg:flex-col lg:gap-12">
            {trip.galleryImages.length > 0 && (
              <div className="order-2 mt-10 lg:order-none lg:mt-0">
                <div className="lg:hidden">
                  <ImageCarousel images={trip.galleryImages} alt={trip.title} />
                </div>
                {/* First photo large, the rest two per row (an odd one out
                    at the end goes full width) */}
                <div className="hidden lg:grid lg:grid-cols-2 lg:gap-3">
                  {trip.galleryImages.map((image, idx) => (
                    <img
                      key={idx}
                      src={image}
                      alt={`${trip.title} ${idx + 1}`}
                      loading="lazy"
                      className={`aspect-[4/3] w-full object-cover ${
                        idx === 0 ||
                        (idx === trip.galleryImages.length - 1 && idx % 2 === 1)
                          ? 'col-span-2'
                          : ''
                      }`}
                    />
                  ))}
                </div>
              </div>
            )}

            {trip.accommodationImage && (
              <div
                id="accommodations"
                className="order-4 mt-12 scroll-mt-28 lg:order-none lg:mt-0 lg:scroll-mt-44"
              >
                <SectionHeading>{t('accommodations')}:</SectionHeading>
                <img
                  src={trip.accommodationImage}
                  alt={`${trip.title} ${t('accommodations')}`}
                  loading="lazy"
                  className="mt-4 aspect-[16/10] w-full object-cover lg:aspect-[4/3]"
                />
              </div>
            )}

            {trip.refundPolicy && (
              <div
                id="refund-policy"
                className="order-6 mt-12 scroll-mt-28 lg:order-none lg:mt-0 lg:scroll-mt-44"
              >
                <RefundPolicy text={trip.refundPolicy} title={t('refundPolicy')} />
              </div>
            )}
          </div>
        </div>
      </section>
    </div>
  )
}
