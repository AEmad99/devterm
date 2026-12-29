import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { contrast, flatten, parseColor, type Rgba } from './color'
import {
  deriveChrome,
  normalizeCustomThemes,
  parseThemeFile,
  serializeTheme,
  stripJsonComments
} from './theme-import'
import { getTheme, registerCustomThemes, THEMES, themeTokens } from './themes'

const BASE: Rgba = { r: 16, g: 18, b: 26, a: 1 }
const rgb = (value: string) => flatten(parseColor(value)!, BASE)

describe('built-in themes', () => {
  it('have unique ids and only real colours', () => {
    assert.equal(new Set(THEMES.map((t) => t.id)).size, THEMES.length)
    for (const theme of THEMES) {
      for (const [key, value] of Object.entries({ ...theme.terminal, ...theme.chrome })) {
        assert.ok(parseColor(value), `${theme.id}.${key} = ${value}`)
      }
    }
  })

  it('keep interface text readable on every surface', () => {
    for (const theme of THEMES) {
      const tokens = themeTokens(theme)
      for (const surface of ['--bg', '--bg-term', '--panel', '--panel-2']) {
        const on = rgb(tokens[surface])
        const at = (token: string) => contrast(rgb(tokens[token]), on)
        assert.ok(at('--fg') >= 7, `${theme.id} text on ${surface}`)
        assert.ok(at('--muted') >= 4.5, `${theme.id} secondary text on ${surface}`)
        assert.ok(at('--accent') >= 3, `${theme.id} accent on ${surface}`)
      }
      const button = contrast(rgb(tokens['--accent-fg']), rgb(tokens['--accent']))
      assert.ok(button >= 4.5, `${theme.id} button label ${button.toFixed(2)}`)
    }
  })

  it('has a truly black theme', () => {
    const black = getTheme('pitch-black')
    assert.equal(black.terminal.background, '#000000')
    assert.equal(black.chrome.bg, '#000000')
  })
})

describe('parseColor', () => {
  it('rejects CSS that is not a plain colour', () => {
    for (const bad of ['url(http://x/y)', 'var(--x)', 'red', '#12', 'rgb(1,2,3);x', 7, null]) {
      assert.equal(parseColor(bad), null, String(bad))
    }
  })
})

describe('parseThemeFile', () => {
  it('reads a VS Code theme with comments and trailing commas', () => {
    const [theme] = parseThemeFile(
      `{
        // a comment
        "name": "My // Theme", "type": "dark",
        "colors": {
          "editor.background": "#101020", /* why */
          "editor.foreground": "#eeeeff",
          "terminal.ansiRed": "#ff0000",
          "sideBar.background": "#0a0a18",
          "button.background": "#8888ff",
          "editor.selectionBackground": "#ffffff20",
        },
      }`,
      'x-color-theme.json'
    )
    assert.equal(theme.name, 'My // Theme')
    assert.equal(theme.dark, true)
    assert.equal(theme.terminal.background, '#101020')
    assert.equal(theme.terminal.red, '#ff0000')
    assert.equal(theme.terminal.brightRed, '#ff0000')
    assert.equal(theme.chrome.bg, '#0a0a18')
    assert.equal(theme.chrome.accent, '#8888ff')
    assert.match(theme.terminal.selection, /^rgba\(255, 255, 255, 0\.13\)$/)
    assert.match(theme.id, /^custom:/)
  })

  const scheme = {
    name: 'Campbell',
    background: '#0C0C0C',
    foreground: '#CCCCCC',
    cursorColor: '#FFFFFF',
    selectionBackground: '#FFFFFF',
    black: '#0C0C0C',
    red: '#C50F1F',
    green: '#13A10E',
    yellow: '#C19C00',
    blue: '#0037DA',
    purple: '#881798',
    cyan: '#3A96DD',
    white: '#CCCCCC',
    brightBlack: '#767676',
    brightRed: '#E74856',
    brightGreen: '#16C60C',
    brightYellow: '#F9F1A5',
    brightBlue: '#3B78FF',
    brightPurple: '#B4009E',
    brightCyan: '#61D6D6',
    brightWhite: '#F2F2F2'
  }

  it('reads Windows Terminal schemes, alone or inside settings.json', () => {
    const [one] = parseThemeFile(JSON.stringify(scheme))
    assert.equal(one.terminal.magenta, '#881798')
    assert.equal(one.terminal.brightMagenta, '#b4009e')
    const many = parseThemeFile(
      JSON.stringify({ profiles: {}, schemes: [scheme, { ...scheme, name: 'Two' }, { bad: 1 }] })
    )
    assert.deepEqual(
      many.map((t) => t.name),
      ['Campbell', 'Two']
    )
  })

  it('reads iTerm2, Ghostty, and kitty files', () => {
    const color = (key: string, r: number, g: number, b: number) =>
      `<key>${key}</key><dict><key>Color Space</key><string>sRGB</string>` +
      `<key>Red Component</key><real>${r}</real><key>Green Component</key><real>${g}</real>` +
      `<key>Blue Component</key><real>${b}</real></dict>`
    const [iterm] = parseThemeFile(
      `<?xml version="1.0"?><plist><dict>${color('Ansi 1 Color', 1, 0, 0)}` +
        `${color('Background Color', 1, 1, 1)}${color('Foreground Color', 0, 0, 0)}</dict></plist>`,
      'Paper_Light.itermcolors'
    )
    assert.equal(iterm.name, 'Paper Light')
    assert.equal(iterm.dark, false)
    assert.equal(iterm.terminal.red, '#ff0000')

    const [ghostty] = parseThemeFile(
      'palette = 1=#ff0000\npalette = 12=#0000ff\nbackground = 000000\nforeground = ffffff\ncursor-color = 00ff00'
    )
    assert.equal(ghostty.terminal.brightBlue, '#0000ff')
    assert.equal(ghostty.terminal.cursor, '#00ff00')

    const [kitty] = parseThemeFile('# hi\nbackground #000000\nforeground #ffffff\ncolor1  #aa0000')
    assert.equal(kitty.terminal.red, '#aa0000')
  })

  it('round-trips an exported theme, including glass', () => {
    for (const id of ['pitch-black', 'github-light', 'glass']) {
      const source = getTheme(id)
      const [back] = parseThemeFile(serializeTheme(source))
      assert.equal(back.name, source.name)
      assert.equal(back.dark, source.dark)
      assert.equal(!!back.glass, !!source.glass)
      assert.equal(back.terminal.red, source.terminal.red)
      assert.equal(back.chrome.accent, source.chrome.accent)
      assert.notEqual(back.id, source.id)
    }
  })

  it('explains files it cannot use', () => {
    assert.throws(() => parseThemeFile(''), /empty/)
    assert.throws(() => parseThemeFile('{ nope'), /not valid JSON/)
    assert.throws(() => parseThemeFile('{"a":1}'), /Not a theme/)
    assert.throws(() => parseThemeFile('hello'), /Not a theme/)
    assert.throws(() => parseThemeFile('{"include":"./base.json"}'), /base\.json/)
  })
})

describe('saved custom themes', () => {
  it('drops entries with missing or unsafe colours', () => {
    const good = JSON.parse(serializeTheme(getTheme('nord')))
    const list = normalizeCustomThemes([
      { ...good, id: 'custom:nord-1' },
      { ...good, id: 'custom:bad', chrome: { ...good.chrome, bg: 'url(http://x)' } },
      { name: 'no colours' },
      null
    ])
    assert.deepEqual(
      list.map((t) => t.id),
      ['custom:nord-1']
    )
    assert.deepEqual(normalizeCustomThemes('nope'), [])
  })

  it('resolve by id, and fall back to the default once removed', () => {
    const theme = { ...getTheme('nord'), id: 'custom:mine', name: 'Mine' }
    registerCustomThemes([theme])
    assert.equal(getTheme('custom:mine').name, 'Mine')
    registerCustomThemes([])
    assert.equal(getTheme('custom:mine').id, 'devterm-dark')
  })

  it('derives readable window colours from any terminal palette', () => {
    for (const theme of THEMES.filter((t) => !t.glass)) {
      const chrome = deriveChrome(theme.terminal)
      const tokens = themeTokens({ ...theme, chrome })
      assert.ok(contrast(rgb(tokens['--muted']), rgb(chrome.panel2)) >= 4.5, theme.id)
    }
  })
})

describe('stripJsonComments', () => {
  it('leaves strings alone', () => {
    const text = '{"a": "http://x, }", // c\n "b": [1, 2, ], }'
    assert.deepEqual(JSON.parse(stripJsonComments(text)), { a: 'http://x, }', b: [1, 2] })
  })
})
