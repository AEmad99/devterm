/**
 * Copy text through the main process. `navigator.clipboard` doesn't work here:
 * the app window denies every web permission except the microphone, and the
 * rejected write is easy to miss. Resolves false when the copy failed.
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    await window.devterm.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}
