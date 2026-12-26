const MAX_HIGHLIGHT_CHARS = 20_000

/** Fence names whose file extension differs from the name itself. */
const FENCE_TO_FILE: Record<string, string> = {
  bash: 'x.sh',
  shell: 'x.sh',
  console: 'x.sh',
  zsh: 'x.sh',
  'shell-session': 'x.sh',
  yml: 'x.yaml',
  python: 'x.py',
  javascript: 'x.js',
  typescript: 'x.ts',
  powershell: 'x.ps1',
  pwsh: 'x.ps1',
  dockerfile: 'dockerfile',
  docker: 'dockerfile',
  makefile: 'makefile',
  ruby: 'x.rb',
  golang: 'x.go',
  rust: 'x.rs',
  markdown: 'x.md',
  jsonc: 'x.json',
  html: 'x.html'
}

/**
 * Colour a rendered code block in place, using the editor's grammars. They load
 * on demand, so text shows plain first and unknown languages stay plain.
 */
export async function highlightCodeElement(el: HTMLElement, fence: string): Promise<void> {
  const code = el.textContent ?? ''
  if (!fence || !code || code.length > MAX_HIGHLIGHT_CHARS) return
  const name = fence.toLowerCase()
  const [{ loadLanguageFor }, { language }, { EditorState }, { classHighlighter, highlightTree }] =
    await Promise.all([
      import('./cm-languages'),
      import('@codemirror/language'),
      import('@codemirror/state'),
      import('@lezer/highlight')
    ])
  const extensions = await loadLanguageFor(FENCE_TO_FILE[name] ?? `x.${name}`)
  const lang = EditorState.create({ extensions }).facet(language)
  // React may have replaced the block while the grammar loaded.
  if (!lang || !el.isConnected || el.textContent !== code) return

  const out = document.createDocumentFragment()
  let pos = 0
  highlightTree(lang.parser.parse(code), classHighlighter, (from, to, classes) => {
    if (from > pos) out.append(code.slice(pos, from))
    const span = document.createElement('span')
    span.className = classes
    span.textContent = code.slice(from, to)
    out.append(span)
    pos = to
  })
  if (pos === 0) return
  out.append(code.slice(pos))
  el.replaceChildren(out)
}
