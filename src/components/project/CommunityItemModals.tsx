'use client'

import { cidV0ToBytes32, type JBChainId } from '@bananapus/nana-sdk-core'
import { ReviewLineError } from '@bananapus/nana-sdk-core/review'
import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { formatUnits, isAddressEqual, type Address, type PublicClient } from 'viem'
import { useConfig } from 'wagmi'
import { getPublicClient } from 'wagmi/actions'
import { ModalShell } from '@/components/ui/ModalShell'
import { TxProgress } from '@/components/ui/TxProgress'
import { SHOP_721_QUERY_PREFIX } from '@/hooks/useShop721'
import { useWallet } from '@/hooks/useWallet'
import { reviewedCall, useReviewedAction } from '@/hooks/useReviewedAction'
import { COMMUNITY_STATUS_KEY, communityItemsScope, communityOpen, type CommunityStatus } from '@/lib/community-items'
import {
  buildCommunityCriteriaRequest,
  buildPostItemRequest,
  buildPublisherGrantRequest,
  quotePost,
  readCommunityStatus,
  readPostedTierId,
  type PostQuote,
} from '@/lib/community-items-calls'
import { shortError } from '@/lib/errors'
import { exactUnits, formatTokenAmount } from '@/lib/format'
import { jbCenterIpfs } from '@/lib/jbcenter-ipfs'
import { pinItemMedia } from '@/lib/store-items'
import { chainName } from '@/lib/urn'
import { captureWalletContext } from '@/lib/wallet-context'
import { SUPPORTED_CHAINS } from '@/providers/Providers'

type SupportedChainId = (typeof SUPPORTED_CHAINS)[number]['id']
type Pricing = { currency: number; decimals: number; symbol: string }
type ShopRef = { chainId: JBChainId; projectId: number; hook: Address; pricing: Pricing }

function useChainClient(chainId: JBChainId) {
  const config = useConfig()
  return { config, client: () => {
    const client = getPublicClient(config, { chainId: chainId as SupportedChainId }) as PublicClient | undefined
    if (!client) throw new ReviewLineError(`${chainName(chainId)} is unavailable.`)
    return client
  } }
}

function useRefreshShop() {
  const queryClient = useQueryClient()
  return () => Promise.allSettled([
    queryClient.invalidateQueries({ queryKey: SHOP_721_QUERY_PREFIX }),
    queryClient.invalidateQueries({ queryKey: ['shop721Media'] }),
    queryClient.invalidateQueries({ queryKey: [COMMUNITY_STATUS_KEY] }),
  ])
}

const pct = (percent: number) => `${+(percent / 1e7).toFixed(2)}%`
/** Exact ETH value so review breakdown parts always add up to the wei sent. */
const exactEth = (wei: bigint) => `${formatUnits(wei, 18)} ETH`

function postPaymentSummary(quote: PostQuote) {
  const margin = quote.value - quote.price - quote.fee
  const parts = [`first copy ${exactEth(quote.price)}`, `Croptop fee ${exactEth(quote.fee)}`]
  if (margin > 0n) parts.push(`price buffer ${exactEth(margin)}`)
  return `${exactEth(quote.value)} (${parts.join(', ')})`
}

type PostReview = { account: Address; price: bigint; supply: number; share: number; quote: PostQuote }

/** Anyone adds one item, keeps a share of its sales, and buys its first copy. */
export function PostCommunityItemModal({
  shop,
  status,
  preventOverspending,
  onClose,
}: {
  shop: ShopRef
  status: CommunityStatus
  preventOverspending: boolean
  onClose: () => void
}) {
  const { chainId, projectId, hook, pricing } = shop
  const { config, client } = useChainClient(chainId)
  const refresh = useRefreshShop()
  const { isConnected, address, openSignIn } = useWallet()
  const tx = useReviewedAction(chainId)
  const [file, setFile] = useState<File | null>(null)
  const [preview, setPreview] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [price, setPrice] = useState('')
  const minSupply = Math.max(1, status.minimumTotalSupply)
  const maxSupply = status.maximumTotalSupply > 0 ? status.maximumTotalSupply : 0
  const [supply, setSupply] = useState(String(maxSupply > 0 ? Math.max(minSupply, Math.min(10, maxSupply)) : Math.max(10, minSupply)))
  const [share, setShare] = useState('')
  const [review, setReview] = useState<PostReview | null>(null)
  const [checking, setChecking] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  /** Why the last attempt stopped before the wallet; offers Try again. */
  const [failure, setFailure] = useState<string | null>(null)
  // One upload per review: a retry sends what was already pinned.
  const pinned = useRef<`0x${string}` | null>(null)
  const busy = checking || uploading || tx.busy
  const settled = tx.settled
  const maxShare = status.maximumSplitPercent / 1e7

  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview) }, [preview])

  const quote = (value: bigint) => quotePost(client(), { chainId, projectId, hook, price: value, pricing, preventOverspending })

  const handleReview = async () => {
    if (!isConnected || !address) { openSignIn(); return }
    setMessage(null)
    if (!file) { setMessage('Choose a picture.'); return }
    if (!name.trim()) { setMessage('Name the item.'); return }
    let parsed: bigint
    try { parsed = exactUnits(price.trim(), pricing.decimals) } catch { setMessage('Enter a price.'); return }
    if (parsed <= 0n || parsed >= 1n << 104n) { setMessage('Enter a price.'); return }
    if (parsed < status.minimumPrice) { setMessage(`The price must be at least ${formatTokenAmount(status.minimumPrice, pricing.decimals)} ${pricing.symbol}.`); return }
    const count = Number(supply)
    if (!Number.isSafeInteger(count) || count < 1 || count >= 1_000_000_000) { setMessage('Enter how many can be sold.'); return }
    if (count < minSupply) { setMessage(`Supply must be at least ${minSupply}.`); return }
    if (maxSupply > 0 && count > maxSupply) { setMessage(`Supply can be at most ${maxSupply}.`); return }
    const shareValue = share.trim() === '' ? 0 : Number(share)
    if (!(shareValue >= 0 && shareValue <= maxShare)) { setMessage(`Your share can be up to ${pct(status.maximumSplitPercent)}.`); return }
    setChecking(true)
    try {
      const live = await readCommunityStatus(client(), { chainId, projectId, hook })
      if (!communityOpen(live)) throw new Error('This shop no longer takes community items.')
      setReview({ account: address, price: parsed, supply: count, share: shareValue, quote: await quote(parsed) })
      pinned.current = null
    } catch (error) {
      setMessage(shortError(error, 'Could not price this item.'))
    } finally {
      setChecking(false)
    }
  }

  const handleConfirm = async () => {
    if (!review || !address || busy) return
    if (!isAddressEqual(review.account, address)) { setReview(null); setMessage('Your connected account changed. Review again.'); return }
    setMessage(null)
    setFailure(null)
    let request
    setUploading(true)
    try {
      if (!pinned.current) {
        setMessage('Uploading the picture…')
        const media = await pinItemMedia(file!)
        const isImage = media.type.startsWith('image/')
        const metadata = await jbCenterIpfs.pinJson({
          name: name.trim(),
          description: description.trim() || undefined,
          image: isImage ? media.uri : undefined,
          animation_url: isImage ? undefined : media.uri,
          mediaType: media.type || undefined,
          categoryName: 'Community',
        })
        pinned.current = cidV0ToBytes32(metadata.cid)
        setMessage(null)
      }
      if (await readPostedTierId(client(), hook, pinned.current)) {
        throw new Error('This exact item is already in the shop. Change its name or picture.')
      }
      request = buildPostItemRequest({
        chainId, hook, poster: review.account, encodedIpfsUri: pinned.current,
        price: review.price, supply: review.supply, splitPct: review.share, value: review.quote.value,
      })
    } catch (error) {
      setMessage(null)
      setFailure(shortError(error, 'Could not upload the picture.'))
      return
    } finally {
      setUploading(false)
    }
    const result = await tx.run({
      account: review.account,
      calls: [{ ...reviewedCall({ ...request, label: `Add ${name.trim()} and buy the first copy` }), contractName: 'CTPublisher' }],
      title: `Review your item on ${chainName(chainId)}`,
      context: [
        { label: 'Item', value: name.trim(), strong: true },
        { label: 'Price', value: `${formatTokenAmount(review.price, pricing.decimals)} ${pricing.symbol}` },
        { label: 'Supply', value: String(review.supply) },
        { label: 'Your share of sales', value: `${review.share}%` },
        { label: 'You pay', value: postPaymentSummary(review.quote), strong: true },
      ],
      description: 'Your item is added to this shop and its first copy is yours. The project can remove items.',
      assertWriteState: captureWalletContext(config, { account: review.account, chainId }),
      reverify: async () => {
        const live = await readCommunityStatus(client(), { chainId, projectId, hook })
        if (!communityOpen(live)) throw new ReviewLineError('This shop no longer takes community items.')
        const liveMinSupply = Math.max(1, live.minimumTotalSupply)
        if (
          review.price < live.minimumPrice ||
          review.supply < liveMinSupply ||
          (live.maximumTotalSupply > 0 && review.supply > live.maximumTotalSupply) ||
          Math.round(review.share * 1e7) > live.maximumSplitPercent
        ) {
          throw new ReviewLineError('The shop changed its rules for community items. Review again.')
        }
        if (pinned.current && await readPostedTierId(client(), hook, pinned.current)) {
          throw new ReviewLineError('This exact item is already in the shop. Change its name or picture.')
        }
        const liveQuote = await quote(review.price)
        if (preventOverspending ? liveQuote.value !== review.quote.value : liveQuote.price + liveQuote.fee > review.quote.value) {
          throw new ReviewLineError('The ETH price moved. Review again.')
        }
      },
    })
    if (result?.status === 'done') await refresh()
  }

  const field = 'input-well mt-2 min-h-[44px] w-full px-3 text-sm'
  const footer = (
    <div className="flex justify-end gap-2">
      <button type="button" onClick={onClose} disabled={busy} className="btn-secondary min-h-[44px] px-5 text-sm">Cancel</button>
      <button type="button" onClick={() => void handleReview()} disabled={busy} className="btn-primary min-h-[44px] px-5 text-sm">
        {!isConnected ? 'Sign in to continue' : 'Review'}
      </button>
    </div>
  )

  return (
    <ModalShell title="Add an item" subtitle="Set the price and how much you keep of each sale. You must buy the first copy." footer={footer} onClose={onClose} busy={busy} maxWidth="max-w-lg">
      <div className="space-y-5">
        <label className="block">
          <span className="field-label">Picture</span>
          <input type="file" accept="image/*" disabled={busy} className="mt-2 block w-full text-sm"
            onChange={event => {
              const chosen = event.target.files?.[0] ?? null
              setFile(chosen)
              setPreview(chosen ? URL.createObjectURL(chosen) : null)
              setMessage(null)
            }} />
          {/* eslint-disable-next-line @next/next/no-img-element -- a local preview, never optimized */}
          {preview ? <img src={preview} alt="" className="mt-3 max-h-40 max-w-full rounded-lg border border-smoke-300" /> : null}
        </label>
        <label className="block">
          <span className="field-label">Name</span>
          <input value={name} maxLength={80} onChange={event => { setName(event.target.value); setMessage(null) }} disabled={busy} className={field} />
        </label>
        <label className="block">
          <span className="field-label">Description (optional)</span>
          <textarea value={description} maxLength={500} rows={2} onChange={event => setDescription(event.target.value)} disabled={busy} className="input-well mt-2 w-full px-3 py-2 text-sm" />
        </label>
        <div className="grid grid-cols-3 gap-3">
          <label className="block">
            <span className="field-label">Price ({pricing.symbol})</span>
            <input inputMode="decimal" value={price} placeholder={status.minimumPrice > 1n ? formatTokenAmount(status.minimumPrice, pricing.decimals) : '0.01'}
              onChange={event => { setPrice(event.target.value.slice(0, 32)); setMessage(null) }} disabled={busy} className={`${field} tabular-nums`} />
          </label>
          <label className="block">
            <span className="field-label">Supply</span>
            <input type="number" min={1} step={1} value={supply} onChange={event => { setSupply(event.target.value.slice(0, 9)); setMessage(null) }} disabled={busy} className={`${field} tabular-nums`} />
          </label>
          <label className="block">
            <span className="field-label">Your share (%)</span>
            <input inputMode="decimal" value={share} placeholder="0" disabled={busy || maxShare === 0}
              onChange={event => { setShare(event.target.value.slice(0, 6)); setMessage(null) }} className={`${field} tabular-nums`} />
          </label>
        </div>
        <p className="text-xs text-smoke-500">Up to {pct(status.maximumSplitPercent)} of each sale can come back to you.{projectId === 2 ? '' : ' Croptop adds a 5% fee.'}</p>
      </div>
      {message && !review ? <p role="alert" className="mt-4 rounded-lg bg-error-50 px-3.5 py-2.5 text-xs text-error-700">{message}</p> : null}
      {review ? (
        <TxProgress
          receiptPending={tx.receiptPending}
          open
          title={tx.phase === 'done' ? 'Item added' : settled ? 'Item submitted' : 'Add your item'}
          rows={[
            { label: 'Item', value: name.trim(), strong: true },
            { label: 'You pay', value: exactEth(review.quote.value), strong: true },
            ...(tx.hash ? [{ label: 'Transaction', value: tx.hash, mono: true }] : []),
          ]}
          steps={[{ title: 'Add the item and buy its first copy' }]}
          activeIndex={busy ? 0 : -1}
          start={() => void handleConfirm()}
          next={!busy && !settled && (tx.error || failure) ? { label: 'Try again', onClick: () => void handleConfirm() } : null}
          busy={busy}
          complete={settled}
          status={tx.notice ?? message ?? undefined}
          error={tx.error ?? failure}
          onClose={() => {
            if (uploading) return
            if (settled) { onClose(); return }
            setReview(null)
            setMessage(null)
            setFailure(null)
            tx.reset()
          }}
        />
      ) : null}
    </ModalShell>
  )
}

/** The owner opens the community category to everyone, changes its rules, or closes it. */
export function CommunitySettingsModal({
  shop,
  status,
  isRevnet,
  onClose,
}: {
  shop: ShopRef
  status: CommunityStatus
  isRevnet: boolean
  onClose: () => void
}) {
  const { chainId, projectId, hook, pricing } = shop
  const { config, client } = useChainClient(chainId)
  const refresh = useRefreshShop()
  const { isConnected, address, openSignIn } = useWallet()
  const tx = useReviewedAction(chainId)
  const open = communityOpen(status)
  const [minimum, setMinimum] = useState(status.minimumPrice > 0n ? formatUnits(status.minimumPrice, pricing.decimals) : '')
  const [maxShare, setMaxShare] = useState(status.configured ? String(status.maximumSplitPercent / 1e7) : '50')
  const [runPlan, setRunPlan] = useState<{ mode: 'on' | 'off'; steps: { title: string }[] } | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const busy = tx.busy
  const settled = tx.settled
  // Granting the publisher needs the hook owner or a ROOT operator; a revnet's owner contract cannot grant later.
  const grantNeeded = !status.publisherAllowed
  const grantBlocked = grantNeeded && (isRevnet || !address || !status.viewerCanGrant)

  const submit = async (turnOn: boolean) => {
    if (!isConnected || !address) { openSignIn(); return }
    setMessage(null)
    let minimumPrice = 0n
    const shareValue = Number(maxShare)
    if (turnOn) {
      try { minimumPrice = minimum.trim() ? exactUnits(minimum.trim(), pricing.decimals) : 0n } catch { setMessage('Enter a minimum price.'); return }
      if (minimumPrice < 0n) { setMessage('Enter a minimum price.'); return }
      if (!(shareValue >= 0 && shareValue <= 100)) { setMessage('Enter a share between 0 and 100%.'); return }
      if (grantBlocked) {
        setMessage(isRevnet
          ? 'This revnet was launched without community items, so they cannot be turned on.'
          : 'Connect the project owner’s wallet or a root operator to turn this on.')
        return
      }
    }
    try {
      const calls = []
      if (turnOn && grantNeeded) {
        const grant = await buildPublisherGrantRequest(client(), { chainId, owner: status.owner, projectId })
        calls.push({ ...reviewedCall({ ...grant, label: 'Let Croptop add items to this shop' }), contractName: 'JBPermissions' })
      }
      const criteria = buildCommunityCriteriaRequest({
        chainId, hook, open: turnOn,
        minimumPrice: turnOn ? minimumPrice : status.minimumPrice,
        maximumSplitPct: turnOn ? shareValue : status.maximumSplitPercent / 1e7,
        minimumTotalSupply: status.minimumTotalSupply || 1,
        maximumTotalSupply: status.maximumTotalSupply,
      })
      calls.push({ ...reviewedCall({ ...criteria, label: turnOn ? 'Open community items to everyone' : 'Close community items' }, calls.length ? { dependsOnPrior: true } : {}), contractName: 'CTPublisher' })
      setRunPlan({ mode: turnOn ? 'on' : 'off', steps: calls.map(call => ({ title: call.label ?? '' })) })
      const result = await tx.run({
        account: address,
        calls,
        ...(calls.length > 1 ? { scope: communityItemsScope(chainId, projectId), batch: true } : {}),
        title: turnOn ? `Review community items on ${chainName(chainId)}` : `Turn off community items on ${chainName(chainId)}`,
        context: turnOn
          ? [
              { label: 'Who can add items', value: 'Anyone', strong: true },
              { label: 'Minimum price', value: `${formatTokenAmount(minimumPrice, pricing.decimals)} ${pricing.symbol}` },
              { label: 'Most a poster keeps', value: `${shareValue}% of each sale` },
            ]
          : [{ label: 'Who can add items', value: 'No one', strong: true }],
        description: turnOn
          ? 'Anyone can then add an item to this shop by buying its first copy. You can remove items, or turn this off.'
          : 'Items already added stay in the shop until you remove them.',
        assertWriteState: captureWalletContext(config, { account: address, chainId }),
        reverify: async () => {
          const live = await readCommunityStatus(client(), { chainId, projectId, hook, viewer: address })
          if (!isAddressEqual(live.owner, status.owner)) throw new ReviewLineError('The shop changed owners. Review again.')
          if (turnOn && grantNeeded && !live.publisherAllowed && !live.viewerCanGrant) {
            throw new ReviewLineError('This wallet cannot grant Croptop access to the shop.')
          }
        },
      })
      if (result?.status === 'done') await refresh()
    } catch (error) {
      setRunPlan(null)
      setMessage(shortError(error, 'Could not prepare this change.'))
    }
  }

  const field = 'input-well mt-2 min-h-[44px] w-full px-3 text-sm tabular-nums'
  const footer = (
    <div className="flex flex-wrap justify-end gap-2">
      {open ? (
        <button type="button" onClick={() => void submit(false)} disabled={busy} className="btn-secondary min-h-[44px] px-5 text-sm">Turn off</button>
      ) : (
        <button type="button" onClick={onClose} disabled={busy} className="btn-secondary min-h-[44px] px-5 text-sm">Cancel</button>
      )}
      <button type="button" onClick={() => void submit(true)} disabled={busy} className="btn-primary min-h-[44px] px-5 text-sm">
        {!isConnected ? 'Sign in to continue' : open ? 'Save' : 'Turn on'}
      </button>
    </div>
  )

  return (
    <ModalShell title="Community items" subtitle="Let anyone add items to this shop." footer={footer} onClose={onClose} busy={busy} maxWidth="max-w-lg">
      <div className="space-y-5">
        <div className="grid grid-cols-2 gap-3">
          <label className="block">
            <span className="field-label">Minimum price ({pricing.symbol})</span>
            <input inputMode="decimal" value={minimum} placeholder="0" onChange={event => { setMinimum(event.target.value.slice(0, 32)); setMessage(null) }} disabled={busy} className={field} />
          </label>
          <label className="block">
            <span className="field-label">Most a poster keeps (%)</span>
            <input inputMode="decimal" value={maxShare} onChange={event => { setMaxShare(event.target.value.slice(0, 6)); setMessage(null) }} disabled={busy} className={field} />
          </label>
        </div>
        <p className="text-xs text-smoke-500">A minimum price keeps the shop from filling with cheap items.</p>
      </div>
      {message && !runPlan ? <p role="alert" className="mt-4 rounded-lg bg-error-50 px-3.5 py-2.5 text-xs text-error-700">{message}</p> : null}
      {runPlan && (busy || settled || tx.error) ? (
        <TxProgress
          receiptPending={tx.receiptPending}
          open
          title={tx.phase === 'done' ? (runPlan.mode === 'on' ? 'Community items are on' : 'Community items are off') : 'Community items'}
          rows={tx.hash ? [{ label: 'Transaction', value: tx.hash, mono: true }] : []}
          steps={runPlan.steps}
          stepsIntro={tx.isSafe && runPlan.steps.length > 1 ? 'Your wallet will ask for one action: both steps are one Safe proposal.' : undefined}
          activeIndex={busy ? tx.step : -1}
          busy={busy}
          complete={settled}
          status={tx.notice ?? undefined}
          error={tx.error ?? message}
          onClose={() => {
            if (settled) { onClose(); return }
            setRunPlan(null)
            tx.reset()
          }}
        />
      ) : null}
    </ModalShell>
  )
}
