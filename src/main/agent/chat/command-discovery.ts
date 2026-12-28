import { promises as fs } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import { isCustomAgentKind } from '@shared/types'
import type { AgentChatSlashCommand, AgentKind, BuiltinAgentKind, HostContext } from '@shared/types'
import type { SSHManager } from '../../ssh/manager'
import { shQuote } from '../../utils/shell-quote'

const DISCOVERY_TTL_MS = 60_000
const REMOTE_SCAN_TIMEOUT_MS = 6000
const HEAD_BYTES = 2048
const MAX_COMMANDS = 200
const MAX_BODY_CHARS = 64 * 1024
const RECORD = '@@DEVTERM-CMD@@'

type Scope = 'project' | 'personal'
type FileType = 'command' | 'skill'

/** A command or skill file, with enough information to run it on any agent. */
export interface DiscoveredCommand extends AgentChatSlashCommand {
  scope: Scope
  /** Which machine holds `path`. */
  origin: 'local' | 'remote'
  path: string
}

interface CommandRoot {
  scope: Scope
  type: FileType
  /** Slash-separated path relative to the project folder or the home directory. */
  dir: string
}

const SHARED_SKILL_DIRS = ['.agents/skills', '.claude/skills']

/** Folders each CLI documents for user commands, listed per scope. */
const COMMAND_DIRS: Record<
  BuiltinAgentKind,
  { project: string[]; personal: string[]; skills: string[] }
> = {
  devterm: { project: ['.pi/prompts'], personal: ['.pi/agent/prompts'], skills: ['.pi/skills'] },
  pi: { project: ['.pi/prompts'], personal: ['.pi/agent/prompts'], skills: ['.pi/skills'] },
  claude: { project: ['.claude/commands'], personal: ['.claude/commands'], skills: [] },
  codex: { project: ['.codex/prompts'], personal: ['.codex/prompts'], skills: ['.codex/skills'] },
  opencode: {
    project: ['.opencode/command', '.opencode/commands'],
    personal: ['.config/opencode/command', '.config/opencode/commands'],
    skills: ['.opencode/skill', '.opencode/skills']
  },
  cursor: {
    project: ['.cursor/commands'],
    personal: ['.cursor/commands'],
    skills: ['.cursor/skills']
  },
  antigravity: {
    project: ['.agents/workflows', '.agent/workflows'],
    personal: ['.gemini/antigravity/global_workflows'],
    skills: ['.agent/skills']
  },
  kimi: { project: [], personal: [], skills: ['.kimi/skills'] },
  grok: { project: [], personal: [], skills: ['.grok/skills'] },
  muse: { project: [], personal: [], skills: ['.muse/skills'] }
}

export function commandRootsFor(kind: AgentKind, scopes: readonly Scope[]): CommandRoot[] {
  const dirs = isCustomAgentKind(kind)
    ? { project: [], personal: [], skills: [] }
    : COMMAND_DIRS[kind]
  const roots: CommandRoot[] = []
  // Project roots first: a project command wins over a personal one with the same name.
  for (const scope of ['project', 'personal'] as const) {
    if (!scopes.includes(scope)) continue
    for (const dir of dirs[scope]) roots.push({ scope, type: 'command', dir })
    for (const dir of [...dirs.skills, ...SHARED_SKILL_DIRS])
      roots.push({ scope, type: 'skill', dir })
    if (scope === 'personal' && (kind === 'pi' || kind === 'devterm')) {
      roots.push({ scope, type: 'skill', dir: '.pi/agent/skills' })
    }
  }
  return roots
}

function unquote(value: string): string {
  const v = value.trim()
  const q = v[0]
  return (q === '"' || q === "'") && v.length > 1 && v.endsWith(q) ? v.slice(1, -1).trim() : v
}

/** Read one scalar from YAML frontmatter, including `>` / `|` block scalars. */
function frontmatterValue(lines: readonly string[], key: string): string | undefined {
  const idx = lines.findIndex((l) => l.toLowerCase().startsWith(`${key}:`))
  if (idx < 0) return undefined
  const inline = lines[idx].slice(key.length + 1).trim()
  if (inline && !/^[>|][+-]?$/.test(inline)) return unquote(inline)
  const block: string[] = []
  for (const line of lines.slice(idx + 1)) {
    if (line.trim() && !/^\s/.test(line)) break
    if (line.trim()) block.push(line.trim())
  }
  return block.join(' ') || undefined
}

function splitFrontmatter(text: string): { meta: string[]; body: string } {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/)
  if (lines[0]?.trim() !== '---') return { meta: [], body: lines.join('\n') }
  const end = lines.findIndex((l, i) => i > 0 && l.trim() === '---')
  // A truncated head can cut the block before its closing fence.
  if (end < 0) return { meta: lines.slice(1), body: '' }
  return { meta: lines.slice(1, end), body: lines.slice(end + 1).join('\n') }
}

/** Turn one command/skill file head into a menu entry; null when it is not user-invocable. */
export function parseCommandFile(
  file: { type: FileType; scope: Scope; origin: 'local' | 'remote'; relPath: string; path: string },
  head: string
): DiscoveredCommand | null {
  const segments = file.relPath.replace(/\\/g, '/').split('/').filter(Boolean)
  const name =
    file.type === 'skill' ? segments[segments.length - 2] : segments.join(':').replace(/\.md$/i, '')
  if (!name || !/^[a-zA-Z0-9][a-zA-Z0-9_:.-]*$/.test(name)) return null
  const { meta, body } = splitFrontmatter(head)
  if (frontmatterValue(meta, 'user-invocable')?.toLowerCase() === 'false') return null
  const firstLine = body
    .split('\n')
    .map((l) => l.replace(/^#+\s*/, '').trim())
    .find(Boolean)
  const description =
    frontmatterValue(meta, 'description') ||
    firstLine ||
    (file.type === 'skill' ? 'Skill' : 'Custom command')
  return {
    name,
    description: description.replace(/\s+/g, ' ').slice(0, 240),
    source: file.type === 'skill' ? 'skill' : 'agent',
    argsHint: frontmatterValue(meta, 'argument-hint')?.slice(0, 80),
    scope: file.scope,
    origin: file.origin,
    path: file.path
  }
}

function dedupe(list: Iterable<DiscoveredCommand | null>): DiscoveredCommand[] {
  const byName = new Map<string, DiscoveredCommand>()
  for (const cmd of list) {
    if (!cmd || byName.size >= MAX_COMMANDS) continue
    const key = cmd.name.toLowerCase()
    if (!byName.has(key)) byName.set(key, cmd)
  }
  return [...byName.values()]
}

async function readHead(path: string): Promise<string | undefined> {
  let handle: fs.FileHandle | undefined
  try {
    handle = await fs.open(path, 'r')
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(HEAD_BYTES), 0, HEAD_BYTES, 0)
    return buffer.toString('utf8', 0, bytesRead)
  } catch {
    return undefined
  } finally {
    await handle?.close().catch(() => undefined)
  }
}

/** Candidate files under a root: commands may nest one level (`git/pr.md` → `git:pr`). */
async function listRootFiles(base: string, type: FileType): Promise<string[]> {
  const list = (dir: string) => fs.readdir(dir, { withFileTypes: true }).catch(() => [])
  const out: string[] = []
  const entries = (await list(base)).sort((a, b) => a.name.localeCompare(b.name))
  for (const ent of entries.slice(0, MAX_COMMANDS)) {
    if (ent.name.startsWith('.')) continue
    // Skill folders are often symlinks, so anything that is not a plain file is tried.
    if (type === 'skill') {
      if (!ent.isFile()) out.push(`${ent.name}/SKILL.md`)
    } else if (/\.md$/i.test(ent.name)) {
      out.push(ent.name)
    } else if (ent.isDirectory()) {
      for (const child of await list(join(base, ent.name))) {
        if (/\.md$/i.test(child.name)) out.push(`${ent.name}/${child.name}`)
      }
    }
  }
  return out.slice(0, MAX_COMMANDS)
}

export async function scanLocalCommands(
  kind: AgentKind,
  cwd: string | undefined,
  home = homedir()
): Promise<DiscoveredCommand[]> {
  const found = await Promise.all(
    commandRootsFor(kind, cwd ? ['project', 'personal'] : ['personal']).map(async (root) => {
      const base = join(root.scope === 'project' ? cwd! : home, ...root.dir.split('/'))
      const files = await listRootFiles(base, root.type)
      return Promise.all(
        files.map(async (relPath) => {
          const path = join(base, ...relPath.split('/'))
          const head = await readHead(path)
          return head === undefined
            ? null
            : parseCommandFile({ ...root, origin: 'local', relPath, path }, head)
        })
      )
    })
  )
  return dedupe(found.flat())
}

/** One read-only command that prints a marker line plus the head of every candidate file. */
export function buildRemoteScanCommand(
  os: HostContext['os'],
  roots: readonly CommandRoot[],
  cwd: string | undefined
): string {
  if (os === 'windows') {
    const q = (v: string) => `'${v.replace(/'/g, "''")}'`
    const list = roots
      .map((r) => `${r.scope}|${r.type}|${r.dir.replace(/\//g, '\\')}`)
      .map(q)
      .join(',')
    const script = [
      '[Console]::OutputEncoding=[Text.Encoding]::UTF8',
      "$ErrorActionPreference='SilentlyContinue'",
      `$cwd=${q(cwd ?? '')};$n=0`,
      `foreach($r in @(${list})){$p=$r.Split('|')`,
      "if($p[0] -eq 'project'){if(!$cwd){continue};$b=Join-Path $cwd $p[2]}else{$b=Join-Path $HOME $p[2]}",
      'if(!(Test-Path -LiteralPath $b)){continue};$b=(Get-Item -LiteralPath $b -Force).FullName',
      'if($p[1] -eq \'skill\'){$g=@("$b\\*\\SKILL.md")}else{$g=@("$b\\*.md","$b\\*\\*.md")}',
      `foreach($f in Get-ChildItem -Path $g -File){if($n -ge ${MAX_COMMANDS}){break};$n++`,
      '$t=[string](Get-Content -LiteralPath $f.FullName -Raw -Encoding UTF8)',
      `if($t.Length -gt ${HEAD_BYTES}){$t=$t.Substring(0,${HEAD_BYTES})}`,
      `"${RECORD}\`t$($p[0])\`t$($p[1])\`t$($f.FullName.Substring($b.Length+1))\`t$($f.FullName)";$t}}`
    ].join('\n')
    const encoded = Buffer.from(script, 'utf16le').toString('base64')
    return `powershell.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand ${encoded}`
  }

  const script = [
    'n=0',
    'scan() {',
    '  [ -d "$3" ] || return 0',
    '  if [ "$2" = skill ]; then set -- "$1" "$2" "$3" "$3"/*/SKILL.md; else set -- "$1" "$2" "$3" "$3"/*.md "$3"/*/*.md; fi',
    '  s=$1; t=$2; b=$3; shift 3',
    '  for f in "$@"; do',
    `    [ -f "$f" ] && [ -r "$f" ] && [ "$n" -lt ${MAX_COMMANDS} ] || continue`,
    '    n=$((n+1))',
    `    printf '\\n${RECORD}\\t%s\\t%s\\t%s\\t%s\\n' "$s" "$t" "\${f#"$b"/}" "$f"`,
    `    head -c ${HEAD_BYTES} "$f"`,
    '  done',
    '}',
    ...roots
      .filter((r) => r.scope === 'personal' || cwd)
      .map((r) =>
        r.scope === 'project'
          ? `scan project ${r.type} ${shQuote(`${cwd!.replace(/\/+$/, '')}/${r.dir}`)}`
          : `scan personal ${r.type} "$HOME/${r.dir}"`
      )
  ].join('\n')
  return `sh -c ${shQuote(script)}`
}

export function parseRemoteScanOutput(stdout: string): DiscoveredCommand[] {
  const records = stdout.replace(/\r\n/g, '\n').split(`${RECORD}\t`).slice(1)
  return dedupe(
    records.map((record) => {
      const nl = record.indexOf('\n')
      const [scope, type, relPath, path] = (nl < 0 ? record : record.slice(0, nl)).split('\t')
      if (!relPath || !path) return null
      if (scope !== 'project' && scope !== 'personal') return null
      if (type !== 'command' && type !== 'skill') return null
      return parseCommandFile(
        { scope, type, relPath, path, origin: 'remote' },
        nl < 0 ? '' : record.slice(nl + 1)
      )
    })
  )
}

const cache = new Map<string, { at: number; result: Promise<DiscoveredCommand[]> }>()

/**
 * Find custom commands and skills for a chat session. Agents that run on the
 * SSH host are scanned there. Agents that run locally against a remote host use
 * personal files from this machine and project files from the host.
 */
export function discoverCustomCommands(opts: {
  sessionId: string
  kind: AgentKind
  sessionKind: 'local' | 'remote'
  runsOnHost: boolean
  cwd?: string
  ssh?: SSHManager
  forceRefresh?: boolean
}): Promise<DiscoveredCommand[]> {
  const { sessionId, kind, cwd, ssh } = opts
  const remote = opts.sessionKind === 'remote'
  const key = [remote ? sessionId : 'local', opts.runsOnHost, kind, cwd ?? ''].join('\0')
  const hit = cache.get(key)
  if (hit && !opts.forceRefresh && Date.now() - hit.at < DISCOVERY_TTL_MS) return hit.result

  const scanRemote = async (): Promise<DiscoveredCommand[]> => {
    const ctx = ssh?.getContext(sessionId)
    if (!ssh || !ctx) return []
    const roots = commandRootsFor(kind, opts.runsOnHost ? ['project', 'personal'] : ['project'])
    const cmd = buildRemoteScanCommand(ctx.os, roots, cwd)
    const res = await ssh.exec(sessionId, cmd, REMOTE_SCAN_TIMEOUT_MS)
    if (res.timedOut) cache.delete(key)
    return parseRemoteScanOutput(res.stdout)
  }

  const scan = async (): Promise<DiscoveredCommand[]> => {
    if (!remote) return scanLocalCommands(kind, cwd)
    if (opts.runsOnHost) return scanRemote()
    const [host, local] = await Promise.all([
      scanRemote().catch(() => {
        cache.delete(key)
        return []
      }),
      scanLocalCommands(kind, undefined)
    ])
    return dedupe([...host, ...local])
  }

  const result = scan().catch(() => {
    cache.delete(key)
    return []
  })
  if (cache.size > 100) cache.clear()
  cache.set(key, { at: Date.now(), result })
  return result
}

/** Fill Claude-style `$ARGUMENTS` / `$1` placeholders, or append the arguments. */
export function fillCommandArguments(body: string, args: string): string {
  const words = args.split(/\s+/).filter(Boolean)
  let used = false
  const filled = body.replace(/\$(ARGUMENTS\b|[1-9]\b)/g, (_m, token: string) => {
    used = true
    return token === 'ARGUMENTS' ? args : (words[Number(token) - 1] ?? '')
  })
  return !used && args ? `${filled.trimEnd()}\n\nArguments: ${args}` : filled
}

/**
 * Prompt for a custom command on a CLI that does not run it natively in
 * headless mode. Host files are referenced by path because the agent already
 * reads that host; local files are inlined.
 */
export async function expandCustomCommand(cmd: DiscoveredCommand, args: string): Promise<string> {
  const what = cmd.source === 'skill' ? 'skill' : 'command'
  const tail = args ? `\n\nArguments: ${args}` : ''
  const byPath = `Read the ${what} file ${cmd.path} and follow its instructions now.${tail}`
  if (cmd.origin === 'remote') return byPath
  try {
    const text = await fs.readFile(cmd.path, 'utf8')
    if (text.length > MAX_BODY_CHARS) return byPath
    const body = fillCommandArguments(splitFrontmatter(text).body.trim(), args)
    if (!body) return byPath
    return cmd.source === 'skill'
      ? `Use the "${cmd.name}" skill. Its instructions, from ${cmd.path}:\n\n${body}`
      : body
  } catch {
    return byPath
  }
}
