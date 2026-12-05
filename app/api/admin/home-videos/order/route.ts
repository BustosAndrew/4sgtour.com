import { NextResponse } from 'next/server'
import { requireAdminApi } from '@/lib/require-admin-api'

/**
 * PUT { ids } → sets the order of the journey row: ids[0] shows first.
 * Admin only. Every journey video must be listed, once.
 */
export async function PUT(request: Request) {
  const auth = await requireAdminApi()
  if ('error' in auth) return auth.error
  const { supabase } = auth

  const body = await request.json().catch(() => null)
  const ids: unknown = body?.ids
  if (
    !Array.isArray(ids) ||
    !ids.every((id) => typeof id === 'string') ||
    new Set(ids).size !== ids.length
  ) {
    return NextResponse.json({ error: 'Invalid order' }, { status: 400 })
  }

  const { data: current, error: readError } = await supabase
    .from('home_videos')
    .select('id')
    .eq('section', 'journey')
  if (readError || !current) {
    console.error('[home-videos] Could not read the journey row:', readError)
    return NextResponse.json(
      { error: 'Could not save the order.' },
      { status: 500 },
    )
  }
  const known = new Set(current.map((row) => row.id))
  if (ids.length !== known.size || !ids.every((id) => known.has(id))) {
    return NextResponse.json(
      { error: 'The videos changed. Reload and try again.' },
      { status: 409 },
    )
  }

  const results = await Promise.all(
    (ids as string[]).map((id, position) =>
      supabase.from('home_videos').update({ position }).eq('id', id),
    ),
  )
  const failed = results.find((result) => result.error)
  if (failed) {
    console.error('[home-videos] Could not save the order:', failed.error)
    return NextResponse.json(
      { error: 'Could not save the order.' },
      { status: 500 },
    )
  }
  return NextResponse.json({ ok: true })
}
