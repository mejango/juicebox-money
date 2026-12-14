import {
  JBCoreContracts,
  NATIVE_TOKEN,
  jb721TiersHookAbi,
  jb721TiersHookStoreAbi,
  jbDirectoryAbi,
  jbMultiTerminalAbi,
  jbPermissionsAbi,
  jbPricesAbi,
  jbV6ContractAddress,
  type JBChainId,
} from '@bananapus/nana-sdk-core'
import {
  JBPermissionIdsV6,
  buildSetPermissionsTx,
  decodePermissionBitmap,
  hasPermissions,
} from '@bananapus/nana-sdk-core/v6'
import { isAddressEqual, zeroAddress, type Address, type Hex, type PublicClient } from 'viem'
import { ctPublisherAbi } from '@/lib/ct-publisher-abi'
import { COMMUNITY_CATEGORY, CT_PUBLISHER, type CommunityStatus } from '@/lib/community-items'

/* The reads and calls behind community items; loaded with the Shop tab's community dialogs. */

/** Croptop's fee, 1/20 of the price, paid to its project (#2) on every post. */
const FEE_DIVISOR = 20n
const CROPTOP_PROJECT_ID = 2
/** A closed category lists only this address, which no one controls. */
const CLOSED_TO: Address = '0x000000000000000000000000000000000000dEaD'
const SPLITS_TOTAL_PERCENT = 1_000_000_000
const NATIVE_CURRENCY = 61166 // uint32(uint160(NATIVE_TOKEN))
const ETH_CURRENCY = 1
/** A poster's split can never be rewritten by the project. */
const LOCKED_FOREVER = 2 ** 48 - 1

export async function readCommunityStatus(
  client: PublicClient,
  { chainId, projectId, hook, viewer }: { chainId: JBChainId; projectId: number; hook: Address; viewer?: Address },
): Promise<CommunityStatus> {
  const [owner, allowance] = await Promise.all([
    client.readContract({ address: hook, abi: jb721TiersHookAbi, functionName: 'owner' }),
    client.readContract({ address: CT_PUBLISHER, abi: ctPublisherAbi, functionName: 'allowanceFor', args: [hook, BigInt(COMMUNITY_CATEGORY)] }),
  ])
  const [minimumPrice, minimumTotalSupply, maximumTotalSupply, maximumSplitPercent, allowedAddresses] = allowance
  const holds = (operator: Address, permissionId: number) => hasPermissions(client, {
    chainId,
    operator,
    account: owner,
    projectId: BigInt(projectId),
    permissionIds: [permissionId],
    includeRoot: true,
    includeWildcardProjectId: true,
  })
  // The wallet that would sign, not a Safe it belongs to: both contracts check the caller itself.
  const isOwner = !!viewer && isAddressEqual(viewer, owner)
  const [publisherAllowed, viewerCanConfigure, viewerCanGrant] = await Promise.all([
    holds(CT_PUBLISHER, JBPermissionIdsV6.ADJUST_721_TIERS),
    !viewer ? false : isOwner ? true : holds(viewer, JBPermissionIdsV6.ADJUST_721_TIERS),
    !viewer ? false : isOwner ? true : holds(viewer, JBPermissionIdsV6.ROOT),
  ])
  return {
    owner,
    publisherAllowed,
    configured: minimumTotalSupply > 0n,
    open: minimumTotalSupply > 0n && allowedAddresses.length === 0,
    minimumPrice,
    minimumTotalSupply: Number(minimumTotalSupply),
    maximumTotalSupply: Number(maximumTotalSupply),
    maximumSplitPercent: Number(maximumSplitPercent),
    viewerCanConfigure,
    viewerCanGrant,
  }
}

/** The active tier an identical post already made, or 0: removed or metadata-edited tiers no longer block a fresh post. */
export async function readPostedTierId(client: PublicClient, hook: Address, encodedIpfsUri: Hex) {
  const tierId = await client.readContract({
    address: CT_PUBLISHER,
    abi: ctPublisherAbi,
    functionName: 'tierIdForEncodedIpfsUriOf',
    args: [hook, encodedIpfsUri],
  })
  if (tierId === 0n) return 0n
  const store = await client.readContract({ address: hook, abi: jb721TiersHookAbi, functionName: 'STORE' })
  const [removed, tier] = await Promise.all([
    client.readContract({ address: store, abi: jb721TiersHookStoreAbi, functionName: 'isTierRemoved', args: [hook, tierId] }),
    client.readContract({ address: store, abi: jb721TiersHookStoreAbi, functionName: 'tierOf', args: [hook, tierId, false] }),
  ])
  if (removed || tier.id === 0 || tier.encodedIpfsUri.toLowerCase() !== encodedIpfsUri.toLowerCase()) return 0n
  return tierId
}

export type PostQuote = {
  /** The item's price in ETH, as the publisher converts it. */
  price: bigint
  fee: bigint
  /** What the wallet sends: price, fee and, for a converted price, a margin paid into the project for the poster. */
  value: bigint
}

/**
 * What posting an item costs in ETH, computed the way CTPublisher does: the shop's price in
 * the project's ETH terms (decimals scaled up exactly, or converted by the project's price feed
 * and rounded up), plus 1/20 of that for Croptop. A converted price can move before the
 * transaction lands, so it carries a 1% margin unless the shop refuses any overpayment.
 */
export async function quotePost(
  client: PublicClient,
  {
    chainId,
    projectId,
    hook,
    price,
    pricing,
    preventOverspending,
  }: {
    chainId: JBChainId
    projectId: number
    hook: Address
    price: bigint
    pricing: { currency: number; decimals: number }
    preventOverspending: boolean
  },
): Promise<PostQuote> {
  const terminal = await client.readContract({
    address: jbV6ContractAddress[JBCoreContracts.JBDirectory][chainId],
    abi: jbDirectoryAbi,
    functionName: 'primaryTerminalOf',
    args: [BigInt(projectId), NATIVE_TOKEN],
  })
  if (isAddressEqual(terminal, zeroAddress)) throw new Error('This project does not accept ETH here.')
  const context = await client.readContract({
    address: terminal,
    abi: jbMultiTerminalAbi,
    functionName: 'accountingContextForTokenOf',
    args: [BigInt(projectId), NATIVE_TOKEN],
  })
  if (!isAddressEqual(context.token, NATIVE_TOKEN) || context.currency === 0) {
    throw new Error('This project does not accept ETH here.')
  }

  let converted: bigint
  let feed = false
  const ethPair =
    (context.currency === ETH_CURRENCY || context.currency === NATIVE_CURRENCY) &&
    (pricing.currency === ETH_CURRENCY || pricing.currency === NATIVE_CURRENCY)
  if (context.currency === pricing.currency || ethPair) {
    converted = scale(price, pricing.decimals, context.decimals)
  } else {
    const prices = await client.readContract({ address: hook, abi: jb721TiersHookAbi, functionName: 'PRICES' })
    const ratio = await client.readContract({
      address: prices,
      abi: jbPricesAbi,
      functionName: 'pricePerUnitOf',
      args: [BigInt(projectId), BigInt(context.currency), BigInt(pricing.currency), BigInt(context.decimals)],
    })
    if (ratio === 0n) throw new Error('This project has no price feed for ETH.')
    converted = ceilDiv(price * ratio, 10n ** BigInt(pricing.decimals))
    feed = true
  }
  const fee = projectId === CROPTOP_PROJECT_ID ? 0n : converted / FEE_DIVISOR
  const margin = feed && !preventOverspending ? ceilDiv(converted, 100n) : 0n
  return { price: converted, fee, value: converted + fee + margin }
}

function scale(amount: bigint, from: number, to: number) {
  if (from === to) return amount
  if (from < to) return amount * 10n ** BigInt(to - from)
  return ceilDiv(amount, 10n ** BigInt(from - to))
}

function ceilDiv(a: bigint, b: bigint) {
  return (a + b - 1n) / b
}

/** One community item: the poster sets price, supply and the share of each sale that comes back to them. */
export function buildPostItemRequest({
  chainId,
  hook,
  poster,
  encodedIpfsUri,
  price,
  supply,
  splitPct,
  value,
}: {
  chainId: JBChainId
  hook: Address
  poster: Address
  encodedIpfsUri: Hex
  /** In the shop's pricing terms. */
  price: bigint
  supply: number
  /** 0 to 100, as the poster typed it. */
  splitPct: number
  value: bigint
}) {
  if (price <= 0n || price >= 1n << 104n) throw new Error('Enter a price.')
  if (!Number.isSafeInteger(supply) || supply < 1 || supply >= 1_000_000_000) throw new Error('Enter how many can be sold.')
  if (!(splitPct >= 0 && splitPct <= 100)) throw new Error('Enter a share between 0 and 100%.')
  const splitPercent = Math.round(splitPct * 1e7)
  const posts = [{
    encodedIpfsUri,
    totalSupply: supply,
    price,
    category: COMMUNITY_CATEGORY,
    splitPercent,
    splits: splitPercent > 0
      ? [{ percent: SPLITS_TOTAL_PERCENT, projectId: 0n, beneficiary: poster, preferAddToBalance: false, lockedUntil: LOCKED_FOREVER, hook: zeroAddress }]
      : [],
  }] as const
  return {
    chainId,
    address: CT_PUBLISHER,
    abi: ctPublisherAbi,
    functionName: 'mintFrom' as const,
    args: [hook, posts, NATIVE_TOKEN, value, poster, poster, '0x'] as const,
    value,
  }
}

/** Open the community category to everyone, or close it again; either keeps the owner's settings readable. */
export function buildCommunityCriteriaRequest({
  chainId,
  hook,
  open,
  minimumPrice,
  maximumSplitPct,
  minimumTotalSupply = 1,
  maximumTotalSupply = 0,
}: {
  chainId: JBChainId
  hook: Address
  open: boolean
  minimumPrice: bigint
  /** 0 to 100. */
  maximumSplitPct: number
  minimumTotalSupply?: number
  maximumTotalSupply?: number
}) {
  if (minimumPrice < 0n || minimumPrice >= 1n << 104n) throw new Error('Enter a minimum price.')
  if (!(maximumSplitPct >= 0 && maximumSplitPct <= 100)) throw new Error('Enter a share between 0 and 100%.')
  const minSupply = Math.max(1, minimumTotalSupply)
  const maxSupply = maximumTotalSupply > 0 && maximumTotalSupply >= minSupply ? maximumTotalSupply : 0
  return {
    chainId,
    address: CT_PUBLISHER,
    abi: ctPublisherAbi,
    functionName: 'configurePostingCriteriaFor' as const,
    args: [[{
      hook,
      category: COMMUNITY_CATEGORY,
      minimumPrice,
      minimumTotalSupply: minSupply,
      maximumTotalSupply: maxSupply,
      maximumSplitPercent: Math.round(maximumSplitPct * 1e7),
      allowedAddresses: open ? [] : [CLOSED_TO],
    }]] as const,
  }
}

/**
 * The owner's grant letting the publisher add items. JBPermissions replaces a whole row, so the
 * grant keeps whatever the owner already gave the publisher for this project.
 */
export async function buildPublisherGrantRequest(
  client: PublicClient,
  { chainId, owner, projectId }: { chainId: JBChainId; owner: Address; projectId: number },
) {
  const bitmap = await client.readContract({
    address: jbV6ContractAddress[JBCoreContracts.JBPermissions][chainId],
    abi: jbPermissionsAbi,
    functionName: 'permissionsOf',
    args: [CT_PUBLISHER, owner, BigInt(projectId)],
  })
  const permissionIds = [...new Set([...decodePermissionBitmap(bitmap), JBPermissionIdsV6.ADJUST_721_TIERS])].sort((a, b) => a - b)
  return buildSetPermissionsTx({ chainId, account: owner, operator: CT_PUBLISHER, projectId: BigInt(projectId), permissionIds })
}
