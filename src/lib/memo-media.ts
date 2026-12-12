/**
 * A note may carry one picture: its ipfs:// link rides at the end of the memo,
 * so any client or explorer still sees a plain link.
 */
const MEDIA = /(?:^|\s)(ipfs:\/\/[A-Za-z0-9]+)\s*$/

/** The memo to send: the note, then the pinned picture's link. */
export function memoWithMedia(text: string, mediaUri: string | null): string {
  const note = text.trim()
  return mediaUri ? (note ? `${note} ${mediaUri}` : mediaUri) : note
}

/** A memo read back: its note and the picture it links at its end, if any. */
export function memoMedia(memo: string): { text: string; mediaUri: string | null } {
  const match = memo.match(MEDIA)
  if (!match) return { text: memo, mediaUri: null }
  return { text: memo.slice(0, match.index).trim(), mediaUri: match[1] }
}
