import { bytes32ToCidV0, type JBChainId } from '@bananapus/nana-sdk-core'
import { BASE_CURRENCY_ETH, BASE_CURRENCY_USD, getAccountingContexts } from '@bananapus/nana-sdk-core/v6'
import type { PublicClient } from 'viem'
import type { ShopTier, TierMedia } from '@/hooks/useShop721'
import { appIpfsUrl } from './format'
import { contractReverted } from './contract-reverted'
import { fetchMetadataJson } from './metadata-json'
import { tokenSymbol } from './token-symbol'
import {
  parseTierMetadataJson,
  pickTierMetadata,
  tierMediaAssetUrl,
  tierMediaImageUrl,
} from '@/lib/tier-metadata'

/** The currency label shared by inventory and its social cards. */
export async function shopCurrencySymbol(client: PublicClient, chainId: JBChainId, projectId: number, currency: number, nativeSymbol: string) {
  let symbol: string
  if (currency === BASE_CURRENCY_ETH) {
    symbol = nativeSymbol
  } else if (currency === BASE_CURRENCY_USD) {
    symbol = 'USD'
  } else {
    // Token-keyed currency (uint32(uint160(token))): match the project's
    // accounting contexts to find the token, then read its symbol.
    symbol = `currency #${currency}`
    const contexts = await getAccountingContexts(client, {
      chainId,
      projectId: BigInt(projectId),
    }).catch(() => [])
    const match = contexts.find(ctx => ctx.currency === currency)
    if (match) {
      symbol = await tokenSymbol(client, match.token, { chainId })
    }
  }
  return symbol
}

/** Valid absent/empty metadata is {}, while transport and parse failures remain retryable. */
export async function resolveTierMedia(
  tier: Pick<ShopTier, 'name' | 'encodedIpfsUri' | 'resolvedUri'>,
  readResolvedUri?: () => Promise<string>,
): Promise<TierMedia> {
  const pick = (json: Record<string, unknown>): TierMedia => {
    const meta = pickTierMetadata(json)
    return {
      name: tier.name ?? meta.name,
      description: meta.description,
      image: tierMediaImageUrl(meta.image),
      animationUrl: tierMediaAssetUrl(meta.animationUrl),
      mediaType: meta.mediaType,
      categoryName: meta.categoryName,
    }
  }

  if (tier.name !== undefined && !tier.resolvedUri) return { name: tier.name }
  const resolved = tier.resolvedUri
    ? parseTierMetadataJson(tier.resolvedUri)
    : null
  if (resolved) return pick(resolved)

  // A digest can address bare artwork with no name, so the shop's resolver answers first. Only a
  // revert means it has nothing for this tier; a failed read stays retryable.
  if (readResolvedUri) {
    const uri = await readResolvedUri().catch((error: unknown) => {
      if (contractReverted(error)) return ''
      throw error
    })
    const read = uri ? parseTierMetadataJson(uri) : null
    if (read && Object.keys(read).length > 0) return pick(read)
  }

  const cid = bytes32ToCidV0(tier.encodedIpfsUri)
  const url = cid ? appIpfsUrl(`ipfs://${cid}`) : null
  if (!url) return {}
  const json = await fetchMetadataJson(url, { signal: AbortSignal.timeout(8_000) })
  if (!json || typeof json !== 'object' || Array.isArray(json)) {
    throw new Error('The item metadata is not a JSON object.')
  }
  return pick(json as Record<string, unknown>)
}
