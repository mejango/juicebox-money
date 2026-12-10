import {
  JBCoreContracts,
  USD_CURRENCY_ID,
  jbV6ContractAddress,
  jbPricesAbi,
  jbTerminalStoreAbi,
  type JBChainId,
} from '@bananapus/nana-sdk-core'
import type { getAccountingContexts } from '@bananapus/nana-sdk-core/v6'
import type { Address, PublicClient } from 'viem'
import type { DisplayProject } from './project-display-cache'
import { contractReverted } from './errors'
import { treasuryUsdValue } from './format'
import { isCanonicalUsdc, tokenSymbol } from './token-symbol'

type TreasuryRow = {
  chainId: number
  symbol: string
  decimals: number
  balance: bigint
  /** 18-decimal fixed-point USD. Null means no trustworthy USD feed. */
  usd: bigint | null
  priceUnavailable?: boolean
}

type ChainTreasury = {
  chainId: number
  verified: boolean
  rows: TreasuryRow[]
}

export const TREASURY_FRESHNESS_MS = 30_000

export function combineTreasuries(chains: ChainTreasury[]) {
  return {
    rows: chains.flatMap(chain => chain.rows),
    failedChainIds: chains.filter(chain => !chain.verified).map(chain => chain.chainId),
  }
}

export type TreasurySnapshot = { value: ReturnType<typeof combineTreasuries>; updatedAt: number }

/**
 * The priced tokens' USD total, and the symbols of held tokens with no USD price, which it
 * leaves out. Null while any chain is unread: its holdings are unknown, not unpriced.
 */
export function treasuryTotal(
  rows: ReadonlyArray<Pick<TreasuryRow, 'symbol' | 'balance' | 'usd'>>,
  failedChainIds: readonly number[],
): { usd: bigint; unpriced: string[] } | null {
  if (failedChainIds.length > 0) return null
  return {
    usd: rows.reduce((sum, row) => sum + (row.usd ?? 0n), 0n),
    unpriced: [
      ...new Set(
        rows.filter(row => row.balance !== 0n && row.usd == null).map(row => row.symbol),
      ),
    ],
  }
}

/**
 * The USD price of one whole accounting-token unit, at 18 decimals: JBPrices checks the project's
 * feeds first, then protocol defaults. Null when the chain answers that no feed exists. A read
 * that fails throws, since the token may well have a price: its chain is unread, not unpriced.
 */
export async function readTreasuryUsdPrice(
  client: PublicClient,
  prices: Address,
  projectId: bigint,
  currency: number,
): Promise<bigint | null> {
  try {
    return await client.readContract({
      address: prices,
      abi: jbPricesAbi,
      functionName: 'pricePerUnitOf',
      args: [projectId, BigInt(USD_CURRENCY_ID(6)), BigInt(currency), 18n],
    })
  } catch (error) {
    if (contractReverted(error)) return null
    throw error
  }
}

export async function readChainTreasury(
  client: PublicClient | undefined,
  [rawChainId, rawProjectId]: [number, number],
  readContexts: (client: PublicClient, project: DisplayProject) => ReturnType<typeof getAccountingContexts>,
): Promise<ChainTreasury> {
  const chainId = rawChainId as JBChainId
  const terminal = jbV6ContractAddress[JBCoreContracts.JBMultiTerminal][
    chainId
  ] as Address | undefined
  const store = jbV6ContractAddress[JBCoreContracts.JBTerminalStore][
    chainId
  ] as Address | undefined
  const prices = jbV6ContractAddress[JBCoreContracts.JBPrices][chainId] as
    | Address
    | undefined

  if (!client || !terminal || !store || !prices) {
    return { chainId, verified: false, rows: [] }
  }

  try {
    const projectId = BigInt(rawProjectId)
    const contexts = await readContexts(client, { chainId, projectId })
    const results = await Promise.allSettled(
      contexts.map(async (context): Promise<TreasuryRow> => {
        const [balance, symbol] = await Promise.all([
          client.readContract({
            address: store,
            abi: jbTerminalStoreAbi,
            functionName: 'balanceOf',
            args: [terminal, projectId, context.token],
          }),
          tokenSymbol(client, context.token, { chainId }),
        ])

        // Keep the verified token amount visible even if the price RPC is down.
        const usdPrice = balance === 0n ? 0n
          : await readTreasuryUsdPrice(client, prices, projectId, context.currency).catch(() => undefined)
        const usd = usdPrice === undefined ? null : treasuryUsdValue({
          balance,
          usdPrice,
          canonicalUsdc: isCanonicalUsdc(context.token, chainId),
          decimals: context.decimals,
        })

        return {
          chainId,
          symbol,
          decimals: context.decimals,
          balance,
          usd,
          ...(usdPrice === undefined && { priceUnavailable: true }),
        }
      }),
    )

    const rows = results.flatMap(result => result.status === 'fulfilled' ? [result.value] : [])
    const verified = rows.length === contexts.length && rows.every(row => !row.priceUnavailable)
    return { chainId, verified, rows }
  } catch {
    return { chainId, verified: false, rows: [] }
  }
}
