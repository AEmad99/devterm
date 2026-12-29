import type { ITheme } from '@xterm/xterm'
import type { TerminalBg } from '../store/settings'
import { contrast, ensureContrast, flatten, parseColor, toHex, type Rgba } from './color'
import { THEMES } from './theme-presets'
import { ANSI_KEYS, type Theme } from './theme-types'

/**
 * The theme engine. One `Theme` drives **both** the terminal's ANSI palette and
 * the app chrome (rail, tabs, panels, modals) via CSS custom properties.
 *
 * Built-in themes live in `theme-presets.ts`; the operator's own come from
 * `theme-import.ts` and are saved in the settings store, which registers them
 * here with `registerCustomThemes()`.
 *
 * `applyTheme()` writes the chrome tokens onto the document root and flips a
 * `data-glass` attribute used by the glass rules in base.css; `xtermTheme()`
 * turns a theme + the user's background settings into an xterm `ITheme`.
 * Everything else (faded accents, hovers, shadows) is derived in CSS.
 */

export { THEMES }
export type { AnsiPalette, ChromeColors, Theme } from './theme-types'

export const DEFAULT_THEME_ID = 'devterm-dark'

/** What translucent glass surfaces sit on, for contrast maths. */
const GLASS_BASE: Rgba = { r: 16, g: 18, b: 26, a: 1 }
const DARK_TEXT = '#0b0e14'
const LIGHT_TEXT = '#ffffff'

let customThemes: Theme[] = []

export function registerCustomThemes(themes: Theme[]): void {
  customThemes = themes
}

export function getTheme(id: string | undefined): Theme {
  return (
    customThemes.find((t) => t.id === id) ??
    THEMES.find((t) => t.id === id) ??
    THEMES.find((t) => t.id === DEFAULT_THEME_ID)!
  )
}

const solid = (value: string): Rgba => flatten(parseColor(value) ?? GLASS_BASE, GLASS_BASE)

/** Readable foreground (near-black or white) for text sitting on `bg`. */
export function readableOn(bg: string): string {
  const on = solid(bg)
  return contrast(solid(DARK_TEXT), on) >= contrast(solid(LIGHT_TEXT), on) ? DARK_TEXT : LIGHT_TEXT
}

/** xterm `ITheme` for a theme + the user's background settings. */
export function xtermTheme(theme: Theme, bg: TerminalBg): ITheme {
  const t = theme.terminal
  return {
    // A background image shows through, so the terminal layer goes fully clear.
    // Otherwise an explicit custom color overrides the theme background.
    background: bg.image ? 'rgba(0,0,0,0)' : bg.color || t.background,
    foreground: t.foreground,
    cursor: t.cursor,
    cursorAccent: t.cursorAccent,
    selectionBackground: t.selection,
    ...Object.fromEntries(ANSI_KEYS.map((key) => [key, t[key]]))
  }
}

/** Solid colour painted beneath the terminal (under an image, or as the host bg). */
export function terminalHostColor(theme: Theme): string {
  // Glass keeps the terminal host clear so the in-app glass surface shows through.
  return theme.glass ? 'transparent' : theme.terminal.background
}

/**
 * The CSS custom properties for a theme. Published palettes are often too faint
 * for small interface text (Tokyo Night's comment grey is 2.6:1), so text and
 * status colours are nudged until they read on the theme's own surfaces.
 */
export function themeTokens(theme: Theme): Record<string, string> {
  const c = theme.chrome
  const t = theme.terminal
  const surfaces = [c.bg, c.panel, c.panel2, t.background].map(solid)
  const readable = (value: string, min: number): string => {
    const start = solid(value)
    // Correct against the worst surface first; a pass there passes everywhere.
    const worst = [...surfaces].sort((a, b) => contrast(start, a) - contrast(start, b))[0]
    return toHex(ensureContrast(start, worst, min))
  }
  const accent = readable(c.accent, 3)
  const danger = readable(t.red, 3.5)
  const ok = readable(t.green, 3)
  const warn = readable(t.yellow, 3)
  return {
    '--bg': c.bg,
    '--bg-term': t.background,
    '--panel': c.panel,
    '--panel-2': c.panel2,
    '--border': c.border,
    '--fg': readable(c.fg, 7),
    '--muted': readable(c.muted, 4.5),
    '--accent': accent,
    '--accent-2': c.accent2 ?? accent,
    '--accent-fg': accent === c.accent && c.accentFg ? c.accentFg : readableOn(accent),
    '--selection': t.selection,
    '--term-fg': t.foreground,
    '--agent': accent,
    '--danger': danger,
    '--ok': ok,
    '--status-warn': warn,
    '--tab-status-warn': warn,
    '--tab-status-error': danger,
    '--tab-status-pending': warn,
    '--tab-status-attention': ok,
    '--tab-status-running': readable(t.blue, 3),
    '--tab-status-unread': readable(t.magenta, 3),
    // Glass themes keep a static ambient bloom to sample; solid themes stay flat.
    '--ambient-strength': theme.glass ? '1' : '0',
    // Light surfaces need a much softer shadow and scrim than dark ones.
    '--shadow-strength': theme.dark ? '1' : '0.35'
  }
}

/** Paint a theme onto this window, and match the native title bar to it. */
export function applyTheme(theme: Theme): void {
  const root = document.documentElement
  for (const [key, value] of Object.entries(themeTokens(theme))) root.style.setProperty(key, value)
  root.dataset.theme = theme.id
  root.dataset.dark = theme.dark ? 'on' : 'off'
  root.dataset.glass = theme.glass ? 'on' : 'off'
  root.style.colorScheme = theme.dark ? 'dark' : 'light'
  try {
    void window.devterm?.window?.setGlass(!!theme.glass)
    void window.devterm?.window?.setAppearance({
      dark: theme.dark,
      background: toHex(solid(theme.chrome.bg))
    })
  } catch {
    /* main bridge not ready / unsupported — CSS still applies */
  }
}
