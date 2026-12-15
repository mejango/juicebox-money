'use client'

import { SHOP_721_QUERY_PREFIX } from '@/hooks/useShop721'

import { type JBChainId } from '@bananapus/nana-sdk-core'
import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Address } from 'viem'
import { ChainPillButton } from '@/components/ui/ChainPillButton'
import { ModalShell } from '@/components/ui/ModalShell'
import { TxProgress } from '@/components/ui/TxProgress'
import { ProjectBatchTransactions, useProjectBatchRun } from './ProjectBatchFeedback'
import { useRelayrDiscard } from '@/components/RelayrDiscard'
import { ProjectBatchStartOver } from '@/components/StartOver'
import { StoreEditor, itemOk, newDraftItem, type DraftItem, type StoreCategory } from '@/components/create/StoreEditor'
import { useWallet } from '@/hooks/useWallet'
import { shortError } from '@/lib/errors'
import { pinStoreItemDrafts, type PinnedStoreItemDraft } from '@/lib/store-items'
import { byChainOrder } from '@/lib/chainDisplay'
import { COMMUNITY_CATEGORY } from '@/lib/community-items'
import { chainName } from '@/lib/urn'
import { loadProjectBatch, projectBatchScope, type ProjectBatch } from '@/lib/project-batch'
import { clientFor } from '@/lib/authority'
import { splitHookProblem } from '@/lib/split-hook-check'
import { buildShopAddCalls, shopAddReviewRows, distinctShopTargets, pendingShopBatch, readShopSnapshot, reverifyShopCall, type ShopCallContext, type ShopSnapshot, type ShopWriteTarget } from '@/lib/shop-batch'

export type { ShopWriteTarget } from '@/lib/shop-batch'

type Review = { account: Address; items: DraftItem[]; categories: StoreCategory[]; chainIds: JBChainId[]; snapshots: ShopSnapshot[]; rows: ReturnType<typeof shopAddReviewRows> }

export function AddShopItemsModal({ targets, activePricing, existingCategories, isRevnet, permitted, onClose }: {
  targets: ShopWriteTarget[]
  /** Whether the signed-in wallet can add items; undefined while that is being checked. */
  permitted?: boolean
  activePricing: { currency: number; decimals: number; symbol: string }
  existingCategories: StoreCategory[]
  isRevnet: boolean
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const { isConnected, address, openSignIn } = useWallet()
  // Leaving ends the batch's wait for a Safe to execute a call; the call stays submitted.
  const compatibleTargets = useMemo(() => targets.filter(target => target.hook && target.pricing && !target.error && target.pricing.currency === activePricing.currency), [targets, activePricing.currency])
  const [selected, setSelected] = useState<JBChainId[]>(() => compatibleTargets.map(target => target.chainId))
  const [items, setItems] = useState<DraftItem[]>(() => [newDraftItem()])
  const [categories, setCategories] = useState<StoreCategory[]>(() => existingCategories.filter(category => category.id !== 0))
  const [freshReview, setReview] = useState<Review | null>(null)
  const batchRun = useProjectBatchRun()
  const [batch, setBatch] = useState<ProjectBatch | null>(null)
  const [phase, setPhase] = useState<'form' | 'checking' | 'review' | 'pinning' | 'writing' | 'failed' | 'done'>('form')
  const [message, setMessage] = useState<string | null>(null)
  // Discard abandons the saved batch, so the items are reviewed again from live state (ruling R114 (f)).
  const startOver = () => { setMessage(null); setBatch(null); setReview(null); setPhase('form') }
  const discard = useRelayrDiscard(() => setMessage(null), startOver)
  const pinnedRef = useRef<PinnedStoreItemDraft[] | null>(null)
  const busy = phase === 'checking' || phase === 'pinning' || phase === 'writing'
  const hasSubmittedTransactions = !!batch
  const savedContext = batch?.calls[0]?.context as ShopCallContext | undefined
  const review = freshReview ?? (batch && savedContext ? { account: batch.account, items: savedContext.items, chainIds: batch.calls.map(call => call.chainId) } : null)
  const statuses = Object.fromEntries((batch?.calls ?? []).map(call => [call.chainId, { phase: batch!.completedIds.includes(call.id) ? 'done' : 'pending', error: undefined }]))

  useEffect(() => {
    if (freshReview || batch || busy) return
    try { const saved = pendingShopBatch('shop-add-items', targets); if (saved) setBatch(saved) }
    catch (error) { setMessage(shortError(error, 'Could not read the saved shop update.')) }
  }, [targets, freshReview, batch, busy])

  const close = useCallback(() => {
    if (busy) return
    for (const item of items) if (item.mediaPreview) URL.revokeObjectURL(item.mediaPreview)
    onClose()
  }, [busy, items, onClose])

  const toggleChain = (id: JBChainId) => {
    if (busy || review) return
    setSelected(current => current.includes(id) ? current.filter(chain => chain !== id) : [...current, id].sort(byChainOrder))
    setMessage(null)
  }
  const handleReview = async () => {
    if (!isConnected || !address) { openSignIn(); return }
    if (busy || batch) return
    setMessage(null)
    if (!selected.length) { setMessage('Select at least one chain.'); return }
    if (!items.length) { setMessage('Add at least one item.'); return }
    const invalid = items.findIndex(item => !itemOk(item, selected))
    if (invalid >= 0) { setMessage(`Finish the required fields for item ${invalid + 1}.`); return }
    setPhase('checking')
    try {
      const chosen = distinctShopTargets(compatibleTargets.filter(target => selected.includes(target.chainId)))
      if (chosen.length !== selected.length) throw new Error('The selected shops changed. Select the chains again.')
      const pending = pendingShopBatch('shop-add-items', chosen)
      if (pending) { setBatch(pending); setPhase('review'); return }
      const snapshots = await Promise.all(chosen.map(target => readShopSnapshot(target, address, isRevnet, 'shop-add-items')))
      const frozenItems = items.map(cloneDraftItem)
      const hookProblem = await splitHookProblem(frozenItems.flatMap(item => item.splits), chosen.map(target => target.chainId), id => clientFor(id as Parameters<typeof clientFor>[0]))
      if (hookProblem) throw new Error(hookProblem)
      // Validate exact per-chain prices, supplies and recipient mappings before uploading.
      const rows = buildShopAddCalls(snapshots, address, frozenItems.map(draft => ({ draft, encodedIpfsUri: `0x${'1'.repeat(64)}` }))).flatMap(shopAddReviewRows)
      // A fresh review never sends an earlier review's uploads.
      pinnedRef.current = null
      setReview({ account: address, rows, items: frozenItems, categories: categories.map(category => ({ ...category })), chainIds: chosen.map(target => target.chainId), snapshots })
      setPhase('review')
    } catch (error) { setMessage(shortError(error, 'Could not review the items.')); setPhase('form') }
  }
  const handleConfirm = async () => {
    if ((!freshReview && !batch) || !address || busy) return
    const expectedAccount = batch?.account ?? freshReview!.account
    if (expectedAccount.toLowerCase() !== address.toLowerCase()) { setMessage('Reconnect the wallet that reviewed this shop update.'); return }
    let scope = batch?.scope
    setMessage(null)
    discard.capture(null)
    try {
      let calls
      if (!batch) {
        setPhase('checking')
        const frozen = freshReview!
        const probe = buildShopAddCalls(frozen.snapshots, address, frozen.items.map(draft => ({ draft, encodedIpfsUri: `0x${'1'.repeat(64)}` })))
        await Promise.all(probe.map(call => reverifyShopCall(call, address)))
        if (!pinnedRef.current) { setPhase('pinning'); pinnedRef.current = await pinStoreItemDrafts(frozen.items, frozen.categories, setMessage) }
        calls = buildShopAddCalls(frozen.snapshots, address, pinnedRef.current)
        scope = projectBatchScope('shop-add-items', calls[0].chainId, calls[0].projectId)
      }
      setPhase('writing')
      const result = await batchRun.run({ scope: scope!, action: 'shop-add-items', account: address, calls: batch?.calls ?? calls, expectedBatchId: batch?.id, title: 'Add shop items', reverify: call => reverifyShopCall(call, address, true), onProgress: progress => { setMessage(progress.message); const saved = loadProjectBatch(scope!); if (saved) setBatch(saved) } })
      setBatch(result)
      await Promise.allSettled([queryClient.invalidateQueries({ queryKey: SHOP_721_QUERY_PREFIX }), queryClient.invalidateQueries({ queryKey: ['shop721Media'] })])
      setPhase(result.status === 'complete' ? 'done' : 'failed')
      setMessage(result.status === 'complete' ? 'Items added on every reviewed chain.' : 'This update is saved. Continue to check its original transactions and any unfinished chains.')
    } catch (error) {
      let detail = shortError(error, 'Could not add the items.')
      try { if (scope) setBatch(loadProjectBatch(scope)) }
      catch (recoveryError) { detail = shortError(recoveryError, detail) }
      setMessage(detail); setPhase('failed')
      discard.capture(error)
    }
  }
  const backToForm = () => {
    if (busy || batch) { close(); return }
    setReview(null); pinnedRef.current = null; setMessage(null); setPhase('form')
  }

  const footer = (
    <div className="flex flex-wrap items-center justify-end gap-2">
      <button
        type="button"
        onClick={close}
        disabled={busy}
        className="btn-secondary min-h-[44px] px-5 text-sm"
      >
        Cancel
      </button>
      <button
        type="button"
        onClick={() => void handleReview()}
        disabled={busy || !!review || (isConnected && permitted === false)}
        className="btn-primary min-h-[44px] px-5 text-sm"
      >
        {!isConnected ? 'Sign in to continue' : 'Add items for sale'}
      </button>
    </div>
  )

  return (
    <ModalShell
      title="Add items for sale"
      footer={footer}
      onClose={close}
      busy={busy}
    >
      {!isConnected ? (
        <div className="callout callout-info text-xs">
          Sign in with the shop owner or an authorized operator to add items.
        </div>
      ) : permitted === false ? (
        <div className="callout callout-warning text-xs">
          Only the shop owner or an operator it authorized can add items. This wallet can&apos;t.
        </div>
      ) : null}

      {/* StoreEditor's phone margin cancels a 16px page gutter; the modal body's is 20px. */}
      <div className="max-sm:[&>div>.rounded-xl]:-mx-5 max-sm:[&>div>.rounded-xl]:px-5">
        <StoreEditor
          items={items}
          onChange={next => {
            setItems(next)
            setMessage(null)
          }}
          currencyLabel={activePricing.symbol}
          priceDecimals={activePricing.decimals}
          disabled={busy || !!review}
          categories={categories}
          existingCategoryIds={existingCategories.map(category => category.id)}
          onAddCategory={name => {
            const next =
              categories.reduce(
                (largest, category) => Math.max(largest, category.id),
                0,
              ) + 1
            // Category 100 is reserved for community items across every client.
            const id = next === COMMUNITY_CATEGORY ? next + 1 : next
            setCategories(current => [
              ...current,
              { id, name: name.slice(0, 40) },
            ])
            return id
          }}
          chainIds={selected}
          isRevnet={isRevnet}
        />
      </div>

      <div className="mt-6 border-t border-smoke-200 pt-5 pb-5">
        <span className="field-label">Add on</span>
        <div
          role="group"
          aria-label="Chains to add items on"
          className="mt-2.5 flex min-w-0 flex-wrap gap-2"
        >
          {compatibleTargets.map(target => {
            const checked = selected.includes(target.chainId)
            return (
              <ChainPillButton
                key={target.chainId}
                chainId={target.chainId}
                selected={checked}
                ariaLabel={`${checked ? 'Remove' : 'Add'} ${chainName(target.chainId)}`}
                onClick={() => toggleChain(target.chainId)}
                disabled={busy || !!review}
                size="lg"
              >
                <span>{chainName(target.chainId)}</span>
              </ChainPillButton>
            )
          })}
        </div>
        {targets.some(target => target.error) ? (
          <p className="mt-2 text-xs text-smoke-700">
            Couldn&rsquo;t read the shop on{' '}
            {targets.filter(target => target.error).map(target => chainName(target.chainId)).join(', ')}. Reload to add there.
          </p>
        ) : null}
      </div>

      {message && !review ? (
        <p
          className={`mt-4 rounded-lg px-3.5 py-2.5 text-xs leading-relaxed ${
            phase === 'failed' || phase === 'form'
              ? 'border border-red-300 bg-red-50 text-red-700'
              : 'bg-bluebs-25 text-bluebs-700'
          }`}
          role={phase === 'failed' || phase === 'form' ? 'alert' : 'status'}
        >
          {message}
        </p>
      ) : null}

      {review || phase === 'checking' ? (
        <TxProgress {...batchRun.txProgress}
          open
          preparing={!review}
          title={phase === 'done' ? 'Items added' : 'Confirm items'}
          rows={
            review
              ? [
                  { label: 'Items', value: String(review.items.length) },
                  ...((batch?.calls.map(call => (call.context as ShopCallContext).snapshot) ?? freshReview?.snapshots) ?? []).map(snapshot => ({ label: `${chainName(snapshot.target.chainId)}, project #${snapshot.target.projectId}`, value: `Next item ID at review: ${BigInt(snapshot.maxTierId ?? '0') + 1n}; ${snapshot.target.pricing.decimals} price decimals` })),
                  ...(batch?.calls.flatMap(shopAddReviewRows) ?? freshReview?.rows ?? []),
                  {
                    label: 'On',
                    value: review.chainIds.map(chainId => chainName(chainId)).join(', '),
                  },
                ]
              : []
          }
          steps={(review?.chainIds ?? []).map(chainId => {
            const status = statuses[chainId]
            return {
              key: String(chainId),
              title: `Add items on ${chainName(chainId)}`,
              ...(status?.phase === 'done' ? { state: 'complete' as const, status: 'Confirmed' } : {}),
              detail:
                status?.phase === 'uncertain'
                  ? 'Submitted — status unknown'
                  : status?.phase === 'failed'
                    ? status.error
                    : undefined,
            }
          })}
          activeIndex={
            !review || phase === 'review'
              ? -1
              : review.chainIds.filter(
                  chainId => statuses[chainId]?.phase === 'done',
                ).length
          }
          status={
            !review
              ? 'Checking your permissions on the selected chains…'
              : phase === 'failed'
                ? undefined
                : message
          }
          error={phase === 'failed' && !discard.active ? message : undefined}
          busy={busy}
          complete={phase === 'done'}
          cancelLabel={hasSubmittedTransactions ? 'Close' : 'Cancel'}
          onClose={
            phase === 'done' || hasSubmittedTransactions ? close : backToForm
          }
          start={() => void handleConfirm()}
          next={phase === 'failed' ? { label: 'Resume', onClick: () => void handleConfirm(), disabled: discard.active } : null}
        >
          <ProjectBatchTransactions active={!!batchRun.progress} batch={batch} />
        {discard.element}
        <ProjectBatchStartOver batch={batch} hidden={busy || discard.active} onDone={startOver} />
        </TxProgress>
      ) : null}
    </ModalShell>
  )
}

function cloneDraftItem(item: DraftItem): DraftItem {
  return {
    ...item,
    perChainSupply: { ...item.perChainSupply },
    splits: item.splits.map(split => ({
      ...split,
      perChain: { ...split.perChain },
      perChainBeneficiary: { ...split.perChainBeneficiary },
      perChainAmount: { ...split.perChainAmount },
    })),
  }
}
