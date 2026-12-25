import { ipcMain, BrowserWindow } from 'electron'
import {
  IPC,
  type SSHOpenShellOptions,
  type SSHProfile,
  type SSHStatus,
  type TmuxAttachRequest
} from '@shared/types'
import { SSHManager, type ReconnectPolicy } from '../ssh/manager'
import { makeCoalescer } from './coalesce'
import { globalSearchIndex } from '../search/index'
import { globalOutputRings, outputStreamKey } from '../terminal/output-ring'

export function registerSshIpc(getWindow: () => BrowserWindow | null): SSHManager {
  const send = (channel: string, ...args: unknown[]) => {
    const win = getWindow()
    if (win && !win.isDestroyed()) win.webContents.send(channel, ...args)
  }

  // Accumulate hibernated activity bytes per session and flush at most every 250ms.
  const ACTIVITY_THROTTLE_MS = 250
  const pendingActivity = new Map<string, { bytes: number; timer: NodeJS.Timeout }>()
  const clearActivity = (id: string) => {
    const entry = pendingActivity.get(id)
    if (!entry) return
    clearTimeout(entry.timer)
    pendingActivity.delete(id)
  }
  const pushActivity = (id: string, bytes: number) => {
    const existing = pendingActivity.get(id)
    if (existing) {
      existing.bytes += bytes
      return
    }
    const timer = setTimeout(() => {
      const entry = pendingActivity.get(id)
      pendingActivity.delete(id)
      if (entry && entry.bytes > 0) {
        send(`${IPC.terminalActivity}:${id}`, { bytes: entry.bytes })
      }
    }, ACTIVITY_THROTTLE_MS)
    timer.unref?.()
    pendingActivity.set(id, { bytes, timer })
  }

  const sendData = makeCoalescer((id, data) => {
    const outputKey = outputStreamKey('ssh', id)
    globalOutputRings.append(outputKey, data)
    // Feed live SSH shell output into the global search index. A push can
    // throw on a closed session (the index drops it); we never want a
    // search-index glitch to break the live SSH data path. Mirrors the PTY
    // path so remote output is searchable the same way local PTY output is.
    try {
      globalSearchIndex.pushLine(id, data)
    } catch {
      /* search index miss — keep streaming */
    }
    if (globalOutputRings.isForwarding(outputKey)) {
      clearActivity(id)
      send(`${IPC.sshData}:${id}`, data)
    } else {
      pushActivity(id, Buffer.byteLength(data, 'utf8'))
    }
  })
  const manager = new SSHManager({
    onData: (id, data) => sendData.push(id, data),
    onExit: (id) => {
      // Flush buffered shell output before the close event so the last bytes
      // can't arrive after the "connection closed" banner.
      sendData.flush(id)
      clearActivity(id)
      // Drop the session's lines from the global search index so a closed
      // remote session doesn't keep surfacing stale hits in the search
      // modal. The renderer's live xterm buffer is the only place the
      // recent output remains visible.
      globalSearchIndex.clearSession(id)
      send(`${IPC.sshExit}:${id}`)
    },
    onStatus: (id, status: SSHStatus) => send(`${IPC.sshStatus}:${id}`, status),
    onDispose: (id) => {
      sendData.flush(id)
      clearActivity(id)
      globalOutputRings.remove(outputStreamKey('ssh', id))
    }
  })

  ipcMain.handle(IPC.sshConnect, async (_e, profile: SSHProfile) => {
    const result = await manager.connect(profile)
    globalOutputRings.bindSession(result.sessionId, outputStreamKey('ssh', result.sessionId))
    return result
  })
  ipcMain.handle(
    IPC.sshOpenShell,
    (_e, id: string, cols: number, rows: number, options?: SSHOpenShellOptions) =>
      manager.openShell(id, cols, rows, options)
  )
  ipcMain.on(IPC.sshInput, (_e, id: string, data: string) => manager.input(id, data))
  ipcMain.on(IPC.sshResize, (_e, id: string, cols: number, rows: number) =>
    manager.resize(id, cols, rows)
  )
  ipcMain.on(IPC.sshDisconnect, (_e, id: string) => {
    sendData.flush(id)
    clearActivity(id)
    globalOutputRings.remove(outputStreamKey('ssh', id))
    manager.disconnect(id)
  })
  // Cancel an in-flight auto-reconnect loop; safe to call when nothing is scheduled.
  ipcMain.on(IPC.sshCancelReconnect, (_e, id: string) => manager.cancelReconnect(id))
  ipcMain.on(IPC.sshReconnect, (_e, id: string) => {
    if (typeof id === 'string' && id) manager.reconnect(id)
  })
  // Set/inspect the auto-reconnect policy. The renderer pushes its settings here
  // on boot and whenever the user edits them in the Settings modal.
  ipcMain.handle(IPC.sshGetReconnectPolicy, () => manager.getReconnectPolicy())
  ipcMain.handle(IPC.sshSetReconnectPolicy, (_e, patch: Partial<ReconnectPolicy>) => {
    manager.setReconnectPolicy(patch)
    return manager.getReconnectPolicy()
  })
  ipcMain.handle(IPC.sshListTmux, (_e, id: string, timeoutMs?: number) =>
    manager.listTmux(id, timeoutMs)
  )
  ipcMain.handle(IPC.sshAttachTmux, (_e, id: string, req: TmuxAttachRequest) =>
    manager.attachTmux(id, req ?? {})
  )
  ipcMain.handle(IPC.sshKillTmux, (_e, id: string, name: string) => manager.killTmux(id, name))

  return manager
}
