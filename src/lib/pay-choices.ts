import { NATIVE_TOKEN } from '@bananapus/nana-sdk-core'
import { environmentForChainIds } from '@/lib/chains'
import { isCanonicalUsdc } from '@/lib/token-symbol'

type PayToken = { token: string; viaRouter: boolean; symbol: string }

/** The payer's token: its exact identity on the chain it was picked on. */
export type PickedPayToken = {
  key: string
  chainId: number
  /** The asset it is known to be on every chain, or null when only its own chain knows it. */
  asset: 'native' | 'usdc' | null
  viaRouter: boolean
  symbol: string
}

/** Assets that are the same thing on every chain: the native token and canonical USDC. */
function payAsset(token: string, chainId: number): PickedPayToken['asset'] {
  if (token.toLowerCase() === NATIVE_TOKEN.toLowerCase()) return 'native'
  return isCanonicalUsdc(token, chainId) ? 'usdc' : null
}

export function pickedPayToken<T extends PayToken>(
  token: T,
  chainId: number,
  keyOf: (token: T) => string,
): PickedPayToken {
  return {
    key: keyOf(token),
    chainId,
    asset: payAsset(token.token, chainId),
    viaRouter: token.viaRouter,
    symbol: token.symbol,
  }
}

/**
 * Where a picked token sits in a re-resolved list, or -1. On its own chain only the exact
 * token and route count. On another chain only the same verified asset on the same kind of
 * route counts. A shared ticker is never a match: any contract can name itself anything.
 */
export function pickedTokenIndex<T extends PayToken>(
  tokens: readonly T[],
  picked: PickedPayToken,
  chainId: number,
  keyOf: (token: T) => string,
): number {
  if (picked.chainId === chainId) return tokens.findIndex(token => keyOf(token) === picked.key)
  if (!picked.asset || environmentForChainIds([picked.chainId]) !== environmentForChainIds([chainId])) return -1
  return tokens.findIndex(
    token => token.viaRouter === picked.viaRouter && payAsset(token.token, chainId) === picked.asset,
  )
}

/** Menu labels: tokens sharing a ticker are told apart by what they are. */
export function payTokenLabels(tokens: readonly PayToken[]): string[] {
  return tokens.map(token =>
    tokens.filter(other => other.symbol.toUpperCase() === token.symbol.toUpperCase()).length < 2
      ? token.symbol
      : `${token.symbol} (${
          token.token.toLowerCase() === NATIVE_TOKEN.toLowerCase()
            ? 'native'
            : token.token
        }${token.viaRouter ? ', swapped' : ''})`,
  )
}
