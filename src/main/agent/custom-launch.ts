import { chmodSync, writeFileSync } from 'fs'
import { join } from 'path'
import type { BridgeInfo } from '../mcp/server'
import { splitCommand } from './agent-profiles'
import { resolveBundledNodeBin, type AgentLaunchExtras, type AgentLaunchSpec } from './launch'
import { MCP_STDIO_SOURCE } from './mcp-stdio'
import { createRuntimeDir } from './workspace-dirs'

export interface CustomLaunchSpec extends AgentLaunchSpec {
  /** DevTerm's tools as a stdio MCP server, which every MCP client can start. */
  server: { command: string; args: string[] }
}

/** The relay as one program, for CLIs that take a command instead of a config file. */
function launcherScript(node: string, script: string): { name: string; content: string } {
  if (process.platform === 'win32') {
    const quoted = (path: string) => `"${path.replaceAll('%', '%%')}"`
    return {
      name: 'devterm-tools.cmd',
      content: `@echo off\r\nchcp 65001 >nul\r\n${quoted(node)} ${quoted(script)}\r\n`
    }
  }
  const quoted = (path: string) => `'${path.replaceAll("'", `'\\''`)}'`
  return {
    name: 'devterm-tools',
    content: `#!/bin/sh\nexec ${quoted(node)} ${quoted(script)}\n`
  }
}

/**
 * Connect a custom agent to the MCP bridge. DevTerm doesn't know the CLI, so the
 * operator's `toolArgs` say how it takes an MCP server. The bridge login stays
 * in a private file and never appears on a command line.
 */
export function prepareCustomLaunch(
  toolArgs: string | undefined,
  hostContextMd: string,
  bridge: BridgeInfo,
  extras: AgentLaunchExtras & { dataRoot: string }
): CustomLaunchSpec {
  const cwd = extras.nativeLocal ? extras.spawnCwd : extras.workspaceDir
  if (!cwd) throw new Error('No folder to start the agent in.')
  const node = resolveBundledNodeBin()
  const { dir, cleanup } = createRuntimeDir(extras.dataRoot, 'custom')
  try {
    const script = join(dir, 'devterm-tools.mjs')
    const config = join(dir, 'mcp.json')
    const launcher = launcherScript(node, script)
    const command = join(dir, launcher.name)
    const server = { command: node, args: [script] }
    const write = (path: string, content: string) => writeFileSync(path, content, { mode: 0o600 })
    write(join(dir, 'bridge.json'), JSON.stringify({ url: bridge.url, token: bridge.token }))
    write(script, MCP_STDIO_SOURCE)
    write(
      config,
      JSON.stringify({ mcpServers: { devterm: { type: 'stdio', ...server } } }, null, 2)
    )
    write(command, launcher.content)
    chmodSync(command, 0o700)
    if (!extras.nativeLocal) write(join(cwd, 'AGENTS.md'), hostContextMd)
    return {
      bin: '',
      args: splitCommand(toolArgs ?? '').map((word) =>
        word.replaceAll('{mcp-config}', config).replaceAll('{mcp-command}', command)
      ),
      cwd,
      env: {},
      promptDelivered: false,
      cleanup,
      server
    }
  } catch (err) {
    cleanup()
    throw err
  }
}
