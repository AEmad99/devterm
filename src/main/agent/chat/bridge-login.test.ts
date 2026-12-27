import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import type { AgentChatEvent, AgentKind } from '@shared/types'
import type { SSHManager } from '../../ssh/manager'
import { AgentChatManager } from './manager'

/**
 * Stands in for the real CLIs: reads the MCP config DevTerm wrote, logs in to
 * the bridge with it, and replies with the HTTP status. It has no `acp` mode,
 * so Kimi goes through the stream-json fallback.
 */
const FAKE_CLI = `#!${process.execPath}
const fs = require('fs')
if (process.argv.includes('acp')) process.exit(2)
const codex = process.argv[1].endsWith('codex')
const file = codex ? process.env.CODEX_HOME + '/config.toml' : process.env.KIMI_CODE_HOME + '/mcp.json'
const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
const url = /http:[^"]+/.exec(text)?.[0]
const auth = /Bearer [0-9a-f]+/.exec(text)?.[0] ?? ''
const say = (t) => console.log(JSON.stringify(codex
  ? { type: 'item.completed', item: { id: 'i', type: 'agent_message', text: t } }
  : { role: 'assistant', content: t }))
if (!url) say('status none')
else fetch(url, {
  method: 'POST',
  headers: { authorization: auth, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {
    protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } } })
}).then((r) => { say('status ' + r.status); process.exitCode = 0; setTimeout(() => process.exit(0), 50) })
`

describe('bridge login across chat messages', { skip: process.platform === 'win32' }, () => {
  const root = mkdtempSync(join(tmpdir(), 'dt-bridge-login-'))
  const saved = { HOME: process.env.HOME, PATH: process.env.PATH }

  before(() => {
    const bin = join(root, '.local', 'bin')
    mkdirSync(bin, { recursive: true })
    for (const name of ['codex', 'kimi']) {
      writeFileSync(join(bin, name), FAKE_CLI)
      chmodSync(join(bin, name), 0o755)
    }
    process.env.HOME = root
    process.env.PATH = `${bin}:${saved.PATH}`
  })
  after(() => {
    Object.assign(process.env, saved)
    rmSync(root, { recursive: true, force: true })
  })

  for (const kind of ['codex', 'kimi'] as AgentKind[]) {
    it(`${kind} can log in on every message`, async () => {
      let done: () => void = () => undefined
      const manager = new AgentChatManager({
        ssh: { getContext: () => undefined } as unknown as SSHManager,
        dataRoot: join(root, 'data'),
        emitEvent: (_id: string, ev: AgentChatEvent) => {
          if (ev.type === 'message_done') done()
        },
        confirmTool: async () => 'denied' as never
      })
      try {
        const replies: string[] = []
        for (const prompt of ['one', 'two', 'three']) {
          const finished = new Promise<void>((resolve) => (done = resolve))
          await manager.send({
            sessionId: 's',
            kind,
            sessionKind: 'local',
            cwd: root,
            prompt
          })
          await finished
          const last = manager.getState('s')!.messages.at(-1)!
          replies.push(
            last.parts.map((p) => ('text' in p ? p.text : 'message' in p ? p.message : '')).join('')
          )
        }
        assert.deepEqual(replies, ['status 200', 'status 200', 'status 200'])
      } finally {
        await manager.closeAll()
      }
    })
  }
})
