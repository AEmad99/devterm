# AGENTS.md

Guidance for coding agents working in the DevTerm repository. Read this first; prefer the code over any doc when they disagree, and update this file in the same change when you find drift.

DevTerm is an Electron 29 desktop terminal: local shells (prebuilt node-pty), SSH/SFTP sessions, tiling workspaces, file browsing/editing (CodeMirror 6), an in-app browser, snippets, a Warp-style Git panel, a persistent transfer queue, offline Whisper dictation, global terminal search, and an embedded multi-provider **DevTerm Agent** with nine external CLI fallbacks (`pi`, `claude`, `opencode`, `kimi`, `grok`, `codex`, `antigravity`, `muse`, `cursor`). Every agent runs in a local PTY and reaches the remote host only through DevTerm's in-process MCP bridge. Stack: electron-vite, TypeScript strict, React 19, Zustand, xterm.js, ssh2, marked + DOMPurify, `@huggingface/transformers`, `@earendil-works/pi-coding-agent` (bundled runtime), a dedicated `node` binary for the agent, electron-updater, zod.

**Version:** `package.json` (currently `1.15.0`). The terminal workspace stays on screen. **Files**, **Connections**, **Workspaces**, **Snippets**, and **Agent History** open from the left rail beside it and start closed. DevTerm is a normal framed desktop app; the first screen is the terminal, not a marketing page. Release history lives in `CHANGELOG.md` — do not duplicate it here.

## Start here

| Task | Command |
| --- | --- |
| First-time setup | `npm install --ignore-scripts`, then `npm run setup` (Electron + node-pty prebuilt). **Never** `npm rebuild` node-pty, never plain `npm install`. |
| Dev loop | `npm run dev` (hot-reload) |
| Required correctness gate | `npm run typecheck` (node + web tsconfigs) — run before finishing any code change |
| Lint / format | `npm run lint`, `npm run format` (Prettier). Baseline has pre-existing lint findings; fix yours, don't boil the ocean. |
| Tests | `npm run test` (all `*.test.ts` via tsx), `npm run test:grid` (grid-spec validation) |
| Smoke | `node scripts/smoke.cjs` (node-pty/ssh2). `electron . --self-test` is the deeper headless check (90s watchdog, needs a build). |
| Package | `npm run build:win` / `build:linux` → `dist/`. Release flow (typecheck + lint + test + smoke → build → commit to `main` → push → tag `v<version>`) only on explicit request. |
| Commit target | Commit directly to `main` unless the user asks for a branch or PR. |

Project skills in `.claude/skills/` (load via the skill tool, they carry the exact workflows):

- `add-ipc` — adding a renderer↔main IPC command (three-layer edit, see below).
- `add-mcp-tool` — adding an agent MCP tool (define in `tools*.ts`, guard in `policy.ts`).
- `verify` — pre-commit sanity (typecheck + lint + smoke).
- `package-win` — Windows NSIS installer (human-invoked only).

## Architecture

| Layer | Path | Role |
| --- | --- | --- |
| Main | `src/main` | BrowserWindow, IPC handlers (`src/main/ipc/*`, registered in `src/main/index.ts` → `registerIpc()`), node-pty, SSH/SFTP, port forwards, fs, transfers, MCP bridge, git, search index, updater, persistence |
| Preload | `src/preload/index.ts` | The **only** typed bridge to the sandboxed renderer (`contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`). Nothing reaches the renderer except through here. |
| Renderer | `src/renderer` | React UI, Zustand stores (`store/`), xterm, CodeMirror, browser panes, dictation worker |
| Shared | `src/shared/types.ts` (~2150 lines) | `IPC` channel map + `DevTermApi` interface + domain types. The contract both sides import (`@shared`). |

**The IPC rule (no exceptions):** every renderer→main capability is added in **all three places together** — `src/shared/types.ts` (`IPC` const + `DevTermApi`), a main handler in `src/main/ipc/*` (registered from `src/main/index.ts`), and the preload exposure in `src/preload/index.ts`. A mismatch is a compile error, which is why `npm run typecheck` is the gate. Streaming channels use the per-id suffix convention (`pty:data:<id>`, `ssh:data:<id>`, `agent:bridge-status:<id>`, …) plus the coalescer in `src/main/ipc/coalesce.ts`. Fire-and-forget renderer→main calls go over `ipcRenderer.send`; request/response goes over `invoke`/`handle`.

### Code map (high traffic)

| Area | Location |
| --- | --- |
| App / window / IPC registration | `src/main/index.ts` (`registerIpc()` wires ~20 `register*Ipc` modules; optional tray-resident lifecycle) |
| Local PTY | `src/main/pty/manager.ts`, IPC `src/main/ipc/pty.ts` |
| SSH / reconnect / SFTP / watch | `src/main/ssh/{manager,connection,auth,knownHosts,osDetect,sftp,watch,quick-connect}.ts`, IPC `src/main/ipc/ssh.ts` |
| Detached tmux sessions | `src/main/ssh/{tmux,detached-session}.ts`, UI `TmuxPicker` |
| Port forwards (`-L`, SOCKS `-D`) | `src/main/ssh/port-forward.ts`, UI `PortForwardPanel.tsx` |
| MCP server / policy | `src/main/mcp/{server,policy}.ts` |
| MCP tools: host / browser / handoff / preview / workspace | `src/main/mcp/{tools,tools-browser,tools-agent,tools-preview,tools-workspace}.ts` |
| Agent browser control | `src/main/browser/*` (control registry, snapshot refs, URL guard), IPC `src/main/ipc/browser-control.ts` |
| Agent launch (bundled + 9 fallbacks) | `src/main/agent/{launch,context,extension,agent-bin,host-backend}-*.ts` (`claude-`, `codex-`, `opencode-`, `kimi-`, `grok-`, `antigravity-`, `muse-`, `cursor-launch.ts`) |
| Agent UI + IPC + broadcast | `AgentPane.tsx`, `agent-window.{html,tsx}`, `lib/agent-ui.ts`, main `src/main/ipc/{agent,broadcast}.ts` |
| Custom agents and changed start commands | `src/main/agent/{agent-profiles,agent-start}.ts`, IPC `src/main/ipc/agent-profiles.ts`, UI `CustomAgentsCard.tsx`, `store/custom-agents.ts` |
| Approval rules & activity | `src/main/agent/{approval-rules,bridge-activity}.ts`, UI `AgentActivityPanel.tsx`, IPC `src/main/ipc/foundation.ts` |
| Search index | `src/main/search/*` (ANSI strip at ingest) |
| Git | `src/main/git/index.ts` (single file), UI `src/renderer/components/git/*` |
| Transfers | `src/main/transfers/{queue,store,resume}.ts` (`transfer.ts` is a self-test helper), IPC `src/main/ipc/transfers.ts` |
| Session restore | `src/renderer/lib/session-restore.ts`, `src/main/ipc/session-restore.ts` |
| SSH config import | `src/main/ssh/ssh-config-parse.ts`, Connections “Import SSH config” |
| Sessions / layout / settings stores | `src/renderer/store/{sessions,layout,settings}.ts` |
| Terminal chrome | `TerminalLayout.tsx`, `TerminalView.tsx`, `RemoteSessionView.tsx`, `LocalSessionView.tsx`, `BrowserPane.tsx`, `PreviewOverlay.tsx` |
| Tab labels / status | `src/renderer/lib/{tab-label,tab-status}.ts` |
| Themes / hotkeys / attention | `src/renderer/lib/{themes,hotkeys,attention}.ts` |
| Command blocks | `src/renderer/lib/{command-blocks,shell-highlight,autosuggest}.ts` |
| Selection → agent | `src/renderer/lib/{agent-selection,agent-selection-format}.ts` |
| Performance presets | `src/renderer/lib/performance-presets.ts`, Settings → System |
| Styles | `styles.css` imports `styles/{base,chrome,terminal,agent-chat,panels,motion}.css` |
| Settings import/export | `src/main/settings/settings-io.ts` |

## Sessions, layout, and the always-mounted invariant

- `Session` (`store/sessions.ts`) has `kind: 'local' | 'remote' | 'browser'`, plus `cwd` (OSC 7), `agentUiMode/agentKind/agentPtyId/agentBridgeState/agentPendingApproval`, `needsAttention/hasUnreadOutput/processRunning/exitCode`, `connectionId` (saved-SSH remotes), `groupId`, and browser-only `url/agentOwnedBy/firstTabKey`.
- Tiling model: n-ary split tree in `store/layout.ts` (`leaf` holds pane tabs; `split` divides `row`/`col` with fractional sizes; `groups` hold independent trees, home group id is `default`, shown as "Group 1" until restore or a workspace renames it). The group bar appears only with two or more groups; with one group its Save / Save back actions move to the status bar. A fresh run is that group with one local terminal; session restore reopens the saved groups and their terminals. `TerminalLayout.tsx` computes rects and renders one stable `.term-slot` per session. **Inactive groups stay mounted, hidden via `.term-hidden` (visibility + off-screen translate, never `display:none`).**
- **Critical:** never unmount `TerminalLayout`, never reparent xterm DOM slots — either destroys PTYs/SSH shells. Focus mode (`focusedId`, Ctrl/Cmd+Shift+Z) and zen mode (`zenMode`, Ctrl/Cmd+Alt+Z) only reposition/hide; never scale terminal text (blurs).
- Terminal grids: `CreateGridModal.tsx` + `lib/createGrid.ts` (max 4×4), restored via the shared `restoreGroup` path. Remote grid cells each get their own ssh2 client. Groups launched from workspaces carry `launchedFromWorkspaceId` in `groupFlags` for “Save back”.
- Tab labels compress long agent/shell activity (`lib/tab-label.ts`); busy tabs are width-capped. The first-run checklist is a full-width row of three cards above the panes (local terminal, save/import a connection, open Agent). Finished steps stay marked done, and each open card opens that surface. The row hides after all three or Dismiss — settings import must not resurrect it. Picking a theme is not required to finish it.

## Terminals

- **Local PTYs** (`src/main/pty/manager.ts`): shell comes from the `defaultShell` pref (`auto` / `pwsh` / `powershell` / `cmd` / `custom`); PowerShell gets OSC 7/133 prompt hooks (explicit shell args bypass injection). A fresh PTY exiting with no output fires `pty:startup-failure:<id>` with a targeted diagnostic (classic Windows PowerShell 5.1 signature failure). Windows uses the in-box ConPTY by default; the bundled `OpenConsole.exe` path is diagnostic-only via `DEVTERM_USE_BUNDLED_CONPTY=1` because that helper can crash during teardown on current Windows 11 builds. If Application Control blocks `conpty.node` (the unsigned addon inside `app.asar.unpacked`), `openLocalPty` (`src/main/pty/pty-fallback.ts`) starts the same shell through the inbox `conhost.exe` so the pane still runs commands, and the pane shows which file was blocked. That fallback has no live resize. Signing `.dll` and `.node` (`win.signExts`) is what lets the real ConPTY load on those PCs once a certificate is configured. Every PTY env sets `COLORTERM=truecolor` and strips inherited `NO_COLOR` / `FORCE_COLOR=0` so agent TUIs (especially Muse’s TextMate `tui.theme`) enable full syntax highlighting instead of a 16-color fallback.
- **Remote SSH — one primary ssh2 client per session** (`src/main/ssh/manager.ts`) is shared by shell, SFTP, exec, watch polling, port forwards, git ops, and agent tools on normal remotes. Connections can use the system OpenSSH agent (`src/main/ssh/auth.ts`; Windows named pipe `\\.\pipe\openssh-ssh-agent`), default on when no key or password is set. Windows compatibility mode is the scoped exception: when a Windows OpenSSH server resets a connection on a second channel (common with `MaxSessions=1`), command and SFTP work use isolated auxiliary clients, and active port-forward streams lease one bounded manager-owned forwarding transport, while the visible shell stays alone on the primary client. Direct hops set `setNoDelay(true)` — keep it. ProxyJump is `profile.jump` as one hop or an array of 1–2 extra hops (total including the target ≤ 3). TOFU host keys in `userData/known_hosts.json` (mode 0o600; mismatches rejected). Auto-reconnect with exponential backoff (`ReconnectPolicy`); session ids stay stable across reconnects.
- **Shell integration:** remote shells get OSC 7 (`__dt7`) and OSC 133 (`__dtA`/`__dtB`) hooks — idempotent bash/zsh wraps, PowerShell prompt fn on Windows remotes. Inside tmux, hooks emit DCS-wrapped OSC (`\ePtmux;…`) with `allow-passthrough` enabled. POSIX inject waits for login MOTD output to go idle (then `writeQuiet`: `stty -echo`, payload, `stty echo`) — never open the PTY with echo permanently off, never `clear`, never type setup into an existing tmux pane (fresh sessions only), and keep the deferred `${__dtA}`/`${__dtB}` PS1 references (baking the tmux DCS envelope into PS1 prints a stray `]` — regression-tested in `detached-session.test.ts`). Quiet commands (`STTY_DISABLE_ECHO`, `STTY_ENABLE_ECHO`, `buildPosixShellIntegrationSetup`, `buildQuietStartCwd`, `buildTmuxAttachCommand`) are prefixed with a leading space and run `buildPosixHistoryScrub()` (removing only DevTerm's own `DevTermReady`/`stty` lines from bash history and setting `HISTORY_IGNORE` in zsh) so remote shell history stays clean. The inject prints a private ready OSC after echo is restored; that marker is stripped and cancels the echo-restore failsafe so a second `stty echo` is not typed at the prompt. A restored start directory is `cd`'d inside that same quiet command (Windows: `Set-Location` in the PowerShell startup command), not typed as `cd "/path"` on the login prompt.
- **Detached sessions** (`remoteDetachedSessions`, default on): POSIX remotes with a *working* tmux (`tmux -V`, not just `command -v`) get a pane-local picker (`TmuxPicker` + `ssh.listTmux/attachTmux/killTmux`) with live pane preview, window/command/cwd metadata, create-and-attach, kill, or normal login shell. Reopen via pane button, Ctrl/Cmd+Alt+T, or palette. Attach is a child process, **never `exec`**, so prefix+d returns to the login shell. Switching while attached uses `tmux switch-client`. A tmux client that still exits reopens a normal shell without firing `ssh:exit`. Broken tmux installs skip the picker. Reconnect re-attaches only if the operator was still inside the chosen session.
- **`exec` timeouts** resolve `timedOut: true` with partial output — not a disconnect. Port forwarding: local `-L` and dynamic `-D` SOCKS5 (no-auth, CONNECT only).
- **Renderer:** terminals use the **canvas** addon on purpose (`lib/renderer.ts`) — WebGL is avoided because every session stays mounted and Chromium's ~16 WebGL context cap blanked panes. Fallback is xterm DOM. Do not switch to WebGL without a context-budget strategy. Default scrollback 10 000 (clamp 100–100 000).
- **Autosuggest** (`lib/autosuggest.ts` + `Autosuggest.tsx`, history-driven) uses OSC 133 `;B` as the command-input anchor; accepting sends keystrokes to the shell, never writes into the buffer. Requires working prompt hooks.
- **Command blocks** (`lib/command-blocks.ts`): OSC 133 tracking and per-pane comments remain in the library. The pane does not mount a command header or gutter bars — those covered the live prompt and stopped typed characters from painting while output was streaming. DevTerm's own prompt hooks emit A/B only. Comments already saved are appended the next time that pane’s agent is prompted. There is no bottom command input strip.
- **Find:** per-pane SearchAddon bar via `SearchBar`, opened from the xterm key handler **and** the App global hotkey through `openTerminalFind` / `registerFindOpener` in `lib/terms.ts`. Per-pane find is Ctrl/Cmd+Shift+F; global search is Ctrl/Cmd+Alt+F.

## Agent bridge (DevTerm Agent + 9 fallbacks)

**Product default:** `agentKind: 'devterm'` — the bundled multi-provider agent (`@earendil-works/pi-coding-agent` + packaged `node` binary), not an external CLI. `AgentKind = 'devterm' | 'claude' | 'pi' | 'opencode' | 'kimi' | 'grok' | 'codex' | 'antigravity' | 'muse' | 'cursor'`.

- **Structured Multi-Agent Chat Pane & `@file` Mentions** (`AgentChatPane.tsx`, `src/main/agent/chat/{manager,pi-rpc,acp-client,stream-json,transport}.ts`, `src/main/agent/workspace-files.ts`, `src/renderer/lib/chat-mentions.ts`): `AgentPane` defaults to `agentPreferences.surfaceMode: 'chat'` with a one-click `Chat | CLI` toggle back to the raw PTY terminal. All 10 agents run behind three structured stdio protocols: **Pi RPC** (`devterm`, `pi`), **ACP** (`antigravity`, `grok`, `kimi`, `muse`, `opencode`, `cursor` with automatic `stream-json` fallback), and **Stream-JSON** (`claude`, `codex`). On remote SSH sessions, external CLIs default to `remote-native` over non-PTY `SSHManager.openAuxProcess` (direct remote file access, zero MCP required, zero shell history noise), while `local-bridge` automatically reads `@mentioned` remote files over SFTP. Workspace `@file` autocomplete indexes local folders (`git ls-files` / walk) and remote folders (non-interactive SSH `git ls-files` / `find` / PowerShell / SFTP fallback) and also supports one-click `@` mention from `FileExplorer`.
- **Chat UI and slash commands:** the pane follows T3 Code's layout (`AgentChatPane.tsx`, `ChatTimeline.tsx`, `ChatComposerMenu.tsx`, `ChatModelPicker.tsx`, `lib/chat-timeline.ts`, `styles/agent-chat.css`). The `/` menu must never wait on a CLI: `src/shared/chat-catalog.ts` supplies default and built-in commands at once, a `commandsOnly` catalog request adds the operator's own command and skill files, and the slow CLI model probe lands last. `src/main/agent/chat/command-discovery.ts` finds those files in project and personal folders, locally or over SSH for `remote-native`. When a CLI can't run a file command itself, `resolveSlashPrompt()` in `manager.ts` sends the file's expanded text. Messages sent during a turn are queued in the pane; Stop holds the queue until the operator sends it.
- **Chat images and stopping:** the composer takes images by paste, drop, or picker (`lib/chat-images.ts` scales them to 2000 px / 3.5 MB; `ChatImages.tsx` shows thumbnails and the viewer). `src/main/agent/chat/images.ts` stores them in `userData/agent-artifacts/chat` (pruned after 30 days) and the renderer refers to them by id only, never by path. Delivery depends on the driver: Pi RPC, Claude (`--input-format stream-json`), and ACP agents that advertise `promptCapabilities.image` get the bytes; Codex and OpenCode get file flags; the rest get file paths in the prompt. `remote-native` CLIs that need a file get a copy in `~/.devterm-chat-images` over SFTP. Escape stops the reply from anywhere in the pane, after any open menu has closed; Ctrl/Cmd+Enter stops it and sends the draft at once. Stop can land while a CLI is still starting, so turn code must check `msg.status` after each await.
- **Chat titles** (`src/shared/chat-title.ts`, `src/main/agent/chat/title.ts`): `quickTitle()` names a chat at once, then `startTitle()` in `manager.ts` has a throwaway copy of the same CLI write the real one. That run must never act on the prompt: tools are off where the CLI allows it (`titleArgs()`, `titleEnv()`), approvals are refused, and the first tool call ends it. CLIs without a safe print mode are named over ACP, or keep the quick title (local Cursor does, because its config pre-approves every tool).
- **Tool rows** (`src/main/agent/chat/tool-summary.ts`): every driver turns tool arguments into a row through `describeToolInput()`, which also unwraps MCP proxy calls such as Antigravity's `{ ServerName, ToolName, Arguments }`. Add new argument shapes there, not in a driver.
- **CLI updates** (`src/main/agent/updates.ts`, `store/agent-updates.ts`, `AgentUpdatesCard.tsx`, Settings → DevTerm Agent): compares each local CLI's `--version` with the version its vendor publishes, and updates by running the CLI's own updater without a terminal. DevTerm never replaces a binary itself. Muse has no update command, so its launcher runs once with `MUSE_SYNC_UPDATE=1`. CLIs on SSH hosts are not covered. Custom agents use the operator's `updateCommand`, run through a shell, with no version lookup.
- **Custom agents** (`agent-profiles.ts`, `agent-start.ts`, `CustomAgentsCard.tsx`): `AgentKind` also includes `custom:<id>`. An `AgentProfile` is either a custom agent or a changed start for a built-in external CLI (never `devterm`). Every launch path takes its program, leading arguments, and variables from `resolveLocalStart()` / `resolveRemoteStart()`; don't read a CLI path elsewhere. Commands are split into words, not run by a shell. Custom agents have a CLI view, plus chat over ACP when they have a `chatCommand` (`agentSurface()` picks the view). They run without the MCP bridge in the CLI view, get it in local ACP chat only if they advertise HTTP MCP, and always run `remote-native` on SSH hosts. Variable values never reach the renderer (only `envNames`) and go to SSH hosts only when `onHosts` is set. Use `useAgentKindMenu()` for agent menus and `isBuiltinAgentKind()` before indexing a per-kind table.
- **Chat launch files:** always go through `replaceLaunchFiles()` in `manager.ts`. It removes the previous turn's config before writing the next; the other order strips the live bridge token from the persistent CLI homes and gives HTTP 401 (`bridge-login.test.ts`).

| Kind | Prep | How it reaches MCP |
| --- | --- | --- |
| `devterm` | `prepareBuiltinAgentLaunch` in `launch.ts` | Bundled Node + CLI + `devterm-mcp.mjs` extension. **Remote:** `--no-builtin-tools` (host work is MCP). **Local:** builtin fs/shell on, process cwd = operator folder; MCP is browser-only |
| `pi` | `prepareAgentLaunch` | PATH `pi` + same extension isolation flags |
| `claude` | `claude-launch.ts` | Native MCP via `--mcp-config`; `--dangerously-skip-permissions`; Bash is off for bridged remotes |
| `opencode` | `opencode-launch.ts` | Per-session `opencode.json` remote MCP entry; tools as `devterm_*` |
| `kimi` | `kimi-launch.ts` | Isolated `KIMI_CODE_HOME` with `mcp.json` (plus `.kimi-code/mcp.json` on remote); tools as `mcp__devterm__*` |
| `grok` | `grok-launch.ts` | Per-session `.grok/config.toml` HTTP MCP; tools as `devterm__*` |
| `codex` | `codex-launch.ts` | Isolated `CODEX_HOME/config.toml` HTTP MCP; tools as `mcp__devterm__*` |
| `antigravity` | `antigravity-launch.ts` | `.agents/mcp_config.json` + `.antigravitycli/mcp_config.json` (`serverUrl`, legacy `.antigravity/mcp.json` compat) and safe merge/cleanup in `~/.gemini/config/mcp_config.json` for Google `agy` |
| `muse` | `muse-launch.ts` | Isolated `%LOCALAPPDATA%\\Programs\\muse\\muse.cmd`/PATH launcher, temporary `settings.json` streamable HTTP MCP, `--yolo`; safe model/reasoning/TUI preferences are copied in while permissions/hooks/global MCP stay excluded; isolated sessions pin `tui.color_depth: truecolor` so TextMate themes apply; remote native shell/workspace writes disabled |
| `cursor` | `cursor-launch.ts` | Official `%LOCALAPPDATA%\\cursor-agent\\cursor-agent.cmd` (prefer over bare `agent` on PATH), isolated `HOME`/`USERPROFILE` with `.cursor/mcp.json` HTTP MCP, `--yolo --approve-mcps --sandbox disabled` |

- MCP bridge (`src/main/mcp/server.ts`) on `127.0.0.1:<random-port>` gated by a random Bearer token. Loopback `Host` (`127.0.0.1`, `localhost`, `[::1]`) and loopback/`null` `Origin` headers are accepted (external origins rejected with 403 and logged to `bridge-activity`), and local PTYs automatically merge `127.0.0.1,localhost,::1` into `NO_PROXY`/`no_proxy`. MCP launch uses policy mode `full` (no DevTerm confirm modal), and every CLI starts with its own approvals off (`src/main/agent/full-access.ts`): headless CLIs have nobody to ask, so Codex `exec` cancels any MCP call it would prompt for. ACP and Pi approval requests are answered by `autoApprovalOption()`; only real multi-choice questions reach the chat pane. Claude refuses `--dangerously-skip-permissions` as root, so root gets an allow list. On bridged remotes the CLI's own shell stays off for Claude, Codex, Grok, OpenCode, and Muse, because it would run on the operator's computer. Approval rules (`approval-rules.ts`, `userData/approval-rules.json`, UI under Settings → Agent guardrails) remain a **PRE-CHECK** allow/deny/ask at the MCP boundary. There is no per-session policy picker.
- **Persistent agent workspaces & homes** (`src/main/agent/workspace-dirs.ts`): remote `local-bridge` launches use a deterministic persistent workspace (`userData/agent-workspaces/<hostKey>` with `.devterm-workspace.json` metadata) and persistent CLI homes (`userData/agent-homes/<kind>` for Codex, Kimi, Cursor, Grok, Muse) instead of throwaway `tmpdir()` directories. Only ephemeral MCP credential configs live in `userData/agent-runtime/` and are deleted/scrubbed on close (plus swept at startup alongside legacy `tmpdir()/devterm-*` leftovers).
- **Optional remote-native CLI execution** (`agentPreferences.remoteExecutionMode: 'local-bridge' | 'remote-native'`, toggleable in Settings and `PaneAgentControls` for remote sessions): runs external CLIs (`claude`, `codex`, `opencode`, `pi`, `cursor-agent`, `kimi`, `grok`, `agy`, `muse`) directly on the remote SSH host over an auxiliary SSH PTY channel (`SSHManager.openAuxShell` attached via `PtyManager.attachExternal`) in the active remote `cwd`, natively continuing sessions that already exist on the remote machine.
- **Host tools** (`tools.ts`, remote only, against `SshHostBackend`): `ping`, `get_host_context`, `run_command`, `list_dir`, `read_file`, `write_file`. Local agents do **not** register these (`hostTools: false`); they use the CLI's own tools in the operator folder (`resolveLocalSpawnCwd`). Relative paths and `run_command` on POSIX remotes honor the live POSIX cwd from OSC 7; Windows remotes use the Windows compatibility clients and Windows path wrappers.
- **Workspace read tools** (`tools-workspace.ts`): `git_status`, `git_diff`, `search_terminals`. No `git_commit` / `git_push`.
- **Browser tools** (`tools-browser.ts`, Settings → DevTerm Agent toggle, default on — 17 tools): `browser_list/open/navigate/snapshot/click/type/fill/select/scroll/hover/wait/focus/press_key/screenshot/attach/detach/close`. Agent-owned tabs (badged `AGT`) are freely drivable; operator tabs need `browser_attach` first (no confirm unless an approval rule asks; in-memory grants cleared on Stop/close). `browser_open` places a pane beside the calling session and does not change the operator's active terminal, group, or focus mode. Driving a tab draws a pointer over the webview — click, type, scroll, hover, and navigation — plus an "Agent" chip on the browser tab strip, so the action stays visible even if the page covers the cursor. Pointer coordinates are guest-viewport fractions (`x / innerWidth`), not a raw zoom multiply. Snapshots inject ref tags (`data-dt-ref`); results carry an UNTRUSTED banner (prompt-injection defense). Interactions prefer trusted CDP Input with DOM-event fallback. Navigation reuses the guest URL guard — http(s)/about:blank only. Password fields follow the policy ladder; approval-rule prefixes match URLs/origins. Console errors, nav failures, and download starts are appended to tool results.
- **Preview tools** (`tools-preview.ts`, same toggle): `preview_open`, `preview_snapshot`, `preview_comments`. Preview is always local (http(s) or a folder served on `127.0.0.1`); remote apps use existing `-L` forwards.
- **Local handoff** (`tools-agent.ts`, local-only, default on): `agent_list`, `agent_delegate`, `agent_message` — visible sibling tabs, source cwd/leaf preserved, per-source delegate cap, never registered on remote bridges. Close the target tab to stop only that agent.
- Briefings: remote writes `AGENTS.md` inside the persistent host workspace (`buildAgentsMd`); local appends `buildLocalNativeMd` via provider-specific prompt flags (or a temporary markdown file path for OpenCode's `instructions`) without planting files in the project. Muse uses its remote `AGENTS.md`; local Muse native-tool guidance comes from the visible MCP/tool descriptions. Cursor uses remote `AGENTS.md` plus `--yolo --approve-mcps --trust`; local Cursor guidance is planted under the isolated `~/.cursor/rules/devterm-local.mdc`.
- Bridge status over `agent:bridge-status:<id>`; MCP `notifications/message` heartbeat every 25s; renderer pushes live cwd via `agent:set-cwd`; confirmations (`agent:confirm`) time out after 120s as `'timeout'`. Confirms and PTY data are **broadcast** to every `BrowserWindow` so a floating agent window can approve and stream. Once the agent PTY is live, a listening MCP bridge shows `Local agent` (local) or `MCP standby` (remote) rather than an indefinite `Waiting for agent`.
- **Agent History** (`src/main/agent/session-history.ts`, `src/main/agent/remote-sessions.ts`, `AgentHistoryPanel.tsx`, `lib/prompt-capture.ts`): persists sessions in `userData/agent-history.json` + `userData/agent-history/<id>.jsonl` (with Windows-safe write fallback), captures typed interactive prompts from `AgentPane`, discovers local CLI sessions (`~/.pi/agent/sessions`, `~/.claude/projects`, `~/.codex/sessions`, `userData/agent-homes/codex/sessions`), and scans/hydrates pre-existing sessions directly from connected remote SSH hosts (`agent-history:scan-remote` / `fetch-remote`) for resume via continuity brief or `remote-native` CLI.
- **Agent PTY is not killed on its own exit** — bridge + runtime files stay up for auto-restart after SSH reconnect; cleanup only on explicit **Stop** / session close / quit. Activity log: `bridge-activity.ts` → `AgentActivityPanel.tsx` (filterable, exportable JSONL).
- Resume keys: remote `deriveAgentSessionId` (saved connection or `user@host:port`); local `deriveLocalAgentSessionId(cwd)` so two folders never share a transcript. When `resumeSessions` is on, launch uses `--session-dir <userData>/agent-sessions --session-id <stable-id>`, else `--no-session`.
- DevTerm Agent settings (`agentPreferences` in `store/settings.ts`): provider/model, ordered `fallbackModels` (`provider/model` pairs) used on HTTP 408/429/5xx via `registerModelFailover` in `extension.ts`. Credentials never cross DevTerm IPC — keys stay in Pi's auth store (`~/.pi/agent/auth.json`) or process env; `agent:capabilities` reports runtime version, model catalog, and authenticated-provider **presence** only. Instruction-only skills allowlistable with SHA-256 pin (`trustedSkills`, re-checked every launch); executable third-party extensions stay disabled.
- **Agent UI modes — process lifetime ≠ UI placement** (`session.agentUiMode`, `store/sessions.setAgentUi`; main tracks via `agent:set-ui-mode`, broadcasts `agent:ui-mode-changed`):

| Mode | UX |
| --- | --- |
| `docked` | Side column beside the remote shell |
| `hidden` | Full terminal estate; process keeps running; chip shows mode + last task |
| `floating` | Separate OS `BrowserWindow` (`agent-window.html` + `agent-window.tsx`) for multi-monitor |

- `agent:open` is **idempotent** unless `forceRestart` (Restart button). Mode switches reattach and must never kill the agent. The agent transcript stays pinned to the latest output unless the operator scrolls; hidden panes ignore clamped viewport events, and the PTY is resized only after the pane size settles. Main window keeps a **stashed** `AgentPane` (`.agent-ui-stash` + `.term-hidden`) while alive so scrollback survives; only the active surface sends input/resize and attention chimes. **Open Agent** sits on the pane tab strip (`PaneAgentControls`) and in the status bar: sparkle launches, the backend name is labeled next to its mark, hide/float/stop once running. Remote docks a side column; **local occupies the pane** (shell stays mounted, hidden) so the MCP bridge incl. `browser_*` stays wired. Floating window: Dock/Hide/Stop; OS close (X) demotes to `hidden`. Closing the remote tab calls `agent.close` + `agent.closeWindow`. Helpers: `lib/agent-ui.ts` (`ensureAgent`, `stopAgent`, `setAgentUiMode`). **Ask agent about this** (`lib/agent-selection.ts`) quotes a terminal or editor selection into the pane agent.
- Attention signals (`lib/attention.ts`) are agent-oriented: Web Audio chime, OS notification + taskbar flash, tab badge, idle-after-burst detector (heuristic — no OSC 9/133-C/D protocol).

## Files, editor, browser panes

- `FileExplorer` follows the active shell cwd: local via fs IPC, remote via SFTP on the same ssh2 client. Shared `FsApi` abstraction (`src/renderer/lib/fsapi.ts`). Listings live-update via `FsApi.watch()` (local `src/main/fs/watch.ts`; remote SFTP poll at 2500ms); remote watches pause while their group is hidden/hibernated and do one refresh on focus — never add manual refresh as the primary path.
- Editor: CodeMirror 6 (`EditorView.tsx`), max 5 MiB (`MAX_EDIT_BYTES`), original EOL re-applied on save; sanitized Markdown preview (`lib/markdown-preview.ts`, marked GFM + DOMPurify; Edit/Side/Preview, Ctrl/Cmd+Alt+M). Opening a file must keep the Terminals/file tab strip so users can leave the editor.
- Dual-pane SFTP browser uses the **persistent transfer queue** (legacy ad-hoc transfer IPC is gone from the renderer).
- Browser panes: `<webview>` on partition `persist:browser`, hardened in `src/main/index.ts` + `src/main/ipc/browser.ts` (preload stripped, `nodeIntegration: false`, http(s)/about:blank only with other schemes to the OS browser, sensitive permissions default-denied, de-Electroned UA). Untrusted HTTPS certificates use an in-app prompt (deny by default, remembered until quit), not a native OS dialog. Per-origin zoom in `userData/browser-zoom.json`; downloads to `userData/Downloads` with ~150ms-throttled progress. Browser panes are sessions (groups/tabs/splits/focus) but create no PTY or SSH channel.

## Search, palette, git, transfers, dictation, workspaces, restore

- Global search (`src/main/search/index.ts`): in-memory ring per session (default 2000 lines; performance presets can set 1000–10 000), fed by local PTY **and** remote SSH output; ANSI/VT/C0 stripped at ingest. Optional persistent tail: `settings.searchPersist` → `userData/search/<sessionId>.jsonl` (FIFO cap).
- Command palette (Ctrl/Cmd+K, user-overridable in `lib/hotkeys.ts`): fuzzy + frecency; Actions / Snippets / Connections / Workspaces / History. History merges DevTerm records with host shell-history files; PSReadLine multi-line (trailing-backtick) continuations are reassembled, multi-line junk excluded rather than mangled. Snippets (`userData/snippets.json`) support `{{placeholders}}`.
- Git panel (`components/git/*`, logic `src/main/git/index.ts` + `src/main/ipc/git.ts`): **full read + write** (status/diff/log/branches/remotes/stash/tags/blame/show + checkout/branch/fetch/pull/push/commit/stage/discard/tag/remote/merge). Remote ops reuse the session's exec channel; `git:on-change` polls every 5s while visible, pauses for hidden/hibernated groups, and performs one sweep on focus; writes invalidate the status cache. Graph in `GitGraphView.tsx`. Destructive actions use shared `ConfirmDialog`, never `window.confirm`. (A stale “read-only” comment in `types.ts` is wrong — do not re-introduce read-only framing.)
- Persistent transfer queue (`src/main/transfers/*`, `userData/transfers.json`): concurrency 2, survives restarts. Incomplete items rehydrate as paused with a `.partial` file and Resume continues from the persisted offset after a source size/mtime check; cancel leaves the partial. Progress events are coalesced; `selectVisible` is last-24h and must stay referentially stable for Zustand (use `useShallow`).
- Voice dictation: renderer-only Whisper (`src/renderer/lib/stt/*`), WebGPU→WASM fallback, push-to-talk (Ctrl/Cmd+Shift+M). Model weights are not in the installer; the first dictation downloads the chosen Whisper model and caches it in `persist:browser`. `ort/*.wasm` (the runtime, not the model) must stay `asarUnpack`ed, once. Worker crash recovery discards stale ready messages.
- Workspaces (`userData/workspaces.json`, no secrets): capture / launch / rename / duplicate / `autoLaunch` on boot (each into its own group). Ad-hoc SSH sessions without a saved `connectionId` are skipped on capture.
- Session restore (`settings.sessionRestore`, default on): debounced snapshot of groups → `userData/session-restore.json`; boot order is auto-launch workspaces → restore snapshot → one local terminal in the home group. Restores local shells with a bounded raw ANSI tail, saved and ad-hoc SSH drafts, browser panes with all in-pane tabs, agents, and editors. Ad-hoc credentials stay in an opaque safeStorage sidecar and missing secrets produce a needs-auth tab. Restore/workspace remotes paint their tabs first, connect the active group with a 300ms start stagger, and use `remoteConnectMode` for background groups.
- SSH config import (Connections → “Import SSH config”, `ssh-config-parse.ts`): concrete Hosts only, merges Host * defaults, skips duplicates, no passwords. QuickConnect (`userData/quick-connect.json`): MRU `host:port:user` triples (cap 20) feeding the host datalist; known-hosts management UI under Connections.

## Settings, theme, window

- Settings (`store/settings.ts`: theme, terminal prefs, autoReconnect, attention, agentKind/agentPreferences, remoteDetachedSessions, sessionRestore, remoteConnectMode, `keepSessionsInTray`, hibernate knobs, `searchIndexLines`, performance presets, defaultShell, gitPanelOpen, keybindings overrides, stt, searchPersist, …) persist to renderer `localStorage` (`devterm.settings.v1`), mirrored to `userData/settings.json` via `settings:sync`. Export/import (`src/main/settings-io.ts`) strips secrets and merges through the same normalizers as load. Settings → System offers Balanced / Low memory / Full fidelity presets. Local performance telemetry is on-demand `performance:snapshot` IPC polled ~3s from that page — nothing sampled in background or uploaded.
- One theme drives chrome + xterm palette via CSS variables (`lib/themes.ts`, 9 themes incl. Glass) — use variables / `color-mix` (e.g. `--danger`, `--ok`, `--font-mono`, `--font-ui`), never hardcoded colors. Motion is CSS-only behind `prefers-reduced-motion` guards; never animate/scale the xterm viewport.
- Keybindings: ids in `lib/hotkeys.ts`, user-overridable; App focus guards avoid firing most shortcuts while typing in an editor.
- Window: normal framed opaque BrowserWindow — Windows owns snapping/titlebar; never add custom snap or fake window controls. Key flags: `backgroundThrottling: false`, `webviewTag: true`, `autoHideMenuBar`, caches pinned into `userData`, top frame navigation-locked, `appUserModelId com.devterm.app`. Optional `keepSessionsInTray` hides the main window while the main process, PTYs, SSH clients, and agents stay alive; tray reopen sends every terminal surface through hibernate replay.
- Auto-update: `src/main/updater.ts` (electron-updater, GitHub `AEmad99/devterm`, unsigned, skipped in dev/self-test).
- Shared UI helpers: `ConfirmDialog`, `useEscapeKey`, `formatBytes`, `ModalShell` a11y (`role="dialog"`, `aria-modal`, `aria-labelledby`); pane tabs use `role="tablist"` / `role="tab"`.

## Persistence

| Store | Contents |
| --- | --- |
| `userData/connections.json` | Saved SSH profiles; secrets safeStorage-encrypted (incl. bastion `jump`) |
| `userData/workspaces.json` | Workspace snapshots (no secrets) |
| `userData/snippets.json` | Command snippets |
| `userData/approval-rules.json` | Agent allow/deny/ask rules |
| `userData/agent-profiles.json` | Custom agents and changed start commands; variable values safeStorage-encrypted where available, never in a settings export |
| `userData/known_hosts.json` | TOFU host keys (mode 0o600) |
| `userData/transfers.json` | Persistent transfer queue (incomplete items pause with a `.partial` file and can be resumed) |
| `userData/browser-zoom.json` | Per-origin webview zoom |
| `userData/bridge-activity.jsonl` | Agent bridge activity log |
| `userData/settings.json` | Settings mirror from renderer |
| `userData/agent-sessions/` | Optional resumable DevTerm Agent transcripts |
| `userData/agent-artifacts/` | Agent browser screenshots (`browser_screenshot`) and pasted images; `chat/` holds images attached in agent chat |
| `userData/annotations/` | Preview overlay comments JSON |
| `userData/skills/` | Operator instruction-only markdown skills |
| `userData/notify-secrets.json` | Encrypted idle-notify webhook/Telegram secrets |
| `userData/search/<sessionId>.jsonl` | Optional persistent search tail |
| `userData/quick-connect.json` | MRU host triples |
| `userData/session-restore.json` | Last-session groups/layout snapshot (no secrets) |
| `userData/session-restore-secrets.json` | safeStorage-encrypted ad-hoc SSH restore secrets keyed by opaque snapshot ids |
| `userData/Downloads/` | Browser downloads |
| Renderer `localStorage` `devterm.settings.v1` | Full settings (no secrets) |
| Renderer `localStorage` `devterm.block-comments.v1` | Per-pane command-block comments |

**In-memory only:** live sessions/layout (mirrored to session-restore when enabled), group flags, editors, transfer runtime, agent processes, search index (unless `searchPersist`), dictation state.

## Packaging

- `electron-builder.yml`: `appId com.devterm.app`, NSIS x64 (`oneClick: false`, `perMachine: false`), unsigned (`verifyUpdateCodeSignature: false`), `npmRebuild: false`, GitHub provider `AEmad99/devterm`. NSIS reinstall logic in `resources/installer.nsh` force-kills install-dir processes (elevated UAC inner installs skip stock `CHECK_APP_RUNNING`).
- `asarUnpack` must keep: `node-pty`, `**/*.node`, `ort/*.wasm`, agent Node binary (`node/bin/**`), `@earendil-works/**` and the listed agent runtime dependency closure.
- Audit-driven `overrides` in `package.json` (`adm-zip`, `sharp`) pin those transitives above their vulnerable ranges — their parents (`onnxruntime-node`, `@huggingface/transformers`) don't. Re-check `npm audit` after any upgrade touching them. Dropping entries breaks the built-in agent (external Node can't resolve modules inside `app.asar`) or dictation.
- Windows packaging must ship `node-pty/build/Release/conpty.node` (and the rest of the prebuilt Release dir). The npm package's `files` field omits `build/`; `scripts/before-pack.cjs` patches that in, and `scripts/after-pack.cjs` fails the build if the unpacked output is still missing the natives. It also mirrors `node_modules/@earendil-works/pi-coding-agent/node_modules/` into `app.asar.unpacked` — builder collection drops the nested-only closure the external agent node needs (verified by packaged boot probe). Never ship a Windows installer that cannot spawn a local PTY.
- Unsigned builds: pass `CSC_IDENTITY_AUTO_DISCOVERY=false` if packaging hits winCodeSign symlink issues on Windows.

## Tests

`*.test.ts` files (run via `npm run test`): agent launch modules (`agent-bin`, `launch`, `claude`, `codex`, `opencode`, `kimi`, `grok`, `antigravity`, `muse`, `cursor`), approval-rules, agent profiles, agent updates, agent context, host-backend, browser control/interact/snapshot/url-guard, MCP policy/tools-agent/tools-register/tools-list, search ansi/index, ssh detached-session/manager lifecycle/OS detection/ssh-config-parse/tmux/windows-host/auth, shell-quote, history-parse, pty-native-pack/win-exe-label, transfer resume/store/queue, full access, chat command discovery, chat images, chat titles, tool summaries, plus renderer-side chat commands/mentions/timeline, extractCommandPrefix, file sort, markdown-preview, snippets, stt resample, tab-label, tab-status, transfer stats, layout, command-blocks, shell-highlight, performance presets, agent-selection, and SSH session status lifecycle. Large surfaces (layout DnD, live SSH reconnect, SFTP queue, multi-window agent) rely on self-test + manual QA — the biggest coverage gap.

## Critical rules

- Keep terminals mounted: hide with `.term-hidden`; never unmount `TerminalLayout` or reparent xterm DOM slots.
- Never rebuild node-pty; keep node-pty, `ort/*.wasm`, and the bundled agent runtime `asarUnpack`ed.
- Add IPC through shared types + main handler + preload together; register new `src/main/ipc/*` modules from `registerIpc()` in `src/main/index.ts`.
- Keep one primary SSH client per session for normal remotes. Windows OpenSSH compatibility may use the manager-owned command-only, SFTP-only, and pooled forwarding auxiliary clients when the target cannot multiplex shell/session channels; never add untracked duplicate connections. A Windows shell channel that closes without an exit status gets bounded recovery while its transport is alive.
- Preserve OSC 7 cwd tracking and OSC 133 prompt markers (local + remote, incl. tmux DCS wrapping and the deferred `${__dtA}`/`${__dtB}` PS1 form).
- Use `FsApi.watch()` for live listings; no manual refresh as a primary path.
- Respect the MCP policy boundary in new tools; approval-rules pre-check overrides the mode for allow/deny. Credentials for model providers never travel over DevTerm IPC.
- Agent terminal output is user-facing data, not app state; don't kill the agent PTY on its own exit.
- Agent **process lifetime ≠ UI mode**: hide/float/dock must not call `agent.close`; only explicit Stop / session close / quit. Keep `agent:open` idempotent unless `forceRestart` — but the reattach path must also require the stored `lastOpts.kind` to match, otherwise switching kinds in the picker silently re-shows the old kind's live process.
- Settings persist to renderer `localStorage`, mirrored to `userData`; export/import bundles strip secrets and merge through normalizers.
- Incomplete SFTP transfers persist as paused `.partial` files and resume from the stored offset after a source size/mtime check; cancel leaves the partial.
- Use theme CSS variables; keep motion out of the xterm viewport and behind reduced-motion guards.
- Keep the BrowserWindow normal/framed; Windows owns snapping — no custom window controls.

## Known limits (verified against code — re-verify before fixing)

- **Windows remotes are first-class for agents:** OpenSSH exec is wrapped in PowerShell (`Set-Location` + EncodedCommand) so `run_command` and relative file tools follow OSC 7 cwd. SFTP paths round-trip `C:\\Users\\...` and `/C/Users/...`. Interactive Windows shells launch PowerShell with OSC 7/133.
- **No mutating git MCP tools and no forward MCP tools** — `git_status` / `git_diff` / `search_terminals` are read-only; push/commit and port forwards stay in the Git panel, `run_command`, or the port-forward UI.
- **Restore is bounded:** local shells, saved/ad-hoc SSH drafts, browser panes with all tabs, agents, editors, and up to 2,000 raw ANSI lines per session survive restart; restored remotes are lazy outside the active group to avoid an SSH connection stampede. Scrollback is capped at 10,000 lines and 2 MiB per session (32 MiB total), ad-hoc passwords/passphrases are never written to the restore JSON, and missing secrets require operator re-entry. Local detach/reattach is not shipped (PTYs die with the app).
- **ProxyJump is capped at two extra hops** (three including the target). The terminal does not mount a command header or highlight bars. A Warp-style block canvas is not shipped. No programmable app CLI/socket API, no inline images/sixel, no OSC 9/99 attention protocol.
- **Mount-everything × renderer cost:** every session's PTY, SSH shell, and agent process stays mounted by design; hidden non-active groups can dispose their renderer xterm surfaces after the configurable hibernate delay (30s by default) and replay a bounded raw-output ring on focus. Attention-needed sessions and dirty editor sessions stay rendered. Browser panes/editors are not hibernated, and there is no automatic process hibernate.
- **Tray stay-resident is in-process only:** `keepSessionsInTray` is off by default; when enabled, the window's X hides to the tray and reopens the same live session ids through hibernate replay. Explicit Quit DevTerm, OS shutdown, or an installer-driven process close still tears down the app and local PTYs; reboot survival, a supervisor executable, and reattaching to a dead ConPTY are not supported.
- **Electron 29 age:** behind current majors; upgrade is a project (webview, node-pty ABI, asarUnpack), tracked as platform risk. macOS is not a product focus (no signed release pipeline).
- Open GitHub issues (`AEmad99/devterm`): **#1** command syntax highlighting — highlighting applies to CodeMirror files; the raw PTY stream stays the shell’s. **#2** preview + annotate MVP is in-tree (localhost / forwarded port / local folder, comments, MCP tools); leftover polish (port detect, richer drawing) can be follow-up tickets.

## Doc pointers

- `README.md` — user-facing product description and quick start.
- `CLAUDE.md` — longer narrative walkthrough of user flows (overlaps this file; this file wins on conflicts).
- `CHANGELOG.md` — release history.
