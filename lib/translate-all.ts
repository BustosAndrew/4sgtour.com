import type { SupabaseClient } from '@supabase/supabase-js'
import { translateFields } from '@/lib/translate-text'
import { runWithConcurrency } from '@/lib/run-with-concurrency'

/**
 * The work behind the two "Translate all" buttons on Admin → Courses
 * (`/api/admin/translate-trips`, `/api/admin/translate-tournaments`): finds
 * every MISSING Korean / German translation on a row and on the child rows
 * its public page shows, and fills it in. Existing translations are never
 * overwritten.
 *
 * What gets translated is described by a TranslationConfig — one for trips,
 * one for tournament events. A new translatable column or child table must be
 * added to its config, or "Translate all" silently skips it.
 */

export type Lang = 'ko' | 'de'

/** The model call; translateFields() unless a caller substitutes one. */
export type Translator = typeof translateFields

export type TranslationConfig = {
  /** The parent table, e.g. 'trips'. */
  table: string
  /** Plain text columns on the parent row: column → field type. */
  textFields: Record<string, string>
  /** text[] columns on the parent row, translated item by item and written back whole. */
  arrayFields: Record<string, string>
  /** Child tables: table → the column pointing at the parent, and column → field type. */
  children: Record<string, { parentKey: string; columns: Record<string, string> }>
}

export const TRIP_TRANSLATION: TranslationConfig = {
  table: 'trips',
  textFields: {
    title: 'title',
    description: 'description',
    location: 'location',
    refund_policy: 'description',
    overview_content: 'description',
  },
  arrayFields: {
    highlights: 'highlight',
    overview_intro: 'description',
    trip_includes: 'highlight',
    trip_excludes: 'highlight',
  },
  children: {
    packages: { parentKey: 'trip_id', columns: { name: 'title', description: 'description' } },
    trip_golf_courses: { parentKey: 'trip_id', columns: { course_name: 'title', description: 'description' } },
    trip_meal_options: { parentKey: 'trip_id', columns: { name: 'title', description: 'description' } },
    trip_transportation_options: { parentKey: 'trip_id', columns: { name: 'title', description: 'description' } },
    trip_service_options: { parentKey: 'trip_id', columns: { name: 'title', description: 'description' } },
    add_ons: { parentKey: 'trip_id', columns: { name: 'title', description: 'description' } },
    trip_itinerary_days: { parentKey: 'trip_id', columns: { title: 'title', content: 'description' } },
  },
}

// Tournament names are not here: the site translates them from
// messages/*.json (`tournaments.names`), not from tournaments.name_ko / _de.
export const TOURNAMENT_EVENT_TRANSLATION: TranslationConfig = {
  table: 'tournament_events',
  textFields: {
    title: 'title',
    location: 'location',
    duration: 'title',
  },
  arrayFields: {
    description: 'description',
    trip_highlights: 'highlight',
    travel_itinerary: 'description',
    includes: 'highlight',
    excludes: 'highlight',
  },
  children: {
    tournament_event_itinerary_days: { parentKey: 'event_id', columns: { title: 'title', content: 'description' } },
    tournament_event_pricing_tiers: { parentKey: 'event_id', columns: { name: 'title' } },
  },
}

const AI_CONCURRENCY = 3 // model calls in parallel per row
const BATCH_CHARS = 4000 // source characters per model call
const BATCH_ITEMS = 40

export type ChildRows = Record<string, any[]> // table → child rows of one parent

/** Where a translated value goes. */
type Target =
  | { kind: 'text'; column: string }
  | { kind: 'array'; column: string; index: number }
  | { kind: 'child'; table: string; id: string; column: string }

export type TranslationUnit = { target: Target; text: string; fieldType: string; lang: Lang }

const has = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0
const items = (v: unknown): string[] => (Array.isArray(v) ? v.filter(has) : [])

/**
 * A translation array is usable only if it has an entry for every source
 * item and isn't just the English copied over (what old versions of
 * "Translate all" wrote when their translate calls were refused).
 */
const arrayMissing = (source: unknown, target: unknown) => {
  const src = items(source)
  const tgt = items(target)
  if (src.length === 0) return false
  if (tgt.length !== src.length) return true
  return tgt.every((item, i) => item.trim() === src[i].trim())
}

/** Everything still untranslated for one row, in the given languages. */
export function missingUnits(
  config: TranslationConfig,
  row: any,
  children: ChildRows,
  languages: Lang[],
): TranslationUnit[] {
  const units: TranslationUnit[] = []
  for (const lang of languages) {
    for (const [column, fieldType] of Object.entries(config.textFields)) {
      if (has(row[column]) && !has(row[`${column}_${lang}`])) {
        units.push({ target: { kind: 'text', column }, text: row[column], fieldType, lang })
      }
    }
    for (const [column, fieldType] of Object.entries(config.arrayFields)) {
      if (!arrayMissing(row[column], row[`${column}_${lang}`])) continue
      items(row[column]).forEach((text, index) =>
        units.push({ target: { kind: 'array', column, index }, text, fieldType, lang }),
      )
    }
    for (const [table, { columns }] of Object.entries(config.children)) {
      for (const child of children[table] || []) {
        for (const [column, fieldType] of Object.entries(columns)) {
          if (has(child[column]) && !has(child[`${column}_${lang}`])) {
            units.push({
              target: { kind: 'child', table, id: child.id, column },
              text: child[column],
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
      console.error('[translate-all] Retry failed:', e)
    }
  })
  await runWithConcurrency(retries, AI_CONCURRENCY)
  return out
}

/** Translates and saves everything missing on one row. True if all of it worked. */
export async function translateRow(
  config: TranslationConfig,
  row: any,
  children: ChildRows,
  supabase: SupabaseClient,
  languages: Lang[],
  translate: Translator = translateFields,
): Promise<boolean> {
  const units = missingUnits(config, row, children, languages)
  const batches = languages.flatMap((lang) => pack(units.filter((u) => u.lang === lang)))

  const results = await runWithConcurrency(
    batches.map((batch) => () =>
      translateBatch(batch, translate).catch((e) => {
        console.error(`[translate-all] ${config.table} ${row.id}: a batch failed:`, e)
        return new Map<TranslationUnit, string>()
      }),
    ),
    AI_CONCURRENCY,
  )
  const translated = new Map<TranslationUnit, string>()
  for (const map of results) for (const [unit, value] of map) translated.set(unit, value)

  let ok = translated.size === units.length
  const rowUpdates: Record<string, unknown> = {}
  const childUpdates = new Map<string, { table: string; id: string; values: Record<string, string> }>()

  for (const lang of languages) {
    const mine = units.filter((u) => u.lang === lang)
    for (const unit of mine) {
      const value = translated.get(unit)
      if (!value) continue
      const t = unit.target
      if (t.kind === 'text') rowUpdates[`${t.column}_${lang}`] = value
      if (t.kind === 'child') {
        const key = `${t.table}:${t.id}`
        const entry = childUpdates.get(key) || { table: t.table, id: t.id, values: {} }
        entry.values[`${t.column}_${lang}`] = value
        childUpdates.set(key, entry)
      }
    }
    // Arrays all or nothing: a partial array would misalign with the English.
    for (const column of Object.keys(config.arrayFields)) {
      const parts = mine.filter((u) => u.target.kind === 'array' && u.target.column === column)
      if (parts.length === 0) continue
      const list = parts.map((u) => translated.get(u))
      if (list.every(has)) rowUpdates[`${column}_${lang}`] = list
    }
  }

  if (Object.keys(rowUpdates).length > 0) {
    const { error } = await supabase.from(config.table).update(rowUpdates).eq('id', row.id)
    if (error) {
      console.error(`[translate-all] Error updating ${config.table} ${row.id}:`, error)
      ok = false
    }
  }
  for (const { table, id, values } of childUpdates.values()) {
    const { error } = await supabase.from(table).update(values).eq('id', id)
    if (error) {
      console.error(`[translate-all] Error updating ${table} ${id}:`, error)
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
      console.error(`[translate-all] Could not read ${table}:`, error)
      return rows
    }
    rows.push(...(data || []))
    if (!data || data.length < 1000) return rows
  }
}

const withTranslations = (columns: string[]) => columns.flatMap((c) => [c, `${c}_ko`, `${c}_de`])

/**
 * Loads every parent row with its child rows. `rows` are the ones with
 * something missing in `languages`; `allRows` is null if the parents
 * couldn't be read.
 */
export async function loadTranslationWork(config: TranslationConfig, supabase: SupabaseClient, languages: Lang[]) {
  const parentColumns = [
    'id',
    ...withTranslations([...Object.keys(config.textFields), ...Object.keys(config.arrayFields)]),
  ]
  const { data, error } = await supabase
    .from(config.table)
    .select(parentColumns.join(', '))
    .not('title', 'is', null)
  if (error) {
    console.error(`[translate-all] Error loading ${config.table}:`, error)
    return { allRows: null, rows: [] as any[], childrenByParent: new Map<string, ChildRows>() }
  }
  const allRows = (data || []) as any[]

  const childrenByParent = new Map<string, ChildRows>()
  await Promise.all(
    Object.entries(config.children).map(async ([table, { parentKey, columns }]) => {
      const childRows = await selectAll(
        supabase,
        table,
        ['id', parentKey, ...withTranslations(Object.keys(columns))].join(', '),
      )
      for (const child of childRows) {
        const parentId = child[parentKey]
        const children = childrenByParent.get(parentId) || {}
        ;(children[table] ||= []).push(child)
        childrenByParent.set(parentId, children)
      }
    }),
  )

  const rows = allRows.filter(
    (r) => missingUnits(config, r, childrenByParent.get(r.id) || {}, languages).length > 0,
  )
  return { allRows, rows, childrenByParent }
}
