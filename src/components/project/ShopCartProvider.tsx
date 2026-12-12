'use client'

import {
  createContext,
  Suspense,
  use,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from 'react'
import { createPortal } from 'react-dom'
import { Skeleton } from '@/components/ui/Skeleton'
import { track } from '@/lib/analytics'
import type { Address } from 'viem'

type ShopCartItem = {
  tierId: number
  name?: string
  image?: string
}

type PurchasedSelection = { collection: Address; items: readonly { tierId: number; quantity: number }[] }

type ChainCart = {
  quantities: Record<number, number>
  items: Record<number, ShopCartItem>
  /** The collection (721 hook, lowercased) the quantities, names and artwork belong to. */
  collection?: string
}

type ShopCartContextValue = Omit<ChainCart, 'collection'> & {
  /** The collection the chosen items were chosen from: tier IDs mean nothing in any other. */
  collection: Address | undefined
  count: number
  /** Items waiting in each chain's cart, this one's included. */
  countsByChain: Record<number, number>
  quantityOf: (tierId: number) => number
  /** An increase names the collection it is chosen from; removing never needs one. */
  setQuantity: (
    tierId: number,
    quantity: number,
    item?: ShopCartItem,
    collection?: Address,
  ) => void
  registerItem: (item: ShopCartItem, collection: Address) => void
  clear: (purchased?: PurchasedSelection) => void
}

const EMPTY_CART: ChainCart = { quantities: {}, items: {} }

const ShopCartContext = createContext<{
  chainId: number
  carts: Record<number, ChainCart>
  setCarts: Dispatch<SetStateAction<Record<number, ChainCart>>>
  previewHost: HTMLDivElement | null
  setPreviewHost: (node: HTMLDivElement | null) => void
  /** The pay card has resolved the shop, with or without items. */
  previewSettled: boolean
  setPreviewSettled: (settled: boolean) => void
} | null>(null)

const itemCount = (cart: ChainCart) =>
  Object.values(cart.quantities).reduce((sum, quantity) => sum + quantity, 0)

/**
 * The cart as `collection` may change it. Chosen items stay with the collection they were chosen
 * from (null: no change), so another collection reusing a tier ID never takes their place. An
 * empty cart starts over for the new collection, without the last one's names and artwork.
 */
function cartFor(cart: ChainCart, collection: string): ChainCart | null {
  if (cart.collection === collection) return cart
  return itemCount(cart) > 0 ? null : { quantities: {}, items: {}, collection }
}

/**
 * One cart per chain of the mounted project page. Tier IDs belong to each chain's own 721 hook,
 * so an item never moves to another chain's cart. The Shop tab and pay card live in separate
 * client subtrees, so keeping the selection here makes every item stepper, preview thumbnail,
 * and checkout receipt reflect the same cart.
 */
export function ShopCartProvider({ chainId, children }: { chainId: number; children: ReactNode }) {
  const [carts, setCarts] = useState<Record<number, ChainCart>>({})
  const [previewHost, setPreviewHost] = useState<HTMLDivElement | null>(null)
  const [previewSettled, setPreviewSettled] = useState(false)
  const value = useMemo(
    () => ({ chainId, carts, setCarts, previewHost, setPreviewHost, previewSettled, setPreviewSettled }),
    [chainId, carts, previewHost, previewSettled],
  )

  return (
    <ShopCartContext.Provider value={value}>
      {children}
    </ShopCartContext.Provider>
  )
}

/** The cart of `chainId`, or of the page's chain. */
export function useShopCart(chainId?: number): ShopCartContextValue {
  const context = useContext(ShopCartContext)
  if (!context) {
    throw new Error('useShopCart must be used inside ShopCartProvider.')
  }
  const { carts, setCarts } = context
  const cartChainId = chainId ?? context.chainId
  const { quantities, items, collection } = carts[cartChainId] ?? EMPTY_CART

  const update = useCallback(
    (next: (cart: ChainCart) => ChainCart) =>
      setCarts(current => {
        const cart = current[cartChainId] ?? EMPTY_CART
        const updated = next(cart)
        return updated === cart ? current : { ...current, [cartChainId]: updated }
      }),
    [cartChainId, setCarts],
  )

  const registerItem = useCallback((item: ShopCartItem, itemCollection: Address) => {
    update(current => {
      const cart = cartFor(current, itemCollection.toLowerCase())
      if (!cart) return current
      const previous = cart.items[item.tierId]
      if (
        previous &&
        (item.name ?? previous.name) === previous.name &&
        (item.image ?? previous.image) === previous.image
      ) {
        return cart
      }
      return {
        ...cart,
        items: {
          ...cart.items,
          [item.tierId]: {
            tierId: item.tierId,
            name: item.name ?? previous?.name,
            image: item.image ?? previous?.image,
          },
        },
      }
    })
  }, [update])

  const setQuantity = useCallback(
    (tierId: number, rawQuantity: number, item?: ShopCartItem, itemCollection?: Address) => {
      const quantity = Math.max(0, Math.floor(rawQuantity || 0))
      update(current => {
        const held = current.quantities[tierId] ?? 0
        if (held === quantity) return current
        // Adding is choosing from a collection: unnamed, or not the cart's own, it adds nothing.
        const cart = quantity < held ? current : itemCollection ? cartFor(current, itemCollection.toLowerCase()) : null
        if (!cart) return current
        if (quantity === 0) {
          const next = { ...cart.quantities }
          delete next[tierId]
          return { ...cart, quantities: next }
        }
        return { ...cart, quantities: { ...cart.quantities, [tierId]: quantity } }
      })
      if (item && itemCollection) registerItem(item, itemCollection)
      // Choosing an item, from any surface: not each later quantity change.
      if (quantity > 0 && itemCollection && !quantities[tierId]) track('Shop Item Added')
    },
    [registerItem, update, quantities],
  )

  const clear = useCallback((purchased?: PurchasedSelection) => update(cart => {
    if (purchased && (cart.collection !== purchased.collection.toLowerCase() ||
      Object.keys(cart.quantities).length !== purchased.items.length ||
      purchased.items.some(item => cart.quantities[item.tierId] !== item.quantity))) return cart
    return { ...cart, quantities: {} }
  }), [update])
  const count = useMemo(() => itemCount({ quantities, items }), [quantities, items])
  const countsByChain = useMemo(
    () => Object.fromEntries(Object.entries(carts).map(([id, cart]) => [id, itemCount(cart)])),
    [carts],
  )
  const quantityOf = useCallback(
    (tierId: number) => quantities[tierId] ?? 0,
    [quantities],
  )

  return useMemo<ShopCartContextValue>(
    () => ({
      quantities,
      items,
      collection: collection as Address | undefined,
      count,
      countsByChain,
      quantityOf,
      setQuantity,
      registerItem,
      clear,
    }),
    [quantities, items, collection, count, countsByChain, quantityOf, setQuantity, registerItem, clear],
  )
}

/** The checkout supplies the preview for the deployment and cart currently selected. */
/**
 * Where the pay card portals the Overview shop preview. With the server's hint that the shop has
 * items, ghost cards hold the place from the first paint until the pay card resolves the shop.
 */
export function OverviewShopPreviewHost({ hasItems }: { hasItems?: Promise<boolean> }) {
  const cart = useContext(ShopCartContext)
  return (
    <div>
      <div ref={cart?.setPreviewHost} className="peer empty:hidden" />
      {hasItems && !cart?.previewSettled ? (
        <div className="hidden peer-empty:block">
          <Suspense fallback={null}>
            <ShopPreviewGhost hasItems={hasItems} />
          </Suspense>
        </div>
      ) : null}
    </div>
  )
}

function ShopPreviewGhost({ hasItems }: { hasItems: Promise<boolean> }) {
  if (!use(hasItems)) return null
  return (
    <section role="status" aria-label="Loading shop">
      <h2 className="font-agrandir text-xl font-medium">Shop</h2>
      <div className="mt-2 flex gap-2 overflow-hidden pb-3" aria-hidden="true">
        {Array.from({ length: 4 }, (_, index) => (
          <div key={index} className="w-32 shrink-0 sm:w-36">
            <Skeleton className="aspect-square w-full rounded-lg" />
            <Skeleton className="mx-auto mt-2 h-3 w-3/4 rounded" />
            <Skeleton className="mx-auto mt-1.5 h-3 w-1/2 rounded" />
          </div>
        ))}
      </div>
    </section>
  )
}

/** The pay card reports the shop resolved, so the Overview's ghost cards go. */
export function useSettleOverviewShopPreview(settled: boolean) {
  const setSettled = useContext(ShopCartContext)?.setPreviewSettled
  // Once only: the hint is about the home chain, so switching chains later never brings the ghosts back.
  useEffect(() => { if (settled) setSettled?.(true) }, [setSettled, settled])
}

export function OverviewShopPreview({ children }: { children: ReactNode }) {
  const host = useContext(ShopCartContext)?.previewHost
  return host ? createPortal(children, host) : null
}
