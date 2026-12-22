import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import {
  agentCliCommand,
  expandWindowsEnv,
  parseRegQueryPath,
  pickBestWindowsMatch,
  resolveAgentCli,
  withBinDirOnPath,
  windowsCandidates
} from './resolve-cli'
import { antigravityBinCandidates } from './antigravity-launch'

describe('shared agent CLI resolution', () => {
  it('prefers native .exe over .cmd and .bat shims on Windows', () => {
    assert.equal(
      pickBestWindowsMatch([
        'C:\\npm\\agy',
        'C:\\npm\\agy.bat',
        'C:\\npm\\agy.cmd',
        'C:\\Users\\me\\AppData\\Local\\agy\\bin\\agy.exe'
      ]),
      'C:\\Users\\me\\AppData\\Local\\agy\\bin\\agy.exe'
    )
    assert.equal(
      pickBestWindowsMatch(['C:\\npm\\claude', 'C:\\npm\\claude.cmd']),
      'C:\\npm\\claude.cmd'
    )
    assert.equal(pickBestWindowsMatch([]), undefined)
  })

  it('expands %VAR% references and parses reg query Path output', () => {
    const env = {
      LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local',
      USERPROFILE: 'C:\\Users\\dev'
    }
    assert.equal(
      expandWindowsEnv('%LOCALAPPDATA%\\agy\\bin;%userprofile%\\.local\\bin', env),
      'C:\\Users\\dev\\AppData\\Local\\agy\\bin;C:\\Users\\dev\\.local\\bin'
    )
    const regOut = [
      '',
      'HKEY_CURRENT_USER\\Environment',
      '    Path    REG_EXPAND_SZ    %LOCALAPPDATA%\\agy\\bin;"%USERPROFILE%\\.local\\bin";;',
      ''
    ].join('\r\n')
    assert.deepEqual(parseRegQueryPath(regOut, env), [
      'C:\\Users\\dev\\AppData\\Local\\agy\\bin',
      'C:\\Users\\dev\\.local\\bin'
    ])
  })

  it('includes official Windows and POSIX Antigravity (agy) install paths', () => {
    const winCandidates = antigravityBinCandidates(
      'win32',
      {
        LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local',
        USERPROFILE: 'C:\\Users\\dev',
        APPDATA: 'C:\\Users\\dev\\AppData\\Roaming'
      },
      'C:\\Users\\dev'
    )
    assert.ok(winCandidates.includes('C:\\Users\\dev\\AppData\\Local\\agy\\bin\\agy.exe'))
    assert.ok(winCandidates.includes('C:\\Users\\dev\\.local\\bin\\agy.exe'))
    assert.ok(winCandidates.includes('C:\\Users\\dev\\.gemini\\antigravity-cli\\bin\\agy.exe'))
    assert.ok(winCandidates.includes('C:\\Users\\dev\\AppData\\Roaming\\npm\\agy.cmd'))

    const posixCandidatesList = antigravityBinCandidates('linux', {}, '/home/dev')
    assert.ok(posixCandidatesList.includes('/home/dev/.local/bin/agy'))
    assert.ok(posixCandidatesList.includes('/home/dev/.local/bin/antigravity'))
    assert.ok(posixCandidatesList.includes('/home/dev/.gemini/antigravity-cli/bin/agy'))
    assert.ok(posixCandidatesList.includes('/opt/homebrew/bin/agy'))
    assert.ok(posixCandidatesList.includes('/usr/local/bin/agy'))
  })

  it('falls back to Windows registry Path when current PATH misses', async () => {
    const target = 'D:\\custom-tools\\agy\\agy.exe'
    const resolved = await resolveAgentCli(
      {
        names: ['agy', 'antigravity'],
        candidates: ['C:\\missing\\agy.exe'],
        winFallback: 'agy.exe',
        posixFallback: 'agy'
      },
      {
        platform: 'win32',
        env: {},
        isFile: (p) => p === target,
        lookupWhere: async () => [],
        lookupRegPathDirs: async () => ['D:\\custom-tools\\agy']
      }
    )
    assert.equal(resolved, target)
  })

  it('falls back to POSIX login shell PATH when non-login PATH misses', async () => {
    const target = '/home/dev/.asdf/shims/agy'
    const resolved = await resolveAgentCli(
      {
        names: ['agy', 'antigravity'],
        candidates: ['/home/dev/.local/bin/agy'],
        winFallback: 'agy.exe',
        posixFallback: 'agy'
      },
      {
        platform: 'linux',
        env: { SHELL: '/bin/zsh' },
        isFile: (p) => p === target,
        lookupPosixCommand: async () => undefined,
        lookupPosixLoginCommand: async (name) => (name === 'agy' ? target : undefined)
      }
    )
    assert.equal(resolved, target)
  })

  it('respects filterMatch and rejects directories or non-matching shims', async () => {
    const resolved = await resolveAgentCli(
      {
        names: ['cursor-agent', 'agent'],
        candidates: [],
        filterMatch: (p) => /cursor-agent/i.test(p),
        winFallback: 'cursor-agent.cmd',
        posixFallback: 'cursor-agent'
      },
      {
        platform: 'win32',
        env: {},
        isFile: () => true,
        lookupWhere: async (name) =>
          name === 'agent' ? ['C:\\Users\\dev\\.grok\\bin\\agent.exe'] : [],
        lookupRegPathDirs: async () => []
      }
    )
    assert.equal(resolved, 'cursor-agent.cmd')
  })

  it('returns the platform fallback when nothing exists', async () => {
    const win = await resolveAgentCli(
      {
        names: ['agy'],
        candidates: windowsCandidates(['C:\\none'], ['agy']),
        winFallback: 'agy.exe',
        posixFallback: 'agy'
      },
      {
        platform: 'win32',
        env: {},
        isFile: () => false,
        lookupWhere: async () => [],
        lookupRegPathDirs: async () => []
      }
    )
    assert.equal(win, 'agy.exe')

    const posix = await resolveAgentCli(
      {
        names: ['agy'],
        candidates: ['/none/agy'],
        winFallback: 'agy.exe',
        posixFallback: 'agy'
      },
      {
        platform: 'linux',
        env: {},
        isFile: () => false,
        lookupPosixCommand: async () => undefined,
        lookupPosixLoginCommand: async () => undefined
      }
    )
    assert.equal(posix, 'agy')
  })

  it('prepends resolved binary directory to PATH preserving Windows key casing and deduping', () => {
    const winEnv = withBinDirOnPath(
      {},
      'C:\\Users\\dev\\AppData\\Local\\agy\\bin\\agy.exe',
      { Path: 'C:\\Windows\\System32' },
      'win32'
    )
    assert.equal(winEnv.Path, 'C:\\Users\\dev\\AppData\\Local\\agy\\bin;C:\\Windows\\System32')
    assert.equal(winEnv.PATH, undefined)

    const dedupedWin = withBinDirOnPath(
      {},
      'C:\\Users\\dev\\AppData\\Local\\agy\\bin\\agy.exe',
      { Path: 'c:\\users\\dev\\appdata\\local\\agy\\bin\\;C:\\Windows\\System32' },
      'win32'
    )
    assert.deepEqual(dedupedWin, {})

    const posixEnv = withBinDirOnPath({}, '/home/dev/.local/bin/agy', { PATH: '/usr/bin' }, 'linux')
    assert.equal(posixEnv.PATH, '/home/dev/.local/bin:/usr/bin')
  })

  it('maps agent kinds to their real CLI command names', () => {
    assert.equal(agentCliCommand('antigravity'), 'agy')
    assert.equal(agentCliCommand('cursor'), 'cursor-agent')
    assert.equal(agentCliCommand('claude'), 'claude')
    assert.equal(agentCliCommand('codex'), 'codex')
  })

  it('accepts a real existing file path and preserves unrelated env vars', () => {
    const dir = mkdtempSync(join(tmpdir(), 'devterm-cli-'))
    const file = join(dir, 'agy')
    writeFileSync(file, '#!/bin/sh\n')
    try {
      const env = withBinDirOnPath({ FOO: 'bar' }, file, { PATH: '/usr/bin' }, 'linux')
      assert.equal(env.FOO, 'bar')
      assert.equal(env.PATH, `${dir}:/usr/bin`)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
