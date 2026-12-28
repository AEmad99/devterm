import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import { attachChatFile, filesToPaste, folderNames } from './chat-files'

const saved: string[] = []
const useBridge = (path: string) => {
  ;(globalThis as { window?: unknown }).window = {
    devterm: {
      agentChat: {
        pathForFile: () => path,
        saveFile: async (name: string) => {
          saved.push(name)
          return `file-1-${name}`
        }
      }
    }
  }
}

describe('chat-files', () => {
  afterEach(() => {
    delete (globalThis as { window?: unknown }).window
    saved.length = 0
  })

  it('pastes copied files and screenshots, but not the picture Office adds to text', () => {
    const shot = { path: '' }
    const copied = { path: '/tmp/a.log' }
    const pathOf = (f: { path: string }) => f.path
    assert.deepEqual(filesToPaste([shot], '', pathOf), [shot])
    assert.deepEqual(filesToPaste([shot], 'Quarterly report', pathOf), [])
    assert.deepEqual(filesToPaste([copied], '/tmp/a.log', pathOf), [copied])
  })

  it('finds folders among dropped items', () => {
    const item = (name: string, isDirectory: boolean) => ({
      kind: 'file',
      webkitGetAsEntry: () => ({ name, isDirectory })
    })
    const items = [item('logs', true), item('a.log', false), { kind: 'string' }]
    assert.deepEqual([...folderNames({ items } as unknown as DataTransfer)], ['logs'])
  })

  it('uses the original on this computer and a copy everywhere else', async () => {
    const file = new File(['hello'], 'a.log')
    useBridge('/tmp/a.log')
    assert.deepEqual(await attachChatFile(file, { inPlace: true, isDir: false }), {
      id: '/tmp/a.log',
      name: 'a.log',
      path: '/tmp/a.log',
      isDir: false,
      size: 5
    })
    assert.deepEqual(saved, [])
    const copy = await attachChatFile(file, { inPlace: false, isDir: false })
    assert.deepEqual(copy, { id: 'file-1-a.log', name: 'a.log', size: 5 })
    await assert.rejects(attachChatFile(file, { inPlace: false, isDir: true }), /is a folder/)
  })
})
