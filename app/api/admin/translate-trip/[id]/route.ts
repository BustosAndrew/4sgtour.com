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

// The per-trip Translate dialog. Collects every field that needs
// translating — the trip's own fields and lists, packages, add-ons, golf
// courses, meal / transport / service options and itinerary days — and hands
// them to runTranslationJob() (lib/translate-job.ts), which packs them into a
// few large model calls run in parallel and saves the results.
//
// It used to make one model call per row, one after another, and save the
// trip's own fields only at the very end: a big trip ran past the 300 s limit,
// the stream ended with no result, and everything but the child rows was lost.
export const maxDuration = 300

// Stop starting model calls after this, so the run always gets to save and
// report before the function is killed.
const STOP_STARTING_AFTER_MS = 230_000

const LANGUAGE_MAP: Record<string, { name: string; code: string }> = {
  en: { name: "English", code: "en" },
  ko: { name: "Korean", code: "ko" },
  de: { name: "German", code: "de" },
}

const TRIP_FIELDS: Record<string, { type: string; label: string }> = {
  title: { type: "title", label: "Title" },
  location: { type: "location", label: "Location" },
  description: { type: "description", label: "Description" },
  refund_policy: { type: "description", label: "Refund policy" },
  overview_content: { type: "description", label: "Overview" },
}

// Array columns, translated item by item and written back whole. The
// structured overview's lists (migration 065) sit beside highlights; intro
// items are whole paragraphs, so they go as descriptions.
const TRIP_ARRAY_FIELDS: Record<string, { type: string; label: string }> = {
  highlights: { type: "highlight", label: "Highlights" },
  overview_intro: { type: "description", label: "Intro" },
  trip_includes: { type: "highlight", label: "What's included" },
  trip_excludes: { type: "highlight", label: "What's not included" },
}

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

  if (!sourceLanguage || !targetLanguages?.length) {
    return new Response(
      JSON.stringify({ error: "Source language and target languages are required" }),
      { status: 400, headers: { "Content-Type": "application/json" } },
    )
  }
  if (!["en", "ko", "de"].includes(sourceLanguage)) {
    return new Response(JSON.stringify({ error: "Invalid source language" }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    })
  }
  const validTargets = (targetLanguages as string[]).filter(
    (l) => ["en", "ko", "de"].includes(l) && l !== sourceLanguage,
  )
  if (validTargets.length === 0) {
    return new Response(
      JSON.stringify({ error: "At least one valid target language is required" }),
      { status: 400, headers: { "Content-Type": "application/json" } },
    )
  }

  const { data: trip, error: tripErr } = await supabase
    .from("trips")
    .select("*")
    .eq("id", id)
    .single()
  if (tripErr || !trip) {
    return new Response(JSON.stringify({ error: "Trip not found" }), {
      status: 404,
      headers: { "Content-Type": "application/json" },
    })
  }

  const sourceSuffix = suffixFor(sourceLanguage)

  const [
    packagesRes,
    addOnsRes,
    golfCoursesRes,
    mealOptionsRes,
    transportRes,
    serviceRes,
    itineraryRes,
  ] = await Promise.all([
    supabase.from("packages").select("*").eq("trip_id", id),
    supabase.from("add_ons").select("*").eq("trip_id", id),
    supabase.from("trip_golf_courses").select("*").eq("trip_id", id),
    supabase.from("trip_meal_options").select("*").eq("trip_id", id),
    supabase.from("trip_transportation_options").select("*").eq("trip_id", id),
    supabase.from("trip_service_options").select("*").eq("trip_id", id),
    // Errors (migration 065 not run yet) just mean no itinerary to translate.
    supabase.from("trip_itinerary_days").select("*").eq("trip_id", id),
  ])

  // Child rows get their base field name qualified with the table, so a
  // change to the trip's own `description` cannot mark every package
  // description stale as well. (The dirty-check keys are what the edit form
  // reports in `changedFields`; keep them as they are.)
  const CHILD_TABLES: {
    rows: any[] | null
    table: string
    label: string
    nameField: string
    descriptionField: string
  }[] = [
    { rows: packagesRes.data, table: "packages", label: "Package", nameField: "name", descriptionField: "description" },
    { rows: addOnsRes.data, table: "add_ons", label: "Add-on", nameField: "name", descriptionField: "description" },
    { rows: golfCoursesRes.data, table: "trip_golf_courses", label: "Golf course", nameField: "course_name", descriptionField: "description" },
    { rows: mealOptionsRes.data, table: "trip_meal_options", label: "Meal option", nameField: "name", descriptionField: "description" },
    { rows: transportRes.data, table: "trip_transportation_options", label: "Transportation", nameField: "name", descriptionField: "description" },
    { rows: serviceRes.data, table: "trip_service_options", label: "Service option", nameField: "name", descriptionField: "description" },
    { rows: itineraryRes.error ? [] : itineraryRes.data, table: "trip_itinerary_days", label: "Itinerary day", nameField: "title", descriptionField: "content" },
  ]

  // Everything this run will translate, plus how many fields were skipped
  // because they already carry a good translation (so "nothing to do" can
  // tell "no source content" apart from "already up to date").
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

    for (const [field, meta] of Object.entries({ ...TRIP_FIELDS, ...TRIP_ARRAY_FIELDS })) {
      consider(field, "trips", id, field, trip[`${field}${sourceSuffix}`], trip[`${field}${targetSuffix}`], meta.type, meta.label)
    }
    for (const { rows, table, label, nameField, descriptionField } of CHILD_TABLES) {
      for (const row of rows || []) {
        consider(`${table}.${nameField}`, table, row.id, nameField, row[`${nameField}${sourceSuffix}`], row[`${nameField}${targetSuffix}`], "title", label)
        consider(`${table}.description`, table, row.id, descriptionField, row[`${descriptionField}${sourceSuffix}`], row[`${descriptionField}${targetSuffix}`], "description", label)
      }
    }
  }
  const totalRequested = units.length

  const encoder = new TextEncoder()
  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: any) => {
        controller.enqueue(encoder.encode(JSON.stringify(event) + "\n"))
      }

      send({ type: "start", total: totalRequested })

      if (totalRequested === 0) {
        const sourceName = LANGUAGE_MAP[sourceLanguage]?.name ?? sourceLanguage
        const upToDate = skippedUpToDate > 0
        send({
          type: "complete",
          success: upToDate,
          partial: false,
          message: upToDate
            ? `Everything is already translated — nothing changed since the last run. Tick "Retranslate everything" to redo all ${skippedUpToDate} field(s).`
            : `No ${sourceName} content found on this trip to translate. Please add content in ${sourceName} first.`,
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
          logPrefix: "[translate-trip]",
          onBatchDone: (batch) => {
            done = Math.min(totalRequested, done + batch.length)
            const langName = LANGUAGE_MAP[batch[0].lang]?.name ?? batch[0].lang
            const labels = [...new Set(batch.map((u) => u.label))].slice(0, 3).join(", ")
            send({ type: "progress", done, total: totalRequested, label: `${labels} (${langName})` })
          },
        })
        send(
          translationJobMessage({
            result,
            totalRequested,
            skippedUpToDate,
            targetNames: validTargets.map((l) => LANGUAGE_MAP[l].name).join(" & "),
          }),
        )
      } catch (error: any) {
        console.error("[translate-trip] Error:", error)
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
