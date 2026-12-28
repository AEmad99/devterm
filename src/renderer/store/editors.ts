import { create } from 'zustand'
import type { FileContent } from '@shared/types'
import { isMarkdownName, nextMarkdownPreviewMode } from '../lib/markdown-meta'
import { getEditorView } from '../lib/editor-registry'
import { clampEditorSplitRatio, reconcileEditorSplit } from '../lib/editor-split'
import { forgetEditorScroll } from '../lib/editor-scroll'

export type EditorScope = 'local' | 'remote'
export type MarkdownPreviewMode = 'edit' | 'side' | 'preview'

export interface EditorDoc {
  /** Stable key: scope + sessionId + path. */
  id: string
  scope: EditorScope
  /** Present for remote docs; identifies the SSH session/SFTP channel. */
  sessionId?: string
  path: string
  /** Basename for the tab label. */
  name: string
  state: 'loading' | 'ready' | 'error'
  error?: string
  /** Current editor text (LF-normalized; synced debounced during typing, flushed on save/unmount). */
  content: string
  /** Last-saved text (LF-normalized). */
  savedContent: string
  /** Instant dirty flag updated synchronously before debounced content sync. */
  dirty?: boolean
  /** Original EOL style, reapplied on save. */
  eol: '\n' | '\r\n'
  mtimeMs: number
  saving: boolean
  /** Only meaningful for Markdown files; default 'edit'. */
  previewMode?: MarkdownPreviewMode
}

export interface OpenTarget {
  scope: EditorScope
  sessionId?: string
  path: string
}

/**
 * A file tiled with either the live terminal layout or a second open file.
 * `row` is side by side (file | other). `col` stacks the file above the other.
 * `ratio` is the fraction of the area given to the primary file.
 */
export interface EditorSplit {
  dir: 'row' | 'col'
  ratio: number
  primaryId: string
  other: 'terminal' | string
}

/** Opening or reopening a file shows it in the primary pane of an existing split. */
function focusSplitOn(split: EditorSplit | null, id: string): EditorSplit | null {
  if (!split) return null
  if (split.other === id) return { ...split, primaryId: id, other: split.primaryId }
  return { ...split, primaryId: id }
}

function basename(path: string): string {
  const parts = path.split(/[/\\]/).filter(Boolean)
  return parts[parts.length - 1] || path
}

function docId(t: OpenTarget): string {
  return `${t.scope}:${t.sessionId ?? ''}:${t.path}`
}

function normalize(s: string): string {
  return s.replace(/\r\n/g, '\n')
}

function read(t: OpenTarget): Promise<FileContent> {
  return t.scope === 'remote'
    ? window.devterm.sftp.readFile(t.sessionId!, t.path)
    : window.devterm.fs.readFile(t.path)
}

function write(
  doc: EditorDoc,
  content: string,
  expectedMtimeMs?: number
): Promise<{ mtimeMs: number; size: number }> {
  return doc.scope === 'remote'
    ? window.devterm.sftp.writeFile(doc.sessionId!, doc.path, content, expectedMtimeMs)
    : window.devterm.fs.writeFile(doc.path, content, expectedMtimeMs)
}

interface EditorState {
  docs: EditorDoc[]
  activeId: string | null
  /** Whether the editor area (vs the active session) currently has focus. */
  focused: boolean
  /** File tiled with the terminal layout or with another open file. */
  split: EditorSplit | null
  open: (t: OpenTarget) => void
  close: (id: string) => void
  setActive: (id: string) => void
  /** Hand focus back to the session view (e.g. a terminal tab was clicked). */
  blur: () => void
  setDirty: (id: string, dirty: boolean) => void
  setSplit: (split: EditorSplit | null) => void
  setSplitRatio: (ratio: number) => void
  setContent: (id: string, content: string) => void
  setPreviewMode: (id: string, mode: MarkdownPreviewMode) => void
  /** Cycle Edit → Side → Preview for Markdown docs; no-op otherwise. */
  cyclePreviewMode: (id: string) => void
  save: (id: string) => Promise<void>
  /** Drop any docs belonging to a session that is closing/disconnecting. */
  closeForSession: (sessionId: string) => void
}

export const useEditors = create<EditorState>((set, get) => ({
  docs: [],
  activeId: null,
  focused: false,
  split: null,

  open: (t) => {
    const id = docId(t)
    const existing = get().docs.find((d) => d.id === id)
    if (existing) {
      set((s) => ({ activeId: id, focused: true, split: focusSplitOn(s.split, id) }))
      return
    }
    const doc: EditorDoc = {
      id,
      scope: t.scope,
      sessionId: t.sessionId,
      path: t.path,
      name: basename(t.path),
      state: 'loading',
      content: '',
      savedContent: '',
      dirty: false,
      eol: '\n',
      mtimeMs: 0,
      saving: false,
      previewMode: 'edit'
    }
    set((s) => ({
      docs: [...s.docs, doc],
      activeId: id,
      focused: true,
      split: focusSplitOn(s.split, id)
    }))
    read(t)
      .then((fc) => {
        const content = normalize(fc.content)
        set((s) => ({
          docs: s.docs.map((d) =>
            d.id === id
              ? {
                  ...d,
                  state: 'ready',
                  content,
                  savedContent: content,
                  dirty: false,
                  eol: fc.eol,
                  mtimeMs: fc.mtimeMs
                }
              : d
          )
        }))
      })
      .catch((e: unknown) => {
        set((s) => ({
          docs: s.docs.map((d) =>
            d.id === id ? { ...d, state: 'error', error: String((e as Error).message || e) } : d
          )
        }))
      })
  },

  close: (id) => {
    forgetEditorScroll(id)
    set((s) => {
      const docs = s.docs.filter((d) => d.id !== id)
      let activeId = s.activeId
      let focused = s.focused
      if (s.activeId === id) {
        activeId = docs.length ? docs[docs.length - 1].id : null
        if (!docs.length) focused = false
      }
      return {
        docs,
        activeId,
        focused,
        split: reconcileEditorSplit(
          s.split,
          docs.map((d) => d.id),
          activeId
        )
      }
    })
  },

  setActive: (id) => set({ activeId: id, focused: true }),
  blur: () => set({ focused: false }),
  setSplit: (split) => set({ split }),
  setSplitRatio: (ratio) =>
    set((s) => {
      if (!s.split) return s
      const next = clampEditorSplitRatio(ratio)
      if (next === s.split.ratio) return s
      return { split: { ...s.split, ratio: next } }
    }),

  setDirty: (id, dirty) =>
    set((s) => {
      const doc = s.docs.find((d) => d.id === id)
      if (!doc || Boolean(doc.dirty) === dirty) return s
      return { docs: s.docs.map((d) => (d.id === id ? { ...d, dirty } : d)) }
    }),

  setContent: (id, content) =>
    set((s) => ({
      docs: s.docs.map((d) =>
        d.id === id ? { ...d, content, dirty: content !== d.savedContent } : d
      )
    })),

  setPreviewMode: (id, mode) =>
    set((s) => ({ docs: s.docs.map((d) => (d.id === id ? { ...d, previewMode: mode } : d)) })),

  cyclePreviewMode: (id) => {
    const doc = get().docs.find((d) => d.id === id)
    if (!doc || !isMarkdownName(doc.name)) return
    get().setPreviewMode(id, nextMarkdownPreviewMode(doc.previewMode))
  },

  save: async (id) => {
    const doc = get().docs.find((d) => d.id === id)
    if (!doc || doc.state !== 'ready' || doc.saving) return
    // Flush live CodeMirror content immediately in case the debounced sync hasn't fired yet.
    const liveView = getEditorView(id)
    const latestContent = liveView ? liveView.state.doc.toString() : doc.content
    if (latestContent === doc.savedContent) {
      if (doc.dirty) get().setDirty(id, false)
      return
    }
    set((s) => ({
      docs: s.docs.map((d) => (d.id === id ? { ...d, content: latestContent, saving: true } : d))
    }))
    const onDisk = doc.eol === '\r\n' ? latestContent.replace(/\n/g, '\r\n') : latestContent
    try {
      // Stat-based optimistic concurrency check inside the main-process writeFile handler
      // avoids re-reading the entire file contents over disk/SFTP on every Ctrl+S.
      const res = await write(doc, onDisk, doc.mtimeMs || undefined)
      set((s) => ({
        docs: s.docs.map((d) =>
          d.id === id
            ? {
                ...d,
                saving: false,
                content: latestContent,
                savedContent: latestContent,
                dirty: d.content !== latestContent,
                mtimeMs: res.mtimeMs,
                error: undefined
              }
            : d
        )
      }))
    } catch (e) {
      set((s) => ({
        docs: s.docs.map((d) =>
          d.id === id ? { ...d, saving: false, error: String((e as Error).message || e) } : d
        )
      }))
    }
  },

  closeForSession: (sessionId) =>
    set((s) => {
      for (const d of s.docs) {
        if (d.sessionId === sessionId) forgetEditorScroll(d.id)
      }
      const docs = s.docs.filter((d) => d.sessionId !== sessionId)
      if (docs.length === s.docs.length) return s
      const activeStillOpen = docs.some((d) => d.id === s.activeId)
      const activeId = activeStillOpen ? s.activeId : docs.length ? docs[docs.length - 1].id : null
      return {
        docs,
        activeId,
        focused: activeStillOpen ? s.focused : docs.length ? s.focused : false,
        split: reconcileEditorSplit(
          s.split,
          docs.map((d) => d.id),
          activeId
        )
      }
    })
}))
