import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { AgentChatToolStatus } from '@shared/types'
import { AcpClient, formatAcpToolLabel } from './acp-client'
import { describeToolInput } from './tool-summary'

describe('describeToolInput', () => {
  it('finds the command inside an Antigravity MCP proxy call', () => {
    const cmd = 'grep -rn "poweredOff"\n  /root/monitoring-app-enhanced'
    const flat = 'grep -rn "poweredOff" /root/monitoring-app-enhanced'
    const wrapped = { ServerName: 'devterm', ToolName: 'run_command', Arguments: { command: cmd } }
    for (const input of [
      wrapped,
      { ...wrapped, Arguments: JSON.stringify(wrapped.Arguments) },
      { CommandLine: cmd, Cwd: '/root' },
      { command: cmd },
      JSON.stringify({ command: cmd })
    ]) {
      const got = describeToolInput(input)
      assert.equal(got.summary, flat)
      assert.equal(got.args, cmd)
    }
    assert.equal(describeToolInput(wrapped).tool, 'run_command')
  })

  it('handles paths, searches, unknown shapes and empty input', () => {
    assert.equal(describeToolInput({ AbsolutePath: '/etc/hosts' }).summary, '/etc/hosts')
    assert.equal(describeToolInput({ path: '/srv', pattern: 'TODO' }).summary, 'TODO')
    assert.equal(describeToolInput({ command: ['bash', '-lc', 'ls'] }).summary, 'bash -lc ls')
    assert.equal(describeToolInput({ ref: 'e12', x: 3 }).summary, 'ref: e12, x: 3')
    assert.deepEqual(describeToolInput({}), { tool: undefined })
    assert.deepEqual(describeToolInput(undefined), { tool: undefined })
  })

  it('prefers the command over a generic ACP title', () => {
    const input = { command: 'oc get pods' }
    for (const title of ['Run command', 'Check the pods', '`oc get pods`']) {
      assert.deepEqual(formatAcpToolLabel(title, 'execute', input), {
        name: 'Run',
        summary: 'oc get pods'
      })
    }
  })

  it('keeps the command when later ACP updates leave it out', () => {
    const seen: { name: string; summary?: string; args?: string; status: AgentChatToolStatus }[] =
      []
    const client = new AcpClient({
      onTextDelta: () => undefined,
      onThinkingDelta: () => undefined,
      onToolUpsert: (t) => seen.push(t),
      onPermissionRequest: () => undefined,
      onExit: () => undefined
    })
    const update = (u: object) =>
      client.handleLine(
        JSON.stringify({
          jsonrpc: '2.0',
          method: 'session/update',
          params: { update: { toolCallId: 'c', ...u } }
        })
      )
    update({
      sessionUpdate: 'tool_call',
      kind: 'execute',
      title: 'MCP Tool run_command',
      status: 'in_progress',
      rawInput: {
        ServerName: 'devterm',
        ToolName: 'run_command',
        Arguments: { command: 'uptime' }
      }
    })
    update({
      sessionUpdate: 'tool_call_update',
      title: 'MCP Tool',
      status: 'completed',
      rawInput: {}
    })
    assert.deepEqual(
      seen.map((t) => [t.name, t.summary, t.args, t.status]),
      [
        ['run_command', 'uptime', 'uptime', 'running'],
        ['run_command', 'uptime', undefined, 'completed']
      ]
    )
  })
})
