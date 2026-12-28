import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  AgentProfileStore,
  setAgentProfileStore,
  splitCommand,
  type SecretCipher
} from './agent-profiles'
import { resolveLocalStart, resolveRemoteStart } from './agent-start'
import { buildRemoteNativeAgentCommand } from './remote-native'
import { buildRemoteChatShellCommand } from './chat/transport'
import { AgentUpdater } from './updates'

const cipher: SecretCipher = {
  encrypt: (v) => `enc:${Buffer.from(v).toString('base64')}`,
  decrypt: (v) => (v.startsWith('enc:') ? Buffer.from(v.slice(4), 'base64').toString() : undefined)
}

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'dt-profiles-'))
  const file = join(dir, 'agent-profiles.json')
  const store = new AgentProfileStore(file, cipher)
  setAgentProfileStore(store)
  const program = join(dir, 'my agent')
  writeFileSync(program, '#!/bin/sh\n')
  chmodSync(program, 0o755)
  return { dir, file, store, program }
}

test('splits a command into words and leaves Windows paths alone', () => {
  assert.deepEqual(splitCommand(`goose session --name "my chat" ''`), [
    'goose',
    'session',
    '--name',
    'my chat',
    ''
  ])
  assert.deepEqual(splitCommand('"C:\\Program Files\\x\\a.exe" -v'), [
    'C:\\Program Files\\x\\a.exe',
    '-v'
  ])
  assert.throws(() => splitCommand('goose "oops'), /without a closing/)
})

test('encrypts values, lists only their names, and keeps them on edit', () => {
  const { file, store } = setup()
  const saved = store.save({
    name: 'Goose',
    command: 'goose session',
    onHosts: false,
    env: [{ name: 'API_KEY', value: 's3cret' }]
  })
  assert.match(saved.kind, /^custom:/)
  assert.deepEqual(saved.envNames, ['API_KEY'])
  assert.ok(!readFileSync(file, 'utf8').includes('s3cret'))
  assert.ok(!JSON.stringify(store.list()).includes('enc:'))

  store.save({ ...saved, name: 'Goose 2', env: [{ name: 'API_KEY' }] })
  const reopened = new AgentProfileStore(file, cipher)
  assert.equal(reopened.get(saved.kind)?.name, 'Goose 2')
  assert.deepEqual(reopened.env(saved.kind), { API_KEY: 's3cret' })

  const unreadable = new AgentProfileStore(file, { ...cipher, decrypt: () => undefined })
  assert.throws(() => unreadable.env(saved.kind), /API_KEY can't be read/)
  store.remove(saved.kind)
  assert.deepEqual(new AgentProfileStore(file, cipher).list(), [])
})

test('refuses entries that could not start', () => {
  const { store } = setup()
  const base = { name: 'A', command: 'a', onHosts: false, env: [] }
  assert.throws(() => store.save({ ...base, name: ' ' }), /name/)
  assert.throws(() => store.save({ ...base, command: '' }), /start command/)
  assert.throws(() => store.save({ ...base, command: 'cd x && a' }), /script/)
  assert.throws(() => store.save({ ...base, command: 'KEY=1 a' }), /Environment variables/)
  assert.throws(() => store.save({ ...base, env: [{ name: 'A;rm', value: 'x' }] }), /not a valid/)
  assert.throws(() => store.save({ ...base, env: [{ name: 'KEY' }] }), /Enter a value/)
  assert.throws(() => store.save({ ...base, kind: 'devterm' as 'claude' }), /Unknown agent/)
  assert.throws(() => store.save({ ...base, kind: 'custom:gone' }), /deleted/)
})

test('starts a custom agent on this computer with its own command', async () => {
  const { store, program } = setup()
  const { kind } = store.save({
    name: 'Mine',
    command: `"${program}" run ~/notes`,
    chatCommand: `"${program}" acp`,
    onHosts: false,
    env: [{ name: 'TOKEN', value: 't' }]
  })
  const cli = await resolveLocalStart(kind, { bin: '', env: {} })
  assert.equal(cli.bin, program)
  assert.deepEqual(cli.prefix, ['run', join(homedir(), 'notes')])
  assert.equal(cli.env.TOKEN, 't')
  const chat = await resolveLocalStart(kind, { bin: '', env: {} }, { chat: true })
  assert.deepEqual(chat.prefix, ['acp'])

  store.save({ kind, name: 'Mine', command: 'no-such-agent-xyz', onHosts: false, env: [] })
  await assert.rejects(resolveLocalStart(kind, { bin: '', env: {} }), /Mine was not found: no-such/)
  await assert.rejects(
    resolveLocalStart(kind, { bin: '', env: {} }, { chat: true }),
    /no chat command/
  )
  store.remove(kind)
  await assert.rejects(resolveLocalStart(kind, { bin: '', env: {} }), /was deleted/)
})

test('changes how a built-in agent starts, here and on hosts only when asked', async () => {
  const { store, program } = setup()
  const entry = {
    kind: 'claude' as const,
    command: `"${program}" --profile work`,
    env: [{ name: 'BASE', value: 'b' }]
  }
  store.save({ ...entry, onHosts: false })
  const local = await resolveLocalStart('claude', { bin: 'claude', env: { A: '1' } })
  assert.equal(local.bin, program)
  assert.deepEqual(local.prefix, ['--profile', 'work'])
  assert.deepEqual({ A: local.env.A, BASE: local.env.BASE }, { A: '1', BASE: 'b' })
  assert.deepEqual(resolveRemoteStart('claude'), { prefix: [], env: {} })

  store.save({ ...entry, onHosts: true })
  assert.deepEqual(resolveRemoteStart('claude'), {
    bin: program,
    prefix: ['--profile', 'work'],
    env: { BASE: 'b' }
  })
})

test('runs a custom agent on an SSH host and keeps its variables here by default', () => {
  const { store } = setup()
  const input = {
    name: 'Mine',
    command: '~/bin/agent ~/task --fast',
    onHosts: false,
    env: [{ name: 'TOKEN', value: 'hush' }]
  }
  const { kind } = store.save(input)
  const command = (os: 'linux' | 'windows') =>
    buildRemoteNativeAgentCommand({ kind, os, cwd: '/srv', start: resolveRemoteStart(kind) })
  const linux = command('linux')
  assert.equal(linux.promptDelivered, false)
  // The whole script is quoted once more for `bash -lc`.
  const script = linux.command.replaceAll(`'\\''`, `'`)
  assert.ok(script.includes(`exec "$HOME"/'bin/agent' "$HOME"/'task' '--fast'`), script)
  assert.ok(!linux.command.includes('hush'))
  assert.ok(!linux.command.includes('MCP bridge'))

  store.save({ ...input, kind, onHosts: true })
  assert.ok(command('linux').command.includes('hush'))
  assert.throws(
    () => buildRemoteNativeAgentCommand({ kind: 'custom:gone', os: 'linux' }),
    /was deleted/
  )
})

test('puts the own arguments before the chat arguments on a host', () => {
  const command = buildRemoteChatShellCommand({
    os: 'linux',
    bin: 'wrap',
    prefix: ['claude'],
    args: ['-p'],
    rootArgs: ['-r']
  }).replaceAll(`'\\''`, `'`)
  assert.ok(command.includes(`exec 'wrap' 'claude' "$@"`), command)
})

test('updates a custom agent with the command the operator typed', async () => {
  const { store, program } = setup()
  const { kind } = store.save({
    name: 'Mine',
    command: `"${program}"`,
    updateCommand: 'echo one && echo two',
    onHosts: false,
    env: []
  })
  const updater = new AgentUpdater({
    fetchText: () => assert.fail('must not look up a version'),
    runningCount: () => 0
  })
  const info = await updater.check(kind)
  assert.deepEqual([info.installed, info.path], [true, program])
  const result = await updater.update(kind)
  assert.equal(result.ok, true)
  assert.match(result.output, /one\s+two/)
})
