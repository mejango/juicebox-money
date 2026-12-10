import { bytes32ToCidV0, JB_CHAINS, type JBChainId } from '@bananapus/nana-sdk-core'
import { getProjectNftInventory } from '@bananapus/nana-sdk-core/v6'
import { createPublicClient } from 'viem'
import { jbCenterRpcTransport } from './jbcenter-rpc'
import { JBCENTER_IPFS_GATEWAY } from './jbcenter-ipfs'
import { resolveTierMedia, shopCurrencySymbol } from './shop-item-display'
import { shopPriceLabel } from './shop-cart-total'
import { tokenSymbol } from './token-symbol'
import { projectLogoUrl } from './format'
import { boundedShareText } from './share-title-fit'

/** Request one inventory row, checking both project ownership of the shop and the inclusive cursor. */
export async function readShopItemPreview(chain: number, projectId: number, isRevnet: boolean, item: { collection: string; tierId: number }) {
  const chainId = chain as JBChainId
  const network = JB_CHAINS[chainId]
  if (!network) return null
  const client = createPublicClient({ chain: network.chain, transport: jbCenterRpcTransport(chainId, 4_000) })
  const shop = await getProjectNftInventory(client, {
    chainId, projectId: BigInt(projectId), isRevnet, tierLimit: 1, startingId: BigInt(item.tierId), includeResolvedUri: true,
  })
  if (!shop || shop.hook.toLowerCase() !== item.collection.toLowerCase()) return null
  const tier = shop.tiers[0]
  if (!tier || tier.id !== item.tierId) return null
  const [media, symbol] = await Promise.all([
    resolveTierMedia(tier).catch((error: unknown) => {
      // A tier digest may address a picture directly instead of a JSON document.
      if (error instanceof SyntaxError) return { name: undefined, image: undefined, description: undefined }
      throw error
    }),
    shop.protocol === 'defifa' ? tokenSymbol(client, shop.pricing.token, { chainId })
      : shopCurrencySymbol(client, chainId, projectId, shop.pricing.currency, network.nativeTokenSymbol),
  ])
  // The renderer's ordinary projectLogoUrl policy admits only inline images and the configured IPFS gateway.
  let logoUri = media.image ?? null
  if (logoUri?.startsWith(JBCENTER_IPFS_GATEWAY)) {
    logoUri = 'ipfs://' + logoUri.slice(JBCENTER_IPFS_GATEWAY.length)
  } else if (logoUri?.startsWith('data:image/svg+xml;base64,')) {
    const markup = Buffer.from(logoUri.slice(logoUri.indexOf(',') + 1), 'base64').toString('utf8')
    logoUri = 'data:image/svg+xml,' + encodeURIComponent(markup)
  }
  const digest = bytes32ToCidV0(tier.encodedIpfsUri)
  return {
    name: boundedShareText(media.name || `Item #${item.tierId}`),
    description: media.description,
    // Some onchain resolvers wrap the actual IPFS artwork in an SVG image tag. Render the
    // committed digest directly when the browser correctly declines that nested image.
    logoUri: projectLogoUrl(logoUri) ? logoUri : digest ? `ipfs://${digest}` : null,
    price: shopPriceLabel(tier, { ...shop.pricing, symbol: boundedShareText(symbol) }),
  }
}
