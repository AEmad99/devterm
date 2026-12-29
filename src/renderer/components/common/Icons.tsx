/**
 * Hand-built vector icon set — the app ships crisp SVGs instead of OS emoji, so
 * the chrome looks consistent across platforms and themes (icons inherit
 * `currentColor`). All glyphs share a 24×24 grid and a 1.7px stroke for a
 * cohesive line-weight. Pass `size` to scale; any other SVG prop passes through.
 */
import type { SVGProps } from 'react'

type IconProps = SVGProps<SVGSVGElement> & { size?: number }

function Svg({ size = 16, children, ...rest }: IconProps & { children: React.ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...rest}
    >
      {children}
    </svg>
  )
}

/** Brand mark: a rounded glass tile with a prompt chevron + caret block. */
export function LogoMark({ size = 22, ...rest }: SVGProps<SVGSVGElement> & { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" {...rest}>
      <defs>
        <linearGradient id="dt-logo" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="var(--accent)" stopOpacity="0.9" />
          <stop offset="1" stopColor="var(--accent)" stopOpacity="0.55" />
        </linearGradient>
      </defs>
      <rect x="1.5" y="1.5" width="29" height="29" rx="6" fill="url(#dt-logo)" />
      <rect
        x="1.5"
        y="1.5"
        width="29"
        height="29"
        rx="6"
        fill="none"
        stroke="#fff"
        strokeOpacity="0.25"
      />
      <path
        d="M9 10.5 13.5 16 9 21.5"
        fill="none"
        stroke="#fff"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <rect x="15.5" y="19.2" width="7.5" height="2.6" rx="1.3" fill="#fff" fillOpacity="0.92" />
    </svg>
  )
}

export const IconMenu = (p: IconProps) => (
  <Svg {...p}>
    <path d="M3.5 6.5h17M3.5 12h17M3.5 17.5h17" />
  </Svg>
)

export const IconSettings = (p: IconProps) => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="3.1" />
    <path d="M12 2.8v2.4M12 18.8v2.4M21.2 12h-2.4M5.2 12H2.8M18.5 5.5l-1.7 1.7M7.2 16.8l-1.7 1.7M18.5 18.5l-1.7-1.7M7.2 7.2 5.5 5.5" />
  </Svg>
)

export const IconKeyboard = (p: IconProps) => (
  <Svg {...p}>
    <rect x="2.5" y="5.5" width="19" height="13" rx="2.5" />
    <path d="M6 9h.01M9.5 9h.01M13 9h.01M16.5 9h.01M6 12.5h.01M9.5 12.5h.01M13 12.5h.01M16.5 12.5h.01M8 15.5h8" />
  </Svg>
)

/** Curly braces — reusable command snippets (distinct from the keyboard-shortcuts glyph). */
export const IconSnippet = (p: IconProps) => (
  <Svg {...p}>
    <path d="M8.5 4.5c-1.9 0-2.5.9-2.5 2.4v2.6c0 1.3-.7 2.1-2 2.5 1.3.4 2 1.2 2 2.5v2.6c0 1.5.6 2.4 2.5 2.4M15.5 4.5c1.9 0 2.5.9 2.5 2.4v2.6c0 1.3.7 2.1 2 2.5-1.3.4-2 1.2-2 2.5v2.6c0 1.5-.6 2.4-2.5 2.4" />
  </Svg>
)

/** Microphone — voice dictation. */
export const IconMic = (p: IconProps) => (
  <Svg {...p}>
    <rect x="9" y="2.5" width="6" height="11" rx="3" />
    <path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M8.5 21h7" />
  </Svg>
)

/** Local shell — a monitor with a prompt chevron. */
export const IconLocal = (p: IconProps) => (
  <Svg {...p}>
    <rect x="2.5" y="3.5" width="19" height="13" rx="2.2" />
    <path d="M9.5 20.5h5M12 16.5v4" />
    <path d="M6.5 8 9 10.5 6.5 13" strokeWidth="1.5" />
    <path d="M11 13h4" strokeWidth="1.5" />
  </Svg>
)

/** Remote SSH — a globe. */
export const IconRemote = (p: IconProps) => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="9" />
    <path d="M3 12h18M12 3c2.6 2.4 4 5.5 4 9s-1.4 6.6-4 9c-2.6-2.4-4-5.5-4-9s1.4-6.6 4-9Z" />
  </Svg>
)

/** Browser pane — a compass. */
export const IconBrowser = (p: IconProps) => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="9" />
    <path d="m15.5 8.5-2 5-5 2 2-5 5-2Z" />
  </Svg>
)

/** Grid of panes — a 2×2 window split. */
export const IconGrid = (p: IconProps) => (
  <Svg {...p}>
    <rect x="3" y="3" width="8" height="8" rx="1.5" />
    <rect x="13" y="3" width="8" height="8" rx="1.5" />
    <rect x="3" y="13" width="8" height="8" rx="1.5" />
    <rect x="13" y="13" width="8" height="8" rx="1.5" />
  </Svg>
)

/** Terminals home group — a window with a prompt. */
export const IconTerminals = (p: IconProps) => (
  <Svg {...p}>
    <rect x="2.5" y="4" width="19" height="16" rx="2.4" />
    <path d="M2.5 8.5h19" />
    <path d="M6.5 12.5 9 15l-2.5 2.5M11.5 17.5h5" strokeWidth="1.5" />
  </Svg>
)

/** A saved/launched group — stacked layers. */
export const IconGroup = (p: IconProps) => (
  <Svg {...p}>
    <path d="M12 3 3 7.5l9 4.5 9-4.5L12 3Z" />
    <path d="m3 12 9 4.5L21 12M3 16.5 12 21l9-4.5" />
  </Svg>
)

export const IconSave = (p: IconProps) => (
  <Svg {...p}>
    <path d="M5 3.5h11l3 3V19a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 4 19V5a1.5 1.5 0 0 1 1-1.5Z" />
    <path d="M8 3.5v5h6v-5M8 20.5v-6h8v6" />
  </Svg>
)

export const IconPlus = (p: IconProps) => (
  <Svg {...p}>
    <path d="M12 5v14M5 12h14" />
  </Svg>
)

export const IconCheck = (p: IconProps) => (
  <Svg {...p}>
    <path d="M5 12.5l4.5 4.5L19 7.5" />
  </Svg>
)
export const IconClose = (p: IconProps) => (
  <Svg {...p}>
    <path d="M6 6l12 12M18 6 6 18" />
  </Svg>
)

export const IconSearch = (p: IconProps) => (
  <Svg {...p}>
    <circle cx="10.5" cy="10.5" r="6.5" />
    <path d="m20 20-4.5-4.5" />
  </Svg>
)

export const IconPalette = (p: IconProps) => (
  <Svg {...p}>
    <rect x="3.5" y="4.5" width="17" height="15" rx="2.4" />
    <path d="M7 9l2.5 2.5L7 14M12.5 14h4.5" strokeWidth="1.5" />
  </Svg>
)

export const IconEdit = (p: IconProps) => (
  <Svg {...p}>
    <path d="M4 20h4l10.5-10.5a2 2 0 0 0 0-2.8l-1.2-1.2a2 2 0 0 0-2.8 0L4 16v4Z" />
    <path d="M13.5 6.5 17.5 10.5" />
  </Svg>
)

export const IconTrash = (p: IconProps) => (
  <Svg {...p}>
    <path d="M4 6.5h16M9 6.5V5a1.5 1.5 0 0 1 1.5-1.5h3A1.5 1.5 0 0 1 15 5v1.5" />
    <path d="M6.5 6.5 7.4 19a1.5 1.5 0 0 0 1.5 1.4h6.2a1.5 1.5 0 0 0 1.5-1.4l.9-12.5M10 10.5v6M14 10.5v6" />
  </Svg>
)

export const IconCopy = (p: IconProps) => (
  <Svg {...p}>
    <rect x="8.5" y="8.5" width="11" height="11" rx="1.5" />
    <path d="M5 15.5V5.5A1.5 1.5 0 0 1 6.5 4h9.5" />
  </Svg>
)

export const IconRefresh = (p: IconProps) => (
  <Svg {...p}>
    <path d="M20 11a8 8 0 1 0-.8 4.5" />
    <path d="M20 5v6h-6" />
  </Svg>
)

/** Clock with reverse arrow — saved agent session history. */
export const IconHistory = (p: IconProps) => (
  <Svg {...p}>
    <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
    <path d="M3 3v5h5" />
    <path d="M12 7v5l3 2" />
  </Svg>
)

/** Diff / changes — plus and minus stacked. */
export const IconDiff = (p: IconProps) => (
  <Svg {...p}>
    <path d="M5 9h8M5 15h5" />
    <path d="M17 7v5M14.5 9.5h5" />
  </Svg>
)

export const IconConnect = (p: IconProps) => (
  <Svg {...p}>
    <path d="m13 4-1.5 6h4L10 20l1.5-6h-4L13 4Z" />
  </Svg>
)

export const IconFolder = (p: IconProps) => (
  <Svg {...p}>
    <path d="M3.5 6.5A1.5 1.5 0 0 1 5 5h3.4a1.5 1.5 0 0 1 1.1.5l1.2 1.3a1.5 1.5 0 0 0 1.1.5H19a1.5 1.5 0 0 1 1.5 1.5v8A1.5 1.5 0 0 1 19 18H5a1.5 1.5 0 0 1-1.5-1.5v-10Z" />
  </Svg>
)

export const IconFile = (p: IconProps) => (
  <Svg {...p}>
    <path d="M6.5 3.5h7L18 8v11.5A1 1 0 0 1 17 20.5H6.5a1 1 0 0 1-1-1v-15a1 1 0 0 1 1-1Z" />
    <path d="M13 3.5V8h4.5" />
  </Svg>
)

export const IconLink = (p: IconProps) => (
  <Svg {...p}>
    <path d="M9.5 14.5 14.5 9.5" />
    <path d="M11 7l1.2-1.2a3.5 3.5 0 0 1 5 5L16 12M13 17l-1.2 1.2a3.5 3.5 0 0 1-5-5L8 12" />
  </Svg>
)

export const IconHome = (p: IconProps) => (
  <Svg {...p}>
    <path d="M4 11 12 4l8 7" />
    <path d="M6 9.5V19a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1V9.5" />
  </Svg>
)

export const IconArrowUp = (p: IconProps) => (
  <Svg {...p}>
    <path d="M12 19V6M6 11l6-6 6 6" />
  </Svg>
)

export const IconMerge = (p: IconProps) => (
  <Svg {...p}>
    <path d="M8 4v5.5L4.5 13M16 4v5.5L19.5 13" />
    <path d="M5 13h14M12 13v7" />
  </Svg>
)

/** Disclosure chevron — points down (collapsed); callers rotate 180° when expanded. */
export const IconChevron = (p: IconProps) => (
  <Svg {...p}>
    <path d="m6 9 6 6 6-6" />
  </Svg>
)

/** Focus / magnify — four arrows expanding to the corners. */
export const IconFocus = (p: IconProps) => (
  <Svg {...p}>
    <path d="M8 4H4v4M16 4h4v4M16 20h4v-4M8 20H4v-4" />
  </Svg>
)

/** Four-pane grid, used for the tmux session picker. */
export const IconTmux = (p: IconProps) => (
  <Svg {...p}>
    <rect x="3.5" y="3.5" width="17" height="17" rx="2.5" />
    <path d="M12 3.5v17M3.5 12h17" />
  </Svg>
)

/** Agent / AI sparkle — used as the Open Agent glyph in the pane tab strip. */
export const IconAgent = (p: IconProps) => (
  <Svg {...p}>
    <path d="m12 2.8 1.55 4.35L18 8.7l-4.45 1.55L12 14.6l-1.55-4.35L6 8.7l4.45-1.55L12 2.8Z" />
    <path d="m18.2 14.2.75 2.1 2.1.75-2.1.75-.75 2.1-.75-2.1-2.1-.75 2.1-.75.75-2.1Z" />
  </Svg>
)

/** Hide the agent pane; keep the process running. */
export const IconAgentHide = (p: IconProps) => (
  <Svg {...p}>
    <rect x="3.5" y="4.5" width="17" height="15" rx="2.2" />
    <path d="M3.5 9h17" />
    <path d="M12 12.5v5M9.6 15.2 12 17.5l2.4-2.3" />
  </Svg>
)

/** Show / dock the agent back into the pane. */
export const IconAgentShow = (p: IconProps) => (
  <Svg {...p}>
    <rect x="3.5" y="4.5" width="17" height="15" rx="2.2" />
    <path d="M3.5 9h17" />
    <path d="M12 17.5v-5M9.6 14.8 12 12.5l2.4 2.3" />
  </Svg>
)

/** Pop the agent out into a floating OS window. */
export const IconAgentFloat = (p: IconProps) => (
  <Svg {...p}>
    <rect x="3.5" y="8" width="12.5" height="12" rx="2" />
    <path d="M9.5 8V6.5A2 2 0 0 1 11.5 4.5H18.5A2 2 0 0 1 20.5 6.5V13.5A2 2 0 0 1 18.5 15.5H16" />
  </Svg>
)

/** Stop the agent process. */
export const IconAgentStop = (p: IconProps) => (
  <Svg {...p}>
    <rect x="6.5" y="6.5" width="11" height="11" rx="2.2" fill="currentColor" stroke="none" />
  </Svg>
)

export const IconActivity = (p: IconProps) => (
  <Svg {...p}>
    <path d="M3.5 12h3.2l2.1-6.5 3.4 13 2.3-6.5H20.5" />
  </Svg>
)

export const IconTransfer = (p: IconProps) => (
  <Svg {...p}>
    <path d="M7 4v16M4 7l3-3 3 3M17 20V4M14 17l3 3 3-3" />
  </Svg>
)

export const IconPorts = (p: IconProps) => (
  <Svg {...p}>
    <path d="M8.5 8.5h7v4.5H8.5z" />
    <path d="M10 13v3.5M14 13v3.5M8 17.5h8M12 8.5V5" />
  </Svg>
)

export const IconChevronLeft = (p: IconProps) => (
  <Svg {...p}>
    <path d="m14.5 5.5-7 6.5 7 6.5" />
  </Svg>
)

export const IconChevronRight = (p: IconProps) => (
  <Svg {...p}>
    <path d="m9.5 5.5 7 6.5-7 6.5" />
  </Svg>
)

export const IconArrowDown = (p: IconProps) => (
  <Svg {...p}>
    <path d="M12 5v13M6 13l6 6 6-6" />
  </Svg>
)

export const IconArrowLeft = (p: IconProps) => (
  <Svg {...p}>
    <path d="M19 12H6M11 6l-6 6 6 6" />
  </Svg>
)

export const IconArrowRight = (p: IconProps) => (
  <Svg {...p}>
    <path d="M5 12h13M13 6l6 6-6 6" />
  </Svg>
)

export const IconDownload = (p: IconProps) => (
  <Svg {...p}>
    <path d="M12 4v11M7.5 11.5 12 16l4.5-4.5M5 20h14" />
  </Svg>
)

export const IconExternal = (p: IconProps) => (
  <Svg {...p}>
    <path d="M14 5h5v5M19 5l-9 9" />
    <path d="M17 13.5V18a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 5 18V9A1.5 1.5 0 0 1 6.5 7.5H11" />
  </Svg>
)

export const IconMore = (p: IconProps) => (
  <Svg {...p}>
    <circle cx="6" cy="12" r="1.3" fill="currentColor" stroke="none" />
    <circle cx="12" cy="12" r="1.3" fill="currentColor" stroke="none" />
    <circle cx="18" cy="12" r="1.3" fill="currentColor" stroke="none" />
  </Svg>
)

export const IconSplit = (p: IconProps) => (
  <Svg {...p}>
    <rect x="3.5" y="4.5" width="17" height="15" rx="2.2" />
    <path d="M12 4.5v15" />
  </Svg>
)

export const IconInspect = (p: IconProps) => (
  <Svg {...p}>
    <path d="m8 7-3.5 5L8 17M16 7l3.5 5L16 17M13.5 6.5 10.5 17.5" />
  </Svg>
)

/** Review — an eye, used for the agent approval-review affordance. */
export const IconEye = (p: IconProps) => (
  <Svg {...p}>
    <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" />
    <circle cx="12" cy="12" r="2.6" />
  </Svg>
)

/** Pin — keeps a manager row pinned to the top of its list. */
export const IconPin = (p: IconProps) => (
  <Svg {...p}>
    <path d="M9 4h6l-1 6 3 3v2h-4.5V20l-1 1-1-1v-5H6v-2l3-3-1-6Z" />
  </Svg>
)

/** Empty-state illustration for "no terminals / empty group". */
export function EmptyTerminalArt({ size = 76 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 96 96" fill="none" aria-hidden="true">
      <rect
        x="10"
        y="16"
        width="76"
        height="58"
        rx="9"
        fill="var(--panel-2)"
        stroke="var(--border)"
        strokeWidth="1.5"
      />
      <path d="M10 30h76" stroke="var(--border)" strokeWidth="1.5" />
      <circle cx="20" cy="23" r="2.2" fill="var(--accent)" fillOpacity="0.85" />
      <circle cx="28" cy="23" r="2.2" fill="var(--muted)" fillOpacity="0.6" />
      <circle cx="36" cy="23" r="2.2" fill="var(--muted)" fillOpacity="0.4" />
      <path
        d="M22 44l8 7-8 7"
        stroke="var(--accent)"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path d="M38 58h22" stroke="var(--muted)" strokeWidth="3" strokeLinecap="round" />
      <rect x="64" y="50" width="14" height="5" rx="2.5" fill="var(--accent)" fillOpacity="0.5" />
    </svg>
  )
}
