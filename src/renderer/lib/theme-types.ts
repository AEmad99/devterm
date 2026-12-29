export interface AnsiPalette {
  background: string
  foreground: string
  cursor: string
  /** Text drawn *under* a block cursor — usually the background colour. */
  cursorAccent: string
  selection: string
  black: string
  red: string
  green: string
  yellow: string
  blue: string
  magenta: string
  cyan: string
  white: string
  brightBlack: string
  brightRed: string
  brightGreen: string
  brightYellow: string
  brightBlue: string
  brightMagenta: string
  brightCyan: string
  brightWhite: string
}

export interface ChromeColors {
  /** App background token (alpha is used by in-app glass surfaces). */
  bg: string
  /** Raised panels: sidebars, tab strips, modals. */
  panel: string
  /** Slightly lighter panel: toolbars, inputs' surroundings, hovers' base. */
  panel2: string
  /** Hairline borders/dividers. */
  border: string
  /** Primary text. */
  fg: string
  /** Secondary/dimmed text. */
  muted: string
  /** Brand/selection accent. */
  accent: string
  /** Secondary accent — drives the two-tone ambient backdrop glow and gradient
   *  flourishes. Falls back to `accent` (single-hue glow) when omitted. */
  accent2?: string
  /** Optional override for text on an accent-filled control (else auto by luminance). */
  accentFg?: string
}

export interface Theme {
  id: string
  name: string
  /** Short tag shown in the picker, e.g. "Dark" / "Glass". */
  group: string
  dark: boolean
  /** Frosted in-app surfaces: translucent fills + backdrop blur sampled over the
   *  ambient backdrop layer. The OS window stays opaque on Electron 29, so this
   *  is an in-app depth illusion, not real window see-through. */
  glass?: boolean
  terminal: AnsiPalette
  chrome: ChromeColors
}

/** The 16 ANSI slots, in the order terminals number them (0–15). */
export const ANSI_KEYS = [
  'black',
  'red',
  'green',
  'yellow',
  'blue',
  'magenta',
  'cyan',
  'white',
  'brightBlack',
  'brightRed',
  'brightGreen',
  'brightYellow',
  'brightBlue',
  'brightMagenta',
  'brightCyan',
  'brightWhite'
] as const
