// @vitest-environment jsdom
import { act, useLayoutEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { Address } from 'viem'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ShopTab } from '@/components/project/ShopTab'
import { ShopCartProvider, useShopCart } from '@/components/project/ShopCartProvider'
import type { Shop } from '@/hooks/useShop721'
import { chainName } from '@/lib/urn'

/*
 * The Shop tab lists a collection whether or not payments reach it. Items stay browsable; adding
 * one needs the chain's active pay hook to be the listed collection.
 */

const mocks = vi.hoisted(() => ({ readShop: vi.fn(), resolveShopMedia: vi.fn(), readActiveNftHook: vi.fn() }))
vi.mock('@/providers/Providers', () => ({ wagmiConfig: {} }))
vi.mock('wagmi', async original => ({
  ...await original<typeof import('wagmi')>(),
  usePublicClient: () => ({}),
  useReadContract: () => ({ data: undefined }),
  useReadContracts: () => ({ data: undefined }),
}))
vi.mock('@/hooks/useViewedAccount', () => ({ useViewedAccount: () => ({ address: undefined }) }))
vi.mock('@/lib/sucker-group', async original => ({
  ...await original<typeof import('@/lib/sucker-group')>(),
  useLinkedDeployments: (_home: unknown, deployments: unknown) => ({ deployments, line: null }),
}))
vi.mock('@/lib/shop-read', () => ({ readShop: mocks.readShop, resolveShopMedia: mocks.resolveShopMedia, resolveNativeShopMedia: vi.fn() }))
vi.mock('@/lib/nft-checkout-authority', async original => ({
  ...await original<typeof import('@/lib/nft-checkout-authority')>(),
  readActiveNftHook: mocks.readActiveNftHook,
}))

const COLLECTION = `0x${'1'.repeat(40)}` as Address
const REPLACEMENT = `0x${'2'.repeat(40)}` as Address
const shop = {
  protocol: 'jb721', hook: COLLECTION, cashOutEnabled: false, transfersPaused: null,
  transferPauseByStage: null, configFlags: null, pricing: { currency: 1, decimals: 18, symbol: 'ETH' },
  tiers: [{
    id: 5, price: 10n ** 16n, initial: 50, remaining: 50, category: 1, discountPercent: 0, reserveFrequency: 0,
    votingUnits: 0n, splitPercent: 0, encodedIpfsUri: `0x${'a'.repeat(64)}`, resolvedUri: '',
  }],
} as Shop

let host: HTMLDivElement
let root: Root | undefined
let queries: QueryClient
let cart!: ReturnType<typeof useShopCart>
function Probe() {
  const current = useShopCart()
  useLayoutEffect(() => { cart = current }, [current])
  return null
}
async function mount() {
  await act(async () => {
    root = createRoot(host)
    root.render(
      <QueryClientProvider client={queries}>
        <ShopCartProvider chainId={1}>
          <Probe />
          <ShopTab chainId={1} projectId={4} isRevnet={false} chains={[[1, 4]]} />
        </ShopCartProvider>
      </QueryClientProvider>,
    )
  })
  await vi.waitFor(() => expect(host.textContent).toContain('Work Station'))
}
const addButton = () => host.querySelector<HTMLButtonElement>('button[aria-label="Add one Work Station"]')!
const removeButton = () => host.querySelector<HTMLButtonElement>('button[aria-label="Remove one Work Station"]')!
const retry = () => [...host.querySelectorAll('button')].find(button => button.textContent === 'Retry')
const UNAVAILABLE = `NFT purchases are unavailable on ${chainName(1)}.`

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('no network in tests')))
  host = document.createElement('div')
  document.body.append(host)
  queries = new QueryClient()
  mocks.readShop.mockReset().mockResolvedValue(shop)
  mocks.resolveShopMedia.mockReset().mockResolvedValue({ media: { 5: { name: 'Work Station' } }, failedTierIds: [] })
  mocks.readActiveNftHook.mockReset()
})
afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = undefined
  host.remove()
  queries.clear()
  vi.unstubAllGlobals()
})

describe('Shop media availability', () => {
  it('identifies an item with no media separately from a failed image', async () => {
    mocks.readActiveNftHook.mockResolvedValue(COLLECTION)
    await mount()
    expect(host.textContent).toContain('No media')
    expect(retry()).toBeUndefined()
  })

  it('retries the reported source without opening details or changing the cart', async () => {
    const source = 'https://example.com/work-station.svg'
    mocks.resolveShopMedia.mockResolvedValue({ media: { 5: { name: 'Work Station', image: source } }, failedTierIds: [] })
    mocks.readActiveNftHook.mockResolvedValue(COLLECTION)
    await mount()
    const tile = host.querySelector('[data-tier-id="5"]')!
    const image = tile.querySelector('img')!
    expect(image.getAttribute('src')).toBe(source)
    await act(async () => image.dispatchEvent(new Event('error')))
    expect(tile.textContent).toContain('Couldn’t load media.')
    expect(tile.textContent).not.toContain('No media')
    const retryButton = retry()!
    expect(retryButton.parentElement!.closest('button')).toBeNull()
    await act(async () => retryButton.click())
    const retried = tile.querySelector('img')!
    expect(retried).not.toBe(image)
    expect(retried.getAttribute('src')).toBe(source)
    expect(tile.textContent).not.toContain('Couldn’t load media.')
    expect(host.querySelector('dialog')).toBeNull()
    await act(async () => tile.querySelector<HTMLButtonElement>('[aria-label="View details for Work Station"]')!.click())
    expect(host.querySelector('dialog img')?.getAttribute('src')).toBe(source)
    expect(cart.count).toBe(0)
    expect(mocks.resolveShopMedia).toHaveBeenCalledTimes(1)
  })
})

describe('adding shop items and the active collection', () => {
  it('adds an item while payments mint from the listed collection, and binds the cart to it', async () => {
    mocks.readActiveNftHook.mockResolvedValue(COLLECTION.toUpperCase().replace('0X', '0x'))
    await mount()
    await vi.waitFor(() => expect(addButton().disabled).toBe(false))
    expect(mocks.readActiveNftHook).toHaveBeenCalledWith(expect.anything(), { chainId: 1, projectId: 4, isRevnet: false })
    expect(host.textContent).not.toContain(UNAVAILABLE)

    await act(async () => addButton().click())
    expect(cart.quantities).toEqual({ 5: 1 })
    expect(cart.collection).toBe(COLLECTION)
    expect(host.textContent).not.toContain('Checkout,')
    await act(async () => removeButton().click())
    expect(cart.count).toBe(0)
    expect(removeButton().disabled).toBe(true)
  })

  it.each([
    ['no collection', null],
    ['another collection', REPLACEMENT],
  ])('keeps the items browsable and adds nothing while payments mint from %s', async (_label, active) => {
    mocks.readActiveNftHook.mockResolvedValue(active)
    await mount()
    await vi.waitFor(() => expect(host.textContent).toContain(UNAVAILABLE))
    expect(host.textContent).toContain('0.01 ETH')
    expect(host.textContent).toContain('50 left')
    expect(host.querySelector('button[aria-label="View details for Work Station"]')).toBeTruthy()
    expect(addButton().disabled).toBe(true)

    await act(async () => addButton().click())
    expect(cart.count).toBe(0)
    expect(cart.quantities).toEqual({})
  })

  it('adds nothing before the chain has answered, without calling purchases unavailable', async () => {
    mocks.readActiveNftHook.mockReturnValue(new Promise(() => {}))
    await mount()
    expect(addButton().disabled).toBe(true)
    expect(host.textContent).not.toContain(UNAVAILABLE)
    expect(retry()).toBeUndefined()
  })

  it('treats a failed read as unknown: no adding, a retry, and adding once the chain answers', async () => {
    mocks.readActiveNftHook.mockRejectedValue(new Error('rpc unavailable'))
    await mount()
    await vi.waitFor(() => expect(retry()).toBeTruthy(), { timeout: 8_000 })
    expect(host.textContent).toContain(`Couldn't check whether NFT purchases are available on ${chainName(1)}.`)
    expect(host.textContent).not.toContain(UNAVAILABLE)
    expect(host.textContent).toContain('Work Station')
    expect(addButton().disabled).toBe(true)

    mocks.readActiveNftHook.mockResolvedValue(COLLECTION)
    await act(async () => { retry()!.click() })
    await vi.waitFor(() => expect(addButton().disabled).toBe(false))
    expect(retry()).toBeUndefined()
  })

  it('keeps a cart chosen from a replaced collection apart from this one, even on the same tier ID', async () => {
    mocks.readActiveNftHook.mockResolvedValue(COLLECTION)
    await mount()
    await vi.waitFor(() => expect(addButton().disabled).toBe(false))
    await act(async () => cart.setQuantity(5, 2, { tierId: 5, name: 'Old Station', image: 'old.png' }, REPLACEMENT))

    expect(host.textContent).toContain(`The items in your cart are no longer sold on ${chainName(1)}.`)
    expect(addButton().disabled).toBe(true)
    // This collection's tier 5 is not the one in the cart: nothing to remove here, and no price for it.
    expect(removeButton().disabled).toBe(true)
    expect(host.textContent).not.toContain('Review cart,')
    expect(host.textContent).not.toContain('0.02 ETH')

    await act(async () => addButton().click())
    expect(cart.quantities).toEqual({ 5: 2 })
    expect(cart.collection).toBe(REPLACEMENT)
    expect(cart.items[5]).toEqual({ tierId: 5, name: 'Old Station', image: 'old.png' })
  })
})
