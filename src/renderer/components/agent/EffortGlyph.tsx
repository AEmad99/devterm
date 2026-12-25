/**
 * Rising whole-pixel reasoning-effort bar glyph matching T3 Code's `EffortGlyph`.
 * Renders crisp 2px vertical bars on integer pixel coordinates so they stay sharp on 1x displays.
 */
const OFF_LEVELS = new Set(['off', 'none'])
const NAMED_LEVELS = new Set(['auto', 'default', 'ultra', 'ultracode'])
const MAX_BARS = 6

export function resolveEffortBars(
  efforts: readonly string[],
  current: string | undefined
): { count: number; filled: number; special: string | null } {
  const ordinary = efforts.filter((e) => !NAMED_LEVELS.has(e.toLowerCase()))
  const list = ordinary.length >= 2 ? ordinary.slice(0, MAX_BARS + 1) : ['low', 'medium', 'high']
  const startsAtOff = OFF_LEVELS.has(list[0].toLowerCase())
  const count = Math.max(2, Math.min(MAX_BARS, startsAtOff ? list.length - 1 : list.length))
  if (!current) {
    return { count, filled: Math.max(1, Math.round(count / 2)), special: 'Default' }
  }
  const cur = current.toLowerCase()
  if (NAMED_LEVELS.has(cur)) {
    return { count, filled: count, special: cur }
  }
  if (OFF_LEVELS.has(cur)) {
    return { count, filled: 0, special: null }
  }
  const idx = list.findIndex((e) => e.toLowerCase() === cur)
  if (idx < 0) {
    return { count, filled: count, special: current }
  }
  return {
    count,
    filled: startsAtOff ? idx : Math.min(count, idx + 1),
    special: null
  }
}

function barHeights(count: number, maxBar: number): number[] {
  const step = Math.max(1, Math.round(maxBar / 2 / Math.max(count - 1, 1)))
  return Array.from({ length: count }, (_, index) => maxBar - (count - 1 - index) * step)
}

export function EffortGlyph({
  count,
  filled,
  height = 12
}: {
  count: number
  filled: number
  height?: number
}) {
  const step = 4
  const baselineInset = 2
  const maxBar = Math.max(6, height - baselineInset)
  const width = step * count - 2
  return (
    <svg
      aria-hidden="true"
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className="agent-chat-effort-glyph"
      style={{ width, height, flexShrink: 0 }}
    >
      {barHeights(count, maxBar).map((barHeight, index) => {
        const x = index * step
        return (
          <rect
            key={x}
            x={x}
            y={maxBar - barHeight}
            width={2}
            height={barHeight}
            rx={0.5}
            fill="currentColor"
            opacity={index < filled ? 1 : 0.34}
          />
        )
      })}
    </svg>
  )
}
