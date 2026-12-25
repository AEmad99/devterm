'use strict'

/**
 * Packaging helper for the bundled DevTerm Agent's nested dependency closure.
 *
 * npm nests `@earendil-works/pi-coding-agent`'s version-conflicted dependencies
 * under `pi-coding-agent/node_modules/` (typebox, partial-json, undici, ...).
 * electron-builder's production-deps collection does not carry that nested
 * closure into the package, and no asarUnpack pattern restores it, so the
 * external agent node fails with ERR_MODULE_NOT_FOUND on the first nested-only
 * import. afterPack mirrors the dev nested closure into app.asar.unpacked,
 * where Node resolves it exactly as in development. Merging (not replacing)
 * keeps whatever the builder did collect.
 */

const fs = require('fs')
const path = require('path')

const PI_PKG_SEGMENTS = ['@earendil-works', 'pi-coding-agent']

function nestedClosureSource(projectDir) {
  return path.join(projectDir, 'node_modules', ...PI_PKG_SEGMENTS, 'node_modules')
}

function nestedClosureDest(appOutDir) {
  return path.join(
    appOutDir,
    'resources',
    'app.asar.unpacked',
    'node_modules',
    ...PI_PKG_SEGMENTS,
    'node_modules'
  )
}

const SKIP_DIR_NAMES = new Set([
  'docs',
  'doc',
  'examples',
  'example',
  'test',
  'tests',
  '__tests__',
  '.github'
])

/** builder-util Arch enum → esbuild package arch. */
function archName(arch) {
  if (typeof arch === 'string') return arch
  return { 0: 'ia32', 1: 'x64', 2: 'armv7l', 3: 'arm64', 4: 'universal' }[arch] || 'x64'
}

function esbuildTarget(platform, arch) {
  if (!platform) return null
  const name = archName(arch)
  if (platform === 'win32')
    return `win32-${name === 'arm64' ? 'arm64' : name === 'ia32' ? 'ia32' : 'x64'}`
  if (platform === 'darwin') return `darwin-${name === 'arm64' ? 'arm64' : 'x64'}`
  if (platform === 'linux')
    return `linux-${name === 'arm64' ? 'arm64' : name === 'armv7l' ? 'arm' : 'x64'}`
  return null
}

/**
 * Directory names we leave out of the installer. `dist/doc` is the exception:
 * the `yaml` package keeps runtime modules there (`directives.js`, `Document.js`),
 * and `composer.js` requires them. Skipping that folder makes the packaged
 * agent die on startup with MODULE_NOT_FOUND.
 */
function isPackagingSkipDir(part, parent) {
  if (!SKIP_DIR_NAMES.has(part)) return false
  if (part === 'doc' && parent === 'dist') return false
  return true
}

function shouldMirrorFile(rel, target) {
  const parts = rel.split('/')
  for (let i = 0; i < parts.length; i++) {
    if (isPackagingSkipDir(parts[i], i > 0 ? parts[i - 1] : '')) return false
  }
  const base = parts[parts.length - 1]
  if (
    base.endsWith('.map') ||
    base.endsWith('.md') ||
    base.endsWith('.ts') ||
    base.endsWith('.mts') ||
    base.endsWith('.cts') ||
    base.endsWith('.tsbuildinfo') ||
    base.endsWith('.rs') ||
    base.endsWith('.c') ||
    base.endsWith('.h')
  ) {
    return false
  }
  const esbuild = rel.match(/(?:^|\/)@esbuild\/([^/]+)/)
  if (esbuild && target && esbuild[1] !== target) return false
  const clipboard = rel.match(/(?:^|\/)@mariozechner\/clipboard-([^/]+)/)
  if (clipboard && target && !clipboard[1].startsWith(target)) return false
  return true
}

function mirrorAgentClosure(projectDir, appOutDir, opts = {}) {
  const src = nestedClosureSource(projectDir)
  if (!fs.existsSync(src)) {
    throw new Error(
      `[pack] agent nested closure is missing at ${src}. Run \`npm run setup\` before packaging.`
    )
  }
  const dest = nestedClosureDest(appOutDir)
  const target = esbuildTarget(opts.platform, opts.arch)
  fs.mkdirSync(dest, { recursive: true })
  fs.cpSync(src, dest, {
    recursive: true,
    force: true,
    filter: (source) => {
      const rel = path.relative(src, source).replace(/\\/g, '/')
      if (!rel) return true
      return shouldMirrorFile(rel, target)
    }
  })
  return fs.readdirSync(dest).length
}

async function afterPack(context) {
  const mirrored = mirrorAgentClosure(context.packager.projectDir, context.appOutDir, {
    platform: context.electronPlatformName,
    arch: context.arch
  })
  console.log(`[pack] mirrored agent nested closure (${mirrored} entries) into app.asar.unpacked`)
}

module.exports = {
  nestedClosureSource,
  nestedClosureDest,
  mirrorAgentClosure,
  shouldMirrorFile,
  isPackagingSkipDir,
  esbuildTarget,
  afterPack
}
