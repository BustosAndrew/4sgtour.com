import { createClient } from "@/lib/supabase/server"
import { getUserType } from "@/lib/supabase/get-user-type"

import { runTranslationJob, type JobUnit } from "@/lib/translate-job"
import {
  countUnits,
  createShouldTranslate,
  createStaleCheck,
  parseDirtyCheckOptions,
  suffixFor,
  type ShouldTranslate,
} from "@/lib/translation-dirty"
import { translationJobMessage } from "@/lib/translation-job-message"

// The per-event Translate dialog. Collects every field that needs
// translating — the event's own fields and lists, itinerary days and pricing
// tiers — and hands them to runTranslationJob() (lib/translate-job.ts), which
// packs them into a few large model calls run in parallel and saves the
// results.
//
// It used to make one model call per long field, language after language,
// and when the model dropped a field it saved the source text in its place —
// English in the _ko / _de column, which then counted as translated and was
// never redone. A field the model drops is now left for the next run.
export const maxDuration = 300

// Stop starting model calls after this, so the run always gets to save and
// report before the function is killed.
const STOP_STARTING_AFTER_MS = 230_000

const LANGUAGE_NAMES: Record<string, string> = {
  en: "English",
  ko: "Korean",
  de: "German",
}

const SIMPLE_FIELDS: { key: string; fieldType: string; label: string }[] = [
  { key: "title", fieldType: "title", label: "Title" },
  { key: "location", fieldType: "location", label: "Location" },
  { key: "duration", fieldType: "description", label: "Duration" },
]
const ARRAY_FIELDS: { key: string; fieldType: string; label: string }[] = [
  { key: "description", fieldType: "description", label: "Description" },
  { key: "trip_highlights", fieldType: "highlight", label: "Highlights" },
  { key: "travel_itinerary", fieldType: "itinerary", label: "Travel itinerary" },
  { key: "includes", fieldType: "item", label: "Includes" },
  { key: "excludes", fieldType: "item", label: "Excludes" },
]

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const startedAt = Date.now()
  const { id } = await params
  const supabase = await createClient()
  const userType = await getUserType()

  if (userType !== "admin") {
    return new Response(JSON.stringify({ error: "Unauthorized" }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    })
  }

  let body: any
  try {
    body = await request.json()
  } catch {
    return new Response(JSON.stringify({ error: "Invalid JSON body" }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    })
  }

  const { sourceLanguage, targetLanguages } = body || {}

  // `force` is the admin "Retranslate everything" repair switch;
  // `changedFields` is the per-language diff the edit form got back from
  // its save, so only fields whose source text actually moved get redone.
  const { force, changedFields } = parseDirtyCheckOptions(body)

  if (
    !sourceLanguage ||
    !targetLanguages ||
    !Array.isArray(targetLanguages) ||
    targetLanguages.length === 0
  ) {
    return new Response(
      JSON.stringify({ error: "Source language and target languages are required" }),
      { status: 400, headers: { "Content-Type": "application/json" } },
    )
  }

  const validLanguages = ["en", "ko", "de"]
  if (
    !validLanguages.includes(sourceLanguage) ||
    !targetLanguages.every((l: string) => validLanguages.includes(l))
  ) {
    return new Response(JSON.stringify({ error: "Invalid language specified" }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    })
  }

  const validTargets = (targetLanguages as string[]).filter((l) => l !== sourceLanguage)
  if (validTargets.length === 0) {
    return new Response(
      JSON.stringify({ error: "At least one valid target language is required" }),
      { status: 400, headers: { "Content-Type": "application/json" } },
    )
  }

  const [{ data: event, error: eventErr }, { data: itineraryDays }, { data: pricingTiers }] =
    await Promise.all([
      supabase.from("tournament_events").select("*").eq("id", id).single(),
      supabase
        .from("tournament_event_itinerary_days")
        .select("*")
        .eq("event_id", id)
        .order("display_order"),
      supabase
        .from("tournament_event_pricing_tiers")
        .select("*")
        .eq("event_id", id)
        .order("display_order"),
    ])

  if (eventErr || !event) {
    return new Response(JSON.stringify({ error: "Event not found" }), {
      status: 404,
      headers: { "Content-Type": "application/json" },
    })
  }

  const sourceSuffix = suffixFor(sourceLanguage)

  // Everything this run will translate, plus how many fields were skipped
  // because they already carry a good translation (so "nothing to do" can
  // tell "no source content" apart from "already up to date").
  // Child rows' dirty-check keys are qualified (`itinerary_days.title`), so a
  // change to the event's own `title` cannot mark every day title stale.
  const units: JobUnit[] = []
  let skippedUpToDate = 0
  for (const targetLang of validTargets) {
    const targetSuffix = suffixFor(targetLang)
    const should: ShouldTranslate = createShouldTranslate({
      force,
      stale: createStaleCheck(changedFields, sourceLanguage, targetLang),
    })

    // Adds a field's units, or counts it as up to date.
    const consider = (
      dirtyKey: string,
      table: string,
      rowId: string,
      column: string,
      sourceValue: unknown,
      targetValue: unknown,
      fieldType: string,
      label: string,
    ) => {
      const count = countUnits(sourceValue)
      if (count === 0) return
      if (!should(dirtyKey, sourceValue, targetValue)) {
        skippedUpToDate += count
        return
      }
      const base = { lang: targetLang, fieldType, label, table, id: rowId, column: `${column}${targetSuffix}` }
      if (Array.isArray(sourceValue)) {
        sourceValue
          .filter((t): t is string => typeof t === "string" && t.trim().length > 0)
          .forEach((text, index) => units.push({ ...base, text, index }))
      } else {
        units.push({ ...base, text: sourceValue as string })
      }
    }

    for (const { key, fieldType, label } of [...SIMPLE_FIELDS, ...ARRAY_FIELDS]) {
      consider(key, "tournament_events", id, key, event[`${key}${sourceSuffix}`], event[`${key}${targetSuffix}`], fieldType, label)
    }
    for (const day of itineraryDays || []) {
      consider("itinerary_days.title", "tournament_event_itinerary_days", day.id, "title", day[`title${sourceSuffix}`], day[`title${targetSuffix}`], "title", "Itinerary day")
      consider("itinerary_days.content", "tournament_event_itinerary_days", day.id, "content", day[`content${sourceSuffix}`], day[`content${targetSuffix}`], "description", "Itinerary day")
    }
    for (const tier of pricingTiers || []) {
      consider("pricing_tiers.name", "tournament_event_pricing_tiers", tier.id, "name", tier[`name${sourceSuffix}`], tier[`name${targetSuffix}`], "title", "Pricing tier")
    }
  }
  const totalRequested = units.length

  const encoder = new TextEncoder()
  const stream = new ReadableStream({
    async start(controller) {
      const send = (e: any) =>
        controller.enqueue(encoder.encode(JSON.stringify(e) + "\n"))

      send({ type: "start", total: totalRequested })

      if (totalRequested === 0) {
        const sourceName = LANGUAGE_NAMES[sourceLanguage] ?? sourceLanguage
        const upToDate = skippedUpToDate > 0
        send({
          type: "complete",
          success: upToDate,
          partial: false,
          message: upToDate
            ? `Everything is already translated — nothing changed since the last run. Tick "Retranslate everything" to redo all ${skippedUpToDate} field(s).`
            : `No ${sourceName} content found on this event to translate. Please add content in ${sourceName} first.`,
          fieldsRequested: 0,
          fieldsUpdated: 0,
          skipped: skippedUpToDate,
          failedFields: [],
        })
        controller.close()
        return
      }

      try {
        let done = 0
        const result = await runTranslationJob(units, {
          supabase,
          sourceLanguage,
          stopStartingAt: startedAt + STOP_STARTING_AFTER_MS,
          logPrefix: "[translate-event]",
          onBatchDone: (batch) => {
            done = Math.min(totalRequested, done + batch.length)
            const langName = LANGUAGE_NAMES[batch[0].lang] ?? batch[0].lang
            const labels = [...new Set(batch.map((u) => u.label))].slice(0, 3).join(", ")
            send({ type: "progress", done, total: totalRequested, label: `${labels} (${langName})` })
          },
        })
        send(
          translationJobMessage({
            result,
            totalRequested,
            skippedUpToDate,
            targetNames: validTargets.map((l) => LANGUAGE_NAMES[l] ?? l).join(" & "),
          }),
        )
      } catch (error: any) {
        console.error("[translate-event] Error:", error)
        send({
          type: "error",
          error: error?.message || "Translation failed",
          code: error?.code || "TRANSLATION_ERROR",
          status: error?.status || 500,
        })
      } finally {
        controller.close()
      }
    },
  })

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "application/x-ndjson",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    },
  })
}
