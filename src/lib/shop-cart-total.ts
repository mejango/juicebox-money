import { effectiveTierPrice } from '@bananapus/nana-sdk-core/v6'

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
