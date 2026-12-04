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
    expect(shopCartSuggestion(tiers, { ...direct, payment: 750n })).toEqual({ 2: 1, 5: 1, 1: 1 })
    // Greedy by price: one 70 with 30 left over, not two 50s.
    expect(shopCartSuggestion([tier(1, 50n), tier(2, 70n)], { ...direct, payment: 100n })).toEqual({ 2: 1 })
    expect(shopCartSuggestion(tiers, { ...direct, payment: 99n })).toBeNull()
    expect(shopCartSuggestion([tier(9, 0n)], { ...direct, payment: 99n })).toBeNull()
    expect(shopCartSuggestion(tiers, { ...direct, payment: 0n })).toBeNull()
  })

  it('rounds a converted payment down before suggesting items', () => {
    // 10 USD items (6 decimals) at 0.0005 ETH per USD.
    const usd = { pricePerUnit: 5n * 10n ** 14n, pricingDecimals: 6, credits: 0n, preventOverspending: false }
    expect(shopCartSuggestion([tier(1, 10_000_000n)], { ...usd, payment: 12n * 10n ** 15n }))
      .toEqual({ 1: 2 })
    // 16 payment units are worth 5 pricing units; those 5 need 15.
    expect(shopCartSuggestion([tier(1, 5n)], { ...usd, pricePerUnit: 3n, pricingDecimals: 0, payment: 16n }))
      .toEqual({ 1: 1 })
    expect(shopCartSuggestion([tier(1, 5n)], { ...usd, pricePerUnit: 3n, pricingDecimals: 0, payment: 14n })).toBeNull()
    expect(shopCartSuggestion([tier(1, 5n)], { ...usd, pricePerUnit: 0n, payment: 14n })).toBeNull()
  })

  it('suggests at most 99 items across all tiers', () => {
    expect(shopCartSuggestion([tier(1, 1n)], { ...direct, payment: 100n })).toEqual({ 1: 99 })
    expect(shopCartSuggestion([tier(1, 10n, { unlimited: false, remaining: 15 }), tier(2, 1n)], { ...direct, payment: 1000n }))
      .toEqual({ 1: 15, 2: 84 })
  })

  it('spends credits on unrestricted items and keeps the fresh payment for restricted ones', () => {
    const freshOnly = tier(1, 100n, { cantBuyWithCredits: true })
    expect(shopCartSuggestion([freshOnly, tier(2, 150n)], { ...direct, payment: 100n, credits: 150n })).toEqual({ 2: 1, 1: 1 })
    // Credits alone never buy a restricted item.
    expect(shopCartSuggestion([freshOnly], { ...direct, payment: 50n, credits: 500n })).toBeNull()
    expect(shopCartSuggestion([freshOnly], { ...direct, payment: 130n, credits: 500n })).toEqual({ 1: 1 })
    // Credits beyond the items leave the whole payment as remainder.
    expect(shopCartSuggestion([tier(2, 150n, { unlimited: false, remaining: 1 })], { ...direct, payment: 40n, credits: 200n }))
      .toEqual({ 2: 1 })
  })

  it('suggests nothing with value left over unless the shop is known to accept overspending', () => {
    const tiers = [tier(1, 100n)]
    for (const preventOverspending of [true, undefined]) {
      expect(shopCartSuggestion(tiers, { ...direct, preventOverspending, payment: 300n })).toEqual({ 1: 3 })
      expect(shopCartSuggestion(tiers, { ...direct, preventOverspending, payment: 350n })).toBeNull()
      // Unspent credit is a leftover too.
      expect(shopCartSuggestion([tier(1, 100n, { cantBuyWithCredits: true })], { ...direct, preventOverspending, payment: 100n, credits: 1n })).toBeNull()
    }
    expect(shopCartSuggestion(tiers, { ...direct, payment: 350n })).toEqual({ 1: 3 })
  })

  it('offers only the extras a selected cart leaves room for, after its cost and stock', () => {
    const tiers = [tier(1, 100n), tier(2, 400n, { discountPercent: 50, remaining: 1 })]
    // The cart holds the last 300 item: 450 of value is left for four more at 100.
    expect(shopCartSuggestion(tiers, { ...direct, payment: 750n, selected: { 2: 1 } })).toEqual({ 1: 4 })
    expect(shopCartSuggestion(tiers, { ...direct, payment: 750n, selected: { 1: 2 } })).toEqual({ 2: 1, 1: 2 })
    // An empty or zeroed selection changes nothing.
    expect(shopCartSuggestion(tiers, { ...direct, payment: 750n, selected: { 7: 0 } })).toEqual(shopCartSuggestion(tiers, { ...direct, payment: 750n }))
    // Nothing more fits.
    expect(shopCartSuggestion(tiers, { ...direct, payment: 350n, selected: { 2: 1 } })).toBeNull()
    // Public stock, not raw supply, is what the cart draws down.
    const reserved = [{ ...tier(1, 10n, { remaining: 5 }), publicRemaining: 2 }]
    expect(shopCartSuggestion(reserved, { ...direct, payment: 100n, selected: { 1: 1 } })).toEqual({ 1: 1 })
    expect(shopCartSuggestion(reserved, { ...direct, payment: 100n, selected: { 1: 2 } })).toBeNull()
  })

  it('counts selected items, free ones included, toward the 99 limit', () => {
    const tiers = [tier(9, 0n), tier(1, 1n)]
    expect(shopCartSuggestion(tiers, { ...direct, payment: 1000n, selected: { 1: 90 } })).toEqual({ 1: 9 })
    expect(shopCartSuggestion(tiers, { ...direct, payment: 10n, selected: { 9: 98 } })).toEqual({ 1: 1 })
    expect(shopCartSuggestion(tiers, { ...direct, payment: 10n, selected: { 9: 99 } })).toBeNull()
    expect(shopCartSuggestion(tiers, { ...direct, payment: 1000n, selected: { 1: 120 } })).toBeNull()
  })

  it('suggests nothing for a selection that is unknown, invalid, out of stock or unaffordable', () => {
    const tiers = [tier(1, 100n), tier(2, 100n, { remaining: 1 }), tier(9, 0n, { remaining: 1 })]
    const pay = { ...direct, payment: 1000n }
    expect(shopCartSuggestion(tiers, { ...pay, selected: { 7: 1 } })).toBeNull()
    expect(shopCartSuggestion([], { ...pay, selected: { 1: 1 } })).toBeNull()
    expect(shopCartSuggestion(tiers, { ...pay, selected: { 2: 2 } })).toBeNull()
    expect(shopCartSuggestion(tiers, { ...pay, selected: { 9: 2 } })).toBeNull()
    for (const count of [-1, 1.5, NaN]) expect(shopCartSuggestion(tiers, { ...pay, selected: { 1: count } })).toBeNull()
    expect(shopCartSuggestion(tiers, { ...direct, payment: 150n, selected: { 1: 2 } })).toBeNull()
  })

  it('keeps the fresh payment and credits a selection already uses', () => {
    const tiers = [tier(1, 100n, { cantBuyWithCredits: true }), tier(2, 150n)]
    const pay = { ...direct, payment: 100n, credits: 150n }
    expect(shopCartSuggestion(tiers, { ...pay, selected: { 1: 1 } })).toEqual({ 2: 1 })
    expect(shopCartSuggestion(tiers, { ...pay, selected: { 2: 1 } })).toEqual({ 1: 1 })
    // The selected restricted item took the fresh payment; credits cannot buy a second.
    expect(shopCartSuggestion([tiers[0]], { ...pay, payment: 150n, selected: { 1: 1 } })).toBeNull()
    // Credits cannot cover a selected restricted item, so nothing else is offered either.
    expect(shopCartSuggestion(tiers, { ...pay, payment: 50n, credits: 500n, selected: { 1: 1 } })).toBeNull()
  })

  it('needs an exact-payment shop to come out even with the selection included', () => {
    const tiers = [tier(1, 100n)]
    for (const preventOverspending of [true, undefined]) {
      expect(shopCartSuggestion(tiers, { ...direct, preventOverspending, payment: 300n, selected: { 1: 1 } })).toEqual({ 1: 2 })
      expect(shopCartSuggestion(tiers, { ...direct, preventOverspending, payment: 350n, selected: { 1: 1 } })).toBeNull()
    }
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
