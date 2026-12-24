import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createPromptInputCapture } from './prompt-capture'

describe('createPromptInputCapture', () => {
  it('captures typed prompts, handles backspace, and strips ANSI/paste escapes', () => {
    const captured: string[] = []
    const { feed } = createPromptInputCapture((p) => captured.push(p))

    // Normal typed prompt with typo + backspace
    feed('check ngix')
    feed('\x7f')
    feed('nx logs\r')

    // Bracketed paste with arrow keys
    feed('\x1b[200~restart worker service\x1b[201~\x1b[A\r')

    assert.deepEqual(captured, ['check nginx logs', 'restart worker service'])
  })

  it('ignores short confirmations, slash commands, and Ctrl+C cancelled input', () => {
    const captured: string[] = []
    const { feed } = createPromptInputCapture((p) => captured.push(p))

    feed('y\r')
    feed('1\r')
    feed('/clear\r')
    feed('aborted prompt\x03\r')
    feed('real question about deployment\r')

    assert.deepEqual(captured, ['real question about deployment'])
  })
})
