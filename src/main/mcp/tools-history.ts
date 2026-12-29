import { z } from 'zod'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type {
  AgentHistoryDetail,
  AgentHistoryFilter,
  AgentHistorySearchHit,
  AgentHistorySession
} from '@shared/types'
import { recordBridgeActivity } from '../ipc/foundation'
import { sanitizeDetail } from './server'
import type { ToolDeps } from './tools'

export interface HistoryToolsDeps {
  list: (filter?: AgentHistoryFilter) => AgentHistorySession[]
  get: (id: string) => Promise<AgentHistoryDetail | null> | AgentHistoryDetail | null
  search: (opts: {
    query: string
    host?: string
    sessionKind?: 'local' | 'remote'
    limit?: number
  }) => AgentHistorySearchHit[]
}

const text = (s: string) => ({ content: [{ type: 'text' as const, text: s }] })
const errorText = (s: string) => ({
  content: [{ type: 'text' as const, text: s }],
  isError: true
})

const MAX_READ_CHARS = 48_000

/**
 * Read-only MCP tools giving any DevTerm agent (local or remote) on-demand
 * access to previous agent sessions and transcripts across ALL hosts.
 */
export function registerHistoryTools(mcp: McpServer, deps: ToolDeps): void {
  const history = deps.history
  if (!history) return
  const { sessionId, policy, confirm } = deps

  const guardRead = async (tool: string, match: string) => {
    const v = await policy.evaluateCommandAsync(sessionId, match)
    if (!v.allow) {
      return errorText(`Blocked by guardrail (policy mode: ${policy.mode}): ${v.reason}.`)
    }
    if (v.needConfirm) {
      recordBridgeActivity({
        sessionId,
        kind: 'approval_request',
        tool,
        detail: sanitizeDetail(match)
      })
      const outcome = await confirm(tool, match)
      recordBridgeActivity({
        sessionId,
        kind: 'approval_outcome',
        tool,
        detail: outcome,
        ok: outcome === 'approved'
      })
      if (outcome === 'timeout') return errorText(`Approval timed out for ${tool}`)
      if (outcome === 'denied') return errorText(`Operator denied: ${match}`)
    }
    return null
  }

  mcp.registerTool(
    'list_agent_sessions',
    {
      description:
        'List previous DevTerm agent sessions across all hosts (this workstation and every SSH host). ' +
        'Use this to discover past investigations, deployments, configs, or chats from any host.',
      inputSchema: {
        host: z
          .string()
          .optional()
          .describe('Optional host name, user@host, or "local" substring filter.'),
        query: z
          .string()
          .optional()
          .describe('Optional filter matching title, host, folder, or summary.'),
        session_kind: z
          .enum(['local', 'remote'])
          .optional()
          .describe('Filter to local workstation or remote SSH hosts.'),
        limit: z
          .number()
          .int()
          .positive()
          .max(100)
          .optional()
          .describe('Maximum number of sessions to return (default 20).')
      }
    },
    async ({ host, query, session_kind, limit }) => {
      const blocked = await guardRead(
        'list_agent_sessions',
        `list_agent_sessions ${host ?? query ?? 'all'}`
      )
      if (blocked) return blocked
      const rows = history
        .list({
          host,
          query,
          sessionKind: session_kind
        })
        .slice(0, Math.min(limit ?? 20, 100))
      if (rows.length === 0) return text('No saved agent sessions match this filter.')
      return text(
        JSON.stringify(
          rows.map((s) => ({
            id: s.id,
            title: s.title,
            host: s.hostLabel,
            sessionKind: s.sessionKind,
            cwd: s.cwd ?? null,
            agent: s.kind,
            updatedAt: new Date(s.updatedAt).toISOString(),
            active: Boolean(s.active),
            entryCount: s.entryCount,
            summary: s.summary ?? s.preview ?? null
          })),
          null,
          2
        )
      )
    }
  )

  mcp.registerTool(
    'search_agent_history',
    {
      description:
        'Search transcripts of previous DevTerm agent sessions across ALL hosts (local and remote SSH). ' +
        'Returns matching excerpts with session id, host, and timestamp.',
      inputSchema: {
        query: z.string().min(1).describe('Keywords or phrase to search for across all transcripts.'),
        host: z.string().optional().describe('Optional host name or "local" to narrow search.'),
        session_kind: z.enum(['local', 'remote']).optional(),
        limit: z
          .number()
          .int()
          .positive()
          .max(50)
          .optional()
          .describe('Maximum matching excerpts to return (default 20).')
      }
    },
    async ({ query, host, session_kind, limit }) => {
      const blocked = await guardRead('search_agent_history', `search_agent_history ${query}`)
      if (blocked) return blocked
      const hits = history.search({
        query,
        host,
        sessionKind: session_kind,
        limit: Math.min(limit ?? 20, 50)
      })
      if (hits.length === 0) return text('No matching entries found in agent session history.')
      return text(
        JSON.stringify(
          hits.map((h) => ({
            sessionId: h.sessionId,
            title: h.title,
            host: h.hostLabel,
            sessionKind: h.sessionKind,
            cwd: h.cwd ?? null,
            agent: h.kind,
            entryKind: h.entryKind,
            ...(h.tool ? { tool: h.tool } : {}),
            at: new Date(h.ts).toISOString(),
            excerpt: h.excerpt
          })),
          null,
          2
        )
      )
    }
  )

  mcp.registerTool(
    'read_agent_session',
    {
      description:
        'Read the transcript and memory summary of a previous DevTerm agent session from any host by its session id.',
      inputSchema: {
        session_id: z
          .string()
          .min(1)
          .describe('Session id returned by list_agent_sessions or search_agent_history.'),
        filter: z
          .enum(['all', 'messages', 'tools'])
          .optional()
          .describe('Entry filter: "all" (default), "messages" (user/assistant), or "tools".'),
        limit: z
          .number()
          .int()
          .positive()
          .max(200)
          .optional()
          .describe('Maximum most-recent entries to return (default 40).')
      }
    },
    async ({ session_id, filter, limit }) => {
      const blocked = await guardRead('read_agent_session', `read_agent_session ${session_id}`)
      if (blocked) return blocked
      const detail = await history.get(session_id)
      if (!detail) return errorText(`Saved agent session not found: ${session_id}`)

      const filtered = detail.entries.filter((e) => {
        if (!filter || filter === 'all') return e.kind !== 'system'
        if (filter === 'messages') {
          return (
            e.kind === 'user_prompt' || e.kind === 'assistant_message' || e.kind === 'summary'
          )
        }
        return e.kind === 'tool_call' || e.kind === 'approval'
      })
      const cap = Math.min(limit ?? 40, 200)
      const slice = filtered.slice(-cap).map((e) => ({
        at: new Date(e.ts).toISOString(),
        kind: e.kind,
        ...(e.tool ? { tool: e.tool } : {}),
        ...(e.ok !== undefined ? { ok: e.ok } : {}),
        text: e.text
      }))
      const payload = JSON.stringify(
        {
          session: {
            id: detail.session.id,
            title: detail.session.title,
            host: detail.session.hostLabel,
            sessionKind: detail.session.sessionKind,
            cwd: detail.session.cwd ?? null,
            agent: detail.session.kind,
            updatedAt: new Date(detail.session.updatedAt).toISOString(),
            summary: detail.session.summary ?? null
          },
          totalEntries: filtered.length,
          entries: slice
        },
        null,
        2
      )
      return text(
        payload.length > MAX_READ_CHARS
          ? `${payload.slice(0, MAX_READ_CHARS)}\n…[truncated at ${MAX_READ_CHARS} chars]`
          : payload
      )
    }
  )
}
