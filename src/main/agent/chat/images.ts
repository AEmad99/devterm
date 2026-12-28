import { randomBytes } from 'crypto'
import { promises as fs } from 'fs'
import { join, posix } from 'path'
import type { SFTPWrapper } from 'ssh2'
import { MAX_CHAT_IMAGE_BYTES, type AgentChatImage } from '@shared/types'
import { sftpHome } from '../../ssh/sftp'
import { isWindowsRemotePath, toWindowsFsPath } from '../../ssh/windows-host'

/** One attached image, read back from disk for a turn. */
export interface LoadedChatImage {
  id: string
  name: string
  mimeType: string
  /** Base64, without a `data:` prefix. */
  data: string
  /** Path on this computer. */
  path: string
}

const EXTENSIONS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp'
}
const ID_RE = /^chat-\d+-[a-f0-9]{12}\.(png|jpg|gif|webp)$/
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000
const REMOTE_DIR = '.devterm-chat-images'
const IMAGES_ONLY_PROMPT = 'Look at the attached image(s).'

/** Image type from the file's own leading bytes; the renderer's claim is not trusted. */
export function sniffImageType(buf: Uint8Array): string | null {
  const ascii = (from: number, to: number) => Buffer.from(buf.subarray(from, to)).toString('latin1')
  if (buf[0] === 0x89 && ascii(1, 4) === 'PNG') return 'image/png'
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg'
  if (/^GIF8[79]a$/.test(ascii(0, 6))) return 'image/gif'
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp'
  return null
}

const typeOfId = (id: string) =>
  Object.entries(EXTENSIONS).find(([, ext]) => id.endsWith(`.${ext}`))?.[0] ?? 'image/png'

async function pruneOld(dir: string): Promise<void> {
  const now = Date.now()
  for (const name of await fs.readdir(dir)) {
    if (!ID_RE.test(name)) continue
    const file = join(dir, name)
    try {
      if (now - (await fs.stat(file)).mtimeMs > MAX_AGE_MS) await fs.rm(file, { force: true })
    } catch {
      /* another window may have removed it */
    }
  }
}

/** Store one image and return its id, which is also its file name. */
export async function saveChatImage(dir: string, data: Uint8Array): Promise<string> {
  if (data.byteLength > MAX_CHAT_IMAGE_BYTES) throw new Error('That image is too large to attach.')
  const mimeType = sniffImageType(data)
  if (!mimeType) throw new Error('That file is not a PNG, JPEG, GIF or WebP image.')
  await fs.mkdir(dir, { recursive: true })
  void pruneOld(dir).catch(() => undefined)
  const id = `chat-${Date.now()}-${randomBytes(6).toString('hex')}.${EXTENSIONS[mimeType]}`
  await fs.writeFile(join(dir, id), data, { mode: 0o600 })
  return id
}

/** Read a stored image as a data URL, or null when it is gone. */
export async function readChatImage(dir: string, id: string): Promise<string | null> {
  if (!ID_RE.test(id)) return null
  try {
    const data = await fs.readFile(join(dir, id))
    return `data:${typeOfId(id)};base64,${data.toString('base64')}`
  } catch {
    return null
  }
}

export function loadChatImages(
  dir: string,
  images: readonly AgentChatImage[] | undefined
): Promise<LoadedChatImage[]> {
  return Promise.all(
    (images ?? []).map(async ({ id, name }) => {
      const gone = new Error(`${name} is no longer available. Attach it again.`)
      if (!ID_RE.test(id)) throw gone
      const path = join(dir, id)
      const data = await fs.readFile(path).catch(() => {
        throw gone
      })
      return { id, name, mimeType: typeOfId(id), data: data.toString('base64'), path }
    })
  )
}

/** Private folder in the host's home for attachments. */
export async function ensureRemoteDir(sftp: SFTPWrapper, name: string): Promise<string> {
  const dir = posix.join(await sftpHome(sftp), name)
  // Fails when the folder exists; a real problem shows up in the write that follows.
  await new Promise<void>((resolve) => sftp.mkdir(dir, { mode: 0o700 }, () => resolve()))
  return dir
}

/**
 * Copy images to the SSH host for a CLI there that can only open files.
 * Returns their paths in the host's own form.
 */
export async function uploadChatImages(
  sftp: SFTPWrapper,
  images: readonly LoadedChatImage[]
): Promise<string[]> {
  const dir = await ensureRemoteDir(sftp, REMOTE_DIR)
  const paths: string[] = []
  for (const image of images) {
    const target = posix.join(dir, image.id)
    await new Promise<void>((resolve, reject) =>
      sftp.writeFile(target, Buffer.from(image.data, 'base64'), { mode: 0o600 }, (err) =>
        err
          ? reject(new Error(`Could not copy ${image.name} to the host: ${err.message}`))
          : resolve()
      )
    )
    paths.push(isWindowsRemotePath(target) ? toWindowsFsPath(target) : target)
  }
  return paths
}

/** Prompt text for an agent that gets the images alongside it. */
export function promptWithImages(prompt: string, count: number): string {
  return prompt.trim() || count === 0 ? prompt : IMAGES_ONLY_PROMPT
}

/** Prompt text for an agent that has to open the images from disk. */
export function promptWithImagePaths(prompt: string, paths: readonly string[]): string {
  if (paths.length === 0) return prompt
  const list = paths.map((p) => `- ${p}`).join('\n')
  return `${promptWithImages(prompt, paths.length)}\n\nAttached images (open these files to see them):\n${list}`
}

/** One `claude --input-format stream-json` user message carrying images. */
export function claudeImageMessage(prompt: string, images: readonly LoadedChatImage[]): string {
  const content = [
    ...images.map((i) => ({
      type: 'image',
      source: { type: 'base64', media_type: i.mimeType, data: i.data }
    })),
    // Last, because Claude Code reads slash commands from the final text block.
    { type: 'text', text: promptWithImages(prompt, images.length) }
  ]
  return `${JSON.stringify({ type: 'user', message: { role: 'user', content } })}\n`
}
