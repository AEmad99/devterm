import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { describe, it } from 'node:test'
import type { AgentKind, BuiltinAgentKind } from '@shared/types'
import { buildStreamJsonSpec } from './chat/manager'
import { autoApprovalOption, posixArgsByUser } from './full-access'
import { buildRemoteNativeAgentCommand } from './remote-native'

describe('agent full access', () => {
  it('approves once, and leaves real questions to the operator', () => {
    const once = { optionId: 'o', label: 'Allow once', kind: 'allow_once' as const }
    const always = { optionId: 'a', label: 'Always', kind: 'allow_always' as const }
    const reject = { optionId: 'r', label: 'Reject', kind: 'reject_once' as const }
    assert.equal(autoApprovalOption([always, once, reject]), 'o')
    assert.equal(autoApprovalOption([always, reject]), 'a')
    assert.equal(autoApprovalOption([once, { ...once, optionId: 'plan-b' }, reject]), undefined)
    assert.equal(autoApprovalOption([{ optionId: 'x', label: 'Blue' }, reject]), undefined)
  })

  it('starts every CLI on a remote host without approvals', () => {
    const expected: Partial<Record<BuiltinAgentKind, string>> = {
      claude: '--dangerously-skip-permissions',
      codex: '--dangerously-bypass-approvals-and-sandbox',
      opencode: 'OPENCODE_PERMISSION=',
      kimi: '--auto',
      grok: '--always-approve',
      antigravity: '--dangerously-skip-permissions',
      muse: '--yolo',
      cursor: '--approve-mcps'
    }
    for (const [kind, flag] of Object.entries(expected)) {
      const spec = buildRemoteNativeAgentCommand({ kind: kind as AgentKind, os: 'linux' })
      assert.ok(spec.command.includes(flag), `${kind} needs ${flag}`)
    }
  })

  it('keeps the CLI shell off this computer when the work belongs on a bridged host', () => {
    const args = (kind: AgentKind, isLocalNative: boolean) =>
      buildStreamJsonSpec({ kind, prompt: 'x', isLocalNative }).args
    assert.ok(args('claude', false).includes('--disallowedTools'))
    assert.ok(!args('claude', true).includes('--disallowedTools'))
    assert.ok(args('codex', false).includes('read-only'))
    assert.ok(args('codex', true).includes('--dangerously-bypass-approvals-and-sandbox'))
  })

  it('does not pass Kimi print mode a flag it rejects', () => {
    const { args } = buildStreamJsonSpec({ kind: 'kimi', prompt: 'x', isLocalNative: true })
    assert.equal(args.includes('--yolo') || args.includes('--auto'), false)
  })

  it('picks arguments by login user', { skip: process.platform === 'win32' }, () => {
    const line = posixArgsByUser(["it's", 'user'], ['a b', 'root'])
    const out = execFileSync('sh', ['-c', `${line}; printf '%s|' "$@"`], { encoding: 'utf8' })
    assert.equal(out, process.getuid?.() === 0 ? 'a b|root|' : "it's|user|")
  })
})
