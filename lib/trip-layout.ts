// The trip page's structured overview (migration 065): intro paragraphs,
// What's Included / Not Included lists and a day-by-day itinerary, each in
// English, Korean and German. Highlights stay in trips.highlights and are
// edited where they always were.
//
// Pure — shared by the admin create/edit forms (state ⇄ request body) and the
// trip API routes (body → columns / rows).

export type LayoutLang = 'en' | 'ko' | 'de'
export const LAYOUT_LANGS: LayoutLang[] = ['en', 'ko', 'de']

type PerLang<T> = Record<LayoutLang, T>

export interface TripLayoutDay {
  /** Row id once saved; undefined for a day added in the form */
  id?: string
  title: PerLang<string>
  content: PerLang<string>
}

export interface TripLayoutState {
  /** Paragraphs, separated by a blank line, as the admin types them */
  intro: PerLang<string>
  includes: PerLang<string[]>
  excludes: PerLang<string[]>
  days: TripLayoutDay[]
}

/** The trip columns this helper owns, without language suffixes. */
export const TRIP_LAYOUT_ARRAY_FIELDS = [
  'overview_intro',
  'trip_includes',
  'trip_excludes',
] as const

const suffix = (lang: LayoutLang) => (lang === 'en' ? '' : `_${lang}`)

const perLang = <T>(make: (lang: LayoutLang) => T): PerLang<T> => ({
  en: make('en'),
  ko: make('ko'),
  de: make('de'),
})

export function cleanTextList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.map((item) => String(item ?? '').trim()).filter(Boolean)
    : []
}

export function paragraphsToText(paragraphs: unknown): string {
  return cleanTextList(paragraphs).join('\n\n')
}

export function textToParagraphs(text: string): string[] {
  return text
    .split(/\r?\n\s*\r?\n/)
    .map((p) => p.trim())
    .filter(Boolean)
}

export function emptyTripLayout(): TripLayoutState {
  return {
    intro: perLang(() => ''),
    includes: perLang(() => []),
    excludes: perLang(() => []),
    days: [],
  }
}

/** Form state from a trip row and its trip_itinerary_days rows. */
export function tripLayoutFromRow(trip: any, days: any[] | null | undefined): TripLayoutState {
  return {
    intro: perLang((l) => paragraphsToText(trip?.[`overview_intro${suffix(l)}`])),
    includes: perLang((l) => cleanTextList(trip?.[`trip_includes${suffix(l)}`])),
    excludes: perLang((l) => cleanTextList(trip?.[`trip_excludes${suffix(l)}`])),
    days: [...(days || [])]
      .sort((a, b) => (a.display_order ?? 0) - (b.display_order ?? 0))
      .map((day) => ({
        id: day.id,
        title: perLang((l) => day[`title${suffix(l)}`] || ''),
        content: perLang((l) => day[`content${suffix(l)}`] || ''),
      })),
  }
}

/**
 * After the edit form's Translate dialog wrote translations to the database:
 * keep the form's English (it may hold unsaved edits) and take the Korean /
 * German from the fresh rows, so a later save doesn't send stale (empty)
 * translations back and wipe what was just translated.
 */
export function mergeLayoutTranslations(
  current: TripLayoutState,
  fresh: TripLayoutState,
): TripLayoutState {
  const pick = <T>(cur: PerLang<T>, next: PerLang<T>, empty: (v: T) => boolean): PerLang<T> => ({
    en: cur.en,
    ko: empty(next.ko) ? cur.ko : next.ko,
    de: empty(next.de) ? cur.de : next.de,
  })
  const emptyText = (v: string) => !v.trim()
  const emptyList = (v: string[]) => v.length === 0
  return {
    intro: pick(current.intro, fresh.intro, emptyText),
    includes: pick(current.includes, fresh.includes, emptyList),
    excludes: pick(current.excludes, fresh.excludes, emptyList),
    days: current.days.map((day) => {
      const match = day.id ? fresh.days.find((d) => d.id === day.id) : undefined
      if (!match) return day
      return {
        ...day,
        title: pick(day.title, match.title, emptyText),
        content: pick(day.content, match.content, emptyText),
      }
    }),
  }
}

export interface ItineraryDayInput {
  id?: string
  title: string
  title_ko: string | null
  title_de: string | null
  content: string | null
  content_ko: string | null
  content_de: string | null
}

/**
 * The request-body fields for the trip API. Korean / German lists are sent
 * only when the admin has something in them, so an empty form tab never wipes
 * a translation the translate route wrote — the same rule as highlights.
 */
export function tripLayoutToBody(state: TripLayoutState): Record<string, unknown> {
  const body: Record<string, unknown> = {}
  const lists: Record<(typeof TRIP_LAYOUT_ARRAY_FIELDS)[number], PerLang<string[]>> = {
    overview_intro: perLang((l) => textToParagraphs(state.intro[l])),
    trip_includes: perLang((l) => cleanTextList(state.includes[l])),
    trip_excludes: perLang((l) => cleanTextList(state.excludes[l])),
  }
  for (const field of TRIP_LAYOUT_ARRAY_FIELDS) {
    body[field] = lists[field].en
    for (const lang of ['ko', 'de'] as const) {
      if (lists[field][lang].length > 0) body[`${field}_${lang}`] = lists[field][lang]
    }
  }

  const text = (value: string) => value.trim() || null
  body.itinerary_days = state.days
    .filter((day) => day.title.en.trim())
    .map<ItineraryDayInput>((day) => ({
      ...(day.id ? { id: day.id } : {}),
      title: day.title.en.trim(),
      title_ko: text(day.title.ko),
      title_de: text(day.title.de),
      content: text(day.content.en),
      content_ko: text(day.content.ko),
      content_de: text(day.content.de),
    }))
  return body
}

/**
 * Trip columns from a request body (API side). Only fields present in the
 * body are returned, so a caller that doesn't send them — the .de / .at
 * forms, older clients — leaves them as they are.
 */
export function tripLayoutColumnsFromBody(body: any): Record<string, string[] | null> {
  const columns: Record<string, string[] | null> = {}
  for (const field of TRIP_LAYOUT_ARRAY_FIELDS) {
    for (const lang of LAYOUT_LANGS) {
      const key = `${field}${suffix(lang)}`
      if (body && key in body) {
        const list = cleanTextList(body[key])
        columns[key] = list.length > 0 ? list : null
      }
    }
  }
  return columns
}
