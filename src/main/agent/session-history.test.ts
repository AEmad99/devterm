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

  it('persists structured chat messages with secret redaction and reconstructs chat messages from CLI entries', () => {
    const env = makeDirs()
    try {
      const store = new AgentHistoryStore({
        baseDir: env.baseDir,
        nativeSessionDir: env.nativeSessionDir
      })
      const chat = store.prepareLaunch({
        liveSessionId: 'chat-1',
        kind: 'claude',
        sessionKind: 'local',
        defaultMemoryKey: 'local-repo',
        hostLabel: 'local',
        cwd: '/srv/repo',
        resumeSessions: false,
        freshSession: true
      })
      store.saveChatMessages(chat.session.id, [
        {
          id: 'u1',
          role: 'user',
          createdAt: 1000,
          kind: 'claude',
          parts: [{ type: 'text', text: 'Check token=ghp_1234567890abcdefghij1234 in config' }],
          status: 'done'
        },
        {
          id: 'a1',
          role: 'assistant',
          createdAt: 2000,
          completedAt: 2500,
          kind: 'claude',
          parts: [
            { type: 'tool', callId: 't1', name: 'Read', summary: 'config.yml', status: 'completed' },
            { type: 'text', text: 'Verified config.yml uses env var.' }
          ],
          status: 'done'
        }
      ])

      const loaded = store.loadChatMessages(chat.session.id)
      assert.equal(loaded.length, 2)
      const uText = loaded[0].parts[0].type === 'text' ? loaded[0].parts[0].text : ''
      assert.ok(!uText.includes('ghp_1234567890abcdefghij1234'))
      assert.equal(loaded[1].parts[0].type, 'tool')

      // CLI-only session (no chat snapshot) reconstructs into chat messages from JSONL entries.
      const cli = store.prepareLaunch({
        liveSessionId: 'cli-1',
        kind: 'codex',
        sessionKind: 'remote',
        defaultMemoryKey: 'remote-web-01',
        hostLabel: 'ubuntu@web-01',
        resumeSessions: false,
        freshSession: true
      })
      store.appendEntry(cli.session.id, {
        kind: 'user_prompt',
        role: 'user',
        text: 'Restart nginx'
      })
      store.appendEntry(cli.session.id, {
        kind: 'tool_call',
        role: 'tool',
        tool: 'run_command',
        ok: true,
        text: 'systemctl reload nginx'
      })
      store.appendEntry(cli.session.id, {
        kind: 'assistant_message',
        role: 'assistant',
        text: 'Nginx reloaded cleanly.'
      })
      const reconstructed = store.loadChatMessages(cli.session.id)
      assert.equal(reconstructed.length, 2)
      assert.equal(reconstructed[0].role, 'user')
      assert.equal(reconstructed[1].role, 'assistant')
      assert.equal(reconstructed[1].parts[0].type, 'tool')
      assert.equal(reconstructed[1].parts[1].type, 'text')
    } finally {
      env.cleanup()
    }
  })

  it('searches transcripts across all hosts and builds cross-host context briefs', () => {
    const env = makeDirs()
    try {
      const store = new AgentHistoryStore({
        baseDir: env.baseDir,
        nativeSessionDir: env.nativeSessionDir
      })
      const s1 = store.prepareLaunch({
        liveSessionId: 'p1',
        kind: 'claude',
        sessionKind: 'remote',
        defaultMemoryKey: 'remote-api-01',
        hostLabel: 'deploy@api-01',
        cwd: '/opt/api',
        resumeSessions: false,
        freshSession: true
      })
      store.appendEntry(s1.session.id, {
        kind: 'user_prompt',
        role: 'user',
        text: 'Fix Redis OOM eviction policy'
      })
      store.appendEntry(s1.session.id, {
        kind: 'assistant_message',
        role: 'assistant',
        text: 'Set maxmemory-policy allkeys-lru in /etc/redis/redis.conf.'
      })
      store.markInactive(s1.session.id)

      const s2 = store.prepareLaunch({
        liveSessionId: 'p2',
        kind: 'devterm',
        sessionKind: 'remote',
        defaultMemoryKey: 'remote-worker-02',
        hostLabel: 'deploy@worker-02',
        cwd: '/opt/worker',
        resumeSessions: false,
        freshSession: true
      })
      store.appendEntry(s2.session.id, {
        kind: 'user_prompt',
        role: 'user',
        text: 'Inspect worker queue backoff'
      })
      store.appendEntry(s2.session.id, {
        kind: 'assistant_message',
        role: 'assistant',
        text: 'Worker queue stabilized once Redis stopped evicting lock keys.'
      })
      store.markInactive(s2.session.id)

      // Host filter on list()
      assert.equal(store.list({ host: 'api-01' }).length, 1)
      assert.equal(store.list({ host: 'worker-02' }).length, 1)

      // Full-text cross-host search
      const hits = store.searchHistory({ query: 'allkeys-lru redis' })
      assert.equal(hits.length, 1)
      assert.equal(hits[0].sessionId, s1.session.id)
      assert.equal(hits[0].hostLabel, 'deploy@api-01')

      // Cross-host context brief for a new session on worker-02 excludes active id,
      // separates same-host from other hosts, and references MCP history tools.
      const brief = store.buildCrossHostContextBrief({
        excludeHistoryId: 'current-active',
        currentHostKey: 'remote-worker-02',
        currentHostLabel: 'deploy@worker-02',
        hasMcpHistoryTools: true,
        toolPrefix: 'mcp__devterm__'
      })
      assert.match(brief, /Previous Sessions Across All Hosts/)
      assert.match(brief, /Earlier on this host/)
      assert.match(brief, /Sessions on other hosts/)
      assert.match(brief, /deploy@api-01/)
      assert.match(brief, /deploy@worker-02/)
      assert.match(brief, /mcp__devterm__search_agent_history/)
    } finally {
      env.cleanup()
    }
  })
})
