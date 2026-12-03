import {
  JB_CHAINS,
  NATIVE_TOKEN,
  USDC_ADDRESSES,
  USD_CURRENCY_ID,
  type JBChainId,
} from '@bananapus/nana-sdk-core'
import { erc20Abi, type Address, type PublicClient } from 'viem'
import { truncateAddress } from '@/lib/format'

/**
 * A token's symbol when it needs no read: the chain's native symbol for the
 * NATIVE_TOKEN sentinel, "USDC" for a known USDC deployment, else null.
 */
export function knownTokenSymbol(
  token: string,
  opts: { chainId?: number; nativeSymbol?: string } = {},
): string | null {
  if (token.toLowerCase() === NATIVE_TOKEN.toLowerCase()) {
    return (
      opts.nativeSymbol ??
      (opts.chainId !== undefined
        ? JB_CHAINS[opts.chainId as JBChainId]?.nativeTokenSymbol
        : undefined) ??
      'ETH'
    )
  }
  // When the `symbol()` call fails (a blocked RPC), the truncated address never matches
  // "USDC", and the pay panel then tells a USDC project's payer to buy ETH.
  if (opts.chainId !== undefined && isCanonicalUsdc(token, opts.chainId)) return 'USDC'
  return null
}

/**
 * Whether `token` is the canonical USDC deployment on `chainId`. The address
 * decides, never the ticker: any contract can name itself USDC.
 */
export function isCanonicalUsdc(token: string, chainId: number): boolean {
  return USDC_ADDRESSES[chainId as JBChainId]?.toLowerCase() === token.toLowerCase()
}

/**
 * Read a token's display symbol: `knownTokenSymbol`, else the ERC-20
 * `symbol()` with a truncated address as the fallback for tokens that don't
 * speak it. Pass `nativeSymbol` when it's already resolved, or `chainId` to
 * look it up from JB_CHAINS.
 */
export async function tokenSymbol(
  client: PublicClient,
  token: Address,
  opts: { chainId?: JBChainId; nativeSymbol?: string } = {},
): Promise<string> {
  const known = knownTokenSymbol(token, { ...opts, chainId: opts.chainId ?? client.chain?.id })
  if (known) return known
  return client
    .readContract({ address: token, abi: erc20Abi, functionName: 'symbol' })
    .then(s => s as string)
    .catch(() => truncateAddress(token))
}

/**
 * A token's symbol as a cached read: an ERC-20 symbol does not change, so one
 * answer serves the session. A failed read is an error, never a cached guess.
 */
export function tokenSymbolQuery(client: PublicClient, token: Address, chainId: JBChainId) {
  return {
    queryKey: ['tokenSymbol', chainId, token.toLowerCase()] as const,
    staleTime: Number.POSITIVE_INFINITY,
    retry: 1,
    queryFn: async (): Promise<string> =>
      knownTokenSymbol(token, { chainId }) ??
      (await client.readContract({ address: token, abi: erc20Abi, functionName: 'symbol' })),
  }
}

/**
 * The currency a ruleset prices its tokens in, as people read it: ETH, USD,
 * or the symbol of the accepted token whose currency it names.
 */
export function baseCurrencyLabel(
  currency: number,
  contexts?: readonly { currency: number; symbol: string }[],
): string {
  if (currency === 1) return 'ETH'
  if (currency === USD_CURRENCY_ID(6)) return 'USD'
  const match = contexts?.find(ctx => ctx.currency === currency)
  return match ? match.symbol : `currency ${currency}`
}
