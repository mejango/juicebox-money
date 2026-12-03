import type { Address, PublicClient } from 'viem'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const sdk = vi.hoisted(() => ({ resolveProject721Hook: vi.fn() }))
vi.mock('@bananapus/nana-sdk-core/v6', async original => ({
  ...(await original<typeof import('@bananapus/nana-sdk-core/v6')>()),
  resolveProject721Hook: sdk.resolveProject721Hook,
}))

import {
  assertActiveNftCollection,
  NFT_AUTHORITY_UNREAD_LINE,
  NFT_COLLECTION_CHANGED_LINE,
  nftPurchaseStatus,
  readActiveNftHook,
  sameCollection,
} from '@/lib/nft-checkout-authority'

const COLLECTION = '0xAbCdEf0000000000000000000000000000000001' as Address
const OTHER = '0x0000000000000000000000000000000000000002' as Address
const client = {} as PublicClient
const deployment = { chainId: 1 as const, projectId: 42, isRevnet: true }
const active = (hook: Address) => ({ hook, store: OTHER, ruleset: null })

beforeEach(() => { sdk.resolveProject721Hook.mockReset() })

describe('the active NFT collection', () => {
  it("asks the SDK for the hook payments reach, never a configured one that is switched off", async () => {
    sdk.resolveProject721Hook.mockResolvedValue(active(COLLECTION))
    await expect(readActiveNftHook(client, deployment)).resolves.toBe(COLLECTION)
    expect(sdk.resolveProject721Hook).toHaveBeenCalledWith(client, { chainId: 1, projectId: 42n, isRevnet: true })
    expect(sdk.resolveProject721Hook.mock.calls[0][1]).not.toHaveProperty('includeInactiveHook')
  })

  it('reads no active collection as none, and lets a failed read throw', async () => {
    sdk.resolveProject721Hook.mockResolvedValue(null)
    await expect(readActiveNftHook(client, deployment)).resolves.toBeNull()
    sdk.resolveProject721Hook.mockRejectedValue(new Error('rpc unavailable'))
    await expect(readActiveNftHook(client, deployment)).rejects.toThrow('rpc unavailable')
  })
})

describe('whether a collection can be bought from', () => {
  const answered = (data: Address | null) => ({ isSuccess: true, isError: false, data })

  it('is active only when the active pay hook is that collection, whatever the letter case', () => {
    expect(nftPurchaseStatus(answered(COLLECTION), COLLECTION.toLowerCase() as Address)).toBe('active')
    expect(nftPurchaseStatus(answered(OTHER), COLLECTION)).toBe('inactive')
    expect(nftPurchaseStatus(answered(null), COLLECTION)).toBe('inactive')
    expect(nftPurchaseStatus(answered(COLLECTION), null)).toBe('inactive')
  })

  it('never takes an unanswered or failed read for an answer', () => {
    expect(nftPurchaseStatus({ isSuccess: false, isError: false }, COLLECTION)).toBe('checking')
    expect(nftPurchaseStatus({ isSuccess: false, isError: true }, COLLECTION)).toBe('unreadable')
    // A failed refresh is not the answer it replaced.
    expect(nftPurchaseStatus({ isSuccess: false, isError: true, data: COLLECTION }, COLLECTION)).toBe('unreadable')
  })

  it('never matches a missing address', () => {
    expect(sameCollection(undefined, undefined)).toBe(false)
    expect(sameCollection(null, COLLECTION)).toBe(false)
    expect(sameCollection(COLLECTION, COLLECTION.toUpperCase().replace('0X', '0x'))).toBe(true)
  })
})

describe('the read before a wallet takes an NFT purchase', () => {
  const reviewed = { ...deployment, collection: COLLECTION }

  it('passes while the chain still names the reviewed collection, reading the chain each time', async () => {
    sdk.resolveProject721Hook.mockResolvedValue(active(COLLECTION))
    await expect(assertActiveNftCollection(client, reviewed)).resolves.toBeUndefined()
    await expect(assertActiveNftCollection(client, reviewed)).resolves.toBeUndefined()
    expect(sdk.resolveProject721Hook).toHaveBeenCalledTimes(2)
  })

  it('refuses another collection, and no collection at all', async () => {
    sdk.resolveProject721Hook.mockResolvedValue(active(OTHER))
    await expect(assertActiveNftCollection(client, reviewed)).rejects.toThrow(NFT_COLLECTION_CHANGED_LINE)
    sdk.resolveProject721Hook.mockResolvedValue(null)
    await expect(assertActiveNftCollection(client, reviewed)).rejects.toThrow(NFT_COLLECTION_CHANGED_LINE)
  })

  it('refuses a read that failed, with its own line', async () => {
    sdk.resolveProject721Hook.mockRejectedValue(new Error('rpc unavailable'))
    await expect(assertActiveNftCollection(client, reviewed)).rejects.toThrow(NFT_AUTHORITY_UNREAD_LINE)
  })
})
