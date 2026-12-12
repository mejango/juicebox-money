import { JB_CHAINS, type JBChainId } from '@bananapus/nana-sdk-core'
import { getAccountingContexts, getProjectNftInventory, type ProjectNftInventory } from '@bananapus/nana-sdk-core/v6'
import { createPublicClient } from 'viem'
import { jbCenterRpcTransport } from './jbcenter-rpc'
import { combineTreasuries, readChainTreasury, TREASURY_FRESHNESS_MS, type TreasurySnapshot } from './project-treasury'
import { QueryClient, type QueryKey } from '@tanstack/query-core'
import { cache } from 'react'
import { createGate, OG_MAX_IN_FLIGHT } from './request-limits'
import { ipfsUrl } from '@/lib/format'
import { paySurfaceQuery } from '@/lib/pay-surface'
import { PROJECT_RULESET_STALE_MS } from '@/lib/project-display-queries'
import type { QuerySeed } from '@/hooks/useQuerySeeds'
import { trimServerQueryCache } from '@/lib/server-query-cache'
import { readProjectMetadataJson } from '@/lib/metadata-json.server'
import {
  getProject,
  getProjectActivity,
  getProjectActivityByProject,
  getRevnetPriceHistory,
  getSuckerGroupProjects,
  projectGroupIsIncomplete,
  type BsProject,
} from '@/lib/bendystraw'
import {
  getProjectPageData as readProjectPageData,
  readOnChainProject,
} from '@/lib/project-fallback'
import { ACTIVITY_PAGE_SIZE, ACTIVITY_POLL_MS } from '@/lib/project-activity'

const PROJECT_DISPLAY_FRESHNESS_MS = 30_000
// Next's revalidate cache may serve expired records after a failed refresh.
// fetchQuery instead waits for a new read after this public display TTL.
const displayQueries = new QueryClient({
  defaultOptions: {
    queries: { staleTime: PROJECT_DISPLAY_FRESHNESS_MS, gcTime: 5 * 60_000, retry: false },
  },
})

class IncompleteDisplayRead<T> extends Error {
  constructor(readonly result: { value: T; updatedAt: number }) {
    super('Project display read is incomplete')
  }
}

/** Incomplete results can render a fallback, but never populate a fresh cache. */
async function displayRead<T>(
  queryKey: QueryKey,
  read: () => Promise<T>,
  complete: (value: T) => boolean,
  staleTime = PROJECT_DISPLAY_FRESHNESS_MS,
): Promise<{ value: T; updatedAt: number }> {
  trimServerQueryCache(displayQueries)
  try {
    return await displayQueries.fetchQuery({
      queryKey,
      staleTime,
      queryFn: async () => {
        const value = await read()
        const result = { value, updatedAt: Date.now() }
        if (!complete(value)) throw new IncompleteDisplayRead(result)
        return result
      },
    })
  } catch (error) {
    if (error instanceof IncompleteDisplayRead) return error.result
    throw error
  }
}

/**
 * The pay card's first reads (accepted tokens and ruleset, NFT setup) for the home chain, made while
 * the page renders and shared across visitors for the display TTL. The browser seeds them as is.
 */
export const getPaySeeds = cache(async (chainId: number, projectId: number, isRevnet: boolean): Promise<QuerySeed[]> => {
  const chain = JB_CHAINS[chainId as JBChainId]?.chain
  if (!chain) return []
  const client = createPublicClient({ chain, transport: jbCenterRpcTransport(chainId, 4_000) })
  const surface = paySurfaceQuery(new QueryClient(), client, chainId as JBChainId, projectId)
  const nftKey = ['payNftProtocol', chainId, projectId, isRevnet] as const
  const seeds = await Promise.all([
    // Kept no longer than the ruleset evidence inside it stays fresh.
    displayRead(['project-display', 'paySurface', chainId, projectId], () => surface.queryFn(), () => true, PROJECT_RULESET_STALE_MS)
      .then(({ value, updatedAt }) => ({ queryKey: surface.queryKey, data: value, ageMs: Date.now() - updatedAt })),
    displayRead(['project-display', ...nftKey], () => getProjectNftInventory(client, {
      chainId: chainId as JBChainId, projectId: BigInt(projectId), isRevnet, tierLimit: 1,
    }), () => true).then(({ value, updatedAt }) => ({ queryKey: nftKey, data: value, ageMs: Date.now() - updatedAt })),
  ].map(read => read.catch(() => null)))
  return seeds.filter(seed => seed !== null)
})

/** The pay card's NFT read says whether the shop preview will show items: a JB721 shop with tiers. */
export async function getShopHasItems(chainId: number, projectId: number, isRevnet: boolean): Promise<boolean> {
  const seeds = await getPaySeeds(chainId, projectId, isRevnet)
  const nft = seeds.find(seed => seed.queryKey[0] === 'payNftProtocol')?.data as ProjectNftInventory | null | undefined
  return nft?.protocol === 'jb721' && nft.tiers.length > 0
}

/** A revnet's indexed price history, for its Overview price card, shared across visitors for the display TTL. */
export async function getPriceHistorySeeds(suckerGroupId: string | null, chainId: number): Promise<QuerySeed[]> {
  if (!suckerGroupId) return []
  return displayRead(['project-display', 'revnetPriceHistory', suckerGroupId], () => getRevnetPriceHistory(suckerGroupId, { chainId }), () => true)
    .then(({ value, updatedAt }) => [{ queryKey: ['revnetPriceHistory', suckerGroupId], data: value, ageMs: Date.now() - updatedAt }])
    .catch(() => [])
}

/** One terminal read per deployment per TTL, shared across concurrent visitors and project URLs. */
export async function getProjectTreasuryDisplay(chains: [number, number][]): Promise<TreasurySnapshot> {
  const results = await Promise.all(chains.map(async ([chainId, projectId]) =>
    displayRead(
      ['project-display', 'treasury', chainId, projectId],
      () => {
        const chain = JB_CHAINS[chainId as JBChainId]?.chain
        const client = chain && createPublicClient({ chain, transport: jbCenterRpcTransport(chainId, 4_000) })
        return readChainTreasury(client, [chainId, projectId], getAccountingContexts)
      },
      treasury => treasury.verified,
      TREASURY_FRESHNESS_MS,
    ).catch(() => ({ value: { chainId, verified: false, rows: [] }, updatedAt: 0 })),
  ))
  return {
    value: combineTreasuries(results.map(result => result.value)),
    updatedAt: results.length ? Math.min(...results.map(result => result.updatedAt)) : 0,
  }
}

const shopPreviewGate = createGate(OG_MAX_IN_FLIGHT)

/** The item page and both social themes share the same bounded, short-lived tier read. */
export async function getShopItemPreview(chainId: number, projectId: number, isRevnet: boolean, item: { collection: string; tierId: number }) {
  return (await displayRead(
    ['project-display', 'shop-item', chainId, projectId, item.collection, item.tierId, isRevnet],
    async () => {
      const result = await shopPreviewGate(async () => {
        const { readShopItemPreview } = await import('./shop-item-preview.server')
        return { item: await readShopItemPreview(chainId, projectId, isRevnet, item) }
      })
      if (!result) throw new Error('Shop item previews are busy.')
      return result.item
    },
    item => item !== null,
  )).value
}

/**
 * The share card holds a render slot while it reads, so its indexer reads are
 * asked once (15 seconds) instead of retried (up to 46). They are kept under
 * their own keys: a card never joins a page's retrying read, and a page never
 * receives a card's single attempt.
 */
const PREVIEW_READ = { retryDelaysMs: [] } as const

/**
 * The key family of a display read: the page's, or the card's own. Every key
 * is built here and invalidation asks `isFamily`, so the card's entries are
 * evicted with the page's and a further variant cannot be left out.
 */
const PREVIEW_SUFFIX = '-once'
const family = (name: 'project' | 'siblings', preview: boolean) => preview ? `${name}${PREVIEW_SUFFIX}` : name
const isFamily = (key: unknown, name: 'project' | 'siblings') => key === name || key === `${name}${PREVIEW_SUFFIX}`

const indexedProjectDisplay = (preview: boolean) => cache(async (chainId: number, projectId: number) =>
  (await displayRead(
    ['project-display', family('project', preview), chainId, projectId],
    () => getProject(chainId, projectId, { policy: 'no-store', ...(preview ? PREVIEW_READ : {}) }),
    project => project !== null,
  )).value,
)

export const getIndexedProjectDisplay = indexedProjectDisplay(false)
const getPreviewProjectDisplay = indexedProjectDisplay(true)

const getOnChainProjectDisplay = cache(async (chainId: number, projectId: number) =>
  (await displayRead(
    ['project-display', 'metadata-pointer', chainId, projectId],
    () => readOnChainProject(chainId, projectId),
    shell => !!shell?.metadataUriResolved,
  )).value,
)

/** One request-scoped identity read for the page, metadata and share preview. */
export const getProjectPageData = cache((chainId: number, projectId: number) =>
  readProjectPageData(chainId, projectId, {
    getProject: getIndexedProjectDisplay,
    readOnChainProject: getOnChainProjectDisplay,
  }),
)

/** The page's identity read with the card's single-attempt indexer read. */
export const getPreviewPageData = cache((chainId: number, projectId: number) =>
  readProjectPageData(chainId, projectId, {
    getProject: getPreviewProjectDisplay,
    readOnChainProject: getOnChainProjectDisplay,
  }),
)

const projectSiblings = (preview: boolean) => cache(async (
  chainId: number,
  projectId: number,
  suckerGroupId: string,
) => (await displayRead(
  ['project-display', family('siblings', preview), chainId, projectId, suckerGroupId],
  () => getSuckerGroupProjects(suckerGroupId, chainId, { policy: 'no-store', ...(preview ? PREVIEW_READ : {}) }),
  projects => !projectGroupIsIncomplete({ chainId, projectId, version: 6, suckerGroupId }, projects),
)).value)

export const getProjectSiblings = projectSiblings(false)
export const getPreviewSiblings = projectSiblings(true)

/** The timestamp belongs to the successful upstream read, even on cache hits. */
export const getProjectActivityDisplay = cache((
  chainId: number,
  projectId: number,
  suckerGroupId: string | null,
) => displayRead(
  ['project-display', 'activity', chainId, projectId, suckerGroupId],
  () => suckerGroupId
    ? getProjectActivity(suckerGroupId, ACTIVITY_PAGE_SIZE, chainId, 0, { policy: 'no-store' })
    : getProjectActivityByProject(chainId, projectId, ACTIVITY_PAGE_SIZE, 0, { policy: 'no-store' }),
  () => true,
  ACTIVITY_POLL_MS,
))

/**
 * Evict exact reads, known group reads and snapshots containing this deployment.
 * Unknown peer groups and other server processes retain their bounded 30s lease;
 * public Retry must not cancel unrelated visitors' in-flight reads.
 */
export async function invalidateProjectDisplay(chainId: number, projectId: number, suckerGroupId?: string | null): Promise<void> {
  const filters = {
    predicate: (query: import('@tanstack/react-query').Query) => query.queryKey[0] === 'project-display' && (
      (query.queryKey[2] === chainId && query.queryKey[3] === projectId) ||
      (!!suckerGroupId && query.queryKey[4] === suckerGroupId) ||
      (isFamily(query.queryKey[1], 'siblings') &&
        !!(query.state.data as { value: BsProject[] } | undefined)?.value.some(
          project => project.chainId === chainId && project.projectId === projectId,
        ))
    ),
  }
  await displayQueries.cancelQueries(filters)
  displayQueries.removeQueries(filters)
}

export type ProjectMetadata = {
  name?: string;
  projectTagline?: string;
  description?: string;
  logoUri?: string;
  coverImageUri?: string;
  payDisclosure?: string;
  infoUri?: string;
  twitter?: string;
  discord?: string;
  telegram?: string;
  whatsapp?: string;
  instagram?: string;
};

export const getProjectMetadata = cache(async function fetchProjectMetadata(
  metadataUri: string | null,
): Promise<ProjectMetadata | null> {
  const url = ipfsUrl(metadataUri);
  if (!url) return null;
  try {
    return await readProjectMetadataJson(url) as ProjectMetadata;
  } catch {
    return null;
  }
})
