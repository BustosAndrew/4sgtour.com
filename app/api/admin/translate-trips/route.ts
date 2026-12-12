import { NextResponse } from "next/server"
import { createClient } from "@/lib/supabase/server"
import { getUserType } from "@/lib/supabase/get-user-type"
import { TRIP_TRANSLATION } from "@/lib/translate-all"
import { parseLanguages, translateAllResponse } from "@/lib/translate-all-response"

// Admin → Courses → "Translate all" (trips): fills in every MISSING Korean /
// German translation on every trip — the trip's own fields and every child
// table the trip page shows. What is translated is TRIP_TRANSLATION in
// lib/translate-all.ts; the run / resume logic is lib/translate-all-response.ts.
//
// It used to fetch /api/translate and /api/translate/batch over HTTP without
// the admin's cookies; both are admin-only, so every call was refused and
// highlights fell back to copying the English text into the _ko / _de
// columns.

export const maxDuration = 300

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
      config: TRIP_TRANSLATION,
      supabase,
      languages: parseLanguages(body),
      startedAt,
      noun: "trips",
    })
  } catch (error) {
    console.error("[translate-trips] Error:", error)
    return NextResponse.json({ error: "Translation failed" }, { status: 500 })
  }
}
