import { MAX_CHAT_IMAGE_BYTES, type AgentChatImage } from '@shared/types'

/** Models scale larger images down themselves, and some reject them outright. */
const MAX_EDGE = 2000
const THUMB_EDGE = 320
const MAX_SOURCE_BYTES = 50 * 1024 * 1024
/** Formats every supported agent accepts without conversion. */
const PASS_THROUGH = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])

export const CHAT_IMAGE_ACCEPT = 'image/png,image/jpeg,image/gif,image/webp,image/bmp,image/avif'

/** Size that fits in a square of `maxEdge`, never larger than the original. */
export function fitWithin(
  width: number,
  height: number,
  maxEdge: number
): { width: number; height: number } {
  const scale = Math.min(1, maxEdge / Math.max(width, height))
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale))
  }
}

/** Whether the original file can be sent as it is. */
export function canSendOriginal(
  type: string,
  bytes: number,
  width: number,
  height: number
): boolean {
  return (
    PASS_THROUGH.has(type) && bytes <= MAX_CHAT_IMAGE_BYTES && Math.max(width, height) <= MAX_EDGE
  )
}

/** Split pasted or dropped files into images and everything else. */
export function partitionImageFiles<T extends { type: string }>(
  files: Iterable<T>
): { images: T[]; others: T[] } {
  const images: T[] = []
  const others: T[] = []
  const accepted = new Set(CHAT_IMAGE_ACCEPT.split(','))
  for (const f of files) (accepted.has(f.type) ? images : others).push(f)
  return { images, others }
}

function draw(bitmap: ImageBitmap, maxEdge: number, type: string, quality?: number): Promise<Blob> {
  const { width, height } = fitWithin(bitmap.width, bitmap.height, maxEdge)
  const canvas = new OffscreenCanvas(width, height)
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Could not process the image.')
  if (type === 'image/jpeg') {
    // JPEG has no transparency; without this, clear areas turn black.
    ctx.fillStyle = 'white'
    ctx.fillRect(0, 0, width, height)
  }
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(bitmap, 0, 0, width, height)
  return canvas.convertToBlob({ type, quality })
}

async function shrink(bitmap: ImageBitmap, sourceType: string): Promise<Blob> {
  // PNG keeps screenshot text sharp, so photos are the only ones to start as JPEG.
  if (sourceType !== 'image/jpeg') {
    const png = await draw(bitmap, MAX_EDGE, 'image/png')
    if (png.size <= MAX_CHAT_IMAGE_BYTES) return png
  }
  for (const quality of [0.9, 0.7]) {
    const jpeg = await draw(bitmap, MAX_EDGE, 'image/jpeg', quality)
    if (jpeg.size <= MAX_CHAT_IMAGE_BYTES) return jpeg
  }
  return draw(bitmap, MAX_EDGE / 2, 'image/jpeg', 0.7)
}

function toDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error ?? new Error('Could not read the image.'))
    reader.readAsDataURL(blob)
  })
}

/** Scale an image if needed, store it, and return what a message needs. */
export async function attachChatImage(file: File): Promise<AgentChatImage> {
  const name = file.name || 'Image'
  if (file.size > MAX_SOURCE_BYTES) throw new Error(`${name} is larger than 50 MB.`)
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file)
  } catch {
    throw new Error(`${name} could not be read as an image.`)
  }
  try {
    const blob = canSendOriginal(file.type, file.size, bitmap.width, bitmap.height)
      ? file
      : await shrink(bitmap, file.type)
    const [id, thumb] = await Promise.all([
      blob.arrayBuffer().then((b) => window.devterm.agentChat.saveImage(new Uint8Array(b))),
      draw(bitmap, THUMB_EDGE, 'image/webp', 0.8).then(toDataUrl)
    ])
    return { id, name, width: bitmap.width, height: bitmap.height, thumb }
  } finally {
    bitmap.close()
  }
}
