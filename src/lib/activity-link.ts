import { toUrn } from './urn'

/** A feed row is one transaction on one chain: `activity=<chainId>:<txHash>`. */
export function parseActivityLink(params: Pick<URLSearchParams, 'get'>) {
  const match = /^([1-9]\d{0,9}):(0x[\da-f]{64})$/i.exec(params.get('activity') ?? '')
  return match ? { chainId: Number(match[1]), txHash: match[2].toLowerCase() } : null
}

export function activityQuery(chainId: number, txHash: string) {
  return `activity=${chainId}:${txHash.toLowerCase()}`
}

/** The project page, which opens the row over whichever tab shows. */
export function activityHref(projectChainId: number, projectId: number, chainId: number, txHash: string) {
  return `/${toUrn(projectChainId, projectId)}?${activityQuery(chainId, txHash)}`
}
