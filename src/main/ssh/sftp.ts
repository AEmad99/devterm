import { posix } from 'path'
import { isWindowsRemotePath, toWindowsSftpPath } from './windows-host'

function normalizeRemotePath(path: string): string {
  if (isWindowsRemotePath(path)) return toWindowsSftpPath(path)
  return posix.normalize(path)
}
import type { SFTPWrapper, Stats } from 'ssh2'
import type { DirListing, FileContent, FileEntry } from '@shared/types'
import { MAX_EDIT_BYTES } from '@shared/types'
import { formatMode, S_IFDIR, S_IFLNK, S_IFMT } from '../fs/format'
import { decodeText, detectEol, encodeText, looksBinary } from '../fs/content'

const promise = <T>(
  fn: (cb: (err: Error | null | undefined, res: T) => void) => void
): Promise<T> =>
  new Promise((resolve, reject) => fn((err, res) => (err ? reject(err) : resolve(res))))

function isDirMode(mode: number): boolean {
  return (mode & S_IFMT) === S_IFDIR
}
function isLinkMode(mode: number): boolean {
  return (mode & S_IFMT) === S_IFLNK
}

export function sftpHome(sftp: SFTPWrapper): Promise<string> {
  return promise<string>((cb) => sftp.realpath('.', cb)).then(normalizeRemotePath)
}

export async function listRemote(sftp: SFTPWrapper, dir?: string): Promise<DirListing> {
  const path = dir && dir.trim() ? normalizeRemotePath(dir) : await sftpHome(sftp)
  const list = await promise<{ filename: string; longname: string; attrs: Stats }[]>((cb) =>
    sftp.readdir(path, cb)
  )
  const entries: FileEntry[] = list
    .filter((e) => e.filename !== '.' && e.filename !== '..')
    .map((e) => {
      const mode = e.attrs.mode ?? 0
      const isSymlink = isLinkMode(mode)
      const isDir = isDirMode(mode)
      return {
        name: e.filename,
        path: posix.join(path, e.filename),
        isDir,
        isSymlink,
        size: e.attrs.size ?? 0,
        mtimeMs: (e.attrs.mtime ?? 0) * 1000,
        mode: formatMode(mode, isDir, isSymlink)
      }
    })
    .sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name) : a.isDir ? -1 : 1))

  return { path, parent: path === '/' ? null : posix.dirname(path), entries }
}

export function statRemote(sftp: SFTPWrapper, path: string): Promise<Stats> {
  return promise<Stats>((cb) => sftp.stat(normalizeRemotePath(path), cb))
}

export async function readFileRemote(sftp: SFTPWrapper, path: string): Promise<FileContent> {
  const p = normalizeRemotePath(path)
  const st = await statRemote(sftp, p)
  if (isDirMode(st.mode ?? 0)) throw new Error('Cannot open a directory in the editor')
  const size = st.size ?? 0
  if (size > MAX_EDIT_BYTES)
    throw new Error(
      `File is too large to edit (${Math.round(size / 1024 / 1024)} MB; limit ${MAX_EDIT_BYTES / 1024 / 1024} MB)`
    )
  const buf = await promise<Buffer>((cb) => sftp.readFile(p, (err, data) => cb(err, data)))
  if (looksBinary(buf)) throw new Error('File appears to be binary and cannot be edited as text')
  const content = decodeText(buf)
  return {
    path: p,
    content,
    size: buf.length,
    mtimeMs: (st.mtime ?? 0) * 1000,
    eol: detectEol(content)
  }
}

export async function writeFileRemote(
  sftp: SFTPWrapper,
  path: string,
  content: string,
  expectedMtimeMs?: number
): Promise<{ mtimeMs: number; size: number }> {
  const p = normalizeRemotePath(path)
  // Mirror the local write cap (and the editor's open limit) so a hostile or
  // runaway caller can't push an unbounded buffer through the SFTP channel.
  if (Buffer.byteLength(content, 'utf8') > MAX_EDIT_BYTES)
    throw new Error(`Refusing to write more than ${MAX_EDIT_BYTES / 1024 / 1024} MB`)
  if (typeof expectedMtimeMs === 'number' && expectedMtimeMs > 0) {
    let currentMtimeMs: number | null = null
    try {
      const cur = await statRemote(sftp, p)
      currentMtimeMs = (cur.mtime ?? 0) * 1000
    } catch {
      currentMtimeMs = null
    }
    if (currentMtimeMs !== null && currentMtimeMs !== expectedMtimeMs) {
      throw new Error('file changed on disk since it was opened — not overwritten')
    }
  }
  const buf = encodeText(content)
  await promise<void>((cb) => sftp.writeFile(p, buf, (err) => cb(err, undefined)))
  const st = await statRemote(sftp, p)
  return { mtimeMs: (st.mtime ?? 0) * 1000, size: st.size ?? buf.length }
}

export function mkdirRemote(sftp: SFTPWrapper, path: string): Promise<void> {
  return promise<void>((cb) => sftp.mkdir(normalizeRemotePath(path), cb))
}

/** Create an empty remote file. The `wx` flag fails if anything already exists at `path`. */
export async function createFileRemote(sftp: SFTPWrapper, path: string): Promise<void> {
  const p = normalizeRemotePath(path)
  const handle = await promise<Buffer>((cb) => sftp.open(p, 'wx', (err, h) => cb(err, h)))
  await promise<void>((cb) => sftp.close(handle, (err) => cb(err, undefined)))
}

export function renameRemote(sftp: SFTPWrapper, from: string, to: string): Promise<void> {
  return promise<void>((cb) => sftp.rename(normalizeRemotePath(from), normalizeRemotePath(to), cb))
}

const REMOTE_UNLINK_CONCURRENCY = 8

/** Recursively remove a remote file or directory. */
export async function deleteRemote(sftp: SFTPWrapper, path: string): Promise<void> {
  const p = normalizeRemotePath(path)
  const st = await promise<Stats>((cb) => sftp.lstat(p, cb))
  if (isDirMode(st.mode ?? 0)) {
    const children = await promise<{ filename: string; attrs?: Stats }[]>((cb) =>
      sftp.readdir(p, cb)
    )
    const files: string[] = []
    const dirs: string[] = []
    for (const c of children) {
      if (c.filename === '.' || c.filename === '..') continue
      const full = posix.join(p, c.filename)
      if (c.attrs && isDirMode(c.attrs.mode ?? 0) && !isLinkMode(c.attrs.mode ?? 0)) {
        dirs.push(full)
      } else if (c.attrs) {
        files.push(full)
      } else {
        dirs.push(full)
      }
    }
    if (files.length > 0) {
      let next = 0
      const workers = Math.min(REMOTE_UNLINK_CONCURRENCY, files.length)
      await Promise.all(
        Array.from({ length: workers }, async () => {
          while (next < files.length) {
            const target = files[next++]
            await promise<void>((cb) => sftp.unlink(target, cb))
          }
        })
      )
    }
    for (const d of dirs) {
      await deleteRemote(sftp, d)
    }
    await promise<void>((cb) => sftp.rmdir(p, cb))
  } else {
    await promise<void>((cb) => sftp.unlink(p, cb))
  }
}
