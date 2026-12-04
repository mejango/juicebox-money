'use client'

import type { BsParticipant } from '@/lib/bendystraw'
import { PERSIST } from '@/lib/query-persist'
import { useKeptQuery } from './useKeptQuery'

/** Share one hydration-safe holder read for the verified deployments in the header and Owners tab. */
export function useProjectParticipants(refs: readonly [number, number][], suckerGroupId: string | null, enabled: boolean) {
  const refsParam = refs.map(([chainId, projectId]) => `${chainId}:${projectId}`).join(',')
  return useKeptQuery({
    queryKey: ['participants', refsParam, suckerGroupId],
    meta: PERSIST,
    staleTime: 60_000,
    retry: 1,
    enabled,
    queryFn: async () => {
      const params = new URLSearchParams({ refs: refsParam })
      if (suckerGroupId) params.set('suckerGroupId', suckerGroupId)
      const response = await fetch(`/api/participants?${params}`)
      if (!response.ok) throw new Error('Holder data unavailable')
      return await response.json() as { items: BsParticipant[]; totalCount: number; groupExtended?: boolean }
    },
  })
}
