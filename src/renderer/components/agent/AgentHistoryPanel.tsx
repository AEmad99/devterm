import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  AgentExecutionMode,
  AgentHistoryDetail,
  AgentHistoryEntry,
  AgentHistorySession
} from '@shared/types'
import { useSessions, type Session } from '../../store/sessions'
import { agentKindGlyph, agentKindLabel } from '../../lib/agent-ui'
import { formatRelativeTime, resumeHistorySession } from '../../lib/agent-history-ui'
import { formatDuration, formatTime } from '../../lib/bridge-activity'
import { toast } from '../../store/toasts'
import Button from '../common/Button'
import {
  IconAgent,
  IconEdit,
  IconLocal,
  IconRemote,
  IconRefresh,
  IconTrash
} from '../common/Icons'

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

function findMatchingLiveRemote(
  liveSessions: Session[],
  entry?: AgentHistorySession
): Session | undefined {
  const remotes = liveSessions.filter((s) => s.kind === 'remote' && !s.closed && s.context)
  if (remotes.length === 0) return undefined
  if (!entry) return remotes[0]
  return (
    remotes.find((s) => entry.lastLiveSessionId && s.id === entry.lastLiveSessionId) ??
    remotes.find((s) => entry.connectionId && s.connectionId === entry.connectionId) ??
    remotes.find(
      (s) =>
        s.context?.hostname === entry.hostLabel ||
        s.title === entry.hostLabel ||
        entry.hostLabel.endsWith(`@${s.context?.hostname ?? ''}`)
    ) ??
    remotes[0]
  )
}

/**
 * Left side-rail panel listing saved AI agent sessions across DevTerm, local
 * external CLI homes (~/.claude, ~/.codex, ~/.pi), and connected remote hosts.
 */
export default function AgentHistoryPanel({
  selectedId,
  onSelectId
}: {
  selectedId: string | null
  onSelectId: (id: string | null) => void
}) {
  const liveSessions = useSessions((s) => s.sessions)
  const activeSessionId = useSessions((s) => s.activeId)

  const [sessions, setSessions] = useState<AgentHistorySession[]>([])
  const [hostFilter, setHostFilter] = useState<string>('')
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [scanningRemote, setScanningRemote] = useState(false)
  const [query, setQuery] = useState('')
  const [surface, setSurface] = useState<SurfaceFilter>('all')
  const [detail, setDetail] = useState<AgentHistoryDetail | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [hydratingRemote, setHydratingRemote] = useState(false)
  const [entryFilter, setEntryFilter] = useState<EntryFilter>('all')
  const [showBrief, setShowBrief] = useState(false)
  const [editing, setEditing] = useState<{ id: string; title: string } | null>(null)
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [deleteNative, setDeleteNative] = useState(false)
  const [resumingId, setResumingId] = useState<string | null>(null)
  const autoScannedRef = useRef<Set<string>>(new Set())

  const connectedRemotes = useMemo(
    () => liveSessions.filter((s) => s.kind === 'remote' && !s.closed && s.context),
    [liveSessions]
  )

  const activeTerminal = useMemo(() => {
    const active = liveSessions.find(
      (s) => s.id === activeSessionId && !s.closed && s.kind !== 'browser'
    )
    return active ?? liveSessions.find((s) => !s.closed && s.kind !== 'browser')
  }, [liveSessions, activeSessionId])

  const hostOptions = useMemo(() => {
    const seen = new Set<string>()
    for (const s of sessions) {
      if (s.hostLabel) seen.add(s.hostLabel)
    }
    return [...seen].sort((a, b) => (a === 'local' ? -1 : b === 'local' ? 1 : a.localeCompare(b)))
  }, [sessions])

  const filteredSessions = useMemo(() => {
    if (!hostFilter) return sessions
    return sessions.filter((s) => s.hostLabel === hostFilter)
  }, [sessions, hostFilter])

  const refreshList = useCallback(async () => {
    try {
      const list = await window.devterm.agentHistory.list({
        query: query.trim() || undefined,
        sessionKind: surface === 'all' ? undefined : surface
      })
      setSessions(list)
      setLoadError(null)
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }, [query, surface])

  const scanRemoteHost = useCallback(
    async (sshSessionId: string, silent = false) => {
      setScanningRemote(true)
      try {
        const res = await window.devterm.agentHistory.scanRemote(sshSessionId)
        if (res.error) {
          if (!silent) toast(`Remote scan: ${res.error}`, 'err')
        } else if (!silent) {
          toast(
            res.sessions.length > 0
              ? `Found ${res.sessions.length} session${res.sessions.length === 1 ? '' : 's'} on remote host`
              : 'No external CLI sessions found on remote host',
            'info'
          )
        }
        await refreshList()
      } catch (err) {
        if (!silent) {
          toast(`Remote scan failed: ${(err as Error).message}`, 'err')
        }
      } finally {
        setScanningRemote(false)
      }
    },
    [refreshList]
  )

  const scanAllRemotes = useCallback(async () => {
    if (connectedRemotes.length === 0) return
    if (connectedRemotes.length === 1) {
      await scanRemoteHost(connectedRemotes[0].id, false)
      return
    }
    setScanningRemote(true)
    try {
      let total = 0
      for (const r of connectedRemotes) {
        const res = await window.devterm.agentHistory.scanRemote(r.id)
        total += res.sessions.length
      }
      await refreshList()
      toast(
        total > 0
          ? `Found ${total} session${total === 1 ? '' : 's'} across ${connectedRemotes.length} remote hosts`
          : `No external CLI sessions found across ${connectedRemotes.length} remote hosts`,
        'info'
      )
    } catch (err) {
      toast(`Remote scan failed: ${(err as Error).message}`, 'err')
    } finally {
      setScanningRemote(false)
    }
  }, [connectedRemotes, scanRemoteHost, refreshList])

  const refreshDetail = useCallback(
    async (id: string, autoHydrate = true) => {
      setDetailLoading(true)
      try {
        let next = await window.devterm.agentHistory.get(id)
        if (
          autoHydrate &&
          next &&
          next.session.origin === 'remote-host' &&
          next.session.remoteTranscriptPath &&
          next.entries.length === 0
        ) {
          const matchRemote = findMatchingLiveRemote(
            useSessions.getState().sessions,
            next.session
          )
          if (matchRemote) {
            setHydratingRemote(true)
            try {
              const hydrated = await window.devterm.agentHistory.fetchRemote(id, matchRemote.id)
              if (hydrated) next = hydrated
            } catch {
              /* keep summary metadata even if remote fetch fails */
            } finally {
              setHydratingRemote(false)
            }
          }
        }
        setDetail(next)
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : String(err))
      } finally {
        setDetailLoading(false)
      }
    },
    []
  )

  useEffect(() => {
    void refreshList()
  }, [refreshList])

  // Auto-scan every connected remote SSH host once per connection so sessions
  // across all active hosts are indexed for browsing and cross-host context.
  useEffect(() => {
    const toScan = connectedRemotes.filter((r) => !autoScannedRef.current.has(r.id))
    if (toScan.length === 0) return
    for (const r of toScan) autoScannedRef.current.add(r.id)
    void (async () => {
      for (const r of toScan) {
        await scanRemoteHost(r.id, true)
      }
    })()
  }, [connectedRemotes, scanRemoteHost])

  useEffect(() => {
    if (!selectedId) {
      setDetail(null)
      return
    }
    void refreshDetail(selectedId, true)
  }, [selectedId, refreshDetail])

  useEffect(() => {
    return window.devterm.agentHistory.onChanged(() => {
      void refreshList()
      if (selectedId) void refreshDetail(selectedId, false)
    })
  }, [refreshList, refreshDetail, selectedId])

  const visibleEntries = useMemo(() => {
    if (!detail) return []
    return detail.entries.filter((e) => matchesEntryFilter(e, entryFilter))
  }, [detail, entryFilter])

  const handleResume = async (
    entry: AgentHistorySession,
    opts?: { executionMode?: AgentExecutionMode; targetSessionId?: string }
  ) => {
    setResumingId(entry.id)
    try {
      const ok = await resumeHistorySession(entry, opts)
      if (ok) {
        toast(
          opts?.executionMode === 'remote-native'
            ? `Continuing "${entry.title}" on remote host`
            : opts?.targetSessionId
              ? `Continuing "${entry.title}" in current pane`
              : `Continuing "${entry.title}"`,
          'ok'
        )
      }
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
      if (selectedId === updated.id) void refreshDetail(updated.id, false)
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

  if (selectedId && !detail) {
    return (
      <div className="manager agent-history-panel">
        <div className="ah-detail-head">
          <button
            type="button"
            className="ghost small ah-back-btn"
            onClick={() => onSelectId(null)}
          >
            ← Sessions
          </button>
        </div>
        <div className="ah-empty">
          {detailLoading ? 'Loading session details…' : 'Saved session not found.'}
        </div>
      </div>
    )
  }

  if (selectedId && detail) {
    const s = detail.session
    const isEditingThis = editing?.id === s.id
    const isDeletingThis = confirmDeleteId === s.id
    const isRemoteHostOrigin = s.origin === 'remote-host'
    const canResumeOnHost = isRemoteHostOrigin && s.kind !== 'devterm'
    const matchingRemote = isRemoteHostOrigin
      ? findMatchingLiveRemote(liveSessions, s)
      : undefined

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
              {s.origin === 'remote-host' && <span className="ah-badge is-origin">on host</span>}
              {s.origin === 'local-native' && <span className="ah-badge is-origin">local cli</span>}
            </div>
          )}

          <div className="ah-detail-actions">
            <Button
              variant="primary"
              size="sm"
              busy={resumingId === s.id}
              onClick={() => void handleResume(s)}
            >
              Continue
            </Button>
            {activeTerminal && (
              <Button
                variant="ghost"
                size="sm"
                busy={resumingId === s.id}
                title={`Continue this conversation inside the active pane (${activeTerminal.title})`}
                onClick={() => void handleResume(s, { targetSessionId: activeTerminal.id })}
              >
                Continue here
              </Button>
            )}
            {canResumeOnHost && (
              <Button
                variant="ghost"
                size="sm"
                busy={resumingId === s.id}
                title="Run this CLI natively on the remote host to continue its original transcript"
                onClick={() => void handleResume(s, { executionMode: 'remote-native' })}
              >
                On host
              </Button>
            )}
          </div>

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
            <span
              className={`ah-memory-pill${s.hasNativeTranscript || detail.continuityBrief ? ' is-ok' : ''}`}
            >
              {hydratingRemote
                ? 'Fetching remote transcript…'
                : s.origin === 'remote-host' && detail.entries.length === 0
                  ? 'Remote host transcript (unfetched)'
                  : s.hasNativeTranscript
                    ? 'Native transcript + brief'
                    : detail.continuityBrief
                      ? 'Continuity brief ready'
                      : 'Recording active'}
            </span>
            {isRemoteHostOrigin && matchingRemote && (
              <button
                type="button"
                className="ghost small"
                disabled={hydratingRemote}
                onClick={() => void refreshDetail(s.id, true)}
              >
                {detail.entries.length > 0 ? 'Refresh from host' : 'Fetch transcript'}
              </button>
            )}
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
              {s.hasNativeTranscript && s.origin !== 'remote-host' && (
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
          {(detailLoading || hydratingRemote) && detail.entries.length === 0 ? (
            <div className="ah-empty">
              {hydratingRemote ? 'Fetching transcript from remote host…' : 'Loading transcript…'}
            </div>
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
        <div className="ah-head-actions">
          {connectedRemotes.length > 0 && (
            <Button
              variant="ghost"
              size="sm"
              busy={scanningRemote}
              title={
                connectedRemotes.length === 1
                  ? `Discover existing CLI sessions on ${connectedRemotes[0].context?.hostname || connectedRemotes[0].title}`
                  : `Discover existing CLI sessions across ${connectedRemotes.length} connected SSH hosts`
              }
              onClick={() => void scanAllRemotes()}
            >
              {connectedRemotes.length > 1 ? 'Scan remotes' : 'Scan remote'}
            </Button>
          )}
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
      </div>

      {loadError && <div className="ah-error-banner">Could not load history: {loadError}</div>}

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
            onClick={() => {
              setSurface(tab)
              setHostFilter('')
            }}
          >
            {tab}
          </button>
        ))}
      </div>

      {hostOptions.length > 1 && (
        <select
          className="ah-host-select"
          aria-label="Filter by host"
          value={hostFilter}
          onChange={(e) => setHostFilter(e.target.value)}
        >
          <option value="">All hosts ({hostOptions.length})</option>
          {hostOptions.map((h) => (
            <option key={h} value={h}>
              {h}
            </option>
          ))}
        </select>
      )}

      <div className="ah-list-scroll">
        {loading ? (
          <div className="ah-empty">Loading saved sessions…</div>
        ) : filteredSessions.length === 0 ? (
          <div className="ah-empty">
            <IconAgent size={20} />
            <div>No saved agent sessions yet.</div>
            <div className="ah-empty-hint">
              Start an agent in any terminal pane (or click Scan remote while connected via SSH) to
              browse, inspect, and continue sessions here.
            </div>
          </div>
        ) : (
          <ul className="ah-session-list">
            {filteredSessions.map((s) => (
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
                    {s.origin === 'remote-host' && (
                      <span className="ah-badge is-origin">on host</span>
                    )}
                    {s.origin === 'local-native' && (
                      <span className="ah-badge is-origin">local cli</span>
                    )}
                  </div>
                  {s.preview && <div className="ah-session-preview">{s.preview}</div>}
                </div>
                <div className="ah-session-foot">
                  <div className="ah-session-meta">
                    <span>{s.sessionKind === 'local' ? 'local' : s.hostLabel}</span>
                    <span>·</span>
                    <span>{formatRelativeTime(s.updatedAt)}</span>
                    <span>·</span>
                    <span>{s.entryCount}</span>
                    {s.hasNativeTranscript && (
                      <>
                        <span>·</span>
                        <span className="ah-mem-tag" title="Native CLI transcript available">
                          transcript
                        </span>
                      </>
                    )}
                  </div>
                  <div className="ah-session-actions" onClick={(e) => e.stopPropagation()}>
                    <Button
                      variant="ghost"
                      size="sm"
                      busy={resumingId === s.id}
                      onClick={() => void handleResume(s)}
                      title="Continue this conversation in an agent pane"
                    >
                      Continue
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
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
