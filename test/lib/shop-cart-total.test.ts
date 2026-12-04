import { describe, expect, it } from 'vitest'
import { publicShopStock, shopCartSuggestion, shopCartTotal, shopCheckoutBlocked, shopPaymentAmount } from '@/lib/shop-cart-total'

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

describe('shop suggestion for a typed payment', () => {
  const tier = (id: number, price: bigint, more: Partial<{ discountPercent: number; remaining: number; unlimited: boolean; cantBuyWithCredits: boolean }> = {}) =>
    ({ id, price, discountPercent: 0, remaining: 1000, unlimited: true, cantBuyWithCredits: false, ...more })
  const direct = { pricePerUnit: 10n ** 18n, pricingDecimals: 18, credits: 0n, preventOverspending: false }

  it('leaves enough stock for reserved mints and accounts for reserves already minted', () => {
    expect(publicShopStock(5, 5, 2)).toBe(3)
    expect(publicShopStock(5, 2, 2)).toBe(0)
    expect(publicShopStock(5, 2, 2, 1)).toBe(1)
    expect(publicShopStock(5, 2, 0)).toBe(2)
  })

  it('rounds the payment an amount owed needs upward', () => {
    expect(shopPaymentAmount(5n, 3n, 0)).toBe(15n)
    expect(shopPaymentAmount(1n, 1n, 1)).toBe(1n)
    expect(shopPaymentAmount(0n, 7n, 6)).toBe(0n)
  })

  it('packs the dearest effective price first, ties by tier id, within stock, ignoring free tiers', () => {
    const tiers = [
      tier(9, 0n),
      tier(1, 100n),
      tier(5, 300n),
      tier(2, 400n, { discountPercent: 50, unlimited: false, remaining: 1 }),
    ]
    expect(shopCartSuggestion(tiers, { ...direct, payment: 750n })).toEqual({ quantities: { 2: 1, 5: 1, 1: 1 }, remainder: 50n })
    // Greedy by price: one 70 with 30 left over, not two 50s.
    expect(shopCartSuggestion([tier(1, 50n), tier(2, 70n)], { ...direct, payment: 100n })).toEqual({ quantities: { 2: 1 }, remainder: 30n })
    expect(shopCartSuggestion(tiers, { ...direct, payment: 99n })).toBeNull()
    expect(shopCartSuggestion([tier(9, 0n)], { ...direct, payment: 99n })).toBeNull()
    expect(shopCartSuggestion(tiers, { ...direct, payment: 0n })).toBeNull()
  })

  it('values a converted payment rounded down and the amount due rounded up', () => {
    // 10 USD items (6 decimals) at 0.0005 ETH per USD.
    const usd = { pricePerUnit: 5n * 10n ** 14n, pricingDecimals: 6, credits: 0n, preventOverspending: false }
    expect(shopCartSuggestion([tier(1, 10_000_000n)], { ...usd, payment: 12n * 10n ** 15n }))
      .toEqual({ quantities: { 1: 2 }, remainder: 2n * 10n ** 15n })
    // 16 payment units are worth 5 pricing units; those 5 need 15.
    expect(shopCartSuggestion([tier(1, 5n)], { ...usd, pricePerUnit: 3n, pricingDecimals: 0, payment: 16n }))
      .toEqual({ quantities: { 1: 1 }, remainder: 1n })
    expect(shopCartSuggestion([tier(1, 5n)], { ...usd, pricePerUnit: 3n, pricingDecimals: 0, payment: 14n })).toBeNull()
    expect(shopCartSuggestion([tier(1, 5n)], { ...usd, pricePerUnit: 0n, payment: 14n })).toBeNull()
  })

  it('suggests at most 99 items across all tiers', () => {
    expect(shopCartSuggestion([tier(1, 1n)], { ...direct, payment: 100n })).toEqual({ quantities: { 1: 99 }, remainder: 1n })
    expect(shopCartSuggestion([tier(1, 10n, { unlimited: false, remaining: 15 }), tier(2, 1n)], { ...direct, payment: 1000n }))
      .toEqual({ quantities: { 1: 15, 2: 84 }, remainder: 766n })
  })

  it('spends credits on unrestricted items and keeps the fresh payment for restricted ones', () => {
    const freshOnly = tier(1, 100n, { cantBuyWithCredits: true })
    expect(shopCartSuggestion([freshOnly, tier(2, 150n)], { ...direct, payment: 100n, credits: 150n })).toEqual({ quantities: { 2: 1, 1: 1 }, remainder: 0n })
    // Credits alone never buy a restricted item.
    expect(shopCartSuggestion([freshOnly], { ...direct, payment: 50n, credits: 500n })).toBeNull()
    expect(shopCartSuggestion([freshOnly], { ...direct, payment: 130n, credits: 500n })).toEqual({ quantities: { 1: 1 }, remainder: 30n })
    // Credits beyond the items leave the whole payment as remainder.
    expect(shopCartSuggestion([tier(2, 150n, { unlimited: false, remaining: 1 })], { ...direct, payment: 40n, credits: 200n }))
      .toEqual({ quantities: { 2: 1 }, remainder: 40n })
  })

  it('suggests nothing with value left over unless the shop is known to accept overspending', () => {
    const tiers = [tier(1, 100n)]
    for (const preventOverspending of [true, undefined]) {
      expect(shopCartSuggestion(tiers, { ...direct, preventOverspending, payment: 300n })).toEqual({ quantities: { 1: 3 }, remainder: 0n })
      expect(shopCartSuggestion(tiers, { ...direct, preventOverspending, payment: 350n })).toBeNull()
      // Unspent credit is a leftover too.
      expect(shopCartSuggestion([tier(1, 100n, { cantBuyWithCredits: true })], { ...direct, preventOverspending, payment: 100n, credits: 1n })).toBeNull()
    }
    expect(shopCartSuggestion(tiers, { ...direct, payment: 350n })).toEqual({ quantities: { 1: 3 }, remainder: 50n })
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
