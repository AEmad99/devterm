import { execFile } from 'child_process'
import { promises as fs } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import { promisify } from 'util'
import type {
  AgentChatModelOption,
  AgentChatSlashCommand,
  AgentExecutionMode,
  AgentKind,
  HostContext
} from '@shared/types'
import type { SSHManager } from '../../ssh/manager'
import { resolveAntigravityBin } from '../antigravity-launch'
import { resolveCursorBin } from '../cursor-launch'
import { resolveGrokBin } from '../grok-launch'
import { resolveKimiBin } from '../kimi-launch'
import { resolvePiBin } from '../launch'
import { resolveMuseBin } from '../muse-launch'
import { resolveOpencodeBin } from '../opencode-launch'
import { isAbsoluteOrRelPath, withBinDirOnPath } from '../resolve-cli'
import { buildRemoteChatShellCommand, buildWindowsCmdLine } from './transport'
import { getDefaultEfforts, mergeCommands, mergeModels } from './catalog'

const execFileAsync = promisify(execFile)

const DISCOVERY_TTL_MS = 60_000
const CLI_PROBE_TIMEOUT_MS = 4500

export interface DiscoveredCliCatalog {
  models: AgentChatModelOption[]
  currentModel?: string
  currentEffort?: string
  commands: AgentChatSlashCommand[]
  discoveredAt: number
}

const discoveryCache = new Map<string, DiscoveredCliCatalog>()

/** Clear cached CLI model/command discoveries (used by tests or manual refresh). */
export function clearModelDiscoveryCache(prefix?: string): void {
  if (!prefix) {
    discoveryCache.clear()
    return
  }
  for (const key of discoveryCache.keys()) {
    if (key.startsWith(prefix)) discoveryCache.delete(key)
  }
}

function asObj(v: unknown): Record<string, unknown> | undefined {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined
}

function asStr(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined
}

/** Strip ANSI escape sequences from CLI listing output. */
function stripAnsiQuick(raw: string): string {
  // eslint-disable-next-line no-control-regex
  return raw.indexOf('\x1b') === -1 ? raw : raw.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '')
}

function inferModelGroup(kind: AgentKind, id: string, provider?: string): string {
  if (provider) return provider
  const lower = id.toLowerCase()
  if (lower.includes('/')) return id.slice(0, id.indexOf('/'))
  if (lower.startsWith('claude')) return 'Anthropic'
  if (lower.startsWith('gpt-') || /^o[1-9]/.test(lower)) return 'OpenAI'
  if (lower.startsWith('gemini')) return 'Google'
  if (lower.startsWith('grok') || lower.startsWith('composer')) return 'xAI'
  if (lower.startsWith('kimi') || lower.startsWith('k2') || lower.startsWith('k3')) return 'Moonshot'
  if (lower.startsWith('muse') || lower.startsWith('llama')) return 'Meta'
  if (lower === 'auto') return 'Cursor'
  switch (kind) {
    case 'claude':
      return 'Anthropic'
    case 'codex':
      return 'OpenAI'
    case 'antigravity':
      return 'Google'
    case 'grok':
      return 'xAI'
    case 'kimi':
      return 'Moonshot'
    case 'muse':
      return 'Meta'
    case 'cursor':
      return 'Cursor'
    default:
      return 'CLI'
  }
}

/**
 * Parse Codex's `~/.codex/models_cache.json` and optional `~/.codex/config.toml`
 * into live model options + current model/effort. Never reads auth tokens.
 */
export function parseCodexModelsCache(
  cacheRaw: string | undefined,
  configToml?: string
): { models: AgentChatModelOption[]; currentModel?: string; currentEffort?: string } {
  const models: AgentChatModelOption[] = []
  let currentModel: string | undefined
  let currentEffort: string | undefined

  if (configToml) {
    const mMatch = configToml.match(/^\s*model\s*=\s*["']([^"'\r\n]+)["']/m)
    if (mMatch?.[1]?.trim()) currentModel = mMatch[1].trim()
    const eMatch = configToml.match(/^\s*model_reasoning_effort\s*=\s*["']([^"'\r\n]+)["']/m)
    if (eMatch?.[1]?.trim()) currentEffort = eMatch[1].trim()
  }

  if (cacheRaw?.trim()) {
    try {
      const parsed = JSON.parse(cacheRaw.replace(/^\uFEFF/, '')) as unknown
      const root = asObj(parsed)
      const list = Array.isArray(parsed)
        ? parsed
        : Array.isArray(root?.models)
          ? root.models
          : Array.isArray(root?.data)
            ? root.data
            : []
      for (const raw of list) {
        const m = asObj(raw)
        if (!m) continue
        const visibility = asStr(m.visibility)?.toLowerCase()
        if (visibility === 'hide' || visibility === 'hidden') continue
        const id = asStr(m.slug)?.trim() || asStr(m.id)?.trim() || asStr(m.model)?.trim()
        if (!id) continue
        const label = asStr(m.display_name)?.trim() || asStr(m.name)?.trim() || id
        let reasoningLevels: string[] | undefined
        if (Array.isArray(m.supported_reasoning_levels)) {
          const lvls = m.supported_reasoning_levels
            .map((entry) => {
              if (typeof entry === 'string') return entry.trim()
              const eo = asObj(entry)
              return asStr(eo?.effort)?.trim() || asStr(eo?.level)?.trim() || ''
            })
            .filter(Boolean)
          if (lvls.length > 0) reasoningLevels = lvls
        }
        models.push({
          id,
          label,
          group: 'OpenAI (CLI)',
          ...(reasoningLevels ? { reasoningLevels } : {})
        })
      }
    } catch {
      /* ignore malformed cache */
    }
  }

  if (currentModel && !models.some((m) => m.id === currentModel)) {
    models.unshift({ id: currentModel, label: currentModel, group: 'OpenAI (CLI)' })
  }
  return { models, currentModel, currentEffort }
}

/**
 * Parse Pi / DevTerm Agent custom models from `~/.pi/agent/models.json`
 * (model IDs and names only — never extracts `apiKey` or credentials).
 */
export function parsePiCustomModelsJson(raw: string | undefined): AgentChatModelOption[] {
  if (!raw?.trim()) return []
  try {
    const root = asObj(JSON.parse(raw.replace(/^\uFEFF/, '')) as unknown)
    const providers = asObj(root?.providers)
    if (!providers) return []
    const out: AgentChatModelOption[] = []
    for (const [provider, cfg] of Object.entries(providers)) {
      const pObj = asObj(cfg)
      const list = Array.isArray(pObj?.models) ? pObj.models : []
      for (const rawModel of list) {
        const m = asObj(rawModel)
        const id = asStr(m?.id)?.trim()
        if (!id) continue
        const fullId = id.includes('/') ? id : `${provider}/${id}`
        const reasoning = m?.reasoning === true || m?.thinking === true
        out.push({
          id: fullId,
          label: asStr(m?.name)?.trim() || id,
          provider,
          group: `${provider} (custom)`,
          ...(reasoning ? { reasoningLevels: getDefaultEfforts('devterm') } : {})
        })
      }
    }
    return out
  } catch {
    return []
  }
}

/** Parse Claude Code's local settings (`~/.claude/settings.json` / `~/.claude.json`). */
export function parseClaudeLocalConfig(
  settingsRaw?: string,
  claudeJsonRaw?: string
): { currentModel?: string; currentEffort?: string; models: AgentChatModelOption[] } {
  let currentModel: string | undefined
  let currentEffort: string | undefined
  const models: AgentChatModelOption[] = []
  for (const raw of [settingsRaw, claudeJsonRaw]) {
    if (!raw?.trim()) continue
    try {
      const obj = asObj(JSON.parse(raw.replace(/^\uFEFF/, '')) as unknown)
      if (!obj) continue
      const m = asStr(obj.model)?.trim()
      if (m && !currentModel) currentModel = m
      const e = asStr(obj.effortLevel)?.trim() || asStr(obj.effort)?.trim()
      if (e && !currentEffort) currentEffort = e
    } catch {
      /* ignore */
    }
  }
  if (currentModel) {
    models.push({ id: currentModel, label: currentModel, group: 'Anthropic (CLI)' })
  }
  return { currentModel, currentEffort, models }
}

/** Parse Kimi Code's `~/.kimi-code/config.toml` for configured/custom models. */
export function parseKimiConfigToml(raw: string | undefined): {
  models: AgentChatModelOption[]
  currentModel?: string
} {
  if (!raw?.trim()) return { models: [] }
  const models: AgentChatModelOption[] = []
  let currentModel: string | undefined
  const defMatch = raw.match(/^\s*default_model\s*=\s*["']([^"'\r\n]+)["']/m)
  if (defMatch?.[1]?.trim()) currentModel = defMatch[1].trim()

  const sectionRe = /^\s*\[models\.["']?([^"'\]]+)["']?\]/gm
  let match: RegExpExecArray | null
  while ((match = sectionRe.exec(raw)) !== null) {
    const id = match[1].trim()
    if (id && !models.some((m) => m.id === id)) {
      models.push({ id, label: id, group: 'Moonshot (CLI)' })
    }
  }
  if (currentModel && !models.some((m) => m.id === currentModel)) {
    models.unshift({ id: currentModel, label: currentModel, group: 'Moonshot (CLI)' })
  }
  return { models, currentModel }
}

/** Parse Grok Build's `~/.grok/config.toml` for default & custom models. */
export function parseGrokConfigToml(raw: string | undefined): {
  models: AgentChatModelOption[]
  currentModel?: string
  currentEffort?: string
} {
  if (!raw?.trim()) return { models: [] }
  const models: AgentChatModelOption[] = []
  const mMatch = raw.match(/^\s*model\s*=\s*["']([^"'\r\n]+)["']/m)
  const currentModel = mMatch?.[1]?.trim() || undefined
  const eMatch = raw.match(/^\s*effort\s*=\s*["']([^"'\r\n]+)["']/m)
  const currentEffort = eMatch?.[1]?.trim() || undefined
  if (currentModel) {
    models.push({ id: currentModel, label: currentModel, group: 'xAI (CLI)' })
  }
  return { models, currentModel, currentEffort }
}

/** Parse Meta Muse Code's `settings.json` for configured model/effort. */
export function parseMuseSettingsJson(raw: string | undefined): {
  models: AgentChatModelOption[]
  currentModel?: string
  currentEffort?: string
} {
  if (!raw?.trim()) return { models: [] }
  try {
    const obj = asObj(JSON.parse(raw.replace(/^\uFEFF/, '')) as unknown)
    const currentModel = asStr(obj?.model)?.trim() || undefined
    const currentEffort = asStr(obj?.reasoning_effort)?.trim() || undefined
    const models: AgentChatModelOption[] = currentModel
      ? [{ id: currentModel, label: currentModel, group: 'Meta (CLI)' }]
      : []
    return { models, currentModel, currentEffort }
  } catch {
    return { models: [] }
  }
}

/** Parse OpenCode's `opencode.json` for default and custom provider models. */
export function parseOpencodeConfigJson(raw: string | undefined): {
  models: AgentChatModelOption[]
  currentModel?: string
} {
  if (!raw?.trim()) return { models: [] }
  try {
    const obj = asObj(JSON.parse(raw.replace(/^\uFEFF/, '')) as unknown)
    const currentModel = asStr(obj?.model)?.trim() || undefined
    const models: AgentChatModelOption[] = []
    if (currentModel) {
      const provider = currentModel.includes('/')
        ? currentModel.slice(0, currentModel.indexOf('/'))
        : undefined
      models.push({
        id: currentModel,
        label: currentModel,
        provider,
        group: inferModelGroup('opencode', currentModel, provider)
      })
    }
    const providers = asObj(obj?.provider)
    if (providers) {
      for (const [providerId, pVal] of Object.entries(providers)) {
        const pObj = asObj(pVal)
        const pModels = asObj(pObj?.models)
        if (!pModels) continue
        for (const [modelId, mVal] of Object.entries(pModels)) {
          const mObj = asObj(mVal)
          const id = modelId.includes('/') ? modelId : `${providerId}/${modelId}`
          models.push({
            id,
            label: asStr(mObj?.name)?.trim() || modelId,
            provider: providerId,
            group: `${providerId} (CLI)`
          })
        }
      }
    }
    return { models, currentModel }
  } catch {
    return { models: [] }
  }
}

const SKIP_MODEL_TOKENS = new Set([
  'model',
  'models',
  'id',
  'name',
  'provider',
  'available',
  'default',
  'current',
  'context',
  'max-out',
  'thinking',
  'images',
  'description',
  'tier',
  'status',
  'plan',
  'usage',
  'error',
  'warning',
  'tip',
  'note',
  'none',
  'total'
])

function looksLikeModelId(token: string): boolean {
  if (!token || token.length < 2 || token.length > 120) return false
  if (SKIP_MODEL_TOKENS.has(token.toLowerCase())) return false
  if (/^[-=*─═#|>]+$/.test(token)) return false
  if (token.startsWith('-') || token.startsWith('http://') || token.startsWith('https://')) {
    return false
  }
  return /^[a-zA-Z0-9][a-zA-Z0-9._:/@-]*$/.test(token)
}

/**
 * Parse stdout from live CLI model-listing commands:
 * - `agy models`
 * - `grok models`
 * - `opencode models`
 * - `cursor-agent --list-models`
 * - `muse exec --list-models`
 * - `pi --list-models`
 * - `kimi provider catalog list --json`
 */
export function parseCliModelListOutput(
  stdout: string,
  kind: AgentKind
): { models: AgentChatModelOption[]; currentModel?: string } {
  const clean = stripAnsiQuick(stdout).trim()
  if (!clean) return { models: [] }

  // 1. JSON output (e.g., `kimi provider catalog list --json` or future `--json` CLIs)
  if (clean.startsWith('[') || clean.startsWith('{')) {
    try {
      const parsed = JSON.parse(clean) as unknown
      const models: AgentChatModelOption[] = []
      let currentModel: string | undefined
      const visit = (item: unknown, parentProvider?: string) => {
        if (Array.isArray(item)) {
          for (const entry of item) visit(entry, parentProvider)
          return
        }
        const obj = asObj(item)
        if (!obj) {
          if (typeof item === 'string' && looksLikeModelId(item.trim())) {
            const id = item.trim()
            models.push({ id, label: id, group: inferModelGroup(kind, id, parentProvider) })
          }
          return
        }
        if (Array.isArray(obj.models)) {
          const prov = asStr(obj.provider)?.trim() || asStr(obj.id)?.trim() || parentProvider
          visit(obj.models, prov)
          return
        }
        if (Array.isArray(obj.data)) {
          visit(obj.data, parentProvider)
          return
        }
        if (Array.isArray(obj.providers)) {
          visit(obj.providers, parentProvider)
          return
        }
        const rawId =
          asStr(obj.slug)?.trim() ||
          asStr(obj.modelId)?.trim() ||
          asStr(obj.id)?.trim() ||
          asStr(obj.model)?.trim()
        if (!rawId || !looksLikeModelId(rawId)) return
        const provider = asStr(obj.provider)?.trim() || parentProvider
        const id =
          kind === 'opencode' && provider && !rawId.includes('/')
            ? `${provider}/${rawId}`
            : rawId
        const label =
          asStr(obj.display_name)?.trim() || asStr(obj.name)?.trim() || rawId
        if (obj.current === true || obj.default === true || obj.isDefault === true) {
          currentModel = id
        }
        models.push({
          id,
          label,
          provider,
          group: inferModelGroup(kind, id, provider)
        })
      }
      visit(parsed)
      if (models.length > 0) return { models: mergeModels(models, []), currentModel }
    } catch {
      /* fall through to line parser */
    }
  }

  // 2. Line-by-line parser covering tables, bullet lists, `id - Label (current)`, and `provider/model`
  const models: AgentChatModelOption[] = []
  let currentModel: string | undefined
  const lines = clean.split(/\r?\n/)

  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    if (!trimmed) continue
    if (/^[-=*─═+|┌┐└┘├┤┬┴┼\s]+$/.test(trimmed)) continue
    if (/^(?:available models|models|usage|tip:|note:|loading|no models)/i.test(trimmed)) continue

    // `pi --list-models` tabular format: `provider   model   context   max-out   thinking   images`
    if (kind === 'pi' || kind === 'devterm') {
      const cols = trimmed.split(/\s+/)
      if (cols.length >= 2 && cols[0].toLowerCase() !== 'provider') {
        const provider = cols[0]
        const model = cols[1]
        if (looksLikeModelId(provider) && looksLikeModelId(model)) {
          const thinking = cols.some((c) => c.toLowerCase() === 'yes' || c.toLowerCase() === 'true')
          models.push({
            id: `${provider}/${model}`,
            label: model,
            provider,
            group: `${provider} (CLI)`,
            ...(thinking ? { reasoningLevels: getDefaultEfforts(kind) } : {})
          })
          continue
        }
      }
    }

    // Strip leading bullets / current markers (`*`, `•`, `▸`, `>`, `✓`, `- `)
    const isMarkedCurrent =
      /^[•*▸>✓●]\s/.test(trimmed) || /\((?:current|default|active)\)/i.test(trimmed)
    const stripped = trimmed.replace(/^[•*▸>✓●-]\s+/, '').trim()
    if (!stripped) continue

    // `id - Display Label (current)` (used by cursor-agent --list-models, agy models, grok models)
    const dashMatch = stripped.match(/^([^\s]+)\s+[-–—]\s+(.+)$/)
    if (dashMatch) {
      const id = dashMatch[1].trim()
      if (!looksLikeModelId(id)) continue
      const label = dashMatch[2]
        .replace(/\s*\((?:current|default|active)\)\s*/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim()
      if (isMarkedCurrent && !currentModel) currentModel = id
      const provider = id.includes('/') ? id.slice(0, id.indexOf('/')) : undefined
      models.push({
        id,
        label: label || id,
        provider,
        group: inferModelGroup(kind, id, provider)
      })
      continue
    }

    // Whitespace / column separated: `model-id   Display Name ...` or bare `provider/model`
    const firstToken = stripped.split(/\s+/)[0]
    if (!looksLikeModelId(firstToken)) continue
    // For single-token lines, require either a slash, digit, dash, underscore, or `auto`
    // so prose sentences like "Run login first" are never mistaken for model IDs.
    const rest = stripped.slice(firstToken.length).trim()
    const looksStructured =
      firstToken.includes('/') ||
      firstToken.includes('-') ||
      firstToken.includes('_') ||
      /\d/.test(firstToken) ||
      firstToken === 'auto' ||
      firstToken === 'sonnet' ||
      firstToken === 'opus' ||
      firstToken === 'haiku'
    if (!looksStructured) continue
    // Ignore obvious CLI error/help lines (e.g. `cursor-agent: command not found`)
    if (firstToken.endsWith(':')) continue

    const cleanRest = rest
      .replace(/\s*\((?:current|default|active)\)\s*/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim()
    const provider = firstToken.includes('/') ? firstToken.slice(0, firstToken.indexOf('/')) : undefined
    if (isMarkedCurrent && !currentModel) currentModel = firstToken
    models.push({
      id: firstToken,
      label: cleanRest && cleanRest.length <= 48 && !cleanRest.includes('  ') ? cleanRest : firstToken,
      provider,
      group: inferModelGroup(kind, firstToken, provider)
    })
  }

  return { models: mergeModels(models, []), currentModel }
}

async function readTextSafe(filePath: string): Promise<string | undefined> {
  try {
    return await fs.readFile(filePath, 'utf8')
  } catch {
    return undefined
  }
}

async function runLocalProbe(
  bin: string,
  args: string[],
  extraEnv?: Record<string, string>
): Promise<string> {
  if (!bin) return ''
  const env = withBinDirOnPath({ ...extraEnv }, bin)
  const mergedEnv = { ...process.env, ...env }
  try {
    if (process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(bin)) {
      const cmdLine = buildWindowsCmdLine(bin, args)
      const { stdout } = await execFileAsync(
        process.env.ComSpec || 'cmd.exe',
        ['/d', '/s', '/c', cmdLine],
        {
          encoding: 'utf8',
          timeout: CLI_PROBE_TIMEOUT_MS,
          maxBuffer: 2 * 1024 * 1024,
          windowsHide: true,
          windowsVerbatimArguments: true,
          env: mergedEnv
        }
      )
      return stdout
    }
    const { stdout } = await execFileAsync(bin, args, {
      encoding: 'utf8',
      timeout: CLI_PROBE_TIMEOUT_MS,
      maxBuffer: 2 * 1024 * 1024,
      windowsHide: true,
      env: mergedEnv
    })
    return stdout
  } catch {
    return ''
  }
}

/**
 * Discover custom project/user slash commands (e.g. `.claude/commands/*.md`,
 * `~/.claude/commands/*.md`, `.cursor/commands/*.md`, `.agents/skills/<name>/SKILL.md`).
 */
export async function discoverLocalCustomSlashCommands(
  cwd?: string,
  kind?: AgentKind
): Promise<AgentChatSlashCommand[]> {
  const found: AgentChatSlashCommand[] = []
  const home = homedir()

  const scanMdDir = async (dir: string, source: 'agent' | 'skill', prefix = '') => {
    let entries
    try {
      entries = await fs.readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const ent of entries) {
      if (found.length >= 60) break
      if (ent.isFile() && ent.name.endsWith('.md')) {
        const base = ent.name.slice(0, -3).trim()
        if (!base || base.startsWith('.')) continue
        const fullName = prefix ? `${prefix}:${base}` : base
        let desc = source === 'skill' ? 'Project skill' : 'Custom command'
        try {
          const head = (await fs.readFile(join(dir, ent.name), 'utf8')).slice(0, 600)
          const fmDesc = head.match(/^\s*description\s*:\s*["']?([^\r\n"']+)["']?/m)
          const firstLine = head
            .split(/\r?\n/)
            .map((l) => l.trim())
            .find((l) => l && !l.startsWith('---') && !l.startsWith('#'))
          desc = (fmDesc?.[1] || firstLine || desc).slice(0, 90)
        } catch {
          /* ignore */
        }
        found.push({ name: fullName, description: desc, source })
      }
    }
  }

  const scanSkillsDir = async (dir: string) => {
    let entries
    try {
      entries = await fs.readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const ent of entries) {
      if (found.length >= 60) break
      if (!ent.isDirectory() || ent.name.startsWith('.')) continue
      const skillFile = join(dir, ent.name, 'SKILL.md')
      const head = (await readTextSafe(skillFile))?.slice(0, 600)
      if (!head) continue
      const fmDesc = head.match(/^\s*description\s*:\s*["']?([^\r\n"']+)["']?/m)
      found.push({
        name: ent.name,
        description: (fmDesc?.[1] || 'Workspace skill').slice(0, 90),
        source: 'skill'
      })
    }
  }

  const tasks: Promise<void>[] = []
  if (kind === 'claude' || !kind) {
    tasks.push(scanMdDir(join(home, '.claude', 'commands'), 'agent'))
    if (cwd) tasks.push(scanMdDir(join(cwd, '.claude', 'commands'), 'agent'))
  }
  if (kind === 'cursor' && cwd) {
    tasks.push(scanMdDir(join(cwd, '.cursor', 'commands'), 'agent'))
  }
  if (cwd) {
    tasks.push(scanSkillsDir(join(cwd, '.agents', 'skills')))
    tasks.push(scanSkillsDir(join(cwd, '.claude', 'skills')))
  }
  await Promise.all(tasks)
  return found
}

async function discoverLocalCatalog(
  kind: AgentKind,
  cwd?: string
): Promise<DiscoveredCliCatalog> {
  const home = homedir()
  let models: AgentChatModelOption[] = []
  let currentModel: string | undefined
  let currentEffort: string | undefined

  const commandsPromise = discoverLocalCustomSlashCommands(cwd, kind)

  switch (kind) {
    case 'devterm': {
      const piDir = process.env.PI_CODING_AGENT_DIR || join(home, '.pi', 'agent')
      const [customRaw, settingsRaw] = await Promise.all([
        readTextSafe(join(piDir, 'models.json')),
        readTextSafe(join(piDir, 'settings.json'))
      ])
      models = parsePiCustomModelsJson(customRaw)
      if (settingsRaw) {
        try {
          const st = asObj(JSON.parse(settingsRaw))
          const defProv = asStr(st?.defaultProvider)?.trim()
          const defModel = asStr(st?.defaultModel)?.trim()
          if (defModel) currentModel = defProv && !defModel.includes('/') ? `${defProv}/${defModel}` : defModel
          currentEffort = asStr(st?.defaultThinkingLevel)?.trim() || undefined
        } catch {
          /* ignore */
        }
      }
      break
    }

    case 'pi': {
      const piDir = process.env.PI_CODING_AGENT_DIR || join(home, '.pi', 'agent')
      const [bin, customRaw] = await Promise.all([
        resolvePiBin().catch(() => ''),
        readTextSafe(join(piDir, 'models.json'))
      ])
      const cliOut = isAbsoluteOrRelPath(bin) ? await runLocalProbe(bin, ['--list-models']) : ''
      const parsed = parseCliModelListOutput(cliOut, 'pi')
      models = mergeModels(parsed.models, parsePiCustomModelsJson(customRaw))
      currentModel = parsed.currentModel
      break
    }

    case 'codex': {
      const codexHome = process.env.CODEX_HOME?.trim() || join(home, '.codex')
      const [cacheRaw, configRaw] = await Promise.all([
        readTextSafe(join(codexHome, 'models_cache.json')),
        readTextSafe(join(codexHome, 'config.toml'))
      ])
      const parsed = parseCodexModelsCache(cacheRaw, configRaw)
      models = parsed.models
      currentModel = parsed.currentModel
      currentEffort = parsed.currentEffort
      break
    }

    case 'claude': {
      const [settingsRaw, claudeJsonRaw] = await Promise.all([
        readTextSafe(join(home, '.claude', 'settings.json')),
        readTextSafe(join(home, '.claude.json'))
      ])
      const parsed = parseClaudeLocalConfig(settingsRaw, claudeJsonRaw)
      models = parsed.models
      currentModel = parsed.currentModel
      currentEffort = parsed.currentEffort
      break
    }

    case 'antigravity': {
      const bin = await resolveAntigravityBin().catch(() => '')
      const cliOut = isAbsoluteOrRelPath(bin) ? await runLocalProbe(bin, ['models']) : ''
      const parsed = parseCliModelListOutput(cliOut, 'antigravity')
      models = parsed.models
      currentModel = parsed.currentModel
      break
    }

    case 'opencode': {
      const [bin, cfgRaw] = await Promise.all([
        resolveOpencodeBin().catch(() => ''),
        readTextSafe(join(home, '.config', 'opencode', 'opencode.json'))
      ])
      const cliOut = isAbsoluteOrRelPath(bin) ? await runLocalProbe(bin, ['models']) : ''
      const fromCli = parseCliModelListOutput(cliOut, 'opencode')
      const fromCfg = parseOpencodeConfigJson(cfgRaw)
      models = mergeModels(fromCli.models, fromCfg.models)
      currentModel = fromCli.currentModel ?? fromCfg.currentModel
      break
    }

    case 'cursor': {
      const bin = resolveCursorBin()
      const cliOut = isAbsoluteOrRelPath(bin) ? await runLocalProbe(bin, ['--list-models']) : ''
      const parsed = parseCliModelListOutput(cliOut, 'cursor')
      models = parsed.models
      currentModel = parsed.currentModel
      break
    }

    case 'grok': {
      const grokHome = process.env.GROK_HOME?.trim() || join(home, '.grok')
      const bin = resolveGrokBin()
      const [cliOut, tomlRaw] = await Promise.all([
        isAbsoluteOrRelPath(bin)
          ? runLocalProbe(bin, ['--no-auto-update', 'models'], { GROK_FOLDER_TRUST: '0' })
          : Promise.resolve(''),
        readTextSafe(join(grokHome, 'config.toml'))
      ])
      const fromCli = parseCliModelListOutput(cliOut, 'grok')
      const fromCfg = parseGrokConfigToml(tomlRaw)
      models = mergeModels(fromCli.models, fromCfg.models)
      currentModel = fromCli.currentModel ?? fromCfg.currentModel
      currentEffort = fromCfg.currentEffort
      break
    }

    case 'kimi': {
      const kimiHome = process.env.KIMI_CODE_HOME?.trim() || join(home, '.kimi-code')
      const [bin, tomlRaw] = await Promise.all([
        resolveKimiBin().catch(() => ''),
        readTextSafe(join(kimiHome, 'config.toml'))
      ])
      const cliOut = isAbsoluteOrRelPath(bin)
        ? await runLocalProbe(bin, ['provider', 'catalog', 'list', '--json'])
        : ''
      const fromCli = parseCliModelListOutput(cliOut, 'kimi')
      const fromCfg = parseKimiConfigToml(tomlRaw)
      models = mergeModels(fromCli.models, fromCfg.models)
      currentModel = fromCli.currentModel ?? fromCfg.currentModel
      break
    }

    case 'muse': {
      const xdg = process.env.XDG_CONFIG_HOME?.trim() || join(home, '.config')
      const [bin, settingsRaw] = await Promise.all([
        resolveMuseBin().catch(() => ''),
        readTextSafe(join(xdg, 'muse', 'settings.json'))
      ])
      const cliOut = isAbsoluteOrRelPath(bin)
        ? await runLocalProbe(bin, ['exec', '--list-models'], { MUSE_NO_AUTO_UPDATE: '1' })
        : ''
      const fromCli = parseCliModelListOutput(cliOut, 'muse')
      const fromCfg = parseMuseSettingsJson(settingsRaw)
      models = mergeModels(fromCli.models, fromCfg.models)
      currentModel = fromCli.currentModel ?? fromCfg.currentModel
      currentEffort = fromCfg.currentEffort
      break
    }
  }

  const commands = await commandsPromise
  return {
    models,
    currentModel,
    currentEffort,
    commands,
    discoveredAt: Date.now()
  }
}

async function discoverRemoteNativeCatalog(
  ssh: SSHManager,
  sessionId: string,
  kind: AgentKind,
  cwd?: string
): Promise<DiscoveredCliCatalog> {
  const ctx: HostContext | undefined = ssh.getContext(sessionId)
  if (!ctx) {
    return { models: [], commands: [], discoveredAt: Date.now() }
  }
  const isWin = ctx.os === 'windows'

  const runRemoteCli = async (
    bin: string,
    args: string[],
    fallbackBin?: string,
    env?: Record<string, string>
  ): Promise<string> => {
    const cmd = buildRemoteChatShellCommand({ os: ctx.os, cwd, bin, fallbackBin, args, env })
    const res = await ssh.exec(sessionId, cmd, CLI_PROBE_TIMEOUT_MS).catch(() => null)
    return res && res.code === 0 ? res.stdout : ''
  }

  const readRemoteFile = async (posixPath: string, winPath: string): Promise<string | undefined> => {
    const cmd = isWin
      ? `powershell.exe -NoLogo -NoProfile -NonInteractive -Command "if (Test-Path '${winPath}') { Get-Content -Raw -Encoding UTF8 '${winPath}' }"`
      : `cat ${posixPath} 2>/dev/null || true`
    const res = await ssh.exec(sessionId, cmd, 3500).catch(() => null)
    return res?.stdout?.trim() ? res.stdout : undefined
  }

  let models: AgentChatModelOption[] = []
  let currentModel: string | undefined
  let currentEffort: string | undefined

  switch (kind) {
    case 'pi': {
      const out = await runRemoteCli('pi', ['--list-models'])
      const parsed = parseCliModelListOutput(out, 'pi')
      models = parsed.models
      currentModel = parsed.currentModel
      break
    }
    case 'codex': {
      const [cacheRaw, configRaw] = await Promise.all([
        readRemoteFile('$HOME/.codex/models_cache.json', '$HOME\\.codex\\models_cache.json'),
        readRemoteFile('$HOME/.codex/config.toml', '$HOME\\.codex\\config.toml')
      ])
      const parsed = parseCodexModelsCache(cacheRaw, configRaw)
      models = parsed.models
      currentModel = parsed.currentModel
      currentEffort = parsed.currentEffort
      break
    }
    case 'claude': {
      const settingsRaw = await readRemoteFile(
        '$HOME/.claude/settings.json',
        '$HOME\\.claude\\settings.json'
      )
      const parsed = parseClaudeLocalConfig(settingsRaw)
      models = parsed.models
      currentModel = parsed.currentModel
      currentEffort = parsed.currentEffort
      break
    }
    case 'antigravity': {
      const out = await runRemoteCli('agy', ['models'], 'antigravity')
      const parsed = parseCliModelListOutput(out, 'antigravity')
      models = parsed.models
      currentModel = parsed.currentModel
      break
    }
    case 'opencode': {
      const out = await runRemoteCli('opencode', ['models'])
      const parsed = parseCliModelListOutput(out, 'opencode')
      models = parsed.models
      currentModel = parsed.currentModel
      break
    }
    case 'cursor': {
      const out = await runRemoteCli('cursor-agent', ['--list-models'], 'agent')
      const parsed = parseCliModelListOutput(out, 'cursor')
      models = parsed.models
      currentModel = parsed.currentModel
      break
    }
    case 'grok': {
      const out = await runRemoteCli('grok', ['--no-auto-update', 'models'], undefined, {
        GROK_FOLDER_TRUST: '0'
      })
      const parsed = parseCliModelListOutput(out, 'grok')
      models = parsed.models
      currentModel = parsed.currentModel
      break
    }
    case 'kimi': {
      const [out, tomlRaw] = await Promise.all([
        runRemoteCli('kimi', ['provider', 'catalog', 'list', '--json']),
        readRemoteFile('$HOME/.kimi-code/config.toml', '$HOME\\.kimi-code\\config.toml')
      ])
      const fromCli = parseCliModelListOutput(out, 'kimi')
      const fromCfg = parseKimiConfigToml(tomlRaw)
      models = mergeModels(fromCli.models, fromCfg.models)
      currentModel = fromCli.currentModel ?? fromCfg.currentModel
      break
    }
    case 'muse': {
      const out = await runRemoteCli('muse', ['exec', '--list-models'], undefined, {
        MUSE_NO_AUTO_UPDATE: '1'
      })
      const parsed = parseCliModelListOutput(out, 'muse')
      models = parsed.models
      currentModel = parsed.currentModel
      break
    }
    default:
      break
  }

  return {
    models,
    currentModel,
    currentEffort,
    commands: [],
    discoveredAt: Date.now()
  }
}

/**
 * Discover live CLI models, active CLI default model/effort, and custom slash
 * commands for either a local/bridge agent or a `remote-native` SSH agent.
 * Cached for 60s per `(scope, kind, cwd)` and bypassable via `forceRefresh`.
 */
export async function discoverCliCatalog(opts: {
  sessionId: string
  kind: AgentKind
  sessionKind: 'local' | 'remote'
  executionMode: AgentExecutionMode
  cwd?: string
  ssh?: SSHManager
  forceRefresh?: boolean
}): Promise<DiscoveredCliCatalog> {
  const isRemoteNative =
    opts.sessionKind === 'remote' &&
    opts.executionMode === 'remote-native' &&
    opts.kind !== 'devterm' &&
    Boolean(opts.ssh)

  const scope = isRemoteNative ? `remote:${opts.sessionId}` : 'local'
  const cacheKey = `${scope}:${opts.kind}:${opts.cwd ?? ''}`
  const now = Date.now()
  const cached = !opts.forceRefresh ? discoveryCache.get(cacheKey) : undefined
  if (cached && now - cached.discoveredAt < DISCOVERY_TTL_MS) {
    return cached
  }

  const result = isRemoteNative
    ? await discoverRemoteNativeCatalog(opts.ssh!, opts.sessionId, opts.kind, opts.cwd)
    : await discoverLocalCatalog(opts.kind, opts.cwd)

  discoveryCache.set(cacheKey, result)
  return {
    ...result,
    commands: mergeCommands(result.commands, [])
  }
}
