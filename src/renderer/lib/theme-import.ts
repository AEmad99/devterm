import {
  contrast,
  flatten,
  formatColor,
  luminance,
  mix,
  parseColor,
  toHex,
  type Rgba
} from './color'
import { ANSI_KEYS, type AnsiPalette, type ChromeColors, type Theme } from './theme-types'

/**
 * Turns theme files people already have into DevTerm themes:
 *
 *  - DevTerm theme JSON (what "Export" writes)
 *  - VS Code / Cursor colour themes (`colors` map, JSON with comments)
 *  - Windows Terminal schemes (one scheme, a list, or a whole settings.json)
 *  - iTerm2 `.itermcolors`
 *  - Ghostty and kitty config files
 *
 * Terminal-only formats have no window colours, so those are derived from the
 * terminal palette. Every colour goes through `parseColor`, which rejects
 * anything that isn't a plain hex/rgb value.
 */

export const MAX_THEME_FILE_BYTES = 1024 * 1024
export const MAX_CUSTOM_THEMES = 100
export const THEME_FILE_ACCEPT = '.json,.jsonc,.itermcolors,.conf,.theme,.txt'

const MAX_NAME = 48
const BLACK: Rgba = { r: 0, g: 0, b: 0, a: 1 }

type AnsiKey = (typeof ANSI_KEYS)[number]
type Json = Record<string, unknown>

// Used only for slots a file leaves out (VS Code themes often skip some).
const FALLBACK_DARK =
  '#1f1f1f #f14c4c #23d18b #e5b567 #3b8eea #bc7fd6 #29b8db #d0d0d0 #666666 #ff6b6b #5fe0ab #f2cf8a #6cb0f5 #d3a2e6 #6bd0e8 #ffffff'
const FALLBACK_LIGHT =
  '#1f1f1f #cd3131 #107c41 #8a6100 #0451a5 #a020a0 #0a7a8c #6b6b6b #555555 #a82020 #0b5f31 #6f4e00 #033f82 #7d187d #075f6d #2b2b2b'

const isObject = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v)

function cleanName(value: unknown, fallback: string): string {
  const text = typeof value === 'string' ? value : ''
  // eslint-disable-next-line no-control-regex
  const clean = text
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return (clean || fallback).slice(0, MAX_NAME)
}

export function newCustomId(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
  return `custom:${slug || 'theme'}-${Math.random().toString(36).slice(2, 8)}`
}

interface PaletteInput {
  background: Rgba
  foreground: Rgba
  cursor?: Rgba | null
  cursorAccent?: Rgba | null
  selection?: Rgba | null
  ansi: Partial<Record<AnsiKey, Rgba | null>>
}

/** Fill a complete palette from whatever colours a file supplied. */
function buildPalette(input: PaletteInput): AnsiPalette {
  const bg = flatten(input.background, BLACK)
  const fallback = (luminance(bg) > 0.4 ? FALLBACK_LIGHT : FALLBACK_DARK).split(' ')
  const ansi = Object.fromEntries(
    ANSI_KEYS.map((key, i) => {
      // A missing bright colour repeats its normal one before using a default.
      const color = input.ansi[key] ?? (i >= 8 ? input.ansi[ANSI_KEYS[i - 8]] : null)
      return [key, color ? toHex(flatten(color, bg)) : fallback[i]]
    })
  ) as Record<AnsiKey, string>
  const fg = flatten(input.foreground, bg)
  // An opaque selection hides coloured text under it, so soften it.
  const sel = input.selection ?? parseColor(ansi.blue)!
  return {
    background: toHex(bg),
    foreground: toHex(fg),
    cursor: toHex(flatten(input.cursor ?? fg, bg)),
    cursorAccent: toHex(flatten(input.cursorAccent ?? bg, bg)),
    selection: formatColor({ ...sel, a: sel.a < 1 ? sel.a : input.selection ? 0.6 : 0.3 }),
    ...ansi
  }
}

/** Window colours for a theme that only describes a terminal. */
export function deriveChrome(terminal: AnsiPalette): ChromeColors {
  const bg = flatten(parseColor(terminal.background) ?? BLACK, BLACK)
  const fg = flatten(parseColor(terminal.foreground) ?? mix(bg, BLACK, 1), bg)
  const dark = luminance(bg) < 0.4
  // The accent has to stand out from the background; blue usually does.
  const accent =
    [terminal.blue, terminal.brightBlue, terminal.cyan, terminal.magenta]
      .map((c) => parseColor(c))
      .find((c): c is Rgba => !!c && contrast(c, bg) >= 3) ?? fg
  return {
    bg: toHex(mix(bg, BLACK, dark ? 0.16 : 0.04)),
    panel: toHex(mix(bg, fg, dark ? 0.03 : 0)),
    panel2: toHex(mix(bg, fg, 0.08)),
    border: toHex(mix(bg, fg, 0.14)),
    fg: toHex(fg),
    muted: toHex(mix(bg, fg, 0.62)),
    accent: toHex(accent),
    accent2: terminal.magenta
  }
}

function makeTheme(name: string, terminal: AnsiPalette, chrome?: ChromeColors): Theme {
  const dark = luminance(parseColor(terminal.background) ?? BLACK) < 0.4
  return {
    id: newCustomId(name),
    name,
    group: 'Yours',
    dark,
    terminal,
    chrome: chrome ?? deriveChrome(terminal)
  }
}

const CHROME_KEYS = ['bg', 'panel', 'panel2', 'border', 'fg', 'muted', 'accent'] as const
const TERMINAL_KEYS = [
  'background',
  'foreground',
  'cursor',
  'cursorAccent',
  'selection',
  ...ANSI_KEYS
] as const

/**
 * Validate a DevTerm theme from a file, an imported settings bundle, or saved
 * settings. Returns null if a required colour is missing or not a colour.
 */
export function normalizeTheme(raw: unknown): Theme | null {
  if (!isObject(raw) || !isObject(raw.terminal)) return null
  const terminal: Partial<Record<keyof AnsiPalette, string>> = {}
  for (const key of TERMINAL_KEYS) {
    const color = parseColor(raw.terminal[key])
    if (!color) return null
    terminal[key] = formatColor(color)
  }
  const palette = terminal as unknown as AnsiPalette
  let chrome: ChromeColors | undefined
  if (isObject(raw.chrome)) {
    const out: Partial<Record<keyof ChromeColors, string>> = {}
    for (const key of CHROME_KEYS) {
      const color = parseColor(raw.chrome[key])
      if (!color) return null
      out[key] = formatColor(color)
    }
    for (const key of ['accent2', 'accentFg'] as const) {
      const color = parseColor(raw.chrome[key])
      if (color) out[key] = formatColor(color)
    }
    chrome = out as unknown as ChromeColors
  }
  const name = cleanName(raw.name, 'Custom theme')
  const theme = makeTheme(name, palette, chrome)
  if (typeof raw.id === 'string' && /^custom:[a-z0-9-]{1,80}$/.test(raw.id)) theme.id = raw.id
  if (raw.glass === true) {
    theme.glass = true
    theme.dark = raw.dark !== false
  }
  return theme
}

/** Validate a saved list, dropping broken entries and repeated ids. */
export function normalizeCustomThemes(raw: unknown): Theme[] {
  if (!Array.isArray(raw)) return []
  const byId = new Map<string, Theme>()
  for (const item of raw) {
    const theme = normalizeTheme(item)
    if (theme) byId.set(theme.id, theme)
    if (byId.size >= MAX_CUSTOM_THEMES) break
  }
  return [...byId.values()]
}

/** Remove comments and trailing commas, leaving string contents alone. */
export function stripJsonComments(text: string): string {
  const noComments = text.replace(/"(?:\\.|[^"\\])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m) =>
    m[0] === '"' ? m : ''
  )
  return noComments.replace(/"(?:\\.|[^"\\])*"|,(?=\s*[}\]])/g, (m) => (m[0] === '"' ? m : ''))
}

function fromVsCode(raw: Json, fallbackName: string): Theme {
  const colors = raw.colors as Json
  const pick = (...keys: string[]): Rgba | null => {
    for (const key of keys) {
      const color = parseColor(colors[key])
      if (color && color.a > 0) return color
    }
    return null
  }
  const background = pick('terminal.background', 'editor.background', 'panel.background')
  if (!background) {
    throw new Error('This VS Code theme has no editor or terminal background colour.')
  }
  const bg = flatten(background, BLACK)
  const light = luminance(bg) > 0.4
  const foreground =
    pick('terminal.foreground', 'editor.foreground', 'foreground') ??
    parseColor(light ? '#1f1f1f' : '#d4d4d4')!
  const ansi = Object.fromEntries(
    ANSI_KEYS.map((key) => [key, pick(`terminal.ansi${key[0].toUpperCase()}${key.slice(1)}`)])
  )
  const terminal = buildPalette({
    background: bg,
    foreground,
    cursor: pick('terminalCursor.foreground', 'editorCursor.foreground'),
    cursorAccent: pick('terminalCursor.background'),
    selection: pick('terminal.selectionBackground', 'editor.selectionBackground'),
    ansi
  })
  const base = deriveChrome(terminal)
  const solid = (fallback: string, ...keys: string[]) => {
    const color = pick(...keys)
    return color ? toHex(flatten(color, bg)) : fallback
  }
  // Many themes set accents to a near-background shade; those can't be accents.
  const accent = [
    'button.background',
    'activityBarBadge.background',
    'focusBorder',
    'textLink.foreground',
    'progressBar.background'
  ]
    .map((key) => pick(key))
    .map((color) => color && flatten(color, bg))
    .find((color) => color && contrast(color, bg) >= 2.5)
  return makeTheme(cleanName(raw.name, fallbackName), terminal, {
    ...base,
    bg: solid(base.bg, 'sideBar.background', 'activityBar.background'),
    panel: solid(base.panel, 'editorWidget.background', 'dropdown.background', 'menu.background'),
    panel2: solid(base.panel2, 'input.background', 'list.hoverBackground'),
    border: solid(base.border, 'panel.border', 'sideBar.border', 'editorGroup.border'),
    fg: solid(base.fg, 'foreground', 'sideBar.foreground', 'editor.foreground'),
    muted: solid(base.muted, 'descriptionForeground', 'tab.inactiveForeground'),
    accent: accent ? toHex(accent) : base.accent
  })
}

function fromWindowsTerminal(raw: Json, fallbackName: string): Theme | null {
  const color = (key: string) => parseColor(raw[key])
  const background = color('background')
  const foreground = color('foreground')
  if (!background || !foreground || !color('red') || !color('brightBlue')) return null
  const ansi = Object.fromEntries(
    // Windows Terminal says "purple" where ANSI says "magenta".
    ANSI_KEYS.map((key) => [
      key,
      color(key.replace('magenta', 'purple').replace('Magenta', 'Purple')) ?? color(key)
    ])
  )
  return makeTheme(
    cleanName(raw.name, fallbackName),
    buildPalette({
      background,
      foreground,
      cursor: color('cursorColor'),
      selection: color('selectionBackground'),
      ansi
    })
  )
}

function fromIterm(text: string, name: string): Theme {
  const colors = new Map<string, Rgba>()
  const entry = /<key>([^<]+)<\/key>\s*<dict>([\s\S]*?)<\/dict>/g
  for (let m = entry.exec(text); m; m = entry.exec(text)) {
    const part = (component: string) => {
      const value = new RegExp(
        `<key>${component} Component</key>\\s*<(?:real|integer)>([\\d.eE+-]+)<`
      ).exec(m![2])?.[1]
      const n = Number(value)
      return value !== undefined && Number.isFinite(n) ? Math.min(1, Math.max(0, n)) * 255 : null
    }
    const [r, g, b] = [part('Red'), part('Green'), part('Blue')]
    if (r !== null && g !== null && b !== null) colors.set(m[1].trim(), { r, g, b, a: 1 })
  }
  const background = colors.get('Background Color')
  const foreground = colors.get('Foreground Color')
  if (!background || !foreground) {
    throw new Error('This .itermcolors file has no background and foreground colours.')
  }
  return makeTheme(
    name,
    buildPalette({
      background,
      foreground,
      cursor: colors.get('Cursor Color'),
      cursorAccent: colors.get('Cursor Text Color'),
      selection: colors.get('Selection Color'),
      ansi: Object.fromEntries(ANSI_KEYS.map((key, i) => [key, colors.get(`Ansi ${i} Color`)]))
    })
  )
}

/** Ghostty (`palette = 1=#f00`) and kitty (`color1 #f00`) config files. */
function fromConfig(text: string, name: string): Theme | null {
  const values = new Map<string, Rgba>()
  for (const line of text.split(/\r?\n/)) {
    const m =
      /^\s*palette\s*=\s*(\d{1,2})\s*=\s*(#?[0-9a-f]{6})\s*$/i.exec(line) ??
      /^\s*color(\d{1,2})\s+(#[0-9a-f]{3,6})\s*$/i.exec(line) ??
      /^\s*([a-z_-]+)\s*(?:=|\s)\s*(#?[0-9a-f]{6}|#[0-9a-f]{3})\s*$/i.exec(line)
    const color = m && parseColor(m[2].startsWith('#') ? m[2] : `#${m[2]}`)
    if (m && color) values.set(m[1].replace(/_/g, '-').toLowerCase(), color)
  }
  const background = values.get('background')
  const foreground = values.get('foreground')
  if (!background || !foreground || !values.has('1')) return null
  return makeTheme(
    name,
    buildPalette({
      background,
      foreground,
      cursor: values.get('cursor-color') ?? values.get('cursor'),
      cursorAccent: values.get('cursor-text') ?? values.get('cursor-text-color'),
      selection: values.get('selection-background'),
      ansi: Object.fromEntries(ANSI_KEYS.map((key, i) => [key, values.get(String(i))]))
    })
  )
}

const UNKNOWN =
  'Not a theme DevTerm can read. Use a VS Code, Windows Terminal, iTerm2, Ghostty, kitty, or DevTerm theme.'

/** Parse a theme file (or pasted text). Throws an Error the operator can read. */
export function parseThemeFile(text: string, fileName = ''): Theme[] {
  if (text.length > MAX_THEME_FILE_BYTES) throw new Error('Theme files can be at most 1 MB.')
  const name = cleanName(
    fileName
      .replace(/\.[a-z]+$/i, '')
      .replace(/[-_]?color-theme$/i, '')
      .replace(/[-_]+/g, ' '),
    'Imported theme'
  )
  const body = text.replace(/^\uFEFF/, '').trim()
  if (!body) throw new Error('That file is empty.')
  if (body.startsWith('<')) return [fromIterm(body, name)]
  if (body[0] !== '{' && body[0] !== '[') {
    const theme = fromConfig(body, name)
    if (!theme) throw new Error(UNKNOWN)
    return [theme]
  }

  let raw: unknown
  try {
    raw = JSON.parse(stripJsonComments(body))
  } catch {
    throw new Error('That file is not valid JSON.')
  }
  if (isObject(raw) && isObject(raw.colors)) return [fromVsCode(raw, name)]
  if (isObject(raw) && typeof raw.include === 'string') {
    throw new Error(
      `This VS Code theme only extends "${cleanName(raw.include, 'another file')}". Import that file instead.`
    )
  }
  const list = Array.isArray(raw)
    ? raw
    : isObject(raw) && Array.isArray(raw.schemes)
      ? raw.schemes
      : [raw]
  const themes = list
    .slice(0, MAX_CUSTOM_THEMES)
    .map((item) => {
      if (!isObject(item)) return null
      const theme = normalizeTheme(item)
      // A shared file must not overwrite a theme that is already installed.
      return theme ? { ...theme, id: newCustomId(theme.name) } : fromWindowsTerminal(item, name)
    })
    .filter((t): t is Theme => !!t)
  if (!themes.length) throw new Error(UNKNOWN)
  return themes
}

/** The JSON "Export" writes, and that `parseThemeFile` reads back. */
export function serializeTheme(theme: Theme): string {
  const { name, dark, glass, terminal, chrome } = theme
  return JSON.stringify({ name, dark, ...(glass ? { glass } : {}), chrome, terminal }, null, 2)
}
