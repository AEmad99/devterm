import { lazy, memo, Suspense, useEffect, useRef, useState } from 'react'
import type { AgentKind } from '@shared/types'
import { jumpLabel, listJumpHops } from '@shared/ssh-jump'
import { useSessions, type Session } from '../../store/sessions'
import { useSettings } from '../../store/settings'
import TerminalView from './TerminalView'
import Splitter from '../common/Splitter'
import ModalShell from '../common/ModalShell'
import { AGENT_BRIDGE_POLICY } from '../../lib/agent-ui'
import { onPortForwardPanelRequest } from '../../lib/preview'
import { useBridgeActivity } from '../../lib/bridge-activity'
import { IconFolder, IconPorts, IconSplit, IconTerminals } from '../common/Icons'

const SftpBrowser = lazy(() => import('../files/SftpBrowser'))
const AgentPane = lazy(() => import('../agent/AgentPane'))
const AgentActivityPanel = lazy(() => import('../agent/AgentActivityPanel'))
const PortForwardPanel = lazy(() => import('./PortForwardPanel'))

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n))
const MIN_SHELL_WIDTH = 340
const MIN_AGENT_WIDTH = 320
const MAX_AGENT_WIDTH = 1200
const MIN_FILES_WIDTH = 360
const MAX_FILES_WIDTH = 1100
const SPLITTER_WIDTH = 4

function RestoreAuthModal({ session, onClose }: { session: Session; onClose: () => void }) {
  const profile = session.restoreProfile
  const [password, setPassword] = useState('')
  const [passphrase, setPassphrase] = useState('')
  const [jumpPassword, setJumpPassword] = useState('')
  const [jumpPassphrase, setJumpPassphrase] = useState('')
  if (!profile) return null

  const submit = () => {
    useSessions.getState().setDeferredCredentials(session.id, {
      password,
      passphrase,
      jumpPassword,
      jumpPassphrase
    })
    onClose()
    void useSessions.getState().connectDeferred(session.id)
  }

  return (
    <ModalShell
      open
      onClose={onClose}
      title={`Authenticate ${profile.username}@${profile.host}`}
      size={profile.jump ? 'lg' : 'sm'}
      footer={
        <>
          <button type="button" className="ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="primary" onClick={submit}>
            Authenticate &amp; connect
          </button>
        </>
      }
    >
      <p className="modal-hint">
        The original credential was not available after restart. It will stay in memory for this
        session and is not written to the restore snapshot.
      </p>
      <label>
        SSH password
        <input
          type="password"
          autoFocus={!profile.privateKeyPath}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
      </label>
      {profile.privateKeyPath && (
        <label>
          Key passphrase
          <input
            type="password"
            autoFocus
            value={passphrase}
            onChange={(e) => setPassphrase(e.target.value)}
          />
          <span className="modal-hint">{profile.privateKeyPath}</span>
        </label>
      )}
      {listJumpHops(profile.jump).length > 0 && (
        <div className="jump">
          <strong>Jump host: {jumpLabel(profile.jump)}</strong>
          <label>
            Jump password
            <input
              type="password"
              value={jumpPassword}
              onChange={(e) => setJumpPassword(e.target.value)}
            />
          </label>
          {listJumpHops(profile.jump)[0]?.privateKeyPath && (
            <label>
              Jump key passphrase
              <input
                type="password"
                value={jumpPassphrase}
                onChange={(e) => setJumpPassphrase(e.target.value)}
              />
              <span className="modal-hint">{listJumpHops(profile.jump)[0]?.privateKeyPath}</span>
            </label>
          )}
        </div>
      )}
    </ModalShell>
  )
}

function fitAgentWidth(width: number, totalWidth: number): number {
  if (totalWidth <= 0) return clamp(width, MIN_AGENT_WIDTH, MAX_AGENT_WIDTH)
  const max = Math.min(
    MAX_AGENT_WIDTH,
    Math.max(180, totalWidth - MIN_SHELL_WIDTH - SPLITTER_WIDTH)
  )
  const min = Math.min(MIN_AGENT_WIDTH, max)
  return clamp(width, min, max)
}

function fitFilesWidth(width: number, totalWidth: number): number {
  if (totalWidth <= 0) return clamp(width, MIN_FILES_WIDTH, MAX_FILES_WIDTH)
  const max = Math.min(
    MAX_FILES_WIDTH,
    Math.max(MIN_FILES_WIDTH, totalWidth - MIN_SHELL_WIDTH - SPLITTER_WIDTH)
  )
  const min = Math.min(MIN_FILES_WIDTH, max)
  return clamp(width, min, max)
}

function formatAgentTabTask(tool: string | undefined, detail: string | undefined): string {
  const d = (detail ?? '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!tool) return d
  if (!d) return tool
  const commandEq = d.match(/(?:^|\s)command=([\s\S]+)$/)
  if (commandEq) {
    const cmd = commandEq[1].replace(/\s+\w[\w]*=\S+\s*$/, '').trim()
    return `${tool}: ${cmd}`
  }
  const pathEq = d.match(/(?:^|\s)path=(\S+)/)
  if (pathEq) return `${tool}: ${pathEq[1]}`
  const firstKv = d.match(/^([a-zA-Z_][\w]*)=(.*)$/)
  if (firstKv) return `${tool}: ${firstKv[2]}`
  return `${tool}: ${d}`
}

/**
 * A remote session: shell or SFTP browser, with an optional agent session in
 * one of three UI modes — docked side column, floating OS window, or hidden
 * (process keeps running). The terminal header is the launch surface
 * (Open Agent); hide / float / stop place an already-running agent.
 */
function RemoteSessionView({ session, hibernated }: { session: Session; hibernated?: boolean }) {
  const [view, setView] = useState<'terminal' | 'files' | 'ports'>('terminal')
  const [authPromptOpen, setAuthPromptOpen] = useState(false)
  const [filesOpened, setFilesOpened] = useState(false)
  const [portsOpened, setPortsOpened] = useState(false)
  // Prefer store-backed kind once the agent is running so float/hide round-trips
  // keep the same backend.
  const [agentKind, setAgentKind] = useState<AgentKind>(
    () => session.agentKind ?? useSettings.getState().agentKind
  )
  const agentUiMode = session.agentUiMode
  const agentAlive = !!agentUiMode
  const agentDocked = agentUiMode === 'docked'
  const [agentWidth, setAgentWidth] = useState(480)
  const [filesSideOpen, setFilesSideOpen] = useState(false)
  const [filesWidth, setFilesWidth] = useState(640)
  const splitRef = useRef<HTMLDivElement>(null)
  const filesSplitRef = useRef<HTMLDivElement>(null)
  const sftpSidePane = useSettings((s) => s.sftpSidePane)
  const setSftpSidePane = useSettings((s) => s.setSftpSidePane)
  const cancelSshReconnect = useSessions((s) => s.cancelSshReconnect)
  const setAgentTask = useSessions((s) => s.setAgentTask)
  const agentActivityCollapsed = useSettings((s) => s.agentActivityCollapsed)
  const setAgentActivityCollapsed = useSettings((s) => s.setAgentActivityCollapsed)
  const status = session.status
  const showReconnectBanner =
    status?.startsWith('reconnecting…') ||
    status === 'reconnect cancelled' ||
    status?.startsWith('reconnect failed')
  const retrySshReconnect = useSessions((s) => s.retrySshReconnect)

  useEffect(
    () =>
      onPortForwardPanelRequest((id) => {
        if (id !== session.id) return
        setView('ports')
        setPortsOpened(true)
      }),
    [session.id]
  )

  // Sync the kind picker from store when another surface (float window) sets it.
  useEffect(() => {
    if (session.agentKind) setAgentKind(session.agentKind)
  }, [session.agentKind])

  // Keep tab task labels fresh even when the agent pane is hidden/floating.
  const { entries } = useBridgeActivity(session.id, agentAlive)
  useEffect(() => {
    if (!agentAlive) return
    const latest = entries[entries.length - 1]
    if (!latest) return
    if (latest.kind === 'tool_call') {
      setAgentTask(session.id, formatAgentTabTask(latest.tool, latest.detail), agentKind)
    } else if (latest.kind === 'approval_request') {
      setAgentTask(session.id, 'awaiting approval', agentKind)
    } else if (latest.kind === 'approval_outcome') {
      setAgentTask(session.id, latest.ok ? 'approval granted' : 'approval denied', agentKind)
    }
  }, [entries, agentAlive, session.id, agentKind, setAgentTask])

  useEffect(() => {
    if (!agentDocked) return
    const el = splitRef.current
    if (!el) return
    const fit = () => setAgentWidth((w) => fitAgentWidth(w, el.clientWidth))
    fit()
    const ro = new ResizeObserver(fit)
    ro.observe(el)
    return () => ro.disconnect()
  }, [agentDocked])

  useEffect(() => {
    if (!filesSideOpen) return
    const el = filesSplitRef.current
    if (!el) return
    const fit = () => setFilesWidth((w) => fitFilesWidth(w, el.clientWidth))
    fit()
    const ro = new ResizeObserver(fit)
    ro.observe(el)
    return () => ro.disconnect()
  }, [filesSideOpen])

  if (session.deferredRemote) {
    const connectionFailed = session.closed || session.status?.startsWith('failed:')
    return (
      <div className="remote-view deferred-remote-view">
        <div className="deferred-remote-card">
          <div className="deferred-remote-title">{session.title}</div>
          <div className="deferred-remote-status">
            {session.needsAuth
              ? 'Authentication required'
              : (session.status ?? 'waiting for focus')}
          </div>
          <button
            className="ghost small"
            onClick={() => {
              if (session.needsAuth) setAuthPromptOpen(true)
              else void useSessions.getState().connectDeferred(session.id)
            }}
          >
            {session.needsAuth
              ? 'Enter credentials'
              : connectionFailed
                ? 'Retry connection'
                : 'Connect now'}
          </button>
        </div>
        {authPromptOpen && (
          <RestoreAuthModal session={session} onClose={() => setAuthPromptOpen(false)} />
        )}
      </div>
    )
  }

  return (
    <div className="remote-view">
      {showReconnectBanner && (
        <div
          className={`reconnect-banner ${
            status?.startsWith('reconnect failed') ? 'is-failed' : ''
          }`}
        >
          <span className="reconnect-banner-text">{status}</span>
          {status?.startsWith('reconnecting…') && (
            <button
              className="ghost small"
              onClick={() => cancelSshReconnect(session.id)}
              title="Stop trying to reconnect"
            >
              Cancel
            </button>
          )}
          {status?.startsWith('reconnect failed') && (
            <button
              className="ghost small"
              onClick={() => retrySshReconnect(session.id)}
              title="Try this host again on the same tab"
            >
              Retry
            </button>
          )}
        </div>
      )}
      <div className="view-toggle" role="toolbar" aria-label="Remote session views">
        <button
          className={view === 'terminal' ? 'active' : ''}
          title="Terminal"
          aria-label="Terminal"
          aria-pressed={view === 'terminal'}
          onClick={() => setView('terminal')}
        >
          <IconTerminals size={14} />
          Terminal
        </button>
        <button
          className={
            (!sftpSidePane && view === 'files') || (sftpSidePane && filesSideOpen) ? 'active' : ''
          }
          title="Files (SFTP)"
          aria-label="Files (SFTP)"
          aria-pressed={(!sftpSidePane && view === 'files') || (sftpSidePane && filesSideOpen)}
          onClick={() => {
            if (sftpSidePane) {
              setFilesSideOpen((v) => !v)
            } else {
              setView('files')
              setFilesOpened(true)
            }
          }}
        >
          <IconFolder size={14} />
          Files
        </button>
        <button
          className={view === 'ports' ? 'active' : ''}
          title="Port forwards"
          aria-label="Port forwards"
          aria-pressed={view === 'ports'}
          onClick={() => {
            setView('ports')
            setPortsOpened(true)
          }}
        >
          <IconPorts size={14} />
          Ports
        </button>
        <button
          className={`side-pane-toggle ${sftpSidePane ? 'active' : ''}`}
          title={
            sftpSidePane
              ? 'SFTP opens docked beside the terminal'
              : 'SFTP opens as a full-pane view'
          }
          aria-label="Dock SFTP beside the terminal"
          aria-pressed={sftpSidePane}
          onClick={() => setSftpSidePane(!sftpSidePane)}
        >
          <IconSplit size={14} />
        </button>
      </div>

      <div className="view-body">
        {/* The shell layer hides via `.term-hidden` (visibility:hidden + an
            off-screen translate), never display:none: it keeps its real
            dimensions so the shell stays fitted and doesn't garble on reveal,
            and going off-screen makes xterm pause the shell + agent render loops
            while the SFTP view is open. */}
        <div className={`view-layer${view === 'terminal' ? '' : ' term-hidden'}`}>
          <div className="term-files-split" ref={filesSplitRef}>
            <div className="term-agent-column" ref={splitRef}>
              <div className="term-agent-split">
                <div className="tc-term">
                  <TerminalView session={session} hibernated={hibernated} />
                </div>
                {/* Keep AgentPane mounted while the process is alive so scrollback
                    survives hide/float. Only the docked mode sizes it into the layout;
                    otherwise it is stashed off-screen and marked inactive. */}
                {agentAlive && agentDocked && (
                  <Splitter
                    direction="horizontal"
                    onDelta={(d) =>
                      setAgentWidth((w) => fitAgentWidth(w - d, splitRef.current?.clientWidth ?? 0))
                    }
                  />
                )}
                {agentAlive && (
                  <div
                    className={agentDocked ? 'tc-agent' : 'agent-ui-stash term-hidden'}
                    style={agentDocked ? { width: agentWidth } : undefined}
                    aria-hidden={!agentDocked}
                  >
                    <Suspense fallback={null}>
                      <AgentPane
                        sessionId={session.id}
                        kind={agentKind}
                        mode={AGENT_BRIDGE_POLICY}
                        active={agentDocked}
                        closeOnUnmount={false}
                        mirrorToStore
                      />
                    </Suspense>
                  </div>
                )}
              </div>
              {agentDocked && (
                <div
                  className={`agent-activity-wrap ${agentActivityCollapsed ? 'is-collapsed' : ''}`}
                >
                  <button
                    className="agent-activity-toggle"
                    onClick={() => setAgentActivityCollapsed(!agentActivityCollapsed)}
                    title={agentActivityCollapsed ? 'Show activity panel' : 'Hide activity panel'}
                    aria-expanded={!agentActivityCollapsed}
                  >
                    <span className="agent-activity-toggle-glyph">
                      {agentActivityCollapsed ? '▴' : '▾'}
                    </span>
                    <span>{agentActivityCollapsed ? 'Activity' : 'Hide activity'}</span>
                  </button>
                  {!agentActivityCollapsed && (
                    <Suspense fallback={null}>
                      <AgentActivityPanel
                        sessionId={session.id}
                        hostLabel={session.context?.hostname ?? session.title}
                      />
                    </Suspense>
                  )}
                </div>
              )}
            </div>
            {filesSideOpen && (
              <Splitter
                direction="horizontal"
                onDelta={(d) =>
                  setFilesWidth((w) =>
                    fitFilesWidth(w - d, filesSplitRef.current?.clientWidth ?? 0)
                  )
                }
              />
            )}
            {filesSideOpen && (
              <div className="remote-side-pane" style={{ width: filesWidth }}>
                <Suspense fallback={null}>
                  <SftpBrowser sessionId={session.id} hibernated={hibernated} />
                </Suspense>
              </div>
            )}
          </div>
        </div>
        {filesOpened && !filesSideOpen && (
          <div
            className="view-layer"
            style={{ visibility: view === 'files' ? undefined : 'hidden' }}
          >
            <Suspense fallback={null}>
              <SftpBrowser sessionId={session.id} hibernated={hibernated} />
            </Suspense>
          </div>
        )}
        {portsOpened && (
          <div
            className="view-layer"
            style={{ visibility: view === 'ports' ? undefined : 'hidden' }}
          >
            <Suspense fallback={null}>
              <PortForwardPanel sessionId={session.id} />
            </Suspense>
          </div>
        )}
      </div>
    </div>
  )
}

// Memoized like the other panes so a layout drag/resize tick can't re-render the
// remote shell + SFTP + agent subtree; it only depends on its stable session.
export default memo(RemoteSessionView)
