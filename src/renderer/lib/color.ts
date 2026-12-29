/** Small colour helpers for the theme engine. Channels are 0–255, alpha 0–1. */
export interface Rgba {
  r: number
  g: number
  b: number
  a: number
}

const BLACK: Rgba = { r: 0, g: 0, b: 0, a: 1 }
const WHITE: Rgba = { r: 255, g: 255, b: 255, a: 1 }

/**
 * Parse `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`, `rgb()` or `rgba()`. Anything
 * else (named colours, `url()`, `var()`) is null: uploaded themes only ever
 * reach CSS through here, so they can't carry arbitrary CSS values.
 */
export function parseColor(value: unknown): Rgba | null {
  if (typeof value !== 'string') return null
  const text = value.trim()
  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(text)?.[1]
  if (hex) {
    const full = hex.length <= 4 ? [...hex].map((c) => c + c).join('') : hex
    const at = (i: number) => parseInt(full.slice(i, i + 2), 16)
    return { r: at(0), g: at(2), b: at(4), a: full.length === 8 ? at(6) / 255 : 1 }
  }
  const fn =
    /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:,\s*(\d*\.?\d+)\s*)?\)$/i.exec(text)
  if (!fn) return null
  const [r, g, b] = [Number(fn[1]), Number(fn[2]), Number(fn[3])]
  const a = fn[4] === undefined ? 1 : Number(fn[4])
  if (r > 255 || g > 255 || b > 255 || a > 1) return null
  return { r, g, b, a }
}

export function toHex({ r, g, b }: Rgba): string {
  return '#' + [r, g, b].map((c) => Math.round(c).toString(16).padStart(2, '0')).join('')
}

/** Opaque colours become `#rrggbb`; translucent ones keep their alpha. */
export function formatColor(c: Rgba): string {
  return c.a >= 1 ? toHex(c) : `rgba(${c.r}, ${c.g}, ${c.b}, ${Math.round(c.a * 100) / 100})`
}

/** `amount` of `b` mixed into `a` (0 = all `a`, 1 = all `b`). */
export function mix(a: Rgba, b: Rgba, amount: number): Rgba {
  const at = (x: number, y: number) => x + (y - x) * amount
  return { r: at(a.r, b.r), g: at(a.g, b.g), b: at(a.b, b.b), a: 1 }
}

/** Flatten a translucent colour onto an opaque one. */
export function flatten(top: Rgba, under: Rgba): Rgba {
  return top.a >= 1 ? top : mix(under, top, top.a)
}

export function luminance({ r, g, b }: Rgba): number {
  const lin = (c: number) => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}

/** WCAG contrast ratio between two opaque colours (1–21). */
export function contrast(a: Rgba, b: Rgba): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

/**
 * Nudge `color` toward white or black until it reads on `on` at `min` contrast.
 * A colour that already passes is returned unchanged.
 */
export function ensureContrast(color: Rgba, on: Rgba, min: number): Rgba {
  if (contrast(color, on) >= min) return color
  const target = contrast(WHITE, on) >= contrast(BLACK, on) ? WHITE : BLACK
  for (let step = 1; step < 20; step++) {
    const next = mix(color, target, step / 20)
    if (contrast(next, on) >= min) return next
  }
  return target
}
