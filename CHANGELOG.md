# Changelog

All notable changes to DevTerm are documented here. The most recent section is
at the top. Dates are ISO `YYYY-MM-DD`.

## 1.18.0 — 2026-12-29

### Added

- **More themes.** 26 built-in themes, including two true-black ones (**Pitch Black** and **Neon Black**), GitHub, Monokai, Rosé Pine, Kanagawa, Everforest, Night Owl, Vesper, Synthwave, and the first light themes. New installs start with **DevTerm Dark**; existing installs keep the theme they have.
- **Import, edit, and share themes.** Settings → Appearance takes theme files from VS Code, Cursor, Windows Terminal, iTerm2, Ghostty, kitty, or another DevTerm. Choose **Import theme** or drop the files on the list. **Customize** copies any theme and previews your changes as you make them. Your own themes can be exported and deleted. Hard-to-read text is adjusted automatically. **Change color theme** in the command palette opens the same page.

### Changed

- **Cleaner interface.** Tabs, side panels, dialogs, menus, settings, the Git panel, and agent chat share one quieter style with consistent spacing and controls. The interface font (Inter) and JetBrains Mono are now included. The first-run cards are a single slim row, and the title bar follows the theme.

### Fixed

- Changing the theme now also changes the terminal background. A background color you picked yourself is kept.
- The command palette lists the best match first, and a resting mouse pointer no longer changes which command Enter runs.
- A floating agent window follows theme changes.

## 1.17.1 — 2026-12-29

### Fixed

- **Previous chats dropdown in Agent Chat is now visible and searchable.** A CSS cascade bug in `v1.17.0` pushed the header thread-switcher dropdown above the top edge of the chat pane where it was clipped out of view. The dropdown now opens cleanly below the header without horizontal clipping, includes a live filter box, groups sessions into **This computer / This host** and **Other hosts**, and updates live as connected SSH hosts finish scanning.
- **History button in Agent Chat now opens the full sessions list** instead of jumping directly into the current session's detail view.
- **Agent History panel styling and layout.** Replaced an undefined CSS variable (`--bg-elev`) on the host filter dropdown so it matches the active theme, aligned the panel header onto a single row, gave session cards full width for titles and previews, and moved the detail view's **Continue / Continue here / On host** buttons into a dedicated wrapping action bar.
- **Automatic background remote SSH scanning and wider CLI discovery.** Connected SSH hosts are now scanned automatically in the background whenever history is listed (without needing to open the side rail first), Windows SSH remote scans now read up to 60 lines to extract chat titles and folders, local/remote discovery now covers Kimi (`~/.kimi/sessions`, `~/.kimi-code/sessions`, `agent-homes/kimi/sessions`) and CLI env home overrides, and resuming a remote-host chat hydrates its transcript even from a local or different-host pane.

## 1.17.0 — 2026-12-29

### Added

- **Continue previous agent chats.** Every chat in the Agent Chat view is now saved with its messages, tool steps, title, and native CLI session ID. Click **Continue** (or **Continue here**) in Agent History, or click the thread title in the chat header to switch to a recent chat from any host. DevTerm restores the prior messages in the timeline and resumes the underlying agent session (Pi `--session`, ACP `session/load`, or Claude/Codex `--resume`), falling back automatically to a continuity brief if the CLI cannot resume natively or when switching agents. Active chats also restore across app restarts.
- **Cross-host session context for every agent.** Agents now receive a bounded digest of recent sessions across this computer and all SSH hosts, and have read-only MCP tools (`list_agent_sessions`, `search_agent_history`, `read_agent_session`) to inspect and search past chats on any host. Unfetched remote-host transcripts are hydrated automatically when a matching SSH session is connected.
- **Host filter and automatic remote scanning in Agent History.** Agent History now scans all connected SSH sessions automatically and lets you filter past chats by host.

### Fixed

- **Agent History now records Chat-mode conversations.** Previously, prompts, replies, and titles sent in the default Chat view were silently dropped from Agent History, and clicking Resume from Agent History had no effect in Chat mode.

## 1.16.0 — 2026-12-28

### Added

- **Attach files to agent chat.** Choose **+ → Upload files or images**, drop files anywhere in the chat, or paste them with Ctrl+V. Each file shows as a card with its name and size. In a local session the agent opens the original file. In an SSH session DevTerm copies the file to `~/.devterm-chat-files` on the host, where the agent reads it. Copies older than 30 days are removed the next time you send a file to that host. A message can have up to 10 files, and copied files can be up to 50 MB each.
- **Split an open file with the terminal.** A file can sit beside the terminal or beside another open file. **Split right** and **Split down** work from the file tab, the editor toolbar, and the same shortcuts used for terminals. The terminal keeps running underneath.
- **Send now in agent chat.** While the agent is replying, a **Send now** button appears next to the queue button once you type, and on each queued message. It stops the current reply and sends that message at once. Enter still queues, and Ctrl+Enter still does the same as the button.
- **Add your own agents.** Settings → DevTerm Agent → Custom Agents takes a name, a start command, and optional environment variables, chat command, and update command. The agent then appears in the agent menus next to the built-in ones, on this computer and on SSH hosts. Agents that support the Agent Client Protocol can use the Chat view; others open in the CLI view. The same card changes how a built-in external agent starts, for example through a wrapper. Variable values are stored with your system's encryption where it is available, and custom agents are not part of a settings export. To give the agent DevTerm's browser tools in the CLI view, and to let it work on an SSH host from this computer, add the option it uses for MCP servers under DevTerm tools arguments, for example `--mcp-config {mcp-config}`.
- **Update agent CLIs from inside DevTerm.** Settings → DevTerm Agent → Agent Updates shows the installed and latest version of Claude, Pi, OpenCode, Kimi, Grok, Codex, Antigravity, Muse Code, and Cursor on this computer. Update one, or all at once. Each update runs the agent's own updater, and if it fails you see what it reported. Agents installed on SSH hosts are not covered. A custom agent is updated with the update command you gave it.

### Fixed

- Going from an open file to a terminal and back keeps your place in the file and in its markdown preview.
- **The copy buttons in agent chat work again.** Copying a message, a code block, or a file path said "Copied" but left the clipboard unchanged. A copy that fails now says so. The copy buttons in Settings had the same problem.

### Changed

- A new agent chat starts empty. The heading and suggested prompts in the middle are gone, and the text box hint is shorter. The separate image button is now part of the **+** menu.
- Ctrl+V attaches an image or file after you click anywhere in the chat, not only in the text box.

## 1.15.0 — 2026-12-28

### Changed

- **Agent chats get a real title.** The header used to repeat your whole message. It now shows a short title at once, then one the agent writes from what you asked. Naming is a separate small request to the same agent, with tool use refused, so it never appears in the chat. On this computer, Cursor keeps the short title. Agent History uses the title too, unless you renamed the session. Naming rules follow [T3 Code](https://github.com/pingdotgg/t3code) (MIT, © 2026 T3 Tools Inc.).
- **The agent's steps say what they did.** Each row shows the command, file, or search, and thoughts show their first sentence. Open a row for the full command and output. An opened list has its own scroll area and follows new steps.

### Fixed

- Antigravity steps no longer read "run command" with no details. DevTerm missed the command because Antigravity nests it inside another call.

## 1.14.0 — 2026-12-27

### Changed

- **Agents start with full access and no longer ask for permission.** This covers all ten agents, in chat and in the CLI view, on this computer and on SSH hosts. Real questions with several answers still appear in chat. To stop or confirm specific commands sent through DevTerm's tools, add a Deny or Ask rule under Settings → Agent guardrails.
- Agents can attach to a browser tab you opened without a confirmation.
- In SSH sessions that use the local MCP bridge, the built-in shell of Claude, Codex, Grok, OpenCode and Muse stays off, because it would run on your computer and not on the host. Commands on the host are not limited.

### Fixed

- **Codex chat no longer fails with "MCP tool call cancelled: interactive approval is unavailable in exec mode".**
- Kimi chat works again when Kimi runs without ACP, and Kimi in the CLI view on an SSH host no longer fails to start when it opens with a prompt.
- An agent CLI that quits right after it starts no longer raises an unhandled error in DevTerm.

## 1.13.1 — 2026-12-27

### Fixed

- **Codex chat no longer fails with "HTTP 401: unauthorized" after the first message.** DevTerm removed its own bridge login from the agent's config just after writing it. The same mistake could leave Kimi, Cursor and Antigravity chats without DevTerm's tools when they run without ACP.

## 1.13.0 — 2026-12-27

### Added

- **Images in agent chat.** Paste a screenshot, drop image files, or use the new image button. Thumbnails appear in the message box, can be removed, and open full size. Large images are scaled down automatically. When an agent runs on an SSH host and needs a file, DevTerm copies the image to `~/.devterm-chat-images` there.
- A larger text box toggle, and Ctrl+Enter to stop the current reply and send your message right away. Local sessions also accept other files dropped from the desktop.

### Fixed

- **Escape stops the reply**, wherever you last clicked in the chat pane. An open menu closes first.
- The Stop button stays available while you type a follow-up.
- Stopping while an agent is still starting no longer lets the turn run on unseen, and stopping closes any approval the agent was waiting for.

## 1.12.0 — 2026-12-26

### Changed

- **Agent chat redesigned** after [T3 Code](https://github.com/pingdotgg/t3code) (MIT, © 2026 T3 Tools Inc.): centred conversation, a single composer card, a foldable work log with "Worked for" timing, highlighted code blocks, approval cards, and one picker for agent, model and effort. It uses the active DevTerm theme and adapts to the narrow side column.
- Messages sent while the agent is working are queued and can be edited or removed. Drafts are kept per session.

### Fixed

- **Slash commands appear as soon as you type `/`.** The menu used to stay empty until slow agent CLI checks finished. It now also lists your own commands and skills from project and personal folders, including on SSH hosts when the agent runs there.
- Picking a slash command no longer discards the rest of the draft, and switching agent no longer keeps the previous agent's model.
- A failure while preparing a message is shown in the chat instead of leaving it stuck.

## 1.11.0 — 2026-12-25

### Performance & Size

- **Lazy-loaded renderer & split CodeMirror languages** (`App.tsx`, `LocalSessionView.tsx`, `RemoteSessionView.tsx`, `TerminalLayout.tsx`, `AgentPane.tsx`, `src/renderer/lib/cm-languages.ts`, `src/renderer/lib/markdown-meta.ts`, `electron.vite.config.ts`):
  - Eager startup app shell (`index-*.js`) reduced from **825.36 kB → 343.57 kB (-58.4%)** and total eager startup JS (`index` + `xterm`) reduced from **2.40 MB → 1.66 MB (-30.9%)**.
  - Split CodeMirror 6 grammars (`cm-languages`) from a monolithic **1,091.24 kB** bundle into **19.05 kB** plus tiny on-demand per-language dynamic chunks.
  - Lazy-loaded all 17 non-initial modals, panels, managers, `GitPanel`, `SettingsModal`, `CommandPalette`, `BrowserPane`, `SftpBrowser`, `PortForwardPanel`, `AgentPane`, and `AgentChatPane`.
  - Dropped unused duplicate **23.57 MB** `assets/ort-wasm-simd-threaded.asyncify-*.wasm` asset while preserving the real `public/ort/` Whisper WASM files.
- **Smaller packaged dependencies** (`package.json`, `scripts/agent-closure-pack.cjs`, `electron-builder.yml`):
  - Reclassified 27 Vite-bundled renderer-only packages from `dependencies` to `devDependencies`, removed unused `@electron/rebuild` and `@xterm/addon-webgl`, and stripped TypeScript/source/wrong-platform clipboard binaries from the packaged agent closure.
- **Main-process & renderer hot paths**:
  - Optimized `output-ring.ts` (zero-alloc reverse UTF-8 suffix, ASCII byte fast-path, lazy ring growth), `scrollback.ts`, `search/ansi.ts`, `search/index.ts`, `git/index.ts` (O(1) `parsePorcelain` count, `Buffer.concat`), `fs/local.ts`, `fs/watch.ts` (non-overlapping `setTimeout` chain), `ssh/sftp.ts` (parallel unlinks + stat-based `expectedMtimeMs` write guard), `workspace-files.ts`, `bridge-activity.ts` (O(1) appendFile), and `resolve-cli.ts` (`PATH` fast-path + parallel Windows `reg query`).
  - Added 250 ms throttling for hibernated `IPC.terminalActivity` in `ipc/pty.ts` and `ipc/ssh.ts`, ref-counted git watchers in `ipc/git.ts`, and `WeakMap`-memoized O(1) hotkey lookup in `hotkeys.ts`.
  - Batched streaming `AgentChatPane` deltas per `requestAnimationFrame`, added bounded LRU markdown caching (`renderMarkdownToSafeHtmlCached`) with safe paragraph splitting during streaming, memoized message/worklog components, debounced `EditorView` doc sync with stat-based save guard, gated `useBridgeActivity` behind `agentAlive`, scoped context-menu listeners to open menus only, and gated `.app::before`/`.app::after` GPU layers behind `:root[data-glass='on']`.

### Added

- **Live CLI Model & Custom Slash Command Discovery** (`src/main/agent/chat/model-discovery.ts`, `ChatModelPicker.tsx`):
  - Automatically discovers latest models and custom commands from installed local and `remote-native` SSH CLIs (`agy`, `grok`, `opencode`, `cursor-agent`, `muse`, `pi`, `kimi`, `codex`, `claude`) with 60s TTL caching and a manual **Refresh** button inside the model picker.
  - Updated fallback model catalogs to current CLI models and expanded effort support (`xhigh`, `minimal`, `none`, `ultra`).
- **Chat & Search QoL**:
  - Added hover copy buttons on code blocks and a floating **Latest ↓** jump-to-bottom button in `AgentChatPane`.
  - Added matching query highlighting and O(1) session title lookup in `GlobalSearchModal`.
  - Added `gitStatus` and diff request wiring to `FileTree` in `FileExplorer`.

### Fixed

- **Chat mode CLI commands across all 10 agents** (`src/main/agent/chat/{manager,transport,acp-client,stream-json,pi-rpc}.ts`):
  - Fixed Windows `.cmd`/`.bat` shim spawning using `cmd.exe /d /s /c` with safe `quoteWindowsCmdArg` / `buildWindowsCmdLine` and stdin prompt piping for `claude` and `codex`.
  - Fixed `grok` (`-p <prompt> --output-format streaming-json`, ACP `agent stdio`, `GROK_FOLDER_TRUST=0`), `kimi` (`-p <prompt> --output-format stream-json --yolo --session <id>`), `antigravity` (`--output-format stream-json`), `muse` (`--json`, `MUSE_NO_AUTO_UPDATE=1`, JSONL envelope parsing), `cursor` (ACP `authenticate` handshake + consolidated-frame deduplication), `claude` (`--effort`, `system/init` catalog sync), and `codex` (`exec ... resume <id> -` flag order).
  - Wired `prepareLocalConfigSpec` into `runAcpTurn` so local-bridge ACP sessions inherit `AGENTS.md`, MCP configs, and isolated CLI homes.
- **Slash (`/`) commands in Agent Chat** (`AgentChatPane.tsx`, `src/main/agent/chat/{manager,catalog}.ts`):
  - Fixed stale closure in `handlePickSlashCommand`, added `/mention`, `/status`, `/session`, and `/name` handling, executed zero-arg commands immediately on Enter/Click (while Tab autocompletes), and expanded curated workflow commands via `expandWorkflowSlashCommand` for headless CLIs.
- **Local `@` mention in File Explorer**: fixed the `@` mention button in `FileExplorer` to target `active.id` so local terminal files can be sent directly into Agent Chat.
- **Native setup script on Linux/macOS**: fixed `scripts/setup-native.mjs` bundled Node extraction path (`bin/node`).
- **Transfer queue test flake**: added retry options to temp-dir cleanup in `src/main/transfers/queue.test.ts`.

## 1.10.0 — 2026-12-25

### Added

- **Model & Reasoning Effort Picker in Agent Chat** (`ChatModelPicker.tsx`, `EffortGlyph.tsx`, `src/main/agent/chat/catalog.ts`):
  - Added a T3 Code-style two-column **Model + Effort** picker inside the floating composer bar with grouped searchable models, custom model ID entry, and rising whole-pixel reasoning effort bars.
  - Added live model and effort synchronization for **Pi RPC** (`get_available_models`, `get_available_thinking_levels`, `set_model`, `set_thinking_level`) and **ACP** (`session/new` `models`/`configOptions`, `config_option_update`, `session/set_model`, `session/set_config_option`), plus curated per-agent presets and CLI flag forwarding for all 10 agents (`devterm`, `pi`, `claude`, `opencode`, `kimi`, `grok`, `codex`, `antigravity`, `muse`, `cursor`).
  - Added Antigravity `--model` forwarding in `stream-json` fallback mode.
- **Slash Commands (`/`) Menu in Agent Chat** (`src/renderer/lib/chat-commands.ts`):
  - Typing `/` or clicking the `/` button opens a fuzzy-filtered command palette combining DevTerm built-in commands (`/model`, `/effort`, `/clear`, `/compact`, `/cli`, `/history`, `/help`), live runtime-reported commands/skills from **Pi RPC** (`get_commands`) and **ACP** (`available_commands_update`), and per-agent CLI command catalogs.
  - Supports direct Pi RPC context compaction via `/compact` and cleanly forwards CLI-native commands straight to the agent.

### Changed

- **T3 Code-aligned Agent Chat UI overhaul** (`AgentChatPane.tsx`, `src/renderer/styles/terminal.css`):
  - Rebuilt the header with a custom icon agent dropdown, subtle segmented `SSH Direct | Local MCP` and `Chat | CLI` pills, and quiet ghost icon buttons for **History** and **New thread**.
  - Centered the reading column (`max-width: 780px`) with right-aligned user bubbles, clean assistant Markdown prose with hover copy button, borderless muted **Thought process** toggles that auto-collapse when text or tools begin, and compact single-line **WorkLog** tool rows (with collapsible grouping for 5+ completed calls and expandable arguments/output drawers).
  - Moved workspace context into a sleek **Context Strip** beneath a floating rounded composer card featuring the Model + Effort trigger, `/` commands button, `@` file mention button, inline-content toggle, and circular **Send** / **Stop** button.

### Fixed

- **Arrow-key scrolling in `@` file mention & `/` command popovers**: added keyboard-triggered `scrollIntoView({ block: 'nearest' })` tracking (without fighting mouse hover) so moving selection down/up with arrow keys always keeps the highlighted row visible.
- **Duplicated & noisy ACP tool labels** (`src/main/agent/chat/acp-client.ts`): normalized verbose titles (e.g. `MCP Tool get_host_context`, `File /C:/Users/.../mcp/devterm/foo.json`), prevented repeating `name` as `summary`, shortened absolute paths in timeline rows, and preserved richer tool names across subsequent `tool_call_update` frames.
- **Header button styling leak**: removed `.agent-restart` reuse from Chat pane History / New thread buttons so they no longer render as bright solid accent pills.

## 1.9.0 — 2026-12-25

### Added

- **Structured Multi-Agent Chat Pane & `@file` Mentions** (`AgentChatPane.tsx`, `src/main/agent/chat/`):
  - `AgentPane` now opens in a rich, T3 Code-style **Chat** surface by default (`agentPreferences.surfaceMode: 'chat'`) with a one-click **Chat | CLI** toggle back to the raw interactive PTY terminal.
  - All 10 agents run behind structured stdio protocols: **Pi RPC** (`devterm`, `pi`), **ACP** (`antigravity`, `grok`, `kimi`, `muse`, `opencode`, `cursor`, with automatic `stream-json` fallback), and **Stream-JSON** (`claude`, `codex`).
  - Live **`@` workspace file & folder autocomplete** (`src/main/agent/workspace-files.ts`, `src/renderer/lib/chat-mentions.ts`) indexes local folders (`git ls-files` / walk) and remote SSH folders (non-interactive `git ls-files` / `find` / PowerShell / SFTP fallback), plus drag-and-drop and a one-click **@** button in the File Explorer toolbar.
  - On remote SSH sessions, external CLIs default to **SSH Direct** (`remote-native`) over non-PTY `SSHManager.openAuxProcess` for direct remote file access with zero MCP bridge and zero shell history noise; **Local MCP** mode automatically reads `@mentioned` remote files over SFTP.
  - Streams Markdown replies, collapsible thinking blocks, tool-call cards (arguments + output), and inline ACP/Pi permission approval cards, with mid-thread agent switching.

### Fixed

- **Remote SSH shell history pollution** (`src/main/ssh/manager.ts`, `src/main/ssh/tmux.ts`): prefixed `STTY_DISABLE_ECHO`, `STTY_ENABLE_ECHO`, `buildPosixShellIntegrationSetup`, `buildQuietStartCwd`, and `buildTmuxAttachCommand` with a leading space and added `buildPosixHistoryScrub()` so DevTerm's own shell-integration setup lines no longer pollute `~/.bash_history` or `~/.zsh_history`.

## 1.8.0 — 2026-12-24

### Added

- **Persistent per-host agent workspaces & CLI homes** (`src/main/agent/workspace-dirs.ts`): remote `local-bridge` launches across all 10 agents now use a deterministic persistent workspace (`userData/agent-workspaces/<hostKey>` with `.devterm-workspace.json` host metadata) and persistent CLI homes (`userData/agent-homes/<kind>` for Codex, Kimi, Cursor, Grok, Muse) instead of throwaway `tmpdir()` directories that were deleted on close. Only ephemeral MCP credential configs live in `userData/agent-runtime/` and are removed or URL-scrubbed on exit (with startup sweeps for both runtime files and legacy `tmpdir()/devterm-*` leftovers).
- **Remote-host agent session discovery & transcript hydration** (`src/main/agent/remote-sessions.ts`): **Agent History** can now scan connected SSH hosts for pre-existing `claude`, `codex`, `pi`, and `kimi` JSONL sessions (auto-scanning once per connection and via the **Scan remote** button), display `on host` / `local cli` origin badges, fetch transcripts on demand when opened, and resume them either with an injected continuity brief or natively on the remote host (**On host**).
- **Optional "Run CLI on remote host" execution mode** (`remoteExecutionMode: 'local-bridge' | 'remote-native'`): toggleable in **Settings → DevTerm Agent → Remote agent mode** and inside the per-pane **Remote runtime** menu. Runs external CLIs (`claude`, `codex`, `opencode`, `pi`, `cursor-agent`, `kimi`, `grok`, `agy`, `muse`) directly on the remote SSH host over a dedicated auxiliary SSH PTY channel in the active remote `cwd` (reusing existing remote CLI sessions natively).

### Fixed

- **Agent History reliability & multi-CLI discovery**: switched index writes to unique temp files with a Windows-safe direct-overwrite fallback, prevented concurrent active panes from hijacking each other's history records, discarded empty records created by failed launches, added interactive prompt capture (`createPromptInputCapture`) inside `AgentPane`, added Claude Code and Codex JSONL parsing plus local CLI discovery across `~/.pi/agent/sessions`, `~/.claude/projects`, `~/.codex/sessions`, and `userData/agent-homes/codex/sessions`, surfaced IPC load errors, and fixed the single-row header layout.
- **"Waiting for agent" & MCP bridge reliability**: merged `127.0.0.1,localhost,::1` into `NO_PROXY`/`no_proxy` for local PTYs; updated `McpBridge` to accept loopback `Host` (`127.0.0.1`, `localhost`, `[::1]`) and loopback/`null` `Origin` headers (still Bearer-gated, logging external rejections to Activity) and stay `connected` when a GET SSE stream closes while the session transport remains active; fixed OpenCode `instructions` to pass a `.md` file path instead of raw markdown text; added `--trust` and `CURSOR_CONFIG_DIR` for Cursor; pre-trusted Codex workspaces; and decoupled the status UI so live TUIs show `Local agent`, `MCP standby`, `MCP rejected`, or `Remote CLI` instead of staying stuck on `Waiting for agent`.

## 1.7.1 — 2026-12-23

### Fixed

- Fixed Antigravity (`agy`) staying stuck on **Waiting for agent** during remote SSH startup:
  - `registerAntigravityGlobalMcp` now tolerates UTF-8 BOM-prefixed and empty/whitespace-only `mcp_config.json` files (which previously caused `JSON.parse` to throw and silently skip registering the DevTerm MCP bridge).
  - DevTerm now also registers (and cleanly removes) `mcpServers.devterm` in existing legacy global paths (`~/.gemini/antigravity-cli/mcp_config.json`, `~/.gemini/antigravity/mcp_config.json`) and alternate `HOME/.gemini/config/mcp_config.json` when `HOME` differs from `os.homedir()`, and logs warnings instead of silently ignoring unreadable/unwritable configs.
  - `McpBridge` now updates both `req.headers` and `req.rawHeaders` when normalizing `Accept` headers (required by `@hono/node-server` inside `@modelcontextprotocol/sdk` v1.30), normalizes `Accept: text/event-stream` on session `GET` streams, supports JSON-RPC batched `initialize` requests, emits `connected` only after a valid `< 400` response, and surfaces non-sensitive rejection diagnostics in the bridge status tooltip and console.

## 1.7.0 — 2026-12-23

### Added

- **Agent History panel** in the left side rail (and via the Command Palette → **Agent history**): search and filter saved AI agent sessions across all 10 agents (`All` / `Local` / `Remote`), inspect merged transcripts and MCP tool calls/approvals (`All` / `Messages` / `Tools` / `Notes`), preview the exact continuity brief injected on resume, rename sessions inline, delete old records (with optional native transcript removal), and **Resume** sessions directly in a local folder or saved SSH connection pane.
- **DevTerm-managed session memory across all 10 agents** (`src/main/agent/session-history.ts`): persists `userData/agent-history.json` and per-session logs in `userData/agent-history-logs/` with secret redaction and ANSI-stripped output excerpts, discovers and parses native Pi / DevTerm Agent JSONL transcripts under `userData/agent-sessions/`, and injects a concise continuity brief into both local and remote launches when resuming so every agent recalls prior prompts, actions, and findings.
- **History & New controls in Agent panes**: each agent pane now shows a startup memory hint confirming whether prior memory was resumed (or started fresh) alongside quick **History** and **New** buttons in the status bar. Prompts injected via DevTerm UI and local agent handoffs are recorded automatically.

### Fixed

- Codex sessions now enable `[history] persistence = "save-all"` when **Resume conversations** is enabled instead of always writing `persistence = "none"`.
- SSH reconnect auto-restarts preserve `resumeHistoryId` so reconnections continue the same saved session record instead of creating a new entry.

## 1.6.11 — 2026-12-22

### Fixed

- Antigravity (`agy`) now reliably discovers DevTerm's MCP bridge on both remote and native-local sessions: DevTerm writes `.agents/mcp_config.json` and `.antigravitycli/mcp_config.json` using the official `serverUrl` field (while preserving legacy `.antigravity/mcp.json` / `mcp.json` compatibility) and safely merges `mcpServers.devterm` into `~/.gemini/config/mcp_config.json` with URL-checked cleanup so Restricted Mode and operator-folder sessions both see `devterm` tools immediately without modifying malformed user configs or other servers.
- Kimi Code CLI now isolates `KIMI_CODE_HOME` per session for both remote and native-local launches, copying user `config.toml`, `tui.toml`, and `credentials/` while excluding global `mcp.json`, so DevTerm's MCP server loads reliably without planting bearer tokens inside the project directory.
- OpenCode remote MCP entries now set `oauth: false` so OpenCode connects directly with DevTerm's static Bearer token instead of attempting OAuth discovery against the local bridge.
- DevTerm's in-process Streamable HTTP MCP bridge now returns `405 Method Not Allowed` (`allow: POST`) for sessionless `GET` probes, `404 Not Found` for unknown/expired session IDs (`GET`, `POST`, `DELETE`) so clients cleanly re-initialize, and normalizes missing/partial `POST` `Accept` headers to `application/json, text/event-stream` to avoid SDK `406 Not Acceptable` rejections.

## 1.6.10 — 2026-12-22

### Fixed

- Antigravity (`agy`) and all other external agent CLIs (`claude`, `codex`, `opencode`, `kimi`, `grok`, `muse`, `cursor-agent`, `pi`) now resolve across their official per-user install directories (including `%LOCALAPPDATA%\agy\bin` on Windows and `~/.local/bin` on macOS/Linux) instead of only checking legacy paths or a stale inherited `PATH`.
- When a CLI is installed outside DevTerm's current `PATH`, resolution falls back to the Windows User/System registry `Path` (expanding `%VAR%` references) or the POSIX login shell `PATH`, and prepends the resolved binary's directory to the spawned PTY's `PATH` so child commands work reliably.
- On Windows, CLI lookup prefers native `.exe` executables over `.cmd`/`.bat` shims, avoids caching missing/bare fallbacks, and evicts stale cached paths if a CLI is moved or uninstalled.
- Direct agent launches (`agent:open`) now fail fast with a clear message naming the missing CLI (for example `agy` for Antigravity or `cursor-agent` for Cursor) instead of letting `node-pty` throw an opaque `Error: File not found: `.
- Codex and Muse now honor custom `CODEX_HOME` and `MUSE_AUTH_PATH` environment variables when copying existing login credentials into their isolated session directories.

## 1.6.9 — 2026-11-24

### Fixed

- Local terminals still start on Windows when Application Control (Smart App Control or WDAC) blocks the unsigned `conpty.node` shipped in the installer. The shell runs through Windows' own console host instead of dying with `pty:create`. The pane says which file was blocked. A signed build also signs `.dll` and `.node` files, and the installer clears the download mark on those binaries.
- The built-in agent starts again. Packaging was dropping `yaml`'s runtime files in `dist/doc` (including `directives.js`), so `agent:capabilities` died with `Cannot find module '../doc/directives.js'`.

## 1.6.8 — 2026-10-13

### Changed

- Snippets in the side rail now have their own braces icon. It used to share the keyboard icon with Keyboard shortcuts.
- Each command palette action has its own icon (new terminal, SSH, browser, preview, split, Git, settings, …) instead of one grid icon for all.
- Settings → General: "Keep sessions running in the tray" and Zen mode moved into a new **Window** card. They were under the shell and SSH cards. The SSH card is now called **SSH Reconnect**.
- The status bar's **Activity** toggle only appears when an agent is docked or an approval is waiting. Before, it showed as "on" even when there was no panel to show.
- The Workspaces panel no longer names a "Terminals view" or a "Save as workspace" button. It tells you to use **Save workspace** in the status bar, or **Save** on the group bar when you have two or more groups.
- The group bar only appears with two or more groups. With one group, **Save workspace** (and **Save back**, for workspace-launched groups) sits in the status bar instead.
- Secondary pane controls (new terminal, focus, merge, tmux, more) show only on the active or hovered pane. The agent button always shows.
- The "Getting started" strip is now one row of compact buttons. Each step's description is in its tooltip.
- Side panels remember their own width, saved across restarts. Each panel now starts at least at its 320px minimum; Files used to start at 280px, below that minimum.

## 1.6.7 — 2026-09-30

### Fixed

- Connecting to a remote shell no longer prints `stty echo` or `cd "/path"` into the terminal. Prompt hooks and the restored working directory run with echo off.

## 1.6.6 — 2026-09-29

### Fixed

- Agent transcripts stay on the latest output unless you scroll. Resizing or hiding the agent pane no longer jumps the chat to the top, and the agent process is only told about a size change after the pane has settled.
- Opening or driving an in-app browser no longer switches you to a different terminal, group, or focus mode. The browser opens beside the session that started it.
- Certificate warnings for pages in the in-app browser appear inside DevTerm. Go back is the default, and trusting a certificate lasts until DevTerm quits.

### Added

- Agent browser actions draw a pointer on the browser pane for clicks, typing, scrolling, hovering, and navigation, with an Agent chip on that pane's tab strip.

## 1.6.5 — 2026-09-24

### Fixed

- A remote whose `uname` probe fails or times out is no longer assumed to be Windows. That assumption started the login shell with `powershell.exe`, which a Linux host printed into the terminal (`bash: powershell.exe: command not found`) and then closed.

## 1.6.4 — 2026-09-24

### Fixed

- SSH sessions stay up while an agent is working. Keepalives no longer tear down a busy connection when command output delays the reply, and parallel agent tool calls share a small set of exec channels instead of overflowing the server's session cap.
- The command header above the terminal (the last command, Copy, and Ask agent) is gone. It sat on top of the pane and, with the command highlight bars, kept the line you were typing from painting while output streamed.

## 1.6.3 — 2026-09-23

### Changed

- The top bar is gone. Git, dictation, shortcuts, and settings live in the left sidebar, and the terminal panes use that full row of height.
- The first-run hint is a full-width row of three cards above the terminal panes. Each card is one step (local terminal, SSH connection, DevTerm Agent), finished steps stay marked done, and an open card jumps to that surface. Dismiss still hides the row, and importing settings does not bring it back.
- The Windows installer no longer carries speech models, a second copy of the dictation runtime, or unused Chromium locales. Dictation still downloads a Whisper model only when you turn it on.

## 1.6.2 — 2026-09-23

### Changed

- The app opens in a terminal group. A fresh run is one group with one local terminal. Reopening restores the saved groups and however many terminals they held. The home group tab stays on the group bar even when it is the only group.

### Fixed

- Remote shell integration waits until the login banner goes quiet before installing prompt hooks, and no longer opens the PTY with echo disabled. Long MOTDs were racing that inject and leaving typed characters invisible.

## 1.6.1 — 2026-09-23

### Improved

- Agent browser control uses trusted CDP clicks/types with DOM fallback, plus fill / select / scroll / hover / wait / focus, SPA settle waits, stale-ref remapping, and console / navigation / download notes for every agent kind.

## 1.6.0 — 2026-09-23

### Added

- **Cursor Agent** as a ninth external CLI backend. Launch prefers the official `%LOCALAPPDATA%\cursor-agent\` install (and the `cursor-agent` shim) over a bare `agent` on PATH, wires an isolated `.cursor/mcp.json` HTTP MCP bridge, and starts with `--yolo --approve-mcps --sandbox disabled`. Remote sessions get a temporary `AGENTS.md`; local sessions plant guidance under `~/.cursor/rules/devterm-local.mdc`.

### Fixed

- Local PTYs advertise `COLORTERM=truecolor` and no longer inherit parent `NO_COLOR` / `FORCE_COLOR=0`, so agent TUIs (especially Muse’s TextMate themes) get full syntax highlighting instead of a 16-color fallback.
- Isolated Muse sessions pin `tui.color_depth: truecolor` so ConPTY does not probe down to 16 colors and skip the TextMate theme.
- Windows taskbar / titlebar icon prefers the multi-size `.ico` path, and unpackaged dev builds use a distinct AppUserModelID so they do not steal the installed shortcut’s icon association.

## 1.5.0 — 2026-09-22

### Changed

- The README and first-run hint now lead with DevTerm's remote-agent workflow: agents run locally and work over SSH without a server-side agent install or outbound internet requirement. The checklist lists only the steps that are still open.
- The file explorer, connections, workspaces, and snippets open from a left rail beside the terminal and start closed. The shell stays on screen.
- Lists in that rail keep each name on one line and show pin / edit / delete as icon buttons beside the primary action, so rows never shift or clip when you hover.
- Completed commands show a full-height bar, and the newest command has a header with Copy and Ask agent. The bar and header pick up an exit status when the shell sends OSC 133 D.
- The agent control on each pane shows the backend name. The status bar can open that agent, agent activity, and the transfer queue.
- The focused split uses an accent outline.

### Fixed

- Settings rows render on one line again. A generic `.modal label` rule outranked the dialog's own row style, so every row stacked and centred its label above the control. The dialog also drops the modal's inherited gap, and text fields now share the slider width instead of the narrower default.
- Theme swatches show a full-width preview. The mini-terminal preview had no width of its own and relied on flex stretch, so it collapsed to the width of its own text and left most of the tile empty.

### Removed

- The titlebar Activity / Transfers / Off switch. Those panels toggle from the status bar.
- The unwired command-input component left behind when the bottom input strip was removed. The shell still owns the prompt.

## 1.4.2 — 2026-09-21

### Fixed

- Preview comments and Agent cockpit Delegate use in-app editors. Electron does not show `window.prompt()`, so those actions previously did nothing. Preview opens in Browse mode, and the drawing layer covers only the page.
- The first-run checklist sits above the terminal panes and finishes without picking a theme.
- A render error in one pane stays in that pane. A main-process async error is a toast once a window exists, instead of a dialog that freezes every terminal.
- A failed SSH reconnect can be retried on the same tab. A remote preview with no local forward opens the port-forward panel.
- Command gutters keep only the newest 48 decorations. An agent that fails to start shows in the cockpit, the status bar, and a toast.

## 1.4.1 — 2026-09-21

### Removed

- The optional OSC 133 command input strip at the bottom of the terminal. Completed-command gutters (Copy / Ask agent / Comment) stay.

### Fixed

- Packaged Windows builds now ship `icon.ico` / `icon.png` as real files (extraResources + extraFiles next to the exe) and apply them to the window, tray, notifications, and NSIS installer. A previous copy treated the logo path as a directory, so the installed app had no icon.

## 1.4.0 — 2026-09-21

Quit is safer, large workspaces stay usable, and the agent can see more of what you see. Remote hosts still need nothing installed. The product logo is packed into the installer (`extraResources`) and applied to the window, tray, and notifications.

### Added

- **Preview + annotate.** Palette actions open a hardened in-app preview of a localhost port, a local (-L) forward, or a folder served on `127.0.0.1`. Overlay pins, rectangles, and comments persist under `userData/annotations/`. Send comments (and an optional screenshot) to the pane agent. MCP tools: `preview_open`, `preview_snapshot`, `preview_comments`.
- **Agent cockpit** (Ctrl/Cmd+Alt+A) shows last task, running/idle, cwd, host, kind letter, age, and UI mode, plus Focus pane and local Delegate.
- **Read-only MCP tools** `git_status`, `git_diff`, and `search_terminals`. Commit and push stay in the Git panel or an explicit `run_command`.
- **ProxyJump chains** of up to two extra hops (three including the target). Connection form “Add jump host”; OpenSSH config import reads comma-separated `ProxyJump` lists. Existing single-hop profiles still load.
- **First-run checklist** (local terminal, save/import a connection, open Agent, pick a theme) replaces the sticky Getting started hint and is not resurrected by settings import.
- **Connection tags** for local filtering in Connections and ranking in the command palette (pinned → last used → tag match → name).
- **Image paste into a focused agent** writes a PNG under `userData/agent-artifacts` and injects the path.
- **Personal markdown skills** from `userData/skills` and `~/DevTerm/skills` (instruction-only, SHA-256 re-hashed every launch).
- **Optional idle/approval webhook** and Telegram notify (bot token stored via OS encryption). Existing toasts and taskbar flash stay.
- **Ask agent about this.** Right-click a terminal selection, the command palette, or the file editor toolbar sends the quoted text to that pane’s agent (starts one if needed). Works while the agent UI is floating. The payload is context only — it does not invent a fix.
- **Performance presets** in Settings → System: Balanced (default), Low memory, and Full fidelity, wired to hibernate, scrollback, search index size, and background remote connect. The performance snapshot still polls only while that page is open.
- **Optional command input editor and block gutters** on shells with OSC 133 hooks. The editor highlights the next command; Enter types it into the shell. Completed commands (A then B) get a faint gutter with Copy / Ask agent / Comment. Panes without hooks look as they did before.

### Changed

- Terminal output is now retained in a bounded main-process ring for each local
  PTY and SSH shell, preserving ANSI data for hidden-pane replay while visible
  streaming and main-side search ingestion remain unchanged.
- Hidden non-active terminal groups can now hibernate only their renderer xterm
  surfaces after a configurable delay (30 seconds by default); PTY, SSH, and
  agent processes remain alive, and recent ANSI output is replayed on return.
- SFTP directory watchers and Git status on-change polls now pause for hidden
  or hibernated groups and perform one immediate refresh when the group returns,
  without affecting transfers, SSH sessions, or agent host tools.
- Session restore, workspace auto-launch, and remote grids now paint their tabs
  before opening SSH, connect the active group with a 300ms stagger, and defer
  background remotes until focus by default. Restore progress reports hosts up
  inline and failed tabs are clickable; the background policy is configurable
  under Settings → General.
- Session restore now keeps a bounded raw ANSI scrollback tail, ad-hoc SSH
  drafts, and every browser tab. Ad-hoc credentials use safeStorage when
  available; otherwise the restored tab asks for authentication without putting
  a password in the restore JSON.
- Optional “Keep sessions running in the tray” keeps the main process, local
  PTYs, SSH clients, and agents alive when the window is closed; reopening
  replays terminal surfaces, while explicit Quit still stops everything.
- Incomplete SFTP transfers now survive a restart as paused rows. Resume
  continues from the persisted offset after checking source size/mtime; cancel
  and quit leave a `.partial` file instead of deleting it.
- Connections can use the system OpenSSH agent (Windows named pipe
  `\\.\pipe\openssh-ssh-agent`). The option defaults on when no password or
  key is set; agent-only failures report that the system agent has no usable
  key.

## 1.3.30 — 2026-09-16

### Fixed

- Windows terminals and SSH-backed agent panes use the in-box ConPTY by default, avoiding access-violation crashes in node-pty's bundled `OpenConsole.exe` helper that surfaced as main-process JavaScript errors and dropped sessions.

## 1.3.29 — 2026-09-15

### Changed

- **Dependency-stack audit.** React 19, Vite 7, TypeScript 6, ESLint 10, zod 4, marked 18, electron-builder, the bundled Node runtime, and the DevTerm Agent runtime (pi-coding-agent 0.85). Electron, xterm, and TS 7 stay pinned — blocked by the node-pty prebuilt ABI and peer constraints.
- `npm audit` is clean: `overrides` pin the `adm-zip` and `sharp` transitives above their vulnerable ranges.

### Fixed

- Packaged builds ship the agent's full nested dependency closure (`afterPack` mirrors `pi-coding-agent/node_modules` into `app.asar.unpacked`) — the bundled agent previously failed to boot with `ERR_MODULE_NOT_FOUND`.
- `npm run setup` hardens native-binary setup (integrity-label resets, ABI marker).

## 1.3.28 — 2026-09-15

### Fixed

- Muse agent panes inherit the operator's safe model, reasoning, and TUI theme preferences while keeping permissions, hooks, and unrelated MCP servers isolated.
- Embedded agent terminals use the complete application ANSI palette, restoring provider syntax highlighting and consistent colors.
- Qualified DevTerm Agent model selections no longer conflict with a separate provider flag and fall back to the wrong model.

## 1.3.27 — 2026-09-15

### Added

- **Meta Muse Code provider.** DevTerm can launch the installed Windows Muse Code CLI through an isolated per-session MCP settings home, temporary auth copy, and the Muse `--yolo` unattended mode. Remote sessions keep host work on the DevTerm bridge with Muse's native shell and workspace writes disabled.

## 1.3.26 — 2026-09-14

### Fixed

- Packaged Windows builds ship node-pty's ConPTY native addons (`conpty.node`). v1.3.25 omitted `build/Release` (the npm package's `files` field does not list it), so every local PTY — including all agents — failed with `Cannot find module '../build/Release/conpty.node'`. Packaging now patches that `files` list and fails the Windows build if the natives are missing.
- `npm run setup` extracts the bundled Node `.zip` with PowerShell on Windows so Git Bash's GNU tar cannot strand the agent runtime install.

## 1.3.25 — 2026-09-14

In-app browser hardening and Windows OpenSSH transport isolation.

### Fixed

- Windows OpenSSH keeps the visible PowerShell terminal isolated from commands, SFTP, and port-forward streams, and performs bounded recovery when an unexpected shell-channel drop leaves the SSH transport alive.
- Compatibility connections to older Windows OpenSSH servers prefer a faster fixed-group key exchange after the host is identified as Windows, while retaining modern algorithms first.
- In-app browser navigation and certificate handling are hardened (persistent page state, mounted inactive tabs, certificate trust prompts).

## 1.3.24 — 2026-09-14

Windows OpenSSH stability follow-up.

### Fixed

- Interactive Windows shells now preserve input typed while the SSH channel is opening, translate xterm Backspace for Win32 PTYs, and leave Tab completion to PowerShell.
- Win32-OpenSSH SFTP home paths are normalized consistently with other Windows paths.
- SSH clients and jump-host connections are released when context detection fails, a reconnect is canceled, or a Windows compatibility connection closes.
- Repeated reconnect requests no longer start overlapping attempts or revive an explicitly disconnected session.

### Changed

- Removed the experimental RDP connection type so saved connections and session restore remain SSH-only. Legacy RDP entries are ignored during load and export.

## 1.3.23 — 2026-09-13

### Added

- **Windows OpenSSH agent host tools.** Remote `run_command` on Windows now runs in PowerShell at the operator cwd, and file tools resolve `C:\\Users\\...` against Win32-OpenSSH SFTP (`/C/Users/...`). Interactive Windows remotes open PowerShell with OSC 7/133.
- **Legacy SSH host keys.** `ssh-rsa` / `ssh-dss` remain offered so older Windows OpenSSH servers can connect.

## 1.3.22 — 2026-09-12

File explorer sorting + search, toast notifications, transfer ETA, and a UI
polish pass across managers, modals, and the MCP bridge.

### Added

- **File sorting.** The sidebar explorer and both SFTP panes sort by Name,
  Size, Modified, or Type, ascending/descending, with a Folders-first toggle.
  Preferences persist across restarts, and every expanded tree level sorts the
  same way as the root.
- **File search.** Filter-as-you-type (`/` focuses it when the explorer has
  focus) with a live match count; Enter opens the first match, Esc clears.
- **Toast notifications.** Bottom-right transient confirmations (info/ok/err)
  that stack above the status bar and auto-dismiss.
- **Transfer rate + ETA** in the transfers panel.
- **Chrome density setting** (comfortable/compact) for manager, modal, and
  palette spacing.
- **Pinned rows** in Connections, Snippets, and Workspaces, plus
  last-connected timestamps.
- **Reveal in Explorer** for local files from the file tree.
- **Titlebar git badge** backed by a shared live-status hook.

### Changed

- **MCP bridge: per-session transports.** A client that drops and reconnects
  gets a fresh session instead of the hard 400 "Server already initialized"
  (opencode re-initializes on reconnect); bridge requests are capped at 8 MiB.
- **Modal forms** gain dirty-guard discard confirmations, a house footer
  layout, and tooltips with hotkey labels.
- **Hotkey capture** in Settings no longer leaks chords to the terminal/PTY.
- **Packaging** prunes unreadable VCS/sandbox metadata dirs from the file walk.

## 1.3.21 — 2026-09-10

Window and agent management pass: richer pane/tab controls, guarded closes,
first-class window lifecycle, an agent overview cockpit, and fuller session
restore.

### Added

- **Pane and tab context menus.** Pane `⋮` menu (split right/down, equalize,
  merge, close pane) and a tab context menu (rename, split, move to new group,
  close others / to-the-right). Split handles double-click to equalize, and the
  active tab scrolls into view.
- **Agent overview cockpit** (Ctrl/Cmd+Alt+A): show, float, restart, or stop
  every running agent from one surface. Restart is also available from the pane
  cluster and the floating window.
- **Window lifecycle.** Window bounds persistence, dynamic taskbar title,
  single-instance lock, tray reopen, notification click → session focus, and a
  taskbar badge count.
- **Fuller session restore.** Restores browser panes, agent panes, and open
  editors in addition to local shells and saved SSH, and always runs alongside
  auto-launch workspaces. A restore toast summarizes what came back.
- **Local agent activity panel** and local/remote awareness plus persisted
  bounds for the floating agent window.
- **New hotkeys:** `newGroup`, `nextGroup`, `prevGroup`, `splitRight`,
  `splitDown`, `agents`, `toggleGit`.
- **~17 new command-palette actions.**
- **Settings additions:** default-agent picker, and UI for status bar / idle
  detection / scroll speed / terminal background color.

### Changed

- **Guarded closes.** Closing panes/tabs with a running agent, a live process,
  or a dirty editor prompts first; quitting warns about unsaved editors and
  running agents.
- **Approval rules `ask` now actually prompts** under policy mode `full`.
- **Activity log marks `isError` tool results as failures.**
- **Settings modal** gains Escape handling, a focus trap, confirmations for
  destructive resets, and keybinding conflict warnings.
- **Hidden/floating agent attention** is now driven from main (badge from the
  float window, exit badge) so signals are not lost when the agent is not docked.

## 1.3.20 — 2026-09-02

### Changed

- **Quiet terminal chrome.** Titlebar, tabs, buttons, and overlays follow a
  Windows Terminal / Ghostty look: flatter controls, tighter radii, no ambient
  glow on solid themes, and agent chrome uses the theme accent instead of a
  second purple. The default group tab hides when there is only one group.
  Git docks on the right of the terminal with a splitter.
- **Theme-aware status colors.** Danger, success, and tab-status tokens follow
  each theme's ANSI palette. Catppuccin Mocha borders no longer vanish into
  the panel.

### Fixed

- **Docked SFTP shows local and remote.** The side Files view used a 420px
  local column inside a 420px dock, so the remote pane was clipped until a
  window resize. Both machines now share the dock 50/50 from the first paint.

## 1.3.19 — 2026-09-02

### Added

- **Native local agent.** Opening Agent on a local pane uses the CLI's own
  Read/Write/Bash tools in the operator's folder. MCP host tools stay remote-only;
  in-app `browser_*` tools remain on the MCP bridge. Resume keys are per-directory.
- **In-app `browser_*` tools** (11): `browser_list` / `open` / `navigate` /
  `snapshot` / `click` / `type` / `press_key` / `screenshot` / `attach` /
  `detach` / `close`. Agent-owned tabs are freely drivable; operator tabs need
  a one-time attach confirm. `browser_open` splits a pane beside the agent.
- **Visible agent cursor** in the in-app browser: clicks and typing glide a
  branded pointer to the target so you can follow the agent live.
- **Local agent handoff.** Local-only MCP tools `agent_list`, `agent_delegate`,
  and `agent_message` open a visible sibling tab (or split) for another agent,
  preserve the source cwd, and never register on remote bridges.
- **Markdown preview hotkey.** Ctrl/Cmd+Alt+M cycles Edit / Side / Preview for
  Markdown files (editor Side / Preview buttons already existed).

### Changed

- **Open Agent lives on the pane tab strip.** Kind picker (official brand icons)
  + sparkle launch replace the 1.3.18 ask bar. Hide / Float / Stop while the
  agent is running. Process lifetime stays independent of docked / floating /
  hidden. The agent CLI still owns permission prompts (no session Policy picker);
  Settings → Agent guardrails remain an MCP pre-check. First-launch prompts
  (handoff / DevTerm Agent / Pi) still go on the CLI so work starts immediately.
- **In-app browser is first-class.** Pi lists `browser_*` in Available tools
  (`promptSnippet`), local briefings lead with them.
- **Grok native-local isolation.** MCP config lives under `GROK_HOME`, not the
  project tree; local briefing tool prefixes match the Grok MCP names.

### Fixed

- Local `browser_open` no longer times out on an off-screen webview.
- MCP session file for local agents stays in the overlay, not the project tree.
- Bundled Node runtime + offline model catalog for the built-in agent.

## 1.3.18 — 2026-08-23

### Changed

- **Ask bar is the remote agent launch surface.** Kind picker + compose live
  under the shell; Enter/Ask starts the agent. The top bar no longer duplicates
  Open agent / Agent / Policy. While the agent is running it only shows Hide /
  Float / Stop.
- **Permission prompts belong to the agent CLI.** The session Policy picker is
  gone (it did not map onto Claude/Grok/Codex). MCP launches unrestricted;
  Settings approval rules remain a hard pre-check. Claude no longer starts with
  `--dangerously-skip-permissions`; Grok no longer `--always-approve`; Codex no
  longer gets a DevTerm-written `approval_policy`.
- **First DevTerm Agent / Pi prompt** is passed as the CLI message (`pi "…"`)
  so the process starts working instead of opening an empty editor. Follow-ups
  inject into the live PTY after the TUI is idle, with Enter as a separate
  keystroke.

### Fixed

- **Quiet remote inject leftover rows:** POSIX shell-integration restore now
  reclaims the blank lines left under the login prompt instead of leaving a
  gap (still no `clear`, so the MOTD stays).

## 1.3.17 — 2026-08-20

### Added

- **tmux session picker overhaul:** each session shows command, cwd, window list,
  attached/detached state, and a live capture of the active pane so you can see
  what it is doing before attaching.
- **Kill session** from the picker (confirm first); runs `tmux kill-session` on
  an exec channel, not the interactive shell.
- **Reopen the picker** on a live remote: pane tab-strip button, **Ctrl/Cmd+Alt+T**,
  or command palette “tmux sessions…”. Attach while already inside tmux switches
  the existing client (`switch-client`) instead of typing attach into the pane.

### Fixed

- **Remote login flash:** POSIX shell-integration inject was echoed as a long
  command then `clear`ed, so connecting looked like a dump of text that vanished.
  Inject now disables echo first and no longer clears the screen. The same script
  is no longer typed into an existing tmux pane (vim/htop/etc.).

## 1.3.16 — 2026-08-17

### Fixed

- **Stray `]` around remote bash prompts (detached tmux sessions).** The shell
  integration wrapped the prompt's OSC 133 A/B markers in tmux's DCS
  passthrough envelope (`\ePtmux;…`). bash resolves the zero-width `\[`/`\]`
  markers on the literal PS1 text before expanding variable references, so
  baking those marker bytes straight into PS1 made the envelope's terminator
  backslash (`ESC \`) collide with the closing `\]` and print a literal `]`
  next to the prompt. The markers are now applied via deferred `${__dtA}` /
  `${__dtB}` references so bash binds `\[`/`\]` first and injects the bytes
  afterwards — the prompt renders cleanly on every shell, with or without tmux
  passthrough.

## 1.3.15 — 2026-08-10

### Added

- **Agent UI modes:** docked side pane, floating OS window (multi-monitor), or
  hidden — process lifetime is independent of placement. Hide/float/dock do not
  kill the agent; only Stop / tab close / quit do.
- **Ask agent strip** under remote shells: pick backend + policy, type a prompt,
  Ctrl+Enter / Ask starts or reuses the agent and injects into its PTY.
- **Floating agent window** with Dock / Hide / Stop; OS close demotes to hidden.
  Approvals and bridge/PTY events work across main + float windows.
- **Session restore MVP:** optional restore of last groups (local + saved SSH)
  from `userData/session-restore.json` after workspace auto-launch.
- **Import `~/.ssh/config`** into Connections (concrete Hosts only; no passwords).

### Fixed / improved

- Global per-pane **Find** hotkey opens the SearchBar via `openTerminalFind`
  (no longer a no-op when focus is outside xterm).
- Default terminal **scrollback** raised to 10 000 lines.
- `agent:open` is idempotent unless `forceRestart`, so mode switches reattach.

## 1.3.14 — 2026-08-06

### Fixed

- Settings modal scrolling (issue #4): long tabs scroll inside the content body
  instead of overflowing under `overflow: hidden`.

## 1.3.7 — 2026-07-22

### Fixed

- **Windows installer self-false-positive / dirty INSTDIR:** Unlock never kills
  `*setup*` / `*Uninstall*` processes (installer window is not DevTerm). Uses a
  temp PowerShell script (not a fragile one-liner), only targets exact
  `DevTerm.exe` plus processes loaded from a safe install root (leaf name
  `DevTerm`), then wipes that root so extract is not blocked by leftover
  files or stray setup copies under Program Files.

## 1.3.6 — 2026-07-22

### Fixed

- **Windows installer reinstall (elevated / Program Files):** The 1.3.5 close
  hook only ran on the non-elevated outer NSIS process. Assisted all-users
  installs elevate an inner process that stock electron-builder *skips*
  `CHECK_APP_RUNNING` for — so locks were never cleared and extract showed
  "DevTerm cannot be closed" during Installing. Unlock now runs from
  `customInit` (outer + elevated inner), and a failed old uninstaller no longer
  aborts the upgrade.

## 1.3.5 — 2026-07-22

### Fixed

- **Windows installer reinstall:** NSIS no longer gets stuck on "DevTerm is
  running / cannot be closed" when the UI is already closed. The installer now
  force-kills `DevTerm.exe` *and* any process loaded from the install directory
  (bundled agent `node.exe` / PTY children that hold file locks), and continues
  instead of aborting after retries. App quit tree-kills local PTYs so agent
  orphans are less likely to linger.

## 1.3.4 — 2026-07-21

### Fixed

- **Git live status:** Preload `git:on-change` subscriptions now use matching
  send/on channels so the 5s poll/push actually runs (StatusBar / Git panel).
- **SOCKS5 dynamic (-D) forwards:** Handshake tracks greeting vs CONNECT across
  TCP segments so well-behaved clients no longer get protocol-corrupted drops.
- **SSH reconnect:** Port forwards suspend and rebind after transport recovery;
  SFTP watches tolerate transient poll failures; reconnect keeps a profile
  tombstone so "Reconnect now" still works; operations during reconnect reject
  with a clear error instead of TypeError.
- **PTY id-reuse race:** Agent auto-restart no longer lets a zombie `onExit`
  delete the live PTY from the map.
- **Git log / status:** Per-file history puts the revision before `-- path`;
  conflict badges use real unmerged codes only (no false AM/AD conflicts);
  status cache races and poll re-entrancy fixed.
- **Local global search:** Output is indexed under the session id (not raw PTY
  id) so hits jump correctly; exit clears the index.
- **Transfers:** In-flight cancel no longer double-finishes; flush is serialized;
  finished history is capped; quit awaits transfer/settings/search flush.
- **MCP / agent:** Capped remote `read_file` reads; policy ignores `2>&1` as
  mutation; bridge recovers from sticky `error` state; pending confirms cleaned
  on session close; launches serialized; rate-limit failover cursor resets.
- **Renderer:** Orphan SSH disconnect on connect race; StatusBar effect deps;
  terminal input during PTY startup; Settings dialog a11y; STT capture cleanup
  and stale transcript guard; createGrid partial remote failure handling.
- **Packaging / setup:** Exclude unused onnxruntime-node/sharp from installer;
  per-platform node-pty prebuild rules; setup-native ABI detection + integrity pin.

### Security

- **SSH TOFU:** First-use host keys prompt with fingerprint before trust.
- **Markdown preview:** Heading ids only; `id` stripped from other elements to
  reduce DOM clobbering risk.

## 1.3.3 — 2026-07-20

### Added

- **Bundled DevTerm Agent (default):** The primary coding agent is now the
  multi-provider runtime packaged with the app (`@earendil-works/pi-coding-agent`
  + a dedicated Node binary). External CLIs (`pi`, `claude`, `opencode`, `kimi`,
  `grok`, `codex`) remain selectable fallbacks. Default `agentKind` is `devterm`.
- **Provider / model routing:** Settings → DevTerm Agent exposes provider and
  model preference, ordered rate-limit fallbacks (`provider/model` pairs), and a
  resume-sessions toggle. Model credentials stay in the agent's own auth store or
  environment — they never cross DevTerm IPC.
- **Authenticated-provider status:** `agent:capabilities` reports runtime version,
  offline model catalog, and whether each provider has configured auth (presence
  only; no secret values).
- **Automatic rate-limit recovery:** On HTTP 408 / 429 / 5xx from the active
  provider, the MCP extension switches the next request to the next authenticated
  fallback model.
- **Resumable agent sessions:** Optional transcripts under
  `userData/agent-sessions/`, keyed by remote session id, reopen after reconnect
  when resume is enabled.
- **Pinned instruction skills:** Users can allowlist instruction-only skill files
  with a SHA-256 pin re-checked at every launch. Executable third-party extensions
  remain disabled.
- **Performance panel:** On-demand local process CPU/memory snapshot via
  `performance:snapshot` (Settings → Performance). Nothing is sampled in the
  background or uploaded.
- **Remote detached sessions setting:** When enabled (default), POSIX remotes
  with tmux reattach a stable `devterm-<sessionId>` tmux session across SSH
  reconnects.

### Changed

- **Packaging:** `electron-builder.yml` unpacks the bundled Node binary, the
  agent package, and its runtime dependency closure so the agent can run from
  the installed app outside `app.asar`.
- **AGENTS.md:** Expanded project map for other coding agents — architecture
  table, agent launch matrix, MCP tool list, persistence, packaging unpack rules,
  and 1.3.x release context. Version stamp set to 1.3.3.

## 1.3.2 — 2026-07-16

### Fixed

- **Command Palette — History:** PSReadLine multi-line commands no longer
  fragment into concatenated junk rows (e.g. `cd D:\projects\my-termD:\projects\my-term`).
  The history reader now reassembles PSReadLine's trailing-backtick continuations
  into one record per command, and dedupe is keyed on a normalised form so
  casing / quoting / trailing-path-separator variants collapse to a single row.
- **Global Search:** Result rows no longer render the terminal's raw ANSI/VT
  sequences (`[93m`, `[23;20H`, `]7;file://…`, OSC 7 / OSC 133 prompt hooks).
  The search index now strips escape sequences and C0 controls at ingest, so
  stored lines and the rows the modal shows are plain text.
- **Transfer Queue (boot crash):** `TransfersPanel` no longer crash-loops the
  app on launch with React error #185. `selectVisible` returns a fresh array
  each snapshot read; wrapping the subscription in `useShallow` keeps referential
  equality on the unchanged result.
- **Settings → Remote sessions (boot crash):** Same React #185 fix for the
  `useSessions((s) => s.sessions.filter(...))` subscription in `SettingsModal`.
- **Agent Activity export:** Replaced a DOM `data-attribute` hack (which leaked
  between agent panes) with proper React state; success and failure both show
  an inline auto-dismissing message, and the time row now renders a localised
  formatted time instead of the raw ISO string.
- **Browser Pane — DevTools button:** The `⌘ DevTools` label only shows on
  macOS now; Windows / Linux render `DevTools` so the misleading glyph is gone.
- **File Pane:** A `loading…` placeholder renders before the first listing
  arrives instead of a blank area for files at depth > 0.

### Added

- **One-time welcome hint:** A non-modal "Getting started" card anchored
  bottom-center of the panes area surfaces the user's actual (possibly
  overridden) keybindings for the command palette, new terminal, and settings
  on first run. Dismissed via the × button; the choice is persisted and not
  resurrected by a settings import.
- **`ConfirmDialog` component:** New reusable danger / primary confirm dialog
  in `components/common`. Replaces `window.confirm()` in the Git branches,
  changes, stash, and tags panels so destructive actions get the house
  modal styling, autofocus, and Esc-to-close.
- **`useEscapeKey` hook:** Tiny window-level Esc-to-close helper for modals
  that render outside `ModalShell` (file diffs, command palette, new-tab
  picker, save-workspace, shortcuts, agent-approval). One helper, one
  behaviour, no more per-component key handlers.
- **`formatBytes` helper:** Centralised byte-count formatter; was duplicated in
  `BrowserPane` and `PortForwardPanel`.
- **Transfers panel error reason:** Failed transfers now show the error text
  inline (truncated with tooltip) instead of only an `error` status pill.

### Accessibility

- **Pane tabs:** Added `role="tablist"` / `role="tab"`, `aria-selected`, and
  keyboard activation (Enter / Space) on the tab itself. The close button is
  now a real `<button>` with `aria-label="Close tab"`.
- **Modals:** `ModalShell`, `CommandPalette`, `GlobalSearchModal`,
  `ConfirmActionModal`, `ShortcutsModal`, and `NewTerminalModal` now expose
  `role="dialog"` + `aria-modal`; titles are linked via `aria-labelledby`.
- **Command palette:** History rows surface the full command in a `title`
  tooltip so mouse users can read commands that overflow the row.
- **Confirm-action modal:** Focuses the safe default (`Deny`) on every new
  request; Left/Right arrow keys cycle the focused button; uses the standard
  `danger` / `ghost` classes instead of the old bespoke `danger-btn`.

### Changed

- **Reduced motion:** The reconnect banner pulse, browser-progress pulse, and
  terminal bell-flash now respect `prefers-reduced-motion: reduce` (the bell
  flash is disabled outright, the others animate only when motion is OK).
- **Theme tokens:** `--font-mono` / `--font-ui` are now CSS variables,
  referenced from the global-search modal and other mono-data surfaces.
- **Approval rules, transfer queue, git panel, shell picker, terminal chrome:**
  Hardcoded greys / reds were replaced with theme tokens (`--danger`,
  `--ok`, `--status-warn`, `--shadow-2` flat forms) so dark themes like
  gruvbox and ayu no longer wash out.
- **Hotkey label:** `palette` description shortened to "Command palette"
  (the "(run a snippet)" suffix was misleading — it runs whatever the
  chosen category dispatches, not snippets specifically).
- **`AGENTS.md`:** Slimmed from a 426-line manual to a 97-line feature index
  (architecture, terminals & layout, files, browser, agent bridge, persistence,
  commands, packaging, critical rules). Full per-feature behaviour lives in
  the code where it can stay current.

## 1.3.1 — 2026-07-15

### Fixed

- **STT/Dictation:** Worker crash no longer leaves a dead reference that traps the
  download UI in "loading" forever. Stale `ready` messages from a previous model
  load are discarded. The `transcribe` request now carries the correct `modelId`
  so the worker loads the exact model the user selected.
- **STT/Dictation:** Push-to-talk shortcut now properly cancels a pending mic
  request if the key is released before the permission dialog resolves.
- **STT/Dictation:** Audio capture no longer leaks the mic stream when
  `AudioContext` or `audioWorklet.addModule()` throws.
- **Browser Downloads:** `broadcast()` is now throttled to 150 ms, eliminating
  IPC/render thrashing and the wobbly progress-bar flicker.
- **Browser Downloads:** `browserZoomReset` no longer resets the main DevTerm
  window zoom.
- **Browser Downloads:** Completed downloads are evicted after 5 min; cancelled /
  interrupted downloads are evicted immediately.
- **Transfer Queue:** `done` events are now merged atomically into the renderer
  store, eliminating the backward-then-forward progress jump.
- **Transfer Queue:** Canceling an active item now transitions the store
  immediately to `done/canceled` instead of waiting for the stream to error out.
- **Transfer Queue:** Full-list re-renders are only sent on `done` events, not
  on every 250 ms progress tick.
- **Transfer Queue:** `clearFinished` now broadcasts to all windows.
- **Transfer Queue:** `selectVisible` now actually filters to the last 24 hours.
- **Transfer Queue:** Action buttons now use the computed `status` consistently.
- **Settings:** Custom keybinding single-character keys are normalized to lowercase.
- **Settings:** `applyImported` now validates all fields through the same
  normalizers used at load time.
- **Sessions:** `activeId` orphan race after closing a pending SSH tab is fixed.
- **Sessions:** `setActive` rejects invalid session IDs.
- **Sessions:** SSH `onStatus` listeners are now disposed on session close.
- **Sessions:** `connectSsh` no longer steals focus if the user switched away.
- **Layout:** `activeLeaf` is recomputed when a leaf is pruned, preventing empty panes.
- **Layout:** Resize clamping now uses a loop so both sides stay above the minimum.
- **Layout:** `computeLayout` handles malformed `sizes` arrays and zero-total cases.
- **Layout:** `setActiveGroup`, `setActiveTab`, and `focusLeaf` now validate their inputs.
- **Hotkeys:** `nextTab`/`prevTab` now cycles only within the current leaf's tabs.
- **Hotkeys:** `Ctrl+Plus` (numpad +) now zooms in alongside `Ctrl+Shift+Plus`.
- **Hotkeys:** `Tab` is no longer blocked from custom keybinding capture.
- **App:** `Escape` no longer swallows custom keybindings before `matchHotkey` runs.
- **App:** Added a guard so most shortcuts don't fire while typing in an editor.

## 1.1.1 — 2026-07-09

### Fixed

- Opening a file from the explorer no longer traps you in the full-view editor.
  The Terminals / file tab strip is shown above the editor again so you can
  return to the terminal workspace or close documents.

## 1.0.4 — 2026-07-09

### Changed

- Session tabs summarize long shell commands and agent tool activity (heredocs,
  pipelines, `key=value` bridge dumps) so the tab strip stays readable.
- Busy tabs are width-capped with ellipsis so one long title cannot dominate
  the strip.

## 1.0.3 — 2026-07-08

### Fixed

- Terminal scrollbar is now interactive. The canvas renderer's
  `.xterm-screen` overlay was swallowing clicks meant for the viewport's
  scrollbar thumb; it now passes pointer events through so the scrollbar can
  be dragged.

### Changed

- Status bar layout refinements and cleaner right-side status cells.

## Foundation (cluster gate) — 2026-06-12

Shared foundation that the rest of the cluster work (A/B/C/D/E) imports.
No user-visible features yet; this only adds the data layer and IPC
surface other tracks will build on.

### Types (additive, in `src/shared/types.ts`)

- `TerminalBg`, `TerminalPrefs`, `AutoReconnectPrefs` — promoted from the
  renderer settings store so the main process can serialize them too.
- `SettingsSnapshot { themeId, terminalBg, prefs, autoReconnect }` — a
  self-contained snapshot suitable for export/import.
- `ApprovalRule { id, sessionId?, commandPrefix, outcome, createdAt }` —
  command-prefix approval for the agent guardrail.
- `BridgeActivityKind` / `BridgeActivityEntry { id, sessionId, kind, tool?,
  detail, ts, durationMs?, ok? }` — per-session event log entries.
- `PortForwardKind` / `PortForward { id, sessionId, kind, localPort,
  remoteHost?, remotePort?, createdAt, bytes? }` — SSH port forwards
  (`-L` and `-D`).
- `TabStatus = 'normal' | 'reconnecting' | 'disconnected' | 'agent_pending'
  | 'error'` — the per-tab status badge the agent pane will drive.
- `QuickConnectEntry { host, port, username, lastUsedAt }` — recent-host
  autocomplete data.
- `TransferItemV2 { id, direction, localPath, remotePath, total, transferred,
  done, error?, canceled?, enqueuedAt, finishedAt? }` — richer transfer
  row used by the new queue UI.
- `SettingsExportBundle { version: 1, exportedAt, settings, snippets,
  connections, workspaces, approvalRules }` — the versioned export shape.

### IPC surface (additive, in `src/preload/index.ts`)

- `window.devterm.bridgeActivity.{on,list,clear}` — per-session log
  subscription + history read.
- `window.devterm.settingsIo.{export,import}` — both pop a native file
  dialog.
- `window.devterm.approvalRules.{list,add,remove,match}` — single action
  channel; `match` returns the longest-prefix rule for a command.
- `window.devterm.portForward.{list,add,remove}` — `list` is live;
  `add`/`remove` throw `Error('portForward not implemented yet')` until
  Cluster B wires them to the ssh2 client.

### Main-process modules

- `src/main/bridge-activity.ts` — ring buffer (500 entries per session)
  with a JSONL tail file (`userData/bridge-activity.jsonl`, rotated at
  5000 lines). Subscriber bus for live events. No MCP wiring — the data
  layer only.
- `src/main/approval-rules.ts` — CRUD + longest-prefix match with a
  token-boundary check. Persisted atomically in
  `userData/approval-rules.json`.
- `src/main/settings-io.ts` — `exportAll` / `importAll` /
  `exportToPath` / `importFromPath`. Strips `password`, `passphrase`, and
  `privateKeyPath` from every exported connection (top level + nested
  `jump` bastion hop). Atomic `.tmp + rename` writes match the existing
  snippets/workspaces style.
- `src/main/foundation-ipc.ts` — registers the new channels in one place
  and exposes `recordBridgeActivity()` so the agent bridge can record +
  push events to the renderer without depending on Electron internals.
