'use client'

import { useState } from 'react'
import { ShareButton } from '@/components/ShareButton'
import { ModalShell } from '@/components/ui/ModalShell'
import { shopItemHref, shopItemQuery } from '@/lib/shop-item-link'

export function ShopItemShare({ chainId, projectId, hook, tierId, name, price, onClose }: {
  chainId: number; projectId: number; hook: string; tierId: number; name: string; price: string; onClose: () => void
}) {
  const [imageFailed, setImageFailed] = useState(false)
  const href = shopItemHref(chainId, projectId, hook, tierId)
  return (
    <ModalShell title="Share item" onClose={onClose} maxWidth="max-w-xl"
      footer={<div className="flex flex-wrap items-center gap-2"><ShareButton label="Share…" copyLink title={name} text={name} url={href} className="btn-primary min-h-11 px-5" /></div>}>
      {imageFailed ? (
        <div className="rounded-lg border border-smoke-200 bg-bone p-5">
          <p className="wrap-anywhere font-agrandir text-2xl font-medium text-ink">{name}</p>
          <p className="mt-2 text-sm text-smoke-700">{price}</p>
        </div>
      ) : (
        // The same 1200 × 630 image is served to social platforms.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={`/api/project-og/${chainId}/${projectId}?${shopItemQuery(hook, tierId)}`} width={1200} height={630}
          alt={`${name}, ${price}`} onError={() => setImageFailed(true)}
          className="aspect-[1200/630] w-full rounded-lg border border-smoke-200 bg-bone" />
      )}
    </ModalShell>
  )
}
