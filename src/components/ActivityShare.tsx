'use client'

import { useState } from 'react'
import { ShareActions } from '@/components/ShareActions'
import { ModalShell } from '@/components/ui/ModalShell'
import { activityHref, activityQuery } from '@/lib/activity-link'
import { CARD_DESIGN_VERSION } from '@/lib/share-card-version'

/** One feed row's share sheet: the same card crawlers get, then the shop item's share actions. */
export function ActivityShare({ projectChainId, projectId, chainId, txHash, title, onClose }: {
  projectChainId: number; projectId: number; chainId: number; txHash: string; title: string; onClose: () => void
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
