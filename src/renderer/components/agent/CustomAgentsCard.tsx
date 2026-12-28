import { useId, useState, type FormEvent, type KeyboardEvent } from 'react'
import {
  EXTERNAL_AGENT_KINDS,
  isCustomAgentKind,
  type AgentProfile,
  type ExternalAgentKind
} from '@shared/types'
import { agentKindLabel } from '../../lib/agent-ui'
import { useCustomAgents } from '../../store/custom-agents'
import { toast } from '../../store/toasts'

interface ConfirmRequest {
  title: string
  message: string
  confirmLabel: string
  run: () => void
}

const NEW = 'new'

interface EnvRow {
  id: number
  name: string
  value: string
  /** Has a saved value that stays unless a new one is typed. */
  saved: boolean
}

const message = (e: unknown): string =>
  (e instanceof Error ? e.message : String(e)).replace(
    /^Error invoking remote method '[^']+': (Error: )?/,
    ''
  )

function AgentForm({
  initial,
  taken,
  onClose
}: {
  initial?: AgentProfile
  /** Built-in agents that already have an entry. */
  taken: readonly string[]
  onClose: () => void
}) {
  const id = useId()
  const [target, setTarget] = useState<typeof NEW | ExternalAgentKind>(
    initial && !isCustomAgentKind(initial.kind) ? initial.kind : NEW
  )
  const [name, setName] = useState(initial?.name ?? '')
  const [command, setCommand] = useState(initial?.command ?? '')
  const [chatCommand, setChatCommand] = useState(initial?.chatCommand ?? '')
  const [toolArgs, setToolArgs] = useState(initial?.toolArgs ?? '')
  const [updateCommand, setUpdateCommand] = useState(initial?.updateCommand ?? '')
  const [onHosts, setOnHosts] = useState(initial?.onHosts ?? false)
  const [env, setEnv] = useState<EnvRow[]>(
    (initial?.envNames ?? []).map((n, i) => ({ id: i, name: n, value: '', saved: true }))
  )
  const [nextId, setNextId] = useState(env.length)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const isCustom = target === NEW

  const patchEnv = (rowId: number, patch: Partial<EnvRow>) =>
    setEnv((rows) => rows.map((r) => (r.id === rowId ? { ...r, ...patch } : r)))

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (saving) return
    setSaving(true)
    setError('')
    try {
      await window.devterm.agentProfiles.save({
        kind: isCustom ? initial?.kind : target,
        name,
        command,
        chatCommand,
        toolArgs,
        updateCommand,
        onHosts,
        env: env
          .filter((r) => r.name.trim() || r.value)
          .map((r) => ({ name: r.name, value: r.saved && !r.value ? undefined : r.value }))
      })
      onClose()
    } catch (err) {
      setError(message(err))
      setSaving(false)
    }
  }

  // Settings closes on Escape, which would throw the entries away.
  const keepOpen = (e: KeyboardEvent) => {
    if (e.key === 'Escape') e.stopPropagation()
  }

  return (
    <form className="agent-form" onSubmit={submit} onKeyDown={keepOpen}>
      {!initial && (
        <label className="settings-row-grid">
          <span className="settings-label">Agent</span>
          <span className="settings-control">
            <select
              className="settings-select"
              value={target}
              onChange={(e) => setTarget(e.target.value as typeof target)}
            >
              <option value={NEW}>New custom agent</option>
              <optgroup label="Change how a built-in agent starts">
                {EXTERNAL_AGENT_KINDS.filter((k) => !taken.includes(k)).map((k) => (
                  <option key={k} value={k}>
                    {agentKindLabel(k)}
                  </option>
                ))}
              </optgroup>
            </select>
          </span>
        </label>
      )}
      {isCustom && (
        <label className="settings-row-grid">
          <span className="settings-label">Name</span>
          <span className="settings-control">
            <input
              className="text-input"
              value={name}
              maxLength={40}
              placeholder="Goose"
              autoFocus
              onChange={(e) => setName(e.target.value)}
            />
          </span>
        </label>
      )}
      <label className="settings-row-grid">
        <span className="settings-label">Start command</span>
        <span className="settings-control">
          <input
            className="text-input"
            value={command}
            placeholder={isCustom ? 'goose session' : 'Unchanged'}
            spellCheck={false}
            aria-describedby={`${id}-command`}
            onChange={(e) => setCommand(e.target.value)}
          />
        </span>
      </label>
      <p className="settings-hint" id={`${id}-command`}>
        {isCustom
          ? 'Program and arguments. Use quotes around a path with spaces. To run it on an SSH host, install the program there too.'
          : `Replaces the ${agentKindLabel(target)} program. DevTerm adds its usual arguments after it, so it must accept them.`}
      </p>
      {isCustom && (
        <>
          <label className="settings-row-grid">
            <span className="settings-label">Chat command (optional)</span>
            <span className="settings-control">
              <input
                className="text-input"
                value={chatCommand}
                placeholder="goose acp"
                spellCheck={false}
                aria-describedby={`${id}-chat`}
                onChange={(e) => setChatCommand(e.target.value)}
              />
            </span>
          </label>
          <p className="settings-hint" id={`${id}-chat`}>
            Turns on the Chat view for agents that support the Agent Client Protocol (ACP). DevTerm
            approves the agent&apos;s permission requests there, as it does for the other agents.
            Without it the agent opens in its own terminal view.
          </p>
          <label className="settings-row-grid">
            <span className="settings-label">DevTerm tools arguments (optional)</span>
            <span className="settings-control">
              <input
                className="text-input"
                value={toolArgs}
                placeholder="--mcp-config {mcp-config}"
                spellCheck={false}
                aria-describedby={`${id}-tools`}
                onChange={(e) => setToolArgs(e.target.value)}
              />
            </span>
          </label>
          <p className="settings-hint" id={`${id}-tools`}>
            Gives the agent DevTerm&apos;s browser tools in the CLI view, and lets it work on SSH
            hosts from this computer. Enter the option the agent uses to add an MCP server, with{' '}
            <code>{'{mcp-config}'}</code> for a config file or <code>{'{mcp-command}'}</code> for a
            server command. In an SSH session, the agent&apos;s own shell and file tools still act
            on this computer.
          </p>
          <label className="settings-row-grid">
            <span className="settings-label">Update command (optional)</span>
            <span className="settings-control">
              <input
                className="text-input"
                value={updateCommand}
                placeholder="goose update"
                spellCheck={false}
                onChange={(e) => setUpdateCommand(e.target.value)}
              />
            </span>
          </label>
        </>
      )}
      <div className="settings-row-grid">
        <span className="settings-label">Environment variables</span>
        <span className="settings-control">
          <button
            className="ghost small"
            type="button"
            onClick={() => {
              setEnv((rows) => [...rows, { id: nextId, name: '', value: '', saved: false }])
              setNextId((n) => n + 1)
            }}
          >
            Add variable
          </button>
        </span>
      </div>
      {env.map((row) => (
        <div className="agent-form-env" key={row.id}>
          <input
            className="text-input"
            value={row.name}
            placeholder="NAME"
            aria-label="Variable name"
            spellCheck={false}
            readOnly={row.saved}
            onChange={(e) => patchEnv(row.id, { name: e.target.value })}
          />
          <input
            className="text-input"
            type="password"
            autoComplete="off"
            value={row.value}
            placeholder={row.saved ? 'Saved. Type to replace' : 'Value'}
            aria-label={`Value of ${row.name || 'the variable'}`}
            onChange={(e) => patchEnv(row.id, { value: e.target.value })}
          />
          <button
            className="ghost small"
            type="button"
            aria-label={`Remove ${row.name || 'variable'}`}
            onClick={() => setEnv((rows) => rows.filter((r) => r.id !== row.id))}
          >
            Remove
          </button>
        </div>
      ))}
      {(!isCustom || env.length > 0) && (
        <label className="settings-row-grid">
          <span className="settings-label">
            {isCustom ? 'Send the variables to SSH hosts' : 'Also use this on SSH hosts'}
          </span>
          <span className="settings-control">
            <input
              type="checkbox"
              checked={onHosts}
              onChange={(e) => setOnHosts(e.target.checked)}
            />
          </span>
        </label>
      )}
      {onHosts && env.length > 0 && (
        <p className="settings-hint">
          Other users of a host may be able to see the values for a moment while the agent starts.
        </p>
      )}
      {error && (
        <div className="settings-error" role="alert">
          {error}
        </div>
      )}
      <div className="agent-form-actions">
        <button className="ghost small" type="button" onClick={onClose}>
          Cancel
        </button>
        <button className="primary small" type="submit" disabled={saving}>
          Save
        </button>
      </div>
    </form>
  )
}

/** Settings → DevTerm Agent: add agents and change how the built-in CLIs start. */
export default function CustomAgentsCard({
  onConfirm
}: {
  onConfirm: (request: ConfirmRequest) => void
}) {
  const profiles = useCustomAgents((s) => s.profiles)
  const [editing, setEditing] = useState<string | null>(null)
  const close = () => setEditing(null)
  const taken = profiles.map((p) => p.kind)

  const remove = (p: AgentProfile) => {
    const custom = isCustomAgentKind(p.kind)
    const label = agentKindLabel(p.kind)
    onConfirm({
      title: custom ? `Delete ${label}?` : `Reset ${label}?`,
      message: custom
        ? 'Its command and variables are deleted. The program itself stays installed.'
        : 'It starts with its normal command again. Its saved variables are deleted.',
      confirmLabel: custom ? 'Delete' : 'Reset',
      run: () =>
        void window.devterm.agentProfiles
          .remove(p.kind)
          .catch((e: unknown) => toast(message(e), 'err'))
    })
  }

  return (
    <div className="settings-card">
      <div className="settings-card-header">
        <h4>Custom Agents</h4>
        <p className="settings-card-subtitle">
          Add any agent that runs in a terminal, or change how a built-in one starts. Changes apply
          the next time the agent starts.
        </p>
      </div>
      <div className="settings-card-body">
        {profiles.map((p) =>
          editing === p.kind ? (
            <AgentForm key={p.kind} initial={p} taken={taken} onClose={close} />
          ) : (
            <div className="settings-row-grid" key={p.kind}>
              <span className="settings-label">
                {agentKindLabel(p.kind)}
                <code className="agent-form-command" title={p.command}>
                  {p.command || p.envNames.join(', ')}
                </code>
              </span>
              <span className="settings-control">
                <button
                  className="ghost small"
                  type="button"
                  aria-label={`Edit ${agentKindLabel(p.kind)}`}
                  onClick={() => setEditing(p.kind)}
                >
                  Edit
                </button>
                <button
                  className="ghost small"
                  type="button"
                  aria-label={`${isCustomAgentKind(p.kind) ? 'Delete' : 'Reset'} ${agentKindLabel(p.kind)}`}
                  onClick={() => remove(p)}
                >
                  {isCustomAgentKind(p.kind) ? 'Delete' : 'Reset'}
                </button>
              </span>
            </div>
          )
        )}
        {editing === NEW ? (
          <AgentForm taken={taken} onClose={close} />
        ) : (
          <div>
            <button className="ghost small" type="button" onClick={() => setEditing(NEW)}>
              Add agent
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
