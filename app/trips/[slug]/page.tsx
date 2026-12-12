import type { Metadata } from 'next'
import { cache } from 'react'
import { SiteHeaderWrapper } from '@/components/site-header-wrapper'
import { createClient } from '@/lib/supabase/server'
import { notFound } from 'next/navigation'
import { SiteFooter } from '@/components/site-footer'
import { TripDetailView, type TripDetailData } from '@/components/trip-detail-view'
import { getServerLocale } from '@/lib/i18n/server'
import { getLocalizedField } from '@/lib/i18n/get-localized-field'
import type { Locale } from '@/lib/i18n/config'

interface TripPageProps {
  params: Promise<{ slug: string }>
}

// Next calls generateMetadata and the page component separately, and a
// Supabase query is not deduped the way `fetch` is — so this page used to
// hit the database twice per request for the same row. React's `cache()`
// collapses them into one round-trip per request.
const getTrip = cache(async (slug: string) => {
  const supabase = await createClient()

  const { data } = await supabase
    .from('trips')
    .select(
      `
      *,
      destination:destinations!left(name, name_ko, name_de, country),
      packages(id, name, name_ko, name_de, description, description_ko, description_de, price),
      trip_images(id, image_url, display_order),
      trip_golf_courses(id, course_name, course_name_ko, course_name_de, description, description_ko, description_de, max_rounds, num_holes, created_at),
      trip_meal_options(id, name, name_ko, name_de, is_included),
      trip_transportation_options(id, name, name_ko, name_de, is_included),
      trip_service_options(id, name, name_ko, name_de, is_included)
    `,
    )
    .eq('slug', slug)
    .single()

  return data
})

// Read on its own so the page still renders (without an itinerary) if
// migration 065 hasn't been run yet.
async function getItinerary(tripId: string) {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('trip_itinerary_days')
    .select('id, display_order, title, title_ko, title_de, content, content_ko, content_de')
    .eq('trip_id', tripId)
    .order('display_order', { ascending: true })
  if (error) {
    console.error('[trip-page] Could not read the itinerary:', error.message)
    return []
  }
  return data || []
}

/** Free text → paragraphs, split on blank lines. */
function toParagraphs(text: string | null | undefined): string[] {
  return (text || '')
    .split(/\r?\n\s*\r?\n/)
    .map((p) => p.trim())
    .filter(Boolean)
}

function cleanList(list: unknown): string[] {
  return Array.isArray(list)
    ? list.map((item) => String(item ?? '').trim()).filter(Boolean)
    : []
}

export async function generateMetadata({
  params,
}: TripPageProps): Promise<Metadata> {
  const { slug } = await params
  const trip = await getTrip(slug)

  if (!trip) {
    return { title: 'Trip Not Found | 4 Seasons Golf Tour' }
  }

  const description =
    cleanList(trip.overview_intro)[0] ||
    trip.description ||
    `Explore ${trip.title} in ${trip.location}. Book your golf vacation with 4 Seasons Golf Tour.`

  return {
    title: `${trip.title} | 4 Seasons Golf Tour`,
    description: description.slice(0, 160),
    openGraph: {
      title: `${trip.title} | 4 Seasons Golf Tour`,
      description: description.slice(0, 160),
      images: trip.courses_photo_url ? [trip.courses_photo_url] : undefined,
      type: 'website',
    },
    twitter: {
      card: 'summary_large_image',
      title: `${trip.title} | 4 Seasons Golf Tour`,
      description: description.slice(0, 160),
      images: trip.courses_photo_url ? [trip.courses_photo_url] : undefined,
    },
  }
}

export default async function TripPage({ params }: TripPageProps) {
  const { slug } = await params
  const locale = (await getServerLocale()) as Locale

  // Already fetched during generateMetadata — served from the per-request
  // cache rather than queried again.
  const trip = await getTrip(slug)

  if (!trip || trip.is_custom) {
    notFound()
  }

  const itinerary = await getItinerary(trip.id)
  const field = (row: any, name: string) =>
    (getLocalizedField(row, name, locale) as string | null) || ''
  const list = (row: any, name: string) =>
    cleanList(getLocalizedField(row, name, locale, true))

  // Intro: the structured paragraphs, else the old free-text overview.
  let intro = list(trip, 'overview_intro')
  if (intro.length === 0) {
    intro = toParagraphs(field(trip, 'overview_content') || field(trip, 'description'))
  }

  // Included / not included: the structured lists, else what the trip's
  // meal, transport and service options say.
  const options = [
    ...(trip.trip_meal_options || []),
    ...(trip.trip_transportation_options || []),
    ...(trip.trip_service_options || []),
  ]
  let includes = list(trip, 'trip_includes')
  let excludes = list(trip, 'trip_excludes')
  if (includes.length === 0 && excludes.length === 0) {
    includes = options.filter((o: any) => o.is_included).map((o: any) => field(o, 'name')).filter(Boolean)
    excludes = options.filter((o: any) => !o.is_included).map((o: any) => field(o, 'name')).filter(Boolean)
  }

  const courses = [...(trip.trip_golf_courses || [])]
    .sort((a: any, b: any) => String(a.created_at).localeCompare(String(b.created_at)))
    .map((course: any) => ({
      name: field(course, 'course_name'),
      description: field(course, 'description') || null,
      holes: course.num_holes ? Number(course.num_holes) : null,
    }))
    .filter((course) => course.name)

  const data: TripDetailData = {
    slug: trip.slug,
    title: field(trip, 'title'),
    location: field(trip, 'location'),
    heroImage:
      trip.courses_photo_url ||
      `/placeholder.svg?height=800&width=1920&query=golf course ${trip.location}`,
    intro,
    highlights: list(trip, 'highlights'),
    courses,
    itinerary: itinerary
      .map((day: any) => ({
        title: field(day, 'title'),
        content: field(day, 'content') || null,
      }))
      .filter((day) => day.title),
    includes,
    excludes,
    galleryImages: [...(trip.trip_images || [])]
      .sort((a: any, b: any) => a.display_order - b.display_order)
      .map((img: any) => img.image_url)
      .filter(Boolean),
    accommodationImage: trip.room_photo_url || null,
    packages: [...(trip.packages || [])]
      .sort((a: any, b: any) => Number(a.price) - Number(b.price))
      .map((pkg: any) => ({
        id: pkg.id,
        name: field(pkg, 'name'),
        price: Number(pkg.price || 0),
      })),
    showFromPrice: !!trip.show_from_price,
    refundPolicy: field(trip, 'refund_policy') || null,
  }

  return (
    <div className="min-h-screen bg-[#fffff8]">
      <SiteHeaderWrapper />
      <main>
        <TripDetailView trip={data} />
      </main>
      <SiteFooter />
    </div>
  )
}
