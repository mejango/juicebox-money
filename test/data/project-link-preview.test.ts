import { describe, expect, it } from 'vitest'
import {
  CARD_DESIGN_VERSION,
  knownPaymentsCount,
  previewVersion,
  projectPreviewSlogan,
} from '@/lib/project-link-preview'

describe('project link preview payments count', () => {
  it('sums the verified group', () => {
    expect(knownPaymentsCount([{ paymentsCount: 12 }, { paymentsCount: 30 }])).toBe(42)
    expect(knownPaymentsCount([{ paymentsCount: 0 }])).toBe(0)
  })

  it.each([
    [[{ paymentsCount: 12 }, { paymentsCount: null }]],
    [[{ paymentsCount: 12 }, { paymentsCount: undefined }]],
    [[{ paymentsCount: 'not-a-number' }]],
    [[{ paymentsCount: -1 }]],
    [[{ paymentsCount: Number.MAX_SAFE_INTEGER }, { paymentsCount: 1 }]],
    [[{ paymentsCount: 1.5 }]],
  ])('does not turn an unknown deployment count into a smaller total (%j)', rows => {
    expect(knownPaymentsCount(rows as unknown as { paymentsCount: number }[])).toBeNull()
  })
})

describe('project card cache identity', () => {
  const preview = {
    name: 'Banny',
    tagline: 'Fund your thing',
    logoUri: 'ipfs://logo',
    paymentsCount: 42,
  }

  it('is stable for the same rendered inputs', () => {
    expect(previewVersion({ ...preview })).toBe(previewVersion({ ...preview }))
    // Zero and unknown draw the same card, so they share a URL.
    expect(previewVersion({ ...preview, paymentsCount: 0 })).toBe(
      previewVersion({ ...preview, paymentsCount: null }),
    )
  })

  it.each([
    ['name', { name: 'Banny 2' }],
    ['tagline', { tagline: null }],
    ['logo', { logoUri: 'ipfs://other' }],
    ['payments count', { paymentsCount: 43 }],
    ['payments availability', { paymentsCount: null }],
  ] as const)('changes when the rendered %s changes', (_what, change) => {
    expect(previewVersion({ ...preview, ...change })).not.toBe(previewVersion(preview))
  })

  it('names the design so a redesign refreshes every cached URL', () => {
    expect(previewVersion(preview)).toMatch(new RegExp(`^${CARD_DESIGN_VERSION}-`))
    expect(previewVersion(null)).toBe(`${CARD_DESIGN_VERSION}-0`)
  })

  it('keeps an unavailable preview distinct from a rendered one', () => {
    expect(previewVersion(null)).not.toBe(previewVersion(preview))
  })
})

describe('project preview slogan', () => {
  it('uses a plain-text description when a project has no dedicated tagline', () => {
    expect(projectPreviewSlogan(null, '<p>Join our <b>creative</b> mission.</p>')).toBe(
      'Join our creative mission.',
    )
  })
})
