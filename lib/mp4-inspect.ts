/**
 * Reads just enough of an MP4 file, in the browser, to vet it as a homepage
 * video: the video track's codec, and whether the index (`moov`) comes before
 * the media data (`mdat`) — "faststart" — so playback can begin before the
 * whole file has downloaded.
 *
 * Reads box headers and the `moov` box only, never the media itself.
 */

export interface Mp4Info {
  /** Sample-entry fourcc of the first video track, e.g. 'avc1', 'hvc1'. */
  videoCodec: string | null
  /** moov before mdat. null when either box wasn't found. */
  faststart: boolean | null
}

/** HEVC / Dolby Vision: no Firefox, and patchy on Windows and Android. */
export const HEVC_CODECS = ['hvc1', 'hev1', 'dvh1', 'dvhe']
/** H.264: plays in every browser. */
export const H264_CODECS = ['avc1', 'avc3']

const MAX_MOOV_BYTES = 64 * 1024 * 1024
const CONTAINERS = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl'])

interface Box {
  type: string
  start: number
  headerSize: number
  size: number
}

const fourcc = (view: DataView, offset: number) =>
  String.fromCharCode(
    view.getUint8(offset),
    view.getUint8(offset + 1),
    view.getUint8(offset + 2),
    view.getUint8(offset + 3),
  )

function readBoxHeader(
  view: DataView,
  offset: number,
  end: number,
): Box | null {
  if (offset + 8 > view.byteLength) return null
  let size = view.getUint32(offset)
  const type = fourcc(view, offset + 4)
  let headerSize = 8
  if (size === 1) {
    if (offset + 16 > view.byteLength) return null
    size = Number(view.getBigUint64(offset + 8))
    headerSize = 16
  } else if (size === 0) {
    size = end - offset
  }
  if (size < headerSize) return null
  return { type, start: offset, headerSize, size }
}

function children(view: DataView, box: Box): Box[] {
  const result: Box[] = []
  const end = Math.min(box.start + box.size, view.byteLength)
  let offset = box.start + box.headerSize
  while (offset < end) {
    const child = readBoxHeader(view, offset, end)
    if (!child) break
    result.push(child)
    offset += child.size
  }
  return result
}

function findVideoCodec(view: DataView, moov: Box): string | null {
  for (const trak of children(view, moov).filter((b) => b.type === 'trak')) {
    const mdia = children(view, trak).find((b) => b.type === 'mdia')
    if (!mdia) continue
    const mdiaKids = children(view, mdia)
    const hdlr = mdiaKids.find((b) => b.type === 'hdlr')
    // hdlr: header, version/flags (4), pre_defined (4), handler_type (4)
    if (!hdlr || fourcc(view, hdlr.start + hdlr.headerSize + 8) !== 'vide') {
      continue
    }
    let box: Box | undefined = mdiaKids.find((b) => b.type === 'minf')
    for (const next of ['stbl', 'stsd']) {
      box = box && children(view, box).find((b) => b.type === next)
    }
    if (!box) continue
    // stsd: header, version/flags (4), entry_count (4), first entry's box
    const entry = box.start + box.headerSize + 8
    if (entry + 8 > view.byteLength) continue
    return fourcc(view, entry + 4)
  }
  return null
}

export async function inspectMp4(file: Blob): Promise<Mp4Info> {
  const info: Mp4Info = { videoCodec: null, faststart: null }
  let moov: { start: number; size: number } | null = null
  let mdatStart: number | null = null

  let offset = 0
  while (offset < file.size) {
    const head = new DataView(
      await file.slice(offset, offset + 16).arrayBuffer(),
    )
    const box = readBoxHeader(head, 0, file.size - offset)
    if (!box) break
    if (box.type === 'moov') moov = { start: offset, size: box.size }
    if (box.type === 'mdat' && mdatStart === null) mdatStart = offset
    offset += box.size
  }

  if (moov && mdatStart !== null) info.faststart = moov.start < mdatStart
  if (moov && moov.size <= MAX_MOOV_BYTES) {
    const view = new DataView(
      await file.slice(moov.start, moov.start + moov.size).arrayBuffer(),
    )
    const root = readBoxHeader(view, 0, view.byteLength)
    if (root && CONTAINERS.has(root.type)) {
      info.videoCodec = findVideoCodec(view, root)
    }
  }
  return info
}
