import { describe, expect, it } from 'vitest'
import { applyMarkdown } from '@/lib/markdown-edit'

describe('applyMarkdown', () => {
  it('wraps the selection and keeps it selected', () => {
    expect(applyMarkdown('a word here', 2, 6, 'bold')).toEqual({ value: 'a **word** here', start: 4, end: 8 })
    expect(applyMarkdown('word', 0, 4, 'italic')).toEqual({ value: '_word_', start: 1, end: 5 })
  })

  it('inserts placeholder text to type over when nothing is selected', () => {
    expect(applyMarkdown('', 0, 0, 'bold')).toEqual({ value: '**bold text**', start: 2, end: 11 })
  })

  it('selects the address of a new link', () => {
    const edit = applyMarkdown('see docs', 4, 8, 'link')
    expect(edit.value).toBe('see [docs](https://)')
    expect(edit.value.slice(edit.start, edit.end)).toBe('https://')
  })

  it('marks every line the selection touches, and unmarks them on a second press', () => {
    const listed = applyMarkdown('one\ntwo\nthree', 1, 6, 'list')
    expect(listed.value).toBe('- one\n- two\nthree')
    expect(applyMarkdown(listed.value, listed.start, listed.end, 'list').value).toBe('one\ntwo\nthree')
    expect(applyMarkdown('one\ntwo', 5, 5, 'heading').value).toBe('one\n## two')
  })
})
