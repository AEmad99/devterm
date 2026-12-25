import type { Extension } from '@codemirror/state'

type Loader = () => Promise<Extension>

const cache = new Map<string, Extension>()

async function loadLegacy(
  key: string,
  loader: () => Promise<Parameters<typeof import('@codemirror/language').StreamLanguage.define>[0]>
): Promise<Extension> {
  const hit = cache.get(key)
  if (hit) return hit
  const [{ StreamLanguage }, mode] = await Promise.all([
    import('@codemirror/language'),
    loader()
  ])
  const ext = StreamLanguage.define(mode).extension
  cache.set(key, ext)
  return ext
}

function memo(key: string, loader: Loader): Loader {
  return async () => {
    const hit = cache.get(key)
    if (hit) return hit
    const ext = await loader()
    cache.set(key, ext)
    return ext
  }
}

const LANGS = {
  js: memo('js', async () => (await import('@codemirror/lang-javascript')).javascript()),
  jsx: memo('jsx', async () =>
    (await import('@codemirror/lang-javascript')).javascript({ jsx: true })
  ),
  ts: memo('ts', async () =>
    (await import('@codemirror/lang-javascript')).javascript({ typescript: true })
  ),
  tsx: memo('tsx', async () =>
    (await import('@codemirror/lang-javascript')).javascript({ typescript: true, jsx: true })
  ),
  json: memo('json', async () => (await import('@codemirror/lang-json')).json()),
  html: memo('html', async () => (await import('@codemirror/lang-html')).html()),
  css: memo('css', async () => (await import('@codemirror/lang-css')).css()),
  sass: memo('sass', async () => (await import('@codemirror/lang-sass')).sass()),
  vue: memo('vue', async () => (await import('@codemirror/lang-vue')).vue()),
  yaml: memo('yaml', async () => (await import('@codemirror/lang-yaml')).yaml()),
  md: memo('md', async () => (await import('@codemirror/lang-markdown')).markdown()),
  py: memo('py', async () => (await import('@codemirror/lang-python')).python()),
  rs: memo('rs', async () => (await import('@codemirror/lang-rust')).rust()),
  cpp: memo('cpp', async () => (await import('@codemirror/lang-cpp')).cpp()),
  java: memo('java', async () => (await import('@codemirror/lang-java')).java()),
  php: memo('php', async () => (await import('@codemirror/lang-php')).php()),
  sql: memo('sql', async () => (await import('@codemirror/lang-sql')).sql()),
  xml: memo('xml', async () => (await import('@codemirror/lang-xml')).xml()),

  shell: () => loadLegacy('shell', async () => (await import('@codemirror/legacy-modes/mode/shell')).shell),
  powershell: () =>
    loadLegacy('powershell', async () => (await import('@codemirror/legacy-modes/mode/powershell')).powerShell),
  dockerfile: () =>
    loadLegacy('dockerfile', async () => (await import('@codemirror/legacy-modes/mode/dockerfile')).dockerFile),
  nginx: () => loadLegacy('nginx', async () => (await import('@codemirror/legacy-modes/mode/nginx')).nginx),
  go: () => loadLegacy('go', async () => (await import('@codemirror/legacy-modes/mode/go')).go),
  ruby: () => loadLegacy('ruby', async () => (await import('@codemirror/legacy-modes/mode/ruby')).ruby),
  perl: () => loadLegacy('perl', async () => (await import('@codemirror/legacy-modes/mode/perl')).perl),
  lua: () => loadLegacy('lua', async () => (await import('@codemirror/legacy-modes/mode/lua')).lua),
  diff: () => loadLegacy('diff', async () => (await import('@codemirror/legacy-modes/mode/diff')).diff),
  properties: () =>
    loadLegacy('properties', async () => (await import('@codemirror/legacy-modes/mode/properties')).properties),
  toml: () => loadLegacy('toml', async () => (await import('@codemirror/legacy-modes/mode/toml')).toml),
  cmake: () => loadLegacy('cmake', async () => (await import('@codemirror/legacy-modes/mode/cmake')).cmake),
  csharp: () => loadLegacy('csharp', async () => (await import('@codemirror/legacy-modes/mode/clike')).csharp),
  kotlin: () => loadLegacy('kotlin', async () => (await import('@codemirror/legacy-modes/mode/clike')).kotlin),
  objectiveC: () =>
    loadLegacy('objectiveC', async () => (await import('@codemirror/legacy-modes/mode/clike')).objectiveC),
  scala: () => loadLegacy('scala', async () => (await import('@codemirror/legacy-modes/mode/clike')).scala),
  swift: () => loadLegacy('swift', async () => (await import('@codemirror/legacy-modes/mode/swift')).swift),
  groovy: () => loadLegacy('groovy', async () => (await import('@codemirror/legacy-modes/mode/groovy')).groovy),
  clojure: () => loadLegacy('clojure', async () => (await import('@codemirror/legacy-modes/mode/clojure')).clojure),
  coffeeScript: () =>
    loadLegacy('coffeeScript', async () => (await import('@codemirror/legacy-modes/mode/coffeescript')).coffeeScript),
  erlang: () => loadLegacy('erlang', async () => (await import('@codemirror/legacy-modes/mode/erlang')).erlang),
  haskell: () => loadLegacy('haskell', async () => (await import('@codemirror/legacy-modes/mode/haskell')).haskell),
  oCaml: () => loadLegacy('oCaml', async () => (await import('@codemirror/legacy-modes/mode/mllike')).oCaml),
  fSharp: () => loadLegacy('fSharp', async () => (await import('@codemirror/legacy-modes/mode/mllike')).fSharp),
  commonLisp: () =>
    loadLegacy('commonLisp', async () => (await import('@codemirror/legacy-modes/mode/commonlisp')).commonLisp),
  scheme: () => loadLegacy('scheme', async () => (await import('@codemirror/legacy-modes/mode/scheme')).scheme),
  tcl: () => loadLegacy('tcl', async () => (await import('@codemirror/legacy-modes/mode/tcl')).tcl),
  verilog: () => loadLegacy('verilog', async () => (await import('@codemirror/legacy-modes/mode/verilog')).verilog),
  vhdl: () => loadLegacy('vhdl', async () => (await import('@codemirror/legacy-modes/mode/vhdl')).vhdl),
  protobuf: () =>
    loadLegacy('protobuf', async () => (await import('@codemirror/legacy-modes/mode/protobuf')).protobuf),
  puppet: () => loadLegacy('puppet', async () => (await import('@codemirror/legacy-modes/mode/puppet')).puppet),
  sieve: () => loadLegacy('sieve', async () => (await import('@codemirror/legacy-modes/mode/sieve')).sieve),
  solr: () => loadLegacy('solr', async () => (await import('@codemirror/legacy-modes/mode/solr')).solr),
  stex: () => loadLegacy('stex', async () => (await import('@codemirror/legacy-modes/mode/stex')).stex),
  troff: () => loadLegacy('troff', async () => (await import('@codemirror/legacy-modes/mode/troff')).troff),
  turtle: () => loadLegacy('turtle', async () => (await import('@codemirror/legacy-modes/mode/turtle')).turtle),
  vb: () => loadLegacy('vb', async () => (await import('@codemirror/legacy-modes/mode/vb')).vb),
  vbScript: () =>
    loadLegacy('vbScript', async () => (await import('@codemirror/legacy-modes/mode/vbscript')).vbScript),
  velocity: () =>
    loadLegacy('velocity', async () => (await import('@codemirror/legacy-modes/mode/velocity')).velocity),
  webIDL: () => loadLegacy('webIDL', async () => (await import('@codemirror/legacy-modes/mode/webidl')).webIDL),
  xQuery: () => loadLegacy('xQuery', async () => (await import('@codemirror/legacy-modes/mode/xquery')).xQuery)
} satisfies Record<string, Loader>

const FILENAME_LOADERS: Record<string, Loader> = {
  dockerfile: LANGS.dockerfile,
  makefile: LANGS.shell,
  gnumakefile: LANGS.shell,
  'cmakelists.txt': LANGS.cmake,
  vagrantfile: LANGS.ruby,
  gemfile: LANGS.ruby,
  rakefile: LANGS.ruby,
  brewfile: LANGS.ruby,
  podfile: LANGS.ruby,
  'package.json': LANGS.json,
  'tsconfig.json': LANGS.json,
  'jsconfig.json': LANGS.json,
  '.bashrc': LANGS.shell,
  '.zshrc': LANGS.shell,
  '.profile': LANGS.shell,
  '.bash_profile': LANGS.shell,
  '.bash_logout': LANGS.shell,
  '.vimrc': LANGS.shell,
  '.gitconfig': LANGS.properties,
  '.gitignore': LANGS.shell,
  '.gitattributes': LANGS.shell,
  '.dockerignore': LANGS.shell,
  '.editorconfig': LANGS.properties,
  '.npmrc': LANGS.properties,
  '.yarnrc': LANGS.properties,
  '.env': LANGS.properties,
  '.env.example': LANGS.properties,
  '.env.local': LANGS.properties,
  '.env.production': LANGS.properties,
  '.env.development': LANGS.properties,
  'nginx.conf': LANGS.nginx,
  'php.ini': LANGS.php,
  'pyproject.toml': LANGS.toml,
  'cargo.toml': LANGS.toml,
  'poetry.lock': LANGS.toml,
  'composer.lock': LANGS.json,
  'yarn.lock': LANGS.yaml,
  'pnpm-lock.yaml': LANGS.yaml,
  'gemfile.lock': LANGS.ruby
}

const EXT_LOADERS: Record<string, Loader> = {
  js: LANGS.js,
  jsx: LANGS.jsx,
  mjs: LANGS.js,
  cjs: LANGS.js,
  ts: LANGS.ts,
  tsx: LANGS.tsx,
  html: LANGS.html,
  htm: LANGS.html,
  css: LANGS.css,
  less: LANGS.css,
  scss: LANGS.sass,
  sass: LANGS.sass,
  vue: LANGS.vue,
  svelte: LANGS.js,
  json: LANGS.json,
  jsonc: LANGS.json,
  json5: LANGS.json,
  yaml: LANGS.yaml,
  yml: LANGS.yaml,
  toml: LANGS.toml,
  ini: LANGS.properties,
  cfg: LANGS.properties,
  env: LANGS.properties,
  conf: LANGS.properties,
  md: LANGS.md,
  markdown: LANGS.md,
  mdown: LANGS.md,
  mkd: LANGS.md,
  py: LANGS.py,
  pyw: LANGS.py,
  pyi: LANGS.py,
  rs: LANGS.rs,
  c: LANGS.cpp,
  cpp: LANGS.cpp,
  cc: LANGS.cpp,
  cxx: LANGS.cpp,
  h: LANGS.cpp,
  hpp: LANGS.cpp,
  hh: LANGS.cpp,
  hxx: LANGS.cpp,
  inc: LANGS.cpp,
  ipp: LANGS.cpp,
  'c++': LANGS.cpp,
  java: LANGS.java,
  jsp: LANGS.java,
  kt: LANGS.kotlin,
  kts: LANGS.kotlin,
  scala: LANGS.scala,
  sc: LANGS.scala,
  groovy: LANGS.groovy,
  gradle: LANGS.groovy,
  clj: LANGS.clojure,
  cljs: LANGS.clojure,
  edn: LANGS.clojure,
  cs: LANGS.csharp,
  csx: LANGS.csharp,
  fs: LANGS.fSharp,
  fsx: LANGS.fSharp,
  fsi: LANGS.fSharp,
  vb: LANGS.vb,
  vbs: LANGS.vbScript,
  swift: LANGS.swift,
  m: LANGS.objectiveC,
  mm: LANGS.cpp,
  sh: LANGS.shell,
  bash: LANGS.shell,
  zsh: LANGS.shell,
  fish: LANGS.shell,
  ksh: LANGS.shell,
  csh: LANGS.shell,
  tcsh: LANGS.shell,
  ps1: LANGS.powershell,
  psm1: LANGS.powershell,
  psd1: LANGS.powershell,
  pssc: LANGS.powershell,
  php: LANGS.php,
  phtml: LANGS.php,
  go: LANGS.go,
  rb: LANGS.ruby,
  rbw: LANGS.ruby,
  rake: LANGS.ruby,
  gemspec: LANGS.ruby,
  pl: LANGS.perl,
  pm: LANGS.perl,
  lua: LANGS.lua,
  sql: LANGS.sql,
  sqlite: LANGS.sql,
  mysql: LANGS.sql,
  pgsql: LANGS.sql,
  plsql: LANGS.sql,
  xml: LANGS.xml,
  svg: LANGS.xml,
  xsd: LANGS.xml,
  wsdl: LANGS.xml,
  xsl: LANGS.xml,
  xslt: LANGS.xml,
  erl: LANGS.erlang,
  hrl: LANGS.erlang,
  hs: LANGS.haskell,
  lhs: LANGS.haskell,
  ml: LANGS.oCaml,
  mli: LANGS.oCaml,
  lisp: LANGS.commonLisp,
  cl: LANGS.commonLisp,
  el: LANGS.commonLisp,
  scm: LANGS.scheme,
  ss: LANGS.scheme,
  coffee: LANGS.coffeeScript,
  tf: LANGS.properties,
  hcl: LANGS.properties,
  dockerfile: LANGS.dockerfile,
  nginx: LANGS.nginx,
  proto: LANGS.protobuf,
  puppet: LANGS.puppet,
  pp: LANGS.puppet,
  sieve: LANGS.sieve,
  solr: LANGS.solr,
  stex: LANGS.stex,
  tex: LANGS.stex,
  sty: LANGS.stex,
  troff: LANGS.troff,
  man: LANGS.troff,
  ttl: LANGS.turtle,
  vm: LANGS.velocity,
  webidl: LANGS.webIDL,
  xq: LANGS.xQuery,
  xqy: LANGS.xQuery,
  tcl: LANGS.tcl,
  v: LANGS.verilog,
  sv: LANGS.verilog,
  vhd: LANGS.vhdl,
  vhdl: LANGS.vhdl,
  diff: LANGS.diff,
  patch: LANGS.diff
}

/** Dynamically load only the requested CodeMirror language extension, cached per language. */
export async function loadLanguageFor(name: string): Promise<Extension[]> {
  const base = name.split(/[/\\]/).pop()?.toLowerCase() ?? ''
  const byName = FILENAME_LOADERS[base]
  if (byName) return [await byName()]

  const dot = base.lastIndexOf('.')
  const ext = dot >= 0 ? base.slice(dot + 1) : ''
  const byExt = ext ? EXT_LOADERS[ext] : undefined
  return byExt ? [await byExt()] : []
}
