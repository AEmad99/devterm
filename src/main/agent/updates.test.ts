import assert from 'node:assert/strict'
import test from 'node:test'
import type { ExternalAgentKind } from '@shared/types'
import {
  AgentUpdater,
  antigravityManifestUrl,
  cleanOutput,
  isOutdated,
  isUpdatableAgent,
  parseVersion,
  runCli,
  UPDATE_SPECS,
  type RunCli
} from './updates'

test('reads the version each CLI prints', () => {
  assert.equal(parseVersion('2.1.358 (Claude Code)'), '2.1.358')
  assert.equal(parseVersion('WARNING: no aliases\ncodex-cli 0.180.0'), '0.180.0')
  assert.equal(parseVersion('grok 1.0.117 (0255166865f1) [alpha]'), '1.0.117')
  assert.equal(parseVersion('2026.12.23-045d656'), '2026.12.23-045d656')
  assert.equal(parseVersion('no version here'), undefined)
})

test('compares versions by number, not by text', () => {
  assert.equal(isOutdated('codex', '0.99.0', '0.180.0'), true)
  assert.equal(isOutdated('grok', '1.0.117', '1.0.116'), false)
  assert.equal(isOutdated('claude', '2.1.358', '2.1.358'), false)
  assert.equal(isOutdated('claude', '2.0.0-beta.1', '2.0.0'), true)
  assert.equal(isOutdated('muse', '1.5.5', '1.5.5-R11585.1'), false)
  assert.equal(isOutdated('cursor', '2026.12.23-aaa', '2026.12.23-bbb'), true)
  assert.equal(isOutdated('claude', undefined, '2.0.0'), false)
  assert.equal(isOutdated('claude', '2.0.0', undefined), false)
})

test('reads the latest version from each kind of source', () => {
  assert.equal(UPDATE_SPECS.codex.parseLatest('{"version":"0.180.0"}'), '0.180.0')
  assert.equal(UPDATE_SPECS.grok.parseLatest('1.0.116\n'), '1.0.116')
  assert.equal(
    UPDATE_SPECS.cursor.parseLatest(
      'URL="https://downloads.cursor.com/lab/2026.12.23-045d656/${OS}/x.tar.gz"'
    ),
    '2026.12.23-045d656'
  )
  assert.match(antigravityManifestUrl('win32', 'x64'), /\/windows_amd64\.json$/)
  assert.match(antigravityManifestUrl('linux', 'arm64'), /\/linux_arm64\.json$/)
})

test('keeps only the last spinner frame and drops decoration', () => {
  const spinner = '|\r\n\x1b[?25l•  Upgrading\x1b[999D\x1b[Jo  Upgrading.\x1b[999D\x1b[Jo  Done\n'
  assert.equal(cleanOutput(spinner), 'o  Done')
  assert.equal(cleanOutput('\x1b[31mError: no access\x1b[0m\r\n'), 'Error: no access')
})

test('refuses the bundled agent and unknown names', () => {
  assert.equal(isUpdatableAgent('claude'), true)
  assert.equal(isUpdatableAgent('devterm'), false)
  assert.equal(isUpdatableAgent('rm -rf'), false)
})

function fakeUpdater(opts: {
  code?: number
  after?: string
  installed?: boolean
  offline?: boolean
}) {
  let version = '1.0.0'
  const calls: string[][] = []
  let fetches = 0
  const run: RunCli = async (_bin, args) => {
    calls.push(args)
    if (args[0] === '--version') return { code: 0, output: version, timedOut: false }
    if (opts.after) version = opts.after
    return { code: opts.code ?? 0, output: 'log', timedOut: false }
  }
  const updater = new AgentUpdater({
    fetchText: async () => {
      fetches++
      if (opts.offline) throw new Error('offline')
      return '{"version":"1.1.0"}'
    },
    runningCount: () => 2,
    resolveBin: async (kind: ExternalAgentKind) =>
      opts.installed === false ? kind : `/opt/bin/${kind}`,
    run
  })
  return { updater, calls, fetches: () => fetches }
}

test('check reports an available update and caches the latest version', async () => {
  const f = fakeUpdater({})
  const info = await f.updater.check('claude')
  assert.equal(info.outdated, true)
  assert.equal(info.latestVersion, '1.1.0')
  assert.equal(info.running, 2)
  await f.updater.check('claude')
  assert.equal(f.fetches(), 1)
  await f.updater.check('claude', true)
  assert.equal(f.fetches(), 2)
})

test('check still shows the installed version offline, and skips missing CLIs', async () => {
  const info = await fakeUpdater({ offline: true }).updater.check('claude')
  assert.equal(info.version, '1.0.0')
  assert.equal(info.latestVersion, undefined)
  assert.equal(info.outdated, false)
  const missing = fakeUpdater({ installed: false })
  assert.equal((await missing.updater.check('claude')).installed, false)
  assert.equal((await missing.updater.update('claude')).ok, false)
  assert.equal(missing.calls.length, 0)
})

test('update runs the updater once for two clicks and reports the new version', async () => {
  const f = fakeUpdater({ after: '1.1.0' })
  const [a, b] = await Promise.all([f.updater.update('claude'), f.updater.update('claude')])
  assert.equal(a, b)
  assert.equal(f.calls.filter((c) => c[0] === 'update').length, 1)
  assert.equal(a.ok && a.changed, true)
  assert.equal(a.info.version, '1.1.0')
  assert.equal(a.info.outdated, false)
})

test('a failed update keeps the output and still counts as outdated', async () => {
  const r = await fakeUpdater({ code: 1 }).updater.update('claude')
  assert.deepEqual([r.ok, r.changed, r.output, r.info.outdated], [false, false, 'log', true])
})

test('runCli returns output and exit code, and stops a hanging process', async () => {
  const ok = await runCli(process.execPath, ['-e', 'console.error("hi");process.exit(3)'], {
    timeoutMs: 20_000
  })
  assert.deepEqual([ok.code, ok.output, ok.timedOut], [3, 'hi', false])
  const hung = await runCli(process.execPath, ['-e', 'setInterval(()=>{},1000)'], {
    timeoutMs: 300
  })
  assert.equal(hung.timedOut, true)
  assert.notEqual(hung.code, 0)
  const missing = await runCli('/nope/agent', [], { timeoutMs: 5000 })
  assert.equal(missing.code, 127)
})
