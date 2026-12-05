/**
 * Fits a share-card headline to its column: both the Juicebox card and the
 * JuiceScan theme render their 700-weight titles with this rule. Starting from
 * the theme's approved size, the size only drops when the measured title needs
 * more than two lines, and the text is only cut (at a grapheme boundary, with
 * an ellipsis) when even the readable minimum cannot hold it.
 */

/**
 * Advance widths in font units for ASCII 32–126 of
 * public/fonts/PPAgrandir-WideBold.woff (unitsPerEm 1000), the weight-700
 * face both themes draw headlines with. Read once with fontTools cmap/hmtx.
 * The renderer handles kerning. Its final line clamp also handles the small
 * differences between measured advances and the typeset result.
 */
// prettier-ignore
const ADVANCES = [
  241, 306, 240, 891, 779, 957, 872, 111, 229, 229, 458, 651, 265, 465, 252, 453,
  846, 625, 720, 739, 735, 738, 766, 647, 763, 807, 252, 265, 562, 651, 562, 674,
  1030, 846, 816, 919, 875, 700, 672, 956, 853, 291, 665, 779, 623, 1088, 874, 969,
  800, 969, 855, 779, 720, 843, 837, 1341, 838, 786, 731, 233, 454, 233, 604, 602,
  268, 788, 740, 714, 740, 714, 566, 732, 694, 258, 259, 640, 248, 1083, 694, 732,
  740, 740, 576, 641, 596, 694, 699, 1084, 679, 697, 624, 305, 144, 305, 733,
]
const UNITS_PER_EM = 1000
// A glyph outside the table measures as 'W', the font's widest ASCII advance.
// This deliberately allows extra width for glyphs outside the bundled Latin table.
const WIDE = 1341

const segmenter = new Intl.Segmenter('en', { granularity: 'grapheme' })
const graphemes = (text: string) => [...segmenter.segment(text)].map(part => part.segment)

/** Bound work before segmenting untrusted metadata. Leave a complete final grapheme. */
export function boundedShareText(value: string): string {
  const bounded = value.length > 256
    ? graphemes(value.slice(0, 256)).slice(0, -1).join('') + '…'
    : value
  return bounded.trim().replace(/\s+/gu, ' ')
}

/** The physical width of one rendered run, in pixels, erring wide. */
function measure(text: string, fontSize: number, tracking: number): number {
  let units = 0
  let count = 0
  for (const character of text) {
    const index = character.codePointAt(0)! - 32
    units += index >= 0 && index < ADVANCES.length ? ADVANCES[index] : WIDE
    count++
  }
  // Negative tracking tightens the gaps between glyphs, positive tracking is
  // counted on every glyph: either rounding errs wide.
  return (units * fontSize) / UNITS_PER_EM + tracking * Math.max(0, tracking < 0 ? count - 1 : count)
}

/** Greedy word wrap matching Satori's break-word: whole words move to the next line, and a word wider than the column fills lines grapheme by grapheme. */
function wrap(text: string, fontSize: number, tracking: number, width: number): string[] {
  const lines: string[] = []
  let line = ''
  const push = () => {
    if (line) lines.push(line)
    line = ''
  }
  for (const word of text.split(/\s+/u).filter(Boolean)) {
    const joined = line ? `${line} ${word}` : word
    if (measure(joined, fontSize, tracking) <= width) {
      line = joined
      continue
    }
    push()
    if (measure(word, fontSize, tracking) <= width) {
      line = word
      continue
    }
    for (const grapheme of graphemes(word)) {
      const grown = line + grapheme
      if (line && measure(grown, fontSize, tracking) > width) {
        push()
        line = grapheme
      } else {
        line = grown
      }
    }
  }
  push()
  return lines.length > 0 ? lines : ['']
}

type FittedTitle = {
  /** What to render: the name itself, or its widest grapheme-safe cut plus an ellipsis. */
  text: string
  fontSize: number
  /** The measured line breaks, at most two. */
  lines: string[]
}

/**
 * The one fitting rule for both themes. `startSize` is the theme's previously
 * approved size for this name, so a name that already fits renders exactly as
 * before.
 */
export function fitShareTitle(
  name: string,
  options: { width: number; tracking: number; startSize: number; minSize: number },
): FittedTitle {
  const { width, tracking, startSize, minSize } = options
  const title = boundedShareText(name)
  let fontSize = startSize
  for (;;) {
    const lines = wrap(title, fontSize, tracking, width)
    if (lines.length <= 2) return { text: title, fontSize, lines }
    if (fontSize <= minSize) break
    fontSize = Math.max(minSize, fontSize - 2)
  }
  // Find the longest complete prefix that still leaves room for the ellipsis.
  const parts = graphemes(title)
  let low = 0
  let high = parts.length - 1
  const prefix = (length: number) => parts.slice(0, length).join('').trimEnd() + '…'
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (wrap(prefix(mid), minSize, tracking, width).length <= 2) low = mid
    else high = mid - 1
  }
  const text = prefix(low)
  return { text, fontSize: minSize, lines: wrap(text, minSize, tracking, width) }
}
