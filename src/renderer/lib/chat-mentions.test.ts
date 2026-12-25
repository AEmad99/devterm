import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  extractInlineMentions,
  findActiveAtTrigger,
  insertMentionAtTrigger,
  pushChatMention,
  subscribeChatMentions
} from './chat-mentions'

describe('chat-mentions', () => {
  it('detects @ triggers at start or after whitespace/punctuation, not inside emails', () => {
    assert.deepEqual(findActiveAtTrigger('@src/ma', 7), { start: 0, end: 7, query: 'src/ma' })
    assert.deepEqual(findActiveAtTrigger('check @app.ts', 13), { start: 6, end: 13, query: 'app.ts' })
    assert.deepEqual(findActiveAtTrigger('(@', 2), { start: 1, end: 2, query: '' })
    assert.equal(findActiveAtTrigger('user@example.com', 16), null)
    assert.equal(findActiveAtTrigger('check @file.ts next', 19), null)
  })

  it('replaces the active @query with the chosen file path and trailing space', () => {
    const trigger = findActiveAtTrigger('fix @man', 8)!
    const res = insertMentionAtTrigger('fix @man', trigger, 'src/main/ssh/manager.ts')
    assert.equal(res.nextText, 'fix @src/main/ssh/manager.ts ')
    assert.equal(res.nextCursor, 'fix @src/main/ssh/manager.ts '.length)
  })

  it('extracts inline @file mentions while ignoring email addresses', () => {
    const mentions = extractInlineMentions(
      'Compare @src/main/ssh/manager.ts with @src/main/ssh/tmux.ts and email dev@example.com'
    )
    assert.deepEqual(mentions, ['src/main/ssh/manager.ts', 'src/main/ssh/tmux.ts'])
  })

  it('routes File Explorer mention pushes to subscribed chat panes', () => {
    const received: string[] = []
    const unsub = subscribeChatMentions('s1', (m) => received.push(m.path))
    assert.equal(pushChatMention('s1', { path: 'src/App.tsx' }), true)
    assert.equal(pushChatMention('other', { path: 'README.md' }), false)
    unsub()
    assert.equal(pushChatMention('s1', { path: 'src/late.tsx' }), false)
    assert.deepEqual(received, ['src/App.tsx'])
  })
})
