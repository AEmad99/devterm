import type {
  AgentChatCatalog,
  AgentChatModelOption,
  AgentChatSlashCommand,
  AgentCapabilities,
  AgentKind
} from '@shared/types'

/**
 * DevTerm client-side slash commands handled directly in the Chat composer
 * across every agent backend (matching T3 Code's hybrid command menu).
 */
export const BUILTIN_CHAT_COMMANDS: readonly AgentChatSlashCommand[] = [
  {
    name: 'model',
    description: 'Open model picker or switch model directly',
    source: 'builtin',
    argsHint: '[model-id]'
  },
  {
    name: 'effort',
    description: 'Set reasoning effort level',
    source: 'builtin',
    argsHint: '[low|medium|high|xhigh|max]'
  },
  {
    name: 'status',
    description: 'Show active agent, model, protocol, and workspace status',
    source: 'builtin'
  },
  {
    name: 'session',
    description: 'Inspect current chat session stats and identifiers',
    source: 'builtin'
  },
  {
    name: 'clear',
    description: 'Start a fresh chat thread',
    source: 'builtin'
  },
  {
    name: 'compact',
    description: 'Compact conversation context to free tokens',
    source: 'builtin',
    argsHint: '[focus]'
  },
  {
    name: 'cli',
    description: 'Switch to the interactive CLI terminal',
    source: 'builtin'
  },
  {
    name: 'history',
    description: 'Open Agent History',
    source: 'builtin'
  },
  {
    name: 'help',
    description: 'Show available slash commands for this agent',
    source: 'builtin'
  }
]

const AGENT_DEFAULT_EFFORTS: Record<AgentKind, readonly string[]> = {
  devterm: ['off', 'minimal', 'low', 'medium', 'high'],
  pi: ['off', 'minimal', 'low', 'medium', 'high'],
  claude: ['low', 'medium', 'high', 'max'],
  codex: ['low', 'medium', 'high', 'xhigh'],
  opencode: ['low', 'medium', 'high'],
  kimi: ['low', 'medium', 'high'],
  grok: ['low', 'medium', 'high', 'xhigh'],
  antigravity: ['low', 'medium', 'high', 'xhigh'],
  muse: ['low', 'medium', 'high', 'xhigh', 'max'],
  cursor: ['low', 'medium', 'high']
}

const AGENT_DEFAULT_MODELS: Record<AgentKind, readonly AgentChatModelOption[]> = {
  devterm: [],
  pi: [],
  claude: [
    { id: 'sonnet', label: 'Claude Sonnet (latest alias)', group: 'Anthropic' },
    { id: 'opus', label: 'Claude Opus (latest alias)', group: 'Anthropic' },
    { id: 'haiku', label: 'Claude Haiku (latest alias)', group: 'Anthropic' },
    { id: 'claude-opus-5-6', label: 'Claude Opus 5.6', group: 'Anthropic' },
    { id: 'claude-sonnet-5-6', label: 'Claude Sonnet 5.6', group: 'Anthropic' },
    { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', group: 'Anthropic' },
    { id: 'claude-fable-5-2', label: 'Claude Fable 5.2', group: 'Anthropic' },
    { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', group: 'Anthropic' },
    { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', group: 'Anthropic' }
  ],
  codex: [
    { id: 'gpt-6.3-astra', label: 'GPT-6.3 Astra', group: 'OpenAI' },
    { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', group: 'OpenAI' },
    { id: 'gpt-6.2-astra', label: 'GPT-6.2 Astra', group: 'OpenAI' },
    { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra', group: 'OpenAI' },
    { id: 'gpt-6.1-sol', label: 'GPT-6.1 Sol', group: 'OpenAI' },
    { id: 'gpt-5.4', label: 'GPT-5.4', group: 'OpenAI' }
  ],
  antigravity: [
    { id: 'gemini-pro-orchestrator', label: 'Orchestrator (Auto)', group: 'Google' },
    { id: 'gemini-4-neon', label: 'Gemini 4 Neon', group: 'Google' },
    { id: 'gemini-helium', label: 'Gemini Helium', group: 'Google' },
    { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon', group: 'Google' },
    { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', group: 'Google' },
    { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', group: 'Partner' },
    { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', group: 'Partner' }
  ],
  opencode: [
    { id: 'anthropic/claude-opus-5-6', label: 'Claude Opus 5.6', provider: 'anthropic', group: 'Anthropic' },
    { id: 'anthropic/claude-sonnet-5-6', label: 'Claude Sonnet 5.6', provider: 'anthropic', group: 'Anthropic' },
    { id: 'openai/gpt-6.3-astra', label: 'GPT-6.3 Astra', provider: 'openai', group: 'OpenAI' },
    { id: 'openai/gpt-6.2-sol', label: 'GPT-6.2 Sol', provider: 'openai', group: 'OpenAI' },
    { id: 'google/gemini-4-neon', label: 'Gemini 4 Neon', provider: 'google', group: 'Google' }
  ],
  cursor: [
    { id: 'auto', label: 'Auto', group: 'Cursor' },
    { id: 'claude-opus-5-6', label: 'Claude Opus 5.6', group: 'Anthropic' },
    { id: 'claude-sonnet-5-6', label: 'Claude Sonnet 5.6', group: 'Anthropic' },
    { id: 'gpt-6.3-astra', label: 'GPT-6.3 Astra', group: 'OpenAI' },
    { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', group: 'OpenAI' },
    { id: 'gemini-4-neon', label: 'Gemini 4 Neon', group: 'Google' },
    { id: 'composer-2.5', label: 'Composer 2.5', group: 'Cursor' }
  ],
  grok: [
    { id: 'grok-4.7', label: 'Grok 4.7', group: 'xAI' },
    { id: 'grok-4.6', label: 'Grok 4.6', group: 'xAI' },
    { id: 'grok-4.5', label: 'Grok 4.5', group: 'xAI' },
    { id: 'composer-2.5', label: 'Composer 2.5', group: 'xAI' }
  ],
  kimi: [
    { id: 'kimi-for-coding', label: 'Kimi for Coding (latest)', group: 'Moonshot' },
    { id: 'k3.2-flash', label: 'Kimi K3.2 Flash', group: 'Moonshot' },
    { id: 'k3.1-pro', label: 'Kimi K3.1 Pro', group: 'Moonshot' },
    { id: 'k3.1-pro-highspeed', label: 'Kimi K3.1 Pro Highspeed', group: 'Moonshot' },
    { id: 'kimi-for-coding-highspeed', label: 'Kimi for Coding Highspeed', group: 'Moonshot' }
  ],
  muse: [
    { id: 'muse-wonder-1.0', label: 'Muse Wonder', group: 'Meta' },
    { id: 'muse-spark-1.3', label: 'Muse Spark 1.3', group: 'Meta' },
    { id: 'muse-spark-1.2', label: 'Muse Spark 1.2', group: 'Meta' },
    { id: 'muse-ember-1.1', label: 'Muse Ember 1.1', group: 'Meta' }
  ]
}

const AGENT_DEFAULT_COMMANDS: Record<AgentKind, readonly AgentChatSlashCommand[]> = {
  devterm: [
    { name: 'plan', description: 'Plan changes step-by-step before editing', source: 'agent', argsHint: '[task]' },
    { name: 'review', description: 'Review recent changes for bugs', source: 'agent', argsHint: '[target]' },
    { name: 'diff', description: 'Summarize uncommitted git changes', source: 'agent' },
    { name: 'init', description: 'Generate or update AGENTS.md', source: 'agent' },
    { name: 'name', description: 'Rename the active session', source: 'agent', argsHint: '<title>' }
  ],
  pi: [
    { name: 'plan', description: 'Draft an implementation plan', source: 'agent', argsHint: '[task]' },
    { name: 'review', description: 'Review diffs and recent edits', source: 'agent', argsHint: '[target]' },
    { name: 'diff', description: 'Summarize uncommitted git changes', source: 'agent' },
    { name: 'name', description: 'Rename the active session', source: 'agent', argsHint: '<title>' }
  ],
  claude: [
    { name: 'init', description: 'Initialize CLAUDE.md project guide', source: 'agent' },
    { name: 'review', description: 'Review a pull request or git diff', source: 'agent', argsHint: '[target]' },
    { name: 'plan', description: 'Plan the next change carefully', source: 'agent', argsHint: '[task]' },
    { name: 'diff', description: 'Summarize uncommitted git diff', source: 'agent' },
    { name: 'security-review', description: 'Audit recent changes for security issues', source: 'agent', argsHint: '[target]' },
    { name: 'doctor', description: 'Inspect workspace environment and setup', source: 'agent' }
  ],
  codex: [
    { name: 'init', description: 'Create an AGENTS.md guide in this repo', source: 'agent' },
    { name: 'review', description: 'Review current changes and find bugs', source: 'agent', argsHint: '[target]' },
    { name: 'diff', description: 'Show git diff summary', source: 'agent' },
    { name: 'plan', description: 'Create a step-by-step plan', source: 'agent', argsHint: '[task]' },
    { name: 'mention', description: 'Reference files in the workspace (@)', source: 'agent' }
  ],
  antigravity: [
    { name: 'plan', description: 'Plan changes step-by-step before editing', source: 'agent', argsHint: '[task]' },
    { name: 'goal', description: 'Pursue a goal thoroughly until done', source: 'agent', argsHint: '<task>' },
    { name: 'review', description: 'Review recent edits and diffs', source: 'agent', argsHint: '[target]' },
    { name: 'diff', description: 'Summarize uncommitted changes', source: 'agent' },
    { name: 'init', description: 'Generate repository instructions', source: 'agent' }
  ],
  opencode: [
    { name: 'init', description: 'Create or update AGENTS.md', source: 'agent' },
    { name: 'review', description: 'Review uncommitted changes', source: 'agent', argsHint: '[target]' },
    { name: 'plan', description: 'Draft a plan before editing files', source: 'agent', argsHint: '[task]' },
    { name: 'diff', description: 'Inspect current git diff', source: 'agent' },
    { name: 'undo', description: 'Undo the last change', source: 'agent' },
    { name: 'redo', description: 'Redo the undone change', source: 'agent' }
  ],
  cursor: [
    { name: 'plan', description: 'Outline changes before editing', source: 'agent', argsHint: '[task]' },
    { name: 'review', description: 'Review git diff for issues', source: 'agent', argsHint: '[target]' },
    { name: 'diff', description: 'Summarize uncommitted changes', source: 'agent' },
    { name: 'compress', description: 'Summarize context to save tokens', source: 'agent' }
  ],
  grok: [
    { name: 'plan', description: 'Plan changes before modifying code', source: 'agent', argsHint: '[task]' },
    { name: 'review', description: 'Review diffs and edge cases', source: 'agent', argsHint: '[target]' },
    { name: 'diff', description: 'Summarize uncommitted changes', source: 'agent' },
    { name: 'init', description: 'Create or update AGENTS.md', source: 'agent' }
  ],
  kimi: [
    { name: 'init', description: 'Analyze codebase and create guide', source: 'agent' },
    { name: 'review', description: 'Review current changes', source: 'agent', argsHint: '[target]' },
    { name: 'plan', description: 'Draft an implementation plan', source: 'agent', argsHint: '[task]' },
    { name: 'diff', description: 'Summarize uncommitted changes', source: 'agent' }
  ],
  muse: [
    { name: 'plan', description: 'Plan before editing files', source: 'agent', argsHint: '[task]' },
    { name: 'review', description: 'Review recent changes for bugs', source: 'agent', argsHint: '[target]' },
    { name: 'diff', description: 'Summarize uncommitted changes', source: 'agent' },
    { name: 'init', description: 'Create or update AGENTS.md', source: 'agent' }
  ]
}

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

export function getDefaultModels(kind: AgentKind): AgentChatModelOption[] {
  return AGENT_DEFAULT_MODELS[kind].map((m) => ({ ...m }))
}

export function getDefaultEfforts(kind: AgentKind): string[] {
  return [...AGENT_DEFAULT_EFFORTS[kind]]
}

export function getDefaultCommands(kind: AgentKind): AgentChatSlashCommand[] {
  return [...AGENT_DEFAULT_COMMANDS[kind]]
}

/** Merge live runtime-reported models ahead of fallback presets, deduplicated by id. */
export function mergeModels(
  live: readonly AgentChatModelOption[] | undefined,
  fallback: readonly AgentChatModelOption[]
): AgentChatModelOption[] {
  const seen = new Set<string>()
  const out: AgentChatModelOption[] = []
  for (const list of [live ?? [], fallback]) {
    for (const item of list) {
      const id = item.id.trim()
      if (!id || seen.has(id)) continue
      seen.add(id)
      out.push({ ...item, id })
    }
  }
  return out
}

/**
 * Merge built-in DevTerm commands, live runtime-reported agent commands/skills,
 * and curated CLI fallbacks without duplicates. Live commands take precedence
 * over curated fallbacks; DevTerm built-ins stay cleanly marked as `builtin`.
 */
export function mergeCommands(
  live: readonly AgentChatSlashCommand[] | undefined,
  fallback: readonly AgentChatSlashCommand[]
): AgentChatSlashCommand[] {
  const seen = new Set<string>()
  const out: AgentChatSlashCommand[] = []
  const add = (cmd: AgentChatSlashCommand) => {
    const clean = cmd.name.trim().replace(/^\/+/, '')
    if (!clean) return
    const key = clean.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    out.push({ ...cmd, name: clean })
  }
  for (const cmd of live ?? []) add(cmd)
  for (const cmd of fallback) add(cmd)
  for (const cmd of BUILTIN_CHAT_COMMANDS) add(cmd)
  return out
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
