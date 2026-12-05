'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { upload } from '@vercel/blob/client'
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Loader2,
  Plus,
  Trash2,
  Upload,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  HOME_VIDEOS_BLOB_PREFIX,
  HOME_VIDEO_CONTENT_TYPES,
  type HomeVideoSection,
} from '@/lib/home-videos'
import { H264_CODECS, HEVC_CODECS, inspectMp4 } from '@/lib/mp4-inspect'
import type { HomeVideo } from '@/lib/types/database'

/**
 * Admin → Videos: the homepage's featured (large) video and the row of
 * journey videos beneath it. Files upload straight from the browser to
 * Vercel Blob (/api/admin/home-videos/upload); the poster is a frame the
 * admin picks from the video. All three sites share these videos.
 */
export function HomeVideosManager() {
  const [videos, setVideos] = useState<HomeVideo[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [uploadSection, setUploadSection] = useState<HomeVideoSection | null>(
    null,
  )

  const load = useCallback(async () => {
    const res = await fetch('/api/admin/home-videos')
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`)
    setVideos(data.videos)
    setLoadError(null)
  }, [])

  useEffect(() => {
    load().catch((error: Error) => setLoadError(error.message))
  }, [load])

  const featured = videos?.find((v) => v.section === 'featured') ?? null
  const journey = videos?.filter((v) => v.section === 'journey') ?? []

  const remove = async (video: HomeVideo) => {
    const where =
      video.section === 'featured'
        ? 'The featured video section will be hidden on the homepage until you upload another.'
        : 'It will disappear from the homepage row.'
    if (!confirm(`Remove "${video.label || 'this video'}"? ${where}`)) return
    setBusyId(video.id)
    setNotice(null)
    try {
      const res = await fetch(`/api/admin/home-videos/${video.id}`, {
        method: 'DELETE',
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Could not remove the video.')
      if (data.filesDeleted === false) {
        setNotice(
          'Removed from the homepage, but its file could not be deleted from storage (it may belong to another site’s storage).',
        )
      }
      await load()
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error))
    } finally {
      setBusyId(null)
    }
  }

  const move = async (index: number, delta: -1 | 1) => {
    const ids = journey.map((v) => v.id)
    const target = index + delta
    if (target < 0 || target >= ids.length) return
    ;[ids[index], ids[target]] = [ids[target], ids[index]]
    setBusyId(ids[target])
    setNotice(null)
    try {
      const res = await fetch('/api/admin/home-videos/order', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Could not save the order.')
      await load()
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error))
    } finally {
      setBusyId(null)
    }
  }

  if (loadError) {
    return (
      <div className="rounded-lg bg-white p-6 text-sm text-red-700 shadow-sm">
        {loadError}
      </div>
    )
  }
  if (!videos) {
    return (
      <div className="flex items-center gap-2 rounded-lg bg-white p-6 text-sm text-gray-500 shadow-sm">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading videos…
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <p className="text-sm text-gray-600">
        These videos appear on the homepage of 4sgtour.com, 4sgtour.de and
        4sgtour.at alike.
      </p>

      {notice && (
        <div className="rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          {notice}
        </div>
      )}

      <section className="rounded-lg bg-white p-4 shadow-sm sm:p-6">
        <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <h3 className="text-lg font-semibold text-gray-900">
              Featured video
            </h3>
            <p className="text-sm text-gray-600">
              The large video under “The Charm of Overseas Golf Travel”.
            </p>
          </div>
          <Button
            onClick={() => setUploadSection('featured')}
            className="bg-[#274C77] text-white hover:bg-[#274C77]/90"
          >
            <Upload className="mr-2 h-4 w-4" />
            {featured ? 'Replace video' : 'Upload video'}
          </Button>
        </div>
        {featured ? (
          <div className="max-w-2xl">
            <VideoCard
              video={featured}
              busy={busyId === featured.id}
              onRemove={() => remove(featured)}
            />
          </div>
        ) : (
          <EmptySlot text="No featured video: this section is hidden on the homepage." />
        )}
      </section>

      <section className="rounded-lg bg-white p-4 shadow-sm sm:p-6">
        <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <h3 className="text-lg font-semibold text-gray-900">
              Journey videos
            </h3>
            <p className="text-sm text-gray-600">
              The row under “Journey with 4 Seasons Golf Tour”, three per line,
              in this order.
            </p>
          </div>
          <Button
            onClick={() => setUploadSection('journey')}
            className="bg-[#274C77] text-white hover:bg-[#274C77]/90"
          >
            <Plus className="mr-2 h-4 w-4" />
            Add video
          </Button>
        </div>
        {journey.length > 0 ? (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
            {journey.map((video, index) => (
              <VideoCard
                key={video.id}
                video={video}
                busy={busyId === video.id}
                onRemove={() => remove(video)}
                onMoveLeft={index > 0 ? () => move(index, -1) : undefined}
                onMoveRight={
                  index < journey.length - 1 ? () => move(index, 1) : undefined
                }
              />
            ))}
          </div>
        ) : (
          <EmptySlot text="No journey videos: this section is hidden on the homepage." />
        )}
      </section>

      <UploadVideoDialog
        section={uploadSection}
        onClose={() => setUploadSection(null)}
        onUploaded={async () => {
          setUploadSection(null)
          setNotice(null)
          await load()
        }}
      />
    </div>
  )
}

function EmptySlot({ text }: { text: string }) {
  return (
    <div className="rounded-md border border-dashed border-gray-300 p-8 text-center text-sm text-gray-500">
      {text}
    </div>
  )
}

function VideoCard({
  video,
  busy,
  onRemove,
  onMoveLeft,
  onMoveRight,
}: {
  video: HomeVideo
  busy: boolean
  onRemove: () => void
  onMoveLeft?: () => void
  onMoveRight?: () => void
}) {
  const reorderable = onMoveLeft !== undefined || onMoveRight !== undefined
  return (
    <div className="overflow-hidden rounded-md border border-gray-200">
      <div className="aspect-video bg-black">
        <video
          className="h-full w-full object-cover"
          controls
          playsInline
          preload="none"
          poster={video.poster_url ?? undefined}
          src={video.video_url}
        />
      </div>
      <div className="flex items-center gap-2 p-3">
        <span
          className="min-w-0 flex-1 truncate text-sm text-gray-700"
          title={video.label ?? undefined}
        >
          {video.label || 'Untitled video'}
        </span>
        {busy && <Loader2 className="h-4 w-4 animate-spin text-gray-400" />}
        {reorderable && (
          <>
            <Button
              variant="outline"
              size="icon"
              className="h-8 w-8"
              disabled={busy || !onMoveLeft}
              onClick={onMoveLeft}
              aria-label="Move earlier"
            >
              <ArrowLeft className="h-4 w-4" />
            </Button>
            <Button
              variant="outline"
              size="icon"
              className="h-8 w-8"
              disabled={busy || !onMoveRight}
              onClick={onMoveRight}
              aria-label="Move later"
            >
              <ArrowRight className="h-4 w-4" />
            </Button>
          </>
        )}
        <Button
          variant="outline"
          size="icon"
          className="h-8 w-8 text-red-600 hover:text-red-700"
          disabled={busy}
          onClick={onRemove}
          aria-label="Remove video"
        >
          <Trash2 className="h-4 w-4" />
        </Button>
      </div>
    </div>
  )
}

/** Lowercase, URL-safe file name for the Blob path. */
function safeFileName(name: string) {
  const cleaned = name
    .toLowerCase()
    .replace(/[^a-z0-9.]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return cleaned || 'video.mp4'
}

/** The video element's current frame as a JPEG, at most 1920 px wide. */
function captureFrame(video: HTMLVideoElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    if (!video.videoWidth || !video.videoHeight) {
      reject(new Error('This browser could not decode the video.'))
      return
    }
    const scale = Math.min(1, 1920 / video.videoWidth)
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(video.videoWidth * scale)
    canvas.height = Math.round(video.videoHeight * scale)
    const context = canvas.getContext('2d')
    if (!context) {
      reject(new Error('Could not capture the poster frame.'))
      return
    }
    context.drawImage(video, 0, 0, canvas.width, canvas.height)
    canvas.toBlob(
      (blob) =>
        blob
          ? resolve(blob)
          : reject(new Error('Could not capture the poster frame.')),
      'image/jpeg',
      0.85,
    )
  })
}

type Check =
  | { state: 'idle' }
  | { state: 'checking' }
  | { state: 'refused'; message: string }
  | { state: 'ok'; warning: string | null }

function UploadVideoDialog({
  section,
  onClose,
  onUploaded,
}: {
  section: HomeVideoSection | null
  onClose: () => void
  onUploaded: () => Promise<void>
}) {
  const [file, setFile] = useState<File | null>(null)
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const [check, setCheck] = useState<Check>({ state: 'idle' })
  const [decodable, setDecodable] = useState(false)
  const [progress, setProgress] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const previewRef = useRef<HTMLVideoElement>(null)
  const abortRef = useRef<AbortController | null>(null)

  const reset = useCallback(() => {
    abortRef.current?.abort()
    abortRef.current = null
    setFile(null)
    setPreviewUrl((url) => {
      if (url) URL.revokeObjectURL(url)
      return null
    })
    setCheck({ state: 'idle' })
    setDecodable(false)
    setProgress(null)
    setError(null)
  }, [])

  useEffect(() => {
    if (section === null) reset()
  }, [section, reset])

  const choose = async (picked: File | undefined) => {
    reset()
    if (!picked) return
    if (!HOME_VIDEO_CONTENT_TYPES.includes(picked.type)) {
      setCheck({
        state: 'refused',
        message: 'Choose an MP4 or WebM video.',
      })
      return
    }
    setFile(picked)
    setPreviewUrl(URL.createObjectURL(picked))
    if (picked.type !== 'video/mp4') {
      setCheck({ state: 'ok', warning: null })
      return
    }
    setCheck({ state: 'checking' })
    try {
      const info = await inspectMp4(picked)
      if (info.videoCodec && HEVC_CODECS.includes(info.videoCodec)) {
        setCheck({
          state: 'refused',
          message:
            'This video is HEVC (H.265), which Firefox and many Windows and Android devices can’t play. Export it again as H.264 (in most editors: format MP4, codec H.264).',
        })
        return
      }
      const warnings: string[] = []
      if (info.videoCodec && !H264_CODECS.includes(info.videoCodec)) {
        warnings.push(
          `Its codec (${info.videoCodec}) may not play in every browser; H.264 is safest.`,
        )
      }
      if (info.faststart === false) {
        warnings.push(
          'It isn’t optimized for web streaming (“fast start” is off), so it may take a moment to start playing. Most editors have a “web optimized” or “fast start” export option.',
        )
      }
      setCheck({ state: 'ok', warning: warnings.join(' ') || null })
    } catch {
      setCheck({ state: 'ok', warning: null })
    }
  }

  const start = async () => {
    const preview = previewRef.current
    if (!file || !preview || section === null) return
    setError(null)
    const controller = new AbortController()
    abortRef.current = controller
    try {
      preview.pause()
      setProgress('Capturing poster…')
      const poster = await captureFrame(preview)

      const name = safeFileName(file.name)
      const base = name.replace(/\.[^.]+$/, '')
      const video = await upload(`${HOME_VIDEOS_BLOB_PREFIX}${name}`, file, {
        access: 'public',
        handleUploadUrl: '/api/admin/home-videos/upload',
        contentType: file.type,
        multipart: file.size > 10 * 1024 * 1024,
        abortSignal: controller.signal,
        onUploadProgress: ({ percentage }) =>
          setProgress(`Uploading video… ${Math.round(percentage)}%`),
      })
      setProgress('Uploading poster…')
      const posterBlob = await upload(
        `${HOME_VIDEOS_BLOB_PREFIX}${base}-poster.jpg`,
        poster,
        {
          access: 'public',
          handleUploadUrl: '/api/admin/home-videos/upload',
          contentType: 'image/jpeg',
          abortSignal: controller.signal,
        },
      )

      setProgress('Saving…')
      const res = await fetch('/api/admin/home-videos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          section,
          videoUrl: video.url,
          posterUrl: posterBlob.url,
          label: file.name,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Could not save the video.')
      await onUploaded()
    } catch (err) {
      if (controller.signal.aborted) return
      console.error('[home-videos] Upload failed:', err)
      setError(err instanceof Error ? err.message : 'The upload failed.')
      setProgress(null)
    } finally {
      if (abortRef.current === controller) abortRef.current = null
    }
  }

  const uploading = progress !== null
  const canUpload = !!file && check.state === 'ok' && decodable && !uploading

  return (
    <Dialog
      open={section !== null}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {section === 'featured'
              ? 'Upload featured video'
              : 'Add journey video'}
          </DialogTitle>
          <DialogDescription>
            MP4 (H.264) works everywhere. Pause the preview on the frame to show
            before the video plays: that frame becomes its poster.
            {section === 'featured' &&
              ' This replaces the current featured video.'}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <input
            type="file"
            accept={HOME_VIDEO_CONTENT_TYPES.join(',')}
            disabled={uploading}
            onChange={(e) => choose(e.target.files?.[0])}
            className="block w-full text-sm text-gray-700 file:mr-4 file:rounded-md file:border-0 file:bg-[#274C77] file:px-4 file:py-2 file:text-sm file:text-white hover:file:bg-[#274C77]/90"
          />

          {check.state === 'checking' && (
            <p className="flex items-center gap-2 text-sm text-gray-500">
              <Loader2 className="h-4 w-4 animate-spin" /> Checking the video…
            </p>
          )}
          {check.state === 'refused' && (
            <p className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
              {check.message}
            </p>
          )}
          {check.state === 'ok' && check.warning && (
            <p className="flex gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
              <AlertTriangle className="mt-0.5 h-4 w-4 flex-shrink-0" />
              {check.warning}
            </p>
          )}

          {previewUrl && check.state !== 'refused' && (
            <div className="aspect-video overflow-hidden rounded-md bg-black">
              <video
                ref={previewRef}
                src={previewUrl}
                className="h-full w-full object-contain"
                controls
                muted
                playsInline
                preload="auto"
                onLoadedMetadata={(e) => {
                  const v = e.currentTarget
                  v.currentTime = Math.min(1, (v.duration || 0) / 2)
                }}
                onLoadedData={() => setDecodable(true)}
                onError={() => {
                  setDecodable(false)
                  setCheck({
                    state: 'refused',
                    message:
                      'This browser can’t play the video, so many visitors couldn’t either. Export it again as MP4 with H.264.',
                  })
                }}
              />
            </div>
          )}

          {error && (
            <p className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
              {error}
            </p>
          )}
          {progress && (
            <p className="flex items-center gap-2 text-sm text-gray-600">
              <Loader2 className="h-4 w-4 animate-spin" /> {progress}
            </p>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            onClick={start}
            disabled={!canUpload}
            className="bg-[#274C77] text-white hover:bg-[#274C77]/90"
          >
            <Upload className="mr-2 h-4 w-4" />
            Upload
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
