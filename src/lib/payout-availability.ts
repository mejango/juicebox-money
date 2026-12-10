import { JBCoreContracts, SPLITS_TOTAL_PERCENT, jbPricesAbi, jbV6ContractAddress, type JBChainId } from '@bananapus/nana-sdk-core'
import type { PublicClient } from 'viem'

const PRICE_SCALE = 10n ** 18n

export type PayoutAvailability = {
  /** Input in payout-limit currency, scaled to the accounting token's decimals. */
  amount: bigint
  /** Accounting-token units the terminal can distribute, before recipient fees. */
  gross: bigint
}

/** JBPayoutSplitGroupLib allocates each configured split from the amount and percent still unassigned. */
export function payoutSplitAmounts(gross: bigint, splits: readonly { percent: number | bigint }[]) {
  const amounts: bigint[] = []
  let leftover = gross
  let remainingPercent = BigInt(SPLITS_TOTAL_PERCENT)
  for (const split of splits) {
    const percent = BigInt(split.percent)
    const amount = leftover * percent / remainingPercent
    amounts.push(amount)
    leftover -= amount
    remainingPercent -= percent
  }
  return { amounts, leftover }
}

/** JBTerminalStore.recordPayoutFor converts input to token units by rounding down. */
export function payoutAvailability(balance: bigint, remaining: bigint, price: bigint | null): PayoutAvailability | null {
  if (balance === 0n || remaining === 0n) return { amount: 0n, gross: 0n }
  if (price === null || price <= 0n) return null
  // Largest input whose rounded token output is strictly less than balance + 1.
  const balanceCap = ((balance + 1n) * price - 1n) / PRICE_SCALE
  const gross = (remaining < balanceCap ? remaining : balanceCap) * PRICE_SCALE / price
  // Use only the limit needed for this output. Extra input can round to the same token amount.
  const amount = (gross * price + PRICE_SCALE - 1n) / PRICE_SCALE
  return { amount, gross }
}

export async function readPayoutAvailability(
  client: PublicClient,
  project: { chainId: JBChainId; projectId: number },
  context: { balance: bigint; currency: number },
  remaining: bigint,
  limitCurrency: number,
): Promise<PayoutAvailability | null> {
  if (!remaining || !context.balance || limitCurrency === context.currency) {
    return payoutAvailability(context.balance, remaining, PRICE_SCALE)
  }
  const price = await client.readContract({
    address: jbV6ContractAddress[JBCoreContracts.JBPrices][project.chainId],
    abi: jbPricesAbi,
    functionName: 'pricePerUnitOf',
    args: [BigInt(project.projectId), BigInt(limitCurrency), BigInt(context.currency), 18n],
  }).catch(() => null)
  return payoutAvailability(context.balance, remaining, price)
}
