'use client'

import { Award } from 'lucide-react'
import { Label } from '@/components/ui/label'
import {
  PRO_RECOMMENDED_REGIONS,
  PRO_RECOMMENDED_REGION_LABELS,
  suggestProRecommendedRegion,
} from '@/lib/pro-recommended'
import type { ProRecommendedRegion } from '@/lib/types/database'

export interface ProRecommendedValue {
  /** null until the admin answers (new trips only). */
  listed: boolean | null
  region: ProRecommendedRegion | null
}

export function proRecommendedValueFromTrip(
  region: ProRecommendedRegion | null | undefined,
): ProRecommendedValue {
  return { listed: !!region, region: region ?? null }
}

/** What the trip API expects in `pro_recommended_region`. */
export function proRecommendedRegionToSave(value: ProRecommendedValue) {
  return value.listed ? value.region : null
}

/** Step-1 validation errors for the question (empty when answered). */
export function proRecommendedErrors(value: ProRecommendedValue): string[] {
  if (value.listed === null) {
    return ['Answer whether this trip is for the Pro-Recommended page']
  }
  if (value.listed && !value.region) {
    const sections = PRO_RECOMMENDED_REGIONS.map(
      (region) => PRO_RECOMMENDED_REGION_LABELS[region],
    ).join(', ')
    return [`Choose the Pro-Recommended page section (${sections})`]
  }
  return []
}

function choiceClass(selected: boolean) {
  return `rounded-full border px-4 py-2 text-sm transition-colors sm:px-6 ${
    selected
      ? 'border-primary bg-primary text-white'
      : 'border-muted-foreground/30 bg-background text-foreground hover:border-primary/50'
  }`
}

/**
 * First question on the trip create / edit forms: is this trip for the
 * Pro-Recommended page (/pro-recommended), and in which section?
 */
export function ProRecommendedField({
  value,
  onChange,
  continent,
}: {
  value: ProRecommendedValue
  onChange: (value: ProRecommendedValue) => void
  /** The trip's continent, to preselect a section. */
  continent?: string | null
}) {
  return (
    <div className="space-y-4 rounded-lg border border-[#735c38]/30 bg-[#fffff8] p-4 sm:p-5">
      <div className="flex items-start gap-3">
        <Award className="mt-0.5 h-5 w-5 flex-shrink-0 text-[#735c38]" />
        <div>
          <Label className="text-base text-foreground">
            Is this trip for the Pro-Recommended page? *
          </Label>
          <p className="mt-1 text-xs text-muted-foreground sm:text-sm">
            “Golf Tours Recommended by Pro Golfer Na Yeon Choi”
            (/pro-recommended). Listed trips appear only on that page, not in
            the destination listings; their trip page works as usual.
          </p>
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => onChange({ listed: false, region: value.region })}
          className={choiceClass(value.listed === false)}
        >
          No
        </button>
        <button
          type="button"
          onClick={() =>
            onChange({
              listed: true,
              region: value.region ?? suggestProRecommendedRegion(continent),
            })
          }
          className={choiceClass(value.listed === true)}
        >
          Yes, list it on that page
        </button>
      </div>

      {value.listed && (
        <div className="space-y-2">
          <Label className="text-sm text-foreground">Section *</Label>
          <div className="flex flex-wrap gap-2">
            {PRO_RECOMMENDED_REGIONS.map((region) => (
              <button
                key={region}
                type="button"
                onClick={() => onChange({ listed: true, region })}
                className={choiceClass(value.region === region)}
              >
                {PRO_RECOMMENDED_REGION_LABELS[region]}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

/** Small label marking a trip that is on the Pro-Recommended page. */
export function ProRecommendedBadge({
  region,
  className = '',
}: {
  region: ProRecommendedRegion
  className?: string
}) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border border-[#735c38]/40 bg-[#fffff8] px-2 py-0.5 text-xs font-medium text-[#735c38] ${className}`}
      title={`Listed on the Pro-Recommended page (${PRO_RECOMMENDED_REGION_LABELS[region]})`}
    >
      <Award className="h-3 w-3" />
      Pro-Recommended · {PRO_RECOMMENDED_REGION_LABELS[region]}
    </span>
  )
}
