import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  claudeProjectSlug,
  createRuntimeFile,
  readWorkspaceHostMeta,
  resolveAgentHomeDir,
  resolveAgentWorkspaceDir,
  scrubJsonMcpEntry,
  sweepStaleRuntimeFiles
} from './workspace-dirs'
import { prepareClaudeLaunch } from './claude-launch'
import { prepareCodexLaunch } from './codex-launch'
import { prepareCursorLaunch } from './cursor-launch'
import { prepareOpencodeLaunch } from './opencode-launch'

const BRIDGE = { url: 'http://127.0.0.1:43210/mcp', port: 43210, token: 'secret-token-123' }

describe('workspace-dirs and persistent agent launchers', () => {
  it('resolves deterministic per-host workspaces and persists host metadata', () => {
    const dataRoot = mkdtempSync(join(tmpdir(), 'devterm-ws-test-'))
    try {
      const ws1 = resolveAgentWorkspaceDir(dataRoot, 'remote-prod-web', {
        hostLabel: 'ubuntu@prod.example.com',
        connectionId: 'conn-1'
      })
      const ws2 = resolveAgentWorkspaceDir(dataRoot, 'remote-prod-web', {
        hostLabel: 'ubuntu@prod.example.com',
        connectionId: 'conn-1'
      })
      assert.equal(ws1, ws2)
      assert.ok(existsSync(ws1))
      const meta = readWorkspaceHostMeta(ws1)
      assert.equal(meta?.hostKey, 'remote-prod-web')
      assert.equal(meta?.hostLabel, 'ubuntu@prod.example.com')
      assert.equal(meta?.connectionId, 'conn-1')
    } finally {
      rmSync(dataRoot, { recursive: true, force: true })
    }
  })

  it('scrubs only the matching DevTerm MCP entry and keeps sibling entries intact', () => {
    const dir = mkdtempSync(join(tmpdir(), 'devterm-scrub-test-'))
    try {
      const cfgPath = join(dir, 'mcp.json')
      writeFileSync(
        cfgPath,
        JSON.stringify({
          mcpServers: {
            devterm: { url: BRIDGE.url, headers: { Authorization: `Bearer ${BRIDGE.token}` } },
            other: { url: 'http://127.0.0.1:9999/mcp' }
          }
        })
      )
      scrubJsonMcpEntry(cfgPath, 'devterm', 'http://127.0.0.1:55555/mcp')
      const stillThere = JSON.parse(readFileSync(cfgPath, 'utf8')) as {
        mcpServers: Record<string, unknown>
      }
      assert.ok(stillThere.mcpServers.devterm, 'non-matching URL should not be scrubbed')

      scrubJsonMcpEntry(cfgPath, 'devterm', BRIDGE.url)
      const scrubbed = JSON.parse(readFileSync(cfgPath, 'utf8')) as {
        mcpServers: Record<string, unknown>
      }
      assert.equal(scrubbed.mcpServers.devterm, undefined)
      assert.ok(scrubbed.mcpServers.other)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('creates and sweeps stale runtime files under userData/agent-runtime', () => {
    const dataRoot = mkdtempSync(join(tmpdir(), 'devterm-rt-test-'))
    try {
      const f = createRuntimeFile(dataRoot, 'claude-mcp', '.json', '{}')
      assert.ok(existsSync(f.path))
      // maxAgeMs = -1 forces immediate sweep for test determinism
      sweepStaleRuntimeFiles(dataRoot, -1)
      assert.equal(existsSync(f.path), false)
    } finally {
      rmSync(dataRoot, { recursive: true, force: true })
    }
  })

  it('computes Claude project slugs consistently', () => {
    assert.equal(claudeProjectSlug('/home/alice/my_app'), '-home-alice-my_app')
    assert.equal(claudeProjectSlug('C:\\Users\\Alice\\app'), 'C--Users-Alice-app')
  })

  it('Claude, Codex, OpenCode, and Cursor preserve persistent workspaces/homes on cleanup', async () => {
    const dataRoot = mkdtempSync(join(tmpdir(), 'devterm-persist-launch-'))
    const ws = resolveAgentWorkspaceDir(dataRoot, 'remote-app-1', {
      hostLabel: 'root@10.0.0.5'
    })
    try {
      // Claude
      const claudeSpec = await prepareClaudeLaunch('# Remote host', BRIDGE, {
        dataRoot,
        workspaceDir: ws,
        resumeSessions: true
      })
      assert.equal(claudeSpec.cwd, ws)
      assert.equal(claudeSpec.args.includes('--continue'), false)
      claudeSpec.cleanup()
      assert.ok(existsSync(ws), 'Claude cleanup must not delete persistent workspace')

      // Codex
      const codexHome = resolveAgentHomeDir(dataRoot, 'codex')
      mkdirSync(join(codexHome, 'sessions'), { recursive: true })
      const fakeTranscript = join(codexHome, 'sessions', 'rollout-1.jsonl')
      writeFileSync(fakeTranscript, '{"type":"session_meta"}\n')
      const codexSpec = prepareCodexLaunch('# Remote host', BRIDGE, {
        dataRoot,
        workspaceDir: ws,
        resumeNativeSessionId: 'sess-codex-1'
      })
      assert.equal(codexSpec.cwd, ws)
      assert.equal(codexSpec.env.CODEX_HOME, codexHome)
      assert.ok(codexSpec.args.includes('resume'))
      assert.ok(codexSpec.args.includes('sess-codex-1'))
      const codexCfgBefore = readFileSync(join(codexHome, 'config.toml'), 'utf8')
      assert.ok(codexCfgBefore.includes('trust_level = "trusted"'))
      codexSpec.cleanup()
      assert.ok(existsSync(fakeTranscript), 'Codex cleanup must preserve sessions/')
      const codexCfgAfter = readFileSync(join(codexHome, 'config.toml'), 'utf8')
      assert.equal(codexCfgAfter.includes(BRIDGE.token), false, 'Codex cleanup must scrub token')

      // OpenCode
      const ocSpec = await prepareOpencodeLaunch('# Remote host', BRIDGE, {
        dataRoot,
        workspaceDir: ws,
        resumeSessions: true,
        freshSession: true
      })
      assert.equal(ocSpec.cwd, ws)
      assert.equal(ocSpec.args.includes('--continue'), false)
      const ocCfgPath = ocSpec.env.OPENCODE_CONFIG
      assert.ok(ocCfgPath && existsSync(ocCfgPath))
      ocSpec.cleanup()
      assert.ok(existsSync(ws), 'OpenCode cleanup must preserve workspace')
      assert.equal(existsSync(ocCfgPath), false, 'OpenCode cleanup must remove runtime config')

      // Cursor
      const curSpec = prepareCursorLaunch('# Remote host', BRIDGE, {
        dataRoot,
        workspaceDir: ws,
        resumeNativeSessionId: 'cur-chat-9'
      })
      assert.equal(curSpec.cwd, ws)
      assert.ok(curSpec.args.includes('--trust'))
      assert.ok(curSpec.args.includes('--resume=cur-chat-9'))
      assert.ok(curSpec.env.CURSOR_CONFIG_DIR)
      curSpec.cleanup()
      assert.ok(existsSync(ws), 'Cursor cleanup must preserve workspace')
    } finally {
      rmSync(dataRoot, { recursive: true, force: true })
    }
  })
})
