import type { SupabaseClient } from '@supabase/supabase-js'
import { runTranslationJob, type JobUnit, type Translator } from '@/lib/translate-job'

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

export type { Translator }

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

export type ChildRows = Record<string, any[]> // table → child rows of one parent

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
): JobUnit[] {
  const units: JobUnit[] = []
  const parent = { table: config.table, id: row.id as string }
  for (const lang of languages) {
    for (const [column, fieldType] of Object.entries(config.textFields)) {
      if (has(row[column]) && !has(row[`${column}_${lang}`])) {
        units.push({ ...parent, column: `${column}_${lang}`, text: row[column], fieldType, lang, label: column })
      }
    }
    for (const [column, fieldType] of Object.entries(config.arrayFields)) {
      if (!arrayMissing(row[column], row[`${column}_${lang}`])) continue
      items(row[column]).forEach((text, index) =>
        units.push({ ...parent, column: `${column}_${lang}`, index, text, fieldType, lang, label: column }),
      )
    }
    for (const [table, { columns }] of Object.entries(config.children)) {
      for (const child of children[table] || []) {
        for (const [column, fieldType] of Object.entries(columns)) {
          if (has(child[column]) && !has(child[`${column}_${lang}`])) {
            units.push({ table, id: child.id, column: `${column}_${lang}`, text: child[column], fieldType, lang, label: table })
          }
        }
      }
    }
  }
  return units
}

/** Translates and saves everything missing on one row. True if all of it worked. */
export async function translateRow(
  config: TranslationConfig,
  row: any,
  children: ChildRows,
  supabase: SupabaseClient,
  languages: Lang[],
  translate?: Translator,
): Promise<boolean> {
  const units = missingUnits(config, row, children, languages)
  const result = await runTranslationJob(units, {
    supabase,
    sourceLanguage: 'en',
    translate,
    logPrefix: `[translate-all] ${config.table} ${row.id}:`,
  })
  return result.failed.length === 0 && result.notReached.length === 0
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
