import type { Address, PublicClient } from 'viem'
import { resolvedAddress } from '@/lib/ens'
import { chainName } from '@/lib/urn'

type HookRow = { kind: string; hookKind?: string; hookAddress: string }

/**
 * Why rows that name a split hook by address can't be saved, or null. A call to an
 * address with no code reverts outside the payer's try/catch, so one such row stops
 * every sale, payout or reserved-token distribution it is part of. Throws when a
 * chain can't be read.
 */
export async function splitHookProblem(
  rows: readonly HookRow[],
  chainIds: readonly number[],
  clientOf: (chainId: number) => Pick<PublicClient, 'getCode'>,
): Promise<string | null> {
  const hooks = [
    ...new Set(
      rows
        // Market maker and Sticky rows encode this app's own deployments.
        .filter(row => row.kind === 'hook' && row.hookKind !== 'fundmarket' && row.hookKind !== 'sticky')
        .map(row => resolvedAddress(row.hookAddress))
        .filter((hook): hook is Address => hook !== null),
    ),
  ]
  const missing = (
    await Promise.all(
      hooks.flatMap(hook =>
        chainIds.map(async chainId => {
          const code = await clientOf(chainId).getCode({ address: hook })
          return !code || code === '0x' ? `${hook.slice(0, 6)}…${hook.slice(-4)} on ${chainName(chainId)}` : null
        }),
      ),
    )
  ).filter(Boolean)
  return missing.length
    ? `No hook contract at ${missing.join(', ')}. A hook recipient must be deployed on every chain it is used on.`
    : null
}
