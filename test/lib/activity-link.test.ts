import { describe, expect, it } from 'vitest'
import { activityHref, parseActivityLink } from '@/lib/activity-link'
import { activityTitleText } from '@/components/ActivityMeta'

const TX = '0x800fdd1fc97642daecbe56280bb18ea551fb96a5596945b561db47eb19ba5527'

describe('activity links', () => {
  it('round-trips a row link and refuses anything else', () => {
    const href = activityHref(1, 13, 8453, TX.toUpperCase().replace('0X', '0x'))
    expect(href).toBe(`/eth:13?activity=8453:${TX}`)
    expect(parseActivityLink(new URL(href, 'https://juicebox.money').searchParams)).toEqual({ chainId: 8453, txHash: TX })
    for (const bad of ['', '8453', `0:${TX}`, `8453:${TX.slice(0, -1)}`, `8453:${TX}x`, `x:${TX}`]) {
      expect(parseActivityLink(new URLSearchParams({ activity: bad }))).toBeNull()
    }
  })

  it('titles a row as its title slot reads', () => {
    expect(activityTitleText({ amountUsd: null, kind: 'Signal' })).toBe('Signaled support')
    expect(activityTitleText({ amountUsd: null, amountToken: { raw: '10000000000000000', decimals: 18, symbol: 'ETH' }, direction: 'in' })).toBe('0.01 ETH in')
    expect(activityTitleText({ amountUsd: null, kind: 'Launch' })).toBe('Launch')
    expect(activityTitleText({ amountUsd: null })).toBeNull()
  })
})
