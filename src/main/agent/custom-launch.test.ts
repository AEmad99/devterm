import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import type { HostContext } from '@shared/types'
import { McpBridge } from '../mcp/server'
import { Policy } from '../mcp/policy'
import { AgentProfileStore, setAgentProfileStore } from './agent-profiles'
import { runsOnlyOnHost } from './agent-start'
import { buildCustomAgentMd } from './context'
import { prepareCustomLaunch } from './custom-launch'
import { LocalHostBackend } from './host-backend'

const context: HostContext = { kind: 'remote', os: 'linux', detail: '', hostname: 'node-1' }

function bridgeFor(host = new LocalHostBackend()) {
  return new McpBridge({
    sessionId: 's1',
    host,
    getContext: () => context,
    hostDown: () => false,
    airGapped: false,
    policy: new Policy('full'),
    getCwd: () => tmpdir(),
    confirm: async () => 'approved',
    hostTools: true
  })
}

test('an MCP client reaches the bridge through the config file and the command', async () => {
  const dataRoot = mkdtempSync(join(tmpdir(), "dt custom' "))
  const workspaceDir = mkdtempSync(join(tmpdir(), 'dt-ws-'))
  const bridge = bridgeFor()
  const info = await bridge.start()
  const spec = prepareCustomLaunch(
    '--mcp "{mcp-config}" --ext={mcp-command}',
    buildCustomAgentMd(context, false),
    info,
    { dataRoot, workspaceDir }
  )
  try {
    const [flag, config, ext] = spec.args
    assert.equal(flag, '--mcp')
    assert.ok(!spec.args.join(' ').includes(info.token))
    assert.equal(spec.cwd, workspaceDir)
    assert.match(readFileSync(join(workspaceDir, 'AGENTS.md'), 'utf8'), /NOT on\s+this host/)
    if (process.platform !== 'win32') {
      assert.equal(statSync(join(dirname(config), 'bridge.json')).mode & 0o777, 0o600)
    }

    const fromConfig = JSON.parse(readFileSync(config, 'utf8')).mcpServers.devterm
    for (const server of [fromConfig, { command: ext.slice('--ext='.length), args: [] }]) {
      const client = new Client({ name: 'test', version: '1' })
      await client.connect(new StdioClientTransport(server))
      const { tools } = await client.listTools()
      assert.ok(tools.some((t) => t.name === 'run_command'))
      const replies = await Promise.all(
        ['héllo', 'wörld'].map((text) =>
          client.callTool({ name: 'run_command', arguments: { command: `echo ${text}` } })
        )
      )
      assert.match(JSON.stringify(replies[0]), /héllo/)
      assert.match(JSON.stringify(replies[1]), /wörld/)
      await client.close()
    }

    const late = new Client({ name: 'test', version: '1' })
    await late.connect(new StdioClientTransport(spec.server))
    await bridge.stop()
    await assert.rejects(late.listTools(), /DevTerm tools are not reachable/)
    await late.close()
    spec.cleanup()
    assert.ok(!existsSync(config))
  } finally {
    spec.cleanup()
    await bridge.stop()
  }
})

test('a local custom agent starts in the operator folder and gets no files there', async () => {
  const dataRoot = mkdtempSync(join(tmpdir(), 'dt-custom-'))
  const spawnCwd = mkdtempSync(join(tmpdir(), 'dt-project-'))
  const spec = prepareCustomLaunch(
    '-c {mcp-config}',
    'unused',
    { url: 'http://127.0.0.1:1/mcp', token: 't', port: 1 },
    { dataRoot, nativeLocal: true, spawnCwd }
  )
  assert.equal(spec.cwd, spawnCwd)
  assert.ok(!existsSync(join(spawnCwd, 'AGENTS.md')))
  spec.cleanup()
})

test('only a custom agent with tool arguments can work on a host from here', () => {
  const store = new AgentProfileStore()
  setAgentProfileStore(store)
  const base = { name: 'Mine', command: 'mine', onHosts: false, env: [] }
  const { kind } = store.save(base)
  assert.equal(runsOnlyOnHost(kind), true)
  assert.throws(() => store.save({ ...base, kind, toolArgs: '--mcp file' }), /\{mcp-config\}/)
  store.save({ ...base, kind, toolArgs: '--mcp {mcp-config}' })
  assert.equal(runsOnlyOnHost(kind), false)
  assert.equal(runsOnlyOnHost('claude'), false)
})

test('the relay answers a probe before the handshake without asking the bridge', () => {
  const dataRoot = mkdtempSync(join(tmpdir(), 'dt-custom-'))
  const spec = prepareCustomLaunch(
    undefined,
    '',
    { url: 'http://127.0.0.1:1/mcp', token: 't', port: 1 },
    { dataRoot, nativeLocal: true, spawnCwd: dataRoot }
  )
  const { stdout, status } = spawnSync(spec.server.command, spec.server.args, {
    input: '{"jsonrpc":"2.0","id":7,"method":"server/discover"}\n',
    encoding: 'utf8'
  })
  spec.cleanup()
  assert.equal(status, 0)
  assert.deepEqual([JSON.parse(stdout).id, JSON.parse(stdout).error.code], [7, -32601])
})
