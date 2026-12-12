import { createClient } from "@/lib/supabase/server"
import { getUserType } from "@/lib/supabase/get-user-type"
import { loadTranslationWork, translateTrip, type Lang } from "@/lib/translate-all-trips"

// Admin → Courses → "Translate all": fills in every MISSING Korean / German
// translation on every trip — the trip's own fields and every child table the
// trip page shows (packages, golf courses, meal / transport / service
// options, add-ons, itinerary days). The work itself is in
// lib/translate-all-trips.ts.
//
// It used to fetch /api/translate and /api/translate/batch over HTTP without
// the admin's cookies; both are admin-only, so every call was refused and
// highlights fell back to copying the English text into the _ko / _de
// columns.
//
// All trips don't fit in one function run, so the route stops starting new
// trips shortly before the time limit and says how many are left. The admin
// page (components/admin/admin-courses.tsx) then calls it again, which
// continues where it stopped, because only missing fields are picked.

export const maxDuration = 300

const TRIP_CONCURRENCY = 3 // trips in parallel
const STOP_STARTING_AFTER_MS = 200_000 // leave room for the trips in flight

export async function POST(request: Request) {
  try {
    const startedAt = Date.now()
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

    const { allTrips, trips, childrenByTrip } = await loadTranslationWork(supabase, languages)
    if (!allTrips) {
      return new Response(JSON.stringify({ error: "Failed to load trips" }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      })
    }
    const totalTrips = trips.length
    const skipped = allTrips.length - totalTrips

    if (totalTrips === 0) {
      return new Response(
        JSON.stringify({
          type: "complete",
          success: true,
          message: `All ${skipped} trips are already fully translated`,
          results: { total: 0, translated: 0, skipped, errors: 0, remaining: 0 },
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

        const results = { total: totalTrips, translated: 0, errors: 0, remaining: 0 }
        const langNames = languages.map((l) => (l === "ko" ? "Korean" : "German")).join(" & ")
        sendProgress({
          type: "progress",
          completed: 0,
          total: totalTrips,
          message: `Translating ${totalTrips} trips to ${langNames} (${skipped} already complete)...`,
        })

        let next = 0
        let completed = 0
        const worker = async () => {
          while (next < trips.length && Date.now() - startedAt < STOP_STARTING_AFTER_MS) {
            const trip = trips[next++]
            const success = await translateTrip(trip, childrenByTrip.get(trip.id) || {}, supabase, languages).catch(
              (e) => {
                console.error(`[translate-trips] Trip ${trip.id} failed:`, e)
                return false
              },
            )
            if (success) results.translated++
            else results.errors++
            completed++
            sendProgress({
              type: "progress",
              completed,
              total: totalTrips,
              message: `Translating trips... (${completed}/${totalTrips})`,
            })
          }
        }
        await Promise.all(Array.from({ length: TRIP_CONCURRENCY }, worker))
        results.remaining = trips.length - completed

        let message: string
        if (results.remaining > 0) {
          // The admin page starts the next run by itself when remaining > 0.
          message = `Translated ${completed} of ${totalTrips} trips to ${langNames} — the rest didn't fit in one run (${results.remaining} trips left for the next run).`
        } else if (results.errors > 0) {
          message = `Translated ${results.translated} of ${totalTrips} trips to ${langNames}; ${results.errors} had fields that could not be translated — run it again to retry them.`
        } else {
          message = `Translated ${results.translated} trips to ${langNames} (${skipped} were already complete)`
        }
        sendProgress({ type: "complete", success: results.errors === 0 && results.remaining === 0, message, results })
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
