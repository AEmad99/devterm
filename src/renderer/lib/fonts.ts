import '@fontsource-variable/inter/wght.css'
import '@fontsource-variable/jetbrains-mono/wght.css'

/** Bundled fonts, so the interface looks the same on every PC. */
export const BUNDLED_MONO = 'JetBrains Mono Variable'

/**
 * xterm measures its character grid once, and a font that arrives later leaves
 * the grid the wrong size. Load the bundled terminal font before the first
 * terminal mounts, but never hold up startup for it.
 */
export async function loadBundledFonts(): Promise<void> {
  const faces = ['400', '700'].map((weight) =>
    document.fonts.load(`${weight} 14px "${BUNDLED_MONO}"`)
  )
  const timeout = new Promise<void>((resolve) => setTimeout(resolve, 1500))
  await Promise.race([Promise.allSettled(faces), timeout])
}
