import { CARD_DESIGN_VERSION } from '@/lib/share-card-version'
import { describe, expect, it } from 'vitest'
import {
  previewVersion,
  projectPreviewSlogan,
} from '@/lib/project-link-preview'
import { distinctTokenHolders, projectVolumeUsd } from '@/lib/project-stats'

describe('project share statistics', () => {
  const wallet = '0xab' + '11'.repeat(19)
  const other = '0xcd' + '22'.repeat(19)
  const row = (address: string, balance = '1') => ({ address, balance })

  it('counts a wallet only once across chains and excludes wallets without a balance', () => {
    expect(distinctTokenHolders({ items: [row(wallet), row(wallet.toUpperCase()), row(other, '0')], totalCount: 3 })).toEqual({ count: 1, exact: true })
  })

  it('distinguishes confirmed zero, positive lower bounds, and unavailable counts', () => {
    expect(distinctTokenHolders({ items: [], totalCount: 0 })).toEqual({ count: 0, exact: true })
    expect(distinctTokenHolders({ items: [row(wallet), row(other)], totalCount: 5 })).toEqual({ count: 2, exact: false })
    expect(distinctTokenHolders({ items: [row('broken')], totalCount: 1 })).toBeNull()
    expect(distinctTokenHolders({ items: [row(wallet), row(other, 'invalid')], totalCount: 2 })).toEqual({ count: 1, exact: false })
    expect(distinctTokenHolders({ items: [], totalCount: 1 })).toBeNull()
    expect(distinctTokenHolders({ items: [row(wallet)], totalCount: 7429 }, true)).toEqual({ count: 7429, exact: true })
  })

  it('sums lifetime USD volume only when all verified deployments report a valid value', () => {
    expect(projectVolumeUsd([{ volumeUsd: '0' }])).toBe('0')
    expect(projectVolumeUsd([{ volumeUsd: '399999999999999999999' }, { volumeUsd: '1' }])).toBe('400000000000000000000')
    for (const volumeUsd of ['', 'unknown', '-1']) expect(projectVolumeUsd([{ volumeUsd: '105' }, { volumeUsd }])).toBeNull()
  })
})

describe('project card cache identity', () => {
  const preview = {
    name: 'Banny',
    tagline: 'Fund your thing',
    logoUri: 'ipfs://logo',
    isRevnet: true,
    volumeUsd: '0',
    holders: { count: 129, exact: true },
  }

  it('is stable across identical inputs', () => {
    expect(previewVersion({ ...preview })).toBe(previewVersion(preview))
  })

  it.each([
    ['name', { name: 'Banny 2' }],
    ['tagline', { tagline: null }],
    ['logo', { logoUri: 'ipfs://other' }],
    ['volume', { volumeUsd: '10000' }],
    ['volume availability', { volumeUsd: null }],
    ['holder count', { holders: { count: 130, exact: true } }],
    ['holder precision', { holders: { count: 129, exact: false } }],
    ['holder availability', { holders: null }],
    ['owner label', { isRevnet: false }],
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
