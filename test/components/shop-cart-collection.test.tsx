// @vitest-environment jsdom
import { act, useLayoutEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Address } from 'viem'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ShopCartProvider, useShopCart } from '@/components/project/ShopCartProvider'

/*
 * A cart belongs to the collection its items were chosen from. Tier IDs are each collection's own,
 * so another collection never adds to, renames or takes over items already chosen.
 */

const FIRST = '0xAAaAaAaaAaAaAaaAaAAAAAAAAaaaAaAaAaaAaaAa' as Address
const SECOND = '0x2222222222222222222222222222222222222222' as Address

let host: HTMLDivElement
let root: Root
let cart!: ReturnType<typeof useShopCart>
let base!: ReturnType<typeof useShopCart>

function Probe() {
  const homeCart = useShopCart()
  const baseCart = useShopCart(8453)
  useLayoutEffect(() => { cart = homeCart; base = baseCart }, [homeCart, baseCart])
  return null
}

beforeEach(async () => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root.render(<ShopCartProvider chainId={1}><Probe /></ShopCartProvider>))
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

describe('a cart bound to its collection', () => {
  it('adds nothing without a collection, and binds to the one the first item is chosen from', async () => {
    await act(async () => cart.setQuantity(1, 1))
    expect(cart.count).toBe(0)
    expect(cart.collection).toBeUndefined()

    await act(async () => cart.setQuantity(1, 2, { tierId: 1, name: 'Hat', image: 'hat.png' }, FIRST))
    expect(cart.quantities).toEqual({ 1: 2 })
    expect(cart.collection).toBe(FIRST.toLowerCase())
    expect(cart.items[1]).toEqual({ tierId: 1, name: 'Hat', image: 'hat.png' })
  })

  it('adds more of its own collection, whatever the letter case of the address', async () => {
    await act(async () => cart.setQuantity(1, 1, { tierId: 1, name: 'Hat' }, FIRST))
    await act(async () => cart.setQuantity(2, 3, { tierId: 2, name: 'Scarf' }, FIRST.toLowerCase() as Address))
    expect(cart.quantities).toEqual({ 1: 1, 2: 3 })
  })

  it('refuses an item from another collection, even one reusing a chosen tier ID', async () => {
    await act(async () => cart.setQuantity(1, 1, { tierId: 1, name: 'Hat' }, FIRST))
    await act(async () => {
      cart.setQuantity(1, 4, { tierId: 1, name: 'Impostor' }, SECOND)
      cart.setQuantity(7, 1, { tierId: 7, name: 'Other' }, SECOND)
    })
    expect(cart.quantities).toEqual({ 1: 1 })
    expect(cart.collection).toBe(FIRST.toLowerCase())
    expect(cart.items[1].name).toBe('Hat')
    expect(cart.items[7]).toBeUndefined()
  })

  it('keeps a chosen item\'s name and artwork against a background registration from another collection', async () => {
    await act(async () => cart.setQuantity(1, 1, { tierId: 1, name: 'Hat', image: 'hat.png' }, FIRST))
    await act(async () => cart.registerItem({ tierId: 1, name: 'Impostor', image: 'other.png' }, SECOND))
    expect(cart.items[1]).toEqual({ tierId: 1, name: 'Hat', image: 'hat.png' })
    // Its own collection still fills in what loads later.
    await act(async () => cart.registerItem({ tierId: 1, name: 'Red Hat' }, FIRST))
    expect(cart.items[1]).toEqual({ tierId: 1, name: 'Red Hat', image: 'hat.png' })
  })

  it('removes without naming a collection, and starts over for another once empty, without the old names', async () => {
    await act(async () => cart.setQuantity(1, 2, { tierId: 1, name: 'Hat' }, FIRST))
    await act(async () => cart.setQuantity(1, 1))
    expect(cart.quantities).toEqual({ 1: 1 })
    await act(async () => cart.clear())
    expect(cart.count).toBe(0)

    await act(async () => cart.setQuantity(1, 1, undefined, SECOND))
    expect(cart.quantities).toEqual({ 1: 1 })
    expect(cart.collection).toBe(SECOND.toLowerCase())
    // Tier 1 of the new collection is not the old collection's hat.
    expect(cart.items[1]).toBeUndefined()
  })

  it('keeps each chain its own collection and items', async () => {
    await act(async () => cart.setQuantity(1, 1, { tierId: 1, name: 'Hat' }, FIRST))
    await act(async () => base.setQuantity(1, 2, { tierId: 1, name: 'Base Hat' }, SECOND))
    expect(cart.quantities).toEqual({ 1: 1 })
    expect(cart.collection).toBe(FIRST.toLowerCase())
    expect(base.quantities).toEqual({ 1: 2 })
    expect(base.collection).toBe(SECOND.toLowerCase())
    expect(base.items[1].name).toBe('Base Hat')
    expect(cart.countsByChain).toEqual({ 1: 1, 8453: 2 })
  })
})
