import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { buildRemoteNativeAgentCommand } from './remote-native'

describe('buildRemoteNativeAgentCommand', () => {
  it('builds POSIX resume commands for Claude, Codex, Pi, and Cursor', () => {
    const claude = buildRemoteNativeAgentCommand({
      kind: 'claude',
      os: 'linux',
      cwd: '/srv/api',
      resumeNativeSessionId: 'claude-uuid-1',
      model: 'claude-sonnet-4-5'
    })
    assert.equal(claude.bin, 'claude')
    assert.equal(claude.args[0], '--dangerously-skip-permissions')
    assert.deepEqual(claude.args.slice(-4), [
      '--resume',
      'claude-uuid-1',
      '--model',
      'claude-sonnet-4-5'
    ])
    // Claude refuses that flag for root, so the host picks the arguments.
    assert.ok(claude.command.includes('id -u'))
    assert.ok(claude.command.includes('acceptEdits'))
    assert.ok(claude.command.includes('/srv/api'))
    assert.ok(claude.command.includes('COLORTERM=truecolor'))

    const codex = buildRemoteNativeAgentCommand({
      kind: 'codex',
      os: 'linux',
      cwd: '/srv/api',
      resumeNativeSessionId: 'codex-uuid-9',
      effort: 'high'
    })
    assert.deepEqual(codex.args, [
      '--dangerously-bypass-approvals-and-sandbox',
      '-c',
      'model_reasoning_effort="high"',
      'resume',
      'codex-uuid-9'
    ])

    const cursor = buildRemoteNativeAgentCommand({
      kind: 'cursor',
      os: 'mac',
      cwd: '/Users/dev/app',
      resumeNativeSessionId: 'chat-7'
    })
    assert.ok(cursor.args.includes('--trust'))
    assert.ok(cursor.args.includes('--resume=chat-7'))
    assert.ok(cursor.command.includes('cursor-agent'))
  })

  it('uses --continue when resuming without an explicit native ID and omits it on freshSession', () => {
    const cont = buildRemoteNativeAgentCommand({
      kind: 'claude',
      os: 'linux',
      resumeSessions: true
    })
    assert.equal(cont.args.at(-1), '--continue')

    const fresh = buildRemoteNativeAgentCommand({
      kind: 'claude',
      os: 'linux',
      resumeSessions: true,
      freshSession: true,
      resumeNativeSessionId: 'should-ignore'
    })
    assert.equal(fresh.args.includes('--continue'), false)
    assert.equal(fresh.args.includes('--resume'), false)
  })

  it('encodes PowerShell startup command for Windows remotes', () => {
    const win = buildRemoteNativeAgentCommand({
      kind: 'claude',
      os: 'windows',
      cwd: 'C:\\work\\app',
      resumeNativeSessionId: 'abc'
    })
    assert.ok(win.command.startsWith('powershell.exe -NoLogo -NoProfile -EncodedCommand '))
    const b64 = win.command.split('-EncodedCommand ')[1]
    const decoded = Buffer.from(b64, 'base64').toString('utf16le')
    assert.ok(decoded.includes("Set-Location -LiteralPath 'C:\\work\\app'"))
    assert.ok(decoded.includes("'--resume' 'abc'"))
  })

  it('rejects devterm kind with a clear guidance error', () => {
    assert.throws(
      () =>
        buildRemoteNativeAgentCommand({
          kind: 'devterm',
          os: 'linux'
        }),
      /Local MCP bridge mode/
    )
  })
})
