import { randomBytes } from 'crypto'
import { promises as fs } from 'fs'
import { join, posix } from 'path'
import type { SFTPWrapper } from 'ssh2'
import { MAX_CHAT_FILE_BYTES, type AgentChatFile } from '@shared/types'
import { isWindowsRemotePath, toWindowsFsPath } from '../../ssh/windows-host'
import { ensureRemoteDir } from './images'

const ID_RE = /^file-(\d+)-[a-f0-9]{12}-[\p{L}\p{N}._-]+$/u
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000
const MAX_NAME_CHARS = 50
const REMOTE_DIR = '.devterm-chat-files'

/** The operator's file name, made safe for every OS and for an unquoted shell word. */
export function safeFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? ''
  const chars = [...base.normalize('NFC').replace(/[^\p{L}\p{N}._-]+/gu, '_')]
  if (chars.length > MAX_NAME_CHARS) {
    // Keep the end, because the extension tells the agent what the file is.
    chars.splice(MAX_NAME_CHARS - 16, chars.length - MAX_NAME_CHARS)
  }
  // Windows drops trailing dots, which would leave a path that does not match.
  return chars.join('').replace(/\.+$/, '') || 'file'
}

const isExpired = (name: string) => {
  const savedAt = ID_RE.exec(name)?.[1]
  return savedAt !== undefined && Date.now() - Number(savedAt) > MAX_AGE_MS
}

async function pruneOld(dir: string): Promise<void> {
  for (const name of await fs.readdir(dir)) {
    if (isExpired(name)) await fs.rm(join(dir, name), { force: true }).catch(() => undefined)
  }
}

/** Remove DevTerm's own expired copies from the host. */
function pruneRemote(sftp: SFTPWrapper, dir: string): void {
  sftp.readdir(dir, (err, entries) => {
    if (err) return
    for (const { filename } of entries) {
      if (isExpired(filename)) sftp.unlink(posix.join(dir, filename), () => undefined)
    }
  })
}

/** Store a copy of an attached file and return its id, which is also its file name. */
export async function saveChatFile(dir: string, name: string, data: Uint8Array): Promise<string> {
  if (data.byteLength > MAX_CHAT_FILE_BYTES) throw new Error('That file is too large to attach.')
  await fs.mkdir(dir, { recursive: true })
  void pruneOld(dir).catch(() => undefined)
  const id = `file-${Date.now()}-${randomBytes(6).toString('hex')}-${safeFileName(name)}`
  await fs.writeFile(join(dir, id), data, { mode: 0o600 })
  return id
}

/** Where a local agent can open each file. */
export function localFilePaths(dir: string, files: readonly AgentChatFile[]): Promise<string[]> {
  return Promise.all(
    files.map(async ({ id, name, path }) => {
      const target = path ?? (ID_RE.test(id) ? join(dir, id) : null)
      if (target) {
        try {
          await fs.access(target)
          return target
        } catch {
          /* reported below */
        }
      }
      throw new Error(`${name} is no longer available. Attach it again.`)
    })
  )
}

/** Copy files to the SSH host and return their paths in the host's own form. */
export async function uploadChatFiles(
  sftp: SFTPWrapper,
  dir: string,
  files: readonly AgentChatFile[]
): Promise<string[]> {
  // A path on this computer means nothing on the host, so only stored copies are sent.
  const sources = await localFilePaths(
    dir,
    files.map((f) => ({ ...f, path: undefined }))
  )
  const remoteDir = await ensureRemoteDir(sftp, REMOTE_DIR)
  pruneRemote(sftp, remoteDir)
  const paths: string[] = []
  for (const [i, file] of files.entries()) {
    const target = posix.join(remoteDir, file.id)
    await new Promise<void>((resolve, reject) =>
      sftp.fastPut(sources[i], target, { mode: 0o600 }, (err) =>
        err
          ? reject(new Error(`Could not copy ${file.name} to the host: ${err.message}`))
          : resolve()
      )
    )
    paths.push(isWindowsRemotePath(target) ? toWindowsFsPath(target) : target)
  }
  return paths
}

/** Prompt text that points the agent at the attached files. */
export function promptWithFiles(prompt: string, paths: readonly string[]): string {
  if (paths.length === 0) return prompt
  // The operator's text stays first: a slash command only works at the start.
  const lead = prompt.trim() ? prompt : 'Look at the attached file(s).'
  return `${lead}\n\nAttached files (open them to read their contents):\n${paths.map((p) => `- ${p}`).join('\n')}`
}
