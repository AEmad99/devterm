import { homedir } from 'os'
import { isAbsolute, join } from 'path'
import { isCustomAgentKind, type AgentKind } from '@shared/types'
import { assertAgentBinPath, agentBinLabel, isBinPath } from './agent-bin'
import { agentProfiles, splitCommand } from './agent-profiles'
import { isExistingFile, resolveCached, withBinDirOnPath } from './resolve-cli'

/** How an agent starts once the operator's own start command is applied. */
export interface AgentStart {
  bin: string
  /** Arguments of the operator's command; the agent's own follow them. */
  prefix: string[]
  env: Record<string, string>
}

/** The profile, or a clear error for a custom agent that no longer exists. */
function profileFor(kind: AgentKind) {
  const profile = agentProfiles().get(kind)
  if (!profile && isCustomAgentKind(kind)) {
    throw new Error('This custom agent was deleted. Choose another agent.')
  }
  return profile
}

function commandWords(kind: AgentKind, chat: boolean): string[] {
  const profile = profileFor(kind)
  if (!profile) return []
  if (!chat || !isCustomAgentKind(kind)) return splitCommand(profile.command)
  if (!profile.chatCommand) {
    throw new Error(
      `${profile.name} has no chat command. Use the CLI view, or add one in Settings → DevTerm Agent.`
    )
  }
  return splitCommand(profile.chatCommand)
}

/**
 * A custom agent without tool arguments has no way to reach a host from this
 * computer, so on SSH hosts it can only run there.
 */
export function runsOnlyOnHost(kind: AgentKind): boolean {
  return isCustomAgentKind(kind) && !agentProfiles().get(kind)?.toolArgs
}

/** Find the program of a start command on this computer. */
export async function resolveCommandBin(word: string): Promise<string | undefined> {
  if (!isBinPath(word)) {
    const found = await resolveCached(word, word, word)
    return isBinPath(found) ? found : undefined
  }
  if (!isAbsolute(word)) return undefined
  const names =
    process.platform === 'win32'
      ? [word, `${word}.exe`, `${word}.cmd`, `${word}.bat`].slice(/\.\w+$/.test(word) ? 0 : 1)
      : [word]
  return names.find(isExistingFile)
}

const expandHome = (word: string): string =>
  /^~[\\/]/.test(word) ? join(homedir(), word.slice(2)) : word

/** Apply the operator's command and variables to a launch on this computer. */
export async function resolveLocalStart(
  kind: AgentKind,
  spec: { bin: string; env: Record<string, string> },
  opts?: { chat?: boolean }
): Promise<AgentStart> {
  const [program, ...prefix] = commandWords(kind, opts?.chat === true).map(expandHome)
  const own = agentProfiles().env(kind)
  if (!program) {
    const bin = assertAgentBinPath(kind, spec.bin)
    const env = kind === 'devterm' ? spec.env : withBinDirOnPath(spec.env, bin)
    return { bin, prefix: [], env: { ...env, ...own } }
  }
  const bin = await resolveCommandBin(program)
  if (!bin) {
    throw new Error(
      `The start command of ${agentBinLabel(kind)} was not found: ${program}. ` +
        (isBinPath(program) && !isAbsolute(program)
          ? 'Use the full path.'
          : 'Check it in Settings → DevTerm Agent.')
    )
  }
  return { bin, prefix, env: withBinDirOnPath({ ...spec.env, ...own }, bin) }
}

/**
 * The operator's command and variables for an SSH host. `bin` is unset when the
 * agent's normal command applies.
 */
export function resolveRemoteStart(
  kind: AgentKind,
  opts?: { chat?: boolean }
): { bin?: string; prefix: string[]; env: Record<string, string> } {
  const profile = profileFor(kind)
  const env = profile?.onHosts ? agentProfiles().env(kind) : {}
  if (!profile || (!isCustomAgentKind(kind) && !profile.onHosts)) return { prefix: [], env }
  const [bin, ...prefix] = commandWords(kind, opts?.chat === true)
  return { bin, prefix, env }
}
