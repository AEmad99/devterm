import { useEffect } from 'react'
import { isCustomAgentKind, type AgentUpdateInfo } from '@shared/types'
import { agentKindLabel } from '../../lib/agent-ui'
import { updatableAgents, useAgentUpdates, type AgentUpdateRow } from '../../store/agent-updates'
import { useCustomAgents } from '../../store/custom-agents'

interface ConfirmRequest {
  title: string
  message: string
  confirmLabel: string
  run: () => void
}

function statusText(row: AgentUpdateRow): string {
  const { info } = row
  if (row.updating) return 'Updating…'
  if (!info) return row.checking ? 'Checking…' : ''
  if (!info.installed) return 'Not installed'
  if (isCustomAgentKind(info.kind)) return 'Installed'
  const version = info.version ? `v${info.version}` : 'Version unknown'
  if (row.checking) return `${version} · checking…`
  if (!info.latestVersion) return `${version} · could not check for a newer version`
  if (info.outdated) return `${version} → v${info.latestVersion}`
  return info.version ? `${version} · up to date` : `${version} · latest is v${info.latestVersion}`
}

/** Explains an update that did not end on the latest version. */
function resultText(row: AgentUpdateRow): string | undefined {
  const { result, info } = row
  if (row.error) return row.error
  if (!result) return undefined
  if (!result.ok) return 'The update failed. This is what the agent reported:'
  if (info && isCustomAgentKind(info.kind)) {
    return 'The update command finished. Restart open agents to use the new version.'
  }
  if (info?.outdated) {
    return `The updater finished, but v${info.version} is still installed. This is what it reported:`
  }
  if (result.changed) return `Updated to v${info?.version}. Restart open agents to use it.`
  return 'Already up to date.'
}

/** Settings → DevTerm Agent: check and update the agent CLIs on this computer. */
export default function AgentUpdatesCard({
  onConfirm
}: {
  onConfirm: (request: ConfirmRequest) => void
}) {
  const rows = useAgentUpdates((s) => s.rows)
  const checkAll = useAgentUpdates((s) => s.checkAll)
  const update = useAgentUpdates((s) => s.update)

  const profiles = useCustomAgents((s) => s.profiles)
  const agents = updatableAgents(profiles)

  useEffect(() => {
    void checkAll()
  }, [checkAll, profiles])

  const checking = agents.some((k) => rows[k]?.checking)
  const outdated = agents.filter((k) => rows[k]?.info?.outdated && !rows[k]?.updating)

  const start = (kinds: AgentUpdateInfo['kind'][]) => {
    const run = () => kinds.forEach((k) => void update(k))
    const busy = kinds.filter((k) => (rows[k]?.info?.running ?? 0) > 0)
    if (busy.length === 0) return run()
    onConfirm({
      title: 'Update while agents are running?',
      message: `${busy.map(agentKindLabel).join(', ')} ${
        busy.length === 1 ? 'is' : 'are'
      } running on this computer. Open agents keep the old version until you restart them, and on Windows the update can fail while the files are in use.`,
      confirmLabel: 'Update anyway',
      run
    })
  }

  return (
    <div className="settings-card">
      <div className="settings-card-header">
        <h4>Agent Updates</h4>
        <p className="settings-card-subtitle">
          Agent CLIs installed on this computer. The built-in DevTerm Agent updates with the app.
        </p>
      </div>
      <div className="settings-card-body">
        <div className="settings-row-grid">
          <span className="settings-label">
            {outdated.length > 0
              ? `${outdated.length} update${outdated.length === 1 ? '' : 's'} available`
              : 'Installed agents'}
          </span>
          <span className="settings-control">
            <button
              className="ghost small"
              type="button"
              disabled={checking}
              onClick={() => void checkAll(true)}
            >
              {checking ? 'Checking…' : 'Check for updates'}
            </button>
            {outdated.length > 1 && (
              <button className="ghost small" type="button" onClick={() => start(outdated)}>
                Update all
              </button>
            )}
          </span>
        </div>
        {agents.map((kind) => {
          const row = rows[kind] ?? {}
          const note = resultText(row)
          const failed = Boolean(row.error || (row.result && !row.result.ok))
          const showLog = row.result?.output && (failed || row.info?.outdated)
          return (
            <div className="agent-update" key={kind}>
              <div className="settings-row-grid">
                <span className="settings-label" title={row.info?.path}>
                  {agentKindLabel(kind)}
                </span>
                <span className="settings-control">
                  <span
                    className={`settings-hint${row.info?.outdated ? ' update-status-available' : ''}`}
                    role="status"
                  >
                    {statusText(row)}
                  </span>
                  {row.info?.installed && (row.info.outdated || !row.info.latestVersion) && (
                    <button
                      className="ghost small"
                      type="button"
                      disabled={row.updating}
                      aria-label={`Update ${agentKindLabel(kind)}`}
                      onClick={() => start([kind])}
                    >
                      Update
                    </button>
                  )}
                </span>
              </div>
              {note && !row.updating && (
                <div
                  className={`settings-hint update-status${failed ? ' update-status-error' : ''}`}
                >
                  {note}
                </div>
              )}
              {showLog && !row.updating && (
                <pre className="agent-update-log">{row.result?.output}</pre>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
