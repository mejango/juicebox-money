import {
  JBCoreContracts,
  jbDirectoryAbi,
  jbV6ContractAddress,
} from '@bananapus/nana-sdk-core'
import {
  getAccountingContexts,
  getAllRulesets,
  getCurrentRuleset,
  getUpcomingRuleset,
} from '@bananapus/nana-sdk-core/v6'
import type {
  QueryClient,
  UseQueryOptions,
} from '@tanstack/react-query'
import type { Address, PublicClient } from 'viem'
import type { BsParticipant } from '@/lib/bendystraw'
import { PERSIST } from '@/lib/query-persist'
import { tokenSymbol } from '@/lib/token-symbol'
import { projectDisplayKey, type DisplayProject } from '@/lib/project-display-cache'

// Display/preparation evidence only. Final transaction simulation and send
// guards continue to read their own live evidence. Keys include the protocol,
// chain, project and every SDK argument; failed reads stay failed/retryable.
const PROJECT_RULESET_STALE_MS = 15_000
const PROJECT_CONFIGURATION_STALE_MS = 60_000

export function currentRulesetQuery(client: PublicClient, project: DisplayProject) {
  return {
    queryKey: projectDisplayKey(project, 'currentRuleset'),
    staleTime: PROJECT_RULESET_STALE_MS,
    retry: 1,
    queryFn: () => getCurrentRuleset(client, project),
  }
}

export function upcomingRulesetQuery(client: PublicClient, project: DisplayProject) {
  return {
    queryKey: projectDisplayKey(project, 'upcomingRuleset'),
    staleTime: PROJECT_RULESET_STALE_MS,
    retry: 1,
    queryFn: () => getUpcomingRuleset(client, project),
  }
}

export function allRulesetsQuery(
  client: PublicClient,
  project: DisplayProject & { size: bigint },
) {
  return {
    queryKey: [
      ...projectDisplayKey(project, 'allRulesets'),
      project.size.toString(),
    ] as const,
    staleTime: PROJECT_CONFIGURATION_STALE_MS,
    retry: 1,
    queryFn: () => getAllRulesets(client, project),
  }
}

export function accountingContextsQuery(
  client: PublicClient,
  project: DisplayProject,
) {
  return {
    queryKey: projectDisplayKey(project, 'accountingContexts'),
    staleTime: PROJECT_CONFIGURATION_STALE_MS,
    retry: 1,
    queryFn: () => getAccountingContexts(client, project),
  }
}

/** The project's controller, which changes only by an owner's migration. */
export function controllerQuery(client: PublicClient, project: DisplayProject) {
  return {
    queryKey: projectDisplayKey(project, 'controller'),
    staleTime: PROJECT_CONFIGURATION_STALE_MS,
    retry: 1,
    queryFn: () => {
      const directory = jbV6ContractAddress[JBCoreContracts.JBDirectory][
        project.chainId
      ] as Address | undefined
      if (!directory) throw new Error(`V6 contracts unavailable on ${project.chainId}`)
      return client.readContract({
        address: directory,
        abi: jbDirectoryAbi,
        functionName: 'controllerOf',
        args: [project.projectId],
      })
    },
  }
}

type DisplayResult<T> = { value: T; expiresAt: number }
export type ProjectDisplayReader = Pick<QueryClient, 'fetchQuery'>

/** Keep the expiry of the evidence actually consumed by a composed read.
 * TanStack stores the envelope; observers select the original display value.
 * A parallel refresh cannot grant an older composition a fresh lifetime. */
export function projectDisplayQuery<T>(
  client: QueryClient,
  options: Omit<
    UseQueryOptions<DisplayResult<T>, Error, T>,
    'queryFn' | 'select' | 'staleTime'
  > & {
    queryFn: (reader: ProjectDisplayReader) => Promise<T>
    staleTime?: number
  },
) {
  const { queryFn, staleTime = PROJECT_RULESET_STALE_MS, ...rest } = options
  return {
    ...rest,
    // Older releases persisted the bare result under these prefixes. Version
    // only the composed payload shape; existing prefix invalidation still works.
    queryKey: [...rest.queryKey, 'display-v1'],
    queryFn: async (): Promise<DisplayResult<T>> => {
      let expiresAt = Number.POSITIVE_INFINITY
      const fetchQuery: QueryClient['fetchQuery'] = async (read) => {
        const before = client.getQueryState(read.queryKey)
        const startedAt = Date.now()
        const ttl = typeof read.staleTime === 'number' ? read.staleTime : 0
        // A hit keeps its original timestamp. A new read is conservatively
        // bounded from its start, so delayed processing or another observer's
        // refresh cannot renew the evidence consumed by this composition.
        const consumedAt =
          before &&
          !before.isInvalidated &&
          before.dataUpdatedAt + ttl > startedAt
            ? before.dataUpdatedAt
            : startedAt
        try {
          const value = await client.fetchQuery(read)
          const state = client.getQueryState(read.queryKey)
          expiresAt = Math.min(
            expiresAt,
            state && !state.isInvalidated
              ? Math.min(consumedAt, state.dataUpdatedAt) + ttl
              : 0,
          )
          return value
        } catch (error) {
          expiresAt = 0
          throw error
        }
      }
      const value = await queryFn({ fetchQuery })
      return { value, expiresAt: Math.min(expiresAt, Date.now() + staleTime) }
    },
    select: (result: DisplayResult<T>) => result.value,
    staleTime: (query: {
      state: { data?: DisplayResult<T>; dataUpdatedAt: number }
    }) =>
      Math.max(
        0,
        (query.state.data?.expiresAt ?? 0) - query.state.dataUpdatedAt,
      ),
  }
}

/** Context labels are display-only; raw accounting evidence has its own key. */
export function accountingContextSymbolsQuery(
  client: PublicClient,
  queryClient: QueryClient,
  project: DisplayProject,
) {
  return projectDisplayQuery(queryClient, {
    queryKey: projectDisplayKey(project, 'accountingContextSymbols'),
    staleTime: PROJECT_CONFIGURATION_STALE_MS,
    retry: 0,
    queryFn: async (reader) =>
      Promise.all(
        (await reader.fetchQuery(accountingContextsQuery(client, project))).map(
          async (ctx) => ({
            ...ctx,
            symbol: await tokenSymbol(client, ctx.token, {
              chainId: project.chainId,
            }),
          }),
        ),
      ),
  })
}

/** The header and Owners tab share the same exact-deployment read and cache entry. */
export function projectParticipantsQuery(refs: readonly [number, number][], suckerGroupId: string | null) {
  const refsParam = refs.map(([chainId, projectId]) => `${chainId}:${projectId}`).join(',')
  return {
    queryKey: ['participants', refsParam, suckerGroupId],
    meta: PERSIST,
    staleTime: 60_000,
    retry: 1,
    queryFn: async () => {
      const params = new URLSearchParams({ refs: refsParam })
      if (suckerGroupId) params.set('suckerGroupId', suckerGroupId)
      const response = await fetch(`/api/participants?${params}`)
      if (!response.ok) throw new Error('Holder data unavailable')
      return await response.json() as { items: BsParticipant[]; totalCount: number; groupExtended?: boolean }
    },
  }
}
