import { create } from 'zustand'
import {
  EXTERNAL_AGENT_KINDS,
  isCustomAgentKind,
  type AgentKind,
  type AgentProfile,
  type AgentSurfaceMode,
  type CustomAgentKind
} from '@shared/types'
import { useSettings } from './settings'

interface CustomAgentsState {
  /** Custom agents and changed start commands. Holds no variable values. */
  profiles: AgentProfile[]
}

export const useCustomAgents = create<CustomAgentsState>(() => ({ profiles: [] }))

/** Load once before the first paint, then follow changes from any window. */
export async function loadCustomAgents(): Promise<void> {
  const apply = (profiles: AgentProfile[]) => {
    useCustomAgents.setState({ profiles })
    const { agentKind, setAgentKind } = useSettings.getState()
    if (isCustomAgentKind(agentKind) && !profiles.some((p) => p.kind === agentKind)) {
      setAgentKind('devterm')
    }
  }
  window.devterm.agentProfiles.onChange(apply)
  try {
    apply(await window.devterm.agentProfiles.list())
  } catch {
    /* the built-in agents still work */
  }
}

export function customAgent(kind: AgentKind): AgentProfile | undefined {
  return useCustomAgents.getState().profiles.find((p) => p.kind === kind)
}

export function customAgentName(kind: AgentKind): string {
  return customAgent(kind)?.name ?? 'Custom agent'
}

/** True for a custom agent that can't use DevTerm's tools, so on SSH it only runs on the host. */
export function runsOnlyOnHost(kind: AgentKind): boolean {
  return isCustomAgentKind(kind) && !customAgent(kind)?.toolArgs
}

export interface AgentKindGroup {
  group: string
  kinds: AgentKind[]
}

/** Every agent the operator can pick. `chatOnly` leaves out agents without a chat view. */
export function useAgentKindMenu(chatOnly = false): AgentKindGroup[] {
  const profiles = useCustomAgents((s) => s.profiles)
  const custom = profiles
    .filter((p) => isCustomAgentKind(p.kind) && (!chatOnly || p.chatCommand))
    .map((p) => p.kind as CustomAgentKind)
  return [
    { group: 'Built in', kinds: ['devterm'] },
    { group: 'External CLI', kinds: [...EXTERNAL_AGENT_KINDS] },
    ...(custom.length > 0 ? [{ group: 'Custom', kinds: custom }] : [])
  ]
}

/** The view an agent opens in: one without a chat command only has its own terminal. */
export function agentSurface(kind: AgentKind, preferred?: AgentSurfaceMode): AgentSurfaceMode {
  if (isCustomAgentKind(kind) && !customAgent(kind)?.chatCommand) return 'terminal'
  return preferred ?? 'chat'
}
