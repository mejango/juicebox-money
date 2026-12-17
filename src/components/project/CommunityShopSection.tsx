'use client'

import type { JBChainId } from '@bananapus/nana-sdk-core'
import { useQuery } from '@tanstack/react-query'
import dynamic from 'next/dynamic'
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import type { Address } from 'viem'
import { usePayPublicClient } from '@/hooks/usePayPublicClient'
import { COMMUNITY_STATUS_KEY, communityOpen, communitySwitchable } from '@/lib/community-items'
import { addCommunityItemHash, replaceProjectTabHash, useTabHashAction } from './Tabs'

const PostCommunityItemModal = dynamic(() => import('./CommunityItemModals').then(module => module.PostCommunityItemModal), { ssr: false })
const CommunitySettingsModal = dynamic(() => import('./CommunityItemModals').then(module => module.CommunitySettingsModal), { ssr: false })

const linkClass = 'text-sm font-medium text-bluebs-600 underline decoration-bluebs-300 underline-offset-4 hover:text-bluebs-700'

type CommunityShop = { hook: Address; pricing: { currency: number; decimals: number; symbol: string }; preventOverspending: boolean }

/** The collection's community status for `viewer`; one cached read shared by every surface that shows it. */
function useCommunityStatus(chainId: JBChainId, projectId: number, hook: Address, viewer: Address | undefined) {
  // The priority lane: posting waits on these two requests, not on the page's queue of other reads.
  const publicClient = usePayPublicClient(chainId)
  return useQuery({
    queryKey: [COMMUNITY_STATUS_KEY, chainId, hook, viewer],
    enabled: !!publicClient,
    staleTime: 60_000,
    // Whether posting is open doesn't depend on the viewer: keep showing it while another wallet's read runs,
    // but never lend that wallet the last one's permissions.
    placeholderData: (previous, previousQuery) =>
      previous && previousQuery?.queryKey[1] === chainId && previousQuery.queryKey[2] === hook
        ? { ...previous, viewerCanConfigure: false, viewerCanGrant: false }
        : undefined,
    queryFn: async () => (await import('@/lib/community-items-calls')).readCommunityStatus(publicClient!, { chainId, projectId, hook, viewer }),
  }).data
}

/** "+ Add an item" and its dialog, opened in place wherever the community row shows. */
export function AddCommunityItemButton({
  chainId,
  projectId,
  isRevnet,
  canPost,
  chains,
  shop,
  viewer,
  className = linkClass,
  requested = false,
  onRequestHandled,
}: {
  chainId: JBChainId
  projectId: number
  isRevnet: boolean
  /** True only when payments on this chain currently mint from this collection. */
  canPost: boolean
  /** Verified linked deployments [chainId, projectId] for multichain posting. */
  chains?: [number, number][]
  shop: CommunityShop
  viewer: Address | undefined
  className?: string
  /** Open the dialog as soon as posting is confirmed (the Shop tab's #shop/add-item link). */
  requested?: boolean
  /** Called once a request has opened the dialog, so it can't open it again. */
  onRequestHandled?: () => void
}) {
  const status = useCommunityStatus(chainId, projectId, shop.hook, viewer)
  const [open, setOpen] = useState(false)
  const postable = !!status && communityOpen(status) && canPost
  useEffect(() => {
    if (!requested || !postable) return
    setOpen(true)
    onRequestHandled?.()
  }, [requested, postable, onRequestHandled])
  if (!status || !postable) return null
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={className}>+ Add an item</button>
      {open ? (
        <PostCommunityItemModal
          shop={{ chainId, projectId, hook: shop.hook, pricing: shop.pricing }}
          status={status}
          preventOverspending={shop.preventOverspending}
          isRevnet={isRevnet}
          chains={chains}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  )
}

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
  shop: CommunityShop
  tiers: readonly T[]
  /** The account the tab is shown for; its own authority decides the owner's switch. */
  viewer: Address | undefined
  renderTier: (tier: T, index: number) => ReactNode
}) {
  const status = useCommunityStatus(chainId, projectId, shop.hook, viewer)
  const [settings, setSettings] = useState(false)
  const [postRequested, setPostRequested] = useState(false)
  useTabHashAction(addCommunityItemHash, useCallback(() => {
    // The request is spent: a reload or Back shouldn't open the dialog again.
    replaceProjectTabHash('#shop')
    setPostRequested(true)
  }, []))
  const clearPostRequest = useCallback(() => setPostRequested(false), [])
  const open = communityOpen(status)
  const postable = open && canPost
  // A revnet's publisher grant is set at launch; without it, only an owner or ROOT operator on a plain project can turn it on.
  const switchable = communitySwitchable(status, isRevnet)
  if (!tiers.length && !postable && !switchable) return null

  return (
    <section aria-label="Community items" className="space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-5 gap-y-2">
        <h2 className="font-agrandir text-xl font-medium">Community items</h2>
        <div className="flex gap-x-5">
          <AddCommunityItemButton chainId={chainId} projectId={projectId} isRevnet={isRevnet} canPost={canPost} chains={chains} shop={shop} viewer={viewer} requested={postRequested} onRequestHandled={clearPostRequest} />
          {switchable ? <button type="button" onClick={() => setSettings(true)} className={linkClass}>{open ? 'Settings' : 'Turn on'}</button> : null}
        </div>
      </div>
      {tiers.length ? (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">{tiers.map(renderTier)}</div>
      ) : (
        <p className="text-sm text-smoke-700">{postable ? 'Anyone can add an item here.' : 'Let anyone add items to this shop.'}</p>
      )}
      {settings && status && switchable ? (
        <CommunitySettingsModal shop={{ chainId, projectId, hook: shop.hook, pricing: shop.pricing }} status={status} isRevnet={isRevnet} chains={chains} onClose={() => setSettings(false)} />
      ) : null}
    </section>
  )
}
