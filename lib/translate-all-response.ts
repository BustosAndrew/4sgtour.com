import { NextResponse } from 'next/server'
import type { SupabaseClient } from '@supabase/supabase-js'
import { loadTranslationWork, missingUnits, translateRow, type Lang, type TranslationConfig } from '@/lib/translate-all'

/**
 * The response shared by the "Translate all" routes. The caller has already
 * checked the admin role.
 *
 * Everything doesn't fit in one function run (maxDuration 300), so it stops
 * starting new rows after STOP_STARTING_AFTER_MS and reports `remaining`;
 * the admin page (runTranslateAll() in lib/run-translate-all.ts) calls the
 * route again, which continues where it stopped because only missing fields
 * are picked.
 *
 * JSON `{ type: 'complete', … }` when nothing is missing, otherwise an event
 * stream of `progress` messages ending in one `complete`.
 */

const ROW_CONCURRENCY = 3 // rows in parallel
const STOP_STARTING_AFTER_MS = 200_000 // leave room for the rows in flight

export function parseLanguages(body: unknown): Lang[] {
  const requested = (body as { languages?: unknown } | null)?.languages
  if (Array.isArray(requested)) {
    const languages = requested.filter((l): l is Lang => l === 'ko' || l === 'de')
    if (languages.length > 0) return languages
  }
  return ['ko', 'de']
}

/** Ids the admin unticked in the "Translate all" popup: left alone entirely. */
export function parseSkipIds(body: unknown): string[] {
  const requested = (body as { skipIds?: unknown } | null)?.skipIds
  return Array.isArray(requested) ? requested.filter((id): id is string => typeof id === 'string') : []
}

/**
 * What the "Translate all" popup lists: every row with something missing in
 * `languages`, with how many fields that is, plus how many are complete.
 */
export async function translateAllList(options: {
  config: TranslationConfig
  supabase: SupabaseClient
  languages: Lang[]
  noun: string
}): Promise<Response> {
  const { config, supabase, languages, noun } = options
  const { allRows, rows, childrenByParent } = await loadTranslationWork(config, supabase, languages)
  if (!allRows) {
    return NextResponse.json({ error: `Failed to load ${noun}` }, { status: 500 })
  }
  const items = rows
    .map((r) => ({
      id: r.id as string,
      title: (r.title as string) || '(untitled)',
      missing: missingUnits(config, r, childrenByParent.get(r.id) || {}, languages).length,
    }))
    .sort((a, b) => a.title.localeCompare(b.title))
  return NextResponse.json({ items, complete: allRows.length - rows.length })
}

export async function translateAllResponse(options: {
  config: TranslationConfig
  supabase: SupabaseClient
  languages: Lang[]
  /** Rows to leave alone this run (unticked in the popup). */
  skipIds?: string[]
  startedAt: number
  /** Plural noun for messages, e.g. 'trips', 'events'. */
  noun: string
}): Promise<Response> {
  const { config, supabase, languages, startedAt, noun } = options
  const skip = new Set(options.skipIds || [])
  const work = await loadTranslationWork(config, supabase, languages)
  const { allRows, childrenByParent } = work
  if (!allRows) {
    return NextResponse.json({ error: `Failed to load ${noun}` }, { status: 500 })
  }
  const rows = work.rows.filter((r) => !skip.has(r.id))
  const total = rows.length
  const skipped = allRows.length - work.rows.length // already complete
  const excluded = work.rows.length - total // unticked by the admin
  const excludedNote = excluded > 0 ? `, ${excluded} skipped by you` : ''

  if (total === 0) {
    return NextResponse.json({
      type: 'complete',
      success: true,
      message:
        excluded > 0
          ? `Nothing to translate: ${skipped} ${noun} are already complete${excludedNote}`
          : `All ${skipped} ${noun} are already fully translated`,
      results: { total: 0, translated: 0, skipped, errors: 0, remaining: 0 },
    })
  }

  const encoder = new TextEncoder()
  const stream = new ReadableStream({
    async start(controller) {
      const send = (data: object) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`))

      const results = { total, translated: 0, errors: 0, remaining: 0 }
      const langNames = languages.map((l) => (l === 'ko' ? 'Korean' : 'German')).join(' & ')
      send({
        type: 'progress',
        completed: 0,
        total,
        message: `Translating ${total} ${noun} to ${langNames} (${skipped} already complete${excludedNote})...`,
      })

      let next = 0
      let completed = 0
      const worker = async () => {
        while (next < rows.length && Date.now() - startedAt < STOP_STARTING_AFTER_MS) {
          const row = rows[next++]
          const success = await translateRow(
            config,
            row,
            childrenByParent.get(row.id) || {},
            supabase,
            languages,
          ).catch((e) => {
            console.error(`[translate-all] ${config.table} ${row.id} failed:`, e)
            return false
          })
          if (success) results.translated++
          else results.errors++
          completed++
          send({ type: 'progress', completed, total, message: `Translating ${noun}... (${completed}/${total})` })
        }
      }
      await Promise.all(Array.from({ length: ROW_CONCURRENCY }, worker))
      results.remaining = rows.length - completed

      let message: string
      if (results.remaining > 0) {
        message = `Translated ${completed} of ${total} ${noun} to ${langNames} — the rest didn't fit in one run (${results.remaining} left for the next run).`
      } else if (results.errors > 0) {
        message = `Translated ${results.translated} of ${total} ${noun} to ${langNames}; ${results.errors} had fields that could not be translated — run it again to retry them.`
      } else {
        message = `Translated ${results.translated} ${noun} to ${langNames} (${skipped} were already complete${excludedNote})`
      }
      send({ type: 'complete', success: results.errors === 0 && results.remaining === 0, message, results })
      controller.close()
    },
  })

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    },
  })
}
