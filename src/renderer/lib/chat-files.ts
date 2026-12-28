import { MAX_CHAT_FILE_BYTES, type AgentChatFile } from '@shared/types'

/**
 * Files to attach from a paste. Office apps put a picture next to copied text,
 * where the text is what was meant. Files copied in a file manager also come
 * with text (their paths) on some systems, but only those exist on disk.
 */
export function filesToPaste<T>(files: T[], text: string, pathOf: (file: T) => string): T[] {
  return text.trim() ? files.filter((f) => pathOf(f)) : files
}

/** Names of dropped or pasted folders. Call it inside the event; the data is gone afterwards. */
export function folderNames(data: Pick<DataTransfer, 'items'>): Set<string> {
  const names = new Set<string>()
  for (const item of data.items) {
    const entry = item.kind === 'file' ? item.webkitGetAsEntry() : null
    if (entry?.isDirectory) names.add(entry.name)
  }
  return names
}

/**
 * Prepare one file for a message. `inPlace` points a local agent at the
 * original, so it can edit the file and size does not matter. Otherwise, or
 * when the file has no path, DevTerm keeps a copy.
 */
export async function attachChatFile(
  file: File,
  { inPlace, isDir }: { inPlace: boolean; isDir: boolean }
): Promise<AgentChatFile> {
  const { name } = file
  const path = inPlace ? window.devterm.agentChat.pathForFile(file) : ''
  if (path) return { id: path, name, path, isDir, size: isDir ? undefined : file.size }
  if (isDir) {
    throw new Error(`${name} is a folder. Zip it first, or copy it to the host from Files.`)
  }
  if (file.size > MAX_CHAT_FILE_BYTES) {
    throw new Error(`${name} is larger than 50 MB. Copy it to the host from Files, then @ it here.`)
  }
  const data = await file.arrayBuffer().catch(() => {
    throw new Error(`${name} could not be read.`)
  })
  const id = await window.devterm.agentChat.saveFile(name, new Uint8Array(data))
  return { id, name, size: file.size }
}
