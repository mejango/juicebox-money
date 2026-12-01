export type MarkdownTool = 'bold' | 'italic' | 'heading' | 'link' | 'list'

export type MarkdownEdit = { value: string; start: number; end: number }

const WRAPS = { bold: ['**', 'bold text'], italic: ['_', 'italic text'] } as const
const PREFIXES = { heading: '## ', list: '- ' } as const

/**
 * Apply a toolbar button to a textarea's value and selection. Returns the new
 * value with the selection placed on the text the writer will type over next.
 */
export function applyMarkdown(
  value: string,
  start: number,
  end: number,
  tool: MarkdownTool,
): MarkdownEdit {
  const selected = value.slice(start, end)
  if (tool === 'bold' || tool === 'italic') {
    const [mark, placeholder] = WRAPS[tool]
    const text = selected || placeholder
    return {
      value: value.slice(0, start) + mark + text + mark + value.slice(end),
      start: start + mark.length,
      end: start + mark.length + text.length,
    }
  }
  if (tool === 'link') {
    const text = selected || 'link text'
    const url = 'https://'
    const urlStart = start + text.length + 3
    return {
      value: `${value.slice(0, start)}[${text}](${url})${value.slice(end)}`,
      start: urlStart,
      end: urlStart + url.length,
    }
  }
  // Line tools mark every line the selection touches, or unmark them when all are marked.
  const prefix = PREFIXES[tool]
  const lineStart = value.lastIndexOf('\n', start - 1) + 1
  const nextBreak = value.indexOf('\n', end)
  const lineEnd = nextBreak === -1 ? value.length : nextBreak
  const lines = value.slice(lineStart, lineEnd).split('\n')
  const marked = lines.every(line => line.startsWith(prefix))
  const block = lines
    .map(line => (marked ? line.slice(prefix.length) : prefix + line))
    .join('\n')
  return {
    value: value.slice(0, lineStart) + block + value.slice(lineEnd),
    start: lineStart,
    end: lineStart + block.length,
  }
}
