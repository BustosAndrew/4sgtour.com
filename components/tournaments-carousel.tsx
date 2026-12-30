'use client'

import Link from 'next/link'
import { useState, useRef, useEffect } from 'react'
import {
  ChevronLeft,
  ChevronRight,
  MapPin,
  Calendar,
} from 'lucide-react'

type TournamentItem = {
  id: string
  title: string
  location: string
  date: string
  duration: string | null
  price: string | null
  image: string | null
  href: string
}

const ARROW_CLASS =
  'flex h-11 w-11 lg:h-12 lg:w-12 items-center justify-center rounded-full border border-[#735c38] bg-white text-[#735c38] transition-colors hover:bg-[#735c38] hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#735c38] disabled:pointer-events-none disabled:opacity-30 sm:absolute sm:top-1/2 sm:z-20 sm:-translate-y-1/2 sm:disabled:invisible'

const FADE_CLASS =
  'pointer-events-none absolute inset-y-0 z-10 w-10 from-[#fffff8] to-transparent transition-opacity duration-500 sm:w-12 lg:w-16'

export function TournamentsCarousel({ events }: { events: TournamentItem[] }) {
  const [currentIndex, setCurrentIndex] = useState(0)
  const [perView, setPerView] = useState(1)
  const trackRef = useRef<HTMLDivElement>(null)

  // How many cards fit is decided in CSS (--per-view on the track, by
  // breakpoint); read it back so the arrows stop at the last card.
  useEffect(() => {
    const update = () => {
      if (!trackRef.current) return
      const value = getComputedStyle(trackRef.current).getPropertyValue(
        '--per-view',
      )
      setPerView(Number(value) || 1)
    }
    update()
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  }, [])

  const maxIndex = Math.max(0, events.length - perView)
  // Every card already on screen: no arrows
  const arrowVisibility = maxIndex === 0 ? 'hidden' : ''

  useEffect(() => {
    setCurrentIndex((prev) => Math.min(prev, maxIndex))
  }, [maxIndex])

  const goToPrev = () => {
    setCurrentIndex((prev) => Math.max(0, prev - 1))
  }

  const goToNext = () => {
    setCurrentIndex((prev) => Math.min(maxIndex, prev + 1))
  }

  return (
    // Same container as DestinationsCarousel, so both rows line up.
    <div className="container">
      <div className="relative">
        <div className="relative overflow-hidden">
          {/* One grid for all cards: each card spans the five rows as a subgrid,
              so a title that wraps (German, Korean) makes every card grow and the
              location, date and price lines stay level. */}
          <div
            ref={trackRef}
            className="grid grid-flow-col grid-rows-[repeat(5,auto)] gap-x-[var(--gap)] auto-cols-[calc((100%-(var(--per-view)-1)*var(--gap))/var(--per-view))] transition-transform duration-500 ease-out [--gap:1.25rem] [--per-view:1] sm:[--per-view:2] lg:[--per-view:3] xl:[--gap:1.5rem] 2xl:[--per-view:4]"
            style={{
              transform: `translateX(calc(${-currentIndex} * (100% + var(--gap)) / var(--per-view)))`,
            }}
          >
            {events.map((item) => (
              <Link
                key={item.id}
                href={item.href}
                className="group row-span-5 grid grid-rows-subgrid border border-gray-200 bg-white pb-6 text-center"
                style={{ fontFamily: 'var(--font-body)' }}
              >
                <div className="aspect-[4/3] overflow-hidden">
                  <img
                    src={item.image || '/placeholder.svg'}
                    alt={item.title}
                    className="h-full w-full object-cover group-hover:scale-105 transition-transform duration-500"
                    draggable={false}
                  />
                </div>
                <h3
                  className="self-center px-8 pt-6 pb-4 text-base md:text-lg font-bold text-[#735C38] uppercase tracking-wide text-balance break-keep"
                  style={{ fontFamily: 'var(--font-body)' }}
                >
                  {item.title}
                </h3>
                <div className="flex items-center justify-center gap-2 px-4 pb-2 text-[#22333b]">
                  <MapPin className="h-4 w-4 flex-shrink-0" />
                  <span className="text-sm font-semibold">{item.location}</span>
                </div>
                <div className="flex items-center justify-center gap-2 px-4 text-[#22333b]">
                  <Calendar className="h-4 w-4 flex-shrink-0" />
                  <span className="text-sm font-semibold">{item.date}</span>
                </div>
                {item.price && (
                  <p className="px-4 pt-4 text-lg font-bold text-[#735C38]">
                    {item.price}
                  </p>
                )}
              </Link>
            ))}
          </div>

          {/* White fade on a side only while there are more cards that way */}
          <div
            data-fade="left"
            className={`${FADE_CLASS} left-0 bg-gradient-to-r ${currentIndex > 0 ? 'opacity-100' : 'opacity-0'}`}
          />
          <div
            data-fade="right"
            className={`${FADE_CLASS} right-0 bg-gradient-to-l ${currentIndex < maxIndex ? 'opacity-100' : 'opacity-0'}`}
          />
        </div>

        {/* On the edges of the row from sm up; below the card on phones */}
        <div className="mt-6 flex justify-center gap-4 sm:contents">
          <button
            type="button"
            onClick={goToPrev}
            disabled={currentIndex === 0}
            className={`${ARROW_CLASS} sm:left-0 sm:-translate-x-1/2 ${arrowVisibility}`}
            aria-label="Previous slide"
          >
            <ChevronLeft className="h-5 w-5" strokeWidth={2} />
          </button>
          <button
            type="button"
            onClick={goToNext}
            disabled={currentIndex >= maxIndex}
            className={`${ARROW_CLASS} sm:right-0 sm:translate-x-1/2 ${arrowVisibility}`}
            aria-label="Next slide"
          >
            <ChevronRight className="h-5 w-5" strokeWidth={2} />
          </button>
        </div>
      </div>
    </div>
  )
}
