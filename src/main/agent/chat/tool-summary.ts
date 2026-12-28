const MAX_SUMMARY = 240

type Obj = Record<string, unknown>

function asObj(v: unknown): Obj | undefined {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : undefined
}

/** Kimi and some MCP proxies send the arguments as a JSON string. */
function parseInput(input: unknown): unknown {
  if (typeof input !== 'string' || !input.trim().startsWith('{')) return input
  try {
    return JSON.parse(input) as unknown
  } catch {
    return input
  }
}

const flat = (s: string) => s.replace(/\s+/g, ' ').trim()

/** Shorten verbose absolute paths (e.g. `/C:/Users/.../mcp/devterm/foo.json`) for timeline labels. */
export function shortenToolPath(raw: string): string {
  const norm = raw
    .replace(/\\/g, '/')
    .replace(/^\/([A-Za-z]:\/)/, '$1')
    .trim()
  if (norm.length <= 44) return norm
  const parts = norm.split('/').filter(Boolean)
  if (parts.length <= 3) return norm
  return `…/${parts.slice(-3).join('/')}`
}

// Compared without case, `_` or `-`: Antigravity sends `CommandLine`, Claude `file_path`.
const COMMAND_KEYS = ['command', 'cmd', 'commandline', 'script']
const TARGET_KEYS = ['url', 'pattern', 'query', 'regex']
const PATH_KEYS = [
  'path',
  'filepath',
  'absolutepath',
  'targetfile',
  'directorypath',
  'searchpath',
  'searchdirectory',
  'filename'
]
const LABEL_KEYS = ['description', 'title', 'prompt', 'task', 'toolsummary']

function pick(obj: Obj, keys: readonly string[]): string | undefined {
  const byKey = new Map(
    Object.entries(obj).map(([k, v]) => [k.toLowerCase().replace(/[_-]/g, ''), v])
  )
  for (const key of keys) {
    const val = byKey.get(key)
    if (typeof val === 'string' && val.trim()) return val
    if (Array.isArray(val) && val.length > 0 && val.every((v) => typeof v === 'string')) {
      return val.join(' ')
    }
  }
  return undefined
}

/**
 * Some agents reach MCP tools through one proxy call that carries the real tool
 * name and arguments, e.g. Antigravity's `{ ServerName, ToolName, Arguments }`.
 */
function unwrap(input: unknown): { tool?: string; input: unknown } {
  const value = parseInput(input)
  const obj = asObj(value)
  if (!obj) return { input: value }
  const tool = obj.ToolName ?? obj.tool_name ?? (obj.server ? obj.tool : undefined)
  const inner = parseInput(obj.Arguments ?? obj.arguments ?? obj.tool_input)
  if (typeof tool !== 'string' || !tool.trim()) return { input: value }
  return { tool: tool.trim(), input: asObj(inner) ?? {} }
}

export interface ToolInputInfo {
  /** Real tool name when the call went through an MCP proxy. */
  tool?: string
  /** The shell command, when the call runs one. */
  command?: string
  /** One line for the work log. */
  summary?: string
  /** Full input for the opened row: the command itself, or the arguments as JSON. */
  args?: string
}

/** What a tool call acts on, across the argument shapes of every supported CLI. */
export function describeToolInput(raw: unknown): ToolInputInfo {
  const { tool, input } = unwrap(raw)
  const obj = asObj(input)
  if (!obj) {
    const text = typeof input === 'string' ? input.trim() : ''
    return text ? { tool, summary: flat(text).slice(0, MAX_SUMMARY), args: text } : { tool }
  }
  if (Object.keys(obj).length === 0) return { tool }

  const command = pick(obj, COMMAND_KEYS)?.trim()
  const path = pick(obj, PATH_KEYS)
  const summary =
    command ??
    pick(obj, TARGET_KEYS) ??
    (path && shortenToolPath(path)) ??
    pick(obj, LABEL_KEYS) ??
    Object.entries(obj)
      .filter(([, v]) => ['string', 'number', 'boolean'].includes(typeof v) && v !== '')
      .slice(0, 3)
      .map(([k, v]) => `${k}: ${String(v).slice(0, 80)}`)
      .join(', ')
  return {
    tool,
    command,
    summary: flat(summary).slice(0, MAX_SUMMARY) || undefined,
    args: command ?? JSON.stringify(obj, null, 2)
  }
}
