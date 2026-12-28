import { randomUUID } from 'crypto'
import { chmodSync, readFileSync, renameSync, writeFileSync } from 'fs'
import {
  isBuiltinAgentKind,
  isCustomAgentKind,
  type AgentKind,
  type AgentProfile,
  type AgentProfileInput
} from '@shared/types'

/**
 * Agents the operator added in Settings, and changed start commands for the
 * built-in CLIs. Variable values are encrypted at rest and only decrypted when
 * an agent starts.
 */
export interface SecretCipher {
  encrypt(value: string): string
  /** Undefined when the value can no longer be read (moved profile, new key). */
  decrypt(stored: string): string | undefined
}

type StoredProfile = Omit<AgentProfile, 'envNames'> & { env: Record<string, string> }

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/
const SHELL_OPERATORS = new Set(['&&', '||', '|', ';', '>', '>>', '<', '&'])

/**
 * Split a start command into program and arguments. Quotes group words and
 * backslashes are literal, so Windows paths can be pasted as they are.
 */
export function splitCommand(line: string): string[] {
  const words: string[] = []
  let word = ''
  let open = false
  let quote = ''
  for (const ch of line.trim()) {
    if (quote) {
      if (ch === quote) quote = ''
      else word += ch
    } else if (ch === '"' || ch === "'") {
      quote = ch
      open = true
    } else if (/\s/.test(ch)) {
      if (open) words.push(word)
      word = ''
      open = false
    } else {
      word += ch
      open = true
    }
  }
  if (quote) throw new Error(`The command has an opening ${quote} without a closing one.`)
  if (open) words.push(word)
  return words
}

/** Commands start without a shell, so shell syntax would silently do nothing. */
function checkCommand(label: string, line: string): string {
  const command = line.trim()
  if (/[\r\n]/.test(command)) throw new Error(`${label} must be a single line.`)
  const words = splitCommand(command)
  if (words.length > 0 && !words[0]) throw new Error(`${label} has no program name.`)
  if (words[0] && /^[A-Za-z_]\w*=/.test(words[0])) {
    throw new Error(`${label} starts with a variable. Add it under Environment variables instead.`)
  }
  const operator = words.find((w) => SHELL_OPERATORS.has(w))
  if (operator) {
    throw new Error(`${label} can't use ${operator}. Put the steps in a script and start that.`)
  }
  return command
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '')

function isProfileKind(value: unknown): value is AgentProfile['kind'] {
  return isCustomAgentKind(value) || (isBuiltinAgentKind(value) && value !== 'devterm')
}

export class AgentProfileStore {
  private profiles: StoredProfile[] = []

  constructor(
    private file?: string,
    private cipher?: SecretCipher
  ) {
    if (file) this.profiles = this.read(file)
  }

  list(): AgentProfile[] {
    return this.profiles.map(({ env, ...rest }) => ({ ...rest, envNames: Object.keys(env) }))
  }

  get(kind: AgentKind): AgentProfile | undefined {
    return this.list().find((p) => p.kind === kind)
  }

  /** Decrypted variables, for the moment an agent starts. */
  env(kind: AgentKind): Record<string, string> {
    const stored = this.profiles.find((p) => p.kind === kind)?.env ?? {}
    return Object.fromEntries(
      Object.entries(stored).map(([name, value]) => {
        const plain = this.cipher?.decrypt(value)
        if (plain === undefined) {
          throw new Error(
            `The saved value of ${name} can't be read on this computer. Enter it again in Settings → DevTerm Agent.`
          )
        }
        return [name, plain]
      })
    )
  }

  save(input: AgentProfileInput): AgentProfile {
    if (input.kind !== undefined && !isProfileKind(input.kind)) throw new Error('Unknown agent.')
    const kind = input.kind ?? (`custom:${randomUUID()}` as const)
    const existing = this.profiles.find((p) => p.kind === kind)
    if (input.kind && isCustomAgentKind(kind) && !existing) {
      throw new Error('This custom agent was deleted.')
    }

    const env: Record<string, string> = {}
    for (const { name: rawName, value } of input.env ?? []) {
      const name = text(rawName).trim()
      if (!name && !value) continue
      if (!ENV_NAME.test(name)) {
        throw new Error(
          `"${name}" is not a valid variable name. Use letters, numbers and underscores.`
        )
      }
      if (value !== undefined) env[name] = this.encrypt(text(value))
      else if (existing?.env[name] !== undefined) env[name] = existing.env[name]
      else throw new Error(`Enter a value for ${name}.`)
    }

    const command = checkCommand('The start command', text(input.command))
    const next: StoredProfile = { kind, command, onHosts: input.onHosts === true, env }
    if (isCustomAgentKind(kind)) {
      const name = text(input.name).replace(/\s+/g, ' ').trim().slice(0, 40)
      if (!name) throw new Error('Enter a name for the agent.')
      if (!command) throw new Error('Enter a start command.')
      next.name = name
      const chatCommand = checkCommand('The chat command', text(input.chatCommand))
      if (chatCommand) next.chatCommand = chatCommand
      const toolArgs = text(input.toolArgs).trim()
      if (toolArgs) {
        if (/[\r\n]/.test(toolArgs)) throw new Error('The tool arguments must be a single line.')
        splitCommand(toolArgs)
        if (!/\{mcp-(config|command)\}/.test(toolArgs)) {
          throw new Error('The tool arguments must contain {mcp-config} or {mcp-command}.')
        }
        next.toolArgs = toolArgs
      }
      const updateCommand = text(input.updateCommand).trim()
      if (updateCommand) next.updateCommand = updateCommand
    } else if (!command && Object.keys(env).length === 0) {
      throw new Error('Enter a start command or a variable.')
    }

    this.write(
      existing ? this.profiles.map((p) => (p === existing ? next : p)) : [...this.profiles, next]
    )
    return this.get(kind) as AgentProfile
  }

  remove(kind: AgentKind): void {
    this.write(this.profiles.filter((p) => p.kind !== kind))
  }

  private encrypt(value: string): string {
    if (!this.cipher) throw new Error('Secret storage is not available.')
    return this.cipher.encrypt(value)
  }

  private read(file: string): StoredProfile[] {
    let list: unknown
    try {
      list = (JSON.parse(readFileSync(file, 'utf8')) as { profiles?: unknown }).profiles
    } catch {
      return []
    }
    if (!Array.isArray(list)) return []
    return list.flatMap((raw: Partial<StoredProfile> | null) => {
      if (!raw || !isProfileKind(raw.kind)) return []
      const env = Object.entries(raw.env ?? {}).filter(
        ([name, value]) => ENV_NAME.test(name) && typeof value === 'string'
      )
      return [
        {
          kind: raw.kind,
          ...(raw.name ? { name: text(raw.name) } : {}),
          command: text(raw.command),
          ...(raw.chatCommand ? { chatCommand: text(raw.chatCommand) } : {}),
          ...(raw.toolArgs ? { toolArgs: text(raw.toolArgs) } : {}),
          ...(raw.updateCommand ? { updateCommand: text(raw.updateCommand) } : {}),
          onHosts: raw.onHosts === true,
          env: Object.fromEntries(env)
        }
      ]
    })
  }

  private write(profiles: StoredProfile[]): void {
    if (this.file) {
      const tmp = `${this.file}.tmp`
      writeFileSync(tmp, JSON.stringify({ version: 1, profiles }, null, 2), { mode: 0o600 })
      renameSync(tmp, this.file)
      try {
        chmodSync(this.file, 0o600)
      } catch {
        /* not supported here */
      }
    }
    this.profiles = profiles
  }
}

let current = new AgentProfileStore()

export function agentProfiles(): AgentProfileStore {
  return current
}

export function setAgentProfileStore(store: AgentProfileStore): void {
  current = store
}

export function customAgentName(kind: AgentKind): string {
  return current.get(kind)?.name ?? 'Custom agent'
}
