/**
 * A stdio MCP server that relays to DevTerm's HTTP bridge. It runs under the
 * bundled Node, next to a `bridge.json` with the bridge's address and token.
 * node:http instead of fetch: fetch gives up on a tool call after five minutes.
 */
export const MCP_STDIO_SOURCE = String.raw`import { readFileSync } from 'node:fs'
import { request } from 'node:http'
import { createInterface } from 'node:readline'

const bridge = JSON.parse(readFileSync(new URL('./bridge.json', import.meta.url), 'utf8'))
let sessionId
let protocolVersion
let ready = Promise.resolve()
let started = false
const pending = new Set()

function call(method, body) {
  return new Promise((resolve, reject) => {
    const headers = {
      authorization: 'Bearer ' + bridge.token,
      accept: 'application/json, text/event-stream',
      'content-type': 'application/json'
    }
    if (body) headers['content-length'] = Buffer.byteLength(body)
    if (sessionId) headers['mcp-session-id'] = sessionId
    if (protocolVersion) headers['mcp-protocol-version'] = protocolVersion
    const req = request(bridge.url, { method, headers }, (res) => {
      let text = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => (text += chunk))
      res.on('error', reject)
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }))
    })
    req.on('error', reject)
    req.end(body)
  })
}

const send = (message) => process.stdout.write(JSON.stringify(message) + '\n')

async function relay(message, line) {
  try {
    const res = await call('POST', line)
    if (res.status >= 400) throw new Error('DevTerm answered HTTP ' + res.status)
    if (!res.text) return
    const reply = JSON.parse(res.text)
    if (message.method === 'initialize') {
      sessionId = res.headers['mcp-session-id']
      protocolVersion = reply.result?.protocolVersion
    }
    send(reply)
  } catch (err) {
    if (message.id === undefined || !message.method) return
    const detail = err?.code === 'ECONNREFUSED' ? 'the DevTerm pane was closed' : err?.message
    send({
      jsonrpc: '2.0',
      id: message.id,
      error: { code: -32000, message: 'DevTerm tools are not reachable: ' + detail }
    })
  }
}

let closing = false
async function close() {
  if (closing) return
  closing = true
  const limit = new Promise((resolve) => setTimeout(resolve, 1500))
  await Promise.race([Promise.allSettled([...pending]), limit])
  if (sessionId) await Promise.race([call('DELETE').catch(() => undefined), limit])
  process.exit(0)
}

createInterface({ input: process.stdin })
  .on('line', (line) => {
    if (!line.trim()) return
    let message
    try {
      message = JSON.parse(line)
    } catch {
      send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
      return
    }
    const first = message.method === 'initialize'
    if (first) started = true
    if (!started) {
      // Newer clients probe before the handshake and fall back on this answer.
      if (message.id !== undefined) {
        send({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Method not found' } })
      }
      return
    }
    const task = first ? relay(message, line) : ready.then(() => relay(message, line))
    if (first) ready = task
    pending.add(task)
    void task.finally(() => pending.delete(task))
  })
  .on('close', close)
process.on('SIGTERM', close)
// Ctrl+C belongs to the agent; the relay ends when its input closes.
process.on('SIGINT', () => {})
process.stdout.on('error', () => process.exit(0))
`
