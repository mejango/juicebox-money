'use client'

import type { JBChainId } from '@bananapus/nana-sdk-core'
import { useQuery } from '@tanstack/react-query'
import dynamic from 'next/dynamic'
import { useCallback, useState, type ReactNode } from 'react'
import type { Address, PublicClient } from 'viem'
import { usePublicClient } from 'wagmi'
import { COMMUNITY_STATUS_KEY, communityOpen, communitySwitchable } from '@/lib/community-items'
import { addCommunityItemHash, replaceProjectTabHash, useTabHashAction } from './Tabs'

const PostCommunityItemModal = dynamic(() => import('./CommunityItemModals').then(module => module.PostCommunityItemModal), { ssr: false })
const CommunitySettingsModal = dynamic(() => import('./CommunityItemModals').then(module => module.CommunitySettingsModal), { ssr: false })

const linkClass = 'text-sm font-medium text-bluebs-600 underline decoration-bluebs-300 underline-offset-4 hover:text-bluebs-700'

/** Items anyone added, apart from the shop's own, with the way to add one and the owner's switch. */
export function CommunityShopSection<T extends { id: number }>({
  chainId,
  projectId,
  isRevnet,
  canPost,
  chains,
  shop,
  tiers,
  viewer,
  renderTier,
}: {
  chainId: JBChainId
  projectId: number
  isRevnet: boolean
  /** True only when payments on this chain currently mint from this collection. */
  canPost: boolean
  /** Verified linked deployments [chainId, projectId] for multichain posting. */
  chains?: [number, number][]
  shop: { hook: Address; pricing: { currency: number; decimals: number; symbol: string }; preventOverspending: boolean }
  tiers: readonly T[]
  /** The account the tab is shown for; its own authority decides the owner's switch. */
  viewer: Address | undefined
  renderTier: (tier: T, index: number) => ReactNode
}) {
  const publicClient = usePublicClient({ chainId }) as PublicClient | undefined
  const { data: status } = useQuery({
    queryKey: [COMMUNITY_STATUS_KEY, chainId, shop.hook, viewer],
    enabled: !!publicClient,
    staleTime: 60_000,
    // The reads load with the Shop tab, not the page.
    queryFn: async () => (await import('@/lib/community-items-calls')).readCommunityStatus(publicClient!, { chainId, projectId, hook: shop.hook, viewer }),
  })
  const [dialog, setDialog] = useState<'post' | 'settings' | null>(null)
  useTabHashAction(addCommunityItemHash, useCallback(() => {
    // The request is spent: a reload or Back shouldn't open the dialog again.
    replaceProjectTabHash('#shop')
    setDialog('post')
  }, []))
  const open = communityOpen(status)
  const postable = open && canPost
  // A revnet's publisher grant is set at launch; without it, only an owner or ROOT operator on a plain project can turn it on.
  const switchable = communitySwitchable(status, isRevnet)
  if (!tiers.length && !postable && !switchable) return null
  const ref = { chainId, projectId, hook: shop.hook, pricing: shop.pricing }

  return (
    <section aria-label="Community items" className="space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-5 gap-y-2">
        <h2 className="font-agrandir text-xl font-medium">Community added</h2>
        <div className="flex gap-x-5">
          {postable ? <button type="button" onClick={() => setDialog('post')} className={linkClass}>+ Add an item</button> : null}
          {switchable ? <button type="button" onClick={() => setDialog('settings')} className={linkClass}>{open ? 'Settings' : 'Turn on'}</button> : null}
        </div>
      </div>
      {tiers.length ? (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">{tiers.map(renderTier)}</div>
      ) : (
        <p className="text-sm text-smoke-700">{postable ? 'Anyone can add an item here.' : 'Let anyone add items to this shop.'}</p>
      )}
      {dialog === 'post' && status && postable ? (
        <PostCommunityItemModal shop={ref} status={status} preventOverspending={shop.preventOverspending} isRevnet={isRevnet} chains={chains} onClose={() => setDialog(null)} />
      ) : null}
      {dialog === 'settings' && status ? (
        <CommunitySettingsModal shop={ref} status={status} isRevnet={isRevnet} chains={chains} onClose={() => setDialog(null)} />
      ) : null}
    </section>
  )
}
