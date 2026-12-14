'use client'

import type { JBChainId } from '@bananapus/nana-sdk-core'
import {
  isValidElement,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import dynamic from 'next/dynamic'
import { formatUnits } from 'viem'
import { mergeCrossChainActivityGroups, SPLITS_TOTAL_PERCENT } from '@bananapus/nana-sdk-core'
import { useShop721, useShop721Media } from '@/hooks/useShop721'
import { PurchasedItemArtwork, type PurchasedItem } from '@/components/project/PurchasedItemArtwork'
import { shopItemHref } from '@/lib/shop-item-link'
import Image from 'next/image'
import quietIllustration from '@/assets/illustrations/quiet.png'
import { useProjectTokenUnit } from '@/hooks/useProjectTokenUnit'
import { useLoadOnReach } from '@/hooks/useLoadOnReach'
import { useNarrowScreen } from '@/hooks/useNarrowScreen'
import { useLiveFeed } from '@/hooks/useLiveFeed'
import { getProjectActivity, getProjectActivityByProject, type BsActivityEvent } from '@/lib/bendystraw'
import { parseActivityLink } from '@/lib/activity-link'
import { LinkIcon } from './LinkIcon'
import { activityChains, activityOnChain, withoutPartialOldest } from '@/lib/activity-rows'
import { payPayer } from '@/lib/pay-attribution'
import { displayChainName, explorerHostname } from '@/lib/chainDisplay'
import { formatCompactAmount, formatDate, ipfsUrl, timeAgo } from '@/lib/format'
import { memoMedia } from '@/lib/memo-media'
import { ACTIVITY_PAGE_SIZE, ACTIVITY_POLL_MS } from '@/lib/project-activity'
import { useOutsideClose } from '@/hooks/useOutsideClose'
import { ChainIcon } from './ChainIcon'
import { ActorLink } from './ActorLink'
import {
  ActivityAmountLine,
  activityAmountLabel,
  ActivityOnChain,
  activityTitleText,
  actorPrefix,
  type ActivityAmountToken,
} from './ActivityMeta'
import { ProjectTabIcon } from './project/ProjectTabIcon'
import { COMMUNITY_CATEGORY } from '@/lib/community-items'
import {
  type ActivityCategory,
  type ItemMint,
  ItemMintAction,
  ShopTierAction,
  activityAmountToken,
  activityCategory,
  combinedActivityParts,
  groupSameTxEvents,
  projectFeedEvents,
} from './activity-summary'
export {
  type ActivityCategory,
  activityAmountToken,
  activityCategory,
  activityParts,
  combinedActivityParts,
  feedAmountToken,
  groupSameTxEvents,
  isProjectFeedActivity,
  projectFeedEvents,
} from './activity-summary'

const ACTIVITY_CATEGORY_LABELS: Record<ActivityCategory, string> = {
  pay: 'Payments',
  cashOut: 'Cash outs',
  tokenMint: 'Token mints',
  payout: 'Payouts',
  reserved: 'Reserved distributions',
  autoIssue: 'Auto-issuance',
  borrowLoan: 'Loans',
  repayLoan: 'Loan repayments',
  liquidateLoan: 'Liquidations',
  nftMint: 'NFT mints',
  tokenDeploy: 'Token deploys',
  projectCreate: 'Project creation',
  reconfigure: 'Reconfigurations',
  addToBalance: 'Add to balance',
  infoUpdate: 'Info updates',
  ownershipTransfer: 'Ownership transfers',
  addShopItem: 'Shop items added',
  removeShopItem: 'Shop items removed',
  buybackSwap: 'Buyback swaps',
  buybackPool: 'Buyback pools',
  bridgeClaim: 'Bridge claims',
  bridgeSend: 'Bridge sends',
}

function ActivityFilterMenu({ label, name, icon, iconOnly, children }: {
  label: string
  name?: string
  icon?: ReactNode
  /** Show only the icon; the summary's aria-label still names the choice. */
  iconOnly?: boolean
  children: (close: () => void) => ReactNode
}) {
  const root = useRef<HTMLDetailsElement>(null)
  const close = () => {
    if (!root.current) return
    root.current.open = false
    root.current.querySelector('summary')?.focus()
  }
  useOutsideClose(root, () => { if (root.current?.open) root.current.open = false })
  return (
    <details
      ref={root}
      className="group relative z-20 min-w-0"
      onKeyDown={event => {
        if (event.currentTarget.open && event.key === 'Escape') {
          event.preventDefault()
          close()
        }
      }}
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false
      }}
    >
      <summary aria-label={name ? `${name}: ${label}` : undefined} className="flex min-h-11 cursor-pointer list-none select-none items-center gap-2 rounded-md px-3 py-2 text-sm text-smoke-700 transition-colors hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-bluebs-400 [&::-webkit-details-marker]:hidden">
        {icon}{iconOnly ? null : <span className="truncate">{label}</span>}
        <svg
          aria-hidden="true"
          viewBox="0 0 20 20"
          className="h-4 w-4 shrink-0 transition-transform group-open:rotate-180"
          fill="none"
        >
          <path
            d="m6 8 4 4 4-4"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </summary>
      <div className="absolute right-0 top-full mt-1 w-max min-w-44 max-w-[calc(100vw-2rem)] rounded-md border border-smoke-400 bg-white p-2 shadow-lg">
        {children(close)}
      </div>
    </details>
  )
}

function ActivityChainFilter({ chains, selected, onChange }: {
  chains: number[]
  selected: number | null
  onChange: (chain: number | null) => void
}) {
  const chain = selected !== null && chains.includes(selected) ? selected : null
  return (
    <ActivityFilterMenu name="Chain" label={chain === null ? 'All chains' : displayChainName(chain)} iconOnly={chain === null}
      icon={chain === null
        // All chains: every icon, overlapped, the leftmost on top.
        ? <span className="flex shrink-0 -space-x-1">{chains.map((id, index) => (
            <ChainIcon key={id} chainId={id} size={18} className="relative ring-2 ring-white" style={{ zIndex: chains.length - index }} />
          ))}</span>
        : <ChainIcon chainId={chain} size={18} className="shrink-0" />}>
      {close => (
        <div role="group" aria-label="Filter activity by chain" onKeyDown={event => {
          const buttons = Array.from(event.currentTarget.querySelectorAll('button'))
          const at = buttons.indexOf(event.target as HTMLButtonElement)
          if (at < 0) return
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            buttons[(at + (event.key === 'ArrowDown' ? 1 : buttons.length - 1)) % buttons.length].focus()
          }
        }}>
          {[null, ...chains].map(id => (
            <button type="button" key={id ?? 'all'} aria-pressed={chain === id}
              onClick={() => { onChange(id); close() }}
              className={`flex min-h-11 w-full items-center gap-2 rounded-sm px-3 py-2 text-left text-sm text-smoke-700 hover:bg-smoke-100 focus-visible:ring-2 focus-visible:ring-bluebs-400 ${chain === id ? 'bg-smoke-100 font-medium text-ink' : ''}`}>
              {id !== null ? <ChainIcon chainId={id} size={20} /> : null}
              {id === null ? 'All chains' : displayChainName(id)}
            </button>
          ))}
        </div>
      )}
    </ActivityFilterMenu>
  )
}

function ActivityTypeFilter({
  categories,
  selected,
  onChange,
}: {
  categories: ActivityCategory[]
  selected: Set<ActivityCategory> | null
  onChange: (next: Set<ActivityCategory> | null) => void
}) {
  if (categories.length < 2) return null
  const selectedLabel =
    selected === null
      ? 'All'
      : selected.size === 1
        ? ACTIVITY_CATEGORY_LABELS[[...selected][0]]
        : `${selected.size} events`

  const toggle = (category: ActivityCategory) => {
    const next = selected === null ? new Set(categories) : new Set(selected)
    if (next.has(category)) next.delete(category)
    else next.add(category)
    onChange(next.size === categories.length ? null : next)
  }

  return (
    <ActivityFilterMenu label={selectedLabel}>
      {() => <>
        <label className="flex cursor-pointer items-center gap-2 border-b border-smoke-200 px-1 py-2 text-sm text-smoke-700">
          <input
            type="checkbox"
            checked={selected === null}
            onChange={() => onChange(selected === null ? new Set() : null)}
          />
          All
        </label>
        {categories.map(category => (
          <label
            key={category}
            className="flex cursor-pointer items-center gap-2 px-1 py-2 text-sm text-smoke-700"
          >
            <input
              type="checkbox"
              checked={selected === null || selected.has(category)}
              onChange={() => toggle(category)}
            />
            {ACTIVITY_CATEGORY_LABELS[category]}
          </label>
        ))}
      </>}
    </ActivityFilterMenu>
  )
}

/**
 * What each event's bullet actually says, per type — the fields the renderer
 * interpolates and nothing chain-local (pool ids, callers, tx hashes differ
 * per chain for the same relayed action and must not block a merge).
 */
function eventDisplaySignature(event: BsActivityEvent): string {
  if (event.payEvent) {
    const pay = event.payEvent
    // The same transaction origin may have paid through different contracts on each chain.
    return JSON.stringify(['pay', pay.amount, pay.newlyIssuedTokenCount, pay.beneficiary?.toLowerCase(),
      payPayer(pay, event.from, event.chainId)?.kind, pay.caller?.toLowerCase(),
      pay.feeFromProject, pay.distributionFromProjectId, pay.memo ?? ''])
  }
  if (event.cashOutTokensEvent)
    return `cashOut:${event.cashOutTokensEvent.cashOutCount}:${event.cashOutTokensEvent.beneficiary}`
  if (event.projectCreateEvent) return 'create'
  if (event.addToBalanceEvent)
    return `addToBalance:${event.addToBalanceEvent.amount}:${event.addToBalanceEvent.memo ?? ''}`
  if (event.mintTokensEvent)
    return `mint:${event.mintTokensEvent.beneficiaryTokenCount}:${event.mintTokensEvent.beneficiary}`
  // Payout receipts link to chain-local destinations and fee/token amounts.
  if (event.sendPayoutsEvent || event.sendPayoutToSplitEvent) return `payout:${event.chainId}:${event.id}`
  if (event.sendReservedTokensToSplitsEvent)
    return `reserved:${event.sendReservedTokensToSplitsEvent.tokenCount}`
  if (event.sendReservedTokensToSplitEvent)
    return `reservedSplit:${event.sendReservedTokensToSplitEvent.tokenCount}:${event.sendReservedTokensToSplitEvent.beneficiary}:${event.sendReservedTokensToSplitEvent.splitProjectId}`
  if (event.autoIssueEvent)
    return `autoIssue:${event.autoIssueEvent.count}:${event.autoIssueEvent.beneficiary}`
  if (event.borrowLoanEvent)
    return `borrow:${event.borrowLoanEvent.collateral}:${event.borrowLoanEvent.borrowAmount}`
  if (event.repayLoanEvent) return `repay:${event.repayLoanEvent.repayBorrowAmount}`
  if (event.liquidateLoanEvent) return `liquidate:${event.liquidateLoanEvent.collateral}`
  // A purchased tier links to one chain's shop, even when a collection has the same address elsewhere.
  if (event.mintNftEvent) return `mintNft:${event.chainId}:${event.mintNftEvent.tierId}`
  if (event.deployErc20Event) return `erc20:${event.deployErc20Event.symbol}`
  if (event.setUriEvent) return 'setUri'
  if (event.projectTransferEvent) return `transfer:${event.projectTransferEvent.owner}`
  if (event.operatorPermissionsSetEvent)
    return `permissions:${event.operatorPermissionsSetEvent.operator}:${event.operatorPermissionsSetEvent.isRevnetOperator}`
  if (event.rulesetQueuedEvent) return 'rulesetQueued'
  if (event.addNftTierEvent) return `addTier:${event.addNftTierEvent.tierId}`
  if (event.removeNftTierEvent) return `removeTier:${event.removeNftTierEvent.tierId}`
  if (event.swapEvent)
    return `swap:${event.swapEvent.direction}:${event.swapEvent.projectTokenAmount}`
  if (event.buybackPoolEvent) return 'buybackPool'
  if (event.bridgeClaimEvent)
    return `bridgeClaim:${event.bridgeClaimEvent.peerChainId}:${event.bridgeClaimEvent.projectTokenCount}`
  if (event.bridgeToOutboxEvent)
    return `bridgeSend:${event.bridgeToOutboxEvent.caller}:${event.bridgeToOutboxEvent.peerChainId}:${event.bridgeToOutboxEvent.projectTokenCount}`
  return 'other'
}

export type CrossChainGroup<T extends BsActivityEvent> = {
  group: T[]
  /** Every chain this action ran on; the first is the group's home chain. */
  chains: { chainId: number; txHash: string }[]
}

/**
 * Folds same-tx groups that say the same thing by the same actor on OTHER
 * chains into one item — a relayed deploy or setup runs once per chain and
 * should read as one action, the way it was authored.
 */
export function mergeCrossChainGroups<T extends BsActivityEvent>(
  groups: T[][],
): CrossChainGroup<T>[] {
  return mergeCrossChainActivityGroups(groups.map(group => ({
    value: group,
    signature: `${group[0].from}|${group
      .map(eventDisplaySignature)
      .sort()
      .join('||')}`,
    chainId: group[0].chainId,
    txHash: group[0].txHash,
    timestamp: group[0].timestamp,
  }))).map(({ value: group, chains }) => ({ group, chains }))
}

function paymentBeneficiaries(group: BsActivityEvent[]) {
  return new Set(group.flatMap(({ payEvent }) => payEvent ? [payEvent.beneficiary.toLowerCase()] : []))
}

function boughtWithPayment(mint: ItemMint, beneficiaries: ReadonlySet<string>) {
  return beneficiaries.has(mint.beneficiary.toLowerCase()) && BigInt(mint.totalAmountPaid) > 0n
}

/** The activity index groups these mint logs with payments on the same chain and project in the same transaction. */
function ProjectItemMints({ group, isRevnet }: { group: BsActivityEvent[]; isRevnet: boolean }) {
  const { chainId, projectId } = group[0]
  const { data: shop } = useShop721(chainId as JBChainId, projectId, isRevnet)
  const { data: media } = useShop721Media(chainId as JBChainId, shop)
  const beneficiaries = paymentBeneficiaries(group)
  const purchased = new Map<string, PurchasedItem>()
  const tokens = new Set<string>()
  const bullets: ReactNode[] = []
  const splitTiers = new Set<number>()
  const mints = group.flatMap(event => event.mintNftEvent ? [event.mintNftEvent] : [])

  for (const mint of mints) {
    const tierId = Number(mint.tierId)
    const collection = mint.hook?.toLowerCase()
    const key = `${collection}:${mint.tokenId}`
    if (tokens.has(key)) continue
    tokens.add(key)
    const matchesShop = !!shop && collection === shop.hook.toLowerCase()
    const tier = matchesShop ? shop.tiers.find(entry => entry.id === tierId) : undefined
    const artwork = tier ? media?.[tierId] : undefined
    const name = artwork?.name || tier?.name
    if (collection && boughtWithPayment(mint, beneficiaries)) {
      const href = shopItemHref(chainId, projectId, collection, tierId)
      const existing = purchased.get(href)
      if (existing) existing.quantity++
      else purchased.set(href, { tierId, href, quantity: 1, name: name || `Shop item #${tierId}`, image: artwork?.image })
    } else {
      bullets.push(<li key={key} className={ACTION_BULLET_CLASS}>minted shop item #{tierId}{name ? ` (${name})` : ''}</li>)
    }
    if (shop && tier && tier.splitPercent > 0 && !splitTiers.has(tierId)) {
      splitTiers.add(tierId)
      // Mint repeats the whole payment on every token, so its amount is only attributable to a single mint.
      const amount = mints.length === 1 && formatCompactAmount(Number(formatUnits(
        BigInt(mint.totalAmountPaid) * BigInt(tier.splitPercent) / BigInt(SPLITS_TOTAL_PERCENT), shop.pricing.decimals,
      )))
      bullets.push(<li key={`split:${tierId}`} className={ACTION_BULLET_CLASS}>
        {amount ? <><span className="font-medium">{amount} {shop.pricing.symbol}</span> ({tier.splitPercent / 1e7}%) sent to item recipients</>
          : <>{tier.splitPercent / 1e7}% of item #{tierId} sales goes to item recipients</>}
      </li>)
    }
  }
  return <>
    {purchased.size > 0 ? <li><PurchasedItemArtwork compact items={[...purchased.values()]} /></li> : null}
    {bullets}
  </>
}

/** Names the shop item that was added or removed only when the transaction proves it belongs to the active shop. */
function ProjectShopTierAction({
  group,
  chainId,
  projectId,
  isRevnet,
  kind,
  tierId,
  category,
}: {
  group: BsActivityEvent[]
  chainId: number
  projectId: number
  isRevnet: boolean
  kind: 'add' | 'remove'
  tierId: number
  category?: number | null
}) {
  const { data: shop } = useShop721(chainId as JBChainId, projectId, isRevnet)
  const { data: media } = useShop721Media(chainId as JBChainId, shop)
  const mintHook = group.find(entry => entry.mintNftEvent && Number(entry.mintNftEvent.tierId) === tierId)?.mintNftEvent?.hook?.toLowerCase()
  const matchesShop = !!shop && !!mintHook && mintHook === shop.hook.toLowerCase()
  const tier = matchesShop ? shop.tiers.find(entry => entry.id === tierId) : undefined
  const name = tier ? (media?.[tierId]?.name || tier.name) : undefined
  const suffix = kind === 'add' && category === COMMUNITY_CATEGORY ? ' to Community' : ''
  return (
    <li className={ACTION_BULLET_CLASS}>
      {kind === 'add' ? 'added' : 'removed'} {name ? <span className="font-medium">{name}</span> : `shop item #${tierId}`}{suffix}
    </li>
  )
}

const ActivityShare = dynamic(() => import('./ActivityShare').then(module => module.ActivityShare), { ssr: false })
const SharedActivity = dynamic(() => import('./SharedActivity').then(module => module.SharedActivity), { ssr: false })

const ACTION_BULLET_CLASS =
  "relative break-words pl-3.5 before:absolute before:left-0 before:top-[5px] before:h-1.5 before:w-1.5 before:rounded-full before:bg-smoke-300 before:content-['']"

function txUrl(chainId: number, txHash: string): string | null {
  const host = explorerHostname(chainId)
  return host ? `https://${host}/tx/${txHash}` : null
}

function Row({
  group,
  chains,
  tokenUnit,
  accountingToken,
  isRevnet,
  project,
}: {
  group: BsActivityEvent[]
  /** The project page this row belongs to: set, the row offers its own share link. */
  project?: { chainId: number; projectId: number }
  /** Every chain this action ran on; defaults to the group's own chain. */
  chains?: { chainId: number; txHash: string }[]
  isRevnet?: boolean
  tokenUnit: string
  accountingToken?: Omit<ActivityAmountToken, 'raw'> | null
}) {
  const event = group[0]
  const {
    actor,
    actions,
    direction,
    kind,
    headline,
    memo,
    amountUsd,
    amountRaw,
    amountAsset,
    attribution,
  } = combinedActivityParts(group, tokenUnit)
  const link = txUrl(event.chainId, event.txHash)
  // A note may end in a pinned picture's link: the feed shows the picture, not the link.
  const note = memoMedia(memo ?? '')
  const noteMedia = ipfsUrl(note.mediaUri)
  const relativeTime = timeAgo(event.timestamp)
  const actorNode = <ActorLink actor={actor} />
  const amountToken = activityAmountToken(amountRaw, amountAsset, accountingToken, event.chainId)
  // No amount and no flow tag = nothing for the title slot; the actor takes
  // its place (bare, no "to/from/by") instead of leaving a blank line.
  const hasTitle =
    activityAmountLabel(amountUsd, amountToken) !== null || kind !== null
  const firstMint = actions.findIndex(action => isValidElement(action) && action.type === ItemMintAction)
  const alsoOn = (chains ?? []).filter(chain => chain.chainId !== event.chainId)
  const [sharing, setSharing] = useState(false)
  const shareTitle = activityTitleText({ amountUsd, amountToken, direction, kind, headline }) ?? 'Activity'

  return (
    <li className="flex gap-3 py-3.5">
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2 text-xs text-smoke-500">
          {/* One shape for every row: the flow cluster left with "time on
              <chain>" right, the prefixed actor below, then the memo headline
              and the actions as fine-print bullets. */}
          <span className="flex min-w-0 items-center gap-1.5">
            {hasTitle ? (
              <ActivityAmountLine
                amountUsd={amountUsd}
                amountToken={amountToken}
                direction={direction}
                kind={kind}
                headline={headline}
              />
            ) : (
              <span className="min-w-0 truncate">{actorNode}</span>
            )}
            {project ? (
              <button type="button" onClick={() => setSharing(true)} aria-label={`Share ${shareTitle}`} title="Share"
                className="-m-1.5 inline-flex shrink-0 p-1.5 text-smoke-400 hover:text-bluebs-600 focus-visible:text-bluebs-600">
                <LinkIcon size={14} />
              </button>
            ) : null}
          </span>
          <span className="flex shrink-0 items-center gap-1.5">
            {link ? (
              <a
                href={link}
                target="_blank"
                rel="noopener noreferrer"
                title={formatDate(event.timestamp)}
                className="hover:text-ink hover:underline"
                suppressHydrationWarning
              >
                {relativeTime === 'now' ? 'now' : `${relativeTime} ago`}
              </a>
            ) : (
              <span title={formatDate(event.timestamp)} suppressHydrationWarning>
                {relativeTime === 'now' ? 'now' : `${relativeTime} ago`}
              </span>
            )}
            <ActivityOnChain
              chainId={event.chainId}
              txHash={event.txHash}
              also={alsoOn}
            />
          </span>
        </div>
        {!hasTitle ? null : attribution !== undefined ? (
          // A payment says only what the event proves; it wraps rather than
          // truncating so both named wallets stay readable.
          attribution ? (
            <p className="mt-1 break-words text-xs text-smoke-500">{attribution}</p>
          ) : null
        ) : (
          <p className="mt-1 flex min-w-0 items-center gap-1 text-xs text-smoke-500">
            {actorPrefix(direction)} <span className="min-w-0 truncate">{actorNode}</span>
          </p>
        )}
        {note.text ? (
          <p className="mt-3 break-words text-sm leading-relaxed text-ink">
            “{note.text}”
          </p>
        ) : null}
        {noteMedia ? (
          // eslint-disable-next-line @next/next/no-img-element -- pinned by the payer, any size
          <img src={noteMedia} alt="" loading="lazy" className={`${note.text ? 'mt-2' : 'mt-3'} max-h-40 max-w-full rounded-lg`} />
        ) : null}
{/* A signal's chip and line already say what happened: no bullet repeats it. */}
        {kind === 'Signal' && actions.length === 1 ? null : (
        <ul className={`${memo ? 'mt-2' : 'mt-3'} space-y-0.5 text-xs text-smoke-500`}>
          {/* Hand-rolled markers: the dot sits flush left while wrapped
              lines keep hanging-indent alignment with the first line's text. */}
          {actions.map((action, index) =>
            isRevnet !== undefined && isValidElement(action) && action.type === ItemMintAction ? (
              index === firstMint ? <ProjectItemMints key={index} group={group} isRevnet={isRevnet} /> : null
            ) : isRevnet !== undefined && isValidElement<{ kind: 'add' | 'remove'; tierId: number; category?: number | null }>(action) && action.type === ShopTierAction ? (
              <ProjectShopTierAction key={index} group={group} chainId={event.chainId} projectId={event.projectId} isRevnet={isRevnet} {...action.props} />
            ) : (
              <li key={index} className={ACTION_BULLET_CLASS}>
                {action}
              </li>
            ),
          )}
        </ul>
        )}
      </div>
      {sharing && project ? (
        <ActivityShare projectChainId={project.chainId} projectId={project.projectId} chainId={event.chainId}
          txHash={event.txHash} title={shareTitle} onClose={() => setSharing(false)} />
      ) : null}
    </li>
  )
}


export function ActivityList({
  events,
  chainId,
  projectId,
  suckerGroupId,
  accountingToken,
  isRevnet,
  error = false,
  total,
  initialEventsUpdatedAt,
}: {
  events: BsActivityEvent[]
  chainId: JBChainId
  projectId: number
  suckerGroupId?: string | null
  /**
   * Set when the project's verified deployments agree on one accounting-token
   * kind — rows then show raw token amounts instead of indexed USD.
   */
  accountingToken?: Omit<ActivityAmountToken, 'raw'> | null
  /** Set on the project page so item mints can name the item and its split share. */
  isRevnet?: boolean
  error?: boolean
  /** Rows matching the feed's filter, of which `events` is the newest page. Category filters
   *  apply only to what is LOADED, so without this a populated category renders as empty. */
  total?: number
  /** Successful server read time (epoch ms), including a verified empty page. */
  initialEventsUpdatedAt?: number
}) {
  const feed = useLiveFeed({
    initial: events,
    initialTotal: total ?? events.length,
    updatedAt: error ? undefined : initialEventsUpdatedAt,
    pollMs: ACTIVITY_POLL_MS,
    pollKey: `${chainId}:${projectId}:${suckerGroupId ?? ''}:${error}`,
    read: async (offset, signal) => {
      const page = await (suckerGroupId
        ? getProjectActivity(suckerGroupId, ACTIVITY_PAGE_SIZE, chainId, offset, { signal })
        : getProjectActivityByProject(chainId, projectId, ACTIVITY_PAGE_SIZE, offset, { signal }))
      return { items: page.items, total: page.totalCount }
    },
    failure: 'Could not load more activity. Try again.',
  })
  const liveEvents = feed.items
  const liveTotal = feed.total
  const liveError = error && !feed.refreshed
  const [selectedCategories, setSelectedCategories] =
    useState<Set<ActivityCategory> | null>(null)

  const [selectedChain, setSelectedChain] = useState<number | null>(null)

  // A transaction cut by the page boundary waits for the next page, so its row is never half of it.
  const moreToLoad = liveEvents.length < liveTotal
  const wholeEvents = withoutPartialOldest(liveEvents, moreToLoad)
  // Every loaded event shares one moment: nothing is whole yet, so read on rather than show a part.
  const readOn = moreToLoad && liveEvents.length > 0 && wholeEvents.length === 0 && !feed.loading && !feed.error
  const loadMore = feed.loadMore
  const phone = useNarrowScreen()
  const loadOnReach = useLoadOnReach<HTMLDivElement>(
    () => { if (!feed.loading && !feed.error) void loadMore() },
    phone && liveEvents.length < liveTotal && !feed.error,
    liveEvents.length,
  )
  useEffect(() => {
    if (readOn) void loadMore()
  }, [readOn, loadMore, liveEvents.length])
  const everyChainEvents = projectFeedEvents(wholeEvents)
  const chains = activityChains(everyChainEvents)
  const projectEvents = activityOnChain(everyChainEvents, selectedChain)
  const categories: ActivityCategory[] = []
  projectEvents.forEach(event => {
    const category = activityCategory(event)
    if (category && !categories.includes(category)) categories.push(category)
  })
  const visible = groupSameTxEvents(projectEvents).flatMap(group => {
    if (!selectedCategories) return [group]
    // The items bought are part of the payment even when the filter hides standalone NFT mints.
    const beneficiaries = selectedCategories.has('pay') ? paymentBeneficiaries(group) : null
    const matching = group.filter(event => {
      const category = activityCategory(event)
      return (category && selectedCategories.has(category)) ||
        (beneficiaries && event.mintNftEvent && boughtWithPayment(event.mintNftEvent, beneficiaries))
    })
    return matching.length ? [matching] : []
  })
  const tokenUnit = useProjectTokenUnit(chainId, projectId)
  // A shared row's link (`?activity=`) opens that row over the page; its dialog loads only then.
  const [sharedLink, setSharedLink] = useState<ReturnType<typeof parseActivityLink>>(null)
  useEffect(() => { setSharedLink(parseActivityLink(new URLSearchParams(globalThis.location?.search ?? ''))) }, [])
  const header = (
    <div className="mb-3 flex items-center justify-end gap-3 min-[801px]:justify-between">
      {sharedLink ? <SharedActivity link={sharedLink} projectId={projectId} suckerGroupId={suckerGroupId} onClose={() => setSharedLink(null)} render={group => (
        <Row group={group} project={{ chainId, projectId }} tokenUnit={tokenUnit} accountingToken={accountingToken} isRevnet={isRevnet} />
      )} /> : null}
      {/* Same voice as the project tabs. Hidden below 801px where the Latest tab sits directly above. */}
      <h2 className="hidden items-center gap-2 font-agrandir text-sm font-medium text-ink min-[801px]:flex">
        <ProjectTabIcon label="Activity" />
        Latest
      </h2>
      <div className="flex min-w-0 flex-wrap items-center justify-end gap-1">
        {chains.length > 1 ? (
          <ActivityChainFilter chains={chains} selected={selectedChain} onChange={setSelectedChain} />
        ) : null}
        <ActivityTypeFilter
          categories={categories}
          selected={selectedCategories}
          onChange={setSelectedCategories}
        />
      </div>
    </div>
  )

  if (projectEvents.length === 0 && !moreToLoad) {
    if (liveError) {
      return (
        <div>
          {header}
          <div className="flex min-h-[180px] items-center justify-center rounded-xl border border-dashed border-red-300 p-5 text-sm text-red-700">
            Activity is temporarily unavailable. No events are being hidden as
            an empty history.
          </div>
        </div>
      )
    }
    return (
      <div>
        {header}
        <div className="flex min-h-[180px] items-center justify-center rounded-xl border border-dashed border-smoke-300 p-5">
          <Image
            src={quietIllustration}
            alt=""
            sizes="128px"
            className="h-32 w-32 object-contain"
            aria-hidden
          />
          <span className="sr-only">No activity yet.</span>
        </div>
      </div>
    )
  }

  return (
    <div className={visible.length ? "grid grow grid-rows-[auto_minmax(0,1fr)_auto]" : undefined}>
      {header}
      {visible.length ? (
        // The desktop cap sets the list’s natural size. A taller tab stretches its grid row past that cap.
        // Phones show the feed as the whole Latest tab: it is part of the page and loads more at its end.
        <ul className="divide-y divide-smoke-100 py-1 min-[801px]:overflow-y-auto min-[801px]:pr-6 min-[801px]:[scrollbar-gutter:stable] min-[801px]:min-h-full min-[801px]:max-h-[max(780px,82vh)]">
          {mergeCrossChainGroups(visible).map(({ group, chains }) => (
            <Row
              key={group[0].id}
              group={group}
              project={{ chainId, projectId }}
              chains={chains}
              tokenUnit={tokenUnit}
              accountingToken={accountingToken}
              isRevnet={isRevnet}
            />
          ))}
        </ul>
      ) : (
        <div className="flex min-h-[180px] items-center justify-center rounded-xl border border-dashed border-smoke-300 p-5 text-sm text-smoke-500">
          {liveEvents.length < liveTotal
            ? 'No activity matches this filter in the rows loaded so far.'
            : 'No activity matches this filter.'}
        </div>
      )}
      {liveEvents.length < liveTotal ? (
        <div ref={loadOnReach} className="mt-3 flex flex-col items-start gap-2">
          {/* Phones load the next page on reaching it; the button stays as the retry after a failure. */}
          <button
            onClick={() => void feed.loadMore()}
            disabled={feed.loading}
            title={`${liveEvents.length} of ${liveTotal} loaded`}
            className={`min-h-[32px] text-xs font-medium text-smoke-700 underline underline-offset-2 hover:text-ink disabled:opacity-60${feed.error ? '' : ' max-[800px]:hidden'}`}
          >
            {feed.loading ? 'Loading…' : 'more'}
          </button>
          {feed.error ? (
            <p className="text-xs text-crush-600">{feed.error}</p>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
