import { useCallback, useEffect, useMemo, useState } from 'react'
import type { AgentHistoryDetail, AgentHistoryEntry, AgentHistorySession } from '@shared/types'
import { agentKindGlyph, agentKindLabel } from '../../lib/agent-ui'
import { formatRelativeTime, resumeHistorySession } from '../../lib/agent-history-ui'
import { formatDuration, formatTime } from '../../lib/bridge-activity'
import { toast } from '../../store/toasts'
import Button from '../common/Button'
import { IconAgent, IconEdit, IconLocal, IconRemote, IconRefresh, IconTrash } from '../common/Icons'

type SurfaceFilter = 'all' | 'local' | 'remote'
type EntryFilter = 'all' | 'messages' | 'tools' | 'notes'

const ENTRY_LABEL: Record<AgentHistoryEntry['kind'], string> = {
  user_prompt: 'You',
  assistant_message: 'Agent',
  tool_call: 'Tool',
  approval: 'Approval',
  summary: 'Summary',
  output_excerpt: 'Output',
  system: 'System'
}

function matchesEntryFilter(entry: AgentHistoryEntry, filter: EntryFilter): boolean {
  if (filter === 'all') return true
  if (filter === 'messages') {
    return entry.kind === 'user_prompt' || entry.kind === 'assistant_message'
  }
  if (filter === 'tools') {
    return entry.kind === 'tool_call' || entry.kind === 'approval'
  }
  return entry.kind === 'summary' || entry.kind === 'output_excerpt' || entry.kind === 'system'
}

/**
 * Left side-rail panel listing saved AI agent sessions across all 10 agents.
 * Supports:
 *   - searching and filtering by surface (All / Local / Remote),
 *   - opening any session to inspect its merged transcript + MCP tool calls,
 *   - inspecting the exact continuity brief injected into the agent on resume,
 *   - resuming directly in a local or remote terminal pane,
 *   - renaming and deleting saved sessions.
 */
export default function AgentHistoryPanel({
  selectedId,
  onSelectId
}: {
  selectedId: string | null
  onSelectId: (id: string | null) => void
}) {
  const [sessions, setSessions] = useState<AgentHistorySession[]>([])
  const [loading, setLoading] = useState(true)
  const [query, setQuery] = useState('')
  const [surface, setSurface] = useState<SurfaceFilter>('all')
  const [detail, setDetail] = useState<AgentHistoryDetail | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [entryFilter, setEntryFilter] = useState<EntryFilter>('all')
  const [showBrief, setShowBrief] = useState(false)
  const [editing, setEditing] = useState<{ id: string; title: string } | null>(null)
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [deleteNative, setDeleteNative] = useState(false)
  const [resumingId, setResumingId] = useState<string | null>(null)

  const refreshList = useCallback(async () => {
    try {
      const list = await window.devterm.agentHistory.list({
        query: query.trim() || undefined,
        sessionKind: surface === 'all' ? undefined : surface
      })
      setSessions(list)
    } catch {
      /* ignore transient IPC error */
    } finally {
      setLoading(false)
    }
  }, [query, surface])

  const refreshDetail = useCallback(async (id: string) => {
    setDetailLoading(true)
    try {
      const next = await window.devterm.agentHistory.get(id)
      setDetail(next)
    } finally {
      setDetailLoading(false)
    }
  }, [])

  useEffect(() => {
    void refreshList()
  }, [refreshList])

  useEffect(() => {
    if (!selectedId) {
      setDetail(null)
      return
    }
    void refreshDetail(selectedId)
  }, [selectedId, refreshDetail])

  useEffect(() => {
    return window.devterm.agentHistory.onChanged(() => {
      void refreshList()
      if (selectedId) void refreshDetail(selectedId)
    })
  }, [refreshList, refreshDetail, selectedId])

  const visibleEntries = useMemo(() => {
    if (!detail) return []
    return detail.entries.filter((e) => matchesEntryFilter(e, entryFilter))
  }, [detail, entryFilter])

  const handleResume = async (entry: AgentHistorySession) => {
    setResumingId(entry.id)
    try {
      const ok = await resumeHistorySession(entry)
      if (ok) toast(`Resuming "${entry.title}"`, 'ok')
    } catch (err) {
      toast(`Failed to resume: ${(err as Error).message}`, 'err')
    } finally {
      setResumingId(null)
    }
  }

  const handleSaveRename = async () => {
    if (!editing) return
    const clean = editing.title.trim()
    if (!clean) return
    const updated = await window.devterm.agentHistory.rename(editing.id, clean)
    setEditing(null)
    if (updated) {
      toast('Session renamed', 'ok')
      void refreshList()
      if (selectedId === updated.id) void refreshDetail(updated.id)
    }
  }

  const handleDelete = async (id: string) => {
    const ok = await window.devterm.agentHistory.delete(id, { deleteNative })
    setConfirmDeleteId(null)
    setDeleteNative(false)
    if (ok) {
      toast('Session deleted', 'ok')
      if (selectedId === id) onSelectId(null)
      void refreshList()
    }
  }

  if (selectedId && detail) {
    const s = detail.session
    const isEditingThis = editing?.id === s.id
    const isDeletingThis = confirmDeleteId === s.id
    return (
      <div className="manager agent-history-panel">
        <div className="ah-detail-head">
          <button
            type="button"
            className="ghost small ah-back-btn"
            onClick={() => {
              onSelectId(null)
              setConfirmDeleteId(null)
              setEditing(null)
            }}
          >
            ← Sessions
          </button>
          <span className="spacer" />
          <Button
            variant="primary"
            size="sm"
            busy={resumingId === s.id}
            onClick={() => void handleResume(s)}
          >
            Resume
          </Button>
          <button
            type="button"
            className="icon-btn"
            title="Rename session"
            onClick={() => setEditing({ id: s.id, title: s.title })}
          >
            <IconEdit size={13} />
          </button>
          <button
            type="button"
            className="icon-btn danger"
            title="Delete session"
            onClick={() => {
              setConfirmDeleteId(isDeletingThis ? null : s.id)
              setDeleteNative(false)
            }}
          >
            <IconTrash size={13} />
          </button>
        </div>

        <div className="ah-meta-card">
          {isEditingThis ? (
            <form
              className="ah-rename-form"
              onSubmit={(e) => {
                e.preventDefault()
                void handleSaveRename()
              }}
            >
              <input
                autoFocus
                className="text-input"
                value={editing.title}
                onChange={(e) => setEditing({ id: s.id, title: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') setEditing(null)
                }}
              />
              <Button type="submit" variant="primary" size="sm">
                Save
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={() => setEditing(null)}>
                Cancel
              </Button>
            </form>
          ) : (
            <div className="ah-meta-title">
              <span className="ah-kind-chip" title={agentKindLabel(s.kind)}>
                {agentKindGlyph(s.kind)}
              </span>
              <span className="ah-title-text">{s.title}</span>
              {s.active && <span className="ah-badge is-live">Live</span>}
            </div>
          )}

          <div className="ah-meta-sub">
            <span className="ah-meta-item">
              {s.sessionKind === 'local' ? <IconLocal size={12} /> : <IconRemote size={12} />}
              {s.hostLabel}
            </span>
            {s.cwd && <span className="ah-meta-item ah-mono">{s.cwd}</span>}
            <span className="ah-meta-item">{formatRelativeTime(s.updatedAt)}</span>
            <span className="ah-meta-item">{detail.entries.length} entries</span>
          </div>

          <div className="ah-memory-line">
            <span className={`ah-memory-pill${s.hasNativeTranscript || detail.continuityBrief ? ' is-ok' : ''}`}>
              {s.hasNativeTranscript
                ? 'Native transcript + brief'
                : detail.continuityBrief
                  ? 'Continuity brief ready'
                  : 'Recording active'}
            </span>
            {detail.continuityBrief && (
              <button
                type="button"
                className="ghost small"
                onClick={() => setShowBrief((v) => !v)}
              >
                {showBrief ? 'Hide memory brief' : 'View memory brief'}
              </button>
            )}
          </div>

          {showBrief && detail.continuityBrief && (
            <pre className="ah-brief-preview">{detail.continuityBrief}</pre>
          )}

          {isDeletingThis && (
            <div className="ah-delete-bar">
              <span>Delete this saved session?</span>
              {s.hasNativeTranscript && (
                <label className="ah-delete-opt">
                  <input
                    type="checkbox"
                    checked={deleteNative}
                    onChange={(e) => setDeleteNative(e.target.checked)}
                  />
                  Also delete native transcript
                </label>
              )}
              <div className="ah-delete-actions">
                <Button variant="ghost" size="sm" onClick={() => setConfirmDeleteId(null)}>
                  Cancel
                </Button>
                <Button variant="danger" size="sm" onClick={() => void handleDelete(s.id)}>
                  Delete
                </Button>
              </div>
            </div>
          )}
        </div>

        <div className="ah-entry-filters" role="tablist">
          {(['all', 'messages', 'tools', 'notes'] as const).map((f) => (
            <button
              key={f}
              type="button"
              role="tab"
              aria-selected={entryFilter === f}
              className={`chip${entryFilter === f ? ' active' : ''}`}
              onClick={() => setEntryFilter(f)}
            >
              {f}
            </button>
          ))}
        </div>

        <div className="ah-transcript">
          {detailLoading && detail.entries.length === 0 ? (
            <div className="ah-empty">Loading transcript…</div>
          ) : visibleEntries.length === 0 ? (
            <div className="ah-empty">
              No {entryFilter === 'all' ? 'saved' : entryFilter} entries yet.
            </div>
          ) : (
            <ul className="ah-entry-list">
              {visibleEntries.map((e) => (
                <li
                  key={e.id}
                  className={`ah-entry kind-${e.kind}${e.ok === false ? ' is-error' : ''}`}
                >
                  <div className="ah-entry-head">
                    <span className="ah-entry-role">{e.tool ? e.tool : ENTRY_LABEL[e.kind]}</span>
                    {e.source === 'native' && <span className="ah-entry-src">native</span>}
                    {e.ok === false && <span className="ah-entry-err">failed</span>}
                    {e.durationMs != null && (
                      <span className="ah-entry-dur">{formatDuration(e.durationMs)}</span>
                    )}
                    <span className="ah-entry-ts">{formatTime(e.ts)}</span>
                  </div>
                  <pre className="ah-entry-text">{e.text}</pre>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="manager agent-history-panel">
      <div className="manager-head">
        <h2>Agent History</h2>
        <span className="spacer" />
        <button
          type="button"
          className="icon-btn"
          title="Refresh sessions"
          aria-label="Refresh sessions"
          onClick={() => void refreshList()}
        >
          <IconRefresh size={14} />
        </button>
      </div>

      <input
        className="manager-filter"
        placeholder="Search prompts, folders, hosts, tools…"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />

      <div className="ah-surface-tabs" role="tablist" aria-label="Session surface">
        {(['all', 'local', 'remote'] as const).map((tab) => (
          <button
            key={tab}
            type="button"
            role="tab"
            aria-selected={surface === tab}
            className={`chip${surface === tab ? ' active' : ''}`}
            onClick={() => setSurface(tab)}
          >
            {tab}
          </button>
        ))}
      </div>

      <div className="ah-list-scroll">
        {loading ? (
          <div className="ah-empty">Loading saved sessions…</div>
        ) : sessions.length === 0 ? (
          <div className="ah-empty">
            <IconAgent size={20} />
            <div>No saved agent sessions yet.</div>
            <div className="ah-empty-hint">
              Start an agent in any terminal pane and DevTerm will record prompts, tool activity,
              and continuity notes here so you can verify memory and resume later.
            </div>
          </div>
        ) : (
          <ul className="ah-session-list">
            {sessions.map((s) => (
              <li
                key={s.id}
                className={`ah-session-row${s.active ? ' is-live' : ''}`}
                onClick={() => {
                  setEntryFilter('all')
                  setShowBrief(false)
                  setConfirmDeleteId(null)
                  onSelectId(s.id)
                }}
              >
                <div className="ah-session-main">
                  <div className="ah-session-title">
                    <span className="ah-kind-chip" title={agentKindLabel(s.kind)}>
                      {agentKindGlyph(s.kind)}
                    </span>
                    <span className="ah-title-text">{s.title}</span>
                    {s.active && <span className="ah-badge is-live">Live</span>}
                  </div>
                  <div className="ah-session-meta">
                    <span>{s.sessionKind === 'local' ? 'local' : s.hostLabel}</span>
                    <span>·</span>
                    <span>{formatRelativeTime(s.updatedAt)}</span>
                    <span>·</span>
                    <span>{s.entryCount}</span>
                    {s.hasNativeTranscript && (
                      <>
                        <span>·</span>
                        <span className="ah-mem-tag" title="Native Pi/DevTerm transcript saved">
                          transcript
                        </span>
                      </>
                    )}
                  </div>
                  {s.preview && <div className="ah-session-preview">{s.preview}</div>}
                </div>
                <div
                  className="ah-session-actions"
                  onClick={(e) => e.stopPropagation()}
                >
                  <Button
                    variant="ghost"
                    size="sm"
                    busy={resumingId === s.id}
                    onClick={() => void handleResume(s)}
                    title="Resume this session in a terminal pane"
                  >
                    Resume
                  </Button>
                  <button
                    type="button"
                    className="icon-btn danger"
                    title="Delete saved session"
                    aria-label="Delete saved session"
                    onClick={() => {
                      setConfirmDeleteId(s.id)
                      onSelectId(s.id)
                    }}
                  >
                    <IconTrash size={13} />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
