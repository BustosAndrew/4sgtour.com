import type { ProRecommendedRegion } from '@/lib/types/database'

/**
 * The Pro-Recommended page (/pro-recommended) lists trips in two sections.
 * A trip opts in on the first step of the trip create / edit forms, which
 * set trips.pro_recommended_region (migration 064; null = not listed).
 */

export const PRO_RECOMMENDED_REGIONS: ProRecommendedRegion[] = [
  'europe',
  'americas',
]

export const PRO_RECOMMENDED_REGION_LABELS: Record<
  ProRecommendedRegion,
  string
> = {
  europe: 'Europe',
  americas: 'Americas',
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
