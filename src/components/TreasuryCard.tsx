'use client'

import { type JBChainId } from '@bananapus/nana-sdk-core'
import { PayPanel } from '@/components/project/PayPanel'
import { RulesChangeNotice } from '@/components/project/RulesChangeNotice'
import type { QuerySeed } from '@/hooks/useQuerySeeds'

/**
 * The project page's pay card — put funds in. Cashing out lives in the
 * Owners → You card (per-chain, alongside the holder's other actions), so
 * this card is pay-only.
 */
export function TreasuryCard({
  chainId,
  projectId,
  projectName,
  isRevnet,
  chains,
  payDisclosure,
  seeds,
}: {
  chainId: JBChainId
  projectId: number
  projectName: string
  isRevnet: boolean
  /** [chainId, projectId] pairs across the sucker group (chain selector). */
  chains: [number, number][]
  /** The project's payment notice, shown before paying. */
  payDisclosure?: string
  /** The server's first pay card reads, seeded into the browser cache. */
  seeds?: Promise<QuerySeed[]>
}) {
  return (
    <div
      id="project-pay-card"
      className="rounded-xl border-2 border-bluebs-500 bg-white p-6 shadow-[0_4px_20px_-4px_rgba(87,119,235,0.25)] ring-4 ring-bluebs-500/10 max-sm:-mx-4 max-sm:rounded-none max-sm:border-x-0 max-sm:px-4 max-sm:ring-0"
    >
      <RulesChangeNotice chainId={chainId} projectId={projectId} isRevnet={isRevnet} />
      <PayPanel
        chainId={chainId}
        projectId={projectId}
        projectName={projectName}
        isRevnet={isRevnet}
        chains={chains}
        payDisclosure={payDisclosure}
        seeds={seeds}
      />
    </div>
  )
}
