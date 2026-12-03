import { walletSplitDestination } from '@/lib/splits-types'
import { zeroAddress, type Address } from 'viem'
import { isStickyRow, projectIdOk, walletOk, type DraftSplit } from '@/components/create/SplitsEditor'
import { resolvedAddress } from '@/lib/ens'
import { requireLpSplitHook } from '@/lib/launch'
import { requireStickyDistributor, stickyDraftGroupId } from '@/lib/sticky'

/** A split's on-chain recipient fields: everything but its percent. */
export type SplitRecipientFields = {
  projectId: bigint
  beneficiary: Address
  preferAddToBalance: boolean
  lockedUntil: number
  hook: Address
}

/**
 * The recipient tail of a split row on one chain: an address (per-chain
 * override, then the default; ENS already resolved into the sync cache), a
 * project id plus token beneficiary, or a split hook (Sticky holders included). Assumes
 * the row passed `splitOk`, so every referenced address resolves.
 */
export function draftSplitRecipient(
  row: DraftSplit,
  chainId: number,
): SplitRecipientFields {
  const override = row.perChain[chainId]?.trim() || ''
  const lockedUntil = row.lockedUntil
    ? Math.floor(new Date(row.lockedUntil).getTime() / 1000)
    : 0
  if (isStickyRow(row)) {
    return {
      projectId: stickyDraftGroupId(row),
      beneficiary: resolvedAddress(row.beneficiary)!,
      preferAddToBalance: false,
      lockedUntil,
      hook: requireStickyDistributor(chainId),
    }
  }
  if (row.kind === 'hook') {
    if (row.hookKind !== 'fundmarket' && !walletOk(row.hookAddress)) throw new Error('A split hook needs a nonzero contract address.')
    const optionalId = row.projectId.trim().replace('#', '')
    return {
      projectId: optionalId ? BigInt(optionalId) : 0n,
      beneficiary: resolvedAddress(row.beneficiary) ?? zeroAddress,
      preferAddToBalance: false,
      lockedUntil,
      hook:
        row.hookKind === 'fundmarket'
          ? requireLpSplitHook(chainId)
          : resolvedAddress(row.hookAddress)!,
    }
  }
  if (row.kind === 'project') {
    const project = override || row.projectId
    if (!projectIdOk(project)) throw new Error('A project split needs a positive project ID.')
    const id = project.trim().replace('#', '')
    const beneficiary =
      row.perChainBeneficiary[chainId]?.trim() || row.beneficiary
    return {
      projectId: BigInt(id),
      beneficiary: row.preferAddToBalance
        ? (resolvedAddress(beneficiary) ?? zeroAddress)
        : resolvedAddress(beneficiary)!,
      preferAddToBalance: row.preferAddToBalance,
      lockedUntil,
      hook: zeroAddress,
    }
  }
  const recipient = walletSplitDestination(row, chainId)
  if (recipient === null) {
    return { projectId: 0n, beneficiary: zeroAddress, preferAddToBalance: false, lockedUntil, hook: zeroAddress }
  }
  // The zero address pays the distribution caller onchain, so a wallet row never encodes it:
  // that recipient is only ever the explicit 'caller' kind above.
  if (!walletOk(recipient)) {
    throw new Error('A recipient needs a wallet address.')
  }
  return {
    projectId: 0n,
    beneficiary: resolvedAddress(recipient)!,
    preferAddToBalance: false,
    lockedUntil,
    hook: zeroAddress,
  }
}