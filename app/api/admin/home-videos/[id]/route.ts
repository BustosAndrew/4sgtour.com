import { NextResponse } from 'next/server'
import { requireAdminApi } from '@/lib/require-admin-api'
import { deleteHomeVideoFiles } from '@/lib/home-videos'

/**
 * DELETE → removes a homepage video, then its files from Blob. Admin only.
 * The row goes first: a file left behind costs storage, a row pointing at a
 * deleted file breaks the homepage. `filesDeleted: false` means the files
 * couldn't be removed (for example, another site's Blob store holds them).
 */
export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requireAdminApi()
  if ('error' in auth) return auth.error
  const { supabase } = auth
  const { id } = await params

  const { data: deleted, error } = await supabase
    .from('home_videos')
    .delete()
    .eq('id', id)
    .select('video_url, poster_url')
    .maybeSingle()

  if (error) {
    console.error('[home-videos] Could not delete video:', id, error)
    return NextResponse.json(
      { error: 'Could not remove the video.' },
      { status: 500 },
    )
  }
  if (!deleted) {
    return NextResponse.json({ error: 'Video not found' }, { status: 404 })
  }

  const filesDeleted = await deleteHomeVideoFiles([
    deleted.video_url,
    deleted.poster_url,
  ])
  return NextResponse.json({ ok: true, filesDeleted })
}
