import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import {
  AgentHistoryStore,
  buildContinuityBrief,
  parseNativeTranscript,
  redactSecrets
} from './session-history'

function makeDirs() {
  const root = mkdtempSync(join(tmpdir(), 'devterm-history-test-'))
  const baseDir = join(root, 'userData')
  const nativeSessionDir = join(baseDir, 'agent-sessions')
  mkdirSync(nativeSessionDir, { recursive: true })
  return {
    root,
    baseDir,
    nativeSessionDir,
    cleanup: () => rmSync(root, { recursive: true, force: true })
  }
}

describe('AgentHistoryStore', () => {
  it('redacts common credential shapes before persistence', () => {
    const out = redactSecrets(
      'Authorization: Bearer abcdef1234567890 key=sk-1234567890abcdefghijklmnop token=ghp_1234567890abcdefghij1234 aws=AKIAIOSFODNN7EXAMPLE password=supersecretvalue'
    )
    assert.ok(!out.includes('abcdef1234567890'))
    assert.ok(!out.includes('sk-1234567890abcdefghijklmnop'))
    assert.ok(!out.includes('ghp_1234567890abcdefghij1234'))
    assert.ok(!out.includes('AKIAIOSFODNN7EXAMPLE'))
    assert.ok(!out.includes('supersecretvalue'))
  })

  it('discovers and parses native Pi/DevTerm JSONL transcripts', () => {
    const env = makeDirs()
    try {
      const transcriptPath = join(env.nativeSessionDir, 'local-abc123.jsonl')
      const lines = [
        JSON.stringify({
          type: 'session',
          id: 'local-abc123',
          cwd: '/home/dev/project',
          timestamp: '2026-12-20T10:00:00.000Z'
        }),
        JSON.stringify({
          type: 'message',
          id: 'm1',
          timestamp: '2026-12-20T10:00:05.000Z',
          message: {
            role: 'user',
            content: [{ type: 'text', text: 'Check why nginx returns 502' }]
          }
        }),
        JSON.stringify({
          type: 'message',
          id: 'm2',
          timestamp: '2026-12-20T10:00:10.000Z',
          message: {
            role: 'assistant',
            content: [
              { type: 'text', text: 'Checking upstream socket.' },
              { type: 'toolCall', name: 'run_command', arguments: { command: 'nginx -t' } }
            ]
          }
        }),
        JSON.stringify({
          type: 'compaction',
          id: 'c1',
          timestamp: '2026-12-20T10:01:00.000Z',
          summary: 'Fixed php-fpm socket mismatch in /etc/nginx/sites-enabled/app.'
        })
      ]
      writeFileSync(transcriptPath, lines.join('\n') + '\n', 'utf8')

      const parsed = parseNativeTranscript(transcriptPath)
      assert.equal(parsed.sessionId, 'local-abc123')
      assert.equal(parsed.cwd, '/home/dev/project')
      assert.equal(parsed.entries.length, 3)

      const store = new AgentHistoryStore({
        baseDir: env.baseDir,
        nativeSessionDir: env.nativeSessionDir
      })
      const list = store.list()
      assert.equal(list.length, 1)
      assert.equal(list[0].id, 'local-abc123')
      assert.equal(list[0].hasNativeTranscript, true)
      assert.equal(list[0].title, 'Check why nginx returns 502')

      const detail = store.get('local-abc123')
      assert.ok(detail)
      assert.equal(detail.entries.length, 3)
      assert.match(detail.continuityBrief, /Previous Session Memory/)
      assert.match(detail.continuityBrief, /php-fpm socket mismatch/)
    } finally {
      env.cleanup()
    }
  })

  it('creates, resumes with continuity brief, starts fresh without losing old history, renames, and deletes', () => {
    const env = makeDirs()
    let changes = 0
    try {
      const store = new AgentHistoryStore({
        baseDir: env.baseDir,
        nativeSessionDir: env.nativeSessionDir,
        onChanged: () => {
          changes += 1
        }
      })

      // First launch for a saved remote connection.
      const first = store.prepareLaunch({
        liveSessionId: 'live-1',
        kind: 'codex',
        sessionKind: 'remote',
        defaultMemoryKey: 'remote-prod-web',
        hostLabel: 'ubuntu@prod.web',
        connectionId: 'prod-web',
        cwd: '/var/www/app',
        resumeSessions: true
      })
      assert.equal(first.resumedFromHistory, false)
      assert.equal(first.continuityBrief, '')

      store.appendEntry(first.session.id, {
        kind: 'user_prompt',
        role: 'user',
        text: 'Inspect disk usage on /var/log'
      })
      store.appendEntry(first.session.id, {
        kind: 'tool_call',
        role: 'tool',
        tool: 'run_command',
        ok: true,
        durationMs: 120,
        text: 'du -sh /var/log'
      })
      store.markInactive(first.session.id)

      // Second launch with resumeSessions enabled injects continuity brief even for external CLIs.
      const second = store.prepareLaunch({
        liveSessionId: 'live-2',
        kind: 'claude',
        sessionKind: 'remote',
        defaultMemoryKey: 'remote-prod-web',
        hostLabel: 'ubuntu@prod.web',
        connectionId: 'prod-web',
        resumeSessions: true
      })
      assert.equal(second.session.id, first.session.id)
      assert.equal(second.resumedFromHistory, true)
      assert.match(second.continuityBrief, /Inspect disk usage on \/var\/log/)
      assert.match(second.continuityBrief, /du -sh \/var\/log/)
      assert.match(second.memoryHint, /Resumed memory/)
      store.markInactive(second.session.id)

      // Fresh launch creates a distinct session while keeping the old one.
      const fresh = store.prepareLaunch({
        liveSessionId: 'live-3',
        kind: 'devterm',
        sessionKind: 'remote',
        defaultMemoryKey: 'remote-prod-web',
        hostLabel: 'ubuntu@prod.web',
        connectionId: 'prod-web',
        resumeSessions: true,
        freshSession: true
      })
      assert.notEqual(fresh.session.id, first.session.id)
      assert.equal(fresh.resumedFromHistory, false)
      assert.equal(fresh.continuityBrief, '')
      assert.equal(store.list().length, 2)

      // Rename persists custom title even when new prompts arrive.
      const renamed = store.rename(first.session.id, 'Prod log cleanup')
      assert.equal(renamed?.title, 'Prod log cleanup')
      assert.equal(renamed?.customTitle, true)

      // Delete removes only the chosen record.
      assert.equal(store.delete(fresh.session.id), true)
      assert.equal(store.list().length, 1)
      assert.equal(store.list()[0].title, 'Prod log cleanup')
      assert.ok(changes > 0)
    } finally {
      env.cleanup()
    }
  })

  it('skips empty continuity briefs when no meaningful entries exist', () => {
    const brief = buildContinuityBrief(
      {
        id: 'empty',
        title: 'Empty',
        kind: 'devterm',
        sessionKind: 'local',
        memoryKey: 'local-empty',
        hostLabel: 'local',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        entryCount: 1
      },
      [
        {
          id: 's1',
          ts: Date.now(),
          kind: 'system',
          role: 'system',
          text: 'Started devterm agent'
        }
      ]
    )
    assert.equal(brief, '')
  })

  it('persists index across reloads and deduplicates consecutive identical output excerpts', () => {
    const env = makeDirs()
    try {
      const store1 = new AgentHistoryStore({
        baseDir: env.baseDir,
        nativeSessionDir: env.nativeSessionDir
      })
      const launched = store1.prepareLaunch({
        liveSessionId: 'l1',
        kind: 'kimi',
        sessionKind: 'local',
        defaultMemoryKey: 'local-1234',
        hostLabel: 'local',
        cwd: '/tmp/work',
        resumeSessions: true
      })
      store1.appendEntry(launched.session.id, {
        kind: 'output_excerpt',
        role: 'assistant',
        text: 'All tests passed with zero errors.'
      })
      store1.appendEntry(launched.session.id, {
        kind: 'output_excerpt',
        role: 'assistant',
        text: 'All tests passed with zero errors.'
      })

      const store2 = new AgentHistoryStore({
        baseDir: env.baseDir,
        nativeSessionDir: env.nativeSessionDir
      })
      const detail = store2.get(launched.session.id)
      assert.ok(detail)
      assert.equal(detail.entries.length, 1)
      assert.equal(detail.session.active, false)
    } finally {
      env.cleanup()
    }
  })

  it('parses Claude Code and Codex native JSONL transcripts via extraNativeSources', () => {
    const env = makeDirs()
    const claudeDir = join(env.root, 'claude-projects', '-srv-app')
    const codexDir = join(env.root, 'codex-sessions', '2026', '12', '24')
    mkdirSync(claudeDir, { recursive: true })
    mkdirSync(codexDir, { recursive: true })
    try {
      writeFileSync(
        join(claudeDir, 'claude-uuid-1.jsonl'),
        [
          JSON.stringify({
            type: 'user',
            isMeta: true,
            sessionId: 'claude-uuid-1',
            cwd: '/srv/app',
            timestamp: '2026-12-24T08:00:00.000Z',
            message: { role: 'user', content: '<command-name>/init</command-name>' }
          }),
          JSON.stringify({
            type: 'user',
            sessionId: 'claude-uuid-1',
            cwd: '/srv/app',
            timestamp: '2026-12-24T08:00:02.000Z',
            message: { role: 'user', content: 'Debug the worker memory leak' }
          }),
          JSON.stringify({
            type: 'assistant',
            sessionId: 'claude-uuid-1',
            timestamp: '2026-12-24T08:00:08.000Z',
            message: {
              role: 'assistant',
              content: [
                { type: 'text', text: 'Inspecting heap snapshots.' },
                { type: 'tool_use', name: 'Bash', input: { command: 'ps aux' } }
              ]
            }
          })
        ].join('\n') + '\n',
        'utf8'
      )

      writeFileSync(
        join(codexDir, 'rollout-codex-2.jsonl'),
        [
          JSON.stringify({
            type: 'session_meta',
            timestamp: '2026-12-24T08:05:00.000Z',
            payload: { id: 'codex-uuid-2', cwd: '/srv/api' }
          }),
          JSON.stringify({
            type: 'event_msg',
            timestamp: '2026-12-24T08:05:05.000Z',
            payload: { type: 'user_message', message: 'Rotate TLS certs on staging' }
          }),
          JSON.stringify({
            type: 'response_item',
            timestamp: '2026-12-24T08:05:12.000Z',
            payload: {
              type: 'message',
              role: 'assistant',
              content: [{ type: 'output_text', text: 'Renewed staging cert via certbot.' }]
            }
          })
        ].join('\n') + '\n',
        'utf8'
      )

      const store = new AgentHistoryStore({
        baseDir: env.baseDir,
        nativeSessionDir: env.nativeSessionDir,
        extraNativeSources: [
          { dir: join(env.root, 'claude-projects'), kind: 'claude', maxDepth: 2 },
          { dir: join(env.root, 'codex-sessions'), kind: 'codex', maxDepth: 4 }
        ]
      })
      const list = store.list()
      assert.equal(list.length, 2)
      const claudeRec = list.find((s) => s.kind === 'claude')
      const codexRec = list.find((s) => s.kind === 'codex')
      assert.ok(claudeRec && codexRec)
      assert.equal(claudeRec.origin, 'local-native')
      assert.equal(claudeRec.title, 'Debug the worker memory leak')
      assert.equal(codexRec.title, 'Rotate TLS certs on staging')
    } finally {
      env.cleanup()
    }
  })

  it('does not hijack another live active pane record and discards failed empty records', () => {
    const env = makeDirs()
    try {
      const store = new AgentHistoryStore({
        baseDir: env.baseDir,
        nativeSessionDir: env.nativeSessionDir
      })
      const paneA = store.prepareLaunch({
        liveSessionId: 'pane-a',
        kind: 'claude',
        sessionKind: 'remote',
        defaultMemoryKey: 'remote-box',
        hostLabel: 'ubuntu@box',
        resumeSessions: true
      })
      const paneB = store.prepareLaunch({
        liveSessionId: 'pane-b',
        kind: 'claude',
        sessionKind: 'remote',
        defaultMemoryKey: 'remote-box',
        hostLabel: 'ubuntu@box',
        resumeSessions: true
      })
      assert.notEqual(paneA.session.id, paneB.session.id)
      assert.equal(paneB.isNewRecord, true)

      store.discardIfEmpty(paneB.session.id)
      assert.equal(store.get(paneB.session.id), null)
      assert.ok(store.get(paneA.session.id))
    } finally {
      env.cleanup()
    }
  })

  it('upserts remote-host discovered sessions and hydrates remote transcripts', () => {
    const env = makeDirs()
    try {
      const store = new AgentHistoryStore({
        baseDir: env.baseDir,
        nativeSessionDir: env.nativeSessionDir
      })
      const upserted = store.upsertRemoteDiscoveredSessions([
        {
          kind: 'claude',
          hostKey: 'remote-prod',
          hostLabel: 'ubuntu@prod',
          connectionId: 'conn-1',
          remoteTranscriptPath: '/home/ubuntu/.claude/projects/-srv-app/abc.jsonl',
          nativeSessionId: 'abc',
          cwd: '/srv/app',
          title: 'Investigate 502 errors',
          updatedAt: Date.now()
        }
      ])
      assert.equal(upserted.length, 1)
      assert.equal(upserted[0].origin, 'remote-host')

      const raw = [
        JSON.stringify({
          type: 'user',
          sessionId: 'abc',
          cwd: '/srv/app',
          timestamp: '2026-12-24T07:00:00.000Z',
          message: { role: 'user', content: 'Investigate 502 errors on nginx' }
        }),
        JSON.stringify({
          type: 'assistant',
          sessionId: 'abc',
          timestamp: '2026-12-24T07:00:10.000Z',
          message: {
            role: 'assistant',
            content: [{ type: 'text', text: 'Found exhausted upstream worker pool.' }]
          }
        })
      ].join('\n')

      const detail = store.hydrateRemoteTranscript(upserted[0].id, raw)
      assert.ok(detail)
      assert.equal(detail.entries.length, 2)
      assert.match(detail.continuityBrief, /Investigate 502 errors on nginx/)
      assert.match(detail.continuityBrief, /exhausted upstream worker pool/)
    } finally {
      env.cleanup()
    }
  })
})
