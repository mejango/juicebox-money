import { reservedSupplyOk } from "@/lib/shop-reserves"
import { exactUnits } from '@/lib/format'
import { chainName } from '@/lib/urn'
import type {
  DraftItem,
  StoreCategory,
} from '@/components/create/StoreEditor'
import { discountUnits } from '@/components/create/store-draft'
import { shopSplitOk } from '@/components/create/SplitsEditor'
import { resolvedAddress } from '@/lib/ens'
import { draftSplitRecipient } from '@/lib/split-recipient'
import { cidV0ToBytes32 } from '@bananapus/nana-sdk-core'
import {
  type SplitConfig,
  type StoreItem,
  splitShares,
} from '@/lib/launch'
import {
  JBCENTER_MAX_IMAGE_BYTES,
  JBCENTER_MAX_MEDIA_BYTES,
  jbCenterIpfs,
} from '@/lib/jbcenter-ipfs'

export const SHOP_MEDIA_ACCEPT =
  'image/*,video/*,audio/*,application/pdf,text/*,.md,.markdown'

function mediaAllowed(file: File): boolean {
  const type = file.type.trim().toLowerCase().split(';')[0]
  if (
    type.startsWith('image/') ||
    type.startsWith('video/') ||
    type.startsWith('audio/') ||
    type === 'application/pdf' ||
    type.startsWith('text/')
  ) {
    return true
  }
  if (!type || type === 'application/octet-stream' || type === 'binary/octet-stream') {
    return /\.(md|markdown|txt)$/i.test(file.name)
  }
  return false
}

/** Why a chosen file cannot be an item's media, or null when it can. */
export function mediaProblem(file: File): string | null {
  if (!file.size) return 'This file is empty. Choose another file.'
  if (!mediaAllowed(file)) return 'Choose an image, video, audio, PDF, or text file.'
  if (file.size > JBCENTER_MAX_MEDIA_BYTES) {
    return `Media must be ${JBCENTER_MAX_MEDIA_BYTES / (1024 * 1024)} MB or smaller.`
  }
  return null
}

/** A friendly tile for non-image media. */
export function mediaEmoji(type: string): string {
  if (type.startsWith('video/')) return '🎬'
  if (type.startsWith('audio/')) return '🎵'
  return '📄'
}

export type PinnedStoreItemDraft = {
  draft: DraftItem
  encodedIpfsUri: `0x${string}`
}

type PinStatus = (message: string) => void

/** Pin one media file: an image within the image limit as an image, anything else as media. */
export async function pinItemMedia(file: File): Promise<{ uri: string; type: string }> {
  const pin =
    file.type.startsWith('image/') && file.size <= JBCENTER_MAX_IMAGE_BYTES
      ? await jbCenterIpfs.pinImage(file)
      : await jbCenterIpfs.pinMedia(file)
  return { uri: pin.uri, type: file.type }
}

/** An item's media as pinned: the pin made when it was chosen, else a pin made now. */
export async function pinnedItemMedia(
  item: Pick<DraftItem, 'mediaFile' | 'mediaUri' | 'mediaType'>,
): Promise<{ uri: string; type: string } | null> {
  if (item.mediaUri) return { uri: item.mediaUri, type: item.mediaType }
  return item.mediaFile ? pinItemMedia(item.mediaFile) : null
}

/** Pin each draft's media and metadata exactly once. The returned drafts can
 * then be encoded independently for every selected chain. */
export async function pinStoreItemDrafts(
  items: DraftItem[],
  categories: StoreCategory[],
  onStatus: PinStatus = () => {},
): Promise<PinnedStoreItemDraft[]> {
  const pinned: PinnedStoreItemDraft[] = []

  for (let index = 0; index < items.length; index++) {
    const item = items[index]
    const label = items.length > 1 ? `Item ${index + 1}: ` : ''
    if (item.mediaFile && !item.mediaUri) onStatus(`${label}pinning media…`)
    const media = await pinnedItemMedia(item)
    const isImage = media?.type.startsWith('image/')

    onStatus(`${label}pinning metadata…`)
    const itemPin = await jbCenterIpfs.pinJson({
      name: item.name.trim(),
      description: item.description.trim() || undefined,
      image: isImage ? media?.uri : undefined,
      animation_url: isImage ? undefined : media?.uri,
      mediaType: media?.type || undefined,
      categoryName:
        categories.find(category => category.id === item.category)?.name ||
        undefined,
    })

    pinned.push({
      draft: item,
      encodedIpfsUri: cidV0ToBytes32(itemPin.cid),
    })
  }

  return pinned
}

/** Materialize pinned drafts for one chain. Prices use the shop's fixed
 * pricing precision; recipient and quantity overrides use this chain. */
export function storeItemsForChain(
  pinned: PinnedStoreItemDraft[],
  decimals: number,
  chainId: number,
): StoreItem[] {
  return pinned.map(({ draft: item, encodedIpfsUri }) => {
    let price: bigint
    try {
      price = exactUnits(item.price, decimals)
    } catch {
      throw new Error(
        `“${item.name.trim()}” has too many decimal places for ${chainName(chainId)}.`,
      )
    }
    if (price <= 0n) {
      throw new Error(
        `The price of “${item.name.trim()}” must be greater than zero.`,
      )
    }
    if (price > (1n << 104n) - 1n) {
      throw new Error(`The price of “${item.name.trim()}” is too large.`)
    }

    const splitRows = item.splits.filter(split => shopSplitOk(split, [chainId]))
    const totalSplitPct = splitRows.reduce(
      (total, split) => total + Number(split.value),
      0,
    )
    let splitPercent = 0
    let splits: SplitConfig[] = []
    if (totalSplitPct > 0) {
      splitPercent = Math.round((totalSplitPct / 100) * 1e9)
      const relativePercents = splitShares(
        splitRows.map(split => Number(split.value)),
      )
      splits = splitRows.map((split, index) => ({
        percent: relativePercents[index],
        ...draftSplitRecipient(split, chainId),
      }))
    }

    const perChainSupply: Record<number, number | null> = {}
    for (const [id, value] of Object.entries(item.perChainSupply)) {
      const quantity = value.trim().toLowerCase()
      if (!quantity) continue
      perChainSupply[Number(id)] =
        quantity === 'unlimited' ? null : Number(quantity)
    }

    const reserveOn = item.reserveN.trim() !== ''
    const supply = item.supply.trim() === '' ? null : Number(item.supply)
    const effectiveSupply =
      chainId in perChainSupply ? perChainSupply[chainId] : supply
    if (!reservedSupplyOk(effectiveSupply, reserveOn ? Number(item.reserveN) : 0)) {
      throw new Error(
        `“${item.name.trim()}” needs at least 2 items on every chain when inventory is reserved.`,
      )
    }

    return {
      price,
      supply,
      encodedIpfsUri,
      splitPercent,
      splits,
      discountPercent: discountUnits(item.discountPct),
      reserveFrequency: reserveOn ? Number(item.reserveN) : 0,
      reserveBeneficiary: reserveOn
        ? resolvedAddress(item.reserveBeneficiary)
        : null,
      category: item.category,
      votingUnits: 0,
      flags: {
        allowOwnerMint: item.allowOwnerMint,
        transfersPausable: item.transfersPausable,
        cantBeRemoved: item.cantBeRemoved,
        allowCredits: item.allowCredits,
        ownerCanEditDiscount: item.ownerCanEditDiscount,
      },
      perChainSupply,
    }
  })
}
