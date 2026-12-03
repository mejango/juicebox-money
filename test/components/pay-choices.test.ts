import { NATIVE_TOKEN, USDC_ADDRESSES } from '@bananapus/nana-sdk-core'
import { payTokenLabels, pickedPayToken, pickedTokenIndex } from '@/lib/pay-choices'
import { expect, it } from 'vitest'

type Token = { token: string; viaRouter: boolean; symbol: string }
const keyOf = (token: Token) => `${token.token.toLowerCase()}:${token.viaRouter}`
const FAKE = '0x00000000000000000000000000000000000000aa'
const eth: Token = { token: NATIVE_TOKEN, viaRouter: false, symbol: 'ETH' }
const usdc = (chainId: 1 | 8453 | 11155111, viaRouter = false): Token => ({ token: USDC_ADDRESSES[chainId], viaRouter, symbol: 'USDC' })
const fake: Token = { token: FAKE, viaRouter: false, symbol: 'USDC' }

it('keeps only the exact token and route on the same chain', () => {
  const picked = pickedPayToken(usdc(1), 1, keyOf)
  expect(pickedTokenIndex([eth, usdc(1)], picked, 1, keyOf)).toBe(1)
  // Same ticker, another contract or another route: not the payer's token.
  expect(pickedTokenIndex([eth, fake], picked, 1, keyOf)).toBe(-1)
  expect(pickedTokenIndex([eth, usdc(1, true)], picked, 1, keyOf)).toBe(-1)
})

it('carries only a verified asset on the same kind of route to another chain', () => {
  expect(pickedTokenIndex([usdc(8453), eth], pickedPayToken(eth, 1, keyOf), 8453, keyOf)).toBe(1)
  expect(pickedTokenIndex([eth, usdc(8453)], pickedPayToken(usdc(1), 1, keyOf), 8453, keyOf)).toBe(1)
  expect(pickedTokenIndex([eth, usdc(8453, true)], pickedPayToken(usdc(1), 1, keyOf), 8453, keyOf)).toBe(-1)
  expect(pickedTokenIndex([eth], pickedPayToken(eth, 1, keyOf), 11155111, keyOf)).toBe(-1)
  expect(pickedTokenIndex([usdc(1)], pickedPayToken(usdc(11155111), 11155111, keyOf), 1, keyOf)).toBe(-1)
  // A ticker match is not an asset match, in either direction.
  expect(pickedTokenIndex([eth, { ...fake }], pickedPayToken(usdc(1), 1, keyOf), 8453, keyOf)).toBe(-1)
  expect(pickedTokenIndex([eth, usdc(8453), fake], pickedPayToken(fake, 1, keyOf), 8453, keyOf)).toBe(-1)
})

it('tells tokens with one ticker apart', () => {
  expect(payTokenLabels([eth, usdc(1)])).toEqual(['ETH', 'USDC'])
  const labels = payTokenLabels([fake, usdc(1, true)])
  expect(labels[0]).toMatch(/^USDC \(0x.*\)$/)
  expect(labels[1]).toMatch(/^USDC \(0x.*, swapped\)$/)
  expect(labels[0]).not.toBe(labels[1])
})
