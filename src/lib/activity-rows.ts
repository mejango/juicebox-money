import { mergeCrossChainActivityGroups } from '@bananapus/nana-sdk-core'
import type { BsActivityEvent, BsFreshActivityEvent } from '@/lib/bendystraw'
import { payPayer } from '@/lib/pay-attribution'
import { byChainOrder } from '@/lib/chainDisplay'

/** Events sharing this key are one feed row: the same transaction on the same project. */
export function sameTxKey(event: BsActivityEvent): string {
  // Account-history rows span protocol versions; a V4 row must never fold
  // into a V6 group even when the tx and project id line up.
  const version = (event as { version?: number }).version ?? ''
  return `${event.chainId}:${event.projectId}:${version}:${event.txHash}`
}

// ponytail: four reads of 2*rows+1 events; a page whose rows average over eight events each comes back short.
const MAX_READS = 4

/**
 * The events of the next `rows` feed rows from event `offset`, read newest first.
 * A row holds every event of one transaction, and a feed may fold more into it,
 * so the event count is not known up front: read until the row after the last
 * one opens, and cut there. `countRows` says how many rows the feed draws.
 */
export async function readActivityRows<T extends BsActivityEvent>(
  read: (limit: number, offset: number) => Promise<T[]>,
  rows: number,
  offset: number,
  countRows: (events: T[]) => number = events => new Set(events.map(sameTxKey)).size,
): Promise<{ events: T[]; hasMore: boolean }> {
  const chunk = rows * 2 + 1
  const events: T[] = []
  for (let reads = 0; reads < MAX_READS; reads++) {
    const page = await read(chunk, offset + events.length)
    for (const event of page) {
      // ponytail: recounts per event, at most MAX_READS * chunk events.
      if (countRows([...events, event]) > rows) return { events, hasMore: true }
      events.push(event)
    }
    if (page.length < chunk) return { events, hasMore: false }
  }
  return { events, hasMore: true }
}

/**
 * The loaded events a feed can draw while older ones are still unloaded. Pages
 * are cut by time, so only the oldest loaded moment can be incomplete, and
 * transactions sharing it can interleave: a bridge send without the cash out
 * inside it, a purchase without its mint. Everything at that moment waits for
 * the next page, where it arrives whole. With nothing more to load it shows as it
 * is; when that moment is all that is loaded nothing shows and the feed reads on.
 */
export function withoutPartialOldest<T extends BsActivityEvent>(events: T[], more: boolean): T[] {
  if (!more || !events.length) return events
  const oldest = events[events.length - 1].timestamp
  return events.filter(event => event.timestamp !== oldest)
}

/** The chains the events happened on, in display order: the activity chain filter's choices. */
export function activityChains(events: readonly BsActivityEvent[]): number[] {
  return [...new Set(events.map(event => event.chainId))].sort(byChainOrder)
}

/** The events on `chainId`, or all of them when no chain is chosen or the chosen one has none loaded. */
export function activityOnChain<T extends BsActivityEvent>(events: readonly T[], chainId: number | null): readonly T[] {
  if (chainId === null || !events.some(event => event.chainId === chainId)) return events
  return events.filter(event => event.chainId === chainId)
}

/**
 * A sucker cashes out its own tokens inside a bridge send (`prepare`); the send's row says what
 * happened, so that cash out never makes a row or a fragment.
 */
export function withoutBridgeCashOuts<T extends BsActivityEvent>(events: readonly T[]): T[] {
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
function eventDisplaySignature(event: BsActivityEvent, addedTierIds: ReadonlySet<string>): string {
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
  // A purchased tier links to one chain's shop, even when a collection has the same address elsewhere. A tier added
  // in the same transaction is the item being added, so the same add on each chain folds into one row.
  if (event.mintNftEvent) {
    const tierId = String(event.mintNftEvent.tierId)
    return addedTierIds.has(tierId) ? `mintNft:added:${tierId}` : `mintNft:${event.chainId}:${tierId}`
  }
  if (event.deployErc20Event) return `erc20:${event.deployErc20Event.symbol}`
  if (event.setUriEvent) return 'setUri'
  if (event.projectTransferEvent) return `transfer:${event.projectTransferEvent.owner}`
  if (event.operatorPermissionsSetEvent)
    return `permissions:${event.operatorPermissionsSetEvent.operator}:${event.operatorPermissionsSetEvent.isRevnetOperator}`
  if (event.rulesetQueuedEvent) return 'rulesetQueued'
  if (event.addNftTierEvent)
    return `addTier:${event.addNftTierEvent.tierId}:${event.addNftTierEvent.price}:${event.addNftTierEvent.category}`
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
  /** Each chain's own events, in `chains` order: the row's amount is their sum. */
  groups: T[][]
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
  const byTx = new Map(groups.map(group => [`${group[0].chainId}:${group[0].txHash}`, group]))
  return mergeCrossChainActivityGroups(groups.map(group => {
    const addedTierIds = new Set(group.flatMap(event =>
      event.addNftTierEvent ? [String(event.addNftTierEvent.tierId)] : []))
    return {
      value: group,
      signature: `${scope(group)}|${group[0].from}|${group
        .map(event => eventDisplaySignature(event, addedTierIds))
        .sort()
        .join('||')}`,
      chainId: group[0].chainId,
      txHash: group[0].txHash,
      timestamp: group[0].timestamp,
    }
  })).map(({ value: group, chains }) => ({
    group,
    chains,
    groups: chains.map(chain => byTx.get(`${chain.chainId}:${chain.txHash}`) ?? group),
  }))
}

/** One row per action: a transaction's events together, and the same action on a project's other chains folded in. */
export function freshRows(events: readonly BsFreshActivityEvent[]) {
  return mergeCrossChainGroups(
    groupSameTxEvents(events),
    ([event]) => event.suckerGroupId ?? `${event.chainId}:${event.projectId}`,
  )
}
