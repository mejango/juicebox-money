'use client'

import { useState } from 'react'
import { ShareActions } from '@/components/ShareActions'
import { ModalShell } from '@/components/ui/ModalShell'
import { CARD_DESIGN_VERSION } from '@/lib/share-card-version'
import { shopItemHref, shopItemQuery } from '@/lib/shop-item-link'

export function ShopItemShare({ chainId, projectId, hook, tierId, name, price, onClose }: {
  chainId: number; projectId: number; hook: string; tierId: number; name: string; price: string; onClose: () => void
}) {
  const [imageFailed, setImageFailed] = useState(false)
  const href = shopItemHref(chainId, projectId, hook, tierId)
  return (
    <ModalShell title="Share item" onClose={onClose} maxWidth="max-w-xl"
      footer={<ShareActions mode="item" title={name} text={name} url={href} />}>
      {imageFailed ? (
        <div className="rounded-lg border border-smoke-200 bg-bone p-5">
          <p className="wrap-anywhere font-agrandir text-2xl font-medium text-ink">{name}</p>
          <p className="mt-2 text-sm text-smoke-700">{price}</p>
        </div>
      ) : (
        // The same 1200 × 630 image is served to social platforms.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={`/api/project-og/${chainId}/${projectId}?${shopItemQuery(hook, tierId)}&v=${CARD_DESIGN_VERSION}`} width={1200} height={630}
          alt={`${name}, ${price}`} onError={() => setImageFailed(true)}
          className="aspect-[1200/630] w-full rounded-lg border border-smoke-200 bg-bone" />
      )}
    </ModalShell>
  )
}
