export type MarkdownTool = 'bold' | 'italic' | 'code' | 'heading' | 'link' | 'list'

export type MarkdownEdit = { value: string; start: number; end: number }

const WRAPS = { bold: ['**', 'bold text'], italic: ['_', 'italic text'], code: ['`', 'code'] } as const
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
  // A mark beside a space is not read as formatting, so the selection's outer whitespace stays outside it.
  if (tool !== 'heading' && tool !== 'list') {
    const selection = value.slice(start, end)
    start += selection.length - selection.trimStart().length
    end = Math.max(start, end - (selection.length - selection.trimEnd().length))
  }
  const selected = value.slice(start, end)
  if (tool === 'code' && selected.includes('\n')) {
    // A fence stands on its own lines, so it takes every line the selection touches.
    const open = '```\n'
    start = value.lastIndexOf('\n', start - 1) + 1
    const nextBreak = value.indexOf('\n', end)
    end = nextBreak === -1 ? value.length : nextBreak
    const lines = value.slice(start, end)
    return {
      value: `${value.slice(0, start)}${open}${lines}\n\`\`\`${value.slice(end)}`,
      start: start + open.length,
      end: start + open.length + lines.length,
    }
  }
  if (tool === 'bold' || tool === 'italic' || tool === 'code') {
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
