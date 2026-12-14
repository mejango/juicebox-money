import type { Address } from 'viem'

/*
 * Community items: anyone adds an item to a project's shop through Croptop's publisher, in a
 * category of its own, and buys its first copy. The owner opens the category to everyone. This
 * module owns the category and the publisher; community-items-calls owns the reads and calls.
 * Both stay light enough for the Overview: the calls load only with the Shop tab's dialogs.
 * ponytail: local until the SDK ships Croptop at its next planned release; then they move there.
 */

/** CTPublisher, at the same address on every chain the app supports. */
export const CT_PUBLISHER: Address = '0xCBc84cf9b0293EfE3Ac7Dd1beA128a404f2E6a1c'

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

/** The shop's own items and the community's, each in shop order. */
export function splitCommunityTiers<T extends { category: number }>(tiers: readonly T[]) {
  return {
    own: tiers.filter(tier => tier.category !== COMMUNITY_CATEGORY),
    community: tiers.filter(tier => tier.category === COMMUNITY_CATEGORY),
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
