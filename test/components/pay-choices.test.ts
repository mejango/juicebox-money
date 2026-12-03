import { pickedTokenIndex } from '@/lib/pay-choices'
import { expect, it } from 'vitest'

it('finds a picked token by symbol when the chain changes its address', () => {
  const tokens = [{ key: 'a', symbol: 'ETH' }, { key: 'b', symbol: 'USDC' }]
  const keyOf = (token: { key: string }) => token.key
  expect(pickedTokenIndex(tokens, 'b', 'ETH', keyOf)).toBe(1)
  expect(pickedTokenIndex(tokens, 'old', 'USDC', keyOf)).toBe(1)
  expect(pickedTokenIndex(tokens, 'old', 'DAI', keyOf)).toBe(-1)
})
