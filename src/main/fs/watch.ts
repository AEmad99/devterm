import { watch as fsWatch, type FSWatcher } from 'fs'
import { randomUUID } from 'crypto'
import { dirname, normalize } from 'path'
import type { DirListing } from '@shared/types'
import { listLocal } from './local'

// Debounce bursts of fs.watch events (editors write+rename+chmod in quick
// succession) into a single re-list.
const DEBOUNCE_MS = 150
// fs.watch is best-effort: it can miss events on Windows, network shares, and
// some FUSE mounts. A slow safety poll guarantees the listing still converges
// even when the OS never fires an event. When fs.watch succeeds we back off
// to 10s to avoid pointless re-statting of large directories.
const SAFETY_POLL_WATCHED_MS = 10_000
const SAFETY_POLL_FALLBACK_MS = 4000

/**
 * A content signature for a directory listing: name/type/size/mtime of each
 * entry. Two listings with the same signature are indistinguishable to the UI,
 * so we only push an event when this changes. Listings are already sorted by
 * the list functions, so order is stable.
 */
export function dirSignature(l: DirListing): string {
  return l.entries
    .map((e) => `${e.name}\t${e.isDir ? 'd' : e.isSymlink ? 'l' : 'f'}\t${e.size}\t${e.mtimeMs}`)
    .join('\n')
}

interface LocalWatch {
  watcher?: FSWatcher
  debounce?: NodeJS.Timeout
  poll?: NodeJS.Timeout
  lastSig: string
  inFlight: boolean
  pending: boolean
  stopped: boolean
}

function emptyLocalListing(path: string): DirListing {
  const p = normalize(path)
  const parent = dirname(p)
  return { path: p, parent: parent === p ? null : parent, entries: [] }
}

/**
 * Watches local directories and pushes a fresh listing whenever the directory's
 * contents change. Each watch is event-driven (fs.watch) with a low-frequency
 * non-overlapping safety poll as a backstop, and emits only on a real content change.
 */
export class FsWatchManager {
  private watches = new Map<string, LocalWatch>()

  constructor(private emit: (watchId: string, listing: DirListing) => void) {}

  async start(path: string): Promise<string> {
    const id = randomUUID()
    let lastSig = ''
    try {
      lastSig = dirSignature(await listLocal(path))
    } catch {
      /* unreadable now; the first successful re-list will establish it */
    }
    const w: LocalWatch = {
      lastSig,
      inFlight: false,
      pending: false,
      stopped: false
    }

    let pollIntervalMs = SAFETY_POLL_FALLBACK_MS
    const scheduleNextPoll = () => {
      if (w.stopped) return
      if (w.poll) clearTimeout(w.poll)
      w.poll = setTimeout(() => {
        w.poll = undefined
        void relist()
      }, pollIntervalMs)
      w.poll.unref?.()
    }

    const relist = async () => {
      if (w.stopped) return
      if (w.inFlight) {
        w.pending = true
        return
      }
      w.inFlight = true
      try {
        const listing = await listLocal(path)
        if (w.stopped) return
        const sig = dirSignature(listing)
        if (sig !== w.lastSig) {
          w.lastSig = sig
          this.emit(id, listing)
        }
      } catch {
        if (!w.stopped) {
          this.emit(id, emptyLocalListing(path))
          this.stop(id)
        }
        return
      } finally {
        w.inFlight = false
      }
      if (w.pending && !w.stopped) {
        w.pending = false
        void relist()
        return
      }
      scheduleNextPoll()
    }

    const schedule = () => {
      if (w.stopped) return
      if (w.debounce) clearTimeout(w.debounce)
      w.debounce = setTimeout(() => {
        w.debounce = undefined
        void relist()
      }, DEBOUNCE_MS)
    }

    try {
      w.watcher = fsWatch(path, { persistent: false }, () => schedule())
      w.watcher.on('error', () => {
        pollIntervalMs = SAFETY_POLL_FALLBACK_MS
        schedule()
      })
      pollIntervalMs = SAFETY_POLL_WATCHED_MS
    } catch {
      /* platform/path does not support fs.watch; the poll covers it */
    }
    this.watches.set(id, w)
    scheduleNextPoll()
    return id
  }

  stop(id: string): void {
    const w = this.watches.get(id)
    if (!w) return
    w.stopped = true
    if (w.debounce) clearTimeout(w.debounce)
    if (w.poll) clearTimeout(w.poll)
    try {
      w.watcher?.close()
    } catch {
      /* ignore */
    }
    this.watches.delete(id)
  }

  stopAll(): void {
    for (const id of [...this.watches.keys()]) this.stop(id)
  }
}
