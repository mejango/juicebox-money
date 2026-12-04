import { describe, expect, it } from 'vitest'
import { shopCartTotal, shopCheckoutBlocked } from '@/lib/shop-cart-total'

describe('shop subtotal', () => {
  it('totals mixed discounted prices exactly, independently of category ordering and omitted quantities', () => {
    const tiers = [
      { id: 3, price: 101n, discountPercent: 1 },
      { id: 1, price: 1_000_000_000_000_000_001n, discountPercent: 0 },
      { id: 2, price: 200n, discountPercent: 50 },
      { id: 4, price: 999n, discountPercent: 0 },
    ]
    expect(shopCartTotal(tiers, { 1: 2, 2: 3, 3: 4, 99: 12 })).toBe(2_000_000_000_000_000_856n)
    expect(shopCartTotal(tiers.filter(tier => tier.id === 2), { 1: 2, 2: 3 })).toBe(450n)
  })

  it('returns zero for empty selections and free tiers without requiring a payment route', () => {
    expect(shopCartTotal([], { 1: 2 })).toBe(0n)
    expect(shopCartTotal([{ id: 1, price: 100n, discountPercent: 0 }], {})).toBe(0n)
    expect(shopCartTotal([{ id: 1, price: 0n, discountPercent: 0 }], { 1: 8 })).toBe(0n)
  })
})

describe('shop checkout gate', () => {
  const ready = { count: 1, routesLoading: false, creditsLoading: false, creditsFailed: false, matchesToken: true, collectionActive: true }
  it('lets a settled cart through and an empty cart never blocks', () => {
    expect(shopCheckoutBlocked(ready)).toBe(false)
    expect(shopCheckoutBlocked({ ...ready, count: 0, creditsFailed: true })).toBe(false)
  })
  it('refuses items whose collection is not verified as the active one, and never an empty cart', () => {
    expect(shopCheckoutBlocked({ ...ready, collectionActive: false })).toBe(true)
    expect(shopCheckoutBlocked({ ...ready, count: 0, collectionActive: false })).toBe(false)
  })
  it('waits for a credit read that failed, since unread credit is not zero credit', () => {
    expect(shopCheckoutBlocked({ ...ready, creditsFailed: true })).toBe(true)
    expect(shopCheckoutBlocked({ ...ready, creditsLoading: true })).toBe(true)
    expect(shopCheckoutBlocked({ ...ready, matchesToken: false })).toBe(true)
  })
})
