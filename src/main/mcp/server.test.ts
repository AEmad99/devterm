import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { McpBridge } from './server'
import { Policy } from './policy'
import { LocalHostBackend, localContext } from '../agent/host-backend'

function createBridge(): McpBridge {
  return new McpBridge({
    sessionId: 'test-mcp-bridge',
    host: new LocalHostBackend(),
    getContext: () => localContext(),
    hostDown: () => false,
    airGapped: false,
    policy: new Policy('full'),
    confirm: async () => 'approved',
    hostTools: false
  })
}

describe('McpBridge Streamable HTTP compatibility', () => {
  it('accepts initialize + tools/list even when POST Accept omits text/event-stream', async () => {
    const bridge = createBridge()
    const info = await bridge.start()
    try {
      const initRes = await fetch(info.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${info.token}`
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'compat-test', version: '1.0.0' }
          }
        })
      })
      assert.equal(initRes.status, 200)
      const sessionId = initRes.headers.get('mcp-session-id')
      assert.ok(sessionId)

      const listRes = await fetch(info.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: '*/*',
          Authorization: `Bearer ${info.token}`,
          'Mcp-Session-Id': sessionId
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/list',
          params: {}
        })
      })
      assert.equal(listRes.status, 200)
      const listJson = (await listRes.json()) as { result?: { tools?: unknown[] } }
      assert.ok(Array.isArray(listJson.result?.tools))
    } finally {
      await bridge.stop()
    }
  })

  it('returns 405 for sessionless GET and 404 for unknown sessions', async () => {
    const bridge = createBridge()
    const info = await bridge.start()
    try {
      const getNoSession = await fetch(info.url, {
        method: 'GET',
        headers: { Authorization: `Bearer ${info.token}` }
      })
      assert.equal(getNoSession.status, 405)

      const getUnknown = await fetch(info.url, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${info.token}`,
          'Mcp-Session-Id': 'does-not-exist'
        }
      })
      assert.equal(getUnknown.status, 404)

      const postUnknown = await fetch(info.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${info.token}`,
          'Mcp-Session-Id': 'does-not-exist'
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} })
      })
      assert.equal(postUnknown.status, 404)

      const deleteUnknown = await fetch(info.url, {
        method: 'DELETE',
        headers: {
          Authorization: `Bearer ${info.token}`,
          'Mcp-Session-Id': 'does-not-exist'
        }
      })
      assert.equal(deleteUnknown.status, 404)
    } finally {
      await bridge.stop()
    }
  })

  it('handles batched initialize without Accept and rejects invalid bearer without marking connected', async () => {
    const states: string[] = []
    const bridge = new McpBridge(
      {
        sessionId: 'test-mcp-batch',
        host: new LocalHostBackend(),
        getContext: () => localContext(),
        hostDown: () => false,
        airGapped: false,
        policy: new Policy('full'),
        confirm: async () => 'approved',
        hostTools: false
      },
      (s) => states.push(s.state)
    )
    const info = await bridge.start()
    try {
      const badAuth = await fetch(info.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer wrong' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'bad-auth', version: '1.0.0' }
          }
        })
      })
      assert.equal(badAuth.status, 401)
      assert.equal(states.includes('connected'), false)

      const batchRes = await fetch(info.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${info.token}`
        },
        body: JSON.stringify([
          {
            jsonrpc: '2.0',
            id: 1,
            method: 'initialize',
            params: {
              protocolVersion: '2025-03-26',
              capabilities: {},
              clientInfo: { name: 'batch-test', version: '1.0.0' }
            }
          }
        ])
      })
      assert.equal(batchRes.status, 200)
      assert.ok(batchRes.headers.get('mcp-session-id'))
      assert.equal(states.includes('connected'), true)
    } finally {
      await bridge.stop()
    }
  })

  it('allows loopback Origin headers with valid auth and rejects external Origins', async () => {
    const bridge = createBridge()
    const info = await bridge.start()
    try {
      const body = JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'origin-test', version: '1.0.0' }
        }
      })

      const external = await fetch(info.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Origin: 'https://evil.example',
          Authorization: `Bearer ${info.token}`
        },
        body
      })
      assert.equal(external.status, 403)

      const loopback = await fetch(info.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Origin: 'http://localhost:5173',
          Authorization: `Bearer ${info.token}`
        },
        body
      })
      assert.equal(loopback.status, 200)
      assert.ok(loopback.headers.get('mcp-session-id'))
    } finally {
      await bridge.stop()
    }
  })

  it('stays connected after a GET SSE stream closes while the session transport remains active', async () => {
    const bridge = createBridge()
    const info = await bridge.start()
    try {
      const initRes = await fetch(info.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${info.token}`
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'sse-test', version: '1.0.0' }
          }
        })
      })
      assert.equal(initRes.status, 200)
      const sessionId = initRes.headers.get('mcp-session-id')
      assert.ok(sessionId)
      assert.equal(bridge.getStatus().state, 'connected')

      const ac = new AbortController()
      const ssePromise = fetch(info.url, {
        method: 'GET',
        headers: {
          Accept: 'text/event-stream',
          Authorization: `Bearer ${info.token}`,
          'Mcp-Session-Id': sessionId
        },
        signal: ac.signal
      }).catch(() => undefined)
      await new Promise((r) => setTimeout(r, 80))
      ac.abort()
      await ssePromise
      await new Promise((r) => setTimeout(r, 50))

      assert.equal(bridge.getStatus().state, 'connected')
    } finally {
      await bridge.stop()
    }
  })
})
