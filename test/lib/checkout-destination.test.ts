import { JBCoreContracts, NATIVE_TOKEN, jbV6ContractAddress } from '@bananapus/nana-sdk-core'
import type { ReviewedCall } from '@bananapus/nana-sdk-core/review'
import { zeroAddress, type Address, type PublicClient } from 'viem'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { savedCheckoutCollection } from '@/lib/nft-checkout-authority'
import { sellsEveryItem } from '@/lib/shop-read'

const sdk = vi.hoisted(() => ({
  active: vi.fn(), inventory: vi.fn(), contexts: vi.fn(), terminal: vi.fn(), prepare: vi.fn(),
}))
vi.mock('@bananapus/nana-sdk-core/v6', async original => ({
  ...await original(), resolveProject721Hook: sdk.active, getProjectNftInventory: sdk.inventory,
  getAccountingContexts: sdk.contexts, resolvePaymentTerminal: sdk.terminal, prepareUserPay: sdk.prepare,
}))

const collection: Address = '0x1111111111111111111111111111111111111111'
const buyer: Address = '0x2222222222222222222222222222222222222222'
const target = { chainId: 8453, projectId: 27, isRevnet: false } as const
const uri = '0x' + 'ab'.repeat(32)
const items = [{ id: 3, quantity: 2, uri }]
const tier = { id: 3, remainingSupply: 3, encodedIpfsUri: uri, price: 151n, discountPercent: 0 }
const read = vi.fn()
const simulate = vi.fn()
const client = { readContract: read, simulateContract: simulate } as unknown as PublicClient
const verify = () => sellsEveryItem(client, target, collection, items, buyer)

describe('a linked checkout suggestion', () => {
  beforeEach(() => {
    sdk.active.mockResolvedValue({ hook: collection })
    sdk.inventory.mockResolvedValue({ protocol: 'jb721', hook: collection, store: collection, metadataIdTarget: collection, pricing: { decimals: 2, currency: 2 } })
    sdk.contexts.mockResolvedValue([{ token: buyer, decimals: 6, currency: 2 }])
    sdk.terminal.mockResolvedValue({ address: jbV6ContractAddress[JBCoreContracts.JBMultiTerminal][8453] })
    sdk.prepare.mockResolvedValue({ metadata: '0xab', minReturnedTokens: 55n })
    read.mockResolvedValue([tier])
    simulate.mockResolvedValue({})
  })

  it('simulates the actual destination price and selected quantity in the directly accepted token', async () => {
    await expect(verify()).resolves.toBe(true)
    expect(sdk.prepare).toHaveBeenCalledWith(client, expect.objectContaining({
      chainId: 8453, projectId: 27n, beneficiary: buyer, amount: 3_020_000n,
      tiers: { metadataIdTarget: collection, tierIdsToMint: [3n, 3n] },
    }))
    expect(simulate).toHaveBeenCalledWith(expect.objectContaining({
      account: buyer, functionName: 'pay', args: [27n, buyer, 3_020_000n, buyer, 55n, '', '0xab'],
    }))
  })

  it('rejects matching artwork from another collection or tier, and insufficient remaining copies', async () => {
    sdk.active.mockResolvedValueOnce({ hook: buyer })
    await expect(verify()).resolves.toBe(false)
    read.mockResolvedValueOnce([{ ...tier, id: 4 }])
    await expect(verify()).resolves.toBe(false)
    read.mockResolvedValueOnce([{ ...tier, remainingSupply: 1 }])
    await expect(verify()).resolves.toBe(false)
    expect(simulate).not.toHaveBeenCalled()
  })

  it('refuses an ETH-denominated destination without a native-token oracle even when a plain payment would succeed', async () => {
    sdk.inventory.mockResolvedValueOnce({ protocol: 'jb721', hook: collection, store: collection, metadataIdTarget: collection, pricing: { decimals: 18, currency: 1 } })
    sdk.contexts.mockResolvedValueOnce([{ token: NATIVE_TOKEN, decimals: 18, currency: 61166 }])
    read.mockImplementation(async request => request.functionName === 'PRICES' ? zeroAddress : [tier])
    await expect(verify()).resolves.toBe(false)
    expect(read).toHaveBeenCalledWith(expect.objectContaining({ address: collection, functionName: 'PRICES' }))
    expect(simulate).not.toHaveBeenCalled()
  })

  it('requires a supported payment context and a successful purchase simulation', async () => {
    sdk.contexts.mockResolvedValueOnce([{ token: NATIVE_TOKEN, decimals: 18, currency: 1 }])
    await expect(verify()).resolves.toBe(false)
    simulate.mockRejectedValueOnce(new Error('payment paused or otherwise unavailable'))
    await expect(verify()).rejects.toThrow('payment paused')
  })
})

it('resumes NFT authority from its saved payment, including legacy checkout hashes', () => {
  const base: ReviewedCall = { chainId: 1, to: buyer, data: '0x' }
  const checkout = { ...base, legacy: ['intent:checkout:known'] }
  expect(savedCheckoutCollection({ ...base, nftCollection: collection }, buyer)).toBe(collection)
  expect(savedCheckoutCollection(checkout, collection, ['intent:checkout:known'])).toBe(collection)
  expect(() => savedCheckoutCollection(checkout, buyer, ['intent:checkout:different'])).toThrow('original NFT items')
  expect(() => savedCheckoutCollection(checkout, null)).toThrow('original NFT items')
  expect(savedCheckoutCollection({ ...base, legacy: ['intent:pay:ordinary'] }, collection)).toBeNull()
})
