import { NATIVE_TOKEN, jbPermissionsAbi } from '@bananapus/nana-sdk-core'
import { decodePermissionBitmap, encodePermissionBitmap, JBPermissionIdsV6 } from '@bananapus/nana-sdk-core/v6'
import { decodeFunctionData, encodeFunctionData, zeroAddress, type PublicClient } from 'viem'
import { describe, expect, it } from 'vitest'
import { ctPublisherAbi } from '@/lib/ct-publisher-abi'
import {
  COMMUNITY_CATEGORY,
  CT_PUBLISHER,
  communityItemContribution,
  communityItemsScope,
  communitySwitchable,
  rankCommunityTiers,
  splitCommunityTiers,
} from '@/lib/community-items'
import {
  buildCommunityCriteriaRequest,
  buildPostItemRequest,
  buildPublisherGrantRequest,
  combineCommunityRules,
  estimatePostForwardGas,
  quotePost,
  readCommunityStatus,
  readPostedTierId,
} from '@/lib/community-items-calls'

const hook = '0x1111111111111111111111111111111111111111' as const
const poster = '0x2222222222222222222222222222222222222222' as const
const owner = '0x3333333333333333333333333333333333333333' as const
const terminal = '0x4444444444444444444444444444444444444444' as const
const prices = '0x5555555555555555555555555555555555555555' as const
const uri = `0x${'ab'.repeat(32)}` as const

/** A client answering the reads a quote makes; `ratio` is the feed's ETH per pricing unit. */
function quoteClient(ratio = 0n) {
  return {
    readContract: async ({ functionName }: { functionName: string }) => {
      if (functionName === 'primaryTerminalOf') return terminal
      if (functionName === 'accountingContextForTokenOf') return { token: NATIVE_TOKEN, decimals: 18, currency: 61166 }
      if (functionName === 'PRICES') return prices
      if (functionName === 'pricePerUnitOf') return ratio
      throw new Error(`unexpected read ${functionName}`)
    },
  } as unknown as PublicClient
}

describe('community items', () => {
  it('keeps own items in order and ranks community items by net campaign contribution', () => {
    const own1 = { id: 1, category: 0, price: 10n ** 16n, initial: 10, remaining: 9, splitPercent: 0 }
    const own2 = { id: 3, category: 4, price: 10n ** 16n, initial: 10, remaining: 10, splitPercent: 0 }
    // Tier 2: 10 sold at 0.1 ETH, 50% poster split -> 0.5 ETH to campaign.
    const highGrossHighSplit = { id: 2, category: COMMUNITY_CATEGORY, price: 10n ** 17n, initial: 20, remaining: 10, splitPercent: 500_000_000 }
    // Tier 4: 8 sold at 0.1 ETH, 0% poster split, sold out -> 0.8 ETH to campaign (ranks #1 even when sold out).
    const topContributorSoldOut = { id: 4, category: COMMUNITY_CATEGORY, price: 10n ** 17n, initial: 8, remaining: 0, splitPercent: 0 }
    // Tier 5: 5 sold at 0.1 ETH with 50% discount (100/200), 0% split -> 0.25 ETH to campaign.
    const discounted = { id: 5, category: COMMUNITY_CATEGORY, price: 10n ** 17n, initial: 10, remaining: 5, splitPercent: 0, discountPercent: 100 }
    // Tier 6: 6 minted with 1 free reserve (5 paid) at 0.1 ETH, 50% split -> 0.25 ETH to campaign (ties tier 5 on contribution and paid copies, loses on higher tier ID).
    const reservedTie = { id: 6, category: COMMUNITY_CATEGORY, price: 10n ** 17n, initial: 10, remaining: 4, splitPercent: 500_000_000, reservesMinted: 1 }
    // Tier 7: 10 sold at 0.025 ETH, 0% split -> 0.25 ETH to campaign (ties tier 5 on contribution, wins tie-breaker on more paid copies).
    const moreCopiesTie = { id: 7, category: COMMUNITY_CATEGORY, price: 25n * 10n ** 15n, initial: 20, remaining: 10, splitPercent: 0 }

    expect(communityItemContribution(topContributorSoldOut)).toBe(8n * 10n ** 17n)
    expect(communityItemContribution(highGrossHighSplit)).toBe(5n * 10n ** 17n)
    expect(communityItemContribution(discounted)).toBe(25n * 10n ** 16n)
    expect(communityItemContribution(reservedTie)).toBe(25n * 10n ** 16n)
    expect(communityItemContribution(moreCopiesTie)).toBe(25n * 10n ** 16n)

    const split = splitCommunityTiers([own1, highGrossHighSplit, own2, topContributorSoldOut, discounted, reservedTie, moreCopiesTie])
    expect(split.own.map(t => t.id)).toEqual([1, 3])
    expect(split.community.map(t => t.id)).toEqual([4, 2, 7, 5, 6])
    expect(rankCommunityTiers([reservedTie, discounted, moreCopiesTie]).map(t => t.id)).toEqual([7, 5, 6])
    // Matches JB721TiersHookLib per-copy rounding for discounts and splits.
    expect(communityItemContribution({ id: 8, category: COMMUNITY_CATEGORY, price: 3n, initial: 1, remaining: 0, splitPercent: 0, discountPercent: 100 })).toBe(2n)
    expect(communityItemContribution({ id: 9, category: COMMUNITY_CATEGORY, price: 1n, initial: 2, remaining: 0, splitPercent: 500_000_000 })).toBe(2n)
  })

  it('prices an ETH shop exactly: the price plus 1/20 for Croptop, no margin', async () => {
    const quote = await quotePost(quoteClient(), {
      chainId: 8453, projectId: 8, hook, price: 10n ** 16n, pricing: { currency: 1, decimals: 18 }, preventOverspending: false,
    })
    expect(quote).toEqual({ price: 10n ** 16n, fee: 5n * 10n ** 14n, value: 10n ** 16n + 5n * 10n ** 14n })
  })

  it('converts a USD price by the project feed, rounding up, with a 1% margin unless overspending is refused', async () => {
    // 2 USD at 0.0005 ETH per USD = 0.001 ETH.
    const args = { chainId: 8453 as const, projectId: 8, hook, price: 2n * 10n ** 18n, pricing: { currency: 2, decimals: 18 } }
    const margin = await quotePost(quoteClient(5n * 10n ** 14n), { ...args, preventOverspending: false })
    expect(margin).toEqual({ price: 10n ** 15n, fee: 5n * 10n ** 13n, value: 10n ** 15n + 5n * 10n ** 13n + 10n ** 13n })
    const exact = await quotePost(quoteClient(5n * 10n ** 14n), { ...args, preventOverspending: true })
    expect(exact.value).toBe(10n ** 15n + 5n * 10n ** 13n)
    await expect(quotePost(quoteClient(0n), { ...args, preventOverspending: false })).rejects.toThrow('no price feed')
  })

  it('wallet-action:post-a-community-item sends mintFrom with the item, the poster’s locked split and the quoted value', () => {
    const request = buildPostItemRequest({ chainId: 8453, hook, poster, encodedIpfsUri: uri, price: 10n ** 16n, supply: 5, splitPct: 25, value: 123n })
    expect(request.address).toBe(CT_PUBLISHER)
    expect(request.value).toBe(123n)
    const decoded = decodeFunctionData({ abi: ctPublisherAbi, data: encodeFunctionData(request) })
    expect(decoded.functionName).toBe('mintFrom')
    const [target, posts, token, amount, nftBeneficiary, feeBeneficiary, metadata] = decoded.args as readonly unknown[] as [
      string, readonly { encodedIpfsUri: string; totalSupply: number; price: bigint; category: number; splitPercent: number; splits: readonly { percent: number; projectId: bigint; beneficiary: string; lockedUntil: number; hook: string }[] }[], string, bigint, string, string, string,
    ]
    expect([target, token, amount, nftBeneficiary, feeBeneficiary, metadata]).toEqual([hook, NATIVE_TOKEN, 123n, poster, poster, '0x'])
    expect(posts).toHaveLength(1)
    expect(posts[0]).toMatchObject({ encodedIpfsUri: uri, totalSupply: 5, price: 10n ** 16n, category: COMMUNITY_CATEGORY, splitPercent: 250_000_000 })
    expect(posts[0].splits).toEqual([{ percent: 1_000_000_000, projectId: 0n, beneficiary: poster, preferAddToBalance: false, lockedUntil: 2 ** 48 - 1, hook: zeroAddress }])
    // No share, no split group.
    const plain = buildPostItemRequest({ chainId: 8453, hook, poster, encodedIpfsUri: uri, price: 1n, supply: 1, splitPct: 0, value: 1n })
    expect(plain.args[1][0]).toMatchObject({ splitPercent: 0, splits: [] })
    expect(() => buildPostItemRequest({ chainId: 8453, hook, poster, encodedIpfsUri: uri, price: 0n, supply: 1, splitPct: 0, value: 1n })).toThrow()
    expect(() => buildPostItemRequest({ chainId: 8453, hook, poster, encodedIpfsUri: uri, price: 1n, supply: 0, splitPct: 0, value: 1n })).toThrow()
  })

  it('wallet-action:open-or-close-community-items opens the category to anyone or closes it to one dead address', () => {
    const open = buildCommunityCriteriaRequest({ chainId: 8453, hook, open: true, minimumPrice: 7n, maximumSplitPct: 50 })
    const decoded = decodeFunctionData({ abi: ctPublisherAbi, data: encodeFunctionData(open) })
    expect(decoded.functionName).toBe('configurePostingCriteriaFor')
    expect(open.address).toBe(CT_PUBLISHER)
    expect(decoded.args[0]).toEqual([{
      hook, category: COMMUNITY_CATEGORY, minimumPrice: 7n, minimumTotalSupply: 1, maximumTotalSupply: 0, maximumSplitPercent: 500_000_000, allowedAddresses: [],
    }])
    const closed = buildCommunityCriteriaRequest({ chainId: 8453, hook, open: false, minimumPrice: 7n, maximumSplitPct: 50 })
    expect(closed.args[0][0].allowedAddresses).toEqual(['0x000000000000000000000000000000000000dEaD'])
  })

  it('grants the publisher shop items while keeping what the owner already gave it', async () => {
    const existing = encodePermissionBitmap([JBPermissionIdsV6.MINT_721])
    const client = {
      readContract: async ({ functionName, abi, args }: { functionName: string; abi: unknown; args: readonly unknown[] }) => {
        expect([functionName, abi, args]).toEqual(['permissionsOf', jbPermissionsAbi, [CT_PUBLISHER, owner, 8n]])
        return existing
      },
    } as unknown as PublicClient
    const grant = await buildPublisherGrantRequest(client, { chainId: 8453, owner, projectId: 8 })
    const [account, data] = grant.args as unknown as [string, { operator: string; projectId: bigint; permissionIds: number[] }]
    expect(account).toBe(owner)
    expect(data.operator).toBe(CT_PUBLISHER)
    expect(data.projectId).toBe(8n)
    expect(data.permissionIds).toEqual(decodePermissionBitmap(encodePermissionBitmap([JBPermissionIdsV6.ADJUST_721_TIERS, JBPermissionIdsV6.MINT_721])))
  })

  it('scopes multi-step community setup per chain and project', () => {
    expect(communityItemsScope(1, 13)).toBe('jbm:community-items:1:13')
  })

  it('requires owner or ROOT operator to grant the publisher, and allows ADJUST_721_TIERS operators once granted', async () => {
    const operator = '0x6666666666666666666666666666666666666666' as const
    let requests = 0
    const makeClient = ({ publisherAllowed, operatorPermissions }: { publisherAllowed: boolean; operatorPermissions: number[] }) => {
      const read = ({ functionName, args }: { functionName: string; args?: readonly unknown[] }) => {
        if (functionName === 'owner') return owner
        if (functionName === 'allowanceFor') return [1n, 0n, 0n, 500_000_000n, []] as const
        if (functionName === 'hasPermissions') {
          const [who, , , ids] = args as [string, string, bigint, bigint[]]
          if (who.toLowerCase() === CT_PUBLISHER.toLowerCase()) return publisherAllowed
          const requested = ids.map(Number)
          return operatorPermissions.includes(JBPermissionIdsV6.ROOT) || requested.every(id => operatorPermissions.includes(id))
        }
        throw new Error(`unexpected read ${functionName}`)
      }
      // Center paces each RPC request, so the status reads go out as multicalls only.
      return { multicall: async ({ contracts }: { contracts: Parameters<typeof read>[0][] }) => (requests++, contracts.map(read)) } as unknown as PublicClient
    }

    // Non-ROOT shop operator cannot grant the publisher when missing, so Turn on stays hidden.
    const shopOpMissingGrant = await readCommunityStatus(
      makeClient({ publisherAllowed: false, operatorPermissions: [JBPermissionIdsV6.ADJUST_721_TIERS] }),
      { chainId: 1, projectId: 13, hook, viewer: operator },
    )
    expect(requests).toBe(2)
    expect(shopOpMissingGrant.viewerCanConfigure).toBe(true)
    expect(shopOpMissingGrant.viewerCanGrant).toBe(false)
    expect(communitySwitchable(shopOpMissingGrant, false)).toBe(false)

    // Once the publisher already has ADJUST_721_TIERS, the shop operator can configure/open/close.
    const shopOpAfterGrant = await readCommunityStatus(
      makeClient({ publisherAllowed: true, operatorPermissions: [JBPermissionIdsV6.ADJUST_721_TIERS] }),
      { chainId: 1, projectId: 13, hook, viewer: operator },
    )
    expect(communitySwitchable(shopOpAfterGrant, false)).toBe(true)

    // A ROOT operator can grant the publisher and turn community items on for a plain project.
    const rootOpMissingGrant = await readCommunityStatus(
      makeClient({ publisherAllowed: false, operatorPermissions: [JBPermissionIdsV6.ROOT] }),
      { chainId: 1, projectId: 13, hook, viewer: operator },
    )
    expect(rootOpMissingGrant.viewerCanGrant).toBe(true)
    expect(communitySwitchable(rootOpMissingGrant, false)).toBe(true)
    // On a revnet without a launch-time publisher grant, even ROOT/owner cannot turn it on.
    expect(communitySwitchable(rootOpMissingGrant, true)).toBe(false)

    // The hook owner itself can always turn it on for a plain project.
    const ownerStatus = await readCommunityStatus(
      makeClient({ publisherAllowed: false, operatorPermissions: [] }),
      { chainId: 1, projectId: 13, hook, viewer: owner },
    )
    expect(ownerStatus.viewerCanConfigure).toBe(true)
    expect(ownerStatus.viewerCanGrant).toBe(true)
    expect(communitySwitchable(ownerStatus, false)).toBe(true)
  })

  it('treats removed or URI-edited tiers as no longer blocking a fresh post', async () => {
    const store = '0x7777777777777777777777777777777777777777' as const
    const makeClient = (tierId: bigint, removed: boolean, encodedIpfsUri: `0x${string}`) => ({
      readContract: async ({ functionName }: { functionName: string }) => {
        if (functionName === 'tierIdForEncodedIpfsUriOf') return tierId
        if (functionName === 'STORE') return store
        if (functionName === 'isTierRemoved') return removed
        if (functionName === 'tierOf') return { id: Number(tierId), encodedIpfsUri }
        throw new Error(`unexpected ${functionName}`)
      },
    }) as unknown as PublicClient

    expect(await readPostedTierId(makeClient(0n, false, uri), hook, uri)).toBe(0n)
    expect(await readPostedTierId(makeClient(9n, true, uri), hook, uri)).toBe(0n)
    expect(await readPostedTierId(makeClient(9n, false, `0x${'cd'.repeat(32)}`), hook, uri)).toBe(0n)
    expect(await readPostedTierId(makeClient(9n, false, uri), hook, uri)).toBe(9n)
  })

  it('combines multi-chain posting rules to the strictest bounds and detects supply conflicts', () => {
    expect(combineCommunityRules([
      { minimumPrice: 5n * 10n ** 15n, minimumTotalSupply: 2, maximumTotalSupply: 100, maximumSplitPercent: 500_000_000 },
      { minimumPrice: 10n ** 16n, minimumTotalSupply: 5, maximumTotalSupply: 50, maximumSplitPercent: 250_000_000 },
    ])).toEqual({
      minimumPrice: 10n ** 16n,
      minimumTotalSupply: 5,
      maximumTotalSupply: 50,
      maximumSplitPercent: 250_000_000,
      supplyConflict: false,
    })

    expect(combineCommunityRules([
      { minimumPrice: 0n, minimumTotalSupply: 20, maximumTotalSupply: 100, maximumSplitPercent: 500_000_000 },
      { minimumPrice: 0n, minimumTotalSupply: 1, maximumTotalSupply: 10, maximumSplitPercent: 500_000_000 },
    ]).supplyConflict).toBe(true)
  })

  it('measures forwarded post gas with forwarder balance override and floors at 750k', async () => {
    const measured = {
      estimateGas: async (req: { stateOverride?: { balance?: bigint }[] }) => {
        expect(req.stateOverride?.[0]?.balance).toBeGreaterThan(0n)
        return 700_000n
      },
    } as unknown as PublicClient
    expect(await estimatePostForwardGas(measured, { chainId: 8453, poster, data: '0x1234', value: 10n ** 16n })).toBe(1_010_000n)

    const low = { estimateGas: async () => 200_000n } as unknown as PublicClient
    expect(await estimatePostForwardGas(low, { chainId: 8453, poster, data: '0x1234', value: 10n ** 16n })).toBe(750_000n)
  })
})
