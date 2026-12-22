import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { prepareKimiLaunch, resolveKimiBin } from './kimi-launch'

const BRIDGE = { url: 'http://127.0.0.1:12345/mcp', token: 'test-token', port: 12345 }

describe('Kimi CLI launch', () => {
  it('resolves the kimi binary or fallback string', async () => {
    const bin = await resolveKimiBin()
    assert.ok(typeof bin === 'string' && bin.length > 0)
  })

  it('isolates KIMI_CODE_HOME with MCP config and copies credentials without global mcp.json', async () => {
    const userHome = mkdtempSync(join(tmpdir(), 'devterm-kimi-user-'))
    const project = mkdtempSync(join(tmpdir(), 'devterm-kimi-proj-'))
    const prev = process.env.KIMI_CODE_HOME
    mkdirSync(join(userHome, 'credentials'), { recursive: true })
    writeFileSync(join(userHome, 'config.toml'), 'model = "kimi-k2"\n')
    writeFileSync(join(userHome, 'credentials', 'oauth.json'), '{"ok":true}')
    writeFileSync(join(userHome, 'mcp.json'), '{"mcpServers":{"userOnly":{"url":"https://x"}}}')
    process.env.KIMI_CODE_HOME = userHome
    let spec: Awaited<ReturnType<typeof prepareKimiLaunch>> | undefined
    try {
      spec = await prepareKimiLaunch('remote briefing', BRIDGE, {
        nativeLocal: true,
        spawnCwd: project
      })
      assert.equal(spec.cwd, project)
      assert.ok(spec.env.KIMI_CODE_HOME)
      assert.notEqual(spec.env.KIMI_CODE_HOME, userHome)
      assert.equal(existsSync(join(project, '.kimi-code', 'mcp.json')), false)
      assert.equal(
        readFileSync(join(spec.env.KIMI_CODE_HOME, 'config.toml'), 'utf8'),
        'model = "kimi-k2"\n'
      )
      assert.equal(
        readFileSync(join(spec.env.KIMI_CODE_HOME, 'credentials', 'oauth.json'), 'utf8'),
        '{"ok":true}'
      )
      const mcp = JSON.parse(readFileSync(join(spec.env.KIMI_CODE_HOME, 'mcp.json'), 'utf8'))
      assert.deepEqual(Object.keys(mcp.mcpServers), ['devterm'])
      assert.equal(mcp.mcpServers.devterm.url, BRIDGE.url)
      assert.equal(mcp.mcpServers.devterm.headers.Authorization, `Bearer ${BRIDGE.token}`)
    } finally {
      spec?.cleanup()
      if (prev === undefined) delete process.env.KIMI_CODE_HOME
      else process.env.KIMI_CODE_HOME = prev
      rmSync(userHome, { recursive: true, force: true })
      rmSync(project, { recursive: true, force: true })
    }
  })

  it('writes both KIMI_CODE_HOME/mcp.json and project .kimi-code/mcp.json on remote launches', async () => {
    const spec = await prepareKimiLaunch('host briefing', BRIDGE)
    try {
      assert.ok(spec.env.KIMI_CODE_HOME)
      const userMcp = JSON.parse(readFileSync(join(spec.env.KIMI_CODE_HOME, 'mcp.json'), 'utf8'))
      const projMcp = JSON.parse(readFileSync(join(spec.cwd, '.kimi-code', 'mcp.json'), 'utf8'))
      assert.equal(userMcp.mcpServers.devterm.url, BRIDGE.url)
      assert.equal(projMcp.mcpServers.devterm.url, BRIDGE.url)
    } finally {
      spec.cleanup()
    }
  })

  it('passes a requested model via --model and keeps the TUI interactive', async () => {
    const spec = await prepareKimiLaunch('host briefing', BRIDGE, {
      model: 'kimi-k2',
      initialPrompt: 'implement the plan'
    })
    try {
      assert.equal(spec.args[spec.args.indexOf('--model') + 1], 'kimi-k2')
      // `-p` would switch to non-interactive print mode: the handoff prompt
      // must travel via PTY injection, never as a CLI prompt flag.
      assert.equal(spec.args.includes('-p'), false)
      assert.equal(spec.args.includes('--prompt'), false)
      assert.equal(spec.promptDelivered ?? false, false)
    } finally {
      spec.cleanup()
    }
  })

  it('omits model flags when no model is requested', async () => {
    const spec = await prepareKimiLaunch('host briefing', BRIDGE)
    try {
      assert.equal(spec.args.includes('--model'), false)
    } finally {
      spec.cleanup()
    }
  })
})
