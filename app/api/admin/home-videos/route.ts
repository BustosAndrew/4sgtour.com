import { NextResponse } from 'next/server'
import { requireAdminApi } from '@/lib/require-admin-api'
import {
  HOME_VIDEOS_BLOB_PREFIX,
  HOME_VIDEO_SECTIONS,
  deleteHomeVideoFiles,
  isBlobUrl,
  type HomeVideoSection,
} from '@/lib/home-videos'
import type { HomeVideo } from '@/lib/types/database'

/**
 * Admin → Videos. Admin only; the cookie-bound client, so RLS (admins write
 * home_videos) is a second gate after getUserType().
 *
 * GET → { videos }: every row, by section and position.
 * POST { section, videoUrl, posterUrl, label } → saves a video the browser
 *   has already uploaded to Blob (see ./upload). The featured slot holds one
 *   video: a new one replaces it, and the old files are deleted. A journey
 *   video goes to the end of the row.
 */

const isUploadedFile = (url: unknown): url is string =>
  typeof url === 'string' &&
  isBlobUrl(url) &&
  new URL(url).pathname.startsWith(`/${HOME_VIDEOS_BLOB_PREFIX}`)

export async function GET() {
  const auth = await requireAdminApi()
  if ('error' in auth) return auth.error

  const { data, error } = await auth.supabase
    .from('home_videos')
    .select('*')
    .order('section', { ascending: true })
    .order('position', { ascending: true })
    .order('created_at', { ascending: true })

  if (error) {
    console.error('[home-videos] Could not list videos:', error)
    return NextResponse.json(
      {
        error:
          'Could not load the videos. Has migration 063 (home_videos) been run?',
      },
      { status: 500 },
    )
  }
  return NextResponse.json({ videos: data as HomeVideo[] })
}

export async function POST(request: Request) {
  const auth = await requireAdminApi()
  if ('error' in auth) return auth.error
  const { supabase, user } = auth

  const body = await request.json().catch(() => null)
  const section = body?.section as HomeVideoSection
  const videoUrl = body?.videoUrl
  const posterUrl = body?.posterUrl
  const label =
    typeof body?.label === 'string' ? body.label.trim().slice(0, 200) : null

  if (!HOME_VIDEO_SECTIONS.includes(section)) {
    return NextResponse.json({ error: 'Unknown section' }, { status: 400 })
  }
  if (!isUploadedFile(videoUrl) || !isUploadedFile(posterUrl)) {
    return NextResponse.json(
      { error: 'The video and poster must be uploaded first.' },
      { status: 400 },
    )
  }

  // Files the new row would leave unreferenced if saving fails.
  const discardUploads = () => deleteHomeVideoFiles([videoUrl, posterUrl])

  if (section === 'featured') {
    const { data: current, error: readError } = await supabase
      .from('home_videos')
      .select('id, video_url, poster_url')
      .eq('section', 'featured')
      .maybeSingle()
    if (readError) {
      console.error(
        '[home-videos] Could not read the featured video:',
        readError,
      )
      await discardUploads()
      return NextResponse.json(
        { error: 'Could not save the video.' },
        { status: 500 },
      )
    }

    // Replace in place: there is never a moment with no featured video, and
    // the one-featured unique index is never at risk.
    const { data: saved, error } = current
      ? await supabase
          .from('home_videos')
          .update({
            video_url: videoUrl,
            poster_url: posterUrl,
            label,
            created_by: user.id,
            created_at: new Date().toISOString(),
          })
          .eq('id', current.id)
          .select('*')
          .single()
      : await supabase
          .from('home_videos')
          .insert({
            section,
            position: 0,
            video_url: videoUrl,
            poster_url: posterUrl,
            label,
            created_by: user.id,
          })
          .select('*')
          .single()

    if (error || !saved) {
      console.error('[home-videos] Could not save the featured video:', error)
      await discardUploads()
      return NextResponse.json(
        { error: 'Could not save the video.' },
        { status: 500 },
      )
    }
    if (current) {
      await deleteHomeVideoFiles([current.video_url, current.poster_url])
    }
    return NextResponse.json({ video: saved as HomeVideo })
  }

  const { data: last } = await supabase
    .from('home_videos')
    .select('position')
    .eq('section', section)
    .order('position', { ascending: false })
    .limit(1)
    .maybeSingle()

  const { data: saved, error } = await supabase
    .from('home_videos')
    .insert({
      section,
      position: (last?.position ?? -1) + 1,
      video_url: videoUrl,
      poster_url: posterUrl,
      label,
      created_by: user.id,
    })
    .select('*')
    .single()

  if (error || !saved) {
    console.error('[home-videos] Could not save the video:', error)
    await discardUploads()
    return NextResponse.json(
      { error: 'Could not save the video.' },
      { status: 500 },
    )
  }
  return NextResponse.json({ video: saved as HomeVideo })
}
