import { randomUUID } from 'crypto'
import { execFileSync } from 'child_process'
import os from 'os'
import { existsSync } from 'fs'
import { dirname, join } from 'path'
import { createRequire } from 'node:module'
import type { IPty, IWindowsPtyForkOptions } from 'node-pty'
import { shouldUseBundledConpty } from './conpty-policy'
import { openLocalPty } from './pty-fallback'
import type {
  DefaultShellPref,
  PtyCreateOptions,
  PtyCreated,
  PtyStartupFailure
} from '@shared/types'

export interface PtyHandlers {
  onData: (id: string, data: string, sessionId?: string) => void
  onExit: (id: string, exitCode: number | undefined, signal?: number) => void
  /** Fires when an explicit kill removes a PTY without a reliable onExit event. */
  onDispose?: (id: string) => void
  /**
   * Fires at most once per spawn when the PTY exits without ever producing
   * data — the "Windows PowerShell 5.1 failed to start" signature pattern.
   * Optional; older callers omit it. Always paired with `onExit`, never in
   * place of it.
   */
  onStartupFailure?: (id: string, info: PtyStartupFailure) => void
}

/** Listener registered via `addExitListener`; called when a specific PTY exits. */
export type PtyExitListener = (exitCode: number | undefined, signal?: number) => void

/** Listener registered via `addDataListener`; receives output from one PTY. */
export type PtyDataListener = (data: string) => void

/**
 * Environment passed to every local PTY (shells and agent CLIs).
 *
 * xterm.js renders 24-bit ANSI, so we always set `COLORTERM=truecolor` and
 * refuse to inherit a parent `NO_COLOR` / `FORCE_COLOR=0` — otherwise Muse and
 * similar TUIs auto-detect a 16-color terminal and skip syntax themes.
 */
const LOOPBACK_NO_PROXY = ['127.0.0.1', 'localhost', '::1']

function mergeNoProxy(existing: string | undefined): string {
  const parts = (existing ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  const lower = new Set(parts.map((p) => p.toLowerCase()))
  for (const host of LOOPBACK_NO_PROXY) {
    if (!lower.has(host)) {
      parts.push(host)
      lower.add(host)
    }
  }
  return parts.join(',')
}

export function buildPtyBaseEnv(source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const baseEnv: Record<string, string> = {}
  for (const [k, v] of Object.entries(source)) {
    if (v == null) continue
    const upper = k.toUpperCase()
    if (
      upper.startsWith('ELECTRON_') ||
      upper.startsWith('NODE_') ||
      upper === 'VITE_DEV_SERVER_URL' ||
      upper === 'NO_COLOR'
    ) {
      continue
    }
    if (upper === 'FORCE_COLOR' && (v === '0' || v.trim() === '')) continue
    baseEnv[k] = v
  }
  baseEnv.COLORTERM = 'truecolor'
  // Never let HTTP_PROXY / HTTPS_PROXY / ALL_PROXY intercept DevTerm's
  // localhost MCP bridge (127.0.0.1:<port>/mcp).
  const noProxy = mergeNoProxy(baseEnv.NO_PROXY ?? baseEnv.no_proxy)
  baseEnv.NO_PROXY = noProxy
  baseEnv.no_proxy = noProxy
  return baseEnv
}

/**
 * Startup args for the chosen shell. For PowerShell we inject a `prompt`
 * function that emits, on every prompt:
 *  - OSC 7 (file:// URI of $PWD) so the UI can track the working directory, and
 *  - OSC 133 ;A / ;B "semantic prompt" markers (FinalTerm/iTerm) so the renderer
 *    knows exactly where the prompt ends and the typed command begins — the
 *    anchor the history autocomplete popup reads from. ;A and ;B are non-printing
 *    so the visible prompt is unchanged.
 */
export function shellArgs(shell: string): string[] {
  if (/powershell|pwsh/i.test(shell)) {
    const promptFn =
      'function prompt { $e=[char]27; $b=[char]7; $p=$PWD.ProviderPath; ' +
      "$u=($p -replace '\\\\','/'); " +
      "Write-Host -NoNewline ($e + ']133;A' + $b + $e + ']7;file:///' + $u + $b); " +
      "('PS ' + $p + '> ' + $e + ']133;B' + $b) }"
    return ['-NoLogo', '-NoExit', '-Command', promptFn]
  }
  return []
}

/**
 * Pick a sensible default interactive shell for the current platform.
 *
 * On Windows we strongly prefer PowerShell 7 (`pwsh.exe`) — it doesn't have
 * Windows PowerShell 5.1's managed-assembly signature check, which trips
 * (0x8009001d / `NTE_BAD_SIGNATURE`) on boxes where antivirus has tampered
 * with the PS DLLs or the .NET Framework install is broken. PowerShell 7
 * also gives a real cross-platform shell with PSReadLine, oh-my-posh,
 * and modern module support.
 *
 * If only Windows PowerShell 5.1 is on the box, that's the next pick —
 * the startup-failure diagnostic in PtyManager.create detects the 0x8009001d
 * case (and any other "process exited before producing data" case) and
 * pushes a `pty:startup-failure` IPC so the renderer can show a targeted
 * fix instead of a generic "[process exited]".
 *
 * As a last resort on Windows we use `%COMSPEC%` (cmd.exe). On non-Windows
 * we use `$SHELL`.
 */
export function defaultShell(): string {
  if (process.platform === 'win32') {
    for (const p of pwshCandidatePaths()) {
      if (existsSync(p)) return p
    }
    const winPs = join(
      process.env.SystemRoot ?? 'C:\\Windows',
      'System32',
      'WindowsPowerShell',
      'v1.0',
      'powershell.exe'
    )
    if (existsSync(winPs)) return winPs
    return process.env.COMSPEC || 'cmd.exe'
  }
  return process.env.SHELL || '/bin/bash'
}

/**
 * Every realistic install location for PowerShell 7. Checked in order; the
 * first hit wins. We can't use the registry without an extra async call, so
 * we sample the well-known filesystem paths — they cover the Microsoft
 * Store, MSI (`%ProgramFiles%`), and per-user (`%LOCALAPPDATA%`) installs.
 * Powershell 7 has been at `PowerShell\7\pwsh.exe` since GA.
 */
function pwshCandidatePaths(): string[] {
  if (process.platform !== 'win32') return []
  const programFiles = process.env.ProgramFiles ?? 'C:\\Program Files'
  const programFilesX86 = process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)'
  const localAppData = process.env.LOCALAPPDATA ?? ''
  return [
    // The Microsoft Store / "Windows Store Edition" install — its root path
    // varies, so we just check the well-known alias location.
    join(localAppData, 'Microsoft', 'WindowsApps', 'pwsh.exe'),
    // Per-user install (most common for the standalone MSI).
    join(localAppData, 'Microsoft', 'PowerShell', '7', 'pwsh.exe'),
    // System-wide MSI install (machine-wide, the default).
    join(programFiles, 'PowerShell', '7', 'pwsh.exe'),
    join(programFilesX86, 'PowerShell', '7', 'pwsh.exe')
  ].filter((p) => p.length > 0)
}

/**
 * Whether node-pty's optional bundled ConPTY dll is actually on disk. Resolve
 * it through node-pty's module location so diagnostics behave the same in dev
 * and in an asarUnpacked build.
 */
function bundledConptyAvailable(): boolean {
  if (process.platform !== 'win32') return false
  try {
    const ptyMain = createRequire(__filename).resolve('node-pty')
    return existsSync(join(dirname(ptyMain), '..', 'build', 'Release', 'conpty', 'conpty.dll'))
  } catch {
    return false
  }
}

// The bundled path launches OpenConsole.exe, which is currently unstable on
// Windows 11 teardown. The in-box ConPTY is therefore the safe default. Keep a
// narrow opt-in for diagnosis/comparison without exposing it as an app setting.
const USE_CONPTY_DLL = shouldUseBundledConpty(
  process.platform,
  bundledConptyAvailable(),
  process.env.DEVTERM_USE_BUNDLED_CONPTY
)

/**
 * Whether a PTY data chunk carries actual shell output, as opposed to just the
 * terminal-mode handshake ConPTY emits on every spawn before the shell runs.
 *
 * ConPTY's pre-shell prefix is pure ANSI: `ESC[1t ESC[c ESC[?1004h ESC[?9001h`
 * (title mode, DA1, focus reporting, VT input mode) — no printable bytes. A
 * healthy shell adds a prompt or banner behind that handshake. The
 * startup-failure diagnostic needs "did the shell ever render anything?", so we
 * strip OSC/CSI escape sequences and control bytes and ask whether anything
 * printable survives. The strip is deliberately cheap (one regex pass) since it
 * runs on the first few chunks of every spawn.
 */
const ANSI_OR_CTRL = /\x1b\][^\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-9;?<=>]*[!-/]*[@-~]|[\x00-\x1f\x7f]/g
function hasRealOutput(data: string): boolean {
  return data.replace(ANSI_OR_CTRL, '').length > 0
}

export interface ExternalPtyHandle {
  write: (data: string) => void
  resize: (cols: number, rows: number) => void
  kill: () => void
}

/**
 * Owns local node-pty processes. Phase 1 spawns the local shell; later phases
 * (agent pane) spawn the interactive `pi` CLI through this same manager.
 */
export class PtyManager {
  private ptys = new Map<string, IPty>()
  private externalPtys = new Map<string, ExternalPtyHandle>()
  /**
   * Per-id exit listeners. The agent IPC subscribes here so an agent PTY
   * exit can tear down the MCP bridge + temp dir immediately instead of
   * leaving them orphaned until the user manually closes the pane.
   */
  private exitListeners = new Map<string, Set<PtyExitListener>>()
  private dataListeners = new Map<string, Set<PtyDataListener>>()

  constructor(private handlers: PtyHandlers) {}

  /**
   * Attach a non-node-pty interactive stream (e.g. a remote-native agent CLI
   * running over an auxiliary SSH shell channel) so it shares the exact same
   * `pty:data:<id>` / `pty:exit:<id>` / `pty:input` / `pty:resize` pipeline
   * across docked, hidden, and floating AgentPane views.
   */
  attachExternal(
    handle: ExternalPtyHandle,
    requestedId?: string
  ): {
    id: string
    emitData: (data: string) => void
    emitExit: (exitCode: number | undefined, signal?: number) => void
  } {
    const id = requestedId ?? randomUUID()
    if (this.ptys.has(id) || this.externalPtys.has(id)) {
      throw new Error(`PTY id is already active: ${id}`)
    }
    this.externalPtys.set(id, handle)
    const emitData = (data: string) => {
      if (this.externalPtys.get(id) !== handle) return
      this.handlers.onData(id, data)
      const listeners = this.dataListeners.get(id)
      if (listeners) {
        for (const cb of [...listeners]) {
          try {
            cb(data)
          } catch (err) {
            console.error('[pty] data listener threw:', err)
          }
        }
      }
    }
    const emitExit = (exitCode: number | undefined, signal?: number) => {
      if (this.externalPtys.get(id) !== handle) return
      this.externalPtys.delete(id)
      this.dataListeners.delete(id)
      const set = this.exitListeners.get(id)
      this.exitListeners.delete(id)
      this.handlers.onExit(id, exitCode, signal)
      if (set) {
        for (const cb of set) {
          try {
            cb(exitCode, signal)
          } catch (err) {
            console.error('[pty] exit listener threw:', err)
          }
        }
      }
    }
    return { id, emitData, emitExit }
  }

  /**
   * Subscribe to the exit of a single PTY. Returns a disposer. Fired from
   * the same `proc.onExit` callback as `handlers.onExit`, in addition.
   */
  addExitListener(id: string, cb: PtyExitListener): () => void {
    let set = this.exitListeners.get(id)
    if (!set) {
      set = new Set()
      this.exitListeners.set(id, set)
    }
    set.add(cb)
    return () => {
      const s = this.exitListeners.get(id)
      if (!s) return
      s.delete(cb)
      if (s.size === 0) this.exitListeners.delete(id)
    }
  }

  /**
   * Subscribe to output from one PTY. This is used by the local-agent bridge
   * to wait for a quiet TUI before injecting a follow-up message.
   */
  addDataListener(id: string, cb: PtyDataListener): () => void {
    let set = this.dataListeners.get(id)
    if (!set) {
      set = new Set()
      this.dataListeners.set(id, set)
    }
    set.add(cb)
    return () => {
      const s = this.dataListeners.get(id)
      if (!s) return
      s.delete(cb)
      if (s.size === 0) this.dataListeners.delete(id)
    }
  }

  create(
    opts: PtyCreateOptions & { args?: string[]; env?: Record<string, string> },
    requestedId?: string
  ): PtyCreated {
    const shell = resolveShell(opts.shellPref, opts.shell)
    const id = requestedId ?? randomUUID()
    if (this.ptys.has(id)) throw new Error(`PTY id is already active: ${id}`)
    // Explicit args (e.g. launching `pi`) bypass the default prompt-injection.
    const args = opts.args ?? shellArgs(shell)
    // Inherit the OS environment but strip Electron/node-specific variables so
    // user shells don't detect/depend on the app runtime. Also advertise a
    // truecolor-capable xterm: CLIs like Muse gate TextMate syntax themes on
    // COLORTERM / color_depth, and without that they fall back to 16-color UI
    // accents only. Drop inherited NO_COLOR / FORCE_COLOR=0 from parent hosts
    // (CI, IDE agent shells) so interactive panes stay colorful.
    const baseEnv = buildPtyBaseEnv(process.env)
    const cwd = opts.cwd || os.homedir()
    const ptyOpts: IWindowsPtyForkOptions = {
      name: 'xterm-256color',
      cols: opts.cols || 80,
      rows: opts.rows || 24,
      cwd,
      env: { ...baseEnv, ...(opts.env ?? {}) },
      // Default to the in-box ConPTY. node-pty's bundled path launches
      // OpenConsole.exe, which can access-violate during teardown on current
      // Windows 11 builds and make an SSH-backed agent look disconnected.
      // DEVTERM_USE_BUNDLED_CONPTY=1 retains an explicit diagnostic escape
      // hatch when the packaged dll is present. Ignored on non-Windows.
      useConptyDll: USE_CONPTY_DLL
    }
    const opened = (() => {
      try {
        return openLocalPty(shell, args, ptyOpts)
      } catch (err) {
        // node-pty can throw synchronously (bad custom shell path, missing cwd,
        // invalid dimensions). That path bypasses the exit-based startup-failure
        // diagnostic below, so surface the same structured event here before the
        // error propagates to the IPC caller. A Windows Application Control
        // block of conpty.node is handled inside openLocalPty and does not land
        // here.
        try {
          this.handlers.onStartupFailure?.(id, { shell, exitCode: undefined, signal: undefined })
          // onStartupFailure is documented as always paired with onExit.
          this.handlers.onExit(id, undefined)
        } catch {
          /* diagnostics must never mask the original spawn error */
        }
        throw err
      }
    })()
    const proc = opened.proc

    // Startup-failure diagnostic: if the shell exits before emitting any *real*
    // output (Windows PowerShell 5.1's 0x8009001d is the canonical case — the
    // process dies during managed-DLL load, before its prompt can render), emit
    // a dedicated event so the renderer can show "Windows PowerShell failed to
    // start — install PowerShell 7" instead of the generic exit banner. The
    // regular `onData` / `onExit` handlers still run; this is in addition.
    //
    // "Real" output matters because ConPTY itself emits a fixed mode-setting
    // handshake (`ESC[1t ESC[c ESC[?1004h ESC[?9001h`) on every spawn BEFORE the
    // shell runs. When the shell then dies without ever rendering a prompt (the
    // signature failure), that handshake is the ONLY data on the stream — and
    // the naive "any onData ⇒ healthy" check would mark it healthy, masking the
    // failure so the user just sees the generic "[process exited with code 1]".
    // We strip ANSI escapes + control bytes and only declare healthy once some
    // printable shell output survives.
    //
    // Note: there is intentionally NO "auto-healthy after N ms" timer. A shell
    // that produced only the ConPTY prefix for several seconds and then exited
    // is still a startup failure (the prompt never rendered); a fixed timeout
    // that declared healthy would re-mask exactly the case this catches. The
    // health flag flips only on real output; an exit without it is the failure.
    let healthHealthy = false

    proc.onData((data) => {
      if (!healthHealthy && hasRealOutput(data)) healthHealthy = true
      this.handlers.onData(id, data, opts.sessionId)
      const listeners = this.dataListeners.get(id)
      if (listeners) {
        for (const cb of [...listeners]) {
          try {
            cb(data)
          } catch (err) {
            console.error('[pty] data listener threw:', err)
          }
        }
      }
    })
    proc.onExit(({ exitCode, signal }) => {
      // Stale-exit guard: ids can be reused (agent auto-restart re-creates a PTY
      // with the same id after kill() removed it). If the map now holds a NEWER
      // process for this id, this exit belongs to the old process — it must not
      // fire events against, or delete, the live replacement.
      if (this.ptys.get(id) !== proc) return
      // Mark the PTY dead before invoking external callbacks. Some cleanup
      // callbacks call kill()/killAll(); leaving this process in the map until
      // after those callbacks makes node-pty kill an already-exited ConPTY.
      // The bundled path can crash OpenConsole.exe there, while the in-box path
      // launches conpty_console_list_agent after the console is already gone
      // and throws "AttachConsole failed" as a JavaScript process error.
      this.ptys.delete(id)
      this.dataListeners.delete(id)
      const set = this.exitListeners.get(id)
      this.exitListeners.delete(id)
      // If we never saw real output, this is a startup failure — surface it.
      if (!healthHealthy && this.handlers.onStartupFailure) {
        this.handlers.onStartupFailure(id, { shell, exitCode, signal })
      }
      this.handlers.onExit(id, exitCode, signal)
      if (set) {
        for (const cb of set) {
          try {
            cb(exitCode, signal)
          } catch (err) {
            console.error('[pty] exit listener threw:', err)
          }
        }
      }
    })

    this.ptys.set(id, proc)
    return opened.notice ? { id, shell, cwd, notice: opened.notice } : { id, shell, cwd }
  }

  // write/resize can throw (EPIPE et al.) when the process died but onExit
  // hasn't cleaned up yet — a no-op is the right outcome, not a crash.
  input(id: string, data: string): void {
    try {
      const local = this.ptys.get(id)
      if (local) {
        local.write(data)
        return
      }
      this.externalPtys.get(id)?.write(data)
    } catch {
      /* pty already dead */
    }
  }

  resize(id: string, cols: number, rows: number): void {
    try {
      if (cols <= 0 || rows <= 0) return
      const p = this.ptys.get(id)
      if (p) {
        p.resize(cols, rows)
        return
      }
      this.externalPtys.get(id)?.resize(cols, rows)
    } catch {
      /* pty already dead */
    }
  }

  kill(id: string): void {
    const ext = this.externalPtys.get(id)
    if (ext) {
      this.externalPtys.delete(id)
      try {
        ext.kill()
      } catch {
        /* already gone */
      }
    }
    const p = this.ptys.get(id)
    if (p) {
      try {
        // Windows: kill the full process tree. Agent panes spawn the bundled
        // node.exe (or an external CLI) under ConPTY; a plain p.kill() often
        // leaves those children alive with open handles under the install dir,
        // which makes the NSIS reinstaller report "DevTerm cannot be closed".
        if (process.platform === 'win32' && typeof p.pid === 'number' && p.pid > 0) {
          try {
            execFileSync('taskkill', ['/F', '/T', '/PID', String(p.pid)], {
              windowsHide: true,
              stdio: 'ignore',
              timeout: 4000
            })
          } catch {
            // taskkill fails when the pid is already gone — fall through.
            try {
              p.kill()
            } catch {
              /* already gone */
            }
          }
        } else {
          p.kill()
        }
      } catch {
        /* already gone */
      }
      this.ptys.delete(id)
    }
    // Drop exit listeners even if kill() threw or the exit event never arrives —
    // otherwise a leaked Set survives id reuse and fires against a later PTY.
    // Listeners are not invoked here: kill() is an explicit teardown, and the
    // process's own onExit (guarded against stale ids) owns listener fan-out.
    this.exitListeners.delete(id)
    this.dataListeners.delete(id)
    this.handlers.onDispose?.(id)
  }

  killAll(): void {
    for (const id of [...this.ptys.keys(), ...this.externalPtys.keys()]) this.kill(id)
  }
}

/**
 * Map a renderer's `shellPref` (or explicit `shell` override) to an absolute
 * path. The precedence is:
 *  - explicit `opts.shell` (a one-off override — the user picked this shell
 *    for THIS terminal from the new-terminal picker);
 *  - `opts.shellPref`: respects the user's setting, but only if the chosen
 *    shell is actually installed. A user-set PowerShell 7 on a box that only
 *    has 5.1 still falls back gracefully;
 *  - defaultShell() — best installed shell on this OS.
 *
 * Returns the resolved path (never throws). The startup-failure diagnostic in
 * `create()` catches the case where a non-empty `custom` path points at a
 * missing/broken executable and reports it instead of crashing silently.
 */
export function resolveShell(pref: DefaultShellPref | undefined, explicit?: string): string {
  if (explicit) return explicit
  if (pref) {
    switch (pref.kind) {
      case 'custom':
        if (pref.path) return pref.path
        break
      case 'pwsh':
        for (const p of pwshCandidatePaths()) if (existsSync(p)) return p
        break
      case 'powershell':
        return defaultShell().includes('WindowsPowerShell')
          ? defaultShell()
          : join(
              process.env.SystemRoot ?? 'C:\\Windows',
              'System32',
              'WindowsPowerShell',
              'v1.0',
              'powershell.exe'
            )
      case 'cmd':
        return process.env.COMSPEC || 'cmd.exe'
      case 'auto':
        break
    }
  }
  return defaultShell()
}
