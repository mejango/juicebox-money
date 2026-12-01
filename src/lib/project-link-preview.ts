import { cache } from 'react'
import { JB_CHAINS, NATIVE_TOKEN, USDC_ADDRESSES, type JBChainId } from '@bananapus/nana-sdk-core'
import {
  projectGroupPaymentsCount,
  resolveProjectDeployments,
  type BsProject,
} from '@/lib/bendystraw'
import { formatTokenAmount, formatUsd18 } from '@/lib/format'
import { knownTokenSymbol } from '@/lib/token-symbol'
import {
  getPreviewPageData,
  getPreviewSiblings,
  getProjectMetadata,
  getProjectPageData,
  getProjectSiblings,
} from '@/lib/project-server-data'

type ProjectLinkPreview = {
  name: string
  tagline: string | null
  logoUri: string | null
  balance: string
  paymentsCount: number
}

type BalanceBucket = {
  symbol: string
  decimals: number
  amount: bigint
}

export function projectPreviewSlogan(...values: Array<string | null | undefined>): string | null {
  for (const value of values) {
    const text = value
      ?.replace(/<br\s*\/?>/giu, ' ')
      .replace(/<[^>]+>/gu, ' ')
      .replace(/&amp;/gu, '&')
      .replace(/&quot;/gu, '"')
      .replace(/&#39;|&apos;/gu, "'")
      .replace(/&nbsp;/gu, ' ')
      .replace(/\s+/gu, ' ')
      .trim()
    if (text) return text.slice(0, 240)
  }
  return null
}

/**
 * Format indexed balances without adding unlike tokens together. A project
 * can hold ETH and USDC at once, so each token kind is kept as its own
 * visible bucket, read from the per-token rows. A holding with no known
 * symbol or decimals is shown in USD. A deployment with no rows falls back to its
 * accounting-token balance, or to its USD balance when it accepts several
 * tokens, whose raw balance adds unlike units.
 */
export function formatProjectPreviewBalance(
  deployments: readonly Pick<
    BsProject,
    | 'balance'
    | 'chainId'
    | 'decimals'
    | 'tokenSymbol'
    | 'token'
    | 'accountingTokenCount'
    | 'balanceUsd'
    | 'projectTokenBalances'
  >[],
): string {
  const buckets = new Map<string, BalanceBucket>()
  let usdOnly = 0n
  let unidentified = 0
  for (const deployment of deployments) {
    const rows = deployment.projectTokenBalances?.items
    if (!rows?.length && (deployment.accountingTokenCount ?? 1) > 1) {
      try {
        if (deployment.balanceUsd == null || deployment.balanceUsd.trim() === '') return 'Unavailable'
        usdOnly += BigInt(deployment.balanceUsd)
      } catch {
        return 'Unavailable'
      }
      continue
    }
    for (const row of rows?.length ? rows : [deployment]) {
      const symbol = (
        row.tokenSymbol ||
        (row.token ? knownTokenSymbol(row.token, { chainId: deployment.chainId }) : null)
      )?.trim()
      const decimals = row.decimals
      try {
        if (!symbol || decimals == null || !Number.isSafeInteger(decimals) || decimals < 0) {
          if (row.balanceUsd == null || row.balanceUsd.trim() === '') return 'Unavailable'
          usdOnly += BigInt(row.balanceUsd)
          continue
        }
        if (row.balance == null || row.balance.trim() === '') return 'Unavailable'
        const chain = JB_CHAINS[deployment.chainId as JBChainId]
        const token = row.token?.toLowerCase()
        // Symbols are labels, not identities. Only configured native/USDC
        // deployments establish equivalence across chains.
        const asset = token === NATIVE_TOKEN.toLowerCase() && chain
          ? `native:${chain.nativeTokenSymbol}`
          : token && token === USDC_ADDRESSES[deployment.chainId as JBChainId]?.toLowerCase() && chain
            ? `usdc:${chain.chain.testnet ? deployment.chainId : 'mainnet'}`
            : token
              ? `${deployment.chainId}:${token}`
              : `unknown:${unidentified++}`
        const key = `${asset}:${decimals}`
        const current = buckets.get(key)
        buckets.set(key, {
          symbol,
          decimals,
          amount: (current?.amount ?? 0n) + BigInt(row.balance),
        })
      } catch {
        return 'Unavailable'
      }
    }
  }

  const sorted = [...buckets.values()].sort((left, right) =>
    left.symbol.localeCompare(right.symbol),
  )
  // A token the project accepts but does not hold adds only noise.
  const held = sorted.filter(bucket => bucket.amount > 0n)
  const formatted = (held.length || usdOnly > 0n ? held : sorted.slice(0, 1)).map(
    bucket =>
      `${formatTokenAmount(bucket.amount, bucket.decimals, 4)} ${bucket.symbol}`,
  )
  if (usdOnly > 0n) formatted.push(formatUsd18(usdOnly))
  if (!formatted.length) return 'Unavailable'
  if (formatted.length <= 2) return formatted.join(' + ')
  return `${formatted.slice(0, 2).join(' + ')} + ${formatted.length - 2} more`
}

const linkPreview = (
  pageData: typeof getProjectPageData,
  siblingsOf: typeof getProjectSiblings,
) => cache(
  async (chainId: number, projectId: number): Promise<ProjectLinkPreview | null> => {
    const result = await pageData(chainId, projectId)
    if (!result) return null

    const project = result.project
    const [metadata, siblings] = await Promise.all([
      getProjectMetadata(project.metadataUri),
      !result.degraded && project.suckerGroupId
        ? siblingsOf(chainId, projectId, project.suckerGroupId).catch(() => null)
        : Promise.resolve(result.degraded && project.suckerGroupId ? null : []),
    ])
    const deployments = resolveProjectDeployments(project, siblings ?? [])
    const name = metadata?.name?.trim() || project.name || `Project ${project.projectId}`

    return {
      name,
      tagline: projectPreviewSlogan(
        metadata?.projectTagline,
        metadata?.description,
        project.projectTagline,
      ),
      logoUri: metadata?.logoUri?.trim() || project.logoUri,
      balance: siblings === null ? 'Unavailable' : formatProjectPreviewBalance(deployments),
      paymentsCount: projectGroupPaymentsCount(deployments),
    }
  },
)

/** The page's own preview: its indexer reads are retried. */
export const getProjectLinkPreview = linkPreview(getProjectPageData, getProjectSiblings)

/** The share card route's preview: each indexer read is asked once. */
export const getCardLinkPreview = linkPreview(getPreviewPageData, getPreviewSiblings)

/** Cache key for the share card: changes exactly when the numbers on it do. */
export function previewVersion(
  preview: Pick<ProjectLinkPreview, 'balance' | 'paymentsCount'> | null,
): string {
  if (!preview) return '0'
  return `${preview.paymentsCount}-${preview.balance.replace(/\D/gu, '')}`
}
