'use client'

import type { JBChainId } from '@bananapus/nana-sdk-core'
import {
  isValidElement,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { formatUnits, zeroAddress, type Address } from 'viem'
import { mergeCrossChainActivityGroups, SPLITS_TOTAL_PERCENT } from '@bananapus/nana-sdk-core'
import { useShop721, useShop721Media } from '@/hooks/useShop721'
import { PurchasedItemArtwork, type PurchasedItem } from '@/components/project/PurchasedItemArtwork'
import { shopItemHref } from '@/lib/shop-item-link'
import Image from 'next/image'
import quietIllustration from '@/assets/illustrations/quiet.png'
import { useProjectTokenUnit } from '@/hooks/useProjectTokenUnit'
import { useLiveFeed } from '@/hooks/useLiveFeed'
import {
  getProjectActivity,
  getProjectActivityByProject,
  type BsActivityEvent,
  type EventToken,
} from '@/lib/bendystraw'
import { activityChains, activityOnChain, sameTxKey, withoutPartialOldest } from '@/lib/activity-rows'
import { payAttribution, payPayer, type PayPayer } from '@/lib/pay-attribution'
import { knownTokenSymbol } from '@/lib/token-symbol'
import { displayChainName, explorerHostname } from '@/lib/chainDisplay'
import {
  formatCompactAmount,
  formatCompactTokenAmount,
  formatDate,
  timeAgo,
} from '@/lib/format'
import { chainName, toUrn } from '@/lib/urn'
import Link from 'next/link'
import { isStickyHook } from '@/lib/sticky'
import { ACTIVITY_PAGE_SIZE, ACTIVITY_POLL_MS } from '@/lib/project-activity'
import { StickyRecipient } from '@/components/project/StickyRecipient'
import { useOutsideClose } from '@/hooks/useOutsideClose'
import { ChainIcon } from './ChainIcon'
import { ActorLink } from './ActorLink'
import {
  ActivityAmountLine,
  activityAmountLabel,
  ActivityOnChain,
  actorPrefix,
  type ActivityAmountToken,
  type ActivityHeadline,
} from './ActivityMeta'
import { ProjectTabIcon } from './project/ProjectTabIcon'

export type ActivityCategory =
  | 'pay'
  | 'cashOut'
  | 'tokenMint'
  | 'payout'
  | 'reserved'
  | 'autoIssue'
  | 'borrowLoan'
  | 'repayLoan'
  | 'liquidateLoan'
  | 'nftMint'
  | 'tokenDeploy'
  | 'projectCreate'
  | 'reconfigure'
  | 'addToBalance'
  | 'infoUpdate'
  | 'ownershipTransfer'
  | 'addShopItem'
  | 'removeShopItem'
  | 'buybackSwap'
  | 'buybackPool'
  | 'bridgeClaim'
  | 'bridgeSend'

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

export function activityCategory(event: BsActivityEvent): ActivityCategory | null {
  if (event.payEvent) return 'pay'
  if (event.cashOutTokensEvent) return 'cashOut'
  if (event.addToBalanceEvent) return 'addToBalance'
  if (event.mintTokensEvent) return 'tokenMint'
  if (event.sendPayoutsEvent) return 'payout'
  if (event.sendReservedTokensToSplitsEvent) return 'reserved'
  if (event.sendReservedTokensToSplitEvent) return 'reserved'
  if (event.autoIssueEvent) return 'autoIssue'
  if (event.borrowLoanEvent) return 'borrowLoan'
  if (event.repayLoanEvent) return 'repayLoan'
  if (event.liquidateLoanEvent) return 'liquidateLoan'
  if (event.mintNftEvent) return 'nftMint'
  if (event.deployErc20Event) return 'tokenDeploy'
  if (event.projectCreateEvent) return 'projectCreate'
  if (event.rulesetQueuedEvent) return 'reconfigure'
  if (event.setUriEvent) return 'infoUpdate'
  if (event.projectTransferEvent) return 'ownershipTransfer'
  if (event.addNftTierEvent) return 'addShopItem'
  if (event.removeNftTierEvent) return 'removeShopItem'
  if (event.swapEvent) return 'buybackSwap'
  if (event.buybackPoolEvent) return 'buybackPool'
  if (event.bridgeClaimEvent) return 'bridgeClaim'
  if (event.bridgeToOutboxEvent) return 'bridgeSend'
  return null
}

function ActivityFilterMenu({ label, name, icon, children }: {
  label: string
  name?: string
  icon?: ReactNode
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
        {icon}<span className="truncate">{label}</span>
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
    <ActivityFilterMenu name="Chain" label={chain === null ? 'All chains' : displayChainName(chain)}
      icon={chain === null ? undefined : <ChainIcon chainId={chain} size={18} className="shrink-0" />}>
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

/** Holder permission grants are useful in account history, not project feeds. */
export function isProjectFeedActivity(event: BsActivityEvent): boolean {
  return (
    !event.operatorPermissionsSetEvent &&
    !!(
      event.payEvent ||
      event.cashOutTokensEvent ||
      event.projectCreateEvent ||
      event.addToBalanceEvent ||
      event.mintTokensEvent ||
      event.deployErc20Event ||
      event.sendPayoutsEvent ||
      event.sendReservedTokensToSplitsEvent ||
      event.autoIssueEvent ||
      event.borrowLoanEvent ||
      event.repayLoanEvent ||
      event.liquidateLoanEvent ||
      event.mintNftEvent ||
      event.setUriEvent ||
      event.projectTransferEvent ||
      event.rulesetQueuedEvent ||
      event.addNftTierEvent ||
      event.removeNftTierEvent ||
      event.swapEvent ||
      event.buybackPoolEvent ||
      event.bridgeClaimEvent ||
      event.bridgeToOutboxEvent
    )
  )
}

/**
 * A sucker cashes out its own tokens inside a bridge send (`prepare`); the send's row says what
 * happened, so that cash out never makes a row or a fragment.
 */
function withoutBridgeCashOuts<T extends BsActivityEvent>(events: readonly T[]): T[] {
  const sends = new Set(
    events.flatMap(event =>
      event.bridgeToOutboxEvent
        ? [`${sameTxKey(event)}:${event.bridgeToOutboxEvent.sucker.toLowerCase()}`]
        : [],
    ),
  )
  return events.filter(
    event =>
      !(
        event.cashOutTokensEvent?.holder &&
        sends.has(`${sameTxKey(event)}:${event.cashOutTokensEvent.holder.toLowerCase()}`)
      ),
  )
}

/**
 * The project feed's rows: feed events plus the reserved-split receipts whose
 * distribution is loaded — they become that row's bullets. A receipt on its
 * own never makes a row here.
 */
export function projectFeedEvents<T extends BsActivityEvent>(events: T[]): T[] {
  const distributions = new Set(
    events.filter(event => event.sendReservedTokensToSplitsEvent).map(sameTxKey),
  )
  return withoutBridgeCashOuts(events).filter(event =>
    event.sendReservedTokensToSplitEvent
      ? distributions.has(sameTxKey(event))
      : isProjectFeedActivity(event),
  )
}

/**
 * Reading order for a same-tx group's action fragments — the primary event
 * (first present) also supplies the row's actor, amount, direction, and memo.
 * A buyback pay reads "paid into the project, bought … via the buyback pool,
 * and minted …" instead of three separate rows.
 */
const GROUP_ORDER: ActivityCategory[] = [
  'projectCreate',
  // A loan or a bridge claim is its transaction's row, by its own account; the deposit or mint
  // inside it reads after it.
  'borrowLoan',
  'repayLoan',
  'liquidateLoan',
  'bridgeClaim',
  'pay',
  'addToBalance',
  'nftMint',
  'cashOut',
  'buybackSwap',
  'tokenMint',
  'autoIssue',
  'bridgeSend',
]

function groupRank(event: BsActivityEvent): number {
  // Reserved-split receipts follow the distribution they belong to.
  if (event.sendReservedTokensToSplitEvent) return GROUP_ORDER.length + 1
  const category = activityCategory(event)
  const rank = category ? GROUP_ORDER.indexOf(category) : -1
  return rank === -1 ? GROUP_ORDER.length : rank
}

function splitTokenCount(event: BsActivityEvent): bigint {
  try {
    return BigInt(event.sendReservedTokensToSplitEvent?.tokenCount ?? '0')
  } catch {
    return 0n
  }
}

/**
 * Collapse events that belong to one transaction (on one chain, for one
 * project) into a single feed line item. Order is preserved: a group sits
 * where its newest member sat.
 */
export function groupSameTxEvents<T extends BsActivityEvent>(events: readonly T[]): T[][] {
  const groups = new Map<string, T[]>()
  const order: T[][] = []
  // Every feed groups through here, so none of them shows a bridge send's inner cash out.
  for (const event of withoutBridgeCashOuts(events)) {
    const key = sameTxKey(event)
    const group = groups.get(key)
    if (group) group.push(event)
    else {
      const fresh = [event]
      groups.set(key, fresh)
      order.push(fresh)
    }
  }
  return order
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
  if (event.sendPayoutsEvent) return `payouts:${event.sendPayoutsEvent.amountPaidOut}`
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

function joinActionNodes(actions: ReactNode[]): ReactNode {
  if (actions.length === 1) return actions[0]
  return actions.map((action, index) => (
    <span key={index}>
      {index === 0 ? null : index === actions.length - 1 ? (
        actions.length === 2 ? ' and ' : ', and '
      ) : (
        ', '
      )}
      {action}
    </span>
  ))
}

/**
 * "40" or "12.5" when the mint count reads as the reserved-rate remint of the
 * swap output (0 < mint < swap); null when the pair doesn't fit that shape.
 */
function reservePercentLabel(
  swapRaw: string,
  mintRaw: string,
): string | null {
  try {
    const swap = BigInt(swapRaw)
    const mint = BigInt(mintRaw)
    if (swap <= 0n || mint <= 0n || mint >= swap) return null
    const tenths = Number(((swap - mint) * 1000n) / swap)
    return tenths % 10 === 0 ? String(tenths / 10) : (tenths / 10).toFixed(1)
  } catch {
    return null
  }
}

/**
 * A payment row's attribution line, from indexed evidence only: "Paid by
 * Alice", "Paid by Alice, tokens to Bob", "Paid by project #N" for a fee or
 * distribution the project funded, "Via Juicebox Router, tokens to Bob",
 * "Via <intermediary>", or "Tokens to Bob" alone when no payer is proven.
 * With no minted-token evidence the recipient reads "beneficiary Bob"
 * instead of claiming a delivery. Renders nothing when no role is known.
 */
function PayAttributionLine({
  payer,
  tokensTo,
  beneficiary,
  chainId,
}: {
  payer: PayPayer | null
  tokensTo: string | null
  beneficiary?: string
  chainId: number
}) {
  const recipient = tokensTo ?? beneficiary
  if (!payer && !recipient) return null
  return (
    <>
      {payer?.kind === 'payer' ? (
        <>
          Paid by <ActorLink actor={payer.address} />
        </>
      ) : payer?.kind === 'project' ? (
        <>
          Paid by <Link href={`/${toUrn(chainId, payer.projectId)}`} prefetch={false} className="underline underline-offset-2 hover:text-ink">project #{payer.projectId}</Link>
        </>
      ) : payer?.kind === 'router' ? (
        <>
          Via <ActorLink contract chainId={chainId} actor={payer.address} label="Juicebox Router" />
        </>
      ) : payer ? (
        <>
          Via <ActorLink actor={payer.address} />
        </>
      ) : null}
      {recipient ? (
        <>
          {tokensTo ? (payer ? ', tokens to ' : 'Tokens to ') : (payer ? ', beneficiary ' : 'Beneficiary ')}
          <ActorLink actor={recipient} />
        </>
      ) : null}
    </>
  )
}

/**
 * activityParts over a same-tx group: the primary event's parts, with every
 * event's action in `actions` (for bulleted rendering) and joined into one
 * sentence in `action` (for compact surfaces like the home rail).
 */
export function combinedActivityParts(
  group: BsActivityEvent[],
  tokenUnit: string,
): ReturnType<typeof activityParts> & {
  actions: ReactNode[]
  /**
   * Pay-led rows only: the attribution line that replaces "from <actor>",
   * or null when nothing provable can be said. Undefined on other rows.
   */
  attribution?: ReactNode | null
} {
  const sorted = [...group].sort((a, b) => {
    const byRank = groupRank(a) - groupRank(b)
    if (byRank) return byRank
    // Reserved-split receipts read largest first.
    const left = splitTokenCount(a)
    const right = splitTokenCount(b)
    return left < right ? 1 : left > right ? -1 : 0
  })
  // An issuance-route pay already reports its tokens ("got X") — the tx's
  // mintTokensEvent is that same issuance's mint record, not a second grant.
  // Only a zero-issuance pay (the buyback shape) keeps its mint: the remint.
  const payIssuedTokens = sorted.some(entry => {
    try {
      return BigInt(entry.payEvent?.newlyIssuedTokenCount ?? '0') > 0n
    } catch {
      return false
    }
  })
  // A cash out that sells through the buyback pool: the terminal burns the
  // holder's tokens, the hook remints them to itself and sells. That mint is
  // plumbing, not anyone's receipt.
  const hookRemint =
    sorted.some(entry => entry.cashOutTokensEvent) &&
    sorted.some(entry => entry.swapEvent?.direction.toLowerCase() === 'sell')
  const ordered =
    payIssuedTokens || hookRemint ? sorted.filter(entry => !entry.mintTokensEvent) : sorted
  const parts = ordered.map(event => activityParts(event, tokenUnit))
  const primary = parts[0]
  // Several pays in one tx (a payer contract fanning out) read as one payment:
  // the payer's total, then who got what. Its buy swaps carry the payer, not
  // the payee; the remint each one pairs with names the recipient instead.
  const pays = ordered.filter(entry => entry.payEvent)
  const fanOut = pays.length > 1
  const sumOf = (values: (string | null | undefined)[]): string | undefined => {
    if (values.some(value => value == null)) return undefined
    try {
      return values.reduce((total, value) => total + BigInt(value!), 0n).toString()
    } catch {
      return undefined
    }
  }
  const gotNode = (who: string, count: string) => (
    <>
      <ActorLink actor={who} /> got{' '}
      <span className="font-medium">
        {formatCompactTokenAmount(count)} {tokenUnit}
      </span>
    </>
  )
  if (fanOut) {
    ordered.forEach((entry, index) => {
      const pay = entry.payEvent
      if (!pay) return
      let issued = false
      try {
        issued = BigInt(pay.newlyIssuedTokenCount) > 0n
      } catch {
        issued = false
      }
      if (!issued) return
      parts[index] = {
        ...parts[index],
        action: gotNode(pay.beneficiary, pay.newlyIssuedTokenCount),
      }
    })
  }

  // A buyback pay pairs the pool swap (gross output) with the reserved-rate
  // remint (the payer's net). Say what the mint IS instead of a bare "minted X".
  // Each buy swap pairs with its own remint: a tx with two buyback pays has
  // two swaps and two remints, and pairing every mint with one swap (or
  // refusing to pair at all) mislabels or drops the reserve. The indexer
  // returns a tx's events in no particular order, so pairing goes by amount
  // rank (largest swap ↔ largest remint): one reserve rate applies to every
  // pay in a tx, which keeps the ranks aligned.
  const descending = (a: string, b: string) => {
    try {
      const left = BigInt(a)
      const right = BigInt(b)
      return left < right ? 1 : left > right ? -1 : 0
    } catch {
      return 0
    }
  }
  // A hook's leftover issuance is combined with its pool output before the
  // beneficiary's mint. A sale also mints tokens internally. Neither shape
  // gives us an independent remint to pair with a buy from these fields alone.
  const canPairRemints = ordered.every(
    entry => !entry.swapEvent || entry.swapEvent.direction.toLowerCase() === 'buy',
  )
  const swaps = ordered
    .filter(entry => entry.swapEvent?.direction.toLowerCase() === 'buy')
    .map(entry => entry.swapEvent!)
    .sort((a, b) => descending(a.projectTokenAmount, b.projectTokenAmount))
  const mints = ordered
    .filter(entry => entry.mintTokensEvent)
    .sort((a, b) =>
      descending(a.mintTokensEvent!.beneficiaryTokenCount, b.mintTokensEvent!.beneficiaryTokenCount),
    )
  // With no reserve cut, the remint is the pool output the swap fragment
  // already names. A fan-out hides its swaps, so its remints stay: they say
  // who got what.
  const restated = new Set<BsActivityEvent>()
  mints.forEach((entry, index) => {
    if (!canPairRemints) return
    const swapEvent = swaps[index]
    const mintIndex = ordered.indexOf(entry)
    const mint = entry.mintTokensEvent!
    if (!fanOut && swapEvent?.projectTokenAmount === mint.beneficiaryTokenCount) {
      restated.add(entry)
      return
    }
    const reservePercent = swapEvent
      ? reservePercentLabel(swapEvent.projectTokenAmount, mint.beneficiaryTokenCount)
      : null
    if (!reservePercent && !fanOut) return
    const reserve = reservePercent ? <> after the {reservePercent}% reserve</> : null
    parts[mintIndex] = {
      ...parts[mintIndex],
      action: fanOut ? (
        <>
          {gotNode(mint.beneficiary, mint.beneficiaryTokenCount)}
          {reserve}
        </>
      ) : (
        <>
          received{' '}
          <span className="font-medium">
            {formatCompactTokenAmount(mint.beneficiaryTokenCount)} {tokenUnit}
          </span>
          {reserve}
        </>
      ),
    }
  })
  // A reserved distribution's headline carries the total; its per-split
  // receipts become the bullets, each naming who got what.
  const distributed = ordered.some(entry => entry.sendReservedTokensToSplitsEvent)
  const hasReceipts = ordered.some(entry => entry.sendReservedTokensToSplitEvent)
  if (distributed) {
    ordered.forEach((entry, index) => {
      const receipt = entry.sendReservedTokensToSplitEvent
      if (!receipt) return
      parts[index] = {
        ...parts[index],
        action: (
          <>
            <span className="font-medium">
              {formatCompactTokenAmount(receipt.tokenCount)} {tokenUnit}
            </span>{' '}
            to{' '}
            {receipt.hook && isStickyHook(receipt.hook, entry.chainId) ? (
              <StickyRecipient
                split={{
                  projectId: BigInt(receipt.splitProjectId),
                  beneficiary: receipt.beneficiary as Address,
                }}
                chainId={entry.chainId as JBChainId}
              />
            ) : receipt.hook && receipt.hook.toLowerCase() !== zeroAddress ? (
              // A custom hook owns the split; its projectId is the hook's own data, not a project.
              <>
                <ActorLink contract chainId={entry.chainId} actor={receipt.hook} /> hook
              </>
            ) : receipt.splitProjectId > 0 ? (
              <>project #{receipt.splitProjectId}</>
            ) : (
              <ActorLink actor={receipt.beneficiary} />
            )}
          </>
        ),
      }
    })
  }
  // A zero-issuance pay's "paid into the project" adds nothing next to the
  // row's amount and "in" tag — drop its fragment when other actions exist.
  // The pay still anchors the row's actor, amount, direction, and memo.
  const withFragments =
    ordered.length > 1
      ? ordered.filter(entry => {
          if (restated.has(entry)) return false
          if (entry.sendReservedTokensToSplitsEvent) return !hasReceipts
          if (entry.swapEvent?.direction.toLowerCase() === 'buy' && fanOut) return false
          if (!entry.payEvent) return true
          try {
            return BigInt(entry.payEvent.newlyIssuedTokenCount) > 0n
          } catch {
            return true
          }
        })
      : ordered
  const amountPart = parts.find(part => part.amountRaw != null && part.amountRaw !== '0')
  const actions = (withFragments.length ? withFragments : ordered).map(
    entry => parts[ordered.indexOf(entry)].action,
  )
  // Recognize a zero-issuance buyback only when its one remint matches its one pool output.
  // A mint elsewhere in a batched transaction says nothing about who received this payment's tokens.
  const matchedRemints =
    pays.length === 1 && canPairRemints && swaps.length === 1 && mints.length === 1 &&
    swaps[0].projectTokenAmount === mints[0].mintTokensEvent!.beneficiaryTokenCount
      ? [{ beneficiary: mints[0].mintTokensEvent!.beneficiary, count: swaps[0].projectTokenAmount }]
      : []
  const roles = ordered[0]?.payEvent
    ? payAttribution(pays.map(entry => ({ pay: entry.payEvent!, from: entry.from })), matchedRemints, ordered[0].chainId)
    : undefined
  const attribution = roles && (roles.payer || roles.tokensTo || roles.beneficiary
    ? <PayAttributionLine {...roles} chainId={ordered[0].chainId} />
    : null)
  return {
    ...primary,
    attribution,
    actor: roles ? (roles.payer && roles.payer.kind !== 'project' ? roles.payer.address : '') : primary.actor,
    action: joinActionNodes(actions),
    actions,
    memo: parts.find(part => part.memo)?.memo ?? null,
    amountUsd: fanOut
      ? sumOf(pays.map(entry => entry.payEvent!.amountUsd))
      : parts.find(part => part.amountUsd != null)?.amountUsd,
    // A cash out sold through the pool reclaims "0"; the sale's proceeds follow.
    amountRaw: fanOut ? sumOf(pays.map(entry => entry.payEvent!.amount)) : amountPart?.amountRaw,
    // A fan-out's total has a token only when every pay was in the same one.
    amountAsset: fanOut
      ? pays.every(
          entry =>
            entry.payEvent!.token?.toLowerCase() === pays[0].payEvent!.token?.toLowerCase() &&
            entry.payEvent!.decimals === pays[0].payEvent!.decimals,
        )
        ? {
            token: pays[0].payEvent!.token,
            decimals: pays[0].payEvent!.decimals,
            tokenSymbol: pays[0].payEvent!.tokenSymbol,
          }
        : { token: null, decimals: null }
      : amountPart?.amountAsset,
    // A distribution is done "by" its caller; its receipts' inbound flow is
    // theirs, not the row's.
    direction: distributed
      ? primary.direction
      : (parts.find(part => part.direction != null)?.direction ?? null),
    kind: parts.find(part => part.kind)?.kind ?? null,
  }
}

type ItemMint = NonNullable<BsActivityEvent['mintNftEvent']>

function paymentBeneficiaries(group: BsActivityEvent[]) {
  return new Set(group.flatMap(({ payEvent }) => payEvent ? [payEvent.beneficiary.toLowerCase()] : []))
}

function boughtWithPayment(mint: ItemMint, beneficiaries: ReadonlySet<string>) {
  return beneficiaries.has(mint.beneficiary.toLowerCase()) && BigInt(mint.totalAmountPaid) > 0n
}

function ItemMintAction({ mint }: { mint: ItemMint }) {
  return <>minted shop item #{mint.tierId}</>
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

const ACTION_BULLET_CLASS =
  "relative break-words pl-3.5 before:absolute before:left-0 before:top-[5px] before:h-1.5 before:w-1.5 before:rounded-full before:bg-smoke-300 before:content-['']"

function txUrl(chainId: number, txHash: string): string | null {
  const host = explorerHostname(chainId)
  return host ? `https://${host}/tx/${txHash}` : null
}

/**
 * Interpret one indexed event as feed-row parts: who acted, what they did,
 * the flow direction, and any memo — shared by the project feed and the
 * account view.
 */
/** Event field → short label, first match wins. Only shown when a row has no value to lead with. */
const ACTIVITY_KINDS: [string, string][] = [
  ['payEvent', 'Payment'],
  ['addToBalanceEvent', 'Deposit'],
  ['cashOutTokensEvent', 'Cash out'],
  ['sendPayoutsEvent', 'Payout'],
  ['sendPayoutToSplitEvent', 'Payout'],
  ['useAllowanceEvent', 'Surplus used'],
  ['mintTokensEvent', 'Minted'],
  ['burnEvent', 'Burned'],
  ['mintNftEvent', 'Item minted'],
  ['swapEvent', 'Swap'],
  ['borrowLoanEvent', 'Loan'],
  ['repayLoanEvent', 'Loan repaid'],
  ['liquidateLoanEvent', 'Loan liquidated'],
  ['bridgeClaimEvent', 'Bridged in'],
  ['bridgeToRemoteEvent', 'Bridged out'],
  ['bridgeToOutboxEvent', 'Bridged out'],
  ['sendReservedTokensToSplitsEvent', 'Reserved tokens'],
  ['sendReservedTokensToSplitEvent', 'Reserved tokens'],
  ['rulesetQueuedEvent', 'Rules queued'],
  ['projectCreateEvent', 'Created'],
  ['projectTransferEvent', 'Ownership'],
  ['setUriEvent', 'Details updated'],
  ['addNftTierEvent', 'Item added'],
  ['removeNftTierEvent', 'Item removed'],
  ['operatorPermissionsSetEvent', 'Permissions'],
  ['buybackPoolEvent', 'Buyback pool'],
  ['autoIssueEvent', 'Auto issuance'],
]

function activityKind(event: BsActivityEvent): string | null {
  if (event.swapEvent?.direction.toLowerCase() === 'mint') return 'Issuance'
  const fields = event as unknown as Record<string, unknown>
  return ACTIVITY_KINDS.find(([field]) => fields[field])?.[1] ?? null
}

export function activityParts(
  event: BsActivityEvent,
  tokenUnit: string,
): {
  actor: string
  action: ReactNode
  direction: 'in' | 'out' | null
  kind: string | null
  headline: ActivityHeadline | null
  memo: string | null
  amountUsd: string | null | undefined
  amountRaw: string | null | undefined
  /** The token `amountRaw` is in; undefined for an amount the indexer stores no token for. */
  amountAsset: EventToken | undefined
} {
  const pay = event.payEvent
  const cashOut = event.cashOutTokensEvent
  const mint = event.mintTokensEvent
  const loan = event.borrowLoanEvent
  const swap = event.swapEvent
  const swapDirection = swap?.direction.toLowerCase()
  const swapIsSell = swapDirection === 'sell'
  const swapIsPurchase = swapDirection === 'buy' || swapDirection === 'mint'
  const actor =
    (pay ? '' : undefined) ??
    cashOut?.beneficiary ??
    mint?.beneficiary ??
    event.autoIssueEvent?.beneficiary ??
    loan?.beneficiary ??
    event.mintNftEvent?.beneficiary ??
    // The index can hold the sucker leaf's 32-byte beneficiary: its last 20 bytes are the account.
    (event.bridgeClaimEvent ? `0x${event.bridgeClaimEvent.beneficiary.slice(-40)}` : undefined) ??
    event.bridgeToOutboxEvent?.caller ??
    event.sendPayoutToSplitEvent?.beneficiary ??
    event.sendReservedTokensToSplitEvent?.beneficiary ??
    event.projectCreateEvent?.from ??
    event.addToBalanceEvent?.from ??
    event.deployErc20Event?.from ??
    event.sendPayoutsEvent?.from ??
    event.sendReservedTokensToSplitsEvent?.from ??
    event.repayLoanEvent?.caller ??
    event.liquidateLoanEvent?.caller ??
    event.setUriEvent?.caller ??
    event.projectTransferEvent?.previousOwner ??
    event.operatorPermissionsSetEvent?.caller ??
    event.rulesetQueuedEvent?.caller ??
    event.addNftTierEvent?.caller ??
    event.removeNftTierEvent?.caller ??
    // PoolManager emits the swap, so `caller` is infrastructure. Bendystraw's
    // swap `from` is the transaction origin/payer and is the human actor the
    // activity row must attribute.
    event.swapEvent?.from ??
    event.swapEvent?.caller ??
    event.buybackPoolEvent?.caller ??
    event.from
  const rawTokenCount =
    pay?.newlyIssuedTokenCount ??
    cashOut?.cashOutCount ??
    mint?.beneficiaryTokenCount ??
    event.autoIssueEvent?.count ??
    event.sendReservedTokensToSplitsEvent?.tokenCount ??
    event.sendReservedTokensToSplitEvent?.tokenCount ??
    event.swapEvent?.projectTokenAmount ??
    event.bridgeClaimEvent?.projectTokenCount ??
    event.bridgeToOutboxEvent?.projectTokenCount ??
    '0'
  const tokenCount = formatCompactTokenAmount(rawTokenCount)
  const issuedTokens = (() => {
    try {
      return BigInt(rawTokenCount) > 0n
    } catch {
      return false
    }
  })()
  const direction =
    pay || event.addToBalanceEvent
      ? 'in'
      : cashOut ||
          event.sendPayoutsEvent ||
          event.borrowLoanEvent ||
          event.liquidateLoanEvent ||
          event.bridgeToOutboxEvent
        ? 'out'
        : event.repayLoanEvent ||
            event.mintNftEvent ||
            swapIsPurchase ||
            event.bridgeClaimEvent ||
            event.sendPayoutToSplitEvent ||
            event.sendReservedTokensToSplitEvent
          ? 'in'
          : swapIsSell
            ? 'out'
          : null

  const action = pay ? (
    issuedTokens ? (
      // Same shape as the buyback fragment ("bought X via the buyback pool"):
      // acquisitions always read "bought <amount> <token> <source>".
      <>
        bought{' '}
        <span className="font-medium">
          {tokenCount} {tokenUnit}
        </span>{' '}
        from issuance
      </>
    ) : (
      <>paid into the project</>
    )
  ) : cashOut ? (
    <>
      cashed out{' '}
      <span className="font-medium">
        {tokenCount} {tokenUnit}
      </span>
    </>
  ) : mint ? (
    <>
      minted{' '}
      <span className="font-medium">
        {tokenCount} {tokenUnit}
      </span>
    </>
  ) : event.projectCreateEvent ? (
    <>created the project</>
  ) : event.addToBalanceEvent ? (
    <>added to balance</>
  ) : event.deployErc20Event ? (
    <>
      deployed token{' '}
      {event.deployErc20Event.symbol
        ? event.deployErc20Event.symbol
        : ''}
    </>
  ) : event.sendPayoutsEvent ? (
    <>paid out</>
  ) : event.sendReservedTokensToSplitsEvent ? (
    <>
      distributed reserved{' '}
      <span className="font-medium">
        {tokenCount} {tokenUnit}
      </span>
    </>
  ) : event.autoIssueEvent ? (
    <>
      auto-issued{' '}
      <span className="font-medium">
        {tokenCount} {tokenUnit}
      </span>
    </>
  ) : loan ? (
    <>
      borrowed against {formatCompactTokenAmount(loan.collateral)} {tokenUnit}
    </>
  ) : event.repayLoanEvent ? (
    <>repaid a loan</>
  ) : event.liquidateLoanEvent ? (
    <>liquidated a loan</>
  ) : event.mintNftEvent ? (
    <ItemMintAction mint={event.mintNftEvent} />
  ) : event.setUriEvent ? (
    <>updated project info</>
  ) : event.projectTransferEvent ? (
    <>
      transferred ownership to{' '}
      <ActorLink actor={event.projectTransferEvent.owner} />
    </>
  ) : event.operatorPermissionsSetEvent ? (
    <>
      set{' '}
      {event.operatorPermissionsSetEvent.isRevnetOperator
        ? 'revnet operator'
        : 'operator'}{' '}
      permissions for{' '}
      <ActorLink actor={event.operatorPermissionsSetEvent.operator} />
    </>
  ) : event.rulesetQueuedEvent ? (
    <>reconfigured the project</>
  ) : event.addNftTierEvent ? (
    <>added shop item #{event.addNftTierEvent.tierId}</>
  ) : event.removeNftTierEvent ? (
    <>removed shop item #{event.removeNftTierEvent.tierId}</>
  ) : swap ? (
    <>
      {swapIsSell ? 'sold' : swapIsPurchase ? 'bought' : 'swapped'}{' '}
      <span className="font-medium">
        {tokenCount} {tokenUnit}
      </span>{' '}
      {swapDirection === 'mint' ? 'from issuance' : 'via the buyback pool'}
    </>
  ) : event.buybackPoolEvent ? (
    <>set up a buyback pool</>
  ) : event.bridgeClaimEvent ? (
    <>
      claimed{' '}
      <span className="font-medium">
        {tokenCount} {tokenUnit}
      </span>{' '}
      from {chainName(event.bridgeClaimEvent.peerChainId)}
    </>
  ) : event.bridgeToOutboxEvent ? (
    <>
      sending{' '}
      <span className="font-medium">
        {tokenCount} {tokenUnit}
      </span>{' '}
      to {chainName(event.bridgeToOutboxEvent.peerChainId)}
    </>
  ) : event.sendPayoutToSplitEvent ? (
    <>received a payout split</>
  ) : event.sendReservedTokensToSplitEvent ? (
    <>
      received{' '}
      <span className="font-medium">
        {tokenCount} {tokenUnit}
      </span>{' '}
      from a reserved split
    </>
  ) : (
    <>updated the project</>
  )
  const memo = pay?.memo ?? event.addToBalanceEvent?.memo ?? null
  const terminalEvent =
    pay ??
    cashOut ??
    event.addToBalanceEvent ??
    event.sendPayoutsEvent ??
    event.sendPayoutToSplitEvent
  // A reserved distribution leads with the count the way value flows lead
  // with the amount: "3.6m ART" tagged "reserved distro".
  const headline: ActivityHeadline | null =
    issuedTokens && event.sendReservedTokensToSplitsEvent
      ? { amount: `${tokenCount} ${tokenUnit}`, tag: 'reserved distro' }
      : null

  return {
    actor,
    action,
    direction,
    kind: activityKind(event),
    headline,
    memo,
    amountUsd:
      pay?.amountUsd ??
      cashOut?.reclaimAmountUsd ??
      event.sendPayoutsEvent?.amountPaidOutUsd ??
      event.sendPayoutToSplitEvent?.amountUsd ??
      event.addToBalanceEvent?.amountUsd,
    amountRaw:
      pay?.amount ??
      cashOut?.reclaimAmount ??
      event.addToBalanceEvent?.amount ??
      event.sendPayoutsEvent?.amountPaidOut ??
      event.sendPayoutToSplitEvent?.amount ??
      swap?.terminalTokenAmount,
    amountAsset: terminalEvent
      ? {
          token: terminalEvent.token,
          decimals: terminalEvent.decimals,
          tokenSymbol: terminalEvent.tokenSymbol,
        }
      : undefined,
  }
}

/**
 * How to label a row's raw amount: in the event's own token, by the symbol
 * the indexer read or a known one, in `fallback` when the event has no token
 * field (swaps, or a query that does not select it), and not at all (USD
 * instead) when the token is unknown or unresolved.
 */
export function activityAmountToken(
  raw: string | null | undefined,
  asset: EventToken | undefined,
  fallback: Omit<ActivityAmountToken, 'raw'> | null | undefined,
  chainId: number,
): ActivityAmountToken | null {
  if (!asset || asset.token === undefined) return fallback ? { raw, ...fallback } : null
  const symbol = asset.token
    ? asset.tokenSymbol?.replace(/^\$+/, '') || knownTokenSymbol(asset.token, { chainId })
    : null
  return symbol && asset.decimals != null ? { raw, symbol, decimals: asset.decimals } : null
}

function hasPositiveIndexedAmount(value: string | null | undefined): boolean {
  if (!value) return false
  try {
    return BigInt(value) > 0n
  } catch {
    return false
  }
}

/**
 * The amount label for a cross-project feed row: the event's own token when
 * it names a known one, else USD. An amount with no token field (a swap)
 * falls back to the project's accounting token only when it has no USD value.
 */
export function feedAmountToken(
  parts: Pick<ReturnType<typeof combinedActivityParts>, 'amountRaw' | 'amountAsset' | 'amountUsd'>,
  project: { tokenSymbol: string | null; decimals: number | null } | null | undefined,
  chainId: number,
): ActivityAmountToken | null {
  if (parts.amountAsset?.token === undefined && hasPositiveIndexedAmount(parts.amountUsd)) return null
  return activityAmountToken(
    parts.amountRaw,
    parts.amountAsset,
    project?.tokenSymbol && project.decimals !== null
      ? { symbol: project.tokenSymbol.replace(/^\$+/, ''), decimals: project.decimals }
      : null,
    chainId,
  )
}

function Row({
  group,
  chains,
  tokenUnit,
  accountingToken,
  isRevnet,
}: {
  group: BsActivityEvent[]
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
  const relativeTime = timeAgo(event.timestamp)
  const actorNode = <ActorLink actor={actor} />
  const amountToken = activityAmountToken(amountRaw, amountAsset, accountingToken, event.chainId)
  // No amount and no flow tag = nothing for the title slot; the actor takes
  // its place (bare, no "to/from/by") instead of leaving a blank line.
  const hasTitle =
    activityAmountLabel(amountUsd, amountToken) !== null || kind !== null
  const firstMint = actions.findIndex(action => isValidElement(action) && action.type === ItemMintAction)
  const alsoOn = (chains ?? []).filter(chain => chain.chainId !== event.chainId)

  return (
    <li className="flex gap-3 py-3.5">
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2 text-xs text-smoke-500">
          {/* One shape for every row: the flow cluster left with "time on
              <chain>" right, the prefixed actor below, then the memo headline
              and the actions as fine-print bullets. */}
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
        {memo ? (
          <p className="mt-3 break-words text-sm leading-relaxed text-ink">
            “{memo}”
          </p>
        ) : null}
        <ul className={`${memo ? 'mt-1' : 'mt-3'} space-y-0.5 text-xs text-smoke-500`}>
          {/* Hand-rolled markers: the dot sits flush left while wrapped
              lines keep hanging-indent alignment with the first line's text. */}
          {actions.map((action, index) =>
            isRevnet !== undefined && isValidElement(action) && action.type === ItemMintAction ? (
              index === firstMint ? <ProjectItemMints key={index} group={group} isRevnet={isRevnet} /> : null
            ) : (
              <li key={index} className={ACTION_BULLET_CLASS}>
                {action}
              </li>
            ),
          )}
        </ul>
      </div>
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
  const header = (
    <div className="mb-3 flex items-center justify-between gap-3">
      {/* Same voice as the project tabs — the icon and type the Activity tab
          uses when the feed collapses into the tab bar. */}
      <h2 className="flex items-center gap-2 font-agrandir text-sm font-medium text-ink">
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
    <div>
      {header}
      {visible.length ? (
        // Reserve a gutter for classic scrollbars and padding for overlay scrollbars.
        <ul className="max-h-[70dvh] divide-y divide-smoke-100 overflow-y-auto py-1 pr-6 [scrollbar-gutter:stable] min-[801px]:max-h-[max(780px,82vh)]">
          {mergeCrossChainGroups(visible).map(({ group, chains }) => (
            <Row
              key={group[0].id}
              group={group}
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
        <div className="mt-3 flex flex-col items-start gap-2">
          <button
            onClick={() => void feed.loadMore()}
            disabled={feed.loading}
            title={`${liveEvents.length} of ${liveTotal} loaded`}
            className="min-h-[32px] text-xs font-medium text-smoke-700 underline underline-offset-2 hover:text-ink disabled:opacity-60"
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
