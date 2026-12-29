import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { AcpClient, formatAcpToolLabel, type AcpCatalogUpdate } from './acp-client'
import { PiRpcClient } from './pi-rpc'
import { StreamJsonTurnParser } from './stream-json'
import {
  buildRemoteChatShellCommand,
  buildWindowsCmdLine,
  createLineSplitter,
  quoteWindowsCmdArg
} from './transport'
import { acpSubcommandArgs, buildStreamJsonSpec } from './manager'
import { expandWorkflowSlashCommand } from './catalog'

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

  it('resumes an existing ACP session via session/load when loadSession capability is advertised', async () => {
    const sentMethods: Array<{ method: string; params: Record<string, unknown> }> = []
    let stdoutSink!: (chunk: string) => void

    const client = new AcpClient({
      onTextDelta: () => undefined,
      onThinkingDelta: () => undefined,
      onToolUpsert: () => undefined,
      onPermissionRequest: () => undefined,
      onExit: () => undefined
    })

    const sid = await client.start(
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
              stdoutSink(
                JSON.stringify({
                  jsonrpc: '2.0',
                  id: msg.id,
                  result: { protocolVersion: 1, agentCapabilities: { loadSession: true } }
                }) + '\n'
              )
            } else if (msg.method === 'session/load') {
              stdoutSink(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }) + '\n')
            }
          },
          endInput: () => undefined,
          close: () => undefined
        }
      },
      { cwd: '/repo', resumeSessionId: 'prev-acp-42' }
    )

    assert.equal(sid, 'prev-acp-42')
    assert.equal(client.sessionWasLoaded, true)
    assert.ok(sentMethods.some((m) => m.method === 'session/load' && m.params.sessionId === 'prev-acp-42'))
    assert.equal(sentMethods.some((m) => m.method === 'session/new'), false)
  })

  it('falls back cleanly to session/new when session/load fails', async () => {
    const sentMethods: string[] = []
    let stdoutSink!: (chunk: string) => void

    const client = new AcpClient({
      onTextDelta: () => undefined,
      onThinkingDelta: () => undefined,
      onToolUpsert: () => undefined,
      onPermissionRequest: () => undefined,
      onExit: () => undefined
    })

    const sid = await client.start(
      ({ onStdout }) => {
        stdoutSink = onStdout
        return {
          write: (data) => {
            const msg = JSON.parse(data.trim()) as { id?: number; method: string }
            sentMethods.push(msg.method)
            if (msg.method === 'initialize') {
              stdoutSink(
                JSON.stringify({
                  jsonrpc: '2.0',
                  id: msg.id,
                  result: { protocolVersion: 1, agentCapabilities: { loadSession: true } }
                }) + '\n'
              )
            } else if (msg.method === 'session/load') {
              stdoutSink(
                JSON.stringify({
                  jsonrpc: '2.0',
                  id: msg.id,
                  error: { code: -32004, message: 'Session not found' }
                }) + '\n'
              )
            } else if (msg.method === 'session/new') {
              stdoutSink(
                JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'fresh-acp-99' } }) + '\n'
              )
            }
          },
          endInput: () => undefined,
          close: () => undefined
        }
      },
      { cwd: '/repo', resumeSessionId: 'missing-acp-1' }
    )

    assert.equal(sid, 'fresh-acp-99')
    assert.equal(client.sessionWasLoaded, false)
    assert.deepEqual(sentMethods, ['initialize', 'session/load', 'session/new'])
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

  it('parses Claude system/init catalog, Muse JSONL envelopes, and deduplicates Cursor assistant frames', () => {
    let initModel = ''
    const initCmds: string[] = []
    const claude = new StreamJsonTurnParser('claude', {
      onTextDelta: () => undefined,
      onThinkingDelta: () => undefined,
      onToolUpsert: () => undefined,
      onCatalogUpdate: (u) => {
        if (u.model) initModel = u.model
        if (u.commands) initCmds.push(...u.commands.map((c) => c.name))
      }
    })
    claude.feedLine(
      JSON.stringify({
        type: 'system',
        subtype: 'init',
        model: 'claude-opus-5-6',
        slash_commands: ['/review', 'compact']
      })
    )
    assert.equal(initModel, 'claude-opus-5-6')
    assert.deepEqual(initCmds, ['review', 'compact'])

    let museJsonText = ''
    let museJsonThink = ''
    const muse = new StreamJsonTurnParser('muse', {
      onTextDelta: (d) => (museJsonText += d),
      onThinkingDelta: (d) => (museJsonThink += d),
      onToolUpsert: () => undefined
    })
    muse.feedLine(JSON.stringify({ type: 'run.reasoning.delta', payload: { delta: 'think ' } }))
    muse.feedLine(JSON.stringify({ type: 'run.output.delta', payload: { delta: 'hello' } }))
    assert.equal(museJsonThink, 'think ')
    assert.equal(museJsonText, 'hello')

    let cursorText = ''
    const cursor = new StreamJsonTurnParser('cursor', {
      onTextDelta: (d) => (cursorText += d),
      onThinkingDelta: () => undefined,
      onToolUpsert: () => undefined
    })
    cursor.feedLine(
      JSON.stringify({
        type: 'assistant',
        model_call_id: 'mc1',
        timestamp_ms: 1,
        message: { role: 'assistant', content: [{ type: 'text', text: 'Hel' }] }
      })
    )
    cursor.feedLine(
      JSON.stringify({
        type: 'assistant',
        model_call_id: 'mc1',
        timestamp_ms: 2,
        message: { role: 'assistant', content: [{ type: 'text', text: 'lo!' }] }
      })
    )
    // Consolidated frame without timestamp_ms should not duplicate streamed deltas
    cursor.feedLine(
      JSON.stringify({
        type: 'assistant',
        model_call_id: 'mc1',
        message: { role: 'assistant', content: [{ type: 'text', text: 'Hello!' }] }
      })
    )
    assert.equal(cursorText, 'Hello!')
  })
})

describe('chat CLI launch specs and Windows quoting', () => {
  it('builds safe Windows cmd.exe command lines', () => {
    assert.equal(quoteWindowsCmdArg('plain'), '"plain"')
    assert.equal(quoteWindowsCmdArg('a b'), '"a b"')
    assert.equal(quoteWindowsCmdArg('echo %PATH%'), '"echo %%PATH%%"')
    const line = buildWindowsCmdLine('C:\\Program Files\\agent.cmd', ['--model', 'a & b'])
    assert.equal(line, '""C:\\Program Files\\agent.cmd" "--model" "a & b""')
  })

  it('produces valid ACP subcommand args and stream-json specs for all external CLIs', () => {
    assert.deepEqual(acpSubcommandArgs('grok'), ['--no-auto-update', 'agent', 'stdio'])
    assert.deepEqual(acpSubcommandArgs('cursor'), ['acp'])

    const claude = buildStreamJsonSpec({
      kind: 'claude',
      prompt: 'hi\nthere',
      model: 'claude-opus-5-6',
      effort: 'xhigh',
      isLocalNative: true
    })
    assert.equal(claude.stdinPrompt, 'hi\nthere')
    assert.ok(claude.args.includes('--effort'))
    assert.equal(claude.args[claude.args.indexOf('--effort') + 1], 'max')

    const codexResume = buildStreamJsonSpec({
      kind: 'codex',
      prompt: 'continue',
      nativeSessionId: 'cx-123',
      model: 'gpt-6.3-astra',
      effort: 'xhigh',
      isLocalNative: true
    })
    assert.equal(codexResume.stdinPrompt, 'continue')
    assert.deepEqual(codexResume.args.slice(-3), ['resume', 'cx-123', '-'])

    const grok = buildStreamJsonSpec({
      kind: 'grok',
      prompt: 'fix bug',
      isLocalNative: true
    })
    assert.equal(grok.args[grok.args.indexOf('-p') + 1], 'fix bug')
    assert.equal(grok.env?.GROK_FOLDER_TRUST, '0')

    const kimi = buildStreamJsonSpec({
      kind: 'kimi',
      prompt: 'explain',
      nativeSessionId: 'km-1',
      isLocalNative: true
    })
    assert.ok(!kimi.args.includes('--print'))
    assert.equal(kimi.args[kimi.args.indexOf('-p') + 1], 'explain')
    assert.equal(kimi.args[kimi.args.indexOf('--session') + 1], 'km-1')

    const agy = buildStreamJsonSpec({
      kind: 'antigravity',
      prompt: 'check',
      isLocalNative: true
    })
    assert.equal(agy.args[agy.args.indexOf('--output-format') + 1], 'stream-json')

    const muse = buildStreamJsonSpec({
      kind: 'muse',
      prompt: 'ship it',
      isLocalNative: true
    })
    assert.ok(muse.args.includes('--json'))
    assert.equal(muse.env?.MUSE_NO_AUTO_UPDATE, '1')
  })

  it('expands curated workflow slash commands cleanly', () => {
    const expanded = expandWorkflowSlashCommand('review', 'src/main/index.ts', 'claude')
    assert.ok(expanded)
    assert.match(expanded!, /src\/main\/index\.ts/)
    assert.equal(expandWorkflowSlashCommand('unknown-custom-cmd', '', 'claude'), null)
  })
})
