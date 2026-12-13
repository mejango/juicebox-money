import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BsActivityEvent } from '@/lib/bendystraw'

const events = vi.hoisted(() => ({ list: [] as unknown[] }))
vi.mock('@/lib/bendystraw', () => ({ getActivityByTx: async () => events.list }))
vi.mock('@/lib/ens', () => ({ lookupEnsName: async () => 'payer.eth' }))
vi.mock('@/lib/project-server-data', () => ({
  getProjectPageData: async () => ({ project: { tokenSymbol: 'SOS', isRevnet: false, suckerGroupId: null, logoUri: 'ipfs://logo' } }),
  getPreviewPageData: async () => null,
  getShopItemPreview: async () => ({ name: 'Believe', logoUri: 'ipfs://item' }),
}))

const { getActivityPreview } = await import('@/lib/activity-preview.server')

const PAYER = '0x167600000000000000000000000000000000d637'
function event(overrides: Partial<BsActivityEvent>): BsActivityEvent {
  return { id: 'e', chainId: 1, projectId: 13, timestamp: 1, from: PAYER, txHash: '0xtx', payEvent: null, cashOutTokensEvent: null, ...overrides } as BsActivityEvent
}
const pay = event({ id: 'a', payEvent: { amount: '10000000000000000', amountUsd: '30000000000000000000', beneficiary: PAYER, caller: PAYER, memo: '', newlyIssuedTokenCount: '0' } } as Partial<BsActivityEvent>)
const mint = event({ id: 'b', mintNftEvent: { hook: '0xHOOK', tierId: '1', beneficiary: PAYER } } as Partial<BsActivityEvent>)
const link = { chainId: 1, txHash: '0xtx' }

describe('getActivityPreview', () => {
  beforeEach(() => { events.list = [] })

  it('leads a purchase with the bought item and its art', async () => {
    events.list = [pay, mint]
    const shared = await getActivityPreview(1, 13, link)
    expect(shared?.title).toBe('Bought Believe')
    expect([shared?.label, shared?.name]).toEqual(['Bought', 'Believe'])
    expect(shared?.by).toMatch(/^By payer\.eth for /)
    expect(shared?.pictureUri).toBe('ipfs://item')
  })

  it('shows no item or project logo for a plain payment', async () => {
    events.list = [pay]
    const shared = await getActivityPreview(1, 13, link)
    expect(shared?.title).not.toMatch(/Bought/)
    expect(shared?.label).toBeNull()
    expect(shared?.by).toBe('By payer.eth')
    expect(shared?.pictureUri).toBeNull()
  })
})
