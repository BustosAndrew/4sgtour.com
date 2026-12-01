import type { Metadata } from 'next'
import Image from 'next/image'
import Link from 'next/link'
import { SiteHeaderWrapper } from '@/components/site-header-wrapper'
import { SiteFooter } from '@/components/site-footer'
import { getServerTranslations } from '@/lib/i18n/server'

// Skeleton page for "Golf Tours Recommended by Pro Golfer Na Yeon Choi".
//
// Planned (not built yet): admins upload packages under the Europe or
// Americas category from the admin dashboard, this page reads them from the
// database, and an API-key-authenticated route exposes the same list to a
// partner site in Korea. Until then everything below is placeholder content.

// Kept out of search results while it only holds placeholders.
export const metadata: Metadata = {
  robots: { index: false, follow: true },
}

type Category = 'europe' | 'americas'

const CATEGORIES: Category[] = ['europe', 'americas']

// Placeholder cards — same rough shape the real packages will have.
const PLACEHOLDER_COUNT = 3

export default async function ProRecommendedPage() {
  const t = await getServerTranslations('proRecommended')

  return (
    <div className="min-h-screen bg-[#fffff8]">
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

      <main>
        {/* About / message from the pro */}
        <section className="py-16 md:py-24">
          <div className="container">
            <div className="grid grid-cols-1 md:grid-cols-[280px_1fr] gap-10 items-center max-w-5xl mx-auto">
              <div className="relative aspect-[3/4] w-full max-w-[280px] mx-auto bg-[#22333b]/10 overflow-hidden">
                <Image
                  src="/placeholder-user.jpg"
                  alt="Na Yeon Choi"
                  fill
                  className="object-cover"
                  sizes="280px"
                />
              </div>
              <div className="text-center md:text-left">
                <h2
                  className="text-3xl md:text-4xl text-[#735c38] mb-6"
                  style={{ fontFamily: 'var(--font-display)' }}
                >
                  {t('aboutHeading')}
                </h2>
                <div className="w-12 h-0.5 bg-[#735c38] mb-6 mx-auto md:mx-0" />
                <p
                  className="text-[#735c38] leading-relaxed"
                  style={{ fontFamily: 'var(--font-body)' }}
                >
                  {t('aboutBody')}
                </p>
              </div>
            </div>

            {/* Category jump links */}
            <nav className="mt-16 flex justify-center gap-4">
              {CATEGORIES.map((category) => (
                <a
                  key={category}
                  href={`#${category}`}
                  className="border border-[#22333b] px-6 py-2 text-[#22333b] font-semibold uppercase tracking-wider text-sm hover:bg-[#22333b] hover:text-white transition-colors"
                  style={{ fontFamily: 'var(--font-body)' }}
                >
                  {t(category)}
                </a>
              ))}
            </nav>
          </div>
        </section>

        {/* Category sections */}
        {CATEGORIES.map((category, i) => (
          <section
            key={category}
            id={category}
            className={`py-16 md:py-20 scroll-mt-20 ${
              i % 2 === 0 ? 'bg-white' : 'bg-[#fffff8]'
            }`}
          >
            <div className="container">
              <div className="flex items-center justify-between mb-4">
                <h2
                  className="text-3xl md:text-4xl lg:text-5xl text-[#735c38]"
                  style={{ fontFamily: 'var(--font-display)' }}
                >
                  {t(category)}
                </h2>
                <div className="w-1/3 h-0.5 bg-[#735c38] hidden lg:block" />
              </div>
              <p
                className="text-[#735c38]/80 mb-10"
                style={{ fontFamily: 'var(--font-body)' }}
              >
                {t('categoryDescription')}
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
                {Array.from({ length: PLACEHOLDER_COUNT }).map((_, n) => (
                  <article
                    key={n}
                    className="bg-white border border-[#22333b]/10 shadow-sm flex flex-col"
                  >
                    <div className="relative aspect-[4/3] bg-[#22333b]/5">
                      <Image
                        src="/placeholder.jpg"
                        alt=""
                        fill
                        className="object-cover opacity-60"
                        sizes="(min-width: 1024px) 33vw, (min-width: 640px) 50vw, 100vw"
                      />
                      <span
                        className="absolute top-3 left-3 bg-[#22333b] text-white text-xs font-semibold uppercase tracking-wider px-3 py-1"
                        style={{ fontFamily: 'var(--font-body)' }}
                      >
                        {t('comingSoon')}
                      </span>
                    </div>
                    <div className="p-5 flex flex-col gap-2 flex-1">
                      <h3
                        className="text-xl text-[#22333b]"
                        style={{ fontFamily: 'var(--font-display)' }}
                      >
                        {t('placeholderTitle')}
                      </h3>
                      <p
                        className="text-sm text-[#735c38]"
                        style={{ fontFamily: 'var(--font-body)' }}
                      >
                        {t('placeholderLocation')}
                      </p>
                      <div className="mt-auto pt-4">
                        <span
                          className="inline-block text-[#22333b]/40 font-semibold uppercase tracking-wider text-sm cursor-not-allowed"
                          style={{ fontFamily: 'var(--font-body)' }}
                        >
                          {t('viewDetails')} &gt;
                        </span>
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            </div>
          </section>
        ))}

        {/* Contact CTA */}
        <section className="py-16 md:py-20 bg-[#22333b]">
          <div className="container text-center max-w-2xl mx-auto">
            <p
              className="text-white leading-relaxed mb-8"
              style={{ fontFamily: 'var(--font-body)' }}
            >
              {t('contactCta')}
            </p>
            <Link
              href="/contact"
              className="inline-flex items-center justify-center border border-white px-8 py-3 text-white font-semibold uppercase tracking-wider text-sm hover:bg-white hover:text-[#22333b] transition-colors"
              style={{ fontFamily: 'var(--font-body)' }}
            >
              {t('contactUs')}
            </Link>
          </div>
        </section>
      </main>

      <SiteFooter />
    </div>
  )
}
