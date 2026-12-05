import { NextResponse } from 'next/server'
import { handleUpload, type HandleUploadBody } from '@vercel/blob/client'
import { requireAdminApi } from '@/lib/require-admin-api'
import {
  HOME_VIDEOS_BLOB_PREFIX,
  HOME_VIDEO_CONTENT_TYPES,
  HOME_VIDEO_POSTER_CONTENT_TYPE,
  MAX_HOME_VIDEO_BYTES,
} from '@/lib/home-videos'

/**
 * Issues Blob client-upload tokens for Admin → Videos. Videos go straight
 * from the browser to Blob, because a function request body is capped at
 * 4.5 MB. Admin only, and only into home-videos/.
 *
 * No onUploadCompleted callback: the admin screen saves the row itself
 * (POST /api/admin/home-videos) once both files are up, so every request to
 * this route is a token request from a signed-in admin.
 */
export async function POST(request: Request) {
  const auth = await requireAdminApi()
  if ('error' in auth) return auth.error

  const body = (await request
    .json()
    .catch(() => null)) as HandleUploadBody | null
  if (!body) {
    return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  }

  try {
    const result = await handleUpload({
      body,
      request,
      onBeforeGenerateToken: async (pathname) => {
        if (
          !pathname.startsWith(HOME_VIDEOS_BLOB_PREFIX) ||
          pathname.includes('..')
        ) {
          throw new Error('Uploads must go to home-videos/')
        }
        return {
          allowedContentTypes: [
            ...HOME_VIDEO_CONTENT_TYPES,
            HOME_VIDEO_POSTER_CONTENT_TYPE,
          ],
          maximumSizeInBytes: MAX_HOME_VIDEO_BYTES,
          addRandomSuffix: true,
          cacheControlMaxAge: 60 * 60 * 24 * 365,
        }
      },
    })
    return NextResponse.json(result)
  } catch (error) {
    console.error('[home-videos] Upload token refused:', error)
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Upload refused' },
      { status: 400 },
    )
  }
}
