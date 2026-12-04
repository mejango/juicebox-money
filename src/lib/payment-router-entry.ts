import { NATIVE_TOKEN, jbRouterTerminalRegistryAbi } from '@bananapus/nana-sdk-core'
import type { PayRouteCandidate } from '@bananapus/nana-sdk-core/v6'
import { isAddressEqual, zeroAddress, type Address, type PublicClient } from 'viem'
import { contractReverted } from '@/lib/errors'
import { knownPaymentRouterEntries, rolloutAddress } from './rollout-addresses'

export { knownPaymentRouterEntries } from './rollout-addresses'

// Canonical router wiring checked by deploy-all-v6's Verify._expectedWrappedNative().
const opStackWeth = '0x4200000000000000000000000000000000000006'
const wrappedNativeByChain: Partial<Record<number, Address>> = {
  1: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2',
  10: opStackWeth,
  8453: opStackWeth,
  42161: '0x82aF49447D8a07e3bd95BD0d56f35241523fBab1',
  11155111: '0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14',
  11155420: opStackWeth,
  84532: opStackWeth,
  421614: '0x980B62Da83eFf3D4576C647993b0c1D7faf17c73',
}

type PaymentContext = { token: Address; viaRouter: boolean; terminal: Address }

/** A registry can forward to a project-selected custom terminal with additional payment currencies. */
export async function readRegistryRoutesToKnownRouter(
  client: Pick<PublicClient, 'readContract'>,
  chainId: number,
  projectId: bigint,
  terminals: readonly Address[],
): Promise<boolean> {
  const registry = rolloutAddress('JBRouterTerminalRegistry', chainId)
  if (!registry || !terminals.some(terminal => isAddressEqual(terminal, registry))) return true
  try {
    const target = await client.readContract({ address: registry, abi: jbRouterTerminalRegistryAbi, functionName: 'terminalOf', args: [projectId] })
    return !isAddressEqual(target, registry) && knownPaymentRouterEntries(chainId).some(entry => isAddressEqual(entry, target))
  } catch {
    // Missing display evidence must not interrupt payment preparation.
    return false
  }
}

/** The quote omits its output token. Only show an exchange if every possible destination uses another currency. */
export function hasOnlyDifferentDestinationCurrencies(
  chainId: number,
  context: PaymentContext | undefined,
  prepared: PayRouteCandidate | undefined,
  surface: { contexts: readonly PaymentContext[]; unknown: readonly Address[] } | undefined,
): boolean {
  if (!context?.viaRouter || prepared?.type !== 'router' || !isAddressEqual(context.terminal, prepared.terminal)
    || !surface || surface.unknown.length > 0) return false
  const wrapped = wrappedNativeByChain[chainId]
  if (!wrapped) return false
  const currency = (token: Address) => isAddressEqual(token, NATIVE_TOKEN) || isAddressEqual(token, zeroAddress) ? wrapped : token
  const destinations = surface.contexts.filter(candidate => !candidate.viaRouter)
  return destinations.length > 0 && destinations.every(candidate => !isAddressEqual(currency(candidate.token), currency(context.token)))
}

/** Preserve the listed entry; a direct gateway/router does not imply an attached registry. */
export function attachedPaymentRouterEntries(chainId: number, terminals: readonly Address[]): Address[] {
  return knownPaymentRouterEntries(chainId)
    .map(known => terminals.find(terminal => isAddressEqual(known, terminal)))
    .filter((terminal): terminal is Address => !!terminal)
}

/** Find an attached entry with a live route for this token without bypassing its gateway. */
export async function readPaymentRouterEntry(
  client: Pick<PublicClient, 'readContract'>,
  {
    chainId,
    projectId,
    terminals,
    token,
    decimals,
  }: {
    chainId: number
    projectId: bigint
    terminals: readonly Address[]
    token: Address
    decimals: number
  },
): Promise<Address | null> {
  for (const terminal of attachedPaymentRouterEntries(chainId, terminals)) {
    try {
      const [ruleset] = await client.readContract({
        address: terminal,
        abi: jbRouterTerminalRegistryAbi,
        functionName: 'previewPayFor',
        args: [projectId, token, 10n ** BigInt(decimals), '0x0000000000000000000000000000000000000001', '0x'],
      })
      if (BigInt(ruleset.id) !== 0n) return terminal
    } catch (error) {
      // A contract revert means this entry cannot route the token. An RPC error
      // leaves its state unknown and must not select a different payment route.
      if (!contractReverted(error)) throw error
    }
  }
  return null
}
