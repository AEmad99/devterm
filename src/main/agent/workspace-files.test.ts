import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import {
  buildEntriesFromPaths,
  clearWorkspaceFileCache,
  formatPromptWithMentions,
  normalizeRelativePath,
  rankWorkspaceFiles,
  readMentionedFiles,
  searchSessionWorkspaceFiles
} from './workspace-files'

describe('workspace-files', () => {
  it('normalizes relative paths and excludes ignored directories', () => {
    assert.equal(normalizeRelativePath('./src\\main\\index.ts'), 'src/main/index.ts')
    const entries = buildEntriesFromPaths([
      'src/main/index.ts',
      'src/renderer/App.tsx',
      'node_modules/pkg/index.js',
      '.git/HEAD',
      'README.md'
    ])
    const paths = entries.map((e) => e.path)
    assert.ok(paths.includes('README.md'))
    assert.ok(paths.includes('src/main/index.ts'))
    assert.ok(paths.includes('src/main'))
    assert.ok(!paths.some((p) => p.includes('node_modules') || p.includes('.git')))
  })

  it('ranks exact and prefix basename matches ahead of deep substring matches', () => {
    const entries = buildEntriesFromPaths([
      'src/main/ssh/manager.ts',
      'src/main/pty/manager.ts',
      'src/renderer/components/agent/AgentChatPane.tsx',
      'src/main/agent/chat/manager.ts',
      'docs/manager-notes.md'
    ])
    const top = rankWorkspaceFiles(entries, 'AgentChat', 5)
    assert.equal(top[0]?.path, 'src/renderer/components/agent/AgentChatPane.tsx')

    const sshTop = rankWorkspaceFiles(entries, 'ssh/man', 5)
    assert.equal(sshTop[0]?.path, 'src/main/ssh/manager.ts')
  })

  it('indexes local directories, reads text files, and guards against binary files', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'devterm-ws-files-'))
    try {
      mkdirSync(join(dir, 'src'), { recursive: true })
      mkdirSync(join(dir, 'node_modules', 'ignored'), { recursive: true })
      writeFileSync(join(dir, 'src', 'hello.ts'), 'export const hi = "world"\n')
      writeFileSync(join(dir, 'src', 'bin.dat'), Buffer.from([0x00, 0x01, 0x02, 0xff]))
      writeFileSync(join(dir, 'node_modules', 'ignored', 'skip.js'), 'skip')

      clearWorkspaceFileCache('test-sess')
      const res = await searchSessionWorkspaceFiles({
        sessionId: 'test-sess',
        sessionKind: 'local',
        cwd: dir,
        query: 'hello'
      })
      assert.equal(res.entries[0]?.path, 'src/hello.ts')
      assert.ok(!res.entries.some((e) => e.path.includes('node_modules')))

      const snaps = await readMentionedFiles({
        sessionId: 'test-sess',
        sessionKind: 'local',
        cwd: dir,
        paths: ['src/hello.ts', 'src/bin.dat', 'src']
      })
      assert.equal(snaps[0]?.content, 'export const hi = "world"\n')
      assert.match(snaps[1]?.error ?? '', /binary/i)
      assert.equal(snaps[2]?.isDir, true)
      assert.match(snaps[2]?.content ?? '', /hello\.ts/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('formats prompts with inline file snapshots or bare workspace path references', () => {
    const withInline = formatPromptWithMentions(
      'Explain @src/a.ts',
      [{ path: 'src/a.ts' }],
      [{ path: 'src/a.ts', isDir: false, content: 'const x = 1' }]
    )
    assert.match(withInline, /<referenced_files>/)
    assert.match(withInline, /const x = 1/)
    assert.match(withInline, /Explain @src\/a\.ts/)

    const bare = formatPromptWithMentions('Review these', [{ path: 'src/b.ts' }])
    assert.match(bare, /Referenced workspace paths:\n- src\/b\.ts/)
  })
})
