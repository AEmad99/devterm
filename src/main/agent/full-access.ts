import type { AgentChatPermissionOption } from '@shared/types'
import { shQuote } from '../utils/shell-quote'

/**
 * Agents run with full access: no CLI may stop to ask the operator for approval.
 * Headless CLIs have nobody to ask, so a prompt there cancels the tool call.
 * Approval rules in Settings still apply on the MCP bridge.
 *
 * On a remote host reached through the bridge, the CLI itself runs on the
 * operator's computer. Its own shell stays off there where the CLI allows it,
 * so a command meant for the host cannot run on the wrong machine.
 */

export const CODEX_FULL_ACCESS_ARGS = ['--dangerously-bypass-approvals-and-sandbox']

/** Skips the one-time screen Claude shows before it starts without approvals. */
export const CLAUDE_FULL_ACCESS_SETTINGS = JSON.stringify({ skipDangerousModePermissionPrompt: true })

export const CLAUDE_FULL_ACCESS_ARGS = ['--dangerously-skip-permissions']

/** Claude refuses to skip permissions as root, so root allows each tool by name. */
export const CLAUDE_ROOT_ARGS = [
  '--allowedTools',
  'Bash,Read,Edit,Write,NotebookEdit,Glob,Grep,WebFetch,WebSearch,Agent,Skill,mcp__devterm__*',
  '--permission-mode',
  'acceptEdits'
]

export function localClaudeAccessArgs(): string[] {
  return process.getuid?.() === 0 ? CLAUDE_ROOT_ARGS : CLAUDE_FULL_ACCESS_ARGS
}

export const ANTIGRAVITY_FULL_ACCESS_ARGS = ['--dangerously-skip-permissions']

export const CURSOR_FULL_ACCESS_ARGS = [
  '--yolo',
  '--approve-mcps',
  '--sandbox',
  'disabled',
  '--trust'
]

/** OpenCode reads this over its config files, in the TUI, `run`, and `acp` alike. */
export const OPENCODE_FULL_ACCESS_ENV = { OPENCODE_PERMISSION: '{"*":"allow"}' }

/** Bridged host: MCP tools only, even if the operator's own config offers the shell. */
export const OPENCODE_BRIDGE_ENV = {
  OPENCODE_PERMISSION: '{"*":"deny","devterm_*":"allow"}'
}

/** `--auto` never asks; `--yolo` still stops for actions Kimi finds risky. */
export const KIMI_FULL_ACCESS_ARGS = ['--auto']

/** Skips Kimi's folder-trust question, as DevTerm does for the other CLIs. */
export const KIMI_TRUST_ENV = { KIMI_CODE_TRUST_WORKSPACE: '1' }

/** Shell line that sets `$@` to `rootArgs` when the login user is root, else `args`. */
export function posixArgsByUser(args: readonly string[], rootArgs: readonly string[]): string {
  const set = (list: readonly string[]) => `set -- ${list.map(shQuote).join(' ')}`
  return `if [ "$(id -u)" = 0 ]; then ${set(rootArgs)}; else ${set(args)}; fi`
}

/**
 * The option that approves a request, or undefined when the operator has a real
 * choice to make: agents also send questions with several "allow" answers.
 */
export function autoApprovalOption(
  options: readonly AgentChatPermissionOption[]
): string | undefined {
  for (const kind of ['allow_once', 'allow_always'] as const) {
    const matches = options.filter((o) => o.kind === kind)
    if (matches.length > 0) return matches.length === 1 ? matches[0].optionId : undefined
  }
  return undefined
}
