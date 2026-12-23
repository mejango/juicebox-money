import { SPLITS_TOTAL_PERCENT } from '@bananapus/nana-sdk-core'
import { effectiveTierPrice } from '@bananapus/nana-sdk-core/v6'
import { getAddress, type Address } from 'viem'

/*
 * Community items: anyone adds an item to a project's shop through Croptop's publisher, in a
 * category of its own, and buys its first copy. The owner opens the category to everyone. This
 * module owns the category and the publisher; community-items-calls owns the reads and calls.
 * Both stay light enough for the Overview: the calls load only with the Shop tab's dialogs.
 * ponytail: local until the SDK ships Croptop at its next planned release; then they move there.
 */

/** CTPublisher, at the same address on every chain the app supports. */
export const CT_PUBLISHER: Address = '0xCBc84cf9b0293EfE3Ac7Dd1beA128a404f2E6a1c'

/** The publisher's Mint(projectId, hook, token, nftBeneficiary, feeBeneficiary, posts, postValue, amount, caller) event. */
const CT_MINT_TOPIC = '0x5aaf5ac36e1f6782fd36df62c9e8e9e222d60ffbbb1e72a55615f8b5c5524c73'

/**
 * Who added a community item, from the receipt of the transaction that added it:
 * the caller the publisher logged for this collection. The transaction's own
 * sender can be a relayer.
 */
export function communityItemAuthor(
  logs: readonly { address: string; topics: readonly string[]; data: string }[],
  hook: string,
): Address | undefined {
  // The sixth word: after the token, the fee beneficiary, the posts' offset, the post value and the amount.
  const callers = new Set(logs.filter(entry =>
    entry.address.toLowerCase() === CT_PUBLISHER.toLowerCase() &&
    entry.topics[0] === CT_MINT_TOPIC &&
    entry.topics[2]?.slice(-40).toLowerCase() === hook.slice(2).toLowerCase()).map(entry => entry.data.slice(2 + 5 * 64, 2 + 6 * 64)))
  // A relayed transaction can carry several people's items for one collection: then no one is named.
  const [word] = callers
  return callers.size === 1 && word.length === 64 && /^0{24}/.test(word) ? getAddress(`0x${word.slice(24)}`) : undefined
}

/** Query key prefix for a shop's community status. */
export const COMMUNITY_STATUS_KEY = 'communityItems'

/** The one category every client reads as community items. */
export const COMMUNITY_CATEGORY = 100

/** Boilerplate memo CTPublisher hardcodes on every terminal.pay; not a user note. */
export const CROPTOP_DEFAULT_MEMO = 'Minted from Croptop'

/** Sequence scope for multi-step community-item setup (publisher grant + category rules). */
export function communityItemsScope(chainId: number, projectId: number) {
  return `jbm:community-items:${chainId}:${projectId}`
}

export type RankableCommunityTier = {
  id: number
  category: number
  price: bigint
  initial: number
  remaining: number
  splitPercent: number
  discountPercent?: number
  reservesMinted?: number
}

const SPLITS_TOTAL = BigInt(SPLITS_TOTAL_PERCENT)

/** Paid copies sold for a tier, excluding free reserved mints. */
export function communityItemPaidCopies(tier: Pick<RankableCommunityTier, 'initial' | 'remaining' | 'reservesMinted'>) {
  return Math.max(0, tier.initial - tier.remaining - (tier.reservesMinted ?? 0))
}

/**
 * Net amount a community item has contributed to the campaign, in the shop's pricing currency.
 * Matches JB721TiersHookLib per-copy rounding: discount via effectiveTierPrice, then subtract the
 * rounded-down poster split share from each copy.
 */
export function communityItemContribution(tier: RankableCommunityTier): bigint {
  const sold = BigInt(communityItemPaidCopies(tier))
  if (sold <= 0n || tier.price <= 0n) return 0n
  const unitPrice = effectiveTierPrice(tier.price, tier.discountPercent ?? 0)
  const split = BigInt(Math.min(SPLITS_TOTAL_PERCENT, Math.max(0, tier.splitPercent)))
  const posterPerCopy = (unitPrice * split) / SPLITS_TOTAL
  return (unitPrice - posterPerCopy) * sold
}

/** Rank community items highest campaign contribution first, breaking ties by paid copies, then earliest tier ID. */
export function rankCommunityTiers<T extends RankableCommunityTier>(tiers: readonly T[]): T[] {
  return [...tiers].sort((a, b) => {
    const diff = communityItemContribution(b) - communityItemContribution(a)
    if (diff !== 0n) return diff > 0n ? 1 : -1
    const soldDiff = communityItemPaidCopies(b) - communityItemPaidCopies(a)
    if (soldDiff !== 0) return soldDiff
    return a.id - b.id
  })
}

/** The shop's own items in shop order, and the community's items ranked by campaign contribution. */
export function splitCommunityTiers<T extends RankableCommunityTier>(tiers: readonly T[]) {
  return {
    own: tiers.filter(tier => tier.category !== COMMUNITY_CATEGORY),
    community: rankCommunityTiers(tiers.filter(tier => tier.category === COMMUNITY_CATEGORY)),
  }
}

export type CommunityStatus = {
  owner: Address
  /** The hook's owner lets the publisher add items. Without it, every post reverts. */
  publisherAllowed: boolean
  /** The category has been configured on CTPublisher (minimumTotalSupply > 0). */
  configured: boolean
  /** Anyone may post: the category is configured and lists no addresses. */
  open: boolean
  minimumPrice: bigint
  minimumTotalSupply: number
  /** 0 means unlimited. */
  maximumTotalSupply: number
  /** Out of 1e9, like a tier's split percent. */
  maximumSplitPercent: number
  /** The connected wallet itself can change the rules: it owns the hook or holds its tier permission. */
  viewerCanConfigure: boolean
  /** The connected wallet itself can grant the publisher tier permission: it owns the hook or holds ROOT. */
  viewerCanGrant: boolean
}

/** Posts go through when the category is open and the publisher may add items. */
export function communityOpen(status: CommunityStatus | undefined) {
  return !!status && status.open && status.publisherAllowed
}

/**
 * Whether the viewer can open, edit or close community items. Granting the publisher permission
 * requires the hook owner or a ROOT operator (JBPermissions.setPermissionsFor), while changing
 * criteria once granted only requires ADJUST_721_TIERS.
 */
export function communitySwitchable(status: CommunityStatus | undefined, isRevnet: boolean) {
  if (!status) return false
  return status.publisherAllowed ? status.viewerCanConfigure : status.viewerCanGrant && !isRevnet
}
