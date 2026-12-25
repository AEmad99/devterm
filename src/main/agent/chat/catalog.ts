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
    argsHint: '[low|medium|high|max]'
  },
  {
    name: 'clear',
    description: 'Start a fresh chat thread',
    source: 'builtin'
  },
  {
    name: 'compact',
    description: 'Compact conversation context to free tokens',
    source: 'builtin'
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
  codex: ['low', 'medium', 'high', 'max'],
  opencode: ['low', 'medium', 'high'],
  kimi: ['low', 'medium', 'high'],
  grok: ['low', 'medium', 'high'],
  antigravity: ['low', 'medium', 'high'],
  muse: ['low', 'medium', 'high', 'max'],
  cursor: ['low', 'medium', 'high']
}

const AGENT_DEFAULT_MODELS: Record<AgentKind, readonly AgentChatModelOption[]> = {
  devterm: [],
  pi: [],
  claude: [
    { id: 'sonnet', label: 'Claude Sonnet (latest)', group: 'Anthropic' },
    { id: 'opus', label: 'Claude Opus (latest)', group: 'Anthropic' },
    { id: 'haiku', label: 'Claude Haiku (latest)', group: 'Anthropic' }
  ],
  codex: [
    { id: 'gpt-5', label: 'GPT-5', group: 'OpenAI' },
    { id: 'gpt-5-codex', label: 'GPT-5 Codex', group: 'OpenAI' },
    { id: 'o3', label: 'o3', group: 'OpenAI' },
    { id: 'o4-mini', label: 'o4-mini', group: 'OpenAI' }
  ],
  antigravity: [
    { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro', group: 'Google' },
    { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash', group: 'Google' },
    { id: 'claude-sonnet-4-5', label: 'Claude Sonnet 4.5', group: 'Partner' },
    { id: 'claude-opus-4-5', label: 'Claude Opus 4.5', group: 'Partner' }
  ],
  opencode: [
    { id: 'anthropic/claude-sonnet-4-5', label: 'Claude Sonnet 4.5', provider: 'anthropic', group: 'Anthropic' },
    { id: 'openai/gpt-5', label: 'GPT-5', provider: 'openai', group: 'OpenAI' },
    { id: 'google/gemini-2.5-pro', label: 'Gemini 2.5 Pro', provider: 'google', group: 'Google' }
  ],
  cursor: [
    { id: 'auto', label: 'Auto', group: 'Cursor' },
    { id: 'claude-4.5-sonnet', label: 'Claude 4.5 Sonnet', group: 'Anthropic' },
    { id: 'claude-4.5-opus', label: 'Claude 4.5 Opus', group: 'Anthropic' },
    { id: 'gpt-5', label: 'GPT-5', group: 'OpenAI' },
    { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro', group: 'Google' }
  ],
  grok: [
    { id: 'grok-4', label: 'Grok 4', group: 'xAI' },
    { id: 'grok-code-fast-1', label: 'Grok Code Fast', group: 'xAI' },
    { id: 'grok-3', label: 'Grok 3', group: 'xAI' }
  ],
  kimi: [
    { id: 'kimi-k2', label: 'Kimi K2', group: 'Moonshot' },
    { id: 'kimi-latest', label: 'Kimi Latest', group: 'Moonshot' }
  ],
  muse: [
    { id: 'muse-code', label: 'Muse Code', group: 'Meta' },
    { id: 'llama-4-maverick', label: 'Llama 4 Maverick', group: 'Meta' }
  ]
}

const AGENT_DEFAULT_COMMANDS: Record<AgentKind, readonly AgentChatSlashCommand[]> = {
  devterm: [
    { name: 'session', description: 'Inspect current session info', source: 'agent' },
    { name: 'thinking', description: 'Show or toggle thinking output', source: 'agent' },
    { name: 'plan', description: 'Plan changes before editing', source: 'agent' },
    { name: 'review', description: 'Review recent changes for bugs', source: 'agent' }
  ],
  pi: [
    { name: 'session', description: 'Show current Pi session stats', source: 'agent' },
    { name: 'plan', description: 'Draft an implementation plan', source: 'agent' },
    { name: 'review', description: 'Review diffs and recent edits', source: 'agent' },
    { name: 'name', description: 'Rename the active session', source: 'agent', argsHint: '<title>' }
  ],
  claude: [
    { name: 'init', description: 'Initialize CLAUDE.md project guide', source: 'agent' },
    { name: 'review', description: 'Review a pull request or git diff', source: 'agent' },
    { name: 'plan', description: 'Plan the next change carefully', source: 'agent' },
    { name: 'security-review', description: 'Audit recent changes for security issues', source: 'agent' },
    { name: 'cost', description: 'Show token usage and cost summary', source: 'agent' },
    { name: 'status', description: 'Show Claude session status', source: 'agent' },
    { name: 'memory', description: 'Inspect or update project memory', source: 'agent' },
    { name: 'doctor', description: 'Run Claude environment diagnostics', source: 'agent' }
  ],
  codex: [
    { name: 'init', description: 'Create an AGENTS.md guide in this repo', source: 'agent' },
    { name: 'review', description: 'Review current changes and find bugs', source: 'agent' },
    { name: 'diff', description: 'Show git diff summary', source: 'agent' },
    { name: 'status', description: 'Show Codex session status', source: 'agent' },
    { name: 'plan', description: 'Create a step-by-step plan', source: 'agent' },
    { name: 'mention', description: 'Reference files in the workspace', source: 'agent' }
  ],
  antigravity: [
    { name: 'plan', description: 'Switch to step-by-step planning mode', source: 'agent' },
    { name: 'goal', description: 'Pursue a goal thoroughly until done', source: 'agent', argsHint: '<task>' },
    { name: 'review', description: 'Review recent edits and diffs', source: 'agent' },
    { name: 'status', description: 'Show active workspace status', source: 'agent' },
    { name: 'diff', description: 'Summarize uncommitted changes', source: 'agent' },
    { name: 'init', description: 'Generate repository instructions', source: 'agent' }
  ],
  opencode: [
    { name: 'init', description: 'Create or update AGENTS.md', source: 'agent' },
    { name: 'review', description: 'Review uncommitted changes', source: 'agent' },
    { name: 'plan', description: 'Switch to planning approach', source: 'agent' },
    { name: 'diff', description: 'Inspect current git diff', source: 'agent' },
    { name: 'undo', description: 'Undo the last change', source: 'agent' },
    { name: 'redo', description: 'Redo the undone change', source: 'agent' }
  ],
  cursor: [
    { name: 'plan', description: 'Outline changes before editing', source: 'agent' },
    { name: 'review', description: 'Review git diff for issues', source: 'agent' },
    { name: 'compress', description: 'Summarize context to save tokens', source: 'agent' },
    { name: 'status', description: 'Check session status', source: 'agent' }
  ],
  grok: [
    { name: 'plan', description: 'Plan changes before modifying code', source: 'agent' },
    { name: 'review', description: 'Review diffs and edge cases', source: 'agent' },
    { name: 'status', description: 'Check Grok session status', source: 'agent' },
    { name: 'diff', description: 'Summarize uncommitted changes', source: 'agent' }
  ],
  kimi: [
    { name: 'init', description: 'Analyze codebase and create guide', source: 'agent' },
    { name: 'review', description: 'Review current changes', source: 'agent' },
    { name: 'plan', description: 'Draft an implementation plan', source: 'agent' },
    { name: 'status', description: 'Check Kimi session status', source: 'agent' }
  ],
  muse: [
    { name: 'plan', description: 'Plan before editing files', source: 'agent' },
    { name: 'review', description: 'Review recent changes for bugs', source: 'agent' },
    { name: 'diff', description: 'Summarize uncommitted changes', source: 'agent' },
    { name: 'status', description: 'Show Muse session status', source: 'agent' }
  ]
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
