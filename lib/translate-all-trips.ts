import type { SupabaseClient } from '@supabase/supabase-js'
import { translateFields } from '@/lib/translate-text'
import { runWithConcurrency } from '@/lib/run-with-concurrency'

/**
 * The work behind Admin → Courses → "Translate all"
 * (`/api/admin/translate-trips`): finds every MISSING Korean / German
 * translation on a trip — its own fields and every child table the trip page
 * shows — and fills it in. Existing translations are never overwritten.
 *
 * Kept out of the route so it can run with any Supabase client.
 */

export type Lang = 'ko' | 'de'

/** The model call; translateFields() unless a caller substitutes one. */
export type Translator = typeof translateFields

const AI_CONCURRENCY = 3 // model calls in parallel per trip
const BATCH_CHARS = 4000 // source characters per model call
const BATCH_ITEMS = 40

export const TRIP_TEXT_FIELDS: Record<string, string> = {
  title: 'title',
  description: 'description',
  location: 'location',
  refund_policy: 'description',
  overview_content: 'description',
}

// Arrays, translated item by item and written back whole.
export const TRIP_ARRAY_FIELDS: Record<string, string> = {
  highlights: 'highlight',
  overview_intro: 'description',
  trip_includes: 'highlight',
  trip_excludes: 'highlight',
}

// Child tables, by trip_id: column → field type.
export const TRIP_CHILD_TABLES: Record<string, Record<string, string>> = {
  packages: { name: 'title', description: 'description' },
  trip_golf_courses: { course_name: 'title', description: 'description' },
  trip_meal_options: { name: 'title', description: 'description' },
  trip_transportation_options: { name: 'title', description: 'description' },
  trip_service_options: { name: 'title', description: 'description' },
  add_ons: { name: 'title', description: 'description' },
  trip_itinerary_days: { title: 'title', content: 'description' },
}

export type ChildRows = Record<string, any[]> // table → rows of one trip

/** Where a translated value goes. */
type Target =
  | { kind: 'trip'; column: string }
  | { kind: 'array'; column: string; index: number }
  | { kind: 'row'; table: string; id: string; column: string }

export type TranslationUnit = { target: Target; text: string; fieldType: string; lang: Lang }

const has = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0
const items = (v: unknown): string[] => (Array.isArray(v) ? v.filter(has) : [])

/**
 * A translation array is usable only if it has an entry for every source
 * item and isn't just the English copied over (what an old version of
 * "Translate all" wrote for highlights when its translate calls were refused).
 */
const arrayMissing = (source: unknown, target: unknown) => {
  const src = items(source)
  const tgt = items(target)
  if (src.length === 0) return false
  if (tgt.length !== src.length) return true
  return tgt.every((item, i) => item.trim() === src[i].trim())
}

/** Everything still untranslated for one trip, in the given languages. */
export function missingUnits(trip: any, children: ChildRows, languages: Lang[]): TranslationUnit[] {
  const units: TranslationUnit[] = []
  for (const lang of languages) {
    for (const [column, fieldType] of Object.entries(TRIP_TEXT_FIELDS)) {
      if (has(trip[column]) && !has(trip[`${column}_${lang}`])) {
        units.push({ target: { kind: 'trip', column }, text: trip[column], fieldType, lang })
      }
    }
    for (const [column, fieldType] of Object.entries(TRIP_ARRAY_FIELDS)) {
      if (!arrayMissing(trip[column], trip[`${column}_${lang}`])) continue
      items(trip[column]).forEach((text, index) =>
        units.push({ target: { kind: 'array', column, index }, text, fieldType, lang }),
      )
    }
    for (const [table, columns] of Object.entries(TRIP_CHILD_TABLES)) {
      for (const row of children[table] || []) {
        for (const [column, fieldType] of Object.entries(columns)) {
          if (has(row[column]) && !has(row[`${column}_${lang}`])) {
            units.push({
              target: { kind: 'row', table, id: row.id, column },
              text: row[column],
              fieldType,
              lang,
            })
          }
        }
      }
    }
  }
  return units
}

/** Packs units of one language into model calls under the size budget. */
function pack(units: TranslationUnit[]): TranslationUnit[][] {
  const batches: TranslationUnit[][] = []
  let current: TranslationUnit[] = []
  let chars = 0
  for (const unit of units) {
    if (current.length > 0 && (chars + unit.text.length > BATCH_CHARS || current.length >= BATCH_ITEMS)) {
      batches.push(current)
      current = []
      chars = 0
    }
    current.push(unit)
    chars += unit.text.length
  }
  if (current.length > 0) batches.push(current)
  return batches
}

/** One model call for a batch; keys it dropped are retried one by one. */
async function translateBatch(
  batch: TranslationUnit[],
  translate: Translator,
): Promise<Map<TranslationUnit, string>> {
  const lang = batch[0].lang
  const fields = batch.map((u, i) => ({ field: `f${i}`, text: u.text, fieldType: u.fieldType }))
  const out = new Map<TranslationUnit, string>()
  const first = await translate({ fields, targetLanguage: lang, sourceLanguage: 'en' })
  for (const [key, value] of Object.entries(first.translations)) out.set(batch[Number(key.slice(1))], value)
  const retries = first.missingKeys.map((key) => async () => {
    const unit = batch[Number(key.slice(1))]
    try {
      const retry = await translate({
        fields: [{ field: 'f0', text: unit.text, fieldType: unit.fieldType }],
        targetLanguage: lang,
        sourceLanguage: 'en',
      })
      if (retry.translations.f0) out.set(unit, retry.translations.f0)
    } catch (e) {
      console.error('[translate-trips] Retry failed:', e)
    }
  })
  await runWithConcurrency(retries, AI_CONCURRENCY)
  return out
}

/** Translates and saves everything missing on one trip. True if all of it worked. */
export async function translateTrip(
  trip: any,
  children: ChildRows,
  supabase: SupabaseClient,
  languages: Lang[],
  translate: Translator = translateFields,
): Promise<boolean> {
  const units = missingUnits(trip, children, languages)
  const batches = languages.flatMap((lang) => pack(units.filter((u) => u.lang === lang)))

  const results = await runWithConcurrency(
    batches.map((batch) => () =>
      translateBatch(batch, translate).catch((e) => {
        console.error(`[translate-trips] Trip ${trip.id}: a batch failed:`, e)
        return new Map<TranslationUnit, string>()
      }),
    ),
    AI_CONCURRENCY,
  )
  const translated = new Map<TranslationUnit, string>()
  for (const map of results) for (const [unit, value] of map) translated.set(unit, value)

  let ok = translated.size === units.length
  const tripUpdates: Record<string, unknown> = {}
  const rowUpdates = new Map<string, { table: string; id: string; values: Record<string, string> }>()

  for (const lang of languages) {
    const mine = units.filter((u) => u.lang === lang)
    for (const unit of mine) {
      const value = translated.get(unit)
      if (!value) continue
      const t = unit.target
      if (t.kind === 'trip') tripUpdates[`${t.column}_${lang}`] = value
      if (t.kind === 'row') {
        const key = `${t.table}:${t.id}`
        const entry = rowUpdates.get(key) || { table: t.table, id: t.id, values: {} }
        entry.values[`${t.column}_${lang}`] = value
        rowUpdates.set(key, entry)
      }
    }
    // Arrays all or nothing: a partial array would misalign with the English.
    for (const column of Object.keys(TRIP_ARRAY_FIELDS)) {
      const parts = mine.filter((u) => u.target.kind === 'array' && u.target.column === column)
      if (parts.length === 0) continue
      const list = parts.map((u) => translated.get(u))
      if (list.every(has)) tripUpdates[`${column}_${lang}`] = list
    }
  }

  if (Object.keys(tripUpdates).length > 0) {
    const { error } = await supabase.from('trips').update(tripUpdates).eq('id', trip.id)
    if (error) {
      console.error(`[translate-trips] Error updating trip ${trip.id}:`, error)
      ok = false
    }
  }
  for (const { table, id, values } of rowUpdates.values()) {
    const { error } = await supabase.from(table).update(values).eq('id', id)
    if (error) {
      console.error(`[translate-trips] Error updating ${table} ${id}:`, error)
      ok = false
    }
  }
  return ok
}

/** All rows of a table (PostgREST returns at most 1000 per request). */
async function selectAll(supabase: SupabaseClient, table: string, columns: string): Promise<any[]> {
  const rows: any[] = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .from(table)
      .select(columns)
      .order('id')
      .range(from, from + 999)
    if (error) {
      // A table that doesn't exist yet (migration not run) has nothing to translate.
      console.error(`[translate-trips] Could not read ${table}:`, error)
      return rows
    }
    rows.push(...(data || []))
    if (!data || data.length < 1000) return rows
  }
}

const withTranslations = (columns: string[]) => columns.flatMap((c) => [c, `${c}_ko`, `${c}_de`])

/**
 * Loads every trip with its child rows. `trips` are the ones with something
 * missing in `languages`; `allTrips` is null if the trips couldn't be read.
 */
export async function loadTranslationWork(supabase: SupabaseClient, languages: Lang[]) {
  const tripColumns = [
    'id',
    ...withTranslations([...Object.keys(TRIP_TEXT_FIELDS), ...Object.keys(TRIP_ARRAY_FIELDS)]),
  ]
  const { data, error } = await supabase.from('trips').select(tripColumns.join(', ')).not('title', 'is', null)
  if (error) {
    console.error('[translate-trips] Error loading trips:', error)
    return { allTrips: null, trips: [] as any[], childrenByTrip: new Map<string, ChildRows>() }
  }
  const allTrips = (data || []) as any[]

  const childrenByTrip = new Map<string, ChildRows>()
  await Promise.all(
    Object.entries(TRIP_CHILD_TABLES).map(async ([table, columns]) => {
      const rows = await selectAll(
        supabase,
        table,
        ['id', 'trip_id', ...withTranslations(Object.keys(columns))].join(', '),
      )
      for (const row of rows) {
        const children = childrenByTrip.get(row.trip_id) || {}
        ;(children[table] ||= []).push(row)
        childrenByTrip.set(row.trip_id, children)
      }
    }),
  )

  const trips = allTrips.filter(
    (t) => missingUnits(t, childrenByTrip.get(t.id) || {}, languages).length > 0,
  )
  return { allTrips, trips, childrenByTrip }
}
