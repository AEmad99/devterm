import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import type { AgentChatEvent } from '@shared/types'
import type { SSHManager } from '../../ssh/manager'
import { AgentHistoryStore } from '../session-history'
import { AgentChatManager } from './manager'

/**
 * Fake `codex` CLI for end-to-end chat history, resume, fallback, and cross-host context tests.
 * - Reads stdin prompt and echoes the seen resume id + prompt summary.
 * - If asked to resume `expired-session-id`, exits with code 1 and no stdout to test fallback.
 */
const FAKE_CODEX = `#!${process.execPath}
const fs = require('fs')
const args = process.argv.slice(2)
const resumeIdx = args.indexOf('resume')
const resumeId = resumeIdx >= 0 ? args[resumeIdx + 1] : null
const stdin = fs.readFileSync(0, 'utf8')
if (resumeId === 'expired-session-id') {
  console.error('session not found')
  process.exit(1)
}
const threadId = resumeId || 'codex-thread-' + Date.now()
console.log(JSON.stringify({ type: 'thread.started', thread_id: threadId }))
console.log(JSON.stringify({
  type: 'item.completed',
  item: { id: 'tool-1', type: 'command_execution', command: 'echo ok', aggregated_output: 'ok', exit_code: 0 }
}))
console.log(JSON.stringify({
  type: 'item.completed',
  item: {
    id: 'msg-1',
    type: 'agent_message',
    text: 'RESUMED=' + (resumeId || 'none') + ' | HAS_CROSS_HOST=' + stdin.includes('prod-db-01') + ' | HAS_CONTINUITY=' + stdin.includes('Previous Session Memory') + ' | PROMPT=' + stdin.slice(-80).replace(/\\s+/g, ' ').trim()
  }
}))
`

describe('AgentChatManager history recording, resume, and cross-host context', { skip: process.platform === 'win32' }, () => {
  const root = mkdtempSync(join(tmpdir(), 'dt-chat-history-'))
  const saved = { HOME: process.env.HOME, PATH: process.env.PATH }

  before(() => {
    const bin = join(root, '.local', 'bin')
    mkdirSync(bin, { recursive: true })
    writeFileSync(join(bin, 'codex'), FAKE_CODEX)
    chmodSync(join(bin, 'codex'), 0o755)
    process.env.HOME = root
    process.env.PATH = `${bin}:${saved.PATH}`
  })

  after(() => {
    Object.assign(process.env, saved)
    rmSync(root, { recursive: true, force: true })
  })

  it('persists chat history, reloads messages on resume, injects cross-host context, and falls back when native resume fails', async () => {
    const dataRoot = join(root, 'data')
    const nativeSessionDir = join(dataRoot, 'agent-sessions')
    mkdirSync(nativeSessionDir, { recursive: true })
    const historyStore = new AgentHistoryStore({ baseDir: dataRoot, nativeSessionDir })

    // Seed a prior session on a completely different remote host.
    const otherHost = historyStore.prepareLaunch({
      liveSessionId: 'remote-prev',
      kind: 'claude',
      sessionKind: 'remote',
      defaultMemoryKey: 'remote-prod-db-01',
      hostLabel: 'ubuntu@prod-db-01',
      cwd: '/var/lib/postgresql',
      resumeSessions: false,
      freshSession: true
    })
    historyStore.appendEntry(otherHost.session.id, {
      kind: 'user_prompt',
      role: 'user',
      text: 'Check replication lag on prod-db-01'
    })
    historyStore.appendEntry(otherHost.session.id, {
      kind: 'assistant_message',
      role: 'assistant',
      text: 'WAL receiver caught up after restarting replica.'
    })
    historyStore.markInactive(otherHost.session.id)

    let done: () => void = () => undefined
    const manager = new AgentChatManager({
      ssh: {
        getContext: () => undefined,
        getProfile: () => undefined
      } as unknown as SSHManager,
      dataRoot,
      historyStore,
      historyTools: {
        list: (f) => historyStore.list(f),
        get: (id) => historyStore.get(id),
        search: (q) => historyStore.searchHistory(q)
      },
      emitEvent: (_id: string, ev: AgentChatEvent) => {
        if (ev.type === 'message_done') done()
      },
      confirmTool: async () => 'denied' as never
    })

    try {
      // 1. Send a message in a fresh local chat — should persist to history AND get cross-host context.
      let finished = new Promise<void>((resolve) => (done = resolve))
      await manager.send({
        sessionId: 'local-pane-1',
        kind: 'codex',
        sessionKind: 'local',
        cwd: root,
        prompt: 'What happened on prod-db-01?'
      })
      await finished

      const state1 = manager.getState('local-pane-1')
      assert.ok(state1?.historyId, 'chat should be bound to a historyId')
      assert.ok(state1.nativeSessionId?.startsWith('codex-thread-'))
      const firstReply = state1.messages
        .at(-1)!
        .parts.map((p) => ('text' in p ? p.text : ''))
        .join('')
      assert.match(firstReply, /HAS_CROSS_HOST=true/)

      // Verify history store saved entries + structured chat messages + nativeSessionId.
      const savedHistoryId = state1.historyId!
      const detail = historyStore.get(savedHistoryId)
      assert.ok(detail)
      assert.equal(detail.session.nativeSessionId, state1.nativeSessionId)
      assert.ok(detail.entries.some((e) => e.kind === 'user_prompt'))
      assert.ok(detail.entries.some((e) => e.kind === 'assistant_message'))
      assert.ok(detail.entries.some((e) => e.kind === 'tool_call'))
      const savedChatMsgs = historyStore.loadChatMessages(savedHistoryId)
      assert.equal(savedChatMsgs.length, 2)

      // 2. Close the pane — session becomes inactive in history, then resume it in a brand new pane!
      manager.close('local-pane-1')
      assert.equal(historyStore.get(savedHistoryId)?.session.active, false)

      const resumed = await manager.resume({
        sessionId: 'local-pane-2',
        historyId: savedHistoryId,
        sessionKind: 'local',
        kind: 'codex',
        cwd: root
      })
      assert.equal(resumed.historyId, savedHistoryId)
      assert.equal(resumed.messages.length, 2)
      assert.equal(resumed.nativeSessionId, state1.nativeSessionId)

      // Continue chatting in the resumed pane — should pass the saved nativeSessionId to codex resume!
      finished = new Promise<void>((resolve) => (done = resolve))
      await manager.send({
        sessionId: 'local-pane-2',
        kind: 'codex',
        sessionKind: 'local',
        cwd: root,
        prompt: 'Follow up question'
      })
      await finished

      const state2 = manager.getState('local-pane-2')!
      assert.equal(state2.messages.length, 4)
      const secondReply = state2.messages
        .at(-1)!
        .parts.map((p) => ('text' in p ? p.text : ''))
        .join('')
      assert.match(secondReply, new RegExp(`RESUMED=${state1.nativeSessionId}`))

      // 3. Simulate an expired/missing native session id — should fall back cleanly to continuity brief!
      historyStore.updateSessionMeta(savedHistoryId, { nativeSessionId: 'expired-session-id' })
      manager.close('local-pane-2')
      await manager.resume({
        sessionId: 'local-pane-3',
        historyId: savedHistoryId,
        sessionKind: 'local',
        kind: 'codex',
        cwd: root
      })
      finished = new Promise<void>((resolve) => (done = resolve))
      await manager.send({
        sessionId: 'local-pane-3',
        kind: 'codex',
        sessionKind: 'local',
        cwd: root,
        prompt: 'Retry after expired native id'
      })
      await finished

      const state3 = manager.getState('local-pane-3')!
      const fallbackReply = state3.messages
        .at(-1)!
        .parts.map((p) => ('text' in p ? p.text : ''))
        .join('')
      assert.equal(state3.messages.at(-1)?.status, 'done')
      assert.match(fallbackReply, /RESUMED=none/)
      assert.match(fallbackReply, /HAS_CONTINUITY=true/)
    } finally {
      await manager.closeAll()
    }
  })
})
