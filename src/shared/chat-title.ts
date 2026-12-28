const MAX_QUICK_TITLE = 48

/** Openers that say nothing about the subject, e.g. "for some reason", "can you please". */
const FILLER =
  /^(?:(?:hi|hey|hello|ok|okay|so|well|please|pls|also|for some reason|(?:can|could|would|will) you|i(?: would|'d)? (?:want|need|like)(?: you)? to|i want|i need|help me(?: to)?|let'?s)\b[\s,.!:-]*)+/i

/**
 * Short title taken from the prompt itself. Shown until the agent has written a
 * real one, and kept when it can't. `fileName` names a message without text.
 */
export function quickTitle(prompt: string, fileName?: string): string {
  const flat = prompt
    .replace(/```[\s\S]*?(?:```|$)/g, ' ')
    .replace(/^\s*\/(?=[a-z])/i, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!flat) return prompt.trim() ? 'Code snippet' : (fileName ?? 'Attached image')
  const body = flat.replace(FILLER, '') || flat
  const sentence = /^.{8,}?[.?!;](?=\s|$)/.exec(body)?.[0] ?? body
  let title = sentence.replace(/[\s.,;:!?]+$/, '') || body
  if (title.length > MAX_QUICK_TITLE) {
    const cut = title.slice(0, MAX_QUICK_TITLE)
    const space = cut.lastIndexOf(' ')
    title = `${(space > 16 ? cut.slice(0, space) : cut).replace(/[\s.,;:!?]+$/, '')}…`
  }
  return title[0].toUpperCase() + title.slice(1)
}
