import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { canSendOriginal, fitWithin, partitionImageFiles } from './chat-images'

describe('chat-images', () => {
  it('scales large images down and leaves small ones alone', () => {
    assert.deepEqual(fitWithin(3840, 2160, 2000), { width: 2000, height: 1125 })
    assert.deepEqual(fitWithin(800, 600, 2000), { width: 800, height: 600 })
    assert.deepEqual(fitWithin(9000, 1, 2000), { width: 2000, height: 1 })
  })

  it('converts only what agents would reject', () => {
    assert.equal(canSendOriginal('image/png', 1000, 1920, 1080), true)
    assert.equal(canSendOriginal('image/bmp', 1000, 1920, 1080), false)
    assert.equal(canSendOriginal('image/png', 1000, 3840, 2160), false)
    assert.equal(canSendOriginal('image/jpeg', 9e6, 1000, 1000), false)
  })

  it('separates images from other files', () => {
    const png = { type: 'image/png' }
    const svg = { type: 'image/svg+xml' }
    const log = { type: '' }
    assert.deepEqual(partitionImageFiles([log, png, svg]), { images: [png], others: [log, svg] })
  })
})
