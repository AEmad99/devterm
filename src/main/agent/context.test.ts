import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { buildAgentsMd, buildLocalNativeMd, localBrowserToolPrefix } from './context'
import type { HostContext } from '@shared/types'

const local: HostContext = {
  kind: 'local',
  os: 'windows',
  hostname: 'workstation',
  detail: 'Windows'
}

const remote: HostContext = {
  kind: 'remote',
  os: 'linux',
  hostname: 'fleet-01',
  detail: 'Ubuntu'
}

describe('agent briefings', () => {
  it('remote briefing steers through MCP host tools', () => {
    const md = buildAgentsMd(remote, false, '/home/op')
    assert.match(md, /mcp__devterm__run_command/)
    assert.match(md, /Built-in tools are disabled/)
    assert.match(md, /browser_list/)
    assert.doesNotMatch(md, /Windows host/)
  })

  it('Windows remote briefing tells the agent to use PowerShell', () => {
    const md = buildAgentsMd(
      { kind: 'remote', os: 'windows', hostname: 'winbox', detail: 'Windows Server' },
      false,
      'C:\\Users\\Administrator'
    )
    assert.match(md, /Windows host/)
    assert.match(md, /PowerShell/)
    assert.match(md, /Set-Location/)
  })

  it('local native briefing uses builtin tools and does not mention MCP host tools as required', () => {
    const md = buildLocalNativeMd(local, { cwd: 'D:\\projects\\app', browserTools: true })
    assert.match(md, /native coding agent/)
    assert.match(md, /built-in/i)
    assert.match(md, /not registered/)
    assert.ok(md.includes('D:\\projects\\app'))
    assert.match(md, /mcp__devterm__browser_open/)
    assert.match(md, /mcp__devterm__browser_fill/)
    assert.match(md, /first-class/i)
    assert.match(md, /tools \*\*are\*\* registered/)
    assert.match(md, /agent_delegate/)
    assert.match(md, /agent_message/)
    assert.doesNotMatch(md, /not an MCP-connected environment/)
    assert.ok(md.indexOf('In-app browser') < md.indexOf('How to work'))
    assert.doesNotMatch(md, /Built-in tools are disabled/)
  })

  it('local native briefing uses the CLI tool prefix', () => {
    assert.equal(localBrowserToolPrefix('grok'), 'devterm__')
    assert.equal(localBrowserToolPrefix('opencode'), 'devterm_')
    assert.equal(localBrowserToolPrefix('devterm'), 'mcp__devterm__')
    const md = buildLocalNativeMd(local, {
      browserTools: true,
      toolPrefix: localBrowserToolPrefix('grok')
    })
    assert.match(md, /devterm__browser_open/)
    assert.doesNotMatch(md, /mcp__devterm__browser_open/)
  })

  it('local native briefing omits browser tools when disabled', () => {
    const md = buildLocalNativeMd(local, { browserTools: false })
    assert.match(md, /browser tools are disabled/i)
    assert.doesNotMatch(md, /browser_open/)
  })

  it('local native briefing reflects disabled handoff tools', () => {
    const md = buildLocalNativeMd(local, { agentHandoff: false })
    assert.match(md, /handoff tools are disabled/i)
    assert.doesNotMatch(md, /agent_delegate/)
  })

  it('documents cross-host session memory tools in both local and remote briefings', () => {
    const localMd = buildLocalNativeMd(local, { toolPrefix: localBrowserToolPrefix('opencode') })
    assert.match(localMd, /devterm_list_agent_sessions/)
    assert.match(localMd, /devterm_search_agent_history/)
    assert.match(localMd, /devterm_read_agent_session/)

    const remoteMd = buildAgentsMd(remote, false, '/srv/app')
    assert.match(remoteMd, /mcp__devterm__list_agent_sessions/)
    assert.match(remoteMd, /mcp__devterm__search_agent_history/)
    assert.match(remoteMd, /mcp__devterm__read_agent_session/)
  })
})
