'use client'

import { cidV0ToBytes32, type JBChainId } from '@bananapus/nana-sdk-core'
import { ReviewLineError } from '@bananapus/nana-sdk-core/review'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react'
import { encodeFunctionData, formatUnits, isAddressEqual, type Address, type Hex, type PublicClient } from 'viem'
import { useConfig } from 'wagmi'
import { getPublicClient } from 'wagmi/actions'
import { SplitsEditor, newDraftSplit, shopSplitOk, type DraftSplit } from '@/components/create/SplitsEditor'
import { CheckMark } from '@/components/create/ui'
import { useRelayrDiscard } from '@/components/RelayrDiscard'
import { ProjectBatchStartOver } from '@/components/StartOver'
import { ChainPillButton } from '@/components/ui/ChainPillButton'
import { ModalShell } from '@/components/ui/ModalShell'
import { TxProgress } from '@/components/ui/TxProgress'
import { ProjectBatchTransactions, useProjectBatchRun } from '@/components/project/ProjectBatchFeedback'
import { SHOP_721_QUERY_PREFIX } from '@/hooks/useShop721'
import { useWallet } from '@/hooks/useWallet'
import { reviewedCall, useReviewedAction } from '@/hooks/useReviewedAction'
import { byChainOrder } from '@/lib/chainDisplay'
import {
  COMMUNITY_STATUS_KEY,
  communityItemsScope,
  communityOpen,
  type CommunityStatus,
} from '@/lib/community-items'
import {
  COMMUNITY_SPLIT_LOCK,
  buildCommunityCriteriaRequest,
  buildPostItemRequest,
  buildPublisherGrantRequest,
  combineCommunityRules,
  estimatePostForwardGas,
  quotePost,
  readCommunityStatus,
  readPostedTierId,
  readPublisherPermissionBitmap,
  resolveCommunityPostChains,
  resolveCommunitySettingsChains,
  splitProjectTerminalProblem,
  type CommunityPostChainUnavailable,
  type CommunityPostSplit,
  type CommunityPostTarget,
  type CommunitySettingsChainUnavailable,
  type CommunitySettingsTarget,
  type PostQuote,
} from '@/lib/community-items-calls'
import { shortError } from '@/lib/errors'
import { exactUnits, formatTokenAmount, truncateAddress } from '@/lib/format'
import { jbCenterIpfs } from '@/lib/jbcenter-ipfs'
import { splitShares } from '@/lib/launch'
import { readActiveNftHook } from '@/lib/nft-checkout-authority'
import { loadProjectBatch, projectBatchScope, type ProjectBatch, type ProjectBatchCall } from '@/lib/project-batch'
import { isSafeConnection } from '@/lib/safe-connector'
import { splitHookProblem } from '@/lib/split-hook-check'
import { draftSplitRecipient } from '@/lib/split-recipient'
import { SHOP_ITEM_DESCRIPTION_MAX, SHOP_ITEM_NAME_MAX } from '@bananapus/nana-sdk-core/v6'
import { SHOP_MEDIA_ACCEPT, mediaEmoji, mediaProblem, pinItemMedia } from '@/lib/store-items'
import { TIER_UNLIMITED_SUPPLY } from '@/lib/tier-metadata'
import { chainName } from '@/lib/urn'
import { SAFE_ONE_PROPOSAL_INTRO } from '@/lib/tx-lines'
import { captureWalletContext } from '@/lib/wallet-context'
import { SUPPORTED_CHAINS, wagmiConfig } from '@/providers/Providers'

type SupportedChainId = (typeof SUPPORTED_CHAINS)[number]['id']
type Pricing = { currency: number; decimals: number; symbol: string }
type ShopRef = { chainId: JBChainId; projectId: number; hook: Address; pricing: Pricing }

function useRefreshShop() {
  const queryClient = useQueryClient()
  return () => Promise.allSettled([
    queryClient.invalidateQueries({ queryKey: SHOP_721_QUERY_PREFIX }),
    queryClient.invalidateQueries({ queryKey: ['shop721Media'] }),
    queryClient.invalidateQueries({ queryKey: [COMMUNITY_STATUS_KEY] }),
  ])
}

const pct = (percent: number) => `${+(percent / 1e7).toFixed(6)}%`
/** Exact ETH value so review breakdown parts always add up to the wei sent. */
const exactEth = (wei: bigint) => `${formatUnits(wei, 18)} ETH`

function postPaymentSummary(quote: PostQuote) {
  const margin = quote.value - quote.price - quote.fee
  const parts = [`first copy ${exactEth(quote.price)}`, `Croptop fee ${exactEth(quote.fee)}`]
  if (margin > 0n) parts.push(`price buffer ${exactEth(margin)}`)
  return `${exactEth(quote.value)} (${parts.join(', ')})`
}

/** What each chain's first copy costs; the same cost on every chain reads as one row. */
function firstCopyRows(entries: { chainId: number; quote: PostQuote }[]) {
  if (entries.length > 1 && new Set(entries.map(entry => postPaymentSummary(entry.quote))).size === 1) {
    return [{ label: 'First copy on each chain', value: postPaymentSummary(entries[0].quote) }]
  }
  return entries.map(entry => ({ label: `${chainName(entry.chainId)} first copy`, value: postPaymentSummary(entry.quote) }))
}

function isDraftSplitEmpty(row: DraftSplit) {
  return (
    !row.value.trim() &&
    !row.recipient.trim() &&
    !row.projectId.trim() &&
    !row.beneficiary.trim() &&
    !row.hookAddress.trim() &&
    !Object.values(row.perChain).some(v => v.trim()) &&
    !Object.values(row.perChainBeneficiary).some(v => v.trim())
  )
}

function describeEncodedSplit(split: CommunityPostSplit, splitPercent: number): string {
  const effectiveUnits = Math.round((splitPercent * split.percent) / 1e9)
  const share = pct(effectiveUnits)
  if (split.hook.toLowerCase() !== '0x0000000000000000000000000000000000000000') {
    return `${share} to hook ${truncateAddress(split.hook)}`
  }
  if (split.projectId > 0n) {
    return `${share} to project #${split.projectId}${split.preferAddToBalance ? ' (add to balance)' : ''}`
  }
  return `${share} to ${truncateAddress(split.beneficiary)}`
}

function summarizeEncodedSplits(
  entries: readonly { target: CommunityPostTarget; splits: readonly CommunityPostSplit[] }[],
  splitPercent: number,
): string {
  if (!entries.length || splitPercent <= 0) return 'None'
  const first = entries[0].splits
  if (!first.length) return 'None'
  const pctText = pct(splitPercent)
  if (first.length > 2) return `${pctText} across ${first.length} recipients`
  const serialize = (list: readonly CommunityPostSplit[]) =>
    list.map(s => `${s.percent}:${s.projectId}:${s.beneficiary.toLowerCase()}:${s.hook.toLowerCase()}:${s.preferAddToBalance}`).join('|')
  const sameAcrossChains = entries.every(entry => serialize(entry.splits) === serialize(first))
  if (sameAcrossChains || entries.length === 1) {
    return `${pctText} (${first.map(s => describeEncodedSplit(s, splitPercent)).join(', ')})`
  }
  return `${pctText} (${entries.map(entry => `${chainName(entry.target.chainId)}: ${entry.splits.map(s => describeEncodedSplit(s, splitPercent)).join(', ')}`).join('; ')})`
}

function encodeSplitsForChain(
  rows: readonly DraftSplit[],
  targetChainId: number,
): { splitPercent: number; splits: CommunityPostSplit[] } {
  if (!rows.length) return { splitPercent: 0, splits: [] }
  const values = rows.map(row => Number(row.value))
  const totalPct = values.reduce((sum, value) => sum + value, 0)
  const splitPercent = Math.round((totalPct / 100) * 1e9)
  if (splitPercent < 1) {
    throw new Error('Sale split total is too small to encode.')
  }
  const relativePercents = splitShares(values)
  return {
    splitPercent,
    splits: rows.map((row, index) => ({
      percent: relativePercents[index],
      ...draftSplitRecipient(row, targetChainId),
      lockedUntil: COMMUNITY_SPLIT_LOCK,
    })),
  }
}

type PostReviewEntry = {
  target: CommunityPostTarget
  quote: PostQuote
  splits: CommunityPostSplit[]
}
type PostReview = {
  account: Address
  price: bigint
  supply: number
  splitPercent: number
  splitSummary: string
  entries: PostReviewEntry[]
}
type PostBatchContext = {
  itemName: string
  projectId: number
  hook: Address
  pricing: Pricing
  preventOverspending: boolean
  price: bigint
  supply: number
  /** Legacy saved batches stored `share` (0..100); new batches store `splitPercent` (0..1e9). */
  share?: number
  splitPercent?: number
  encodedIpfsUri: Hex
  quote: PostQuote
}

/** Anyone adds one item, keeps a share of its sales, and buys its first copy. */
export function PostCommunityItemModal({
  shop,
  status,
  preventOverspending,
  isRevnet = false,
  chains,
  onClose,
}: {
  shop: ShopRef
  status: CommunityStatus
  preventOverspending: boolean
  isRevnet?: boolean
  chains?: [number, number][]
  onClose: () => void
}) {
  const { chainId, projectId, hook, pricing } = shop
  const config = useConfig()
  const clientForChain = (targetChainId: JBChainId) => {
    const c = getPublicClient(config, { chainId: targetChainId as SupportedChainId }) as PublicClient | undefined
    if (!c) throw new ReviewLineError(`${chainName(targetChainId)} is unavailable.`)
    return c
  }
  const currentTarget = useMemo<CommunityPostTarget>(
    () => ({ chainId, projectId, hook, pricing, preventOverspending, status }),
    [chainId, projectId, hook, pricing, preventOverspending, status],
  )
  const safeConnected = isSafeConnection(wagmiConfig)
  const linkedChainIds = useMemo(() => {
    const ids = new Set<JBChainId>([chainId])
    for (const [cid] of chains ?? []) ids.add(cid as JBChainId)
    return [...ids].sort(byChainOrder)
  }, [chains, chainId])
  const linkedKey = useMemo(() => (chains ?? []).map(([cid, pid]) => `${cid}:${pid}`).join(','), [chains])
  const hasPeerChains = linkedChainIds.length > 1
  const { data: resolvedChains, isPending: loadingPeers } = useQuery({
    queryKey: [COMMUNITY_STATUS_KEY, 'post-targets', chainId, projectId, hook, linkedKey, isRevnet],
    enabled: !safeConnected && hasPeerChains,
    staleTime: 60_000,
    queryFn: () => resolveCommunityPostChains(
      chains ?? [],
      currentTarget,
      isRevnet,
      id => getPublicClient(config, { chainId: id as SupportedChainId }) as PublicClient | undefined,
    ),
  })
  const availableTargets = useMemo(
    () => (safeConnected ? [currentTarget] : (resolvedChains?.targets ?? [currentTarget])),
    [safeConnected, currentTarget, resolvedChains],
  )
  const unavailableByChain = useMemo(() => {
    const map = new Map<JBChainId, CommunityPostChainUnavailable['reason']>()
    for (const entry of resolvedChains?.unavailable ?? []) map.set(entry.chainId, entry.reason)
    return map
  }, [resolvedChains])
  const checkingPeers = !safeConnected && hasPeerChains && loadingPeers && !resolvedChains
  const [selectedChains, setSelectedChains] = useState<JBChainId[]>([chainId])
  const chosenTargets = useMemo(
    () => availableTargets.filter(target => selectedChains.includes(target.chainId)),
    [availableTargets, selectedChains],
  )
  const rules = useMemo(
    () => combineCommunityRules((chosenTargets.length ? chosenTargets : [currentTarget]).map(target => target.status)),
    [chosenTargets, currentTarget],
  )
  const refresh = useRefreshShop()
  const { isConnected, address, openSignIn } = useWallet()
  const tx = useReviewedAction(chainId)
  const batchRun = useProjectBatchRun()
  const [batch, setBatch] = useState<ProjectBatch | null>(null)
  const [batchPhase, setBatchPhase] = useState<'idle' | 'writing' | 'failed' | 'done'>('idle')
  const [resumingBatch, setResumingBatch] = useState(false)
  const [file, setFile] = useState<File | null>(null)
  const [preview, setPreview] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [price, setPrice] = useState('')
  const minSupply = rules.minimumTotalSupply
  const maxSupply = rules.maximumTotalSupply
  const unlimitedAllowed = maxSupply === 0 || maxSupply >= TIER_UNLIMITED_SUPPLY
  const [limitedSupply, setLimitedSupply] = useState(!unlimitedAllowed)
  const [supply, setSupply] = useState(
    String(
      maxSupply > 0 && maxSupply < TIER_UNLIMITED_SUPPLY
        ? Math.max(minSupply, Math.min(100, maxSupply))
        : Math.max(100, minSupply),
    ),
  )
  const [splits, setSplits] = useState<DraftSplit[]>([])
  const [review, setReview] = useState<PostReview | null>(null)
  const [checking, setChecking] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  /** Why the last attempt stopped before the wallet; offers Try again. */
  const [failure, setFailure] = useState<string | null>(null)
  const startOver = () => { setMessage(null); setFailure(null); setBatch(null); setBatchPhase('idle'); setReview(null); setResumingBatch(false) }
  const discard = useRelayrDiscard(() => { setMessage(null); setFailure(null) }, startOver)
  // One upload per review: a retry sends what was already pinned.
  const pinned = useRef<Hex | null>(null)
  const pendingSaved = batch?.status === 'pending' ? batch : null
  const multiChain = resumingBatch || (review?.entries.length ?? chosenTargets.length) > 1
  const busy = checking || uploading || tx.busy || batchPhase === 'writing'
  const settled = multiChain ? batchPhase === 'done' : tx.settled
  const maxShare = rules.maximumSplitPercent / 1e7

  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview) }, [preview])

  useEffect(() => {
    if (!unlimitedAllowed) setLimitedSupply(true)
  }, [unlimitedAllowed])

  // Safe wallets post one chain at a time; reconcile selection if a Safe connects after picking peers.
  useEffect(() => {
    if (safeConnected) setSelectedChains([chainId])
  }, [safeConnected, chainId])

  // Load any pending multi-chain community post batch on open so partial completion can always resume.
  useEffect(() => {
    if (review || batch || busy) return
    try {
      for (const target of availableTargets) {
        const saved = loadProjectBatch(projectBatchScope('community-post-item', target.chainId, target.projectId))
        if (saved?.status === 'pending') {
          setBatch(saved)
          return
        }
      }
    } catch (error) {
      setMessage(shortError(error, 'Could not read the saved community item submission.'))
    }
  }, [availableTargets, review, batch, busy])

  const toggleChain = (targetChainId: JBChainId) => {
    if (busy || review || pendingSaved) return
    setSelectedChains(current => {
      if (current.includes(targetChainId)) {
        return current.length === 1 ? current : current.filter(id => id !== targetChainId)
      }
      return [...current, targetChainId].sort(byChainOrder)
    })
    setMessage(null)
  }

  const hasStaleSelection = selectedChains.some(id => !availableTargets.some(target => target.chainId === id))
  const allOpenSelected = availableTargets.length > 1 && availableTargets.every(target => selectedChains.includes(target.chainId))
  const toggleAllChains = () => {
    if (busy || review || pendingSaved) return
    setSelectedChains(allOpenSelected || hasStaleSelection ? [chainId] : availableTargets.map(target => target.chainId))
    setMessage(null)
  }

  const quoteTarget = (target: CommunityPostTarget, value: bigint) => quotePost(clientForChain(target.chainId), {
    chainId: target.chainId,
    projectId: target.projectId,
    hook: target.hook,
    price: value,
    pricing: target.pricing,
    preventOverspending: target.preventOverspending,
  })

  const handleReview = async () => {
    if (!isConnected || !address) { openSignIn(); return }
    if (pendingSaved) { setResumingBatch(true); return }
    setMessage(null)
    if (chosenTargets.length !== selectedChains.length || !chosenTargets.length) {
      setMessage('A selected chain is no longer open. Choose your chains again.')
      return
    }
    if (rules.supplyConflict) {
      setMessage('The selected chains have incompatible supply rules. Choose a smaller set of chains.')
      return
    }
    if (!file) { setMessage('Choose media.'); return }
    if (!name.trim()) { setMessage('Name the item.'); return }
    let parsed: bigint
    try { parsed = exactUnits(price.trim(), pricing.decimals) } catch { setMessage('Enter a price.'); return }
    if (parsed <= 0n || parsed >= 1n << 104n) { setMessage('Enter a price.'); return }
    if (parsed < rules.minimumPrice) { setMessage(`The price must be at least ${formatTokenAmount(rules.minimumPrice, pricing.decimals)} ${pricing.symbol}.`); return }
    const isUnlimited = unlimitedAllowed && !limitedSupply
    let count: number
    if (isUnlimited) {
      count = TIER_UNLIMITED_SUPPLY
    } else {
      const rawSupply = supply.trim()
      if (!/^\d+$/.test(rawSupply)) { setMessage('Enter a whole number for supply.'); return }
      count = Number(rawSupply)
      if (!Number.isSafeInteger(count) || count < 1 || count >= TIER_UNLIMITED_SUPPLY) {
        setMessage(`Limited supply must be between 1 and ${(TIER_UNLIMITED_SUPPLY - 1).toLocaleString()}.`)
        return
      }
    }
    if (count < minSupply) { setMessage(`Supply must be at least ${minSupply}.`); return }
    if (maxSupply > 0 && count > maxSupply) { setMessage(`Supply can be at most ${maxSupply}.`); return }
    const chosenChainIds = chosenTargets.map(target => target.chainId)
    const activeSplits = splits.filter(row => !isDraftSplitEmpty(row))
    if (activeSplits.length > 0 && maxShare === 0) {
      setMessage('This shop does not allow sale splits on community items. Remove the split rows to continue.')
      return
    }
    for (let index = 0; index < activeSplits.length; index++) {
      if (!shopSplitOk(activeSplits[index], chosenChainIds)) {
        setMessage(`Finish split recipient ${index + 1}, or remove it.`)
        return
      }
    }
    const totalSplitPct = activeSplits.reduce((sum, row) => sum + Number(row.value), 0)
    const splitPercent = Math.round((totalSplitPct / 100) * 1e9)
    if (splitPercent > rules.maximumSplitPercent || totalSplitPct > maxShare + 1e-9) {
      setMessage(`Sale splits can be up to ${pct(rules.maximumSplitPercent)}.`)
      return
    }
    const encodedByChain = new Map<JBChainId, CommunityPostSplit[]>()
    try {
      for (const target of chosenTargets) {
        encodedByChain.set(target.chainId, encodeSplitsForChain(activeSplits, target.chainId).splits)
      }
    } catch (error) {
      setMessage(shortError(error, 'Check your sale splits.'))
      return
    }
    setChecking(true)
    try {
      for (const target of chosenTargets) {
        const saved = loadProjectBatch(projectBatchScope('community-post-item', target.chainId, target.projectId))
        if (saved?.status === 'pending') {
          setBatch(saved)
          setResumingBatch(true)
          return
        }
      }
      const hookProblem = await splitHookProblem(
        activeSplits,
        chosenChainIds,
        id => clientForChain(id as JBChainId),
      )
      if (hookProblem) throw new Error(hookProblem)
      const terminalProblem = await splitProjectTerminalProblem(
        chosenTargets.map(target => ({ chainId: target.chainId, splits: encodedByChain.get(target.chainId) ?? [] })),
        clientForChain,
        chainName,
      )
      if (terminalProblem) throw new Error(terminalProblem)
      const entries = await Promise.all(chosenTargets.map(async target => {
        const live = await readCommunityStatus(clientForChain(target.chainId), {
          chainId: target.chainId,
          projectId: target.projectId,
          hook: target.hook,
        })
        if (!communityOpen(live)) throw new Error(`The shop on ${chainName(target.chainId)} no longer takes community items.`)
        const liveMinSupply = Math.max(1, live.minimumTotalSupply)
        if (
          parsed < live.minimumPrice ||
          count < liveMinSupply ||
          (live.maximumTotalSupply > 0 && count > live.maximumTotalSupply) ||
          splitPercent > live.maximumSplitPercent
        ) {
          throw new Error(`The shop on ${chainName(target.chainId)} changed its rules for community items.`)
        }
        return {
          target: { ...target, status: live },
          quote: await quoteTarget(target, parsed),
          splits: encodedByChain.get(target.chainId) ?? [],
        }
      }))
      setReview({
        account: address,
        price: parsed,
        supply: count,
        splitPercent,
        splitSummary: summarizeEncodedSplits(entries, splitPercent),
        entries,
      })
      setBatch(null)
      setBatchPhase('idle')
      pinned.current = null
    } catch (error) {
      setMessage(shortError(error, 'Could not price this item.'))
    } finally {
      setChecking(false)
    }
  }

  const reverifyEntry = async (entry: PostBatchContext, targetChainId: JBChainId) => {
    const liveClient = clientForChain(targetChainId)
    const live = await readCommunityStatus(liveClient, { chainId: targetChainId, projectId: entry.projectId, hook: entry.hook })
    if (!communityOpen(live)) throw new ReviewLineError(`The shop on ${chainName(targetChainId)} no longer takes community items.`)
    const liveMinSupply = Math.max(1, live.minimumTotalSupply)
    const entrySplitPercent = entry.splitPercent ?? Math.round((entry.share ?? 0) * 1e7)
    if (
      entry.price < live.minimumPrice ||
      entry.supply < liveMinSupply ||
      (live.maximumTotalSupply > 0 && entry.supply > live.maximumTotalSupply) ||
      entrySplitPercent > live.maximumSplitPercent
    ) {
      throw new ReviewLineError(`The shop on ${chainName(targetChainId)} changed its rules for community items. Review again.`)
    }
    if (await readPostedTierId(liveClient, entry.hook, entry.encodedIpfsUri)) {
      throw new ReviewLineError(`This exact item is already in the shop on ${chainName(targetChainId)}. Change its name or media.`)
    }
    const liveQuote = await quotePost(liveClient, {
      chainId: targetChainId,
      projectId: entry.projectId,
      hook: entry.hook,
      price: entry.price,
      pricing: entry.pricing,
      preventOverspending: entry.preventOverspending,
    })
    if (entry.preventOverspending ? liveQuote.value !== entry.quote.value : liveQuote.price + liveQuote.fee > entry.quote.value) {
      throw new ReviewLineError(`The ETH price moved on ${chainName(targetChainId)}. Review again.`)
    }
  }

  const handleConfirm = async () => {
    if ((!review && !pendingSaved) || !address || busy) return
    const expectedAccount = pendingSaved?.account ?? review!.account
    if (!isAddressEqual(expectedAccount, address)) {
      if (!pendingSaved) setReview(null)
      setMessage('Reconnect the wallet that started this item submission.')
      return
    }
    setMessage(null)
    setFailure(null)
    discard.capture(null)

    const pinAndCheck = async () => {
      if (!pinned.current) {
        setMessage('Uploading media…')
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
      await Promise.all(review!.entries.map(async ({ target }) => {
        if (await readPostedTierId(clientForChain(target.chainId), target.hook, pinned.current!)) {
          throw new Error(review!.entries.length > 1
            ? `This exact item is already in the shop on ${chainName(target.chainId)}. Change its name or media.`
            : 'This exact item is already in the shop. Change its name or media.')
        }
      }))
    }

    if (!pendingSaved && review && review.entries.length === 1) {
      const [{ target, quote: singleQuote, splits: singleSplits }] = review.entries
      let request
      setUploading(true)
      try {
        await pinAndCheck()
        request = buildPostItemRequest({
          chainId: target.chainId,
          hook: target.hook,
          poster: review.account,
          encodedIpfsUri: pinned.current!,
          price: review.price,
          supply: review.supply,
          splitPercent: review.splitPercent,
          splits: singleSplits,
          value: singleQuote.value,
        })
      } catch (error) {
        setMessage(null)
        setFailure(shortError(error, 'Could not upload media.'))
        return
      } finally {
        setUploading(false)
      }
      const result = await tx.run({
        account: review.account,
        calls: [{ ...reviewedCall({ ...request, label: `Add ${name.trim()} and buy the first copy` }), contractName: 'CTPublisher' }],
        title: `Review your item on ${chainName(target.chainId)}`,
        context: [
          { label: 'Item', value: name.trim(), strong: true },
          { label: 'Price', value: `${formatTokenAmount(review.price, pricing.decimals)} ${pricing.symbol}` },
          { label: 'Supply', value: review.supply >= TIER_UNLIMITED_SUPPLY ? 'Unlimited' : String(review.supply) },
          { label: 'Sale splits', value: review.splitSummary },
          { label: 'You pay', value: postPaymentSummary(singleQuote), strong: true },
        ],
        description: 'Your item is added to this shop and its first copy is yours. The project can remove items.',
        assertWriteState: captureWalletContext(config, { account: review.account, chainId: target.chainId }),
        reverify: () => reverifyEntry({
          itemName: name.trim(),
          projectId: target.projectId,
          hook: target.hook,
          pricing: target.pricing,
          preventOverspending: target.preventOverspending,
          price: review.price,
          supply: review.supply,
          splitPercent: review.splitPercent,
          encodedIpfsUri: pinned.current!,
          quote: singleQuote,
        }, target.chainId),
      })
      if (result?.status === 'done') await refresh()
      return
    }

    // Multi-chain posting (or resuming a saved pending batch) via the regular Relayr / project-batch pipeline.
    let calls: ProjectBatchCall[] | undefined
    let scope = pendingSaved?.scope
    if (!pendingSaved) {
      setUploading(true)
      try {
        await pinAndCheck()
        calls = await Promise.all(review!.entries.map(async ({ target, quote: entryQuote, splits: entrySplits }) => {
          const request = buildPostItemRequest({
            chainId: target.chainId,
            hook: target.hook,
            poster: review!.account,
            encodedIpfsUri: pinned.current!,
            price: review!.price,
            supply: review!.supply,
            splitPercent: review!.splitPercent,
            splits: entrySplits,
            value: entryQuote.value,
          })
          const data = encodeFunctionData({ abi: request.abi, functionName: request.functionName, args: request.args })
          const gas = await estimatePostForwardGas(clientForChain(target.chainId), {
            chainId: target.chainId,
            poster: review!.account,
            data,
            value: request.value,
          })
          const context: PostBatchContext = {
            itemName: name.trim(),
            projectId: target.projectId,
            hook: target.hook,
            pricing: target.pricing,
            preventOverspending: target.preventOverspending,
            price: review!.price,
            supply: review!.supply,
            splitPercent: review!.splitPercent,
            encodedIpfsUri: pinned.current!,
            quote: entryQuote,
          }
          return {
            id: `community-post:${target.chainId}:${target.projectId}`,
            chainId: target.chainId,
            projectId: target.projectId,
            authority: review!.account,
            target: request.address,
            data,
            value: request.value,
            gas,
            label: `Add ${name.trim()} and buy the first copy`,
            abi: request.abi,
            functionName: request.functionName,
            args: request.args,
            contractName: 'CTPublisher',
            context,
          }
        }))
        scope = projectBatchScope('community-post-item', calls[0].chainId, calls[0].projectId)
      } catch (error) {
        setMessage(null)
        setFailure(shortError(error, 'Could not prepare this item.'))
        return
      } finally {
        setUploading(false)
      }
    }
    setBatchPhase('writing')
    try {
      const result = await batchRun.run({
        scope: scope!,
        action: 'community-post-item',
        account: expectedAccount,
        calls: pendingSaved?.calls ?? calls!,
        expectedBatchId: pendingSaved?.id,
        title: pendingSaved?.title ?? `Add ${name.trim()} on ${review!.entries.length} chains`,
        reverify: call => reverifyEntry(call.context as PostBatchContext, call.chainId),
        onProgress: progress => {
          setMessage(progress.message)
          const saved = loadProjectBatch(scope!)
          if (saved) setBatch(saved)
        },
      })
      setBatch(result)
      await refresh()
      setBatchPhase(result.status === 'complete' ? 'done' : 'failed')
      setMessage(result.status === 'complete'
        ? `Item added on all ${result.calls.length} chains.`
        : 'This update is saved. Continue to check its original transactions and any unfinished chains.')
    } catch (error) {
      let detail = shortError(error, 'Could not add this item.')
      try {
        if (scope) {
          const saved = loadProjectBatch(scope)
          if (saved) {
            setBatch(saved)
            setReview(null)
            setResumingBatch(true)
          } else {
            // Nothing left this browser: a fresh review tries again, and a resumed one returns to the form.
            setBatch(null)
            setResumingBatch(false)
            if (!review) { setMessage(detail); setBatchPhase('idle'); return }
          }
        }
      } catch (recoveryError) { detail = shortError(recoveryError, detail) }
      setFailure(detail)
      setBatchPhase('failed')
      discard.capture(error)
    }
  }

  const handleMediaChange = (event: ChangeEvent<HTMLInputElement>) => {
    const chosen = event.target.files?.[0] ?? null
    if (!chosen) {
      setFile(null)
      setPreview(null)
      setMessage(null)
      return
    }
    const problem = mediaProblem(chosen)
    if (problem) {
      event.target.value = ''
      setFile(null)
      setPreview(null)
      setMessage(problem)
      return
    }
    setFile(chosen)
    setPreview(chosen.type.startsWith('image/') ? URL.createObjectURL(chosen) : null)
    setMessage(null)
  }

  const closedChains = (resolvedChains?.unavailable ?? []).filter(entry => entry.reason === 'closed').map(entry => chainName(entry.chainId))
  const noShopChains = (resolvedChains?.unavailable ?? []).filter(entry => entry.reason === 'no-shop').map(entry => chainName(entry.chainId))
  const incompatibleChains = (resolvedChains?.unavailable ?? []).filter(entry => entry.reason === 'incompatible').map(entry => chainName(entry.chainId))
  const unreadableChains = (resolvedChains?.unavailable ?? []).filter(entry => entry.reason === 'unavailable').map(entry => chainName(entry.chainId))

  const savedItemName = (pendingSaved?.calls[0]?.context as PostBatchContext | undefined)?.itemName ?? pendingSaved?.title ?? 'Saved item'
  const totalEthValue = pendingSaved
    ? pendingSaved.calls.reduce((sum, call) => sum + (call.value ?? 0n), 0n)
    : review ? review.entries.reduce((sum, entry) => sum + entry.quote.value, 0n) : 0n
  const field = 'input-well mt-1 min-h-[44px] w-full px-3 text-sm tabular-nums disabled:opacity-60'
  const footer = (
    <div className="flex justify-end gap-2">
      <button type="button" onClick={onClose} disabled={busy} className="btn-secondary min-h-[44px] px-5 text-sm">Cancel</button>
      <button type="button" onClick={() => void handleReview()} disabled={busy} className="btn-primary min-h-[44px] px-5 text-sm">
        {!isConnected ? 'Sign in to continue' : pendingSaved ? 'Resume saved submission' : 'Review'}
      </button>
    </div>
  )

  return (
    <ModalShell title="Add an item" subtitle="Set the price and how each sale is split. You must buy the first copy." footer={footer} onClose={onClose} busy={busy}>
      {pendingSaved ? (
        <div className="mb-4 rounded-lg border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-900">
          <p className="font-medium">A previous multi-chain submission ({savedItemName}) is still pending.</p>
          <p className="mt-1">Resume it to check submitted chains and finish any remaining ones before adding another item.</p>
          <div className="mt-2 empty:hidden"><ProjectBatchStartOver batch={pendingSaved} hidden={busy || resumingBatch} onDone={startOver} /></div>
        </div>
      ) : null}

      <div className="space-y-4 rounded-xl border border-smoke-200 bg-bone p-4 sm:p-5">
        <div className="flex flex-col gap-4 sm:flex-row">
          <div className="flex shrink-0 flex-col items-center gap-2">
            {preview ? (
              // eslint-disable-next-line @next/next/no-img-element -- a local preview, never optimized
              <img src={preview} alt="" className="h-20 w-20 rounded-lg border border-smoke-200 object-cover" />
            ) : file ? (
              <span className="flex h-20 w-20 flex-col items-center justify-center gap-1 overflow-hidden rounded-lg border border-smoke-200 bg-white px-1 text-center">
                <span className="text-2xl">{mediaEmoji(file.type)}</span>
                <span className="w-full truncate text-[10px] text-smoke-700">{file.name}</span>
              </span>
            ) : (
              <span className="flex h-20 w-20 items-center justify-center rounded-lg border border-dashed border-smoke-300 text-2xl">
                🖼️
              </span>
            )}
            <label className="btn-secondary relative min-h-[32px] cursor-pointer px-2.5 text-[11px] focus-within:ring-2 focus-within:ring-bluebs-500">
              {file ? 'Change media' : 'Upload media'}
              <input
                type="file"
                accept={SHOP_MEDIA_ACCEPT}
                disabled={busy}
                className="sr-only"
                onChange={handleMediaChange}
              />
            </label>
          </div>

          <div className="min-w-0 flex-1 space-y-3">
            <input
              type="text"
              aria-label="Item name"
              placeholder="Item name"
              value={name}
              maxLength={SHOP_ITEM_NAME_MAX}
              onChange={event => { setName(event.target.value); setMessage(null) }}
              disabled={busy}
              className="input-well min-h-[44px] w-full px-3.5 text-sm font-medium placeholder:font-normal disabled:opacity-60"
            />
            <label className="block">
              <span className="field-label">Price ({pricing.symbol})</span>
              <input
                inputMode="decimal"
                value={price}
                placeholder={rules.minimumPrice > 1n ? formatTokenAmount(rules.minimumPrice, pricing.decimals) : '0.01'}
                onChange={event => { setPrice(event.target.value.slice(0, 32)); setMessage(null) }}
                disabled={busy}
                className={field}
              />
            </label>
            <div>
              {unlimitedAllowed ? (
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={limitedSupply}
                  onClick={() => {
                    setLimitedSupply(current => !current)
                    setMessage(null)
                  }}
                  disabled={busy || !!review || !!pendingSaved}
                  className="group flex min-h-[28px] items-center gap-2 text-left text-sm font-medium text-smoke-700 focus-visible:outline-none disabled:opacity-60"
                >
                  <CheckMark checked={limitedSupply} />
                  Limited supply
                </button>
              ) : (
                <span className="field-label">Limited supply (up to {maxSupply.toLocaleString()})</span>
              )}
              {limitedSupply || !unlimitedAllowed ? (
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    inputMode="numeric"
                    aria-label="Quantity"
                    placeholder="100"
                    value={supply}
                    onChange={event => { setSupply(event.target.value.slice(0, 10)); setMessage(null) }}
                    disabled={busy}
                    className="input-well min-h-[44px] !w-28 px-3.5 text-sm tabular-nums disabled:opacity-60"
                  />
                  {chosenTargets.length > 1 ? (
                    <span className="text-xs text-smoke-700">on each chain</span>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>
        </div>

        <textarea
          aria-label="Short description (optional)"
          placeholder="Short description (optional)"
          value={description}
          maxLength={SHOP_ITEM_DESCRIPTION_MAX}
          rows={2}
          onChange={event => setDescription(event.target.value)}
          disabled={busy}
          className="input-well w-full px-3.5 py-2.5 text-sm disabled:opacity-60"
        />

        <div className="border-t border-smoke-200 pt-4">
          <div className="flex items-center justify-between gap-2">
            <span className="field-label">Split sales</span>
            {splits.length === 0 && address && maxShare > 0 ? (
              <button
                type="button"
                disabled={busy || !!review || !!pendingSaved}
                onClick={() => {
                  setSplits([{ ...newDraftSplit(), kind: 'address', recipient: address, value: String(Math.min(10, maxShare)) }])
                  setMessage(null)
                }}
                className="text-xs font-medium text-bluebs-600 underline decoration-bluebs-300 underline-offset-4 hover:text-bluebs-700 disabled:opacity-50"
              >
                Route to myself
              </button>
            ) : null}
          </div>
          <p className="mt-1 text-xs leading-relaxed text-smoke-600">
            {maxShare > 0
              ? `Route up to ${pct(rules.maximumSplitPercent)} of each sale to accounts, Juicebox projects, or hooks.`
              : 'This shop does not allow sale splits on community items.'}
          </p>
          {maxShare > 0 || splits.length > 0 ? (
            <SplitsEditor
              splits={splits}
              onChange={next => { setSplits(next); setMessage(null) }}
              disabled={busy || !!review || !!pendingSaved}
              bucketLabel="sale proceeds"
              remainderNote="stay with the project"
              chainIds={chosenTargets.map(target => target.chainId)}
              maxPercent={maxShare}
              allowHook
              showRouting
            />
          ) : null}
          {splits.length > 0 ? (
            <p className="mt-2 rounded-lg bg-split-50 px-3 py-2 text-[11px] leading-relaxed text-split-800">
              Splits apply to new payments. Shop credit purchases may bring in no new payment to divide.
            </p>
          ) : null}
        </div>

        {chosenTargets.every(target => target.projectId === 2) ? null : (
          <p className="text-xs text-smoke-600">Croptop adds a 5% fee.</p>
        )}
      </div>

      <div className="mt-6 border-t border-smoke-200 pt-5 pb-2">
        <div className="flex items-center justify-between gap-2">
          <span className="field-label">Add on</span>
          {availableTargets.length > 1 || hasStaleSelection ? (
            <button
              type="button"
              disabled={busy || !!review || !!pendingSaved}
              onClick={toggleAllChains}
              className="text-xs font-medium text-bluebs-600 underline decoration-bluebs-300 underline-offset-4 hover:text-bluebs-700 disabled:opacity-50"
            >
              {allOpenSelected || hasStaleSelection ? `Only ${chainName(chainId)}` : 'All open chains'}
            </button>
          ) : null}
        </div>
        <div role="group" aria-label="Chains to add item on" className="mt-2.5 flex min-w-0 flex-wrap gap-2">
          {linkedChainIds.map(cid => {
            const isOpen = availableTargets.some(target => target.chainId === cid)
            const staleSelected = !isOpen && selectedChains.includes(cid)
            const checked = (isOpen || staleSelected) && selectedChains.includes(cid)
            const reason = unavailableByChain.get(cid)
            const title = isOpen
              ? undefined
              : staleSelected
                ? `${chainName(cid)} is no longer open. Click to remove.`
                : safeConnected
                  ? 'Safe wallets add items one chain at a time.'
                  : checkingPeers
                    ? `Checking ${chainName(cid)}…`
                    : reason === 'closed'
                      ? `Community items are not open on ${chainName(cid)}.`
                      : reason === 'no-shop'
                        ? `No compatible shop on ${chainName(cid)}.`
                        : reason === 'incompatible'
                          ? `${chainName(cid)} uses a different shop currency.`
                          : `Couldn’t read the shop on ${chainName(cid)}.`
            return (
              <ChainPillButton
                key={cid}
                chainId={cid}
                selected={checked}
                size="lg"
                ariaLabel={chainName(cid)}
                title={title}
                disabled={(!isOpen && !staleSelected) || busy || !!review || !!pendingSaved}
                onClick={() => toggleChain(cid)}
              >
                <span>{chainName(cid)}</span>
              </ChainPillButton>
            )
          })}
        </div>
        {availableTargets.length > 1 ? (
          <p className="mt-2.5 text-xs text-smoke-600">
            You must buy the first copy on each chain you choose.
            {chosenTargets.length > 1 ? ' Multi-chain items settle from one payment.' : ''}
          </p>
        ) : null}
        {safeConnected && hasPeerChains ? (
          <p className="mt-2 text-xs text-smoke-600">Safe wallets add items one chain at a time.</p>
        ) : null}
        {checkingPeers ? (
          <p className="mt-2 text-xs text-smoke-600">Checking other chains…</p>
        ) : null}
        {closedChains.length > 0 ? (
          <p className="mt-2 text-xs text-smoke-600">Community items are not open on {closedChains.join(', ')}.</p>
        ) : null}
        {noShopChains.length > 0 ? (
          <p className="mt-2 text-xs text-smoke-600">No compatible shop on {noShopChains.join(', ')}.</p>
        ) : null}
        {incompatibleChains.length > 0 ? (
          <p className="mt-2 text-xs text-smoke-600">Different shop currency on {incompatibleChains.join(', ')}.</p>
        ) : null}
        {unreadableChains.length > 0 ? (
          <p className="mt-2 text-xs text-smoke-600">Couldn’t read the shop on {unreadableChains.join(', ')}.</p>
        ) : null}
      </div>
      {message && !review ? <p role="alert" className="mt-4 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-700">{message}</p> : null}
      {review || (resumingBatch && pendingSaved) ? (
        <TxProgress
          receiptPending={multiChain ? batchRun.txProgress.receiptPending : tx.receiptPending}
          relayrProgress={multiChain ? batchRun.txProgress.relayrProgress : undefined}
          stepsIntro={multiChain ? batchRun.txProgress.stepsIntro : undefined}
          open
          title={multiChain
            ? (settled ? 'Item added' : pendingSaved ? 'Resume saved submission' : 'Add your item')
            : (tx.phase === 'done' ? 'Item added' : settled ? 'Item submitted' : 'Add your item')}
          rows={pendingSaved ? [
            { label: 'Item', value: savedItemName, strong: true },
            { label: 'Chains', value: pendingSaved.calls.map(call => chainName(call.chainId)).join(', ') },
            ...firstCopyRows(pendingSaved.calls.flatMap(call => {
              const quote = (call.context as PostBatchContext | undefined)?.quote
              return quote ? [{ chainId: call.chainId, quote }] : []
            })),
            { label: 'Total (before relay fee)', value: exactEth(totalEthValue), strong: true },
          ] : [
            { label: 'Item', value: name.trim(), strong: true },
            { label: 'Supply', value: review!.supply >= TIER_UNLIMITED_SUPPLY ? 'Unlimited' : String(review!.supply) },
            ...(review!.entries.length > 1
              ? [
                { label: 'Chains', value: review!.entries.map(entry => chainName(entry.target.chainId)).join(', ') },
                { label: 'Sale splits', value: review!.splitSummary },
                ...firstCopyRows(review!.entries.map(entry => ({ chainId: entry.target.chainId, quote: entry.quote }))),
                { label: 'Total (before relay fee)', value: exactEth(totalEthValue), strong: true },
              ]
              : [
                { label: 'Sale splits', value: review!.splitSummary },
                { label: 'You pay', value: exactEth(review!.entries[0].quote.value), strong: true },
                ...(tx.hash ? [{ label: 'Transaction', value: tx.hash, mono: true }] : []),
              ]),
          ]}
          steps={pendingSaved
            ? pendingSaved.calls.map(call => ({ title: `Add on ${chainName(call.chainId)} and buy the first copy` }))
            : review!.entries.length > 1
              ? review!.entries.map(entry => ({ title: `Add on ${chainName(entry.target.chainId)} and buy the first copy` }))
              : [{ title: 'Add the item and buy its first copy' }]}
          activeIndex={busy ? 0 : -1}
          start={() => void handleConfirm()}
          next={!busy && !settled && (multiChain ? batchPhase === 'failed' || !!failure : (tx.error || failure))
            ? { label: pendingSaved ? 'Resume' : 'Try again', onClick: () => void handleConfirm() }
            : null}
          busy={busy}
          complete={settled}
          status={(multiChain ? message : tx.notice ?? message) ?? undefined}
          error={(multiChain ? failure : tx.error ?? failure) ?? undefined}
          onClose={() => {
            if (uploading || busy) return
            if (settled) { onClose(); return }
            setReview(null)
            setResumingBatch(false)
            setBatchPhase('idle')
            setMessage(null)
            setFailure(null)
            tx.reset()
          }}
        >
          {multiChain ? <ProjectBatchTransactions batch={batch} active={batchPhase === 'writing'} /> : null}
          {discard.element}
          <ProjectBatchStartOver batch={pendingSaved} hidden={busy || discard.active} onDone={startOver} />
        </TxProgress>
      ) : null}
    </ModalShell>
  )
}

type SettingsCallContext = {
  kind: 'grant' | 'open' | 'close'
  hook: Address
  owner: Address
  expectedAccount: Address
  isRevnet: boolean
  expectedBitmap?: bigint
  expectedMinSupply?: number
  expectedMaxSupply?: number
  grantIncluded?: boolean
}

/** The owner opens the community category to everyone, changes its rules, or closes it. */
export function CommunitySettingsModal({
  shop,
  status,
  isRevnet,
  chains,
  onClose,
}: {
  shop: ShopRef
  status: CommunityStatus
  isRevnet: boolean
  chains?: [number, number][]
  onClose: () => void
}) {
  const { chainId, projectId, hook, pricing } = shop
  const config = useConfig()
  const clientForChain = (targetChainId: JBChainId) => {
    const c = getPublicClient(config, { chainId: targetChainId as SupportedChainId }) as PublicClient | undefined
    if (!c) throw new ReviewLineError(`${chainName(targetChainId)} is unavailable.`)
    return c
  }
  const refresh = useRefreshShop()
  const { isConnected, address, openSignIn } = useWallet()
  const tx = useReviewedAction(chainId)
  const batchRun = useProjectBatchRun()
  const [batch, setBatch] = useState<ProjectBatch | null>(null)
  const [batchPhase, setBatchPhase] = useState<'idle' | 'writing' | 'failed' | 'done'>('idle')
  const [batchMode, setBatchMode] = useState<'on' | 'off'>('on')
  const [resumingBatch, setResumingBatch] = useState(false)
  const [preparing, setPreparing] = useState(false)
  const [minimum, setMinimum] = useState(status.minimumPrice > 0n ? formatUnits(status.minimumPrice, pricing.decimals) : '')
  const [maxShare, setMaxShare] = useState(status.configured ? String(status.maximumSplitPercent / 1e7) : '50')
  const [runPlan, setRunPlan] = useState<{ mode: 'on' | 'off'; steps: { title: string }[] } | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const startOver = () => { setMessage(null); setFailure(null); setBatch(null); setBatchPhase('idle'); setRunPlan(null); setResumingBatch(false) }
  const discard = useRelayrDiscard(() => { setMessage(null); setFailure(null) }, startOver)
  const currentTarget = useMemo<CommunitySettingsTarget>(
    () => ({ chainId, projectId, hook, pricing, status }),
    [chainId, projectId, hook, pricing, status],
  )
  const safeConnected = isSafeConnection(wagmiConfig)
  const linkedChainIds = useMemo(() => {
    const ids = new Set<JBChainId>([chainId])
    for (const [cid] of chains ?? []) ids.add(cid as JBChainId)
    return [...ids].sort(byChainOrder)
  }, [chains, chainId])
  const linkedKey = useMemo(() => (chains ?? []).map(([cid, pid]) => `${cid}:${pid}`).join(','), [chains])
  const hasPeerChains = linkedChainIds.length > 1
  const { data: resolvedChains, isPending: loadingPeers } = useQuery({
    queryKey: [COMMUNITY_STATUS_KEY, 'settings-targets', chainId, projectId, hook, linkedKey, isRevnet, address],
    enabled: !safeConnected && hasPeerChains,
    staleTime: 60_000,
    queryFn: () => resolveCommunitySettingsChains(
      chains ?? [],
      currentTarget,
      isRevnet,
      address,
      id => getPublicClient(config, { chainId: id as SupportedChainId }) as PublicClient | undefined,
    ),
  })
  const availableTargets = useMemo(
    () => (safeConnected ? [currentTarget] : (resolvedChains?.targets ?? [currentTarget])),
    [safeConnected, resolvedChains, currentTarget],
  )
  const unavailableByChain = useMemo(() => {
    const map = new Map<JBChainId, CommunitySettingsChainUnavailable['reason']>()
    for (const entry of resolvedChains?.unavailable ?? []) map.set(entry.chainId, entry.reason)
    return map
  }, [resolvedChains])
  const checkingPeers = !safeConnected && hasPeerChains && loadingPeers && !resolvedChains
  const [selectedChains, setSelectedChains] = useState<JBChainId[]>([chainId])
  const touchedChains = useRef(false)

  // Safe Apps stay on their connected chain.
  useEffect(() => {
    if (safeConnected) setSelectedChains([chainId])
  }, [safeConnected, chainId])

  // Pre-select every manageable linked chain once peer discovery finishes, unless the user already edited the selection.
  useEffect(() => {
    if (safeConnected || !resolvedChains || touchedChains.current) return
    setSelectedChains(resolvedChains.targets.map(target => target.chainId))
  }, [safeConnected, resolvedChains])

  const chosenTargets = useMemo(
    () => availableTargets.filter(target => selectedChains.includes(target.chainId)),
    [availableTargets, selectedChains],
  )
  const pendingSaved = batch?.status === 'pending' ? batch : null
  const pendingMode: 'on' | 'off' = pendingSaved?.calls.some(
    call => (call.context as SettingsCallContext | undefined)?.kind === 'close',
  )
    ? 'off'
    : 'on'
  const busy = preparing || tx.busy || batchPhase === 'writing'
  const usingBatch = resumingBatch || batchPhase !== 'idle' || !!pendingSaved
  const settled = usingBatch ? batchPhase === 'done' : tx.settled
  const openTargets = useMemo(() => chosenTargets.filter(target => communityOpen(target.status)), [chosenTargets])
  const closedSelectedNames = useMemo(
    () => chosenTargets.filter(target => !communityOpen(target.status)).map(target => chainName(target.chainId)),
    [chosenTargets],
  )
  const anySelectedOpen = openTargets.length > 0
  const allSelectedOpen = chosenTargets.length > 0 && openTargets.length === chosenTargets.length

  useEffect(() => {
    if (runPlan || batch || busy) return
    try {
      const scanPairs: [number, number][] = [[chainId, projectId], ...(chains ?? [])]
      for (const [cid, pid] of scanPairs) {
        const saved = loadProjectBatch(projectBatchScope('community-settings', cid, pid))
        if (saved?.status === 'pending') {
          setBatch(saved)
          return
        }
      }
    } catch (error) {
      setMessage(shortError(error, 'Could not read the saved community settings update.'))
    }
  }, [chainId, projectId, chains, runPlan, batch, busy])

  const toggleChain = (targetChainId: JBChainId) => {
    if (safeConnected || busy || runPlan || pendingSaved) return
    touchedChains.current = true
    setSelectedChains(current => {
      if (current.includes(targetChainId)) {
        return current.length === 1 ? current : current.filter(id => id !== targetChainId)
      }
      return [...current, targetChainId].sort(byChainOrder)
    })
    setMessage(null)
  }

  const allManageableSelected = !safeConnected && availableTargets.length > 1 && availableTargets.every(target => selectedChains.includes(target.chainId))
  const toggleAllChains = () => {
    if (safeConnected || busy || runPlan || pendingSaved) return
    touchedChains.current = true
    setSelectedChains(allManageableSelected ? [chainId] : availableTargets.map(target => target.chainId))
    setMessage(null)
  }

  const reverifySettingsCall = async (call: ProjectBatchCall, account: Address) => {
    const ctx = call.context as SettingsCallContext | undefined
    if (!ctx || !isAddressEqual(ctx.expectedAccount, account)) {
      throw new ReviewLineError('Reconnect the wallet that reviewed this update.')
    }
    const targetClient = clientForChain(call.chainId)
    const [activeHook, live] = await Promise.all([
      readActiveNftHook(targetClient, { chainId: call.chainId, projectId: call.projectId, isRevnet: ctx.isRevnet }),
      readCommunityStatus(targetClient, {
        chainId: call.chainId,
        projectId: call.projectId,
        hook: ctx.hook,
        viewer: account,
      }),
    ])
    if (!activeHook || !isAddressEqual(activeHook, ctx.hook)) {
      throw new ReviewLineError(`The shop on ${chainName(call.chainId)} changed. Review again.`)
    }
    if (!isAddressEqual(live.owner, ctx.owner)) {
      throw new ReviewLineError(`The shop on ${chainName(call.chainId)} changed owners. Review again.`)
    }
    if (ctx.kind === 'grant') {
      if (!live.publisherAllowed && !live.viewerCanGrant) {
        throw new ReviewLineError(`This wallet cannot grant Croptop access on ${chainName(call.chainId)}.`)
      }
      if (ctx.expectedBitmap !== undefined) {
        const liveBitmap = await readPublisherPermissionBitmap(targetClient, {
          chainId: call.chainId,
          owner: ctx.owner,
          projectId: call.projectId,
        })
        if (liveBitmap !== ctx.expectedBitmap) {
          throw new ReviewLineError(`Croptop permissions changed on ${chainName(call.chainId)} since review. Review again.`)
        }
      }
      return
    }
    if (!live.viewerCanConfigure) {
      throw new ReviewLineError(`This wallet cannot manage community items on ${chainName(call.chainId)}.`)
    }
    if (
      (ctx.expectedMinSupply !== undefined && live.minimumTotalSupply !== ctx.expectedMinSupply) ||
      (ctx.expectedMaxSupply !== undefined && live.maximumTotalSupply !== ctx.expectedMaxSupply)
    ) {
      throw new ReviewLineError(`The shop supply rules changed on ${chainName(call.chainId)} since review. Review again.`)
    }
    if (ctx.kind === 'open' && !ctx.grantIncluded && !live.publisherAllowed) {
      throw new ReviewLineError(`Croptop no longer has permission on ${chainName(call.chainId)}. Review again.`)
    }
  }

  const resumeSavedBatch = async () => {
    if (!pendingSaved || !address || busy) return
    if (!isAddressEqual(pendingSaved.account, address)) {
      setMessage('Reconnect the wallet that started this community settings update.')
      return
    }
    setMessage(null)
    setFailure(null)
    discard.capture(null)
    setBatchMode(pendingMode)
    setResumingBatch(true)
    setBatchPhase('writing')
    try {
      const result = await batchRun.run({
        scope: pendingSaved.scope,
        action: 'community-settings',
        account: address,
        calls: pendingSaved.calls,
        expectedBatchId: pendingSaved.id,
        title: pendingSaved.title,
        reverify: call => reverifySettingsCall(call, address),
        onProgress: progress => {
          setMessage(progress.message)
          const saved = loadProjectBatch(pendingSaved.scope)
          if (saved) setBatch(saved)
        },
      })
      setBatch(result)
      await refresh()
      setBatchPhase(result.status === 'complete' ? 'done' : 'failed')
      setMessage(
        result.status === 'complete'
          ? 'Community settings updated on every reviewed chain.'
          : 'This update is saved. Continue to check its original transactions and any unfinished chains.',
      )
    } catch (error) {
      const detail = shortError(error, 'Could not continue the saved community settings update.')
      try {
        const saved = loadProjectBatch(pendingSaved.scope)
        if (!saved) {
          // Nothing left this browser: the form opens again.
          startOver()
          setMessage(detail)
          return
        }
        setBatch(saved)
      } catch {
        // Keep the primary failure message.
      }
      setFailure(detail)
      setBatchPhase('failed')
      discard.capture(error)
    }
  }

  const submit = async (turnOn: boolean) => {
    if (!isConnected || !address) { openSignIn(); return }
    if (pendingSaved) { void resumeSavedBatch(); return }
    setMessage(null)
    setFailure(null)
    const activeTargets = turnOn ? chosenTargets : openTargets
    if (!activeTargets.length) {
      setMessage(turnOn ? 'Select at least one chain.' : 'None of the selected chains have community items open.')
      return
    }
    let minimumPrice = 0n
    const shareValue = Number(maxShare)
    if (turnOn) {
      try { minimumPrice = minimum.trim() ? exactUnits(minimum.trim(), pricing.decimals) : 0n } catch { setMessage('Enter a minimum price.'); return }
      if (minimumPrice < 0n) { setMessage('Enter a minimum price.'); return }
      if (!(shareValue >= 0 && shareValue <= 100)) { setMessage('Enter a share between 0 and 100%.'); return }
      for (const target of activeTargets) {
        const grantNeeded = !target.status.publisherAllowed
        if (grantNeeded && (isRevnet || !target.status.viewerCanGrant)) {
          setMessage(isRevnet
            ? `This revnet was launched without community items on ${chainName(target.chainId)}, so they cannot be turned on.`
            : `Connect the project owner’s wallet or a root operator to turn this on for ${chainName(target.chainId)}.`)
          return
        }
      }
    }

    // One call on the active chain, or a Safe's one proposal, keeps the single-chain reviewed flow.
    // Two calls from a wallet go below as one relayed bundle with one network payment.
    if (activeTargets.length === 1 && activeTargets[0].chainId === chainId &&
        (tx.isSafe || !turnOn || activeTargets[0].status.publisherAllowed)) {
      const target = activeTargets[0]
      const grantNeeded = !target.status.publisherAllowed
      try {
        const calls = []
        let expectedBitmap: bigint | undefined
        if (turnOn && grantNeeded) {
          const grant = await buildPublisherGrantRequest(clientForChain(chainId), { chainId, owner: target.status.owner, projectId })
          expectedBitmap = grant.expectedBitmap
          calls.push({ ...reviewedCall({ ...grant, label: 'Let Croptop add items to this shop' }), contractName: 'JBPermissions' })
        }
        const criteria = buildCommunityCriteriaRequest({
          chainId, hook, open: turnOn,
          minimumPrice: turnOn ? minimumPrice : target.status.minimumPrice,
          maximumSplitPct: turnOn ? shareValue : target.status.maximumSplitPercent / 1e7,
          minimumTotalSupply: target.status.minimumTotalSupply || 1,
          maximumTotalSupply: target.status.maximumTotalSupply,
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
            const live = await readCommunityStatus(clientForChain(chainId), { chainId, projectId, hook, viewer: address })
            if (!isAddressEqual(live.owner, target.status.owner)) throw new ReviewLineError('The shop changed owners. Review again.')
            if (turnOn && grantNeeded) {
              if (!live.publisherAllowed && !live.viewerCanGrant) {
                throw new ReviewLineError('This wallet cannot grant Croptop access to the shop.')
              }
              // Once the grant has landed the row holds it, and this runs again before the criteria step.
              if (expectedBitmap !== undefined && !live.publisherAllowed) {
                const liveBitmap = await readPublisherPermissionBitmap(clientForChain(chainId), { chainId, owner: target.status.owner, projectId })
                if (liveBitmap !== expectedBitmap) throw new ReviewLineError('Croptop permissions changed while reviewing. Review again.')
              }
            }
          },
        })
        if (result?.status === 'done') await refresh()
      } catch (error) {
        setRunPlan(null)
        setMessage(shortError(error, 'Could not prepare this change.'))
      }
      return
    }

    // Omnichain or non-active-chain update runs through the regular project batch / Relayr pipeline.
    setPreparing(true)
    discard.capture(null)
    let scope = ''
    try {
      const batchCalls: ProjectBatchCall[] = []
      for (const target of activeTargets) {
        const saved = loadProjectBatch(projectBatchScope('community-settings', target.chainId, target.projectId))
        if (saved?.status === 'pending') {
          setBatch(saved)
          setPreparing(false)
          return
        }
      }
      const perTarget = await Promise.all(activeTargets.map(async target => {
        const targetClient = clientForChain(target.chainId)
        const [activeHook, live] = await Promise.all([
          readActiveNftHook(targetClient, { chainId: target.chainId, projectId: target.projectId, isRevnet }),
          readCommunityStatus(targetClient, {
            chainId: target.chainId,
            projectId: target.projectId,
            hook: target.hook,
            viewer: address,
          }),
        ])
        if (!activeHook || !isAddressEqual(activeHook, target.hook)) {
          throw new Error(`The shop on ${chainName(target.chainId)} changed. Reopen settings to review again.`)
        }
        if (turnOn && !live.publisherAllowed && (isRevnet || !live.viewerCanGrant)) {
          throw new Error(`This wallet cannot grant Croptop access on ${chainName(target.chainId)}.`)
        }
        if (!live.viewerCanConfigure) {
          throw new Error(`This wallet cannot manage community items on ${chainName(target.chainId)}.`)
        }
        const grant = turnOn && !live.publisherAllowed
          ? await buildPublisherGrantRequest(targetClient, { chainId: target.chainId, owner: live.owner, projectId: target.projectId })
          : null
        return { target, live, grant }
      }))
      const minLabel = `${formatTokenAmount(minimumPrice, pricing.decimals)} ${pricing.symbol}`
      for (const { target, live, grant } of perTarget) {
        // The connected wallet already passed live owner/operator permission checks on this chain.
        const authority = address
        if (grant) {
          batchCalls.push({
            id: `grant:${target.chainId}:${target.projectId}`,
            chainId: target.chainId,
            projectId: target.projectId,
            authority,
            target: grant.address,
            data: encodeFunctionData({ abi: grant.abi, functionName: grant.functionName, args: grant.args }),
            abi: grant.abi,
            functionName: grant.functionName,
            args: grant.args,
            contractName: 'JBPermissions',
            value: 0n,
            label: `Let Croptop add items on ${chainName(target.chainId)}`,
            context: {
              kind: 'grant',
              hook: target.hook,
              owner: live.owner,
              expectedAccount: address,
              isRevnet,
              expectedBitmap: grant.expectedBitmap,
            } satisfies SettingsCallContext,
          })
        }
        const criteria = buildCommunityCriteriaRequest({
          chainId: target.chainId,
          hook: target.hook,
          open: turnOn,
          minimumPrice: turnOn ? minimumPrice : live.minimumPrice,
          maximumSplitPct: turnOn ? shareValue : live.maximumSplitPercent / 1e7,
          minimumTotalSupply: live.minimumTotalSupply || 1,
          maximumTotalSupply: live.maximumTotalSupply,
        })
        batchCalls.push({
          id: `criteria:${target.chainId}:${target.projectId}`,
          chainId: target.chainId,
          projectId: target.projectId,
          authority,
          target: criteria.address,
          data: encodeFunctionData({ abi: criteria.abi, functionName: criteria.functionName, args: criteria.args }),
          abi: criteria.abi,
          functionName: criteria.functionName,
          args: criteria.args,
          contractName: 'CTPublisher',
          value: 0n,
          label: turnOn
            ? `Open community items on ${chainName(target.chainId)} (min ${minLabel}, up to ${shareValue}%)`
            : `Close community items on ${chainName(target.chainId)}`,
          context: {
            kind: turnOn ? 'open' : 'close',
            hook: target.hook,
            owner: live.owner,
            expectedAccount: address,
            isRevnet,
            expectedMinSupply: live.minimumTotalSupply,
            expectedMaxSupply: live.maximumTotalSupply,
            grantIncluded: !!grant,
          } satisfies SettingsCallContext,
        })
      }
      scope = projectBatchScope('community-settings', batchCalls[0].chainId, batchCalls[0].projectId)
      setBatchMode(turnOn ? 'on' : 'off')
      setRunPlan({ mode: turnOn ? 'on' : 'off', steps: batchCalls.map(call => ({ title: call.label ?? '' })) })
      setPreparing(false)
      setBatchPhase('writing')
      const result = await batchRun.run({
        scope,
        action: 'community-settings',
        account: address,
        calls: batchCalls,
        title: turnOn ? 'Open community items' : 'Turn off community items',
        reverify: call => reverifySettingsCall(call, address),
        onProgress: progress => {
          setMessage(progress.message)
          const saved = loadProjectBatch(scope)
          if (saved) setBatch(saved)
        },
      })
      setBatch(result)
      await refresh()
      setBatchPhase(result.status === 'complete' ? 'done' : 'failed')
      setMessage(
        result.status === 'complete'
          ? (turnOn ? 'Community items updated on every selected chain.' : 'Community items turned off on every selected chain.')
          : 'This update is saved. Continue to check its original transactions and any unfinished chains.',
      )
    } catch (error) {
      setPreparing(false)
      const detail = shortError(error, 'Could not prepare this change.')
      if (scope) {
        try {
          const saved = loadProjectBatch(scope)
          if (saved) {
            setBatch(saved)
            setFailure(detail)
            setBatchPhase('failed')
            discard.capture(error)
            return
          }
          setBatch(null)
        } catch {
          // Fall through to form error.
        }
      }
      setRunPlan(null)
      setBatchPhase('idle')
      setMessage(detail)
    }
  }

  const unavailableNames = (reason: CommunitySettingsChainUnavailable['reason']) =>
    linkedChainIds.filter(cid => unavailableByChain.get(cid) === reason).map(chainName)
  const noShopChains = unavailableNames('no-shop')
  const incompatibleChains = unavailableNames('incompatible')
  const noPermissionChains = unavailableNames('no-permission')
  const revnetLockedChains = unavailableNames('revnet-locked')
  const unreadableChains = unavailableNames('unavailable')

  const field = 'input-well mt-2 min-h-[44px] w-full px-3 text-sm tabular-nums'
  const footer = (
    <div className="flex flex-wrap justify-end gap-2">
      {anySelectedOpen && !pendingSaved ? (
        <button type="button" onClick={() => void submit(false)} disabled={busy} className="btn-secondary min-h-[44px] px-5 text-sm">Turn off</button>
      ) : (
        <button type="button" onClick={onClose} disabled={busy} className="btn-secondary min-h-[44px] px-5 text-sm">Cancel</button>
      )}
      <button type="button" onClick={() => void submit(true)} disabled={busy} className="btn-primary min-h-[44px] px-5 text-sm">
        {!isConnected
          ? 'Sign in to continue'
          : pendingSaved
            ? 'Resume saved update'
            : allSelectedOpen
              ? 'Save'
              : anySelectedOpen
                ? 'Save and turn on'
                : 'Turn on'}
      </button>
    </div>
  )

  return (
    <ModalShell title="Community items" subtitle="Let anyone add items to this shop." footer={footer} onClose={onClose} busy={busy} maxWidth="max-w-lg">
      <div className="space-y-5">
        {pendingSaved ? (
          <div className="rounded-lg border border-bluebs-200 bg-bluebs-50 px-3.5 py-2.5 text-xs text-smoke-800">
            An earlier community settings update across {pendingSaved.calls.length} step{pendingSaved.calls.length === 1 ? '' : 's'} is still saved. Resume it to finish or verify its status.
            <div className="mt-2 empty:hidden"><ProjectBatchStartOver batch={pendingSaved} hidden={busy} onDone={startOver} /></div>
          </div>
        ) : null}
        <div className="grid grid-cols-2 gap-3">
          <label className="block">
            <span className="field-label">Minimum price ({pricing.symbol})</span>
            <input inputMode="decimal" value={minimum} placeholder="0" onChange={event => { setMinimum(event.target.value.slice(0, 32)); setMessage(null) }} disabled={busy || !!pendingSaved} className={field} />
          </label>
          <label className="block">
            <span className="field-label">Most a poster keeps (%)</span>
            <input inputMode="decimal" value={maxShare} onChange={event => { setMaxShare(event.target.value.slice(0, 6)); setMessage(null) }} disabled={busy || !!pendingSaved} className={field} />
          </label>
        </div>
        <p className="text-xs text-smoke-500">A minimum price keeps the shop from filling with cheap items.</p>
        {hasPeerChains ? (
          <div className="border-t border-smoke-200 pt-4">
            <div className="flex items-center justify-between gap-2">
              <span className="field-label">Apply on</span>
              {!safeConnected && availableTargets.length > 1 ? (
                <button
                  type="button"
                  disabled={busy || !!runPlan || !!pendingSaved}
                  onClick={toggleAllChains}
                  className="text-xs font-medium text-bluebs-600 underline decoration-bluebs-300 underline-offset-4 hover:text-bluebs-700 disabled:opacity-50"
                >
                  {allManageableSelected ? `Only ${chainName(chainId)}` : 'All chains'}
                </button>
              ) : null}
            </div>
            <div role="group" aria-label="Chains to update community items on" className="mt-2.5 flex min-w-0 flex-wrap gap-2">
              {linkedChainIds.map(cid => {
                const target = availableTargets.find(entry => entry.chainId === cid)
                const manageable = !!target
                const checked = manageable && selectedChains.includes(cid)
                const reason = unavailableByChain.get(cid)
                const title = manageable
                  ? communityOpen(target.status)
                    ? `Community items are open on ${chainName(cid)}.`
                    : `Community items are not open yet on ${chainName(cid)}.`
                  : safeConnected
                    ? 'Safe wallets update one chain at a time.'
                    : checkingPeers
                      ? `Checking ${chainName(cid)}…`
                      : reason === 'no-shop'
                        ? `No compatible shop on ${chainName(cid)}.`
                        : reason === 'incompatible'
                          ? `${chainName(cid)} uses a different shop currency.`
                          : reason === 'revnet-locked'
                            ? `This revnet was launched without community items on ${chainName(cid)}.`
                            : reason === 'no-permission'
                              ? `This wallet cannot manage community items on ${chainName(cid)}.`
                              : `Couldn’t read the shop on ${chainName(cid)}.`
                return (
                  <ChainPillButton
                    key={cid}
                    chainId={cid}
                    selected={checked}
                    size="lg"
                    ariaLabel={chainName(cid)}
                    title={title}
                    disabled={!manageable || busy || !!runPlan || !!pendingSaved}
                    onClick={() => toggleChain(cid)}
                  >
                    <span>{chainName(cid)}</span>
                  </ChainPillButton>
                )
              })}
            </div>
            {safeConnected ? <p className="mt-2 text-xs text-smoke-600">Safe wallets update one chain at a time.</p> : null}
            {checkingPeers ? <p className="mt-2 text-xs text-smoke-600">Checking other chains…</p> : null}
            {closedSelectedNames.length > 0 && openTargets.length > 0 ? (
              <p className="mt-2 text-xs text-smoke-600">Not open yet on {closedSelectedNames.join(', ')}.</p>
            ) : null}
            {noPermissionChains.length > 0 ? (
              <p className="mt-2 text-xs text-smoke-600">This wallet cannot manage community items on {noPermissionChains.join(', ')}.</p>
            ) : null}
            {revnetLockedChains.length > 0 ? (
              <p className="mt-2 text-xs text-smoke-600">Community items cannot be turned on for {revnetLockedChains.join(', ')}.</p>
            ) : null}
            {noShopChains.length > 0 ? (
              <p className="mt-2 text-xs text-smoke-600">No compatible shop on {noShopChains.join(', ')}.</p>
            ) : null}
            {incompatibleChains.length > 0 ? (
              <p className="mt-2 text-xs text-smoke-600">Different shop currency on {incompatibleChains.join(', ')}.</p>
            ) : null}
            {unreadableChains.length > 0 ? (
              <p className="mt-2 text-xs text-smoke-600">Couldn’t read the shop on {unreadableChains.join(', ')}.</p>
            ) : null}
          </div>
        ) : null}
      </div>
      {message && !runPlan && !resumingBatch ? <p role="alert" className="mt-4 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-700">{message}</p> : null}
      {(runPlan && (busy || settled || tx.error || failure)) || (resumingBatch && (busy || settled || failure)) ? (
        <TxProgress
          receiptPending={usingBatch ? batchRun.txProgress.receiptPending : tx.receiptPending}
          relayrProgress={usingBatch ? batchRun.txProgress.relayrProgress : undefined}
          stepsIntro={usingBatch ? batchRun.txProgress.stepsIntro : (tx.isSafe && (runPlan?.steps.length ?? 0) > 1 ? SAFE_ONE_PROPOSAL_INTRO : undefined)}
          open
          title={usingBatch
            ? (batchPhase === 'done'
                ? ((runPlan?.mode ?? batchMode) === 'on' ? 'Community items are on' : 'Community items are off')
                : resumingBatch ? 'Resume community settings' : 'Community items')
            : (tx.phase === 'done'
                ? (runPlan?.mode === 'on' ? 'Community items are on' : 'Community items are off')
                : settled ? 'Proposed to Safe' : 'Community items')}
          rows={!usingBatch && tx.hash ? [{ label: 'Transaction', value: tx.hash, mono: true }] : []}
          steps={runPlan?.steps ?? (pendingSaved?.calls.map(call => ({ title: call.label ?? '' })) ?? [])}
          activeIndex={busy ? (usingBatch ? 0 : tx.step) : -1}
          next={usingBatch && !busy && !settled && (batchPhase === 'failed' || !!failure) && pendingSaved
            ? { label: 'Resume', onClick: () => void resumeSavedBatch() }
            : null}
          busy={busy}
          awaitsReview={usingBatch && busy && !resumingBatch}
          complete={settled}
          status={(usingBatch ? message : tx.notice ?? message) ?? undefined}
          error={(usingBatch ? failure : tx.error ?? message) ?? undefined}
          onClose={() => {
            if (busy) return
            if (settled) { onClose(); return }
            setRunPlan(null)
            setResumingBatch(false)
            setBatchPhase('idle')
            setFailure(null)
            tx.reset()
          }}
        >
          {usingBatch ? <ProjectBatchTransactions batch={batch} active={batchPhase === 'writing'} /> : null}
          {discard.element}
          <ProjectBatchStartOver batch={pendingSaved} hidden={busy || discard.active} onDone={startOver} />
        </TxProgress>
      ) : null}
    </ModalShell>
  )
}
