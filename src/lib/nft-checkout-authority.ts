import type { JBChainId } from '@bananapus/nana-sdk-core'
import { resolveProject721Hook } from '@bananapus/nana-sdk-core/v6'
import { ReviewLineError, type ReviewedCall } from '@bananapus/nana-sdk-core/review'
import type { Address, PublicClient } from 'viem'

/*
 * Who may sell NFTs for a project on a chain. The inventory read shows a collection whether or not
 * payments reach it; a purchase needs the chain's ACTIVE pay hook to be that same collection.
 */

export const NFT_AUTHORITY_QUERY = 'payActiveNftHook'

type Deployment = { chainId: JBChainId; projectId: number; isRevnet: boolean }

/** Old payment journals bound the collection and tier quantities in their checkout intent hash. */
export function savedCheckoutCollection(
  payment: (ReviewedCall & { nftCollection?: Address }) | undefined,
  selected: Address | null,
  selectedKeys: readonly string[] = [],
): Address | null {
  if (payment?.nftCollection) return payment.nftCollection
  const priorKeys = payment?.legacy?.filter((key): key is string => typeof key === 'string' && key.startsWith('intent:checkout:'))
  if (!priorKeys?.length) return null
  if (selected && priorKeys.some(key => selectedKeys.includes(key))) return selected
  throw new ReviewLineError('Select the original NFT items again to continue this saved purchase.')
}

/**
 * The collection payments mint from now, by the SDK's own resolution (a revnet's hook, a custom
 * project's pay data hook, or the one the omnichain deployer forwards to). Null when the chain
 * answered that there is none; a failed read throws.
 */
export async function readActiveNftHook(client: PublicClient, { chainId, projectId, isRevnet }: Deployment): Promise<Address | null> {
  return (await resolveProject721Hook(client, { chainId, projectId: BigInt(projectId), isRevnet }))?.hook ?? null
}

export const sameCollection = (left: string | null | undefined, right: string | null | undefined): boolean =>
  !!left && !!right && left.toLowerCase() === right.toLowerCase()

/** `checking` and `unreadable` are not answers: both refuse a purchase, and only the second offers a retry. */
export type NftPurchaseStatus = 'active' | 'inactive' | 'checking' | 'unreadable'

/** Whether `collection` can be bought from, given the read of the chain's active pay hook. */
export function nftPurchaseStatus(
  read: { isSuccess: boolean; isError: boolean; data?: Address | null },
  collection: Address | null | undefined,
): NftPurchaseStatus {
  // A failed refresh is not the answer it replaced.
  if (read.isError) return 'unreadable'
  if (!read.isSuccess) return 'checking'
  return sameCollection(read.data, collection) ? 'active' : 'inactive'
}

export const NFT_COLLECTION_CHANGED_LINE = 'NFT purchases changed for this project. Review your cart again.'
export const NFT_AUTHORITY_UNREAD_LINE = "Couldn't confirm NFT purchases are still available. Try again."

/**
 * The last read before a wallet takes an NFT purchase: straight from the chain, never a cached
 * answer. It refuses unless the active pay hook is still the reviewed collection.
 */
export async function assertActiveNftCollection(client: PublicClient, deployment: Deployment & { collection: Address }): Promise<void> {
  let active: Address | null
  try {
    active = await readActiveNftHook(client, deployment)
  } catch (cause) {
    throw new ReviewLineError(NFT_AUTHORITY_UNREAD_LINE, { cause })
  }
  if (!sameCollection(active, deployment.collection)) throw new ReviewLineError(NFT_COLLECTION_CHANGED_LINE)
}
