import { createClient } from "@/lib/supabase/server"
import { getUserType } from "@/lib/supabase/get-user-type"
import { translateFields } from "@/lib/translate-text"
import { runWithConcurrency } from "@/lib/run-with-concurrency"

// Admin → Courses → "Translate all": fills in every MISSING Korean / German
// translation on every trip. Existing translations are never overwritten (the
// per-trip Translate dialog can redo them).
//
// Translates in-process with translateFields(). It used to fetch
// /api/translate and /api/translate/batch over HTTP without the admin's
// cookies; both are admin-only, so every call was refused and nothing was
// translated — and highlights fell back to copying the English text into the
// _ko / _de columns.

export const maxDuration = 300

const BATCH_SIZE = 3 // trips in parallel
const AI_CONCURRENCY = 3

type Lang = "ko" | "de"
type Field = { field: string; text: string; fieldType: string }

const TEXT_FIELDS: Record<string, string> = {
  title: "title",
  description: "description",
  location: "location",
  refund_policy: "description",
  overview_content: "description",
}

// Arrays, translated item by item and written back whole.
const ARRAY_FIELDS: Record<string, string> = {
  highlights: "highlight",
  overview_intro: "description",
  trip_includes: "highlight",
  trip_excludes: "highlight",
}

const has = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0
const items = (v: unknown): string[] => (Array.isArray(v) ? v.filter(has) : [])

/**
 * A translation array is usable only if it has an entry for every source
 * item and isn't just the English copied over (what the old version of this
 * route wrote for highlights when its translate calls were refused).
 */
const arrayMissing = (source: unknown, target: unknown) => {
  const src = items(source)
  const tgt = items(target)
  if (src.length === 0) return false
  if (tgt.length !== src.length) return true
  return tgt.every((item, i) => item.trim() === src[i].trim())
}

function missingTripFields(trip: any, lang: Lang) {
  const text = Object.keys(TEXT_FIELDS).filter(
    (f) => has(trip[f]) && !has(trip[`${f}_${lang}`]),
  )
  const arrays = Object.keys(ARRAY_FIELDS).filter((f) =>
    arrayMissing(trip[f], trip[`${f}_${lang}`]),
  )
  return { text, arrays }
}

function missingDayFields(day: any, lang: Lang) {
  return (["title", "content"] as const).filter(
    (f) => has(day[f]) && !has(day[`${f}_${lang}`]),
  )
}

function needsTranslation(trip: any, days: any[], languages: Lang[]) {
  return languages.some((lang) => {
    const { text, arrays } = missingTripFields(trip, lang)
    return (
      text.length > 0 ||
      arrays.length > 0 ||
      days.some((day) => missingDayFields(day, lang).length > 0)
    )
  })
}

/** One model call for a set of fields; missing keys retried one by one. */
async function translateBatch(fields: Field[], lang: Lang) {
  if (fields.length === 0) return {} as Record<string, string>
  const first = await translateFields({ fields, targetLanguage: lang, sourceLanguage: "en" })
  const translations = { ...first.translations }
  const retries = first.missingKeys
    .filter((key) => !(key in translations))
    .map((key) => async () => {
      const original = fields.find((f) => f.field === key)
      if (!original) return
      try {
        const retry = await translateFields({ fields: [original], targetLanguage: lang, sourceLanguage: "en" })
        if (retry.translations[key]) translations[key] = retry.translations[key]
      } catch (e) {
        console.error(`[translate-trips] Retry failed for ${key}:`, e)
      }
    })
  await runWithConcurrency(retries, AI_CONCURRENCY)
  return translations
}

async function translateTrip(
  trip: any,
  days: any[],
  supabase: any,
  languages: Lang[],
): Promise<boolean> {
  let ok = true
  const tripUpdates: Record<string, unknown> = {}

  for (const lang of languages) {
    const { text, arrays } = missingTripFields(trip, lang)

    // Long text fields one per call, so one big body can't crowd out the rest.
    const short: Field[] = []
    const long: Field[] = []
    for (const f of text) {
      const payload = { field: `${f}_${lang}`, text: trip[f], fieldType: TEXT_FIELDS[f] }
      if (TEXT_FIELDS[f] === "description") long.push(payload)
      else short.push(payload)
    }
    const arrayFields: Field[] = arrays.flatMap((f) =>
      items(trip[f]).map((text, i) => ({ field: `${f}__${i}`, text, fieldType: ARRAY_FIELDS[f] })),
    )

    const tasks = [
      () => translateBatch(short, lang),
      () => translateBatch(arrayFields, lang),
      ...long.map((f) => () => translateBatch([f], lang)),
    ]
    let results: Record<string, string>[]
    try {
      results = await runWithConcurrency(tasks, AI_CONCURRENCY)
    } catch (e) {
      console.error(`[translate-trips] Trip ${trip.id} (${lang}) failed:`, e)
      ok = false
      continue
    }
    const translated = Object.assign({}, ...results) as Record<string, string>

    for (const f of text) {
      if (translated[`${f}_${lang}`]) tripUpdates[`${f}_${lang}`] = translated[`${f}_${lang}`]
    }
    for (const f of arrays) {
      const list = items(trip[f]).map((_, i) => translated[`${f}__${i}`])
      // All or nothing: a partial array would misalign with the English.
      if (list.every(has)) tripUpdates[`${f}_${lang}`] = list
      else ok = false
    }

    for (const day of days) {
      const fields = missingDayFields(day, lang).map((f) => ({
        field: `${f}_${lang}`,
        text: day[f],
        fieldType: f === "title" ? "title" : "description",
      }))
      if (fields.length === 0) continue
      try {
        const dayTranslations = await translateBatch(fields, lang)
        if (Object.keys(dayTranslations).length > 0) {
          const { error } = await supabase
            .from("trip_itinerary_days")
            .update(dayTranslations)
            .eq("id", day.id)
          if (error) {
            console.error(`[translate-trips] Error updating day ${day.id}:`, error)
            ok = false
          }
        }
        if (Object.keys(dayTranslations).length < fields.length) ok = false
      } catch (e) {
        console.error(`[translate-trips] Day ${day.id} (${lang}) failed:`, e)
        ok = false
      }
    }
  }

  if (Object.keys(tripUpdates).length > 0) {
    const { error } = await supabase.from("trips").update(tripUpdates).eq("id", trip.id)
    if (error) {
      console.error(`[translate-trips] Error updating trip ${trip.id}:`, error)
      return false
    }
  }
  return ok
}

export async function POST(request: Request) {
  try {
    const supabase = await createClient()
    const userType = await getUserType()

    if (userType !== "admin") {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      })
    }

    let languages: Lang[] = ["ko", "de"]
    try {
      const body = await request.json()
      if (Array.isArray(body.languages) && body.languages.length > 0) {
        languages = body.languages.filter((l: string): l is Lang => l === "ko" || l === "de")
      }
    } catch {
      // No body: both languages.
    }

    const columns = ["id", "title"]
    for (const f of [...Object.keys(TEXT_FIELDS), ...Object.keys(ARRAY_FIELDS)]) {
      if (f !== "title") columns.push(f)
      columns.push(`${f}_ko`, `${f}_de`)
    }
    const { data: allTrips, error: tripsError } = await supabase
      .from("trips")
      .select(columns.join(", "))
      .not("title", "is", null)
    if (tripsError) {
      console.error("[translate-trips] Error loading trips:", tripsError)
      return new Response(JSON.stringify({ error: "Failed to load trips" }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      })
    }

    // Itinerary days, grouped by trip. An error (migration 065 not run) just
    // means there are none to translate.
    const { data: dayRows } = await supabase
      .from("trip_itinerary_days")
      .select("id, trip_id, title, title_ko, title_de, content, content_ko, content_de")
    const daysByTrip = new Map<string, any[]>()
    for (const day of dayRows || []) {
      daysByTrip.set(day.trip_id, [...(daysByTrip.get(day.trip_id) || []), day])
    }

    const trips = (allTrips || []).filter((t: any) =>
      needsTranslation(t, daysByTrip.get(t.id) || [], languages),
    )
    const totalTrips = trips.length
    const skipped = (allTrips?.length || 0) - totalTrips

    if (totalTrips === 0) {
      return new Response(
        JSON.stringify({
          type: "complete",
          success: true,
          message: `All ${skipped} trips are already fully translated`,
          results: { total: 0, translated: 0, skipped, errors: 0 },
        }),
        { headers: { "Content-Type": "application/json" } },
      )
    }

    const encoder = new TextEncoder()
    const stream = new ReadableStream({
      async start(controller) {
        const sendProgress = (data: object) => {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`))
        }

        const results = { total: totalTrips, translated: 0, errors: 0 }
        const langNames = languages.map((l) => (l === "ko" ? "Korean" : "German")).join(" & ")
        sendProgress({
          type: "progress",
          completed: 0,
          total: totalTrips,
          message: `Translating ${totalTrips} trips to ${langNames} (${skipped} already complete)...`,
        })

        for (let i = 0; i < trips.length; i += BATCH_SIZE) {
          const batch = trips.slice(i, i + BATCH_SIZE)
          const batchResults = await Promise.all(
            batch.map((trip: any) =>
              translateTrip(trip, daysByTrip.get(trip.id) || [], supabase, languages).catch((e) => {
                console.error(`[translate-trips] Trip ${trip.id} failed:`, e)
                return false
              }),
            ),
          )
          for (const success of batchResults) {
            if (success) results.translated++
            else results.errors++
          }

          const completed = Math.min(i + BATCH_SIZE, trips.length)
          sendProgress({
            type: "progress",
            completed,
            total: totalTrips,
            message: `Translating trips... (${completed}/${totalTrips})`,
          })
        }

        sendProgress({
          type: "complete",
          success: results.errors === 0,
          message:
            results.errors === 0
              ? `Translated ${results.translated} trips to ${langNames} (${skipped} were already complete)`
              : `Translated ${results.translated} of ${totalTrips} trips to ${langNames}; ${results.errors} had fields that could not be translated — run it again to retry them.`,
          results,
        })

        controller.close()
      },
    })

    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      },
    })
  } catch (error) {
    console.error("Error in translate-trips:", error)
    return new Response(JSON.stringify({ error: "Translation failed" }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    })
  }
}
