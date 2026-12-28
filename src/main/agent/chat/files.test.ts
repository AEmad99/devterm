import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { after, describe, it } from 'node:test'
import type { SFTPWrapper } from 'ssh2'
import {
  localFilePaths,
  promptWithFiles,
  safeFileName,
  saveChatFile,
  uploadChatFiles
} from './files'

describe('chat files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dt-chat-files-'))
  after(() => rmSync(dir, { recursive: true, force: true }))

  it('keeps names readable but safe', () => {
    assert.equal(safeFileName('pod logs (1).txt'), 'pod_logs_1_.txt')
    assert.equal(safeFileName('../../etc/passwd'), 'passwd')
    assert.equal(safeFileName('C:\\temp\\تقرير.pdf'), 'تقرير.pdf')
    assert.equal(safeFileName('$(reboot);'), '_reboot_')
    assert.equal(safeFileName('...'), 'file')
    const long = safeFileName(`${'a'.repeat(300)}.tar.gz`)
    assert.equal(long.length, 50)
    assert.ok(long.endsWith('.tar.gz'))
  })

  it('stores a copy, or uses the original where it is', async () => {
    const id = await saveChatFile(dir, 'values.yaml', Buffer.from('replicas: 3'))
    const original = join(dir, 'original.txt')
    writeFileSync(original, 'x')
    const [copy, inPlace] = await localFilePaths(dir, [
      { id, name: 'values.yaml' },
      { id: original, name: 'original.txt', path: original }
    ])
    assert.equal(readFileSync(copy, 'utf8'), 'replicas: 3')
    assert.equal(inPlace, original)
  })

  it('refuses missing files and ids that point elsewhere', async () => {
    writeFileSync(join(dir, 'secret'), 'x')
    for (const id of ['secret', '../secret', 'file-1-aaaaaaaaaaaa-../secret']) {
      await assert.rejects(localFilePaths(dir, [{ id, name: 'a.txt' }]), /a\.txt is no longer/)
    }
  })

  it('removes copies older than 30 days and nothing else', async () => {
    const old = join(dir, 'file-1000-aaaaaaaaaaaa-old.txt')
    writeFileSync(old, 'x')
    await saveChatFile(dir, 'new.txt', Buffer.from('x'))
    for (let i = 0; i < 50 && existsSync(old); i++) await new Promise((r) => setTimeout(r, 10))
    assert.equal(existsSync(old), false)
    assert.ok(existsSync(join(dir, 'secret')))
  })

  it('copies files to the host and returns paths in its own form', async () => {
    const id = await saveChatFile(dir, 'pod.log', Buffer.from('boom'))
    const put: string[] = []
    const removed: string[] = []
    const sftp = (home: string) =>
      ({
        realpath: (_p: string, cb: (e: null, r: string) => void) => cb(null, home),
        mkdir: (_p: string, _a: unknown, cb: () => void) => cb(),
        readdir: (_p: string, cb: (e: null, l: { filename: string }[]) => void) =>
          cb(null, [{ filename: 'file-1000-aaaaaaaaaaaa-old.txt' }, { filename: 'notes.txt' }]),
        unlink: (p: string) => removed.push(basename(p)),
        fastPut: (from: string, to: string, o: { mode: number }, cb: () => void) => {
          put.push(`${readFileSync(from, 'utf8')} ${to} ${o.mode.toString(8)}`)
          cb()
        }
      }) as unknown as SFTPWrapper
    const files = [{ id, name: 'pod.log' }]
    const target = `/home/ops/.devterm-chat-files/${id}`
    assert.deepEqual(await uploadChatFiles(sftp('/home/ops'), dir, files), [target])
    assert.deepEqual(put, [`boom ${target} 600`])
    assert.deepEqual(removed, ['file-1000-aaaaaaaaaaaa-old.txt'])
    assert.deepEqual(await uploadChatFiles(sftp('/C:/Users/ops'), dir, files), [
      `C:\\Users\\ops\\.devterm-chat-files\\${id}`
    ])
  })

  it('never sends a path on this computer to a host', async () => {
    const file = { id: join(dir, 'secret'), name: 'secret', path: join(dir, 'secret') }
    await assert.rejects(uploadChatFiles({} as SFTPWrapper, dir, [file]), /no longer available/)
  })

  it('keeps the message first so slash commands still work', () => {
    assert.equal(promptWithFiles('hi', []), 'hi')
    assert.match(promptWithFiles('/review', ['/a b.txt']), /^\/review\n\n[\s\S]*- \/a b\.txt$/)
    assert.match(promptWithFiles('', ['/a']), /^Look at the attached file/)
  })
})
