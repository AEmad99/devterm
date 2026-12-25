import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { AcpClient, formatAcpToolLabel, type AcpCatalogUpdate } from './acp-client'
import { PiRpcClient } from './pi-rpc'
import { StreamJsonTurnParser } from './stream-json'
import { buildRemoteChatShellCommand, createLineSplitter } from './transport'

describe('chat/transport', () => {
  it('splits LF-delimited frames cleanly across chunks and preserves U+2028/U+2029', () => {
    const lines: string[] = []
    const s = createLineSplitter((l) => lines.push(l))
    s.push('{"a":"hello\u2028world"}\r\n{"b":')
    s.push('2}\n{"c":3}')
    s.flush()
    assert.deepEqual(lines, ['{"a":"hello\u2028world"}', '{"b":2}', '{"c":3}'])
  })

  it('builds quote-safe POSIX and Windows non-interactive SSH exec commands', () => {
    const posix = buildRemoteChatShellCommand({
      os: 'linux',
      cwd: "/srv/app's dir",
      bin: 'claude',
      args: ['-p', '--output-format', 'stream-json', 'explain $(whoami)']
    })
    assert.match(posix, /bash -lc/)
    assert.match(posix, /claude/)
    assert.doesNotMatch(posix, /stty -echo/)

    const win = buildRemoteChatShellCommand({
      os: 'windows',
      cwd: 'C:\\repo',
      bin: 'cursor-agent',
      fallbackBin: 'agent',
      args: ['acp']
    })
    assert.match(win, /powershell\.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand /)
  })
})

describe('PiRpcClient', () => {
  it('streams text, thinking, tools, and completes turn on agent_end', async () => {
    let text = ''
    let thinking = ''
    const tools: Array<{ callId: string; status: string; output?: string }> = []
    let ended = false
    const sentFrames: string[] = []
    let stdoutSink!: (chunk: string) => void

    const client = new PiRpcClient({
      onTextDelta: (d) => {
        text += d
      },
      onThinkingDelta: (d) => {
        thinking += d
      },
      onToolUpsert: (t) => tools.push({ callId: t.callId, status: t.status, output: t.output }),
      onTurnEnd: () => {
        ended = true
      },
      onExit: () => undefined
    })

    await client.attach(({ onStdout }) => {
      stdoutSink = onStdout
      return {
        write: (data) => {
          sentFrames.push(data)
          const parsed = JSON.parse(data.trim()) as { id?: string; type: string }
          if (parsed.type === 'prompt') {
            stdoutSink(
              JSON.stringify({ id: parsed.id, type: 'response', command: 'prompt', success: true }) +
                '\n'
            )
          }
        },
        endInput: () => undefined,
        close: () => undefined
      }
    })

    await client.prompt('hello')
    stdoutSink(
      JSON.stringify({
        type: 'message_update',
        assistantMessageEvent: { type: 'thinking_delta', delta: 'plan...' }
      }) + '\n'
    )
    stdoutSink(
      JSON.stringify({
        type: 'tool_execution_start',
        toolCallId: 'tc1',
        toolName: 'read_file',
        args: { path: 'README.md' }
      }) + '\n'
    )
    stdoutSink(
      JSON.stringify({
        type: 'tool_execution_end',
        toolCallId: 'tc1',
        toolName: 'read_file',
        result: { content: [{ type: 'text', text: '# DevTerm' }] },
        isError: false
      }) + '\n'
    )
    stdoutSink(
      JSON.stringify({
        type: 'message_update',
        assistantMessageEvent: { type: 'text_delta', delta: 'Done!' }
      }) + '\n'
    )
    stdoutSink(JSON.stringify({ type: 'agent_end' }) + '\n')

    assert.equal(sentFrames.length, 1)
    assert.equal(thinking, 'plan...')
    assert.equal(text, 'Done!')
    assert.equal(tools.length, 2)
    assert.equal(tools[1]?.status, 'completed')
    assert.equal(tools[1]?.output, '# DevTerm')
    assert.equal(ended, true)
  })
})

describe('AcpClient', () => {
  it('completes initialize -> session/new -> session/prompt and handles permissions', async () => {
    let text = ''
    let thought = ''
    const tools: string[] = []
    let permReqId = ''
    let stdoutSink!: (chunk: string) => void

    const client = new AcpClient({
      onTextDelta: (d) => {
        text += d
      },
      onThinkingDelta: (d) => {
        thought += d
      },
      onToolUpsert: (t) => tools.push(`${t.name}:${t.status}`),
      onPermissionRequest: (req) => {
        permReqId = req.requestId
        client.respondPermission(req.requestId, req.options[0].optionId)
      },
      onExit: () => undefined
    })

    const sid = await client.start(
      ({ onStdout }) => {
        stdoutSink = onStdout
        return {
          write: (data) => {
            const msg = JSON.parse(data.trim()) as { id?: number; method?: string; result?: unknown }
            if (msg.method === 'initialize') {
              stdoutSink(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } }) + '\n')
            } else if (msg.method === 'session/new') {
              stdoutSink(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'acp-s1' } }) + '\n')
            } else if (msg.method === 'session/prompt') {
              stdoutSink(
                JSON.stringify({
                  jsonrpc: '2.0',
                  method: 'session/update',
                  params: {
                    update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'checking' } }
                  }
                }) + '\n'
              )
              stdoutSink(
                JSON.stringify({
                  jsonrpc: '2.0',
                  method: 'session/update',
                  params: {
                    update: { sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Read file', status: 'in_progress' }
                  }
                }) + '\n'
              )
              stdoutSink(
                JSON.stringify({
                  jsonrpc: '2.0',
                  id: 99,
                  method: 'session/request_permission',
                  params: {
                    toolCall: { title: 'Run npm test' },
                    options: [{ optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' }]
                  }
                }) + '\n'
              )
              stdoutSink(
                JSON.stringify({
                  jsonrpc: '2.0',
                  method: 'session/update',
                  params: {
                    update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'All green.' } }
                  }
                }) + '\n'
              )
              stdoutSink(
                JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } }) + '\n'
              )
            }
          },
          endInput: () => undefined,
          close: () => undefined
        }
      },
      { cwd: '/repo' }
    )

    assert.equal(sid, 'acp-s1')
    const res = await client.prompt('check tests')
    assert.equal(res.stopReason, 'end_turn')
    assert.equal(thought, 'checking')
    assert.equal(text, 'All green.')
    assert.ok(permReqId.length > 0)
    assert.deepEqual(tools, ['Read:running'])
  })

  it('normalizes and deduplicates verbose ACP tool titles and preserves richer names on update', () => {
    assert.deepEqual(
      formatAcpToolLabel(
        'File /C:/Users/ahmed/.gemini/antigravity-cli/mcp/devterm/get_host_context.json',
        'read',
        undefined
      ),
      { name: 'Read', summary: '…/mcp/devterm/get_host_context.json' }
    )
    assert.deepEqual(
      formatAcpToolLabel('MCP Tool get_host_context', 'other', undefined),
      { name: 'get_host_context', summary: undefined }
    )
    assert.deepEqual(
      formatAcpToolLabel('MCP Tool', 'other', undefined, {
        name: 'get_host_context',
        summary: undefined
      }),
      { name: 'get_host_context', summary: undefined }
    )
    assert.deepEqual(
      formatAcpToolLabel('MCP Tool', 'other', undefined),
      { name: 'MCP Tool', summary: undefined }
    )
  })

  it('captures ACP models, configOptions efforts, and available_commands_update', async () => {
    const updates: AcpCatalogUpdate[] = []
    let stdoutSink!: (chunk: string) => void
    const sentMethods: Array<{ method: string; params: Record<string, unknown> }> = []

    const client = new AcpClient({
      onTextDelta: () => undefined,
      onThinkingDelta: () => undefined,
      onToolUpsert: () => undefined,
      onPermissionRequest: () => undefined,
      onCatalogUpdate: (u) => updates.push(u),
      onExit: () => undefined
    })

    await client.start(
      ({ onStdout }) => {
        stdoutSink = onStdout
        return {
          write: (data) => {
            const msg = JSON.parse(data.trim()) as {
              id?: number
              method: string
              params?: Record<string, unknown>
            }
            sentMethods.push({ method: msg.method, params: msg.params ?? {} })
            if (msg.method === 'initialize') {
              stdoutSink(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } }) + '\n')
            } else if (msg.method === 'session/new') {
              stdoutSink(
                JSON.stringify({
                  jsonrpc: '2.0',
                  id: msg.id,
                  result: {
                    sessionId: 'acp-cat',
                    models: {
                      currentModelId: 'gemini-2.5-pro',
                      availableModels: [
                        { modelId: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro' },
                        { modelId: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash' }
                      ]
                    },
                    configOptions: [
                      {
                        id: 'thought_level',
                        name: 'Thinking Level',
                        category: 'thought_level',
                        type: 'select',
                        currentValue: 'medium',
                        options: [
                          { value: 'low', name: 'Low' },
                          { value: 'medium', name: 'Medium' },
                          { value: 'high', name: 'High' }
                        ]
                      }
                    ]
                  }
                }) + '\n'
              )
            } else if (msg.method === 'session/set_model' || msg.method === 'session/set_config_option') {
              stdoutSink(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }) + '\n')
            }
          },
          endInput: () => undefined,
          close: () => undefined
        }
      },
      { cwd: '/repo', model: 'gemini-2.5-flash', effort: 'high' }
    )

    stdoutSink(
      JSON.stringify({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          update: {
            sessionUpdate: 'available_commands_update',
            availableCommands: [
              { name: 'plan', description: 'Create a plan' },
              { name: 'review', description: 'Review changes', input: { hint: '[branch]' } }
            ]
          }
        }
      }) + '\n'
    )

    assert.equal(updates[0]?.model, 'gemini-2.5-pro')
    assert.deepEqual(updates[0]?.availableEfforts, ['low', 'medium', 'high'])
    assert.equal(updates[0]?.availableModels?.length, 2)
    assert.equal(updates.at(-1)?.commands?.[1]?.argsHint, '[branch]')
    assert.ok(sentMethods.some((m) => m.method === 'session/set_model' && m.params.modelId === 'gemini-2.5-flash'))
    assert.ok(
      sentMethods.some(
        (m) => m.method === 'session/set_config_option' && m.params.configId === 'thought_level' && m.params.value === 'high'
      )
    )
  })
})

describe('StreamJsonTurnParser', () => {
  it('parses Claude stream-json deltas, tool_use/tool_result, and session_id', () => {
    let sid = ''
    let text = ''
    let thinking = ''
    const tools: Array<{ callId: string; status: string; output?: string }> = []
    const p = new StreamJsonTurnParser('claude', {
      onSessionId: (s) => (sid = s),
      onTextDelta: (d) => (text += d),
      onThinkingDelta: (d) => (thinking += d),
      onToolUpsert: (t) => tools.push({ callId: t.callId, status: t.status, output: t.output })
    })

    p.feedLine(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'cl-123' }))
    p.feedLine(
      JSON.stringify({
        type: 'stream_event',
        event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'hmm' } }
      })
    )
    p.feedLine(
      JSON.stringify({
        type: 'assistant',
        message: { content: [{ type: 'tool_use', id: 'tu1', name: 'Read', input: { file_path: 'a.ts' } }] }
      })
    )
    p.feedLine(
      JSON.stringify({
        type: 'user',
        message: { content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'ok' }] }
      })
    )
    p.feedLine(
      JSON.stringify({
        type: 'stream_event',
        event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Fixed!' } }
      })
    )
    p.feedLine(JSON.stringify({ type: 'result', result: 'Fixed!', session_id: 'cl-123' }))

    assert.equal(sid, 'cl-123')
    assert.equal(thinking, 'hmm')
    assert.equal(text, 'Fixed!')
    assert.equal(tools.length, 2)
    assert.equal(tools[1]?.status, 'completed')
    assert.equal(tools[1]?.output, 'ok')
  })

  it('parses Codex exec --json thread_id, incremental message text, and commands', () => {
    let sid = ''
    let text = ''
    const tools: Array<{ name: string; status: string }> = []
    const p = new StreamJsonTurnParser('codex', {
      onSessionId: (s) => (sid = s),
      onTextDelta: (d) => (text += d),
      onThinkingDelta: () => undefined,
      onToolUpsert: (t) => tools.push({ name: t.name, status: t.status })
    })

    p.feedLine(JSON.stringify({ type: 'thread.started', thread_id: 'th-456' }))
    p.feedLine(
      JSON.stringify({
        type: 'item.started',
        item: { id: 'c1', type: 'command_execution', command: 'ls -la' }
      })
    )
    p.feedLine(
      JSON.stringify({
        type: 'item.completed',
        item: { id: 'c1', type: 'command_execution', command: 'ls -la', exit_code: 0, aggregated_output: 'a.ts' }
      })
    )
    p.feedLine(JSON.stringify({ type: 'item.updated', item: { id: 'm1', type: 'agent_message', text: 'Hello' } }))
    p.feedLine(
      JSON.stringify({ type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: 'Hello world' } })
    )

    assert.equal(sid, 'th-456')
    assert.equal(text, 'Hello world')
    assert.deepEqual(tools, [
      { name: 'command', status: 'running' },
      { name: 'command', status: 'completed' }
    ])
  })

  it('parses OpenCode, Cursor, Kimi, and Muse fallback streams', () => {
    let ocSid = ''
    let ocText = ''
    const oc = new StreamJsonTurnParser('opencode', {
      onSessionId: (s) => (ocSid = s),
      onTextDelta: (d) => (ocText += d),
      onThinkingDelta: () => undefined,
      onToolUpsert: () => undefined
    })
    oc.feedLine(JSON.stringify({ type: 'text', sessionID: 'oc-1', part: { text: 'Hi from OpenCode' } }))
    assert.equal(ocSid, 'oc-1')
    assert.equal(ocText, 'Hi from OpenCode')

    let kimiText = ''
    let kimiThink = ''
    const kimi = new StreamJsonTurnParser('kimi', {
      onTextDelta: (d) => (kimiText += d),
      onThinkingDelta: (d) => (kimiThink += d),
      onToolUpsert: () => undefined
    })
    kimi.feedLine(
      JSON.stringify({
        role: 'assistant',
        content: [
          { type: 'think', think: 'ponder' },
          { type: 'text', text: 'answer' }
        ]
      })
    )
    assert.equal(kimiThink, 'ponder')
    assert.equal(kimiText, 'answer')

    let museText = ''
    const muse = new StreamJsonTurnParser('muse', {
      onTextDelta: (d) => (museText += d),
      onThinkingDelta: () => undefined,
      onToolUpsert: () => undefined
    })
    muse.feedLine('Plain reply from Muse')
    assert.equal(museText, 'Plain reply from Muse\n')
  })
})
