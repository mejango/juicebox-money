'use client'

import { useQuery } from '@tanstack/react-query'
import type { JBChainId } from '@bananapus/nana-sdk-core'
import { usePayPublicClient } from '@/hooks/usePayPublicClient'
import { NFT_AUTHORITY_QUERY, readActiveNftHook } from '@/lib/nft-checkout-authority'
import { recoveringRead } from '@/lib/read-recovery'

/** The collection payments on this chain mint from now (null: none). Read only where a shop is shown. */
export function useActiveNftHook(chainId: JBChainId, projectId: number, isRevnet: boolean, enabled = true) {
  const publicClient = usePayPublicClient(chainId)
  return useQuery({
    queryKey: [NFT_AUTHORITY_QUERY, chainId, projectId, isRevnet],
    enabled: enabled && !!publicClient,
    staleTime: 30_000,
    ...recoveringRead,
    refetchOnWindowFocus: true,
    refetchInterval: query => recoveringRead.refetchInterval(query) || 60_000,
    queryFn: () => readActiveNftHook(publicClient!, { chainId, projectId, isRevnet }),
  })
}
