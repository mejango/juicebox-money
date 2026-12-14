'use client'

import type { JBChainId } from '@bananapus/nana-sdk-core'
import { useState } from 'react'
import { ShareActions } from '@/components/ShareActions'
import { ModalShell } from '@/components/ui/ModalShell'
import { useShop721, useShop721Media } from '@/hooks/useShop721'
import { activityHref, activityQuery } from '@/lib/activity-link'
import { CARD_DESIGN_VERSION } from '@/lib/share-card-version'

/** One feed row's share sheet: the same card crawlers get, then the shop item's share actions. */
export function ActivityShare({
  projectChainId,
  projectId,
  chainId,
  txHash,
  title,
  eventProjectId,
  isRevnet,
  purchasedMints,
  onClose,
}: {
  projectChainId: number
  projectId: number
  chainId: number
  txHash: string
  title: string
  eventProjectId?: number
  isRevnet?: boolean
  purchasedMints?: readonly { hook: string; tierId: number }[]
  onClose: () => void
}) {
  if (purchasedMints?.length && isRevnet !== undefined && eventProjectId !== undefined) {
    return (
      <BoughtActivityShare
        projectChainId={projectChainId}
        projectId={projectId}
        chainId={chainId}
        txHash={txHash}
        eventProjectId={eventProjectId}
        isRevnet={isRevnet}
        purchasedMints={purchasedMints}
        onClose={onClose}
      />
    )
  }
  return <ActivityShareModal projectChainId={projectChainId} projectId={projectId} chainId={chainId} txHash={txHash} title={title} onClose={onClose} />
}

function BoughtActivityShare({
  projectChainId,
  projectId,
  chainId,
  txHash,
  eventProjectId,
  isRevnet,
  purchasedMints,
  onClose,
}: {
  projectChainId: number
  projectId: number
  chainId: number
  txHash: string
  eventProjectId: number
  isRevnet: boolean
  purchasedMints: readonly { hook: string; tierId: number }[]
  onClose: () => void
}) {
  const firstMint = purchasedMints[0]
  const { data: shop } = useShop721(chainId as JBChainId, eventProjectId, isRevnet)
  const { data: media } = useShop721Media(chainId as JBChainId, shop)
  const matchesShop = !!shop && firstMint.hook.toLowerCase() === shop.hook.toLowerCase()
  const tier = matchesShop ? shop.tiers.find(entry => entry.id === firstMint.tierId) : undefined
  const name = (tier ? media?.[firstMint.tierId]?.name || tier.name : undefined) || `Shop item #${firstMint.tierId}`
  const more = purchasedMints.length > 1 ? ` and ${purchasedMints.length - 1} more` : ''
  return (
    <ActivityShareModal
      projectChainId={projectChainId}
      projectId={projectId}
      chainId={chainId}
      txHash={txHash}
      title={`Bought ${name}${more}`}
      onClose={onClose}
    />
  )
}

function ActivityShareModal({
  projectChainId,
  projectId,
  chainId,
  txHash,
  title,
  onClose,
}: {
  projectChainId: number
  projectId: number
  chainId: number
  txHash: string
  title: string
  onClose: () => void
}) {
  const [imageFailed, setImageFailed] = useState(false)
  return (
    <ModalShell title="Share activity" onClose={onClose} maxWidth="max-w-xl"
      footer={<ShareActions mode="item" title={title} text={title} url={activityHref(projectChainId, projectId, chainId, txHash)} />}>
      {imageFailed ? (
        <div className="rounded-lg border border-smoke-200 bg-bone p-5">
          <p className="wrap-anywhere font-agrandir text-2xl font-medium text-ink">{title}</p>
        </div>
      ) : (
        // eslint-disable-next-line @next/next/no-img-element -- the same 1200 × 630 card social platforms get
        <img src={`/api/project-og/${projectChainId}/${projectId}?${activityQuery(chainId, txHash)}&v=${CARD_DESIGN_VERSION}`} width={1200} height={630}
          alt={title} onError={() => setImageFailed(true)}
          className="aspect-[1200/630] w-full rounded-lg border border-smoke-200 bg-bone" />
      )}
    </ModalShell>
  )
}
