import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import {
  ANTIGRAVITY_PROMPT_ARG_LIMIT,
  antigravityEffort,
  antigravityGlobalMcpConfigPaths,
  prepareAntigravityLaunch,
  registerAntigravityGlobalMcp,
  resolveAntigravityBin
} from './antigravity-launch'

describe('Antigravity CLI launch', () => {
  it('resolves the agy binary or fallback string', async () => {
    const bin = await resolveAntigravityBin()
    assert.ok(typeof bin === 'string' && bin.length > 0)
  })

  it('prepares per-session official mcp_config.json with serverUrl and legacy compat files', async () => {
    const spec = await prepareAntigravityLaunch(
      'host briefing',
      {
        url: 'http://127.0.0.1:12345/mcp',
        token: 'test-token',
        port: 12345
      },
      undefined,
      { globalConfigPath: null }
    )
    try {
      assert.ok(existsSync(join(spec.cwd, 'AGENTS.md')))
      assert.ok(existsSync(join(spec.cwd, '.agents', 'mcp_config.json')))
      assert.ok(existsSync(join(spec.cwd, '.antigravitycli', 'mcp_config.json')))
      assert.ok(existsSync(join(spec.cwd, '.antigravity', 'mcp.json')))
      assert.ok(existsSync(join(spec.cwd, 'mcp.json')))

      const agentsMd = readFileSync(join(spec.cwd, 'AGENTS.md'), 'utf8')
      assert.match(agentsMd, /host briefing/)

      const official = JSON.parse(
        readFileSync(join(spec.cwd, '.agents', 'mcp_config.json'), 'utf8')
      )
      assert.equal(official.mcpServers.devterm.serverUrl, 'http://127.0.0.1:12345/mcp')
      assert.equal(official.mcpServers.devterm.headers.Authorization, 'Bearer test-token')
      assert.equal(official.mcpServers.devterm.url, undefined)

      const mcpJson = JSON.parse(readFileSync(join(spec.cwd, 'mcp.json'), 'utf8'))
      assert.equal(mcpJson.mcpServers.devterm.serverUrl, 'http://127.0.0.1:12345/mcp')
      assert.equal(mcpJson.mcpServers.devterm.url, 'http://127.0.0.1:12345/mcp')
      assert.equal(mcpJson.mcpServers.devterm.headers.Authorization, 'Bearer test-token')
    } finally {
      spec.cleanup()
      assert.equal(existsSync(spec.cwd), false)
    }
  })

  it('merges into global mcp_config.json safely and cleans up without clobbering newer sessions', () => {
    const dir = mkdtempSync(join(tmpdir(), 'devterm-agy-global-'))
    const configPath = join(dir, '.gemini', 'config', 'mcp_config.json')
    try {
      // 1. Creates file cleanly and removes it on cleanup when no other servers exist.
      const cleanNew = registerAntigravityGlobalMcp(configPath, {
        url: 'http://127.0.0.1:11111/mcp',
        token: 'tok-1',
        port: 11111
      })
      assert.equal(
        JSON.parse(readFileSync(configPath, 'utf8')).mcpServers.devterm.serverUrl,
        'http://127.0.0.1:11111/mcp'
      )
      cleanNew()
      assert.equal(existsSync(configPath), false)

      // 2. Preserves existing servers and avoids clobbering a newer devterm session.
      const cleanFirst = registerAntigravityGlobalMcp(configPath, {
        url: 'http://127.0.0.1:22222/mcp',
        token: 'tok-a',
        port: 22222
      })
      const withUser = JSON.parse(readFileSync(configPath, 'utf8'))
      withUser.mcpServers.other = { serverUrl: 'https://example.com/mcp' }
      writeFileSync(configPath, JSON.stringify(withUser, null, 2))

      const cleanSecond = registerAntigravityGlobalMcp(configPath, {
        url: 'http://127.0.0.1:33333/mcp',
        token: 'tok-b',
        port: 33333
      })
      cleanFirst() // Must not remove session 2's entry.
      assert.equal(
        JSON.parse(readFileSync(configPath, 'utf8')).mcpServers.devterm.serverUrl,
        'http://127.0.0.1:33333/mcp'
      )
      cleanSecond()
      const afterSecond = JSON.parse(readFileSync(configPath, 'utf8'))
      assert.deepEqual(afterSecond.mcpServers.other, { serverUrl: 'https://example.com/mcp' })
      // Restores prior entry (session 1) safely.
      assert.equal(afterSecond.mcpServers.devterm.serverUrl, 'http://127.0.0.1:22222/mcp')

      // 3. Tolerates UTF-8 BOM and empty/whitespace-only files on Windows.
      writeFileSync(configPath, '\uFEFF{"mcpServers":{"keep":{"serverUrl":"https://ok/mcp"}}}')
      const cleanBom = registerAntigravityGlobalMcp(configPath, {
        url: 'http://127.0.0.1:44440/mcp',
        token: 'tok-bom',
        port: 44440
      })
      const afterBom = JSON.parse(readFileSync(configPath, 'utf8'))
      assert.equal(afterBom.mcpServers.devterm.serverUrl, 'http://127.0.0.1:44440/mcp')
      assert.equal(afterBom.mcpServers.keep.serverUrl, 'https://ok/mcp')
      cleanBom()

      writeFileSync(configPath, '   \r\n')
      const cleanEmpty = registerAntigravityGlobalMcp(configPath, {
        url: 'http://127.0.0.1:44441/mcp',
        token: 'tok-empty',
        port: 44441
      })
      assert.equal(
        JSON.parse(readFileSync(configPath, 'utf8')).mcpServers.devterm.serverUrl,
        'http://127.0.0.1:44441/mcp'
      )
      cleanEmpty()

      // 4. Leaves malformed JSON untouched.
      writeFileSync(configPath, '{not valid json')
      const cleanBad = registerAntigravityGlobalMcp(configPath, {
        url: 'http://127.0.0.1:44444/mcp',
        token: 'tok-bad',
        port: 44444
      })
      cleanBad()
      assert.equal(readFileSync(configPath, 'utf8'), '{not valid json')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('discovers primary config plus existing legacy and alternate HOME config paths', () => {
    const dir = mkdtempSync(join(tmpdir(), 'devterm-agy-paths-'))
    const altHome = mkdtempSync(join(tmpdir(), 'devterm-agy-alt-home-'))
    try {
      const primary = join(dir, '.gemini', 'config', 'mcp_config.json')
      assert.deepEqual(antigravityGlobalMcpConfigPaths(dir, {}), [primary])

      const legacyCli = join(dir, '.gemini', 'antigravity-cli', 'mcp_config.json')
      const legacyApp = join(dir, '.gemini', 'antigravity', 'mcp_config.json')
      mkdirSync(join(dir, '.gemini', 'antigravity-cli'), { recursive: true })
      mkdirSync(join(dir, '.gemini', 'antigravity'), { recursive: true })
      writeFileSync(legacyCli, '{}')
      writeFileSync(legacyApp, '{}')
      mkdirSync(join(altHome, '.gemini'), { recursive: true })
      const altPrimary = join(altHome, '.gemini', 'config', 'mcp_config.json')

      assert.deepEqual(antigravityGlobalMcpConfigPaths(dir, { HOME: altHome }), [
        primary,
        legacyCli,
        legacyApp,
        altPrimary
      ])
    } finally {
      rmSync(dir, { recursive: true, force: true })
      rmSync(altHome, { recursive: true, force: true })
    }
  })

  it('registers native local sessions in global mcp_config.json while keeping operator cwd', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'devterm-agy-local-'))
    const configPath = join(dir, 'mcp_config.json')
    const spec = await prepareAntigravityLaunch(
      '',
      {
        url: 'http://127.0.0.1:55555/mcp',
        token: 'local-token',
        port: 55555
      },
      { nativeLocal: true, spawnCwd: dir },
      { globalConfigPath: configPath }
    )
    try {
      assert.equal(spec.cwd, dir)
      assert.equal(existsSync(join(dir, 'AGENTS.md')), false)
      const cfg = JSON.parse(readFileSync(configPath, 'utf8'))
      assert.equal(cfg.mcpServers.devterm.serverUrl, 'http://127.0.0.1:55555/mcp')
      assert.equal(cfg.mcpServers.devterm.headers.Authorization, 'Bearer local-token')
    } finally {
      spec.cleanup()
      assert.equal(existsSync(configPath), false)
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('maps DevTerm effort levels onto agy --effort', () => {
    assert.equal(antigravityEffort('low'), 'low')
    assert.equal(antigravityEffort('medium'), 'medium')
    assert.equal(antigravityEffort('high'), 'high')
    assert.equal(antigravityEffort('max'), 'xhigh')
    assert.equal(antigravityEffort(undefined), undefined)
    assert.equal(antigravityEffort('turbo'), undefined)
  })

  it('delivers prompt positionally with model and effort for interactive start', async () => {
    const spec = await prepareAntigravityLaunch(
      'host briefing',
      {
        url: 'http://127.0.0.1:12345/mcp',
        token: 'test-token',
        port: 12345
      },
      {
        model: 'Gemini 3.5 Flash (Low)',
        effort: 'max',
        initialPrompt: 'implement the plan'
      },
      { globalConfigPath: null }
    )
    try {
      assert.equal(spec.args[spec.args.indexOf('--model') + 1], 'Gemini 3.5 Flash (Low)')
      assert.equal(spec.args[spec.args.indexOf('--effort') + 1], 'xhigh')
      // A bare positional prompt keeps the session interactive (only -p is
      // headless), so it must be the trailing arg.
      assert.equal(spec.args[spec.args.length - 1], 'implement the plan')
      assert.equal(spec.promptDelivered, true)
    } finally {
      spec.cleanup()
    }
  })

  it('leaves oversized prompts out of argv for PTY injection fallback', async () => {
    const huge = `task ${'x'.repeat(ANTIGRAVITY_PROMPT_ARG_LIMIT)}`
    const spec = await prepareAntigravityLaunch(
      'host briefing',
      {
        url: 'http://127.0.0.1:12345/mcp',
        token: 'test-token',
        port: 12345
      },
      { initialPrompt: huge },
      { globalConfigPath: null }
    )
    try {
      assert.equal(spec.args.includes(huge), false)
      assert.equal(spec.promptDelivered, false)
    } finally {
      spec.cleanup()
    }
  })
})
