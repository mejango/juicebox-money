import { zeroAddress, type Address } from 'viem'
import type { DraftSplit } from '@/components/create/SplitsEditor'

/** A live split as returned by JBSplits.splitsOf. */
export type RawSplit = {
  percent: number
  projectId: bigint
  beneficiary: Address
  preferAddToBalance: boolean
  lockedUntil: number
  hook: Address
}

/** How a payout or reserved split with no beneficiary, project or hook reads wherever it is shown. */
export const CALLER_LABEL = 'Distribution caller'

/**
 * A stored payout or reserved-token split that pays whoever sends the distribution:
 * JBMultiTerminal and JBController fall back to the message sender when a split names no
 * hook, project or beneficiary. A shop tier split of that shape pays nobody: the hook leaves
 * the funds in the project (JB721TiersHookLib._sendPayoutToSplit).
 */
export function isCallerSplit(split: Pick<RawSplit, 'projectId' | 'beneficiary' | 'hook'>): boolean {
  return split.projectId === 0n && BigInt(split.hook) === 0n && BigInt(split.beneficiary) === 0n
}

/** A blank wallet is invalid. Only an explicit caller selection returns null. */
export function walletSplitDestination(row: DraftSplit, chainId?: number): string | null {
  if (chainId !== undefined) {
    if (row.callerOn?.includes(chainId)) return null
    const override = row.perChain[chainId]?.trim()
    if (override) return override
  }
  return row.kind === 'caller' ? null : row.recipient
}

/** In files and older core drafts a zero wallet denotes the caller. Keep all chain overrides. */
export function readWalletSplit(recipient: string, overrides: Record<number, string>): Pick<DraftSplit, 'kind' | 'recipient' | 'perChain' | 'callerOn'> {
  const caller = recipient.trim().toLowerCase() === zeroAddress
  const perChain: Record<number, string> = {}
  const callerOn: number[] = []
  for (const [id, wallet] of Object.entries(overrides)) {
    if (wallet.trim().toLowerCase() === zeroAddress) {
      if (!caller) callerOn.push(Number(id))
    }
    else perChain[Number(id)] = wallet
  }
  return { kind: caller ? 'caller' : 'address', recipient: caller ? '' : recipient, perChain, ...(callerOn.length ? { callerOn } : {}) }
}
