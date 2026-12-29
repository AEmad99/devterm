import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { registerTools } from './tools'
import { Policy } from './policy'
import { LocalHostBackend } from '../agent/host-backend'
import { AgentHistoryStore } from '../agent/session-history'

async function withHistoryClient(
  opts: {
    hostTools: boolean
    store: AgentHistoryStore
    policy?: Policy
  },
  fn: (client: Client) => Promise<void>
) {
  const server = new McpServer({ name: 'devterm-history-test', version: '0.0.0' })
  registerTools(server, {
    sessionId: 's1',
    host: new LocalHostBackend(),
    getContext: () => ({ kind: 'local', os: 'linux', hostname: 'workstation', detail: '' }),
    hostDown: () => false,
    airGapped: false,
    policy: opts.policy ?? new Policy('full'),
    confirm: async () => 'approved',
    hostTools: opts.hostTools,
    browser: { enabled: false, service: {} as never },
    history: {
      list: (filter) => opts.store.list(filter),
      get: (id) => opts.store.get(id),
      search: (q) => opts.store.searchHistory(q)
    }
  })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await server.connect(serverTransport)
  const client = new Client({ name: 'devterm-test-client', version: '0.0.0' })
  await client.connect(clientTransport)
  try {
    await fn(client)
  } finally {
    await client.close()
    await server.close()
  }
}

function makeStore() {
  const root = mkdtempSync(join(tmpdir(), 'devterm-mcp-history-'))
  const baseDir = join(root, 'userData')
  const nativeSessionDir = join(baseDir, 'agent-sessions')
  mkdirSync(nativeSessionDir, { recursive: true })
  const store = new AgentHistoryStore({ baseDir, nativeSessionDir })

  const prod = store.prepareLaunch({
    liveSessionId: 'ssh-prod',
    kind: 'claude',
    sessionKind: 'remote',
    defaultMemoryKey: 'remote-prod-db',
    hostLabel: 'ubuntu@prod-db',
    cwd: '/etc/postgresql',
    resumeSessions: false,
    freshSession: true
  })
  store.appendEntry(prod.session.id, {
    kind: 'user_prompt',
    role: 'user',
    text: 'Check why postgres max_connections hit limit'
  })
  store.appendEntry(prod.session.id, {
    kind: 'assistant_message',
    role: 'assistant',
    text: 'Raised max_connections to 300 and tuned pgbouncer pool_mode=transaction.'
  })
  store.markInactive(prod.session.id)

  const local = store.prepareLaunch({
    liveSessionId: 'local-1',
    kind: 'devterm',
    sessionKind: 'local',
    defaultMemoryKey: 'local-app',
    hostLabel: 'local',
    cwd: '/workspace/api',
    resumeSessions: false,
    freshSession: true
  })
  store.appendEntry(local.session.id, {
    kind: 'user_prompt',
    role: 'user',
    text: 'Update API database pool size'
  })
  store.appendEntry(local.session.id, {
    kind: 'tool_call',
    role: 'tool',
    tool: 'edit',
    ok: true,
    text: 'src/db.ts pool=25'
  })
  store.markInactive(local.session.id)

  return {
    store,
    prodId: prod.session.id,
    localId: local.session.id,
    cleanup: () => rmSync(root, { recursive: true, force: true })
  }
}

function firstText(result: Awaited<ReturnType<Client['callTool']>>): string {
  const content = (result as { content?: Array<{ type: string; text?: string }> }).content ?? []
  return content.find((c) => c.type === 'text')?.text ?? ''
}

describe('cross-host history MCP tools', () => {
  it('registers list_agent_sessions, search_agent_history, and read_agent_session on both local and remote bridges', async () => {
    const env = makeStore()
    try {
      for (const hostTools of [false, true]) {
        await withHistoryClient({ hostTools, store: env.store }, async (client) => {
          const { tools } = await client.listTools()
          const names = tools.map((t) => t.name)
          assert.ok(names.includes('list_agent_sessions'))
          assert.ok(names.includes('search_agent_history'))
          assert.ok(names.includes('read_agent_session'))
        })
      }
    } finally {
      env.cleanup()
    }
  })

  it('lists, searches, and reads previous sessions across all hosts', async () => {
    const env = makeStore()
    try {
      await withHistoryClient({ hostTools: false, store: env.store }, async (client) => {
        const listed = await client.callTool({ name: 'list_agent_sessions', arguments: {} })
        const listJson = JSON.parse(firstText(listed)) as Array<{ id: string; host: string }>
        assert.equal(listJson.length, 2)
        assert.ok(listJson.some((s) => s.host === 'ubuntu@prod-db'))
        assert.ok(listJson.some((s) => s.host === 'local'))

        const filtered = await client.callTool({
          name: 'list_agent_sessions',
          arguments: { host: 'prod-db' }
        })
        const filteredJson = JSON.parse(firstText(filtered)) as Array<{ id: string }>
        assert.equal(filteredJson.length, 1)
        assert.equal(filteredJson[0].id, env.prodId)

        const searched = await client.callTool({
          name: 'search_agent_history',
          arguments: { query: 'pgbouncer transaction' }
        })
        const searchJson = JSON.parse(firstText(searched)) as Array<{
          sessionId: string
          host: string
          excerpt: string
        }>
        assert.equal(searchJson.length, 1)
        assert.equal(searchJson[0].sessionId, env.prodId)
        assert.equal(searchJson[0].host, 'ubuntu@prod-db')
        assert.match(searchJson[0].excerpt, /pgbouncer/i)

        const read = await client.callTool({
          name: 'read_agent_session',
          arguments: { session_id: env.prodId, filter: 'messages' }
        })
        const readJson = JSON.parse(firstText(read)) as {
          session: { host: string }
          entries: Array<{ kind: string; text: string }>
        }
        assert.equal(readJson.session.host, 'ubuntu@prod-db')
        assert.equal(readJson.entries.length, 2)
        assert.match(readJson.entries[1].text, /max_connections to 300/)
      })
    } finally {
      env.cleanup()
    }
  })

  it('respects policy approval-rule denials on history tools', async () => {
    const env = makeStore()
    try {
      const denyPolicy = new Policy('full', async () => ({ outcome: 'deny' }))
      await withHistoryClient(
        { hostTools: true, store: env.store, policy: denyPolicy },
        async (client) => {
          const res = await client.callTool({ name: 'list_agent_sessions', arguments: {} })
          assert.equal((res as { isError?: boolean }).isError, true)
          assert.match(firstText(res), /denied by approval rule/i)
        }
      )
    } finally {
      env.cleanup()
    }
  })
})
