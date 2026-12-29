import { useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, DragEvent } from 'react'
import { useSettings, useTheme } from '../../store/settings'
import { applyTheme, getTheme, readableOn, THEMES, type Theme } from '../../lib/themes'
import {
  deriveChrome,
  MAX_THEME_FILE_BYTES,
  newCustomId,
  parseThemeFile,
  serializeTheme,
  THEME_FILE_ACCEPT
} from '../../lib/theme-import'
import { ANSI_KEYS, type AnsiPalette, type ChromeColors } from '../../lib/theme-types'
import { flatten, formatColor, luminance, parseColor, toHex } from '../../lib/color'
import Button from '../common/Button'
import { IconArrowLeft, IconDownload, IconEdit, IconPlus, IconTrash } from '../common/Icons'

type Filter = 'all' | 'dark' | 'light' | 'glass' | 'yours'

const FILTERS: { id: Filter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'dark', label: 'Dark' },
  { id: 'light', label: 'Light' },
  { id: 'glass', label: 'Glass' },
  { id: 'yours', label: 'Yours' }
]

const isCustom = (theme: Theme) => theme.id.startsWith('custom:')

function matches(theme: Theme, filter: Filter): boolean {
  if (filter === 'all') return true
  if (filter === 'yours') return isCustom(theme)
  if (filter === 'glass') return !!theme.glass
  return !theme.glass && (filter === 'dark') === theme.dark
}

/** `#rrggbb` for a colour input, which can't show transparency. */
function inputHex(value: string): string {
  const color = parseColor(value)
  return color ? toHex(flatten(color, { r: 16, g: 18, b: 26, a: 1 })) : '#000000'
}

/** A small drawing of the app in this theme: rail, tab strip, and a prompt. */
function ThemePreview({ theme }: { theme: Theme }) {
  const t = theme.terminal
  const c = theme.chrome
  return (
    <span
      className={`theme-mini${theme.glass ? ' is-glass' : ''}`}
      aria-hidden="true"
      style={
        {
          background: t.background,
          color: t.foreground,
          '--mini-bg': c.bg,
          '--mini-line': c.border,
          '--mini-fg': c.fg,
          '--mini-muted': c.muted,
          '--mini-accent': c.accent,
          '--mini-accent-2': c.accent2 ?? c.accent
        } as CSSProperties
      }
    >
      <span className="theme-mini-rail">
        <i />
        <i />
        <i />
      </span>
      <span className="theme-mini-main">
        <span className="theme-mini-tabs">
          <i />
          <i />
        </span>
        <span className="theme-mini-term">
          <span>
            <b style={{ color: t.green }}>~/app</b> <b style={{ color: t.magenta }}>git</b> push
          </span>
          <span>
            <b style={{ color: t.blue }}>main</b> <b style={{ color: t.yellow }}>+12</b>{' '}
            <b style={{ color: t.red }}>-3</b>
            <i className="theme-mini-caret" style={{ background: t.cursor }} />
          </span>
          <span className="theme-mini-dots">
            {[t.red, t.yellow, t.green, t.cyan, t.blue, t.magenta].map((color, i) => (
              <i key={i} style={{ background: color }} />
            ))}
          </span>
        </span>
      </span>
    </span>
  )
}

/** Settings → Appearance: pick, import, make, and edit colour themes. */
export default function ThemeSettings({
  onConfirm
}: {
  /** Ask first, using the Settings dialog's own confirmation. */
  onConfirm: (action: {
    title: string
    message: string
    confirmLabel: string
    run: () => void
  }) => void
}) {
  const themeId = useSettings((s) => s.themeId)
  const customThemes = useSettings((s) => s.customThemes)
  const terminalBg = useSettings((s) => s.terminalBg)
  const [filter, setFilter] = useState<Filter>('all')
  const [query, setQuery] = useState('')
  const [hint, setHint] = useState<{ text: string; error?: boolean } | null>(null)
  const [dragging, setDragging] = useState(false)
  const [draft, setDraft] = useState<Theme | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  // Closing Settings while editing drops the unsaved colours.
  useEffect(() => () => useSettings.getState().setThemePreview(null), [])

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    return [...customThemes, ...THEMES].filter(
      (t) => matches(t, filter) && t.name.toLowerCase().includes(q)
    )
  }, [customThemes, filter, query])

  const pick = (id: string) => {
    useSettings.getState().setThemeId(id)
    applyTheme(getTheme(id))
  }

  const importFiles = async (files: File[]) => {
    if (!files.length) return
    const added: Theme[] = []
    const failed: string[] = []
    for (const file of files) {
      try {
        if (file.size > MAX_THEME_FILE_BYTES) throw new Error('Theme files can be at most 1 MB.')
        added.push(...parseThemeFile(await file.text(), file.name))
      } catch (e) {
        failed.push(`${file.name}: ${(e as Error).message}`)
      }
    }
    if (added.length) {
      const dropped = useSettings.getState().saveCustomThemes(added)
      const kept = added.slice(0, added.length - dropped)
      if (dropped) failed.push(`${dropped} skipped because you already have 100 themes.`)
      if (kept.length) {
        pick(kept[0].id)
        setFilter('yours')
        setQuery('')
      }
      const ok =
        kept.length === 1 ? `Added and applied ${kept[0].name}.` : `Added ${kept.length} themes.`
      setHint({ text: [ok, ...failed].join(' '), error: failed.length > 0 })
    } else {
      setHint({ text: failed.join(' '), error: true })
    }
  }

  const onDrop = (e: DragEvent) => {
    e.preventDefault()
    setDragging(false)
    void importFiles([...e.dataTransfer.files])
  }

  const edit = (theme: Theme) => {
    const next = isCustom(theme)
      ? theme
      : {
          ...theme,
          id: newCustomId(theme.name),
          name: `${theme.name} copy`.slice(0, 48),
          group: 'Yours'
        }
    setHint(null)
    setDraft(next)
    useSettings.getState().setThemePreview(next)
  }

  const closeEditor = () => {
    setDraft(null)
    useSettings.getState().setThemePreview(null)
  }

  const exportTheme = (theme: Theme) => {
    const url = URL.createObjectURL(new Blob([serializeTheme(theme)], { type: 'application/json' }))
    const link = document.createElement('a')
    link.href = url
    link.download = `${theme.name.replace(/[^\w-]+/g, '-').toLowerCase() || 'theme'}.json`
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
  }

  const remove = (theme: Theme) =>
    onConfirm({
      title: `Delete ${theme.name}?`,
      message: 'This removes the theme from DevTerm. Export it first if you want to keep a copy.',
      confirmLabel: 'Delete theme',
      run: () => {
        useSettings.getState().removeCustomTheme(theme.id)
        setHint(null)
      }
    })

  if (draft) {
    return (
      <ThemeEditor
        draft={draft}
        onChange={(next) => {
          setDraft(next)
          useSettings.getState().setThemePreview(next)
        }}
        onCancel={closeEditor}
        onSave={() => {
          const theme = { ...draft, name: draft.name.trim() || 'Custom theme' }
          const dropped = useSettings.getState().saveCustomThemes([theme])
          if (dropped) {
            setHint({ text: 'You already have 100 themes. Delete one first.', error: true })
          } else {
            pick(theme.id)
            setFilter('yours')
            setHint({ text: `Saved ${theme.name}.` })
          }
          closeEditor()
        }}
      />
    )
  }

  const current = getTheme(themeId)
  return (
    <div
      className={`settings-card theme-gallery${dragging ? ' is-dragging' : ''}`}
      onDragOver={(e) => {
        if (![...e.dataTransfer.types].includes('Files')) return
        e.preventDefault()
        setDragging(true)
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false)
      }}
      onDrop={onDrop}
    >
      <div className="theme-gallery-head">
        <div className="settings-card-header">
          <h4>Color theme</h4>
          <p className="settings-card-subtitle">Colors the terminal and the whole window.</p>
        </div>
        <div className="theme-gallery-actions">
          <Button size="sm" onClick={() => edit(current)}>
            <IconEdit size={13} />
            Customize
          </Button>
          <Button size="sm" variant="primary" onClick={() => fileRef.current?.click()}>
            <IconPlus size={13} />
            Import theme
          </Button>
          <input
            ref={fileRef}
            type="file"
            multiple
            hidden
            accept={THEME_FILE_ACCEPT}
            aria-label="Theme files"
            onChange={(e) => {
              const files = [...(e.target.files ?? [])]
              e.target.value = ''
              void importFiles(files)
            }}
          />
        </div>
      </div>

      <div className="theme-gallery-tools">
        <input
          type="text"
          className="text-input"
          placeholder="Search themes"
          aria-label="Search themes"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <div className="seg-group" role="group" aria-label="Filter themes">
          {FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              className={`seg ${filter === f.id ? 'active' : ''}`}
              aria-pressed={filter === f.id}
              onClick={() => setFilter(f.id)}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {hint && (
        <p className={`theme-gallery-hint${hint.error ? ' is-error' : ''}`} role="status">
          {hint.text}
        </p>
      )}
      {(terminalBg.color || terminalBg.image) && (
        <p className="theme-gallery-hint">
          Your own terminal background is on, so themes don’t change it.{' '}
          <button
            type="button"
            className="link-btn"
            onClick={() => useSettings.getState().setTerminalBg({ color: '', image: null })}
          >
            Use the theme’s background
          </button>
        </p>
      )}

      {shown.length ? (
        <div className="theme-grid">
          {shown.map((t) => (
            <div key={t.id} className={`theme-swatch${t.id === themeId ? ' active' : ''}`}>
              <button
                type="button"
                className="theme-swatch-pick"
                aria-pressed={t.id === themeId}
                aria-label={`Use ${t.name}`}
                onClick={() => pick(t.id)}
              >
                <ThemePreview theme={t} />
                <span className="theme-swatch-name">{t.name}</span>
              </button>
              {isCustom(t) && (
                <span className="theme-swatch-actions">
                  <Button
                    variant="icon"
                    size="xs"
                    title="Edit"
                    aria-label={`Edit ${t.name}`}
                    onClick={() => edit(t)}
                  >
                    <IconEdit size={12} />
                  </Button>
                  <Button
                    variant="icon"
                    size="xs"
                    title="Export"
                    aria-label={`Export ${t.name}`}
                    onClick={() => exportTheme(t)}
                  >
                    <IconDownload size={12} />
                  </Button>
                  <Button
                    variant="icon"
                    size="xs"
                    title="Delete"
                    aria-label={`Delete ${t.name}`}
                    onClick={() => remove(t)}
                  >
                    <IconTrash size={12} />
                  </Button>
                </span>
              )}
            </div>
          ))}
        </div>
      ) : (
        <div className="theme-gallery-empty">
          {filter === 'yours' && !query
            ? 'No themes of your own yet. Import a file, or customize the current theme.'
            : 'No themes match.'}
        </div>
      )}

      <p className="theme-gallery-foot">
        Drop files here to import. Works with VS Code and Cursor themes (.json), Windows Terminal
        schemes, iTerm2 (.itermcolors), Ghostty, and kitty.
      </p>
    </div>
  )
}

const WINDOW_FIELDS: { key: keyof ChromeColors; label: string }[] = [
  { key: 'accent', label: 'Accent' },
  { key: 'bg', label: 'Sidebar and status bar' },
  { key: 'panel', label: 'Menus and dialogs' },
  { key: 'panel2', label: 'Raised controls' },
  { key: 'border', label: 'Borders' },
  { key: 'fg', label: 'Text' },
  { key: 'muted', label: 'Secondary text' }
]

const TERMINAL_FIELDS: { key: keyof AnsiPalette; label: string }[] = [
  { key: 'background', label: 'Background' },
  { key: 'foreground', label: 'Text' },
  { key: 'cursor', label: 'Cursor' },
  { key: 'selection', label: 'Selection' }
]

const ansiLabel = (key: string) =>
  key.replace(/^bright(.)/, (_m, c: string) => `Bright ${c.toLowerCase()}`)

function ColorField({
  label,
  value,
  onChange,
  compact
}: {
  label: string
  value: string
  onChange: (value: string) => void
  compact?: boolean
}) {
  const hex = inputHex(value)
  return (
    <label className={`color-field${compact ? ' is-compact' : ''}`} title={`${label}: ${hex}`}>
      <input
        type="color"
        value={hex}
        aria-label={label}
        onChange={(e) => {
          // The picker has no alpha; keep whatever transparency was there.
          const next = parseColor(e.target.value)
          if (next) onChange(formatColor({ ...next, a: parseColor(value)?.a ?? 1 }))
        }}
      />
      {!compact && <span className="color-field-label">{label}</span>}
      {!compact && <code>{hex}</code>}
    </label>
  )
}

function ThemeEditor({
  draft,
  onChange,
  onCancel,
  onSave
}: {
  draft: Theme
  onChange: (theme: Theme) => void
  onCancel: () => void
  onSave: () => void
}) {
  const setChrome = (key: keyof ChromeColors, value: string) =>
    onChange({
      ...draft,
      chrome: {
        ...draft.chrome,
        [key]: value,
        ...(key === 'accent' ? { accentFg: readableOn(value) } : {})
      }
    })
  const setTerminal = (key: keyof AnsiPalette, value: string) => {
    const terminal = { ...draft.terminal, [key]: value }
    const bg = parseColor(terminal.background)
    onChange({
      ...draft,
      terminal,
      dark: bg && !draft.glass ? luminance(bg) < 0.4 : draft.dark
    })
  }

  return (
    <>
      <div className="settings-card theme-editor">
        <div className="theme-editor-head">
          <Button variant="icon" aria-label="Back to themes" title="Back" onClick={onCancel}>
            <IconArrowLeft size={15} />
          </Button>
          <input
            type="text"
            className="text-input"
            aria-label="Theme name"
            maxLength={48}
            value={draft.name}
            onChange={(e) => onChange({ ...draft, name: e.target.value })}
          />
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button variant="primary" onClick={onSave}>
            Save theme
          </Button>
        </div>
        <EditorPreview />
      </div>

      <div className="settings-card">
        <div className="settings-card-header">
          <h4>Terminal</h4>
        </div>
        <div className="color-grid">
          {TERMINAL_FIELDS.map((f) => (
            <ColorField
              key={f.key}
              label={f.label}
              value={draft.terminal[f.key]}
              onChange={(v) => setTerminal(f.key, v)}
            />
          ))}
        </div>
        <div className="ansi-grid" role="group" aria-label="Terminal colors">
          {ANSI_KEYS.map((key) => (
            <ColorField
              key={key}
              compact
              label={ansiLabel(key)}
              value={draft.terminal[key]}
              onChange={(v) => setTerminal(key, v)}
            />
          ))}
        </div>
      </div>

      <div className="settings-card">
        <div className="theme-gallery-head">
          <div className="settings-card-header">
            <h4>Window</h4>
            <p className="settings-card-subtitle">
              Text that would be hard to read is adjusted automatically.
            </p>
          </div>
          {!draft.glass && (
            <Button
              size="sm"
              title="Work out the window colors from the terminal colors"
              onClick={() => onChange({ ...draft, chrome: deriveChrome(draft.terminal) })}
            >
              Match terminal
            </Button>
          )}
        </div>
        <div className="color-grid">
          {WINDOW_FIELDS.map((f) => (
            <ColorField
              key={f.key}
              label={f.label}
              value={draft.chrome[f.key] ?? draft.chrome.accent}
              onChange={(v) => setChrome(f.key, v)}
            />
          ))}
        </div>
      </div>
    </>
  )
}

function EditorPreview() {
  const theme = useTheme()
  return <ThemePreview theme={theme} />
}
