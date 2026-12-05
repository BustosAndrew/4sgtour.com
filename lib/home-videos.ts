import type { SupabaseClient } from '@supabase/supabase-js'
import type { HomeVideo } from '@/lib/types/database'

/**
 * Homepage videos: one large "featured" video and a row of "journey" videos,
 * managed at Admin → Videos. The files live in Vercel Blob; `home_videos`
 * (migration 063) points at them. All three sites share the table.
 *
 * Every video has a poster: mobile browsers download no video data before
 * play, so without one the player is an empty box.
 */

export type HomeVideoSection = HomeVideo['section']

export const HOME_VIDEO_SECTIONS: HomeVideoSection[] = ['featured', 'journey']

export type PublicHomeVideo = Pick<HomeVideo, 'id' | 'video_url' | 'poster_url'>

export interface HomeVideos {
  featured: PublicHomeVideo | null
  journey: PublicHomeVideo[]
}

/** Blob folder that client uploads must land in. */
export const HOME_VIDEOS_BLOB_PREFIX = 'home-videos/'

/** Types the upload token accepts: the video itself, and its JPEG poster. */
export const HOME_VIDEO_CONTENT_TYPES = ['video/mp4', 'video/webm']
export const HOME_VIDEO_POSTER_CONTENT_TYPE = 'image/jpeg'

export const MAX_HOME_VIDEO_BYTES = 1024 * 1024 * 1024 // 1 GB

const LEGACY_BLOB =
  'https://93cn3sisackjeqxo.public.blob.vercel-storage.com/home-videos'

/**
 * What the homepage showed before migration 063. Used only when the table
 * can't be read (the migration hasn't run), so deploying first is harmless.
 */
const FALLBACK: HomeVideos = {
  featured: {
    id: 'vid1',
    video_url: `${LEGACY_BLOB}/vid1.mp4`,
    poster_url: `${LEGACY_BLOB}/vid1-poster.jpg`,
  },
  journey: ['vid2', 'vid3', 'vid4'].map((name) => ({
    id: name,
    video_url: `${LEGACY_BLOB}/${name}.mp4`,
    poster_url: `${LEGACY_BLOB}/${name}-poster.jpg`,
  })),
}

export async function getHomeVideos(
  supabase: SupabaseClient,
): Promise<HomeVideos> {
  const { data, error } = await supabase
    .from('home_videos')
    .select('id, section, video_url, poster_url')
    .order('position', { ascending: true })
    .order('created_at', { ascending: true })

  if (error || !data) {
    console.error('[home-videos] Could not read home_videos:', error)
    return FALLBACK
  }

  const rows = data as Pick<
    HomeVideo,
    'id' | 'section' | 'video_url' | 'poster_url'
  >[]
  const toPublic = ({ id, video_url, poster_url }: (typeof rows)[number]) => ({
    id,
    video_url,
    poster_url,
  })
  const featured = rows.find((row) => row.section === 'featured')
  return {
    featured: featured ? toPublic(featured) : null,
    journey: rows.filter((row) => row.section === 'journey').map(toPublic),
  }
}

/** Whether a URL is a file in a (public) Vercel Blob store. */
export function isBlobUrl(url: string | null | undefined): url is string {
  if (!url) return false
  try {
    const { protocol, hostname } = new URL(url)
    return (
      protocol === 'https:' &&
      hostname.endsWith('.public.blob.vercel-storage.com')
    )
  } catch {
    return false
  }
}

/**
 * Deletes a video's files from Blob. Never throws: a file left behind costs
 * storage, not correctness. Deletion fails for a file in another Blob store
 * (another site's deployment may have uploaded it); that is logged.
 */
export async function deleteHomeVideoFiles(
  urls: Array<string | null | undefined>,
): Promise<boolean> {
  const targets = urls.filter(isBlobUrl)
  if (targets.length === 0) return true
  try {
    const { del } = await import('@vercel/blob')
    await del(targets)
    return true
  } catch (error) {
    console.error('[home-videos] Could not delete blob files:', targets, error)
    return false
  }
}
