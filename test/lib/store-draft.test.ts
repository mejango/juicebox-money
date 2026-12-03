import { expect, it } from 'vitest'
import { discountUnits, itemDiscountOk, itemPriceText } from '@/components/create/store-draft'

it('takes a discount only in the half percents the hook holds, and never rounds one', () => {
  for (const ok of ['', '0', '0.5', '12.5', '100', '7.0', '.5', '.0']) expect(itemDiscountOk(ok)).toBe(true)
  for (const bad of ['100.01', '99.99999999999999999', '12.3', '0.25', '100.5', '-1', '1e1', 'abc']) expect(itemDiscountOk(bad)).toBe(false)
  expect(discountUnits('12.5')).toBe(25)
  expect(discountUnits('')).toBe(0)
  // 12.3% used to be stored as 12.5%.
  expect(() => discountUnits('12.3')).toThrow('steps of 0.5')
})

it('states what a shopper pays, free at 100% off', () => {
  expect(itemPriceText({ price: '2', discountPct: '' }, 'ETH', 18)).toBe('2 ETH')
  expect(itemPriceText({ price: '2', discountPct: '12.5' }, 'ETH', 18)).toBe('1.75 ETH (2 ETH less 12.5%)')
  expect(itemPriceText({ price: '25', discountPct: '100' }, 'USD', 6)).toBe('Free (25 USD less 100%)')
  // A batch saved before discounts were kept has none to state.
  expect(itemPriceText({ price: '25' }, 'USD', 6)).toBe('25 USD')
})
