'use client'

import type { JBChainId } from '@bananapus/nana-sdk-core'
import { Skeleton } from '@/components/ui/Skeleton'
import { useProjectNftProtocol } from '@/hooks/useProjectNftProtocol'

/** Native flavor follows the same verified SDK identity used by payment guards. */
export function ProjectFlavor({ chainId, projectId, isRevnet }: { chainId: JBChainId; projectId: number; isRevnet: boolean }) {
  const identity = useProjectNftProtocol(chainId, projectId, isRevnet)
  if (isRevnet) return <>Revnet</>
  if (identity.isSuccess) return <>{identity.data?.protocol === 'defifa' ? 'Defifa' : 'Custom'}</>
  if (identity.isError) return <button type="button" className="underline" onClick={() => void identity.refetch()}>Unavailable. Try again</button>
  return <Skeleton as="span" role="status" aria-label="Loading flavor" className="inline-block h-3 w-14 rounded align-middle" />
}
