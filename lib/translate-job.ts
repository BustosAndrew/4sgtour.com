import type { SupabaseClient } from '@supabase/supabase-js'
import { translateFields } from '@/lib/translate-text'
import { runWithConcurrency } from '@/lib/run-with-concurrency'

/**
 * The translation engine shared by every admin translate route: "Translate
 * all" (lib/translate-all.ts) and the per-trip / per-event Translate dialog
 * (/api/admin/translate-trip/[id], /api/admin/translate-event/[id]).
 *
 * Callers turn each field to translate into a JobUnit — its text and where
 * the result goes — and runTranslationJob() does the rest:
 *   - packs units of one target language into model calls of at most
 *     BATCH_CHARS source characters / BATCH_ITEMS items (one call per field,
 *     run one after another, is what used to push big trips past the 300 s
 *     function limit);
 *   - runs AI_CONCURRENCY calls at a time, retrying keys a call dropped one
 *     by one;
 *   - stops starting calls at `stopStartingAt`, so the caller always gets to
 *     save and report before the function is killed;
 *   - saves what was translated. A field the model didn't return is NOT
 *     written — copying the source text in its place would look translated
 *     and never be redone. text[] columns are written all or nothing, since a
 *     partial array would misalign with the source.
 */

export type Translator = typeof translateFields

/** One field to translate, and where its translation goes. */
export type JobUnit = {
  /** Target language. */
  lang: string
  text: string
  fieldType: string
  /** Shown in progress messages, e.g. "Itinerary day". */
  label: string
  table: string
  id: string
  /** Target column, e.g. "title_ko". */
  column: string
  /** Position in a text[] column; set for array items only. */
  index?: number
}

export type JobResult = {
  /** Fields saved. */
  applied: number
  /** Fields started but not saved (model dropped them, a call failed, or the save failed). */
  failed: JobUnit[]
  /** Fields never started because time ran out. */
  notReached: JobUnit[]
  /** The first error a model call threw, if any (e.g. credits exhausted). */
  firstError: unknown
}

const BATCH_CHARS = 4000
const BATCH_ITEMS = 40
const AI_CONCURRENCY = 3

/** Packs units into model calls: one language per call, under the size budget. */
function pack(units: JobUnit[]): JobUnit[][] {
  const byLang = new Map<string, JobUnit[]>()
  for (const u of units) {
    const list = byLang.get(u.lang) || []
    list.push(u)
    byLang.set(u.lang, list)
  }
  const batches: JobUnit[][] = []
  for (const list of byLang.values()) {
    let current: JobUnit[] = []
    let chars = 0
    for (const unit of list) {
      if (current.length > 0 && (chars + unit.text.length > BATCH_CHARS || current.length >= BATCH_ITEMS)) {
        batches.push(current)
        current = []
        chars = 0
      }
      current.push(unit)
      chars += unit.text.length
    }
    if (current.length > 0) batches.push(current)
  }
  return batches
}

/** One model call for a batch; keys it dropped are retried one by one. */
async function translateBatch(
  batch: JobUnit[],
  sourceLanguage: string,
  translate: Translator,
  logPrefix: string,
): Promise<Map<JobUnit, string>> {
  const lang = batch[0].lang
  const fields = batch.map((u, i) => ({ field: `f${i}`, text: u.text, fieldType: u.fieldType }))
  const out = new Map<JobUnit, string>()
  const first = await translate({ fields, targetLanguage: lang, sourceLanguage })
  for (const [key, value] of Object.entries(first.translations)) {
    const unit = batch[Number(key.slice(1))]
    if (unit && value) out.set(unit, value)
  }
  const retries = first.missingKeys.map((key) => async () => {
    const unit = batch[Number(key.slice(1))]
    if (!unit || out.has(unit)) return
    try {
      const retry = await translate({
        fields: [{ field: 'f0', text: unit.text, fieldType: unit.fieldType }],
        targetLanguage: lang,
        sourceLanguage,
      })
      if (retry.translations.f0) out.set(unit, retry.translations.f0)
    } catch (e) {
      console.error(`${logPrefix} Retry failed:`, e)
    }
  })
  await runWithConcurrency(retries, AI_CONCURRENCY)
  return out
}

export async function runTranslationJob(
  units: JobUnit[],
  options: {
    supabase: SupabaseClient
    sourceLanguage: string
    translate?: Translator
    /** Epoch ms after which no new model call is started. */
    stopStartingAt?: number
    /** Called as each model call finishes, for progress. */
    onBatchDone?: (batch: JobUnit[]) => void
    /** Log prefix, e.g. "[translate-trip]". */
    logPrefix?: string
  },
): Promise<JobResult> {
  const { supabase, sourceLanguage, stopStartingAt, onBatchDone } = options
  const translate = options.translate ?? translateFields
  const logPrefix = options.logPrefix ?? '[translate]'

  const translated = new Map<JobUnit, string>()
  const notReached: JobUnit[] = []
  let firstError: unknown = null

  await runWithConcurrency(
    pack(units).map((batch) => async () => {
      if (stopStartingAt !== undefined && Date.now() > stopStartingAt) {
        notReached.push(...batch)
        return
      }
      try {
        const map = await translateBatch(batch, sourceLanguage, translate, logPrefix)
        for (const [unit, value] of map) translated.set(unit, value)
      } catch (e) {
        firstError ??= e
        console.error(`${logPrefix} A translation call failed:`, e)
      }
      onBatchDone?.(batch)
    }),
    AI_CONCURRENCY,
  )

  // Group what can be saved by row. Arrays only when every item came back.
  const rows = new Map<string, { table: string; id: string; values: Record<string, unknown>; units: JobUnit[] }>()
  const rowFor = (u: JobUnit) => {
    const key = `${u.table}:${u.id}`
    let row = rows.get(key)
    if (!row) {
      row = { table: u.table, id: u.id, values: {}, units: [] }
      rows.set(key, row)
    }
    return row
  }
  const arrays = new Map<string, JobUnit[]>()
  for (const u of units) {
    if (u.index === undefined) {
      const value = translated.get(u)
      if (value) {
        const row = rowFor(u)
        row.values[u.column] = value
        row.units.push(u)
      }
    } else {
      const key = `${u.table}:${u.id}:${u.column}`
      arrays.set(key, [...(arrays.get(key) || []), u])
    }
  }
  for (const parts of arrays.values()) {
    if (!parts.every((u) => translated.has(u))) continue
    const ordered = [...parts].sort((a, b) => a.index! - b.index!)
    const row = rowFor(ordered[0])
    row.values[ordered[0].column] = ordered.map((u) => translated.get(u)!)
    row.units.push(...ordered)
  }

  const saved = new Set<JobUnit>()
  for (const { table, id, values, units: rowUnits } of rows.values()) {
    const { error } = await supabase.from(table).update(values).eq('id', id)
    if (error) {
      console.error(`${logPrefix} Error saving ${table} ${id}:`, error)
      continue
    }
    for (const u of rowUnits) saved.add(u)
  }

  const reached = new Set(notReached)
  return {
    applied: saved.size,
    failed: units.filter((u) => !saved.has(u) && !reached.has(u)),
    notReached,
    firstError,
  }
}
