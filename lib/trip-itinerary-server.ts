import 'server-only'

import type { SupabaseClient } from '@supabase/supabase-js'
import type { ItineraryDayInput } from '@/lib/trip-layout'

/**
 * Saves a trip's Travel Itinerary (trip_itinerary_days, migration 065) from
 * the admin form: days are updated IN PLACE by id, new ones inserted, removed
 * ones deleted last — never delete-and-reinsert, which would throw away every
 * day's Korean / German translation on each save.
 *
 * When the English title or content of a day changes and the form sent its
 * translation unchanged, that translation is cleared so the translate run
 * that follows the save redoes it instead of keeping a stale one. A blank
 * translation sent for unchanged English keeps the stored one.
 */
export async function saveItineraryDays(
  supabase: SupabaseClient,
  tripId: string,
  input: unknown,
): Promise<void> {
  if (!Array.isArray(input)) return

  const days = (input as ItineraryDayInput[]).filter((day) =>
    String(day?.title ?? '').trim(),
  )

  const { data: existing, error: readError } = await supabase
    .from('trip_itinerary_days')
    .select('id, title, title_ko, title_de, content, content_ko, content_de')
    .eq('trip_id', tripId)
  if (readError) {
    console.error('[trip-itinerary] Could not read itinerary days:', readError)
    return
  }
  const stored = new Map((existing || []).map((row: any) => [row.id, row]))

  const now = new Date().toISOString()
  const kept = new Set<string>()
  const inserts: Record<string, unknown>[] = []

  for (const [index, day] of days.entries()) {
    const row: Record<string, unknown> = {
      trip_id: tripId,
      display_order: index,
      title: String(day.title).trim(),
      title_ko: day.title_ko || null,
      title_de: day.title_de || null,
      content: day.content || null,
      content_ko: day.content_ko || null,
      content_de: day.content_de || null,
      updated_at: now,
    }

    const previous = day.id ? stored.get(day.id) : undefined
    if (!previous) {
      inserts.push(row)
      continue
    }

    for (const base of ['title', 'content'] as const) {
      const englishChanged = (previous[base] || null) !== (row[base] || null)
      for (const lang of ['ko', 'de'] as const) {
        const key = `${base}_${lang}`
        if (englishChanged) {
          // Sent unchanged → it translates the old English: clear it.
          if ((previous[key] || null) === (row[key] || null)) row[key] = null
        } else if (!row[key]) {
          // Nothing sent for an unchanged day: keep what is stored.
          delete row[key]
        }
      }
    }

    kept.add(day.id!)
    const { error } = await supabase
      .from('trip_itinerary_days')
      .update(row)
      .eq('id', day.id!)
    if (error) console.error('[trip-itinerary] Error updating day', day.id, error)
  }

  if (inserts.length > 0) {
    const { error } = await supabase.from('trip_itinerary_days').insert(inserts)
    if (error) console.error('[trip-itinerary] Error inserting days:', error)
  }

  const removed = [...stored.keys()].filter((id) => !kept.has(id))
  if (removed.length > 0) {
    const { error } = await supabase
      .from('trip_itinerary_days')
      .delete()
      .in('id', removed)
    if (error) console.error('[trip-itinerary] Error deleting removed days:', error)
  }
}
