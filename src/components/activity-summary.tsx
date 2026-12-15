import { mergeCrossChainActivityGroups, type JBChainId } from '@bananapus/nana-sdk-core'
import { CROPTOP_DEFAULT_MEMO, CT_PUBLISHER } from '@/lib/community-items'
import { type ReactNode } from 'react'
import { isAddress, zeroAddress, type Address } from 'viem'
import { type BsActivityEvent, type EventToken } from '@/lib/bendystraw'
import { sameTxKey } from '@/lib/activity-rows'
import { payAttribution, payPayer, type PayPayer } from '@/lib/pay-attribution'
import { knownTokenSymbol } from '@/lib/token-symbol'
import { formatCompactTokenAmount } from '@/lib/format'
import { chainName, toUrn } from '@/lib/urn'
import Link from 'next/link'
import { isStickyHook } from '@/lib/sticky'
import { StickyRecipient } from '@/components/project/StickyRecipient'
import { ActorLink } from './ActorLink'
import { activityAmountLabel, type ActivityAmountToken, type ActivityHeadline } from './ActivityMeta'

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

export function activityCategory(event: BsActivityEvent): ActivityCategory | null {
  if (event.payEvent) return 'pay'
  if (event.cashOutTokensEvent) return 'cashOut'
  if (event.addToBalanceEvent) return 'addToBalance'
  if (event.mintTokensEvent) return 'tokenMint'
  if (event.sendPayoutsEvent || event.sendPayoutToSplitEvent) return 'payout'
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
      event.sendPayoutToSplitEvent ||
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
  'payout',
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
  // A distribution supplies the headline. Each split receipt supplies its own destination.
  if (event.sendReservedTokensToSplitEvent || event.sendPayoutToSplitEvent) return GROUP_ORDER.length + 1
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
  signal = false,
  addedItem = false,
}: {
  payer: PayPayer | null
  tokensTo: string | null
  beneficiary?: string
  chainId: number
  /** A payment of nothing: its sender signaled support rather than paid. */
  signal?: boolean
  /** The same transaction added a shop item through Croptop. */
  addedItem?: boolean
}) {
  const recipient = tokensTo ?? beneficiary
  const paidBy = signal ? 'By' : 'Paid by'
  if (!payer && !recipient) return null
  const isCroptop = payer?.kind === 'via' && sameAddress(payer.address, CT_PUBLISHER)
  return (
    <>
      {payer?.kind === 'payer' ? (
        <>
          {paidBy} <ActorLink actor={payer.address} />
        </>
      ) : payer?.kind === 'project' ? (
        <>
          {paidBy} <Link href={`/${toUrn(chainId, payer.projectId)}`} prefetch={false} className="underline underline-offset-2 hover:text-ink">project #{payer.projectId}</Link>
        </>
      ) : payer?.kind === 'router' ? (
        <>
          Via <ActorLink contract chainId={chainId} actor={payer.address} label="Juicebox Router" />
        </>
      ) : payer ? (
        <>
          {isCroptop
            ? <>{addedItem ? 'Added via' : 'Via'} <ActorLink contract chainId={chainId} actor={payer.address} label="Croptop" /></>
            : <>{signal ? paidBy : 'Via'} <ActorLink actor={payer.address} /></>}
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
const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

export function combinedActivityParts(
  group: BsActivityEvent[],
  tokenUnit: string,
): ReturnType<typeof activityParts> & {
  actions: ReactNode[]
  /**
   * Replaces the generic actor line. Payouts name each destination in its own receipt.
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
  // A batched payout can contain several terminal calls, or an account page may
  // contain only its recipient's split receipts. Total like events, never both.
  const payoutTotals = ordered[0].sendPayoutsEvent
    ? ordered.filter(entry => entry.sendPayoutsEvent)
    : ordered[0].sendPayoutToSplitEvent ? ordered.filter(entry => entry.sendPayoutToSplitEvent) : []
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
  const totals = payoutTotals.length ? payoutTotals : fanOut ? pays : []
  const totalParts = totals.map(entry => parts[ordered.indexOf(entry)])
  const sharedAsset = totalParts.every(part =>
    part.amountAsset?.token?.toLowerCase() === totalParts[0].amountAsset?.token?.toLowerCase() &&
    part.amountAsset?.decimals === totalParts[0].amountAsset?.decimals,
  )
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
  const addedItem = ordered.some(entry => !!entry.addNftTierEvent)
  const attribution = roles && (roles.payer || roles.tokensTo || roles.beneficiary
    ? <PayAttributionLine {...roles} chainId={ordered[0].chainId} signal={pays.length === 1 && isSignal(pays[0])} addedItem={addedItem} />
    : null)
  return {
    ...primary,
    attribution: ordered[0].sendPayoutsEvent || ordered[0].sendPayoutToSplitEvent ? null : attribution,
    actor: roles ? (roles.payer && roles.payer.kind !== 'project' ? roles.payer.address : '') : primary.actor,
    action: joinActionNodes(actions),
    actions,
    memo: parts.find(part => part.memo)?.memo ?? null,
    amountUsd: totalParts.length ? sumOf(totalParts.map(part => part.amountUsd)) : parts.find(part => part.amountUsd != null)?.amountUsd,
    // A cash out sold through the pool reclaims "0"; the sale's proceeds follow.
    amountRaw: totalParts.length ? sumOf(totalParts.map(part => part.amountRaw)) : amountPart?.amountRaw,
    amountAsset: totalParts.length
      ? sharedAsset ? totalParts[0].amountAsset : { token: null, decimals: null }
      : amountPart?.amountAsset,
    // A distribution is done "by" its caller; its receipts' inbound flow is
    // theirs, not the row's.
    direction: distributed
      ? primary.direction
      : (parts.find(part => part.direction != null)?.direction ?? null),
    kind: parts.find(part => part.kind)?.kind ?? null,
  }
}

/** The split log records the actual delivery, including partial hook pulls and zero on failure. */
function PayoutSplitAction({ split, chainId }: {
  split: NonNullable<BsActivityEvent['sendPayoutToSplitEvent']>
  chainId: number
}) {
  if (split.netAmount === '0') return <>no funds delivered to this split</>
  if (!hasPositiveIndexedAmount(split.netAmount)) return <>payout split recorded</>
  const amount = activityAmountLabel(null, activityAmountToken(split.netAmount, split, null, chainId))
  let destination: ReactNode = null
  if (split.hook === zeroAddress) {
    if (split.splitProjectId > 0) {
      destination = (
        <Link href={`/${toUrn(chainId, split.splitProjectId)}`} prefetch={false} className="underline underline-offset-2">
          project #{split.splitProjectId}
        </Link>
      )
    } else if (split.splitProjectId === 0) {
      // A direct split explicitly configured with zero pays the terminal caller.
      const recipient = split.beneficiary === zeroAddress ? split.caller : split.beneficiary
      if (recipient && isAddress(recipient, { strict: false }) && recipient !== zeroAddress) {
        destination = <ActorLink actor={recipient} />
      }
    }
  } else if (split.hook && isAddress(split.hook, { strict: false })) {
    destination = <>hook <ActorLink contract chainId={chainId} actor={split.hook} /></>
  }
  return <>sent {amount ?? 'a payout split'}{destination && <> to {destination}</>}</>
}

export type ItemMint = NonNullable<BsActivityEvent['mintNftEvent']>

export function ItemMintAction({ mint }: { mint: ItemMint }) {
  return <>minted shop item #{mint.tierId}</>
}

export function ShopTierAction({ kind, tierId }: { kind: 'add' | 'remove'; tierId: number; category?: number | null }) {
  return <>{kind === 'add' ? 'added' : 'removed'} shop item #{tierId}</>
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

/** A payment of nothing: someone showing support with a note, never money in. */
function isSignal(event: BsActivityEvent): boolean {
  return event.payEvent?.amount === '0'
}

function activityKind(event: BsActivityEvent): string | null {
  if (event.swapEvent?.direction.toLowerCase() === 'mint') return 'Issuance'
  if (isSignal(event)) return 'Signal'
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
    (event.sendPayoutsEvent || event.sendPayoutToSplitEvent ? '' : undefined) ??
    event.sendReservedTokensToSplitEvent?.beneficiary ??
    event.projectCreateEvent?.from ??
    event.addToBalanceEvent?.from ??
    event.deployErc20Event?.from ??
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
          event.sendPayoutToSplitEvent ||
          event.borrowLoanEvent ||
          event.liquidateLoanEvent ||
          event.bridgeToOutboxEvent
        ? 'out'
        : event.repayLoanEvent ||
            event.mintNftEvent ||
            swapIsPurchase ||
            event.bridgeClaimEvent ||
            event.sendReservedTokensToSplitEvent
          ? 'in'
          : swapIsSell
            ? 'out'
          : null

  const payout = event.sendPayoutsEvent
  const payoutFee = payout && activityAmountLabel(null, activityAmountToken(payout.fee, payout, null, event.chainId))
  const action = pay ? (
    isSignal(event) ? (
      <>signaled support</>
    ) : issuedTokens ? (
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
    <>payout recorded{payoutFee ? ` with a ${payoutFee} fee` : ''}</>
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
    <ShopTierAction kind="add" tierId={Number(event.addNftTierEvent.tierId)} category={Number(event.addNftTierEvent.category)} />
  ) : event.removeNftTierEvent ? (
    <ShopTierAction kind="remove" tierId={Number(event.removeNftTierEvent.tierId)} />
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
    <PayoutSplitAction split={event.sendPayoutToSplitEvent} chainId={event.chainId} />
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
  const croptopBoilerplateMemo = !!pay?.caller && sameAddress(pay.caller, CT_PUBLISHER) && pay.memo === CROPTOP_DEFAULT_MEMO
  const memo = (croptopBoilerplateMemo ? null : pay?.memo) ?? event.addToBalanceEvent?.memo ?? null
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
    // A signal moves no money: no amount, so it never reads as "0 ETH".
    amountUsd: isSignal(event) ? null :
      pay?.amountUsd ??
      cashOut?.reclaimAmountUsd ??
      event.sendPayoutsEvent?.amountPaidOutUsd ??
      event.addToBalanceEvent?.amountUsd,
    amountRaw: isSignal(event) ? null :
      pay?.amount ??
      cashOut?.reclaimAmount ??
      event.addToBalanceEvent?.amount ??
      event.sendPayoutsEvent?.amountPaidOut ??
      event.sendPayoutToSplitEvent?.netAmount ??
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
  /** A feed of many projects names each group's project, so two projects never fold. */
  scope: (group: T[]) => string = () => '',
): CrossChainGroup<T>[] {
  return mergeCrossChainActivityGroups(groups.map(group => ({
    value: group,
    signature: `${scope(group)}|${group[0].from}|${group
      .map(eventDisplaySignature)
      .sort()
      .join('||')}`,
    chainId: group[0].chainId,
    txHash: group[0].txHash,
    timestamp: group[0].timestamp,
  }))).map(({ value: group, chains }) => ({ group, chains }))
}
