import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { AgentChatPart } from '@shared/types'
import {
  describeTool,
  foldFinishedTurn,
  formatDuration,
  groupMessageParts,
  splitMentions,
  summarizeWork,
  thoughtPreview,
  toolAction,
  workRows,
  type ToolPart
} from './chat-timeline'

const tool = (
  name: string,
  summary?: string,
  status: ToolPart['status'] = 'completed'
): ToolPart => ({
  type: 'tool',
  callId: `${name}:${summary}`,
  name,
  summary,
  status
})
const text = (t: string): AgentChatPart => ({ type: 'text', text: t })
const thinking: AgentChatPart = { type: 'thinking', text: 'hm', done: true }

describe('chat-timeline', () => {
  it('classifies the same tool across CLIs and MCP prefixes', () => {
    for (const name of [
      'Bash',
      'run_command',
      'mcp__devterm__run_command',
      'devterm_run_command'
    ]) {
      assert.equal(toolAction(name), 'command', name)
    }
    assert.equal(toolAction('mcp__devterm__browser_click'), 'browser')
    assert.equal(toolAction('WebSearch'), 'web')
    assert.equal(toolAction('MultiEdit'), 'edit')
    assert.equal(toolAction('Grep'), 'code-search')
    assert.equal(toolAction('list_dir'), 'file-search')
    assert.equal(toolAction('search_terminals'), 'code-search')
    assert.equal(toolAction('git_status'), 'other')
  })

  it('describes rows by status and falls back to the tool name', () => {
    assert.deepEqual(describeTool(tool('Bash', 'oc get pods', 'running')), {
      verb: 'Running',
      detail: 'oc get pods'
    })
    assert.deepEqual(describeTool(tool('mcp__devterm__git_status')), {
      verb: 'git status',
      detail: undefined
    })
  })

  it('summarizes a work block, counting each file once', () => {
    assert.equal(
      summarizeWork([
        tool('Read', 'a'),
        tool('Read', 'a'),
        tool('Read', 'b'),
        thinking as never,
        tool('Bash', 'x'),
        tool('Edit', 'a')
      ]),
      'Read 2 files, ran 1 command, changed 1 file'
    )
    assert.equal(summarizeWork([thinking as never]), 'Thought')
  })

  it('folds work above the answer, and nothing when there is no answer', () => {
    const blocks = groupMessageParts([
      thinking,
      tool('Read', 'a'),
      text('note'),
      tool('Bash', 'x'),
      text('done')
    ])
    assert.deepEqual(
      blocks.map((b) => b.kind),
      ['work', 'part', 'work', 'part']
    )
    const { folded, visible } = foldFinishedTurn(blocks)
    assert.equal(folded.length, 3)
    assert.equal(visible.length, 1)
    assert.equal(
      foldFinishedTurn(groupMessageParts([text('a'), tool('Bash', 'x')])).folded.length,
      0
    )
    assert.equal(foldFinishedTurn(groupMessageParts([text('a')])).folded.length, 0)
  })

  it('previews a thought and folds rows that say nothing', () => {
    assert.equal(
      thoughtPreview('**Checking the alert rules**\n\nThe rule fires.'),
      'Checking the alert rules'
    )
    assert.equal(
      thoughtPreview('The rule in `a.py` fires too early. I will read it.'),
      'The rule in a.py fires too early.'
    )
    assert.equal(thoughtPreview(' \n--\n'), '')
    const rows = workRows([
      tool('run_command'),
      tool('run_command'),
      { type: 'thinking', text: ' ', done: true },
      tool('run_command'),
      tool('run_command', 'uptime'),
      tool('run_command', 'uptime')
    ])
    assert.deepEqual(
      rows.map((r) => r.count),
      [3, 1, 1]
    )
  })

  it('formats durations', () => {
    assert.equal(formatDuration(-5), '0s')
    assert.equal(formatDuration(42_400), '42s')
    assert.equal(formatDuration(125_000), '2m 5s')
    assert.equal(formatDuration(3_720_000), '1h 2m')
  })

  it('splits mentions in place without matching longer paths or emails', () => {
    assert.deepEqual(splitMentions('see @src/a.ts, ok', ['src/a.ts']), [
      { text: 'see ' },
      { text: '@src/a.ts', mention: 'src/a.ts' },
      { text: ', ok' }
    ])
    assert.equal(splitMentions('@src/a.tsx', ['src/a.ts']).length, 1)
    assert.equal(splitMentions('me@src/a.ts', ['src/a.ts']).length, 1)
    assert.deepEqual(splitMentions('@a(1)[x] y', ['a(1)[x]'])[0], {
      text: '@a(1)[x]',
      mention: 'a(1)[x]'
    })
  })
})
