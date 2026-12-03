/**
 * Where a picked token sits in a re-resolved list. Addresses differ across chains, so a token
 * absent by key is looked for by symbol. -1 when this list does not have it.
 */
export function pickedTokenIndex<T extends { symbol: string }>(
  tokens: readonly T[],
  key: string,
  symbol: string,
  keyOf: (token: T) => string,
): number {
  const byKey = tokens.findIndex(token => keyOf(token) === key)
  return byKey >= 0 ? byKey : tokens.findIndex(token => token.symbol === symbol)
}
