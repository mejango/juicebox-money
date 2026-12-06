/**
 * App-specific gateway adapter around the SDK's canonical tier metadata
 * parsing and media normalization.
 */
import {
  TIER_UNLIMITED_SUPPLY,
  parseTierMetadataJson,
  pickTierMetadata,
  tierMediaAssetUrl as sdkTierMediaAssetUrl,
  tierMediaImageUrl as sdkTierMediaImageUrl,
} from '@bananapus/nana-sdk-core/v6'
import { JBCENTER_IPFS_GATEWAY } from '@/lib/jbcenter-ipfs'
import { isSafeInlineSvgMarkup } from '@/lib/format'

export {
  TIER_UNLIMITED_SUPPLY,
  parseTierMetadataJson,
  pickTierMetadata,
}

const SAFE_DATA_MEDIA_PREFIX =
  /^data:(?:image\/(?:png|jpeg|jpg|webp|gif|avif|bmp|x-icon|vnd\.microsoft\.icon)|(?:audio|video)\/[a-z0-9.+-]+)[;,]/i

function decodeSvgDataUri(uri: string): string | null {
  const match = /^data:image\/svg\+xml([^,]*),([\s\S]*)$/i.exec(uri)
  if (!match) return null
  try {
    if (match[1].toLowerCase().split(';').includes('base64')) {
      const binary = atob(match[2].replace(/\s+/g, ''))
      const bytes = Uint8Array.from(binary, ch => ch.charCodeAt(0))
      return new TextDecoder().decode(bytes)
    }
    return decodeURIComponent(match[2])
  } catch {
    return null
  }
}

function allowSafeTierMediaUrl(resolved: string | undefined): string | undefined {
  if (!resolved) return undefined
  const trimmed = resolved.trim()
  if (!trimmed) return undefined
  if (/^data:/i.test(trimmed)) {
    if (SAFE_DATA_MEDIA_PREFIX.test(trimmed)) return trimmed
    const svg = decodeSvgDataUri(trimmed)
    return svg !== null && isSafeInlineSvgMarkup(svg) ? trimmed : undefined
  }
  try {
    return new URL(trimmed).protocol === 'https:' ? trimmed : undefined
  } catch {
    return undefined
  }
}

export function tierMediaAssetUrl(value: unknown): string | undefined {
  return allowSafeTierMediaUrl(sdkTierMediaAssetUrl(value, JBCENTER_IPFS_GATEWAY))
}

export function tierMediaImageUrl(image: unknown): string | undefined {
  return allowSafeTierMediaUrl(sdkTierMediaImageUrl(image, JBCENTER_IPFS_GATEWAY))
}
