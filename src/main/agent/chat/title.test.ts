import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { quickTitle } from '@shared/chat-title'
import type { AgentKind } from '@shared/types'
import type { SSHManager } from '../../ssh/manager'
import { AgentChatManager } from './manager'
import { buildTitlePrompt, parseTitle, titleArgs } from './title'

const PROMPT =
  'for some reason when i close a vm from the esxi it gives an alert that it shutdown unexpectedly. i want to fix this'

describe('chat titles', () => {
  it('makes a short title from the prompt', () => {
    assert.equal(quickTitle(PROMPT), 'When i close a vm from the esxi it gives an…')
    assert.equal(quickTitle('can you please fix the login page?'), 'Fix the login page')
    assert.equal(quickTitle('/review the auth module'), 'Review the auth module')
    assert.equal(quickTitle('edit src/a.ts to export b'), 'Edit src/a.ts to export b')
    assert.equal(quickTitle('hello'), 'Hello')
    assert.equal(quickTitle(''), 'Attached image')
    assert.equal(quickTitle('```\nls\n```'), 'Code snippet')
  })

  it('reads the title out of a reply and rejects anything else', () => {
    assert.equal(parseTitle('Sure.\n<title>ESXi shutdown alerts</title>'), 'ESXi shutdown alerts')
    assert.equal(parseTitle('"ESXi shutdown alerts."'), 'ESXi shutdown alerts')
    assert.equal(parseTitle('<title></title>'), null)
    assert.equal(parseTitle('I looked into it.\nHere is what I found.'), null)
    assert.equal(parseTitle('x'.repeat(200)), null)
  })

  it('limits the context and turns tools off', () => {
    assert.ok(buildTitlePrompt(['a'.repeat(50_000)]).length < 9_000)
    assert.ok(titleArgs('claude')?.includes('--tools='))
    assert.ok(titleArgs('codex', { bridged: true })?.includes('read-only'))
    const pi = titleArgs('pi', { launchArgs: ['--model', 'a/b', '--skill', 'x'] })
    assert.ok(pi?.includes('--no-tools') && pi.includes('a/b') && !pi.includes('--skill'))
    assert.equal(titleArgs('cursor'), null)
  })
})

/** Answers title requests per TITLE_MODE, and everything else with "done". */
const FAKE_CLI = `#!${process.execPath}
const { appendFileSync } = require('fs')
const mode = process.env.TITLE_MODE
const out = (o) => console.log(JSON.stringify(o))
if (process.argv.includes('acp')) {
  let buf = ''
  if (process.env.OPENCODE_PERMISSION) appendFileSync(process.env.TITLE_LOG, process.env.OPENCODE_PERMISSION + '\\n')
  process.stdin.on('data', (d) => {
    buf += d
    for (let i; (i = buf.indexOf('\\n')) >= 0; ) {
      const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1)
      const update = (u) => out({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's', update: u } })
      if (m.method === 'session/new') out({ jsonrpc: '2.0', id: m.id, result: { sessionId: 's' } })
      else if (m.method === 'session/prompt') {
        const naming = m.params.prompt[0].text.startsWith('Write a title')
        if (naming) appendFileSync(process.env.TITLE_LOG, 'ask\\n')
        if (naming && mode === 'tool') {
          update({ sessionUpdate: 'tool_call', toolCallId: 't', title: 'rm', status: 'in_progress' })
          setTimeout(() => appendFileSync(process.env.TITLE_LOG, 'survived\\n'), 2500)
          continue
        }
        const text = !naming ? 'done' : mode === 'vague' ? '<title></title>' : '<title>ESXi shutdown alerts</title>'
        update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })
        setTimeout(() => out({ jsonrpc: '2.0', id: m.id, result: { stopReason: 'end_turn' } }), naming ? 0 : 300)
      } else if (m.id) out({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: 1 } })
    }
  })
} else {
  const naming = process.argv.includes('--tools=')
  process.stdin.resume()
  process.stdin.on('end', () => {
    out({ type: 'assistant', message: { content: [{ type: 'text', text: naming ? '<title>ESXi shutdown alerts</title>' : 'done' }] } })
  })
}
`

describe('chat title generation', { skip: process.platform === 'win32' }, () => {
  const root = mkdtempSync(join(tmpdir(), 'dt-title-'))
  const saved = { HOME: process.env.HOME, PATH: process.env.PATH }
  const log = join(root, 'log')

  before(() => {
    const bin = join(root, '.local', 'bin')
    mkdirSync(bin, { recursive: true })
    for (const name of ['claude', 'kimi', 'opencode', 'cursor-agent']) {
      writeFileSync(join(bin, name), FAKE_CLI)
      chmodSync(join(bin, name), 0o755)
    }
    Object.assign(process.env, { HOME: root, PATH: `${bin}:${saved.PATH}`, TITLE_LOG: log })
  })
  after(() => {
    Object.assign(process.env, saved)
    delete process.env.TITLE_LOG
    delete process.env.TITLE_MODE
    rmSync(root, { recursive: true, force: true })
  })

  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
  async function chat(kind: AgentKind, mode: string, prompts: string[], settle = 600) {
    process.env.TITLE_MODE = mode
    writeFileSync(log, '')
    const recorded: string[] = []
    let done: () => void = () => undefined
    const manager = new AgentChatManager({
      ssh: { getContext: () => undefined } as unknown as SSHManager,
      dataRoot: join(root, `data-${kind}-${mode}`),
      emitEvent: (_id, ev) => {
        if (ev.type === 'message_done') done()
      },
      confirmTool: async () => 'denied' as never,
      recordTitle: (_id, title) => recorded.push(title)
    })
    try {
      let first: string | undefined
      for (const prompt of prompts) {
        const finished = new Promise<void>((resolve) => (done = resolve))
        const state = await manager.send({
          sessionId: 's',
          kind,
          sessionKind: 'local',
          cwd: root,
          prompt
        })
        first ??= state.title
        await finished
        await sleep(settle)
      }
      const state = manager.getState('s')!
      const { readFileSync } = await import('node:fs')
      const asked = readFileSync(log, 'utf8')
      manager.clear('s')
      return { first, state, recorded, asked, cleared: manager.getState('s')!.title }
    } finally {
      await manager.closeAll()
    }
  }

  for (const kind of ['kimi', 'claude'] as AgentKind[]) {
    it(`${kind}: replaces the quick title and keeps the chat clean`, async () => {
      const r = await chat(kind, 'ok', [PROMPT])
      assert.equal(r.first, quickTitle(PROMPT))
      assert.equal(r.state.title, 'ESXi shutdown alerts')
      assert.deepEqual(r.recorded, ['ESXi shutdown alerts'])
      assert.equal(r.state.messages.length, 2)
      assert.deepEqual(r.state.messages[1].parts, [{ type: 'text', text: 'done' }])
      assert.equal(r.cleared, undefined)
    })
  }

  it('asks again on the next message while the subject is unknown', async () => {
    const r = await chat('kimi', 'vague', ['hi', 'still there?'])
    assert.equal(r.state.title, 'Hi')
    assert.equal(r.asked, 'ask\nask\n')
  })

  it('denies tools to the OpenCode naming run but not to the chat', async () => {
    const r = await chat('opencode', 'ok', [PROMPT])
    assert.equal(r.asked, '{"*":"allow"}\n{"*":"deny"}\nask\n')
    assert.equal(r.state.title, 'ESXi shutdown alerts')
  })

  it('keeps the quick title for local Cursor, which cannot refuse tools', async () => {
    const r = await chat('cursor', 'ok', [PROMPT])
    assert.equal(r.asked, '')
    assert.equal(r.state.title, quickTitle(PROMPT))
  })

  it('ends a naming run that tries to use a tool', async () => {
    const r = await chat('kimi', 'tool', [PROMPT], 3000)
    assert.equal(r.state.title, quickTitle(PROMPT))
    assert.equal(r.asked, 'ask\n')
  })
})
