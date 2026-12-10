import { toUrn } from './urn'

/** A tier number identifies an item only within its collection. */
export function parseShopItem(params: Pick<URLSearchParams, 'get'>) {
  const raw = params.get('item')
  const collection = params.get('collection')
  if (!raw || !/^[1-9]\d{0,9}$/.test(raw) || Number(raw) > 0xffffffff ||
    !collection || !/^0x[\da-f]{40}$/i.test(collection)) return null
  return { tierId: Number(raw), collection: collection.toLowerCase() }
}

export function shopItemQuery(hook: string, tierId: number) {
  return `item=${tierId}&collection=${hook.toLowerCase()}`
}

export function shopItemHref(chainId: number, projectId: number, hook: string, tierId: number) {
  return `/${toUrn(chainId, projectId)}?${shopItemQuery(hook, tierId)}#shop`
}
