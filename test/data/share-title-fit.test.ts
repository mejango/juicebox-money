import { describe, expect, it } from 'vitest'
import { fitShareTitle } from '@/lib/share-title-fit'

// The two real columns: Juicebox's 600px untracked headline and JuiceScan's
// 670px headline at -2px letter spacing.
const JUICEBOX = { width: 600, tracking: 0, minSize: 44 }
const JUICESCAN = { width: 670, tracking: -2, minSize: 48 }

describe('share title fitting', () => {
  it('keeps already fitting names at their approved size, text untouched', () => {
    const banny = fitShareTitle('Banny Network', { ...JUICEBOX, startSize: 80 })
    expect(banny).toEqual({ text: 'Banny Network', fontSize: 80, lines: ['Banny', 'Network'] })
    for (const name of ['Juicebox Protocol', 'Revnet Network']) {
      const fit = fitShareTitle(name, { ...JUICEBOX, startSize: 80 })
      expect(fit.fontSize).toBe(80)
      expect(fit.text).toBe(name)
      expect(fit.lines.length).toBeLessThanOrEqual(2)
    }
  })

  it('fits by physical glyph width, not character count', () => {
    const narrow = fitShareTitle('illil'.repeat(4), { ...JUICEBOX, startSize: 80 })
    const wide = fitShareTitle('WMWMW'.repeat(4), { ...JUICEBOX, startSize: 80 })
    expect(narrow.fontSize).toBe(80)
    expect(wide.fontSize).toBeLessThan(narrow.fontSize)
    expect(wide.lines.length).toBeLessThanOrEqual(2)
  })

  it('keeps a narrow full name beyond the previous explorer cap when it fits', () => {
    const name = 'I'.repeat(66)
    expect(fitShareTitle(name, { ...JUICESCAN, startSize: 60 }).text).toBe(name)
  })

  it('shrinks the three-line explorer Defifa headline onto two whole-word lines', () => {
    const fit = fitShareTitle('Defifa Game Network', { ...JUICESCAN, startSize: 96 })
    expect(fit.fontSize).toBeLessThan(96)
    expect(fit.fontSize).toBeGreaterThanOrEqual(JUICESCAN.minSize)
    expect(fit.lines).toEqual(['Defifa Game', 'Network'])
    expect(fit.text).toBe('Defifa Game Network')
  })

  it('respects word boundaries before breaking anything', () => {
    const fit = fitShareTitle('Defifa Game Network', { ...JUICEBOX, startSize: 62 })
    // Every measured line is a run of whole words from the name.
    for (const line of fit.lines) {
      expect('Defifa Game Network').toContain(line)
    }
  })

  it('fills lines from a long unbroken word and never exceeds two lines', () => {
    const fit = fitShareTitle('W'.repeat(80), { ...JUICESCAN, startSize: 60 })
    expect(fit.lines.length).toBeLessThanOrEqual(2)
    expect(fit.fontSize).toBe(JUICESCAN.minSize)
    expect(fit.text.endsWith('…')).toBe(true)
  })

  it('truncates only at grapheme boundaries', () => {
    const family = '👨‍👩‍👧‍👦'
    const fit = fitShareTitle(family.repeat(40), { ...JUICEBOX, startSize: 44 })
    expect(fit.text.endsWith('…')).toBe(true)
    // The kept text is whole families: no split surrogate or dangling joiner.
    expect(fit.text.slice(0, -1)).toMatch(/^(?:👨‍👩‍👧‍👦)+$/u)
    expect(fit.lines.length).toBeLessThanOrEqual(2)
  })

  it('bounds segmentation work for an unusually large name or single cluster', () => {
    const input = 'W'.repeat(200_000)
    expect(fitShareTitle(input, { ...JUICESCAN, startSize: 60 })).toEqual(
      fitShareTitle(input.slice(0, 300), { ...JUICESCAN, startSize: 60 }),
    )
    expect(fitShareTitle('Q' + '\u0301'.repeat(10_000), { ...JUICEBOX, startSize: 44 }).text).toBe('…')
  })

  it('treats non-ASCII conservatively instead of assuming developer-alphabet widths', () => {
    const ascii = fitShareTitle('O'.repeat(24), { ...JUICEBOX, startSize: 80 })
    const cjk = fitShareTitle('果'.repeat(24), { ...JUICEBOX, startSize: 80 })
    expect(cjk.fontSize).toBeLessThanOrEqual(ascii.fontSize)
    expect(cjk.lines.length).toBeLessThanOrEqual(2)
  })

  it('never passes the readable minimum and always ends within budget', () => {
    const fit = fitShareTitle('word '.repeat(60).trim(), { ...JUICEBOX, startSize: 80 })
    expect(fit.fontSize).toBe(JUICEBOX.minSize)
    expect(fit.lines.length).toBeLessThanOrEqual(2)
    expect(fit.text.endsWith('…')).toBe(true)
  })
})
