import { ANSI_KEYS, type AnsiPalette, type ChromeColors, type Theme } from './theme-types'

/**
 * Built-in themes. Adding one = append a `preset()` with its 16 ANSI colours
 * (normal then bright, in the usual black→white order) and the chrome colours.
 * Text contrast is corrected when the theme is applied, so keep the palette as
 * its author published it.
 */

type Kind = 'dark' | 'light' | 'glass'

const GROUP: Record<Kind, string> = { dark: 'Dark', light: 'Light', glass: 'Glass' }

function preset(
  id: string,
  name: string,
  kind: Kind,
  def: Pick<AnsiPalette, 'background' | 'foreground' | 'cursor' | 'cursorAccent' | 'selection'> & {
    chrome: ChromeColors
    ansi: string
  }
): Theme {
  const { chrome, ansi, ...base } = def
  const colors = ansi.split(' ')
  const palette = Object.fromEntries(ANSI_KEYS.map((key, i) => [key, colors[i]])) as Pick<
    AnsiPalette,
    (typeof ANSI_KEYS)[number]
  >
  return {
    id,
    name,
    group: GROUP[kind],
    dark: kind !== 'light',
    ...(kind === 'glass' ? { glass: true } : {}),
    terminal: { ...base, ...palette },
    chrome
  }
}

export const THEMES: Theme[] = [
  preset('devterm-dark', 'DevTerm Dark', 'dark', {
    chrome: {
      bg: '#141414',
      panel: '#1c1c1c',
      panel2: '#262626',
      border: '#2a2a2a',
      fg: '#e4e4e4',
      muted: '#9a9a9a',
      accent: '#81a1c1',
      accent2: '#a78bfa'
    },
    background: '#181818',
    foreground: '#d8d8d8',
    cursor: '#e4e4e4',
    cursorAccent: '#181818',
    selection: 'rgba(129,161,193,0.30)',
    ansi:
      '#242424 #f0616d #6fcf97 #e5b567 #7cb2f0 #b99cf5 #6cc7d1 #d0d0d0 ' +
      '#6a6a6a #ff7b86 #8be0ae #f2c97d #9cc6f7 #ccb5fa #8edae2 #ffffff'
  }),
  preset('pitch-black', 'Pitch Black', 'dark', {
    chrome: {
      bg: '#000000',
      panel: '#0a0a0a',
      panel2: '#161616',
      border: '#1f1f1f',
      fg: '#ededed',
      muted: '#8f8f8f',
      accent: '#ffffff',
      accent2: '#7c5cff',
      accentFg: '#000000'
    },
    background: '#000000',
    foreground: '#ededed',
    cursor: '#ffffff',
    cursorAccent: '#000000',
    selection: 'rgba(255,255,255,0.22)',
    ansi:
      '#1a1a1a #ff5c66 #4ade80 #ffb224 #52a8ff #bf7af0 #2dd4bf #d4d4d4 ' +
      '#666666 #ff8088 #86efac #ffd074 #8cc6ff #d6a6fa #7ceadb #ffffff'
  }),
  preset('neon-black', 'Neon Black', 'dark', {
    chrome: {
      bg: '#000000',
      panel: '#08080c',
      panel2: '#13131a',
      border: '#1d1d29',
      fg: '#eceaf6',
      muted: '#8f8ca6',
      accent: '#00e5a8',
      accent2: '#ff3d9a',
      accentFg: '#001a12'
    },
    background: '#000000',
    foreground: '#eceaf6',
    cursor: '#00e5a8',
    cursorAccent: '#000000',
    selection: 'rgba(0,229,168,0.24)',
    ansi:
      '#16161f #ff4d6d #00e5a8 #ffd23f #4d9fff #c65cff #22d3ee #d5d3e3 ' +
      '#6b6880 #ff7a93 #5cf2c8 #ffe07a #85bdff #da94ff #6ee7f7 #ffffff'
  }),
  preset('tokyo-night', 'Tokyo Night', 'dark', {
    chrome: {
      bg: '#16161e',
      panel: '#1a1b26',
      panel2: '#20212e',
      border: '#2a2c3d',
      fg: '#c0caf5',
      muted: '#565f89',
      accent: '#7aa2f7',
      accent2: '#bb9af7'
    },
    background: '#1a1b26',
    foreground: '#c0caf5',
    cursor: '#c0caf5',
    cursorAccent: '#1a1b26',
    selection: 'rgba(122,162,247,0.30)',
    ansi:
      '#15161e #f7768e #9ece6a #e0af68 #7aa2f7 #bb9af7 #7dcfff #a9b1d6 ' +
      '#414868 #f7768e #9ece6a #e0af68 #7aa2f7 #bb9af7 #7dcfff #c0caf5'
  }),
  preset('dracula', 'Dracula', 'dark', {
    chrome: {
      bg: '#21222c',
      panel: '#282a36',
      panel2: '#343746',
      border: '#3a3c4e',
      fg: '#f8f8f2',
      muted: '#6272a4',
      accent: '#bd93f9',
      accent2: '#ff79c6'
    },
    background: '#282a36',
    foreground: '#f8f8f2',
    cursor: '#f8f8f2',
    cursorAccent: '#282a36',
    selection: 'rgba(189,147,249,0.35)',
    ansi:
      '#21222c #ff5555 #50fa7b #f1fa8c #bd93f9 #ff79c6 #8be9fd #f8f8f2 ' +
      '#6272a4 #ff6e6e #69ff94 #ffffa5 #d6acff #ff92df #a4ffff #ffffff'
  }),
  preset('catppuccin-mocha', 'Catppuccin Mocha', 'dark', {
    chrome: {
      bg: '#181825',
      panel: '#1e1e2e',
      panel2: '#313244',
      border: '#45475a',
      fg: '#cdd6f4',
      muted: '#7f849c',
      accent: '#cba6f7',
      accent2: '#f5c2e7'
    },
    background: '#1e1e2e',
    foreground: '#cdd6f4',
    cursor: '#f5e0dc',
    cursorAccent: '#1e1e2e',
    selection: 'rgba(203,166,247,0.30)',
    ansi:
      '#45475a #f38ba8 #a6e3a1 #f9e2af #89b4fa #cba6f7 #94e2d5 #bac2de ' +
      '#585b70 #f38ba8 #a6e3a1 #f9e2af #89b4fa #cba6f7 #94e2d5 #a6adc8'
  }),
  preset('nord', 'Nord', 'dark', {
    chrome: {
      bg: '#2e3440',
      panel: '#3b4252',
      panel2: '#434c5e',
      border: '#4c566a',
      fg: '#eceff4',
      muted: '#7b88a1',
      accent: '#88c0d0',
      accent2: '#81a1c1'
    },
    background: '#2e3440',
    foreground: '#d8dee9',
    cursor: '#d8dee9',
    cursorAccent: '#2e3440',
    selection: 'rgba(136,192,208,0.30)',
    ansi:
      '#3b4252 #bf616a #a3be8c #ebcb8b #81a1c1 #b48ead #88c0d0 #e5e9f0 ' +
      '#4c566a #bf616a #a3be8c #ebcb8b #81a1c1 #b48ead #8fbcbb #eceff4'
  }),
  preset('gruvbox', 'Gruvbox Dark', 'dark', {
    chrome: {
      bg: '#1d2021',
      panel: '#282828',
      panel2: '#3c3836',
      border: '#504945',
      fg: '#ebdbb2',
      muted: '#928374',
      accent: '#fe8019',
      accent2: '#d3869b',
      accentFg: '#1d2021'
    },
    background: '#282828',
    foreground: '#ebdbb2',
    cursor: '#ebdbb2',
    cursorAccent: '#282828',
    selection: 'rgba(254,128,25,0.28)',
    ansi:
      '#3c3836 #cc241d #98971a #d79921 #458588 #b16286 #689d6a #a89984 ' +
      '#928374 #fb4934 #b8bb26 #fabd2f #83a598 #d3869b #8ec07c #ebdbb2'
  }),
  preset('one-dark', 'One Dark', 'dark', {
    chrome: {
      bg: '#21252b',
      panel: '#282c34',
      panel2: '#2c313a',
      border: '#3a3f4b',
      fg: '#abb2bf',
      muted: '#5c6370',
      accent: '#61afef',
      accent2: '#c678dd'
    },
    background: '#282c34',
    foreground: '#abb2bf',
    cursor: '#528bff',
    cursorAccent: '#282c34',
    selection: 'rgba(97,175,239,0.28)',
    ansi:
      '#282c34 #e06c75 #98c379 #e5c07b #61afef #c678dd #56b6c2 #abb2bf ' +
      '#5c6370 #e06c75 #98c379 #e5c07b #61afef #c678dd #56b6c2 #ffffff'
  }),
  preset('solarized-dark', 'Solarized Dark', 'dark', {
    chrome: {
      bg: '#002b36',
      panel: '#073642',
      panel2: '#0a4250',
      border: '#0e4b5a',
      fg: '#eee8d5',
      muted: '#93a1a1',
      accent: '#268bd2',
      accent2: '#2aa198'
    },
    background: '#002b36',
    foreground: '#839496',
    cursor: '#93a1a1',
    cursorAccent: '#002b36',
    selection: 'rgba(38,139,210,0.30)',
    ansi:
      '#073642 #dc322f #859900 #b58900 #268bd2 #d33682 #2aa198 #eee8d5 ' +
      '#586e75 #cb4b16 #586e75 #657b83 #839496 #6c71c4 #93a1a1 #fdf6e3'
  }),
  preset('ayu-mirage', 'Ayu Mirage', 'dark', {
    chrome: {
      bg: '#171b24',
      panel: '#1f2430',
      panel2: '#232834',
      border: '#2a3140',
      fg: '#cbccc6',
      muted: '#707a8c',
      accent: '#ffcc66',
      accent2: '#5ccfe6',
      accentFg: '#171b24'
    },
    background: '#1f2430',
    foreground: '#cbccc6',
    cursor: '#ffcc66',
    cursorAccent: '#1f2430',
    selection: 'rgba(255,204,102,0.25)',
    ansi:
      '#191e2a #ed8274 #87d96c #ffd173 #6dcbfa #dabafa #5ccfe6 #c7c7c7 ' +
      '#686868 #f28779 #a6cc70 #ffd580 #73d0ff #dfbfff #95e6cb #ffffff'
  }),
  preset('github-dark', 'GitHub Dark', 'dark', {
    chrome: {
      bg: '#010409',
      panel: '#161b22',
      panel2: '#21262d',
      border: '#30363d',
      fg: '#e6edf3',
      muted: '#8b949e',
      accent: '#2f81f7',
      accent2: '#a371f7'
    },
    background: '#0d1117',
    foreground: '#e6edf3',
    cursor: '#e6edf3',
    cursorAccent: '#0d1117',
    selection: 'rgba(56,139,253,0.35)',
    ansi:
      '#484f58 #ff7b72 #3fb950 #d29922 #58a6ff #bc8cff #39c5cf #b1bac4 ' +
      '#6e7681 #ffa198 #56d364 #e3b341 #79c0ff #d2a8ff #56d4dd #ffffff'
  }),
  preset('monokai', 'Monokai', 'dark', {
    chrome: {
      bg: '#1e1f1c',
      panel: '#2d2e27',
      panel2: '#3e3d32',
      border: '#414339',
      fg: '#f8f8f2',
      muted: '#a59f85',
      accent: '#a6e22e',
      accent2: '#f92672'
    },
    background: '#272822',
    foreground: '#f8f8f2',
    cursor: '#f8f8f0',
    cursorAccent: '#272822',
    selection: 'rgba(166,226,46,0.22)',
    ansi:
      '#3b3c35 #f92672 #a6e22e #f4bf75 #66d9ef #ae81ff #a1efe4 #f8f8f2 ' +
      '#75715e #ff5c93 #c0f060 #ffd899 #9be7f6 #c9a9ff #c4f7ef #ffffff'
  }),
  preset('rose-pine', 'Rosé Pine', 'dark', {
    chrome: {
      bg: '#191724',
      panel: '#1f1d2e',
      panel2: '#26233a',
      border: '#2f2b45',
      fg: '#e0def4',
      muted: '#908caa',
      accent: '#c4a7e7',
      accent2: '#ebbcba'
    },
    background: '#191724',
    foreground: '#e0def4',
    cursor: '#e0def4',
    cursorAccent: '#191724',
    selection: 'rgba(196,167,231,0.25)',
    ansi:
      '#26233a #eb6f92 #31748f #f6c177 #9ccfd8 #c4a7e7 #ebbcba #e0def4 ' +
      '#6e6a86 #eb6f92 #31748f #f6c177 #9ccfd8 #c4a7e7 #ebbcba #e0def4'
  }),
  preset('kanagawa', 'Kanagawa', 'dark', {
    chrome: {
      bg: '#16161d',
      panel: '#1f1f28',
      panel2: '#2a2a37',
      border: '#363646',
      fg: '#dcd7ba',
      muted: '#938f83',
      accent: '#7e9cd8',
      accent2: '#957fb8'
    },
    background: '#1f1f28',
    foreground: '#dcd7ba',
    cursor: '#c8c093',
    cursorAccent: '#1f1f28',
    selection: 'rgba(126,156,216,0.30)',
    ansi:
      '#090618 #c34043 #76946a #c0a36e #7e9cd8 #957fb8 #6a9589 #c8c093 ' +
      '#727169 #e82424 #98bb6c #e6c384 #7fb4ca #938aa9 #7aa89f #dcd7ba'
  }),
  preset('everforest', 'Everforest', 'dark', {
    chrome: {
      bg: '#232a2e',
      panel: '#2d353b',
      panel2: '#343f44',
      border: '#3d484d',
      fg: '#d3c6aa',
      muted: '#9da9a0',
      accent: '#a7c080',
      accent2: '#7fbbb3'
    },
    background: '#2d353b',
    foreground: '#d3c6aa',
    cursor: '#d3c6aa',
    cursorAccent: '#2d353b',
    selection: 'rgba(167,192,128,0.25)',
    ansi:
      '#475258 #e67e80 #a7c080 #dbbc7f #7fbbb3 #d699b6 #83c092 #d3c6aa ' +
      '#7a8478 #e67e80 #a7c080 #dbbc7f #7fbbb3 #d699b6 #83c092 #fdf6e3'
  }),
  preset('night-owl', 'Night Owl', 'dark', {
    chrome: {
      bg: '#010e1a',
      panel: '#0b2942',
      panel2: '#13344f',
      border: '#1d3b53',
      fg: '#d6deeb',
      muted: '#7f9bb3',
      accent: '#82aaff',
      accent2: '#c792ea'
    },
    background: '#011627',
    foreground: '#d6deeb',
    cursor: '#80a4c2',
    cursorAccent: '#011627',
    selection: 'rgba(130,170,255,0.28)',
    ansi:
      '#0b2942 #ef5350 #22da6e #addb67 #82aaff #c792ea #21c7a8 #d6deeb ' +
      '#575656 #ef5350 #22da6e #ffeb95 #82aaff #c792ea #7fdbca #ffffff'
  }),
  preset('vesper', 'Vesper', 'dark', {
    chrome: {
      bg: '#0b0b0b',
      panel: '#161616',
      panel2: '#232323',
      border: '#282828',
      fg: '#ffffff',
      muted: '#a0a0a0',
      accent: '#ffc799',
      accent2: '#99ffe4'
    },
    background: '#101010',
    foreground: '#ffffff',
    cursor: '#ffc799',
    cursorAccent: '#101010',
    selection: 'rgba(255,199,153,0.22)',
    ansi:
      '#232323 #f5a191 #90b99f #e6b99d #aca1cf #e29eca #ea83a5 #dcdcdc ' +
      '#7e7e7e #ff8080 #99ffe4 #ffc799 #b9aeda #ecaad6 #f591b2 #ffffff'
  }),
  preset('synthwave', 'Synthwave 84', 'dark', {
    chrome: {
      bg: '#1e1a2e',
      panel: '#2a2139',
      panel2: '#382f50',
      border: '#40355c',
      fg: '#f4eeff',
      muted: '#a79bc4',
      accent: '#ff7edb',
      accent2: '#36f9f6'
    },
    background: '#262335',
    foreground: '#ffffff',
    cursor: '#ff7edb',
    cursorAccent: '#262335',
    selection: 'rgba(255,126,219,0.26)',
    ansi:
      '#39324f #fe4450 #72f1b8 #f3e70f #03edf9 #ff7edb #36f9f6 #e6e0f0 ' +
      '#848bbd #ff6b75 #97f6cc #fede5d #6ff4fb #ffa5e6 #7dfbf9 #ffffff'
  }),
  preset('devterm-light', 'DevTerm Light', 'light', {
    chrome: {
      bg: '#f4f4f5',
      panel: '#ffffff',
      panel2: '#ececee',
      border: '#dfdfe2',
      fg: '#1f1f23',
      muted: '#66666e',
      accent: '#2f6feb',
      accent2: '#7c3aed'
    },
    background: '#fcfcfc',
    foreground: '#1f1f23',
    cursor: '#1f1f23',
    cursorAccent: '#fcfcfc',
    selection: 'rgba(47,111,235,0.20)',
    ansi:
      '#1f1f23 #cf222e #1a7f4b #946200 #2563c9 #8a3fd1 #0b7a85 #6e6e76 ' +
      '#55555c #a81d27 #136339 #7a5100 #1b4ea3 #6f2db0 #075e67 #2b2b30'
  }),
  preset('github-light', 'GitHub Light', 'light', {
    chrome: {
      bg: '#f6f8fa',
      panel: '#ffffff',
      panel2: '#eaeef2',
      border: '#d0d7de',
      fg: '#1f2328',
      muted: '#59636e',
      accent: '#0969da',
      accent2: '#8250df'
    },
    background: '#ffffff',
    foreground: '#1f2328',
    cursor: '#0969da',
    cursorAccent: '#ffffff',
    selection: 'rgba(9,105,218,0.20)',
    ansi:
      '#24292f #cf222e #116329 #7d4e00 #0969da #8250df #1b7c83 #6e7781 ' +
      '#57606a #a40e26 #1a7f37 #633c01 #218bff #a475f9 #3192aa #424a53'
  }),
  preset('catppuccin-latte', 'Catppuccin Latte', 'light', {
    chrome: {
      bg: '#e6e9ef',
      panel: '#eff1f5',
      panel2: '#dce0e8',
      border: '#ccd0da',
      fg: '#4c4f69',
      muted: '#6c6f85',
      accent: '#8839ef',
      accent2: '#ea76cb'
    },
    background: '#eff1f5',
    foreground: '#4c4f69',
    cursor: '#dc8a78',
    cursorAccent: '#eff1f5',
    selection: 'rgba(136,57,239,0.18)',
    ansi:
      '#5c5f77 #d20f39 #40a02b #df8e1d #1e66f5 #ea76cb #179299 #7c7f93 ' +
      '#6c6f85 #d20f39 #40a02b #df8e1d #1e66f5 #ea76cb #179299 #4c4f69'
  }),
  preset('solarized-light', 'Solarized Light', 'light', {
    chrome: {
      bg: '#eee8d5',
      panel: '#fdf6e3',
      panel2: '#e7e0cb',
      border: '#ddd6c1',
      fg: '#586e75',
      muted: '#657b83',
      accent: '#268bd2',
      accent2: '#2aa198'
    },
    background: '#fdf6e3',
    foreground: '#586e75',
    cursor: '#586e75',
    cursorAccent: '#fdf6e3',
    selection: 'rgba(38,139,210,0.20)',
    ansi:
      '#073642 #dc322f #859900 #b58900 #268bd2 #d33682 #2aa198 #93a1a1 ' +
      '#586e75 #cb4b16 #718200 #9a7400 #1f78b6 #6c71c4 #22857d #657b83'
  }),
  preset('rose-pine-dawn', 'Rosé Pine Dawn', 'light', {
    chrome: {
      bg: '#f2e9e1',
      panel: '#fffaf3',
      panel2: '#f0e6de',
      border: '#dfdad9',
      fg: '#575279',
      muted: '#797593',
      accent: '#907aa9',
      accent2: '#d7827e'
    },
    background: '#faf4ed',
    foreground: '#575279',
    cursor: '#575279',
    cursorAccent: '#faf4ed',
    selection: 'rgba(144,122,169,0.22)',
    ansi:
      '#575279 #b4637a #286983 #ea9d34 #56949f #907aa9 #d7827e #797593 ' +
      '#797593 #b4637a #286983 #ea9d34 #56949f #907aa9 #d7827e #575279'
  }),
  preset('glass', 'Glass', 'glass', {
    chrome: {
      bg: 'rgba(16,18,26,0.55)',
      panel: 'rgba(28,32,44,0.45)',
      panel2: 'rgba(44,49,66,0.50)',
      border: 'rgba(255,255,255,0.10)',
      fg: '#e8ebf5',
      muted: '#aab2c6',
      accent: '#8ab4ff',
      accent2: '#cba6f7'
    },
    background: 'rgba(18,20,28,0.42)',
    foreground: '#e8ebf5',
    cursor: '#9bbcff',
    cursorAccent: '#12141c',
    selection: 'rgba(138,180,255,0.30)',
    ansi:
      '#1b1e29 #ff7a8a #a6e3a1 #f4d58d #8ab4ff #cba6f7 #86e1fc #d7dbe8 ' +
      '#5b6478 #ff8f9d #b8efb3 #ffe1a3 #a6c8ff #d9bcff #a3ecff #ffffff'
  }),
  preset('aurora', 'Aurora', 'glass', {
    chrome: {
      bg: 'rgba(7, 15, 19, 0.55)',
      panel: 'rgba(13, 26, 30, 0.45)',
      panel2: 'rgba(22, 41, 46, 0.50)',
      border: 'rgba(255, 255, 255, 0.10)',
      fg: '#e6f7f3',
      muted: '#8fb3ad',
      accent: '#5eead4',
      accent2: '#c084fc',
      accentFg: '#06121a'
    },
    background: 'rgba(9, 18, 22, 0.42)',
    foreground: '#e6f7f3',
    cursor: '#5eead4',
    cursorAccent: '#091216',
    selection: 'rgba(94, 234, 212, 0.28)',
    ansi:
      '#0a141a #ff8a9a #7ee7c7 #ffd98a #7dd3fc #c9a6ff #5eead4 #d7eae6 ' +
      '#4d6b6b #ff9fb0 #9bf0d6 #ffe6ab #a5e0ff #dcc2ff #8ff3e4 #ffffff'
  })
]
