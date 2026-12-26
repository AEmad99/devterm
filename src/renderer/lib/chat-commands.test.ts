import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  filterSlashCommands,
  findActiveSlashTrigger,
  formatEffortShort,
  insertSlashCommand,
  parseSubmittedSlashCommand
} from './chat-commands'
import { mergeCommands, UNDESCRIBED_COMMAND } from '@shared/chat-catalog'
import { resolveEffortBars } from '../components/agent/EffortGlyph'

describe('chat-commands', () => {
  it('detects `/` trigger only at start of prompt or newline without whitespace', () => {
    assert.deepEqual(findActiveSlashTrigger('/', 1), { start: 0, end: 1, query: '' })
    assert.deepEqual(findActiveSlashTrigger('/pl', 3), { start: 0, end: 3, query: 'pl' })
    assert.deepEqual(findActiveSlashTrigger('hello\n/rev', 10), { start: 6, end: 10, query: 'rev' })
    assert.equal(findActiveSlashTrigger('check https://example.com', 25), null)
    assert.equal(findActiveSlashTrigger('/model gpt-5', 12), null)
  })

  it('filters and ranks slash commands by prefix then substring', () => {
    const cmds = [
      { name: 'review', description: 'Review diff', source: 'agent' as const },
      { name: 'plan', description: 'Create a plan', source: 'agent' as const },
      { name: 'security-review', description: 'Security audit', source: 'agent' as const },
      { name: 'clear', description: 'Clear thread', source: 'builtin' as const }
    ]
    assert.deepEqual(
      filterSlashCommands(cmds, 'rev').map((c) => c.name),
      ['review', 'security-review']
    )
    assert.deepEqual(
      filterSlashCommands(cmds, 'diff').map((c) => c.name),
      ['review']
    )
  })

  it('ranks exact, prefix, word start, then loose matches', () => {
    const cmds = ['undebug', 'oc-debug', 'debug-node', 'debug'].map((name) => ({
      name,
      description: 'x',
      source: 'agent' as const
    }))
    assert.deepEqual(
      filterSlashCommands(cmds, 'debug').map((c) => c.name),
      ['debug', 'debug-node', 'oc-debug', 'undebug']
    )
  })

  it('keeps file commands first and borrows a missing description', () => {
    const merged = mergeCommands(
      [
        { name: 'deploy', description: 'Mine', source: 'agent', scope: 'project' },
        { name: '/review', description: UNDESCRIBED_COMMAND, source: 'agent' }
      ],
      [{ name: 'review', description: 'Review a diff', argsHint: '[target]', source: 'agent' }]
    )
    assert.equal(merged[0].name, 'deploy')
    const review = merged.filter((c) => c.name === 'review')
    assert.equal(review.length, 1)
    assert.equal(review[0].description, 'Review a diff')
    assert.equal(review[0].argsHint, '[target]')
  })

  it('inserts command cleanly and parses submitted commands', () => {
    const trigger = findActiveSlashTrigger('/pl', 3)!
    assert.deepEqual(insertSlashCommand('/pl', trigger, 'plan'), {
      nextText: '/plan ',
      nextCursor: 6
    })
    assert.deepEqual(parseSubmittedSlashCommand('/model claude-sonnet-4-5'), {
      name: 'model',
      args: 'claude-sonnet-4-5'
    })
    assert.deepEqual(parseSubmittedSlashCommand('/clear'), { name: 'clear', args: '' })
    assert.equal(parseSubmittedSlashCommand('explain /clear'), null)
  })

  it('formats effort labels and rising bar glyphs', () => {
    assert.equal(formatEffortShort('medium'), 'Medium')
    assert.equal(formatEffortShort('xhigh'), 'XHigh')
    assert.deepEqual(resolveEffortBars(['off', 'low', 'medium', 'high'], 'off'), {
      count: 3,
      filled: 0,
      special: null
    })
    assert.deepEqual(resolveEffortBars(['off', 'low', 'medium', 'high'], 'medium'), {
      count: 3,
      filled: 2,
      special: null
    })
  })
})
