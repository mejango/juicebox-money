import type { BsParticipant, BsProject } from './bendystraw'

export const PROJECT_TOTAL_LABEL = 'total'

/** Indexed lifetime USD volume is an 18-decimal integer per deployment. */
export function projectVolumeUsd(deployments: ReadonlyArray<Pick<BsProject, 'volumeUsd'>>): string | null {
  if (!deployments.length || deployments.some(row => typeof row.volumeUsd !== 'string' || !/^\d+$/u.test(row.volumeUsd))) return null
  return deployments.reduce((total, row) => total + BigInt(row.volumeUsd), 0n).toString()
}

/** Each wallet can have a positive balance on several verified deployments. */
export function distinctTokenHolders(page: {
  items: ReadonlyArray<Pick<BsParticipant, 'address' | 'balance'>>
  totalCount: number
}, singleDeployment = false): { count: number; exact: boolean } | null {
  if (!Array.isArray(page.items) || !Number.isSafeInteger(page.totalCount) || page.totalCount < page.items.length) return null
  const addresses = new Set<string>()
  let exact = page.items.length === page.totalCount
  for (const row of page.items) {
    if (!row || !/^0x[\da-f]{40}$/iu.test(row.address) || typeof row.balance !== 'string' || !/^\d+$/u.test(row.balance)) {
      exact = false
      continue
    }
    if (BigInt(row.balance) > 0n) addresses.add(row.address.toLowerCase())
  }
  // The indexer key is version, chain, project and address. Only a single
  // deployment's positive-row total already counts distinct wallets.
  if (singleDeployment && page.items.length > 0 && addresses.size === page.items.length) {
    return { count: page.totalCount, exact: true }
  }
  return exact || addresses.size > 0 ? { count: addresses.size, exact } : null
}
