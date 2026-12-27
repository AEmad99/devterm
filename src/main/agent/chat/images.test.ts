import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import type { SFTPWrapper } from 'ssh2'
import type { AgentChatImage } from '@shared/types'
import { AcpClient } from './acp-client'
import {
  loadChatImages,
  promptWithImagePaths,
  readChatImage,
  saveChatImage,
  sniffImageType,
  uploadChatImages,
  type LoadedChatImage
} from './images'
import { buildStreamJsonSpec } from './manager'
import { PiRpcClient } from './pi-rpc'

const PNG = Buffer.from('89504e470d0a1a0a00000000', 'hex')
const loaded: LoadedChatImage = {
  id: 'chat-1-aaaaaaaaaaaa.png',
  name: 'shot.png',
  mimeType: 'image/png',
  data: PNG.toString('base64'),
  path: '/data/chat-1-aaaaaaaaaaaa.png'
}
const attached = (id: string): AgentChatImage => ({
  id,
  name: 'shot.png',
  width: 1,
  height: 1,
  thumb: ''
})

describe('chat images on disk', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dt-chat-images-'))
  after(() => rmSync(dir, { recursive: true, force: true }))

  it('stores an image and reads it back', async () => {
    const id = await saveChatImage(dir, PNG)
    assert.match(id, /\.png$/)
    assert.ok(statSync(join(dir, id)).size > 0)
    assert.equal(await readChatImage(dir, id), `data:image/png;base64,${loaded.data}`)
    const [image] = await loadChatImages(dir, [attached(id)])
    assert.equal(image.data, loaded.data)
    assert.equal(image.path, join(dir, id))
  })

  it('refuses other files and ids that point elsewhere', async () => {
    assert.equal(sniffImageType(Buffer.from('<svg/>')), null)
    await assert.rejects(saveChatImage(dir, Buffer.from('#!/bin/sh')), /not a PNG/)
    assert.equal(await readChatImage(dir, '../../settings.json'), null)
    await assert.rejects(loadChatImages(dir, [attached('../secret.png')]), /no longer available/)
  })
})

describe('chat images per agent', () => {
  it('sends Claude image blocks on stdin with the prompt last', () => {
    const spec = buildStreamJsonSpec({
      kind: 'claude',
      prompt: '/review this',
      isLocalNative: true,
      images: [loaded]
    })
    assert.equal(spec.args[spec.args.indexOf('--input-format') + 1], 'stream-json')
    const { message } = JSON.parse(spec.stdinPrompt!)
    assert.equal(message.content[0].source.data, loaded.data)
    assert.deepEqual(message.content[1], { type: 'text', text: '/review this' })
  })

  it('uses the image flags of Codex and OpenCode', () => {
    const common = { prompt: 'look', isLocalNative: true, imagePaths: ['/a.png'] }
    const fresh = buildStreamJsonSpec({ kind: 'codex', ...common }).args
    assert.deepEqual(fresh.slice(-2), ['--image=/a.png', '-'])
    const resumed = buildStreamJsonSpec({ kind: 'codex', nativeSessionId: 's1', ...common }).args
    assert.deepEqual(resumed.slice(-4), ['--image=/a.png', 'resume', 's1', '-'])
    const opencode = buildStreamJsonSpec({ kind: 'opencode', ...common }).args
    assert.deepEqual(opencode.slice(-3), ['--file=/a.png', '--', 'look'])
  })

  it('lists paths for agents without image input', () => {
    assert.equal(promptWithImagePaths('hi', []), 'hi')
    assert.match(promptWithImagePaths('', ['/a.png']), /^Look at .*\n\n.*\n- \/a\.png$/)
  })

  it('sends images over Pi RPC', async () => {
    const frames: Record<string, unknown>[] = []
    const client = new PiRpcClient({
      onTextDelta: () => undefined,
      onThinkingDelta: () => undefined,
      onToolUpsert: () => undefined,
      onTurnEnd: () => undefined,
      onExit: () => undefined
    })
    await client.attach(({ onStdout }) => ({
      write: (raw) => {
        const msg = JSON.parse(raw)
        frames.push(msg)
        onStdout(`${JSON.stringify({ id: msg.id, type: 'response', success: true })}\n`)
      },
      endInput: () => undefined,
      close: () => undefined
    }))
    await client.prompt('look', [loaded])
    assert.deepEqual(frames[0].images, [
      { type: 'image', data: loaded.data, mimeType: 'image/png' }
    ])
  })

  it('sends images over ACP and closes open approvals on stop', async () => {
    const frames: Record<string, any>[] = []
    let out!: (chunk: string) => void
    const client = new AcpClient({
      onTextDelta: () => undefined,
      onThinkingDelta: () => undefined,
      onToolUpsert: () => undefined,
      onPermissionRequest: () => undefined,
      onExit: () => undefined
    })
    await client.start(
      ({ onStdout }) => {
        out = onStdout
        return {
          write: (raw) => {
            const msg = JSON.parse(raw)
            frames.push(msg)
            const result =
              msg.method === 'initialize'
                ? { agentCapabilities: { promptCapabilities: { image: true } } }
                : msg.method === 'session/new'
                  ? { sessionId: 's1' }
                  : undefined
            if (result) out(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result })}\n`)
          },
          endInput: () => undefined,
          close: () => undefined
        }
      },
      { cwd: '/' }
    )
    assert.equal(client.supportsImages, true)
    const turn = client.prompt('look', [loaded])
    const prompt = frames.find((f) => f.method === 'session/prompt')!
    assert.deepEqual(prompt.params.prompt[1], {
      type: 'image',
      data: loaded.data,
      mimeType: 'image/png'
    })
    out(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: 77,
        method: 'session/request_permission',
        params: { sessionId: 's1', options: [{ optionId: 'ok', name: 'OK' }] }
      })}\n`
    )
    client.cancel()
    assert.deepEqual(frames.at(-2)?.result, { outcome: { outcome: 'cancelled' } })
    assert.equal(frames.at(-1)?.method, 'session/cancel')
    out(`${JSON.stringify({ jsonrpc: '2.0', id: prompt.id, result: {} })}\n`)
    await turn
  })

  it('copies images to the host and returns paths in its own form', async () => {
    const written: string[] = []
    const sftp = (home: string) =>
      ({
        realpath: (_p: string, cb: (e: null, r: string) => void) => cb(null, home),
        mkdir: (_p: string, _a: unknown, cb: () => void) => cb(),
        writeFile: (p: string, _d: Buffer, o: { mode: number }, cb: () => void) => {
          written.push(`${p} ${o.mode.toString(8)}`)
          cb()
        }
      }) as unknown as SFTPWrapper
    assert.deepEqual(await uploadChatImages(sftp('/home/ops'), [loaded]), [
      `/home/ops/.devterm-chat-images/${loaded.id}`
    ])
    assert.deepEqual(written, [`/home/ops/.devterm-chat-images/${loaded.id} 600`])
    assert.deepEqual(await uploadChatImages(sftp('/C:/Users/ops'), [loaded]), [
      `C:\\Users\\ops\\.devterm-chat-images\\${loaded.id}`
    ])
  })
})
