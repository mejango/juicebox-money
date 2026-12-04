import { jb721TiersHookAbi, jbPricesAbi } from '@bananapus/nana-sdk-core'
import { zeroAddress, type Address, type PublicClient } from 'viem'
import { contractReverted } from '@/lib/errors'

/** The payment-token units per shop unit used by JB721TiersHookLib.normalizePaymentValue.
 * One batch shares the hook's immutable oracle, and same-currency payments never need it. */
export function shopPriceReader(client: PublicClient, hook: Address, projectId: bigint, shopCurrency: number) {
  let oracle: Promise<Address> | undefined
  return async ({ currency, decimals }: { currency: number; decimals: number }): Promise<bigint> => {
    if (currency === shopCurrency) return 10n ** BigInt(decimals)
    oracle ??= client.readContract({ address: hook, abi: jb721TiersHookAbi, functionName: 'PRICES' })
    const address = await oracle
    if (address === zeroAddress) return 0n
    try {
      return await client.readContract({ address, abi: jbPricesAbi, functionName: 'pricePerUnitOf',
        args: [projectId, BigInt(currency), BigInt(shopCurrency), BigInt(decimals)] })
    } catch (error) {
      if (contractReverted(error)) return 0n
      throw error
    }
  }
}
