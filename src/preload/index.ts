import { contextBridge, ipcRenderer, webUtils } from 'electron'
import {
  IPC,
  type DevTermApi,
  type PtyCreateOptions,
  type PtyCreated,
  type SSHProfile,
  type SSHConnectResult,
  type SSHStatus,
  type ReconnectPolicy,
  type TmuxListing,
  type TmuxAttachRequest,
  type HostContext,
  type DirListing,
  type FileContent,
  type AgentOpenOpts,
  type AgentOpenResult,
  type AgentSessionStatus,
  type AgentDelegateRequest,
  type AgentDelegateAck,
  type AgentUiMode,
  type AgentWindowOpenOpts,
  type AgentBridgeStatus,
  type AgentProfile,
  type AgentChatCatalog,
  type AgentChatEvent,
  type AgentChatResumeOpts,
  type AgentChatSendOpts,
  type AgentChatState,
  type AgentKind,
  type WorkspaceFileSearchResult,
  type ConfirmRequest,
  type SavedConnection,
  type SessionRestoreSnapshot,
  type SshConfigImportResult,
  type Workspace,
  type Snippet,
  type HistoryQuery,
  type HistoryResult,
  type BridgeActivityEntry,
  type ApprovalRule,
  type PortForward,
  type GitStatus,
  type GitBranches,
  type GitRemote,
  type GitLogEntry,
  type GitStashEntry,
  type GitTag,
  type GitBlameLine,
  type GitShowResult,
  type GitContributor,
  type GitCommandResult,
  type TransferItemV2,
  type TransferEvent,
  type TransferListResult,
  type BrowserDownloadItem,
  type TerminalActivity,
  type PreviewAnnotation,
  type PreviewOpenAck,
  type PreviewOpenRequest,
  type PreviewServeResult,
  type IdleNotifyEvent,
  type IdleNotifySecrets
} from '@shared/types'

// Subscribe helper for per-id main->renderer channels.
function subscribe<T>(channel: string, cb: (payload: T) => void): () => void {
  const listener = (_e: unknown, payload: T) => cb(payload)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

// Only a typed, minimal surface is exposed to the renderer (§7.1).
const api: DevTermApi = {
  pty: {
    create: (opts: PtyCreateOptions): Promise<PtyCreated> =>
      ipcRenderer.invoke(IPC.ptyCreate, opts),
    input: (id, data) => ipcRenderer.send(IPC.ptyInput, id, data),
    resize: (id, cols, rows) => ipcRenderer.send(IPC.ptyResize, id, cols, rows),
    kill: (id) => ipcRenderer.send(IPC.ptyKill, id),
    onData: (id, cb) => subscribe<string>(`${IPC.ptyData}:${id}`, cb),
    onExit: (id, cb) =>
      subscribe<{ exitCode: number | undefined; signal?: number }>(`${IPC.ptyExit}:${id}`, cb),
    onStartupFailure: (id, cb) =>
      subscribe<import('@shared/types').PtyStartupFailure>(`${IPC.ptyStartupFailure}:${id}`, cb)
  },
  ssh: {
    connect: (profile: SSHProfile): Promise<SSHConnectResult> =>
      ipcRenderer.invoke(IPC.sshConnect, profile),
    openShell: (id, cols, rows, options): Promise<void> =>
      ipcRenderer.invoke(IPC.sshOpenShell, id, cols, rows, options),
    input: (id, data) => ipcRenderer.send(IPC.sshInput, id, data),
    resize: (id, cols, rows) => ipcRenderer.send(IPC.sshResize, id, cols, rows),
    disconnect: (id) => ipcRenderer.send(IPC.sshDisconnect, id),
    cancelReconnect: (id: string) => ipcRenderer.send(IPC.sshCancelReconnect, id),
    reconnect: (id: string) => ipcRenderer.send(IPC.sshReconnect, id),
    getReconnectPolicy: (): Promise<ReconnectPolicy> =>
      ipcRenderer.invoke(IPC.sshGetReconnectPolicy),
    setReconnectPolicy: (patch: Partial<ReconnectPolicy>): Promise<ReconnectPolicy> =>
      ipcRenderer.invoke(IPC.sshSetReconnectPolicy, patch),
    onData: (id, cb) => subscribe<string>(`${IPC.sshData}:${id}`, cb),
    onExit: (id, cb) => subscribe<void>(`${IPC.sshExit}:${id}`, () => cb()),
    onStatus: (id, cb) => subscribe<SSHStatus>(`${IPC.sshStatus}:${id}`, cb),
    listTmux: (id, timeoutMs): Promise<TmuxListing> =>
      ipcRenderer.invoke(IPC.sshListTmux, id, timeoutMs),
    attachTmux: (id, req: TmuxAttachRequest): Promise<void> =>
      ipcRenderer.invoke(IPC.sshAttachTmux, id, req),
    killTmux: (id, name: string): Promise<void> => ipcRenderer.invoke(IPC.sshKillTmux, id, name)
  },
  terminal: {
    setHibernated: (sessionId: string, hibernated: boolean): Promise<void> =>
      ipcRenderer.invoke(IPC.terminalSetHibernated, sessionId, hibernated),
    replay: (sessionId: string): Promise<string> =>
      ipcRenderer.invoke(IPC.terminalReplay, sessionId),
    onActivity: (sessionId: string, cb: (activity: TerminalActivity) => void): (() => void) =>
      subscribe<TerminalActivity>(`${IPC.terminalActivity}:${sessionId}`, cb)
  },
  fs: {
    list: (path?: string): Promise<DirListing> => ipcRenderer.invoke(IPC.fsList, path),
    home: (): Promise<string> => ipcRenderer.invoke(IPC.fsHome),
    mkdir: (path: string): Promise<void> => ipcRenderer.invoke(IPC.fsMkdir, path),
    createFile: (path: string): Promise<void> => ipcRenderer.invoke(IPC.fsCreateFile, path),
    rename: (from: string, to: string): Promise<void> => ipcRenderer.invoke(IPC.fsRename, from, to),
    delete: (path: string): Promise<void> => ipcRenderer.invoke(IPC.fsDelete, path),
    readFile: (path: string): Promise<FileContent> => ipcRenderer.invoke(IPC.fsReadFile, path),
    writeFile: (
      path: string,
      content: string,
      expectedMtimeMs?: number
    ): Promise<{ mtimeMs: number; size: number }> =>
      ipcRenderer.invoke(IPC.fsWriteFile, path, content, expectedMtimeMs),
    watch: (path: string): Promise<string> => ipcRenderer.invoke(IPC.fsWatch, path),
    unwatch: (watchId: string) => ipcRenderer.send(IPC.fsUnwatch, watchId),
    onWatchEvent: (watchId, cb) => subscribe<DirListing>(`${IPC.fsWatchEvent}:${watchId}`, cb)
  },
  sftp: {
    list: (sid: string, path?: string): Promise<DirListing> =>
      ipcRenderer.invoke(IPC.sftpList, sid, path),
    home: (sid: string): Promise<string> => ipcRenderer.invoke(IPC.sftpHome, sid),
    mkdir: (sid: string, path: string): Promise<void> =>
      ipcRenderer.invoke(IPC.sftpMkdir, sid, path),
    createFile: (sid: string, path: string): Promise<void> =>
      ipcRenderer.invoke(IPC.sftpCreateFile, sid, path),
    rename: (sid: string, from: string, to: string): Promise<void> =>
      ipcRenderer.invoke(IPC.sftpRename, sid, from, to),
    delete: (sid: string, path: string): Promise<void> =>
      ipcRenderer.invoke(IPC.sftpDelete, sid, path),
    readFile: (sid: string, path: string): Promise<FileContent> =>
      ipcRenderer.invoke(IPC.sftpReadFile, sid, path),
    writeFile: (
      sid: string,
      path: string,
      content: string,
      expectedMtimeMs?: number
    ): Promise<{ mtimeMs: number; size: number }> =>
      ipcRenderer.invoke(IPC.sftpWriteFile, sid, path, content, expectedMtimeMs),
    watch: (sid: string, path: string): Promise<string> =>
      ipcRenderer.invoke(IPC.sftpWatch, sid, path),
    unwatch: (watchId: string) => ipcRenderer.send(IPC.sftpUnwatch, watchId),
    setWatchPaused: (watchId: string, paused: boolean) =>
      ipcRenderer.send(IPC.sftpSetWatchPaused, watchId, paused),
    onWatchEvent: (watchId, cb) => subscribe<DirListing>(`${IPC.sftpWatchEvent}:${watchId}`, cb)
  },
  search: {
    query: (q: string) => ipcRenderer.invoke(IPC.searchQuery, q),
    seed: (sessionId: string, lines: string[]) =>
      ipcRenderer.invoke(IPC.searchSeed, sessionId, lines)
  },
  /**
   * The legacy `transfer` namespace (non-persistent TransferManager) is
   * retired. The persistent `transfers` namespace below is the only
   * transfer entry point.
   */
  agentProfiles: {
    list: () => ipcRenderer.invoke(IPC.agentProfilesList),
    save: (input) => ipcRenderer.invoke(IPC.agentProfilesSave, input),
    remove: (kind) => ipcRenderer.invoke(IPC.agentProfilesRemove, kind),
    onChange: (cb) => subscribe<AgentProfile[]>(IPC.agentProfilesChanged, cb)
  },
  agent: {
    open: (opts: AgentOpenOpts): Promise<AgentOpenResult> =>
      ipcRenderer.invoke(IPC.agentOpen, opts),
    capabilities: (forceRefresh = false) => ipcRenderer.invoke(IPC.agentCapabilities, forceRefresh),
    chooseSkill: () => ipcRenderer.invoke(IPC.agentChooseSkill),
    checkUpdate: (kind, force = false) => ipcRenderer.invoke(IPC.agentUpdateCheck, kind, force),
    runUpdate: (kind) => ipcRenderer.invoke(IPC.agentUpdateRun, kind),
    close: (sessionId: string) => ipcRenderer.send(IPC.agentClose, sessionId),
    setCwd: (sessionId: string, cwd: string) => ipcRenderer.send(IPC.agentSetCwd, sessionId, cwd),
    status: (sessionId: string): Promise<AgentSessionStatus | null> =>
      ipcRenderer.invoke(IPC.agentStatus, sessionId),
    onBridgeStatus: (sessionId, cb) =>
      subscribe<AgentBridgeStatus>(`${IPC.agentBridgeStatus}:${sessionId}`, cb),
    onConfirm: (cb) => subscribe<ConfirmRequest>(IPC.agentConfirm, cb),
    onConfirmResolved: (cb) =>
      subscribe<{ reqId: string; sessionId: string }>(IPC.agentConfirmResolved, cb),
    replyConfirm: (reqId: string, approved: boolean) =>
      ipcRenderer.send(IPC.agentConfirmReply, reqId, approved),
    setUiMode: (sessionId: string, mode: AgentUiMode | null) =>
      ipcRenderer.send(IPC.agentSetUiMode, sessionId, mode),
    openWindow: (opts: AgentWindowOpenOpts): Promise<void> =>
      ipcRenderer.invoke(IPC.agentWindowOpen, opts),
    closeWindow: (sessionId: string) => ipcRenderer.send(IPC.agentWindowClose, sessionId),
    onWindowClosed: (cb) => subscribe<string>(IPC.agentWindowClosed, cb),
    onUiModeChanged: (cb) =>
      subscribe<{ sessionId: string; mode: AgentUiMode | null }>(IPC.agentUiModeChanged, cb),
    onDelegateRequest: (cb) => subscribe<AgentDelegateRequest>(IPC.agentDelegateRequest, cb),
    ackDelegate: (ack: AgentDelegateAck) => ipcRenderer.send(IPC.agentDelegateAck, ack)
  },
  agentHistory: {
    list: (filter) => ipcRenderer.invoke(IPC.agentHistoryList, filter),
    get: (id) => ipcRenderer.invoke(IPC.agentHistoryGet, id),
    rename: (id, title) => ipcRenderer.invoke(IPC.agentHistoryRename, id, title),
    delete: (id, opts) => ipcRenderer.invoke(IPC.agentHistoryDelete, id, opts),
    recordPrompt: (sessionId, prompt) =>
      ipcRenderer.send(IPC.agentHistoryRecordPrompt, sessionId, prompt),
    scanRemote: (sessionId) => ipcRenderer.invoke(IPC.agentHistoryScanRemote, sessionId),
    fetchRemote: (historyId, sessionId) =>
      ipcRenderer.invoke(IPC.agentHistoryFetchRemote, historyId, sessionId),
    onChanged: (cb) => subscribe(IPC.agentHistoryChanged, () => cb())
  },
  agentChat: {
    send: (opts: AgentChatSendOpts): Promise<AgentChatState> =>
      ipcRenderer.invoke(IPC.agentChatSend, opts),
    resume: (opts: AgentChatResumeOpts): Promise<AgentChatState> =>
      ipcRenderer.invoke(IPC.agentChatResume, opts),
    abort: (sessionId: string): Promise<void> => ipcRenderer.invoke(IPC.agentChatAbort, sessionId),
    getState: (sessionId: string): Promise<AgentChatState | null> =>
      ipcRenderer.invoke(IPC.agentChatState, sessionId),
    clear: (sessionId: string) => ipcRenderer.send(IPC.agentChatClear, sessionId),
    close: (sessionId: string) => ipcRenderer.send(IPC.agentChatClose, sessionId),
    replyPermission: (sessionId: string, requestId: string, optionId: string | null) =>
      ipcRenderer.send(IPC.agentChatPermissionReply, sessionId, requestId, optionId),
    onEvent: (sessionId, cb) => subscribe<AgentChatEvent>(`${IPC.agentChatEvent}:${sessionId}`, cb),
    searchFiles: (opts): Promise<WorkspaceFileSearchResult> =>
      ipcRenderer.invoke(IPC.agentChatSearchFiles, opts),
    getCatalog: (opts): Promise<AgentChatCatalog> =>
      ipcRenderer.invoke(IPC.agentChatGetCatalog, opts),
    setModel: (
      sessionId: string,
      model: string,
      kind?: AgentKind
    ): Promise<AgentChatState | null> =>
      ipcRenderer.invoke(IPC.agentChatSetModel, sessionId, model, kind),
    setEffort: (
      sessionId: string,
      effort: string,
      kind?: AgentKind
    ): Promise<AgentChatState | null> =>
      ipcRenderer.invoke(IPC.agentChatSetEffort, sessionId, effort, kind),
    compact: (sessionId: string): Promise<{ ok: boolean; error?: string }> =>
      ipcRenderer.invoke(IPC.agentChatCompact, sessionId),
    saveImage: (data: Uint8Array): Promise<string> =>
      ipcRenderer.invoke(IPC.agentChatSaveImage, data),
    readImage: (id: string): Promise<string | null> =>
      ipcRenderer.invoke(IPC.agentChatReadImage, id),
    saveFile: (name: string, data: Uint8Array): Promise<string> =>
      ipcRenderer.invoke(IPC.agentChatSaveFile, name, data),
    pathForFile: (file: File): string => webUtils.getPathForFile(file)
  },
  performance: {
    snapshot: () => ipcRenderer.invoke(IPC.performanceSnapshot)
  },
  app: {
    getVersion: (): Promise<string> => ipcRenderer.invoke(IPC.appGetVersion),
    checkForUpdates: (): Promise<import('@shared/types').AppUpdateCheckResult> =>
      ipcRenderer.invoke(IPC.appCheckForUpdates),
    onNotice: (cb) => subscribe<string>(IPC.appNotice, cb)
  },
  connections: {
    list: (): Promise<SavedConnection[]> => ipcRenderer.invoke(IPC.connectionsList),
    save: (conn: SavedConnection): Promise<SavedConnection[]> =>
      ipcRenderer.invoke(IPC.connectionsSave, conn),
    delete: (id: string): Promise<SavedConnection[]> =>
      ipcRenderer.invoke(IPC.connectionsDelete, id),
    importSshConfig: (opts?: { path?: string }): Promise<SshConfigImportResult> =>
      ipcRenderer.invoke(IPC.connectionsImportSshConfig, opts)
  },
  sessionRestore: {
    load: (): Promise<SessionRestoreSnapshot | null> => ipcRenderer.invoke(IPC.sessionRestoreLoad),
    // The main process strips renderer-only live ids and SSH restore secrets
    // before writing; this remains the single typed restore IPC boundary.
    save: (snap: SessionRestoreSnapshot): Promise<void> =>
      ipcRenderer.invoke(IPC.sessionRestoreSave, snap),
    clear: (): Promise<void> => ipcRenderer.invoke(IPC.sessionRestoreClear)
  },
  workspaces: {
    list: (): Promise<Workspace[]> => ipcRenderer.invoke(IPC.workspacesList),
    save: (ws: Workspace): Promise<Workspace[]> => ipcRenderer.invoke(IPC.workspacesSave, ws),
    delete: (id: string): Promise<Workspace[]> => ipcRenderer.invoke(IPC.workspacesDelete, id),
    rename: (id: string, name: string): Promise<Workspace[]> =>
      ipcRenderer.invoke(IPC.workspacesRename, id, name),
    duplicate: (id: string): Promise<Workspace[]> =>
      ipcRenderer.invoke(IPC.workspacesDuplicate, id),
    recordLaunch: (id: string): Promise<Workspace[]> =>
      ipcRenderer.invoke(IPC.workspacesRecordLaunch, id)
  },
  snippets: {
    list: (): Promise<Snippet[]> => ipcRenderer.invoke(IPC.snippetsList),
    save: (s: Snippet): Promise<Snippet[]> => ipcRenderer.invoke(IPC.snippetsSave, s),
    delete: (id: string): Promise<Snippet[]> => ipcRenderer.invoke(IPC.snippetsDelete, id)
  },
  history: {
    record: (command: string, scope: 'local' | 'remote'): Promise<void> =>
      ipcRenderer.invoke(IPC.historyRecord, command, scope),
    query: (q: HistoryQuery): Promise<HistoryResult> => ipcRenderer.invoke(IPC.historyQuery, q)
  },
  dialog: {
    chooseImage: (): Promise<string | null> => ipcRenderer.invoke(IPC.dialogChooseImage),
    chooseDirectory: (): Promise<string | null> => ipcRenderer.invoke(IPC.dialogChooseDirectory)
  },
  preview: {
    serveFolder: (folderPath: string): Promise<PreviewServeResult> =>
      ipcRenderer.invoke(IPC.previewServeFolder, folderPath),
    stopServe: (serveId: string): Promise<void> =>
      ipcRenderer.invoke(IPC.previewStopServe, serveId),
    loadAnnotations: (sessionId: string): Promise<PreviewAnnotation[]> =>
      ipcRenderer.invoke(IPC.previewAnnotationsLoad, sessionId),
    saveAnnotations: (sessionId: string, annotations: PreviewAnnotation[]): Promise<void> =>
      ipcRenderer.invoke(IPC.previewAnnotationsSave, sessionId, annotations),
    capture: (webContentsId: number): Promise<string> =>
      ipcRenderer.invoke(IPC.previewCapture, webContentsId),
    onOpenRequest: (cb: (req: PreviewOpenRequest) => void): (() => void) =>
      subscribe<PreviewOpenRequest>(IPC.previewOpenRequest, cb),
    ackOpen: (ack: PreviewOpenAck): void => {
      ipcRenderer.send(IPC.previewOpenAck, ack)
    }
  },
  notify: {
    idle: (event: IdleNotifyEvent): Promise<void> => ipcRenderer.invoke(IPC.notifyIdle, event),
    setSecrets: (secrets: IdleNotifySecrets): Promise<void> =>
      ipcRenderer.invoke(IPC.notifySecrets, secrets)
  },
  clipboard: {
    writeText: (text: string): Promise<void> => ipcRenderer.invoke(IPC.clipboardWrite, text),
    readText: (): Promise<string> => ipcRenderer.invoke(IPC.clipboardRead),
    saveImage: (destDir?: string): Promise<string | null> =>
      ipcRenderer.invoke(IPC.clipboardSaveImage, destDir)
  },
  shell: {
    reveal: (localPath: string): Promise<void> => ipcRenderer.invoke(IPC.shellReveal, localPath)
  },
  browser: {
    onOpenTab: (cb) => subscribe<{ sourceId: number; url: string }>(IPC.browserOpenTab, cb),
    onCertificatePrompt: (cb) =>
      subscribe<import('@shared/types').BrowserCertificatePrompt>(IPC.browserCertificatePrompt, cb),
    replyCertificate: (id: string, trust: boolean): void => {
      ipcRenderer.send(IPC.browserCertificateReply, id, trust)
    },
    pendingCertificates: (): Promise<import('@shared/types').BrowserCertificatePrompt[]> =>
      ipcRenderer.invoke(IPC.browserCertificatePending)
  },
  browserControl: {
    register: (info: import('@shared/types').BrowserControlTabInfo): Promise<void> =>
      ipcRenderer.invoke(IPC.browserControlRegister, info),
    unregister: (tabKey: string): void => {
      ipcRenderer.send(IPC.browserControlUnregister, tabKey)
    },
    update: (tabKey: string, patch: import('@shared/types').BrowserControlTabPatch): void => {
      ipcRenderer.send(IPC.browserControlUpdate, tabKey, patch)
    },
    onRequest: (cb) =>
      subscribe<import('@shared/types').BrowserOpenRequest>(IPC.browserControlRequest, cb),
    onCloseTab: (cb) => subscribe<string>(IPC.browserControlCloseTab, cb),
    onFocusTab: (cb) => subscribe<string>(IPC.browserControlFocusTab, cb),
    onPointer: (cb) =>
      subscribe<import('@shared/types').BrowserPointerEvent>(IPC.browserControlPointer, cb)
  },
  window: {
    setGlass: (enabled: boolean): Promise<void> => ipcRenderer.invoke(IPC.windowSetGlass, enabled),
    setAppearance: (appearance): Promise<void> =>
      ipcRenderer.invoke(IPC.windowSetAppearance, appearance),
    flashAttention: (notice: { title: string; body?: string; sessionId?: string }) =>
      ipcRenderer.send(IPC.windowFlashAttention, notice),
    onFocusSession: (cb) => subscribe<string>(IPC.windowFocusSession, cb),
    onTrayMode: (cb) => subscribe<boolean>(IPC.windowTrayMode, cb),
    agentAttention: (sessionId: string, notice: { title: string; body?: string }) =>
      ipcRenderer.send(IPC.windowAgentAttention, sessionId, notice),
    onAgentAttention: (cb) =>
      subscribe<{ sessionId: string; notice: { title: string; body?: string } }>(
        IPC.windowAgentAttention,
        ({ sessionId, notice }) => cb(sessionId, notice)
      ),
    setCloseGuard: (hasUnsaved: boolean) => ipcRenderer.send(IPC.appCloseGuard, hasUnsaved)
  },
  localContext: (): Promise<HostContext> => ipcRenderer.invoke(IPC.localContext),
  platform: process.platform,

  // -------------------------------------------------------------------------
  // Foundation cluster additions (additive — see @shared/types)
  // -------------------------------------------------------------------------
  bridgeActivity: {
    on: (sessionId: string, cb: (entry: BridgeActivityEntry) => void): (() => void) =>
      subscribe<BridgeActivityEntry>(`${IPC.bridgeActivityEvent}:${sessionId}`, cb),
    list: (
      sessionId: string,
      opts?: { sinceMs?: number; limit?: number }
    ): Promise<BridgeActivityEntry[]> =>
      ipcRenderer.invoke(IPC.bridgeActivityList, sessionId, opts),
    clear: (sessionId: string): Promise<void> =>
      ipcRenderer.invoke(IPC.bridgeActivityClear, sessionId),
    export: (sessionId: string, targetPath?: string): Promise<number | null> =>
      ipcRenderer.invoke(IPC.bridgeActivityExport, sessionId, targetPath) as Promise<number | null>
  },
  settingsIo: {
    export: (): Promise<string | null> =>
      ipcRenderer.invoke(IPC.settingsIoExport) as Promise<string | null>,
    import: (): Promise<{
      ok: boolean
      error?: string
      counts?: { settings: boolean; snippets: number; workspaces: number; approvalRules: number }
    }> => ipcRenderer.invoke(IPC.settingsIoImport),
    /**
     * Push the live renderer settings snapshot to the main process so the
     * on-disk `userData/settings.json` stays in sync with localStorage.
     * Fire-and-forget; the main process logs and continues on write errors.
     */
    sync: (snapshot: import('@shared/types').SettingsSnapshot): void => {
      ipcRenderer.send(IPC.settingsSync, snapshot)
    },
    onImported: (
      cb: (snapshot: import('@shared/types').SettingsSnapshot | null) => void
    ): (() => void) =>
      subscribe<import('@shared/types').SettingsSnapshot | null>(IPC.settingsImported, cb)
  },
  approvalRules: {
    list: (sessionId?: string): Promise<ApprovalRule[]> =>
      ipcRenderer.invoke(IPC.approvalRules, { op: 'list', sessionId }),
    add: (rule: Omit<ApprovalRule, 'id' | 'createdAt'>): Promise<ApprovalRule[]> =>
      ipcRenderer.invoke(IPC.approvalRules, { op: 'add', rule }),
    remove: (id: string): Promise<ApprovalRule[]> =>
      ipcRenderer.invoke(IPC.approvalRules, { op: 'remove', id }),
    match: (sessionId: string, command: string): Promise<ApprovalRule | null> =>
      ipcRenderer.invoke(IPC.approvalRules, { op: 'match', sessionId, command })
  },
  knownHosts: {
    list: (): Promise<{ hostId: string; fingerprint: string }[]> =>
      ipcRenderer.invoke(IPC.knownHostsList),
    remove: (hostId: string): Promise<void> => ipcRenderer.invoke(IPC.knownHostsRemove, hostId)
  },
  quickConnect: {
    list: (): Promise<import('@shared/types').QuickConnectEntry[]> =>
      ipcRenderer.invoke(IPC.quickConnectList) as Promise<
        import('@shared/types').QuickConnectEntry[]
      >,
    record: (host: string, port: number, username: string): Promise<void> =>
      ipcRenderer.invoke(IPC.quickConnectRecord, host, port, username)
  },
  portForward: {
    list: (sessionId?: string): Promise<PortForward[]> =>
      ipcRenderer.invoke(IPC.portForwardList, sessionId),
    // Works for both local `-L` and dynamic `-D` SOCKS forwards.
    add: (req: Omit<PortForward, 'id' | 'createdAt' | 'bytes'>): Promise<PortForward> =>
      ipcRenderer.invoke(IPC.portForwardAdd, req) as Promise<PortForward>,
    remove: (id: string): Promise<void> => ipcRenderer.invoke(IPC.portForwardRemove, id)
  },

  // -------------------------------------------------------------------------
  // Git awareness + Warp-style panel: read-side (status/diff/branches/
  // remotes/log/stash/tags/blame/show/fullDiff/contributors/fileAt) and
  // write-side (checkout, branch create/delete/rename, fetch/pull/push,
  // stash apply/drop/pop, commit, stage/unstage/discard, tag create/delete,
  // remote add/remove, merge). All ops are sessionId-aware so they work
  // locally or on an existing SSH connection's exec channel.
  // -------------------------------------------------------------------------
  git: {
    status: (target: { sessionId?: string; path: string }): Promise<GitStatus> =>
      ipcRenderer.invoke(IPC.gitStatus, target),
    diff: (target: { sessionId?: string; path: string; file: string }): Promise<string> =>
      ipcRenderer.invoke(IPC.gitDiff, target),
    /**
     * Subscribe to live status updates for `path`. The main process polls the
     * underlying source every 5s and only pushes when the snapshot changed.
     * Returns an unsubscribe; calling it is safe before the first event.
     */
    onChange: (
      target: { sessionId?: string; path: string },
      cb: (status: GitStatus) => void
    ): (() => void) => {
      const key = target.sessionId ? `r:${target.sessionId}:${target.path}` : `l:${target.path}`
      const channel = `${IPC.gitOnChange}:${key}`
      const off = subscribe<GitStatus>(channel, cb)
      return () => {
        off()
        ipcRenderer.send(IPC.gitOnChangeRemove, target)
      }
    },
    /**
     * Start polling for `path`. Call once when the file tree starts showing
     * the directory; pair with the unsubscribe returned by `onChange`.
     */
    watch: (target: { sessionId?: string; path: string }): void => {
      ipcRenderer.send(IPC.gitOnChangeAdd, target)
    },
    setWatchPaused: (target: { sessionId?: string; path: string }, paused: boolean): void => {
      ipcRenderer.send(IPC.gitOnChangeSetPaused, target, paused)
    },

    // Read-side additions
    branches: (target: { sessionId?: string; path: string }): Promise<GitBranches> =>
      ipcRenderer.invoke(IPC.gitBranches, target),
    remotes: (target: { sessionId?: string; path: string }): Promise<GitRemote[]> =>
      ipcRenderer.invoke(IPC.gitRemotes, target),
    log: (target: {
      sessionId?: string
      path: string
      maxCount?: number
      ref?: string
      file?: string
    }): Promise<GitLogEntry[]> => ipcRenderer.invoke(IPC.gitLog, target),
    stash: (target: { sessionId?: string; path: string }): Promise<GitStashEntry[]> =>
      ipcRenderer.invoke(IPC.gitStash, target),
    tags: (target: { sessionId?: string; path: string }): Promise<GitTag[]> =>
      ipcRenderer.invoke(IPC.gitTags, target),
    fileAt: (target: {
      sessionId?: string
      path: string
      file: string
      ref?: string
    }): Promise<string> => ipcRenderer.invoke(IPC.gitFileAt, target),
    blame: (target: { sessionId?: string; path: string; file: string }): Promise<GitBlameLine[]> =>
      ipcRenderer.invoke(IPC.gitBlame, target),
    show: (target: {
      sessionId?: string
      path: string
      sha: string
    }): Promise<GitShowResult | null | undefined> => ipcRenderer.invoke(IPC.gitShow, target),
    fullDiff: (target: {
      sessionId?: string
      path: string
      file?: string
      staged?: boolean
    }): Promise<string> => ipcRenderer.invoke(IPC.gitFullDiff, target),
    contributors: (target: {
      sessionId?: string
      path: string
      maxCount?: number
    }): Promise<GitContributor[]> => ipcRenderer.invoke(IPC.gitContributors, target),

    // Write-side mutations
    checkout: (target: {
      sessionId?: string
      path: string
      target: string
      create?: boolean
      force?: boolean
    }): Promise<GitCommandResult> => ipcRenderer.invoke(IPC.gitCheckout, target),
    createBranch: (target: {
      sessionId?: string
      path: string
      name: string
      from?: string
      track?: boolean
      force?: boolean
    }): Promise<GitCommandResult> => ipcRenderer.invoke(IPC.gitCreateBranch, target),
    deleteBranch: (target: {
      sessionId?: string
      path: string
      names: string[]
      force?: boolean
    }): Promise<GitCommandResult> => ipcRenderer.invoke(IPC.gitDeleteBranch, target),
    renameBranch: (target: {
      sessionId?: string
      path: string
      oldName?: string
      newName: string
      force?: boolean
    }): Promise<GitCommandResult> => ipcRenderer.invoke(IPC.gitRenameBranch, target),
    fetch: (target: {
      sessionId?: string
      path: string
      remote?: string
      prune?: boolean
    }): Promise<GitCommandResult> => ipcRenderer.invoke(IPC.gitFetch, target),
    pull: (target: {
      sessionId?: string
      path: string
      remote?: string
      branch?: string
      rebase?: boolean
    }): Promise<GitCommandResult> => ipcRenderer.invoke(IPC.gitPull, target),
    push: (target: {
      sessionId?: string
      path: string
      remote?: string
      branch?: string
      setUpstream?: boolean
      force?: boolean
    }): Promise<GitCommandResult> => ipcRenderer.invoke(IPC.gitPush, target),
    stashApply: (target: {
      sessionId?: string
      path: string
      ref?: string
    }): Promise<GitCommandResult> => ipcRenderer.invoke(IPC.gitStashApply, target),
    stashDrop: (target: {
      sessionId?: string
      path: string
      ref?: string
    }): Promise<GitCommandResult> => ipcRenderer.invoke(IPC.gitStashDrop, target),
    stashPop: (target: {
      sessionId?: string
      path: string
      ref?: string
    }): Promise<GitCommandResult> => ipcRenderer.invoke(IPC.gitStashPop, target),
    commit: (target: {
      sessionId?: string
      path: string
      message: string
      files?: string[]
      amend?: boolean
      signOff?: boolean
    }): Promise<GitCommandResult> => ipcRenderer.invoke(IPC.gitCommit, target),
    stage: (target: {
      sessionId?: string
      path: string
      files: string[]
    }): Promise<GitCommandResult> => ipcRenderer.invoke(IPC.gitStage, target),
    unstage: (target: {
      sessionId?: string
      path: string
      files: string[]
    }): Promise<GitCommandResult> => ipcRenderer.invoke(IPC.gitUnstage, target),
    discard: (target: {
      sessionId?: string
      path: string
      files: string[]
    }): Promise<GitCommandResult> => ipcRenderer.invoke(IPC.gitDiscard, target),
    tagCreate: (target: {
      sessionId?: string
      path: string
      name: string
      ref?: string
      message?: string
      force?: boolean
    }): Promise<GitCommandResult> => ipcRenderer.invoke(IPC.gitTagCreate, target),
    tagDelete: (target: {
      sessionId?: string
      path: string
      names: string[]
    }): Promise<GitCommandResult> => ipcRenderer.invoke(IPC.gitTagDelete, target),
    addRemote: (target: {
      sessionId?: string
      path: string
      name: string
      url: string
    }): Promise<GitCommandResult> => ipcRenderer.invoke(IPC.gitAddRemote, target),
    removeRemote: (target: {
      sessionId?: string
      path: string
      name: string
    }): Promise<GitCommandResult> => ipcRenderer.invoke(IPC.gitRemoveRemote, target),
    merge: (target: {
      sessionId?: string
      path: string
      target: string
      noFastForward?: boolean
      message?: string
    }): Promise<GitCommandResult> => ipcRenderer.invoke(IPC.gitMerge, target)
  },

  // -------------------------------------------------------------------------
  // Cluster D: persistent transfer queue + in-app browser enhancements
  // -------------------------------------------------------------------------
  transfers: {
    list: (): Promise<TransferListResult> => ipcRenderer.invoke(IPC.transfersList),
    enqueueUpload: (opts: {
      sessionId: string
      localPath: string
      remotePath: string
      connectionId?: string
    }) => ipcRenderer.invoke(IPC.transfersEnqueueUpload, opts) as Promise<TransferItemV2>,
    enqueueDownload: (opts: {
      sessionId: string
      localPath: string
      remotePath: string
      connectionId?: string
    }) => ipcRenderer.invoke(IPC.transfersEnqueueDownload, opts) as Promise<TransferItemV2>,
    cancel: (id: string): Promise<void> => ipcRenderer.invoke(IPC.transfersCancel, id),
    retry: (id: string): Promise<TransferItemV2 | null> =>
      ipcRenderer.invoke(IPC.transfersRetry, id) as Promise<TransferItemV2 | null>,
    resume: (id: string): Promise<TransferItemV2 | null> =>
      ipcRenderer.invoke(IPC.transfersResume, id) as Promise<TransferItemV2 | null>,
    clearFinished: (): Promise<TransferListResult> =>
      ipcRenderer.invoke(IPC.transfersClearFinished) as Promise<TransferListResult>,
    onProgress: (id: string, cb: (e: TransferEvent) => void): (() => void) =>
      subscribe<TransferEvent>(`${IPC.transfersEvent}:${id}`, cb),
    onStatus: (cb: (items: TransferListResult) => void): (() => void) => {
      // Broadcasts may carry the fresh snapshot as payload (preferred — no
      // extra round trip); older senders fire the channel bare, in which case
      // we fetch the list ourselves. A monotonic request counter guards the
      // initial-snapshot race: a broadcast-triggered fetch that resolves
      // after a newer one must not overwrite fresher state.
      let seq = 0
      const fetchSnapshot = () => {
        const n = ++seq
        ipcRenderer
          .invoke(IPC.transfersList)
          .then((items) => {
            if (n === seq) cb(items)
          })
          .catch(() => undefined)
      }
      const off = subscribe<TransferListResult | undefined>(IPC.transfersStatus, (payload) => {
        if (payload) {
          seq++
          cb(payload)
        } else {
          fetchSnapshot()
        }
      })
      fetchSnapshot()
      return off
    }
  },
  browserDownloads: {
    list: (): Promise<BrowserDownloadItem[]> =>
      ipcRenderer.invoke(IPC.browserDownloadsList) as Promise<BrowserDownloadItem[]>,
    cancel: (id: string): Promise<void> => ipcRenderer.invoke(IPC.browserDownloadsCancel, id),
    onUpdate: (cb: (items: BrowserDownloadItem[]) => void): (() => void) => {
      const off = subscribe<BrowserDownloadItem[]>(IPC.browserDownloadsEvent, cb)
      ipcRenderer
        .invoke(IPC.browserDownloadsList)
        .then(cb)
        .catch(() => undefined)
      return off
    }
  },
  browserZoom: {
    get: (origin: string): Promise<number> => ipcRenderer.invoke(IPC.browserZoomGet, origin),
    set: (origin: string, level: number): Promise<void> =>
      ipcRenderer.invoke(IPC.browserZoomSet, origin, level) as Promise<void>,
    reset: (): Promise<void> => ipcRenderer.invoke(IPC.browserZoomReset)
  },
  openBrowserDevtools: (webContentsId: number): Promise<void> =>
    ipcRenderer.invoke(IPC.browserDevtoolsOpen, webContentsId),
  setBrowserMuted: (webContentsId: number, muted: boolean): Promise<void> =>
    ipcRenderer.invoke(IPC.browserMute, webContentsId, muted),
  openExternal: (url: string): Promise<void> => ipcRenderer.invoke(IPC.browserOpenExternal, url)
}

contextBridge.exposeInMainWorld('devterm', api)
