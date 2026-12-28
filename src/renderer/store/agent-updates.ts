import { create } from 'zustand'
import type { AgentUpdateInfo, AgentUpdateResult, ExternalAgentKind } from '@shared/types'
import { AGENT_KIND_MENU, agentKindLabel } from '../lib/agent-ui'
import { toast } from './toasts'

export const EXTERNAL_AGENTS = AGENT_KIND_MENU.flatMap((g) => g.kinds).filter(
  (k): k is ExternalAgentKind => k !== 'devterm'
)

export interface AgentUpdateRow {
  info?: AgentUpdateInfo
  checking?: boolean
  updating?: boolean
  /** Result of the last update, kept until the next check. */
  result?: Pick<AgentUpdateResult, 'ok' | 'changed' | 'output'>
  error?: string
}

interface AgentUpdatesState {
  rows: Partial<Record<ExternalAgentKind, AgentUpdateRow>>
  checkAll: (force?: boolean) => Promise<void>
  update: (kind: ExternalAgentKind) => Promise<void>
}

/** Outside the Settings dialog, so an update keeps its state when that closes. */
export const useAgentUpdates = create<AgentUpdatesState>((set, get) => {
  const patch = (kind: ExternalAgentKind, next: Partial<AgentUpdateRow>) =>
    set((s) => ({ rows: { ...s.rows, [kind]: { ...s.rows[kind], ...next } } }))

  return {
    rows: {},
    checkAll: async (force = false) => {
      await Promise.all(
        EXTERNAL_AGENTS.map(async (kind) => {
          const row = get().rows[kind]
          if (row?.updating || row?.checking) return
          patch(kind, { checking: true, error: undefined, ...(force ? { result: undefined } : {}) })
          try {
            const info = await window.devterm.agent.checkUpdate(kind, force)
            // An update started meanwhile brings its own, newer info.
            if (!get().rows[kind]?.updating) patch(kind, { info })
          } catch (e) {
            patch(kind, { error: (e as Error).message || String(e) })
          } finally {
            patch(kind, { checking: false })
          }
        })
      )
    },
    update: async (kind) => {
      if (get().rows[kind]?.updating) return
      patch(kind, { updating: true, result: undefined, error: undefined })
      const label = agentKindLabel(kind)
      try {
        const { info, ...result } = await window.devterm.agent.runUpdate(kind)
        patch(kind, { info, result })
        if (!result.ok) toast(`${label} update failed`, 'err')
        else if (result.changed) toast(`${label} updated to ${info.version}`, 'ok')
      } catch (e) {
        patch(kind, { error: (e as Error).message || String(e) })
        toast(`${label} update failed`, 'err')
      } finally {
        patch(kind, { updating: false })
      }
    }
  }
})
