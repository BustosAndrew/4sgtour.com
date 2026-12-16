import type { ProRecommendedRegion } from '@/lib/types/database'

/**
 * The Pro-Recommended page (/pro-recommended) lists trips in one section per
 * region, in this order. A trip opts in on the first step of the trip create /
 * edit forms, which set trips.pro_recommended_region (null = not listed). The
 * column only accepts these values (migrations 064, 066), so a new region needs
 * a migration, a label here and in messages/*.json, and an image on the page.
 */

export const PRO_RECOMMENDED_REGIONS: ProRecommendedRegion[] = [
  'europe',
  'americas',
  'asia',
]

export const PRO_RECOMMENDED_REGION_LABELS: Record<
  ProRecommendedRegion,
  string
> = {
  europe: 'Europe',
  americas: 'Americas',
  asia: 'Asia',
}

export function isProRecommendedRegion(
  value: unknown,
): value is ProRecommendedRegion {
  return (
    typeof value === 'string' &&
    (PRO_RECOMMENDED_REGIONS as string[]).includes(value)
  )
}

/** The section a trip's continent belongs in, if the page has one. */
export function suggestProRecommendedRegion(
  continent: string | null | undefined,
): ProRecommendedRegion | null {
  if (continent === 'Europe') return 'europe'
  if (continent === 'North America' || continent === 'Latin America') {
    return 'americas'
  }
  if (continent === 'Asia') return 'asia'
  return null
}

/**
 * Reads pro_recommended_region from an admin trip request body. undefined
 * (the field absent) leaves the column alone; anything that isn't a region
 * clears it.
 */
export function proRecommendedRegionFromBody(
  value: unknown,
): ProRecommendedRegion | null | undefined {
  if (value === undefined) return undefined
  return isProRecommendedRegion(value) ? value : null
}
