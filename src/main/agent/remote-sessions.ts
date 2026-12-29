import { basename } from 'path'
import type { AgentKind, HostContext } from '@shared/types'
import type { RemoteDiscoveredSessionInput } from './session-history'
import { shQuote } from '../utils/shell-quote'

export const REMOTE_SCAN_MARKER = 'DT_AGENT_SESSION'
const MAX_REMOTE_SESSIONS = 40
const MAX_REMOTE_TRANSCRIPT_BYTES = 512 * 1024

export interface RemoteScanHostMeta {
  hostKey: string
  hostLabel: string
  connectionId?: string
}

export interface RemoteExecLike {
  getContext: (sessionId: string) => HostContext | undefined
  exec: (
    sessionId: string,
    command: string,
    timeoutMs?: number
  ) => Promise<{ stdout: string; stderr: string; code: number | null; timedOut: boolean }>
}

const KNOWN_KINDS = new Set<AgentKind>(['claude', 'codex', 'pi', 'kimi', 'devterm'])

function normalizeRemoteKind(raw: string): AgentKind | null {
  const lower = raw.trim().toLowerCase()
  if (KNOWN_KINDS.has(lower as AgentKind)) return lower as AgentKind
  return null
}

function cleanSingleLine(value: unknown, max = 160): string | undefined {
  if (typeof value !== 'string') return undefined
  const cleaned = value.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (!cleaned) return undefined
  return cleaned.length > max ? cleaned.slice(0, max - 1) + '…' : cleaned
}

function inferNativeIdFromPath(remotePath: string): string {
  const normalized = remotePath.replace(/\\/g, '/')
  const base = basename(normalized, '.jsonl')
  return base || normalized
}

/**
 * Extract lightweight metadata from a raw JSONL head line emitted by the
 * fallback shell scanner (when python3 is unavailable on the remote).
 */
function parseHeadJsonLine(line: string): {
  sessionId?: string
  cwd?: string
  title?: string
} {
  const trimmed = line.trim()
  if (!trimmed.startsWith('{')) return {}
  try {
    const obj = JSON.parse(trimmed) as Record<string, unknown>
    if (obj.type === 'session') {
      return {
        sessionId: typeof obj.id === 'string' ? obj.id : undefined,
        cwd: typeof obj.cwd === 'string' ? obj.cwd : undefined
      }
    }
    if (obj.type === 'session_meta' && obj.payload && typeof obj.payload === 'object') {
      const payload = obj.payload as Record<string, unknown>
      return {
        sessionId: typeof payload.id === 'string' ? payload.id : undefined,
        cwd: typeof payload.cwd === 'string' ? payload.cwd : undefined
      }
    }
    return {
      sessionId: typeof obj.sessionId === 'string' ? obj.sessionId : undefined,
      cwd: typeof obj.cwd === 'string' ? obj.cwd : undefined
    }
  } catch {
    return {}
  }
}

/**
 * Parse stdout from the remote discovery script into
 * `RemoteDiscoveredSessionInput[]` ready for `AgentHistoryStore.upsertRemoteDiscoveredSessions`.
 *
 * Accepts two formats prefixed with `DT_AGENT_SESSION\t`:
 *   1. JSON object payload (python3 / PowerShell scanners):
 *      `DT_AGENT_SESSION\t{"kind":"claude","path":"/home/...","mtime":1700000000,"cwd":"/srv/app","sessionId":"...","title":"..."}`
 *   2. Tab-separated fallback payload (pure POSIX sh):
 *      `DT_AGENT_SESSION\tkind\tmtimeSec\tpath\theadJsonLine`
 */
export function parseRemoteScanOutput(
  stdout: string,
  meta: RemoteScanHostMeta
): RemoteDiscoveredSessionInput[] {
  const results: RemoteDiscoveredSessionInput[] = []
  const seenPaths = new Set<string>()
  const now = Date.now()

  for (const rawLine of stdout.split(/\r?\n/)) {
    const markerIdx = rawLine.indexOf(`${REMOTE_SCAN_MARKER}\t`)
    if (markerIdx === -1) continue
    const payload = rawLine.slice(markerIdx + REMOTE_SCAN_MARKER.length + 1)
    if (!payload) continue

    if (payload.startsWith('{')) {
      try {
        const obj = JSON.parse(payload) as Record<string, unknown>
        const kind = typeof obj.kind === 'string' ? normalizeRemoteKind(obj.kind) : null
        const remotePath = typeof obj.path === 'string' ? obj.path.trim() : ''
        if (!kind || !remotePath || seenPaths.has(remotePath)) continue
        seenPaths.add(remotePath)

        const mtimeSec =
          typeof obj.mtime === 'number' && Number.isFinite(obj.mtime) ? obj.mtime : undefined
        const updatedAt = mtimeSec ? Math.round(mtimeSec * 1000) : now
        const createdSec =
          typeof obj.created === 'number' && Number.isFinite(obj.created) ? obj.created : undefined
        const createdAt = createdSec ? Math.round(createdSec * 1000) : updatedAt
        const title = cleanSingleLine(obj.title, 120)
        const preview = cleanSingleLine(obj.preview, 120) ?? title
        const cwd = cleanSingleLine(obj.cwd, 300)
        const nativeSessionId =
          cleanSingleLine(obj.sessionId, 160) || inferNativeIdFromPath(remotePath)
        const entryCount =
          typeof obj.entryCount === 'number' && Number.isFinite(obj.entryCount) && obj.entryCount > 0
            ? Math.floor(obj.entryCount)
            : undefined

        results.push({
          kind,
          hostKey: meta.hostKey,
          hostLabel: meta.hostLabel,
          connectionId: meta.connectionId,
          remoteTranscriptPath: remotePath,
          nativeSessionId,
          cwd,
          title,
          preview,
          createdAt,
          updatedAt,
          entryCount
        })
      } catch {
        /* skip malformed scanner JSON line */
      }
      continue
    }

    // Fallback TSV: kind \t mtimeSec \t path \t headLine
    const parts = payload.split('\t')
    if (parts.length < 3) continue
    const kind = normalizeRemoteKind(parts[0] ?? '')
    const mtimeSec = Number(parts[1])
    const remotePath = (parts[2] ?? '').trim()
    const headLine = parts.slice(3).join('\t')
    if (!kind || !remotePath || seenPaths.has(remotePath)) continue
    seenPaths.add(remotePath)

    const parsedHead = parseHeadJsonLine(headLine)
    const updatedAt = Number.isFinite(mtimeSec) && mtimeSec > 0 ? Math.round(mtimeSec * 1000) : now
    results.push({
      kind,
      hostKey: meta.hostKey,
      hostLabel: meta.hostLabel,
      connectionId: meta.connectionId,
      remoteTranscriptPath: remotePath,
      nativeSessionId: parsedHead.sessionId || inferNativeIdFromPath(remotePath),
      cwd: parsedHead.cwd,
      title: parsedHead.title,
      preview: parsedHead.title,
      createdAt: updatedAt,
      updatedAt
    })
  }

  return results.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, MAX_REMOTE_SESSIONS)
}

/**
 * Build the POSIX discovery command. Prefers `python3` when available (handles
 * spaces, extracts cwd/sessionId/first user prompt cleanly in a single fast
 * pass), falling back to a portable `find` + `head -n 1` shell loop.
 */
export function buildPosixRemoteScanCommand(): string {
  const pyScript = [
    'import os, json, glob',
    'home = os.path.expanduser("~")',
    'patterns = [',
    '  ("claude", os.path.join(home, ".claude", "projects", "*", "*.jsonl")),',
    '  ("codex", os.path.join(home, ".codex", "sessions", "**", "*.jsonl")),',
    '  ("pi", os.path.join(home, ".pi", "agent", "sessions", "**", "*.jsonl")),',
    '  ("kimi", os.path.join(home, ".kimi-code", "sessions", "**", "*.jsonl")),',
    '  ("kimi", os.path.join(home, ".kimi", "sessions", "**", "*.jsonl")),',
    ']',
    'found = []',
    'for kind, pat in patterns:',
    '  for p in glob.glob(pat, recursive=True):',
    '    try:',
    '      st = os.stat(p)',
    '      if st.st_size > 0:',
    '        found.append((st.st_mtime, kind, p))',
    '    except OSError:',
    '      pass',
    `found.sort(key=lambda x: x[0], reverse=True)`,
    `for mtime, kind, p in found[:${MAX_REMOTE_SESSIONS}]:`,
    '  cwd = ""; sid = ""; title = ""; count = 0',
    '  try:',
    '    with open(p, "r", encoding="utf-8", errors="ignore") as f:',
    '      for i, line in enumerate(f):',
    '        if i >= 60: break',
    '        s = line.strip()',
    '        if not s or not s.startswith("{"): continue',
    '        try: obj = json.loads(s)',
    '        except Exception: continue',
    '        t = obj.get("type")',
    '        if t == "session":',
    '          sid = sid or str(obj.get("id") or "")',
    '          cwd = cwd or str(obj.get("cwd") or "")',
    '        elif t == "session_meta" and isinstance(obj.get("payload"), dict):',
    '          pl = obj["payload"]',
    '          sid = sid or str(pl.get("id") or "")',
    '          cwd = cwd or str(pl.get("cwd") or "")',
    '        else:',
    '          if not sid and isinstance(obj.get("sessionId"), str): sid = obj["sessionId"]',
    '          if not cwd and isinstance(obj.get("cwd"), str): cwd = obj["cwd"]',
    '        if not title:',
    '          cand = ""',
    '          if t == "user" and not obj.get("isMeta") and not obj.get("isSidechain"):',
    '            msg = obj.get("message")',
    '            c = msg.get("content") if isinstance(msg, dict) else ""',
    '            if isinstance(c, str): cand = c',
    '            elif isinstance(c, list):',
    '              cand = " ".join(b.get("text", "") for b in c if isinstance(b, dict) and b.get("type") == "text")',
    '          elif t == "message" and isinstance(obj.get("message"), dict) and obj["message"].get("role") == "user":',
    '            c = obj["message"].get("content")',
    '            if isinstance(c, str): cand = c',
    '            elif isinstance(c, list):',
    '              cand = " ".join(b.get("text", "") for b in c if isinstance(b, dict) and b.get("type") == "text")',
    '          elif t == "event_msg" and isinstance(obj.get("payload"), dict) and obj["payload"].get("type") == "user_message":',
    '            cand = str(obj["payload"].get("message") or "")',
    '          elif t == "response_item" and isinstance(obj.get("payload"), dict) and obj["payload"].get("role") == "user":',
    '            c = obj["payload"].get("content")',
    '            if isinstance(c, list):',
    '              cand = " ".join(b.get("text", "") for b in c if isinstance(b, dict) and b.get("type") in ("input_text", "text"))',
    '          cand = " ".join(cand.split()).strip()',
    '          if cand and not cand.startswith("<"):',
    '            title = cand[:120]',
    '        count += 1',
    '  except OSError:',
    '    pass',
    `  print("${REMOTE_SCAN_MARKER}\\t" + json.dumps({"kind": kind, "path": p, "mtime": mtime, "cwd": cwd, "sessionId": sid, "title": title, "entryCount": count}, ensure_ascii=False))`
  ].join('\n')

  const shFallback = [
    'scan_dir() {',
    '  kind="$1"; dir="$2"; depth="$3"',
    '  [ -d "$dir" ] || return 0',
    '  find "$dir" -maxdepth "$depth" -type f -name "*.jsonl" 2>/dev/null | head -n 30 | while IFS= read -r f; do',
    '    [ -s "$f" ] || continue',
    '    mt=$(stat -c %Y "$f" 2>/dev/null || stat -f %m "$f" 2>/dev/null || echo 0)',
    '    hd=$(head -n 1 "$f" 2>/dev/null | tr "\\r\\n\\t" "   " | cut -c 1-400)',
    `    printf '%s\\t%s\\t%s\\t%s\\t%s\\n' '${REMOTE_SCAN_MARKER}' "$kind" "$mt" "$f" "$hd"`,
    '  done',
    '}',
    'scan_dir claude "$HOME/.claude/projects" 2',
    'scan_dir codex "$HOME/.codex/sessions" 5',
    'scan_dir pi "$HOME/.pi/agent/sessions" 3',
    'scan_dir kimi "$HOME/.kimi-code/sessions" 3',
    'scan_dir kimi "$HOME/.kimi/sessions" 3'
  ].join('\n')

  return `if command -v python3 >/dev/null 2>&1; then python3 -c ${shQuote(pyScript)}; else ${shFallback}; fi`
}

/** Build the Windows PowerShell discovery command for Windows SSH remotes. */
export function buildWindowsRemoteScanCommand(): string {
  const ps = [
    '$roots = @(',
    '  @{ kind = "claude"; dir = (Join-Path $HOME ".claude\\projects") },',
    '  @{ kind = "codex";  dir = (Join-Path $HOME ".codex\\sessions") },',
    '  @{ kind = "pi";     dir = (Join-Path $HOME ".pi\\agent\\sessions") },',
    '  @{ kind = "kimi";   dir = (Join-Path $HOME ".kimi-code\\sessions") },',
    '  @{ kind = "kimi";   dir = (Join-Path $HOME ".kimi\\sessions") }',
    ');',
    '$items = @();',
    'foreach ($r in $roots) {',
    '  if (Test-Path $r.dir) {',
    '    Get-ChildItem -Path $r.dir -Filter "*.jsonl" -Recurse -File -ErrorAction SilentlyContinue | Where-Object { $_.Length -gt 0 } | ForEach-Object {',
    '      $items += [PSCustomObject]@{ kind = $r.kind; file = $_ }',
    '    }',
    '  }',
    '}',
    `$items | Sort-Object { $_.file.LastWriteTimeUtc } -Descending | Select-Object -First ${MAX_REMOTE_SESSIONS} | ForEach-Object {`,
    '  $p = $_.file.FullName;',
    '  $mt = [Math]::Floor((New-TimeSpan -Start ([datetime]"1970-01-01T00:00:00Z") -End $_.file.LastWriteTimeUtc).TotalSeconds);',
    '  $cwd = ""; $sid = ""; $title = ""; $count = 0;',
    '  try {',
    '    $lines = Get-Content -LiteralPath $p -TotalCount 60 -ErrorAction SilentlyContinue;',
    '    foreach ($line in $lines) {',
    '      if (-not $line) { continue }',
    '      $s = $line.Trim();',
    '      if (-not $s.StartsWith("{")) { continue }',
    '      $j = $s | ConvertFrom-Json -ErrorAction SilentlyContinue;',
    '      if (-not $j) { continue }',
    '      $count++;',
    '      if (-not $cwd -and $j.cwd) { $cwd = [string]$j.cwd }',
    '      if (-not $sid -and $j.type -eq "session" -and $j.id) { $sid = [string]$j.id }',
    '      if ($j.payload) {',
    '        if (-not $cwd -and $j.payload.cwd) { $cwd = [string]$j.payload.cwd }',
    '        if (-not $sid -and $j.payload.id) { $sid = [string]$j.payload.id }',
    '      }',
    '      if (-not $sid -and $j.sessionId) { $sid = [string]$j.sessionId }',
    '      if (-not $title) {',
    '        $cand = "";',
    '        if ($j.type -eq "user" -and -not $j.isMeta -and -not $j.isSidechain -and $j.message) {',
    '          $c = $j.message.content;',
    '          if ($c -is [string]) { $cand = $c } elseif ($c -is [System.Array]) { $cand = (($c | Where-Object { $_.type -eq "text" } | ForEach-Object { $_.text }) -join " ") }',
    '        } elseif ($j.type -eq "message" -and $j.message -and $j.message.role -eq "user") {',
    '          $c = $j.message.content;',
    '          if ($c -is [string]) { $cand = $c } elseif ($c -is [System.Array]) { $cand = (($c | Where-Object { $_.type -eq "text" } | ForEach-Object { $_.text }) -join " ") }',
    '        } elseif ($j.type -eq "event_msg" -and $j.payload -and $j.payload.type -eq "user_message") {',
    '          $cand = [string]$j.payload.message',
    '        } elseif ($j.type -eq "response_item" -and $j.payload -and $j.payload.role -eq "user" -and $j.payload.content) {',
    '          $cand = (($j.payload.content | Where-Object { $_.type -in @("input_text","text") } | ForEach-Object { $_.text }) -join " ")',
    '        }',
    '        $cand = ($cand -replace "\\s+", " ").Trim();',
    '        if ($cand -and -not $cand.StartsWith("<")) { $title = $cand.Substring(0, [Math]::Min(120, $cand.Length)) }',
    '      }',
    '    }',
    '  } catch {}',
    '  $out = @{ kind = $_.kind; path = $p; mtime = $mt; cwd = $cwd; sessionId = $sid; title = $title; entryCount = $count } | ConvertTo-Json -Compress;',
    `  Write-Output ("${REMOTE_SCAN_MARKER}\`t" + $out)`,
    '}'
  ].join(' ')
  const encoded = Buffer.from(ps, 'utf16le').toString('base64')
  return `powershell.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand ${encoded}`
}

/**
 * Build the remote command to read the tail (up to 512 KiB) of a remote JSONL
 * transcript file safely.
 */
export function buildRemoteReadTranscriptCommand(
  remotePath: string,
  os: HostContext['os']
): string {
  if (os === 'windows') {
    const escapedPath = remotePath.replace(/'/g, "''")
    const ps = [
      `$p = '${escapedPath}';`,
      'if (-not (Test-Path -LiteralPath $p -PathType Leaf)) { exit 1 }',
      '$fs = [System.IO.File]::OpenRead($p);',
      'try {',
      `  $max = ${MAX_REMOTE_TRANSCRIPT_BYTES};`,
      '  if ($fs.Length -gt $max) { $fs.Seek($fs.Length - $max, [System.IO.SeekOrigin]::Begin) | Out-Null }',
      '  $sr = New-Object System.IO.StreamReader($fs, [System.Text.Encoding]::UTF8, $true);',
      '  [Console]::OutputEncoding = [System.Text.Encoding]::UTF8;',
      '  [Console]::Out.Write($sr.ReadToEnd())',
      '} finally { $fs.Dispose() }'
    ].join(' ')
    const encoded = Buffer.from(ps, 'utf16le').toString('base64')
    return `powershell.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand ${encoded}`
  }
  const quoted = shQuote(remotePath)
  return `if [ -r ${quoted} ]; then tail -c ${MAX_REMOTE_TRANSCRIPT_BYTES} ${quoted} 2>/dev/null || cat ${quoted}; else exit 1; fi`
}

/**
 * Scan a connected SSH remote for existing agent CLI transcripts
 * (`claude`, `codex`, `pi`, `kimi`).
 */
export async function scanRemoteAgentSessions(
  ssh: RemoteExecLike,
  sessionId: string,
  meta: RemoteScanHostMeta
): Promise<{ sessions: RemoteDiscoveredSessionInput[]; error?: string }> {
  const ctx = ssh.getContext(sessionId)
  if (!ctx) {
    return { sessions: [], error: 'SSH session is not connected.' }
  }
  const cmd =
    ctx.os === 'windows' ? buildWindowsRemoteScanCommand() : buildPosixRemoteScanCommand()
  try {
    const res = await ssh.exec(sessionId, cmd, 12_000)
    if (res.timedOut && !res.stdout) {
      return { sessions: [], error: 'Timed out while scanning remote agent sessions.' }
    }
    const sessions = parseRemoteScanOutput(res.stdout, meta)
    return { sessions }
  } catch (err) {
    return {
      sessions: [],
      error: err instanceof Error ? err.message : String(err)
    }
  }
}

/**
 * Fetch the raw JSONL transcript text of a remote-host agent session over SSH.
 */
export async function fetchRemoteTranscriptContent(
  ssh: RemoteExecLike,
  sessionId: string,
  remotePath: string
): Promise<string> {
  if (!remotePath || /[\0\r\n]/.test(remotePath)) {
    throw new Error('Invalid remote transcript path.')
  }
  const ctx = ssh.getContext(sessionId)
  if (!ctx) throw new Error('SSH session is not connected.')
  const cmd = buildRemoteReadTranscriptCommand(remotePath, ctx.os)
  const res = await ssh.exec(sessionId, cmd, 15_000)
  if (res.timedOut && !res.stdout) {
    throw new Error('Timed out while reading remote transcript.')
  }
  if (!res.stdout) {
    throw new Error(res.stderr.trim() || 'Remote transcript file is empty or unreadable.')
  }
  return res.stdout
}
