import type {
  AgentChatCatalog,
  AgentChatModelOption,
  AgentCapabilities,
  AgentKind
} from '@shared/types'
import {
  getDefaultCommands,
  getDefaultEfforts,
  getDefaultModels,
  mergeCommands,
  mergeModels
} from '@shared/chat-catalog'

export {
  BUILTIN_CHAT_COMMANDS,
  getDefaultCommands,
  getDefaultEfforts,
  getDefaultModels,
  mergeCommands,
  mergeModels
} from '@shared/chat-catalog'

/**
 * Translate curated workflow slash commands into concrete, self-contained
 * prompts when the active backend does not natively advertise that slash
 * command (e.g. headless `claude -p`, `codex exec`, `muse exec`, or ACP
 * servers without that command). Keeps the user bubble showing `/<cmd>`.
 */
export function expandWorkflowSlashCommand(
  name: string,
  args: string,
  kind: AgentKind
): string | null {
  const cmd = name.trim().toLowerCase()
  const extra = args.trim()
  switch (cmd) {
    case 'plan':
      return extra
        ? `Create a clear, step-by-step implementation plan before editing any files for the following task. Wait for confirmation before making edits:\n\n${extra}`
        : 'Inspect the current workspace and recent changes, then propose a clear, step-by-step implementation plan before editing any files.'
    case 'review':
      return extra
        ? `Review ${extra} thoroughly for bugs, edge cases, regressions, and maintainability issues. Provide concrete file/line references and suggested fixes.`
        : 'Check git status and git diff in this workspace and review all uncommitted changes for bugs, edge cases, regressions, and security issues.'
    case 'diff':
      return extra
        ? `Inspect the git diff for ${extra} and summarize every change clearly by file.`
        : 'Run git status and git diff in this workspace and summarize all uncommitted changes clearly by file.'
    case 'init': {
      const guide = kind === 'claude' ? 'CLAUDE.md' : 'AGENTS.md'
      return extra
        ? `Inspect this repository and create or update ${guide} with concise architecture, build, test, and coding guidance. Additional focus: ${extra}`
        : `Inspect this repository's structure, scripts, architecture, and conventions, then create or update ${guide} with concise guidance for coding agents.`
    }
    case 'security-review':
      return extra
        ? `Perform a focused security audit on ${extra}: check for injection, auth/authorization flaws, path traversal, SSRF, secret exposure, and unsafe shell/process handling.`
        : 'Audit recent changes and git diff in this workspace for security vulnerabilities (injection, auth/permission bypasses, path traversal, secret exposure, unsafe process execution).'
    case 'goal':
      return extra
        ? `Pursue this goal thoroughly end-to-end, verifying every step with builds/tests until fully complete:\n\n${extra}`
        : 'Ask what goal to pursue thoroughly end-to-end.'
    case 'compact':
    case 'compress':
      return extra
        ? `Summarize our conversation so far into a compact handoff covering key decisions, modified files, and remaining tasks, focusing on: ${extra}`
        : 'Summarize our conversation so far into a compact handoff covering key decisions, modified files, open issues, and remaining next steps.'
    case 'doctor':
      return 'Check the current workspace environment, git status, toolchain versions, and project configuration, and report any setup or environment issues.'
    case 'undo':
      return 'Show what was changed most recently in git diff and revert the last edit safely if appropriate (confirm before discarding unrelated work).'
    case 'redo':
      return 'Re-apply the previously undone change cleanly.'
    default:
      return null
  }
}

/** Build the initial model, effort, and slash command catalog for an agent. */
export function buildInitialCatalog(
  kind: AgentKind,
  builtinCaps?: Pick<AgentCapabilities, 'models' | 'providers'>
): AgentChatCatalog {
  let models = getDefaultModels(kind)
  if ((kind === 'devterm' || kind === 'pi') && builtinCaps?.models.length) {
    const authSet = new Set(
      builtinCaps.providers.filter((p) => p.authenticated).map((p) => p.provider)
    )
    const mapped: AgentChatModelOption[] = builtinCaps.models
      .map((m) => ({
        id: `${m.provider}/${m.model}`,
        label: m.model,
        provider: m.provider,
        group: authSet.has(m.provider) ? `${m.provider} (configured)` : m.provider,
        reasoningLevels: m.thinking ? getDefaultEfforts(kind) : undefined
      }))
      .sort((a, b) => {
        const aAuth = a.provider && authSet.has(a.provider) ? 0 : 1
        const bAuth = b.provider && authSet.has(b.provider) ? 0 : 1
        if (aAuth !== bAuth) return aAuth - bAuth
        return (a.group ?? '').localeCompare(b.group ?? '') || a.label.localeCompare(b.label)
      })
    models = mergeModels(mapped, models)
  }

  return {
    kind,
    models,
    efforts: getDefaultEfforts(kind),
    commands: mergeCommands(undefined, getDefaultCommands(kind))
  }
}

/** Human-readable label for a reasoning effort level. */
export function formatEffortLabel(effort: string): string {
  switch (effort.toLowerCase()) {
    case 'off':
    case 'none':
      return 'Off'
    case 'minimal':
      return 'Minimal'
    case 'low':
      return 'Low'
    case 'medium':
      return 'Medium'
    case 'high':
      return 'High'
    case 'xhigh':
      return 'Extra High'
    case 'max':
      return 'Max'
    case 'auto':
      return 'Auto'
    case 'default':
      return 'Default'
    default:
      return effort
  }
}

/** Convert a flexible effort string to DevTerm's `AgentEffort` union when possible. */
export function toAgentEffort(
  value: string | undefined
): 'low' | 'medium' | 'high' | 'max' | undefined {
  if (!value) return undefined
  const v = value.toLowerCase().trim()
  if (v === 'low' || v === 'medium' || v === 'high' || v === 'max') return v
  if (v === 'xhigh') return 'max'
  if (v === 'minimal') return 'low'
  return undefined
}
