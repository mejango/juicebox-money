import { readActivityRows } from '@/lib/activity-rows'
import { describe, expect, it } from 'vitest'
import { mergeCrossChainGroups } from '@/components/ActivityList'
import { crossChainAmount, freshRows } from '@/components/activity-summary'
import type { BsActivityEvent, BsFreshActivityEvent } from '@/lib/bendystraw'

const base = (over: Partial<BsActivityEvent>): BsActivityEvent =>
  ({
    id: Math.random().toString(36).slice(2),
    chainId: 1,
    projectId: 4,
    timestamp: 1_000_000,
    from: '0xactor',
    txHash: '0x' + Math.random().toString(16).slice(2),
    payEvent: null,
    cashOutTokensEvent: null,
    ...over,
  }) as BsActivityEvent

describe('mergeCrossChainGroups', () => {
  it('folds the same action by the same actor on other chains into one item', () => {
    const groups = [1, 10, 8453, 42161].map(chainId => [
      base({ chainId, buybackPoolEvent: { terminalToken: '0x0', poolId: `pool-${chainId}`, caller: `0xc${chainId}`, from: '0xactor' } } as Partial<BsActivityEvent>),
    ])
    const merged = mergeCrossChainGroups(groups)
    expect(merged).toHaveLength(1)
    expect(merged[0].chains.map(c => c.chainId)).toEqual([1, 10, 8453, 42161])
  })

  it('keeps NFTs on their own chain when a tier number and collection address coincide', () => {
    const mintNftEvent = { tierId: '1', tokenId: '1000000001', hook: '0x1111111111111111111111111111111111111111',
      beneficiary: '0xb', totalAmountPaid: '1', from: '0xb' }
    expect(mergeCrossChainGroups([1, 10].map(chainId => [base({ chainId, mintNftEvent })]))).toHaveLength(2)
  })

  it('folds a community add on each chain: the tier it buys was added in the same transaction', () => {
    const mintNftEvent = { tierId: '6', tokenId: '6000000001', hook: '0x1111111111111111111111111111111111111111',
      beneficiary: '0xb', totalAmountPaid: '10', from: '0xactor' }
    const addNftTierEvent = { tierId: '6', price: '10', category: '100', caller: '0xc', from: '0xactor' }
    const groups = [1, 10, 8453, 42161].map(chainId => [
      base({ chainId, mintNftEvent } as Partial<BsActivityEvent>),
      base({ chainId, addNftTierEvent } as Partial<BsActivityEvent>),
    ])
    const merged = mergeCrossChainGroups(groups)
    expect(merged).toHaveLength(1)
    expect(merged[0].chains.map(c => c.chainId)).toEqual([1, 10, 8453, 42161])
  })

  it('totals the amount of an action folded across chains', () => {
    const payEvent = { amount: '10000000000000000', amountUsd: '30000000000000000000', token: '0x000000000000000000000000000000000000EEEe',
      decimals: 18, tokenSymbol: 'ETH', newlyIssuedTokenCount: '70000000000000000000', beneficiary: '0xb', caller: '0xc',
      from: '0xactor', feeFromProject: 0, distributionFromProjectId: 0, memo: '' }
    const merged = mergeCrossChainGroups([1, 10, 8453, 42161].map(chainId => [base({ chainId, payEvent } as Partial<BsActivityEvent>)]))
    expect(merged).toHaveLength(1)
    expect(merged[0].groups).toHaveLength(4)
    const total = crossChainAmount(merged[0].groups, 'TOKEN')
    expect(total.amountRaw).toBe('40000000000000000')
    expect(total.amountUsd).toBe('120000000000000000000')
    expect(total.amountAsset?.token?.toLowerCase()).toBe('0x000000000000000000000000000000000000eeee')
  })

  it('keeps community adds of different items apart', () => {
    const mintNftEvent = { tierId: '6', tokenId: '6000000001', hook: '0x1', beneficiary: '0xb', totalAmountPaid: '10', from: '0xactor' }
    const groups = ([[1, '10'], [10, '20']] as const).map(([chainId, price]) => [
      base({ chainId, mintNftEvent } as Partial<BsActivityEvent>),
      base({ chainId, addNftTierEvent: { tierId: '6', price, category: '100', caller: '0xc', from: '0xactor' } } as Partial<BsActivityEvent>),
    ])
    expect(mergeCrossChainGroups(groups)).toHaveLength(2)
  })

  it('keeps different substance apart even in the window', () => {
    const groups = [
      [base({ chainId: 1, autoIssueEvent: { beneficiary: '0xb', count: '100', stageId: '1', from: '0xactor' } } as Partial<BsActivityEvent>)],
      [base({ chainId: 10, autoIssueEvent: { beneficiary: '0xb', count: '200', stageId: '1', from: '0xactor' } } as Partial<BsActivityEvent>)],
    ]
    expect(mergeCrossChainGroups(groups)).toHaveLength(2)
  })

  it('never folds two actions from the same chain', () => {
    const groups = [
      [base({ chainId: 1, buybackPoolEvent: { terminalToken: '0x0', poolId: 'a', caller: '0xc', from: '0xactor' } } as Partial<BsActivityEvent>)],
      [base({ chainId: 1, buybackPoolEvent: { terminalToken: '0x0', poolId: 'b', caller: '0xc', from: '0xactor' } } as Partial<BsActivityEvent>)],
    ]
    expect(mergeCrossChainGroups(groups)).toHaveLength(2)
  })

  it('keeps repeats outside the relay window apart', () => {
    const groups = [
      [base({ chainId: 1, timestamp: 1_000_000, buybackPoolEvent: { terminalToken: '0x0', poolId: 'a', caller: '0xc', from: '0xactor' } } as Partial<BsActivityEvent>)],
      [base({ chainId: 10, timestamp: 1_000_000 - 7 * 3600, buybackPoolEvent: { terminalToken: '0x0', poolId: 'b', caller: '0xc', from: '0xactor' } } as Partial<BsActivityEvent>)],
    ]
    expect(mergeCrossChainGroups(groups)).toHaveLength(2)
  })
  it('keeps bridge sends by different callers apart, even from one transaction sender', () => {
    // One signer executes two Safes' sends of the same amount to the same chain.
    const send = (chainId: number, caller: string) => [
      base({ chainId, bridgeToOutboxEvent: { peerChainId: 1, projectTokenCount: '100', sucker: '0xs', caller } } as Partial<BsActivityEvent>),
    ]
    expect(mergeCrossChainGroups([send(8453, '0xsafeA'), send(10, '0xsafeB')])).toHaveLength(2)
    expect(mergeCrossChainGroups([send(8453, '0xsafeA'), send(10, '0xsafeA')])).toHaveLength(1)
  })
})

describe('freshRows', () => {
  const create = (chainId: number, projectId: number, suckerGroupId: string | null) =>
    base({ chainId, projectId, suckerGroupId, projectCreateEvent: { from: '0xactor' } } as Partial<BsActivityEvent>) as BsFreshActivityEvent

  it('folds one project created on four chains into one row, with other rows between', () => {
    const fee = (chainId: number) => ({ ...create(chainId, 1, 'fees'), projectCreateEvent: null, rulesetQueuedEvent: { from: '0xactor' } }) as BsFreshActivityEvent
    const rows = freshRows([1, 10, 8453, 42161].flatMap((chainId, index) => [create(chainId, 14 + index, 'vilno'), fee(chainId)]))
    expect(rows.map(row => row.chains.map(chain => chain.chainId))).toEqual([[1, 10, 8453, 42161], [1, 10, 8453, 42161]])
  })

  it('keeps two projects apart when one account creates both', () => {
    expect(freshRows([create(1, 14, 'a'), create(10, 16, 'b')])).toHaveLength(2)
    expect(freshRows([create(1, 14, null), create(10, 14, null)])).toHaveLength(2)
  })

  it('fills a page with rows as drawn, not with one action repeated per chain', async () => {
    const events = [
      ...[1, 10, 8453, 42161].map((chainId, index) => create(chainId, 14 + index, 'vilno')),
      ...[20, 21, 22].map(projectId => create(1, projectId, `solo-${projectId}`)),
    ]
    const read = async (limit: number, offset: number) => events.slice(offset, offset + limit)
    const page = await readActivityRows(read, 3, 0, loaded => freshRows(loaded).length)
    expect(freshRows(page.events)).toHaveLength(3)
    expect(page).toEqual({ events: events.slice(0, 6), hasMore: true })
  })
})
