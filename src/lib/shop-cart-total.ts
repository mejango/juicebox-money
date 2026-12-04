import { effectiveTierPrice } from '@bananapus/nana-sdk-core/v6'
import { formatTokenAmount } from '@/lib/format'

type ShopCurrency = { decimals: number; symbol: string }

export function formatShopAmount(amount: bigint, pricing: ShopCurrency): string {
  return `${formatTokenAmount(amount, pricing.decimals)} ${pricing.symbol}`
}

/** One item's discounted price as the shop shows it, for checkout cards and cart rows alike. */
export function shopPriceLabel(
  tier: { price: bigint; discountPercent: number },
  pricing: ShopCurrency,
): string {
  return formatShopAmount(effectiveTierPrice(tier.price, tier.discountPercent), pricing)
}

/** Subtotal in the shop's pricing units; credits and payment routes stay with callers. */
export function shopCartTotal(
  tiers: readonly { id: number; price: bigint; discountPercent: number }[],
  quantities: Readonly<Record<number, number>>,
): bigint {
  return tiers.reduce(
    (sum, tier) => sum + effectiveTierPrice(tier.price, tier.discountPercent) * BigInt(quantities[tier.id] ?? 0),
    0n,
  )
}

/** Stored credit can cover only the items that accept it. */
export function shopCartCredit(total: bigint, restricted: bigint, credits: bigint): bigint {
  const eligible = total - restricted
  return credits < eligible ? credits : eligible
}

/** Payment-token units needed to cover `owed` pricing units, rounded up as the hook's normalization requires. */
export function shopPaymentAmount(owed: bigint, pricePerUnit: bigint, pricingDecimals: number): bigint {
  const unit = 10n ** BigInt(pricingDecimals)
  return (owed * pricePerUnit + unit - 1n) / unit
}

// Bound the number of token IDs that one click can add to payment metadata.
export const MAX_SUGGESTED_ITEMS = 99

/** The last public mint must still leave enough tokens for every accrued reserve. */
export function publicShopStock(initial: number, remaining: number, frequency: number, reservesMinted = 0): number {
  if (!frequency) return remaining
  const lifetimeReserves = Math.ceil(initial / (frequency + 1))
  return Math.min(remaining, Math.max(0, remaining - lifetimeReserves + reservesMinted))
}

/** The value the hook credits to a payment, in the shop's pricing units. */
export function shopPaymentValue(payment: bigint, pricePerUnit: bigint, pricingDecimals: number): bigint {
  return payment * 10n ** BigInt(pricingDecimals) / pricePerUnit
}

const least = (a: bigint, b: bigint) => (a < b ? a : b)

/**
 * The items a typed payment buys: dearest effective price first, ties by tier
 * id, free tiers left out. `remaining` is already the public mintable stock and
 * `credits` are in pricing units. A credit-restricted tier is paid from the
 * fresh payment alone, so credits are spent on the other tiers first. The
 * result is null when nothing fits or an exact-payment shop would have any leftover.
 * A `selected` cart is priced first and keeps its stock, value, fresh payment
 * and share of the item limit; the quantities returned are the extras alone.
 * Null too when that cart names an unknown tier or cannot itself be bought.
 */
export function shopCartSuggestion(
  tiers: readonly {
    id: number
    price: bigint
    discountPercent: number
    remaining: number
    publicRemaining?: number
    cantBuyWithCredits: boolean
  }[],
  { payment, pricePerUnit, pricingDecimals, credits, preventOverspending, selected = {} }: {
    payment: bigint
    pricePerUnit: bigint
    pricingDecimals: number
    credits: bigint
    preventOverspending: boolean | undefined
    selected?: Readonly<Record<number, number>>
  },
): Record<number, number> | null {
  if (payment <= 0n || pricePerUnit <= 0n) return null
  // Rounded down, as the hook values a payment.
  const fresh = shopPaymentValue(payment, pricePerUnit, pricingDecimals)
  const usableCredits = credits > 0n ? credits : 0n
  const budget = fresh + usableCredits
  const priced = tiers
    .map(tier => ({ tier, cost: effectiveTierPrice(tier.price, tier.discountPercent) }))
    .filter(({ cost }) => cost > 0n)
    .sort((a, b) => (a.cost === b.cost ? a.tier.id - b.tier.id : a.cost > b.cost ? -1 : 1))

  const quantities: Record<number, number> = {}
  let total = 0n
  let restricted = 0n
  let slots = BigInt(MAX_SUGGESTED_ITEMS)
  for (const [id, count] of Object.entries(selected)) {
    if (count === 0) continue
    const tier = tiers.find(t => t.id === Number(id))
    if (!tier || !Number.isInteger(count) || count < 0 || count > (tier.publicRemaining ?? tier.remaining)) return null
    const cost = effectiveTierPrice(tier.price, tier.discountPercent) * BigInt(count)
    total += cost
    if (tier.cantBuyWithCredits) restricted += cost
    slots -= BigInt(count)
    if (slots <= 0n) return null
  }
  if (total > budget || restricted > fresh) return null
  const open = slots
  for (const { tier, cost } of priced) {
    let count = least((budget - total) / cost, slots)
    if (tier.cantBuyWithCredits) count = least(count, (fresh - restricted) / cost)
    count = least(count, BigInt(tier.publicRemaining ?? tier.remaining) - BigInt(selected[tier.id] ?? 0))
    if (count <= 0n) continue
    quantities[tier.id] = Number(count)
    total += count * cost
    if (tier.cantBuyWithCredits) restricted += count * cost
    slots -= count
    if (slots === 0n) break
  }
  if (slots === open) return null
  if (preventOverspending !== false && budget !== total) return null
  return quantities
}

/**
 * Whether a cart must wait before checkout. A credit read that failed is not
 * zero credits: checkout waits for it, so credits are never left unspent.
 * Items are bought only from the chain's active collection: anything short of
 * that verified answer blocks, and an empty cart is never held up by it.
 */
export function shopCheckoutBlocked(cart: {
  count: number
  routesLoading: boolean
  creditsLoading: boolean
  creditsFailed: boolean
  matchesToken: boolean
  /** The cart's collection is verified as the chain's active pay hook. */
  collectionActive: boolean
}): boolean {
  return cart.count > 0 &&
    (!cart.collectionActive || cart.routesLoading || cart.creditsLoading || cart.creditsFailed || !cart.matchesToken)
}
