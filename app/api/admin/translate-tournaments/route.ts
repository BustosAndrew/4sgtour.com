import { NextResponse } from "next/server"
import { createClient } from "@/lib/supabase/server"
import { getUserType } from "@/lib/supabase/get-user-type"
import { TOURNAMENT_EVENT_TRANSLATION } from "@/lib/translate-all"
import { parseLanguages, parseSkipIds, translateAllList, translateAllResponse } from "@/lib/translate-all-response"

// Admin → Courses → "Translate all" (tournaments): fills in every MISSING
// Korean / German translation on every tournament event — its own fields,
// itinerary days and pricing tiers. What is translated is
// TOURNAMENT_EVENT_TRANSLATION in lib/translate-all.ts; the run / resume
// logic is lib/translate-all-response.ts.
//
// It used to fetch /api/translate and /api/translate/batch over HTTP without
// the admin's cookies; both are admin-only, so every call was refused, list
// fields fell back to copying the English into the _ko / _de columns, and the
// itinerary days and pricing tiers were never looked at.

export const maxDuration = 300

// The "Translate all" popup's list: what still needs translating.
// ?languages=ko,de
export async function GET(request: Request) {
  try {
    const supabase = await createClient()
    const userType = await getUserType()
    if (userType !== "admin") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }
    const requested = new URL(request.url).searchParams.get("languages")
    return await translateAllList({
      config: TOURNAMENT_EVENT_TRANSLATION,
      supabase,
      languages: parseLanguages({ languages: requested ? requested.split(",") : null }),
      noun: "events",
    })
  } catch (error) {
    console.error("[translate-tournaments] Error listing:", error)
    return NextResponse.json({ error: "Could not list what needs translating" }, { status: 500 })
  }
}

export async function POST(request: Request) {
  try {
    const startedAt = Date.now()
    const supabase = await createClient()
    const userType = await getUserType()
    if (userType !== "admin") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    const body = await request.json().catch(() => null)
    return await translateAllResponse({
      config: TOURNAMENT_EVENT_TRANSLATION,
      supabase,
      languages: parseLanguages(body),
      skipIds: parseSkipIds(body),
      startedAt,
      noun: "events",
    })
  } catch (error) {
    console.error("[translate-tournaments] Error:", error)
    return NextResponse.json({ error: "Translation failed" }, { status: 500 })
  }
}
