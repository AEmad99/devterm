import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import type { SSHManager } from '../../ssh/manager'
import {
  buildRemoteScanCommand,
  commandRootsFor,
  discoverCustomCommands,
  expandCustomCommand,
  fillCommandArguments,
  parseCommandFile,
  parseRemoteScanOutput,
  scanLocalCommands
} from './command-discovery'

let root: string
let home: string
let cwd: string

const put = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}

before(() => {
  root = mkdtempSync(join(tmpdir(), "devterm cmd's-"))
  home = join(root, 'home')
  cwd = join(root, 'my project')
  put(
    join(cwd, '.claude/commands/review-chart.md'),
    '---\ndescription: "Review a Helm chart"\nargument-hint: [chart]\n---\nReview $ARGUMENTS now.'
  )
  put(join(cwd, '.claude/commands/git/pr.md'), '# Open a pull request\n')
  put(join(cwd, '.claude/commands/shared.md'), 'Project version')
  put(join(home, '.claude/commands/shared.md'), 'Personal version')
  put(
    join(home, '.claude/skills/oc-debug/SKILL.md'),
    '---\nname: oc-debug\ndescription: >-\n  Collect pod logs\n  and events\n---\nRun oc describe.'
  )
  put(
    join(home, '.claude/skills/internal/SKILL.md'),
    '---\ndescription: hidden\nuser-invocable: false\n---\nx'
  )
  put(join(root, 'elsewhere/linked/SKILL.md'), '---\ndescription: Linked skill\n---\nx')
  mkdirSync(join(cwd, '.agents/skills'), { recursive: true })
  symlinkSync(join(root, 'elsewhere/linked'), join(cwd, '.agents/skills/linked'))
  put(join(home, '.codex/prompts/ship.md'), 'Ship $1 to $2')
})

after(() => rmSync(root, { recursive: true, force: true }))

const summary = (list: Awaited<ReturnType<typeof scanLocalCommands>>) =>
  list.map((c) => [c.name, c.source, c.scope, c.description]).sort()

const EXPECTED = [
  ['git:pr', 'agent', 'project', 'Open a pull request'],
  ['linked', 'skill', 'project', 'Linked skill'],
  ['oc-debug', 'skill', 'personal', 'Collect pod logs and events'],
  ['review-chart', 'agent', 'project', 'Review a Helm chart'],
  ['shared', 'agent', 'project', 'Project version']
]

describe('chat/command-discovery', () => {
  it('finds nested, symlinked, project and personal files, and project wins', async () => {
    assert.deepEqual(summary(await scanLocalCommands('claude', cwd, home)), EXPECTED)
  })

  it(
    'returns the same commands from the POSIX host scan',
    { skip: process.platform === 'win32' },
    () => {
      const cmd = buildRemoteScanCommand(
        'linux',
        commandRootsFor('claude', ['project', 'personal']),
        cwd
      )
      const out = execFileSync('sh', ['-c', cmd], {
        encoding: 'utf8',
        env: { ...process.env, HOME: home }
      })
      const found = parseRemoteScanOutput(out)
      assert.deepEqual(summary(found), EXPECTED)
      assert.equal(found.find((c) => c.name === 'review-chart')?.argsHint, '[chart]')
      assert.ok(found.every((c) => c.origin === 'remote' && c.path.endsWith('.md')))
    }
  )

  it('keeps the Windows host scan under the cmd.exe line limit', () => {
    for (const kind of ['opencode', 'pi', 'antigravity'] as const) {
      const cmd = buildRemoteScanCommand(
        'windows',
        commandRootsFor(kind, ['project', 'personal']),
        "C:\\Users\\ops\\it's here"
      )
      assert.ok(cmd.length < 8000, `${kind}: ${cmd.length}`)
      const script = Buffer.from(cmd.split(' ').pop()!, 'base64').toString('utf16le')
      assert.ok(script.includes("$cwd='C:\\Users\\ops\\it''s here'"))
    }
  })

  it('ignores files whose name could not be typed as a command', () => {
    const file = { type: 'command', scope: 'project', origin: 'local', path: '/x' } as const
    assert.equal(parseCommandFile({ ...file, relPath: 'two words.md' }, 'x'), null)
    assert.equal(parseCommandFile({ ...file, relPath: 'ok.md' }, 'x')?.name, 'ok')
  })

  it('fills argument placeholders and appends unused arguments', () => {
    assert.equal(fillCommandArguments('Ship $1 to $2', 'api prod'), 'Ship api to prod')
    assert.equal(fillCommandArguments('Fix $ARGUMENTS', 'a b'), 'Fix a b')
    assert.equal(fillCommandArguments('Cost is $100', ''), 'Cost is $100')
    assert.equal(fillCommandArguments('Do it', 'now'), 'Do it\n\nArguments: now')
  })

  it('inlines local command files and references host files by path', async () => {
    const ship = (await scanLocalCommands('codex', undefined, home)).find((c) => c.name === 'ship')!
    assert.equal(await expandCustomCommand(ship, 'api prod'), 'Ship api to prod')
    assert.match(
      await expandCustomCommand({ ...ship, origin: 'remote', path: '/srv/ship.md' }, 'api'),
      /\/srv\/ship\.md[\s\S]*Arguments: api/
    )
  })

  it('caches host scans but retries after a failure', async () => {
    let calls = 0
    const ssh = {
      getContext: () => ({ os: 'linux' }),
      exec: async () => {
        calls++
        if (calls === 1) throw new Error('reconnecting')
        return {
          stdout: '\n@@DEVTERM-CMD@@\tproject\tcommand\ta.md\t/srv/a.md\nHello',
          stderr: '',
          code: 0,
          timedOut: false
        }
      }
    } as unknown as SSHManager
    const opts = {
      sessionId: 'remote-cache-test',
      kind: 'codex',
      sessionKind: 'remote',
      runsOnHost: true,
      cwd: '/srv',
      ssh
    } as const
    assert.deepEqual(await discoverCustomCommands(opts), [])
    assert.equal((await discoverCustomCommands(opts))[0].name, 'a')
    await discoverCustomCommands(opts)
    assert.equal(calls, 2)
  })
})
