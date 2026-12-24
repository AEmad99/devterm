import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  REMOTE_SCAN_MARKER,
  buildRemoteReadTranscriptCommand,
  parseRemoteScanOutput
} from './remote-sessions'

describe('remote-sessions discovery and transcript parsing', () => {
  const meta = {
    hostKey: 'remote-prod-1',
    hostLabel: 'ubuntu@prod.example.com',
    connectionId: 'conn-prod'
  }

  it('parses JSON-line remote scan records and ignores stray MOTD output', () => {
    const stdout = [
      'Welcome to Ubuntu 24.04 LTS',
      `${REMOTE_SCAN_MARKER}\t${JSON.stringify({
        kind: 'claude',
        path: '/home/ubuntu/.claude/projects/-srv-api/abc-123.jsonl',
        mtime: 1700000100,
        cwd: '/srv/api',
        sessionId: 'abc-123',
        title: 'Fix nginx upstream timeout',
        entryCount: 14
      })}`,
      `${REMOTE_SCAN_MARKER}\t${JSON.stringify({
        kind: 'codex',
        path: '/home/ubuntu/.codex/sessions/2026/12/24/rollout-99.jsonl',
        mtime: 1700000200,
        cwd: '/srv/worker',
        sessionId: 'codex-99',
        title: 'Optimize Redis queue batching',
        entryCount: 9
      })}`,
      `${REMOTE_SCAN_MARKER}\t{not valid json`
    ].join('\n')

    const parsed = parseRemoteScanOutput(stdout, meta)
    assert.equal(parsed.length, 2)
    // Sorted newest first
    assert.equal(parsed[0].kind, 'codex')
    assert.equal(parsed[0].nativeSessionId, 'codex-99')
    assert.equal(parsed[0].cwd, '/srv/worker')
    assert.equal(parsed[0].updatedAt, 1700000200 * 1000)

    assert.equal(parsed[1].kind, 'claude')
    assert.equal(parsed[1].nativeSessionId, 'abc-123')
    assert.equal(parsed[1].title, 'Fix nginx upstream timeout')
    assert.equal(parsed[1].connectionId, 'conn-prod')
  })

  it('parses fallback TSV records emitted when python3 is absent', () => {
    const head = JSON.stringify({ type: 'session', id: 'pi-42', cwd: '/opt/app' })
    const stdout = `${REMOTE_SCAN_MARKER}\tpi\t1700000500\t/home/ubuntu/.pi/agent/sessions/pi-42.jsonl\t${head}\n`
    const parsed = parseRemoteScanOutput(stdout, meta)
    assert.equal(parsed.length, 1)
    assert.equal(parsed[0].kind, 'pi')
    assert.equal(parsed[0].nativeSessionId, 'pi-42')
    assert.equal(parsed[0].cwd, '/opt/app')
  })

  it('quotes remote transcript paths safely for POSIX and Windows', () => {
    const posixCmd = buildRemoteReadTranscriptCommand("/home/u/dir with 'quote'/a.jsonl", 'linux')
    assert.ok(posixCmd.includes('tail -c'))
    assert.ok(posixCmd.includes("'\\''"))

    const winCmd = buildRemoteReadTranscriptCommand('C:\\Users\\a\\.claude\\s.jsonl', 'windows')
    assert.ok(winCmd.startsWith('powershell.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand '))
  })
})
