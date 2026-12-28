import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { copyText } from './clipboard'

function withBridge(writeText: (text: string) => Promise<void>): void {
  ;(globalThis as Record<string, unknown>).window = { devterm: { clipboard: { writeText } } }
}

test('copyText sends the text to the DevTerm clipboard bridge', async () => {
  const written: string[] = []
  withBridge(async (text) => {
    written.push(text)
  })
  assert.equal(await copyText('oc get pods\n'), true)
  assert.deepEqual(written, ['oc get pods\n'])
})

test('copyText reports a failed write', async () => {
  withBridge(() => Promise.reject(new Error('denied')))
  assert.equal(await copyText('x'), false)
})

test('the renderer never writes through navigator.clipboard, which the window denies', () => {
  const root = join(process.cwd(), 'src/renderer')
  const offenders = readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.tsx?$/.test(file) && !file.endsWith('.test.ts'))
    .filter((file) => /navigator\.clipboard\??\./.test(readFileSync(join(root, file), 'utf8')))
  assert.deepEqual(offenders, [])
})
