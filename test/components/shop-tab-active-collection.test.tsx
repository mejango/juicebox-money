// @vitest-environment jsdom
import { CARD_DESIGN_VERSION } from '@/lib/share-card-version'
import { act, useLayoutEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { Address } from 'viem'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ShopTab } from '@/components/project/ShopTab'
import { CT_PUBLISHER } from '@/lib/community-items'
import { ShopCartProvider, useShopCart } from '@/components/project/ShopCartProvider'
import type { Shop } from '@/hooks/useShop721'
import { chainName } from '@/lib/urn'
import { TIER_UNLIMITED_SUPPLY } from '@/lib/tier-metadata'

/*
 * The Shop tab lists a collection whether or not payments reach it. Items stay browsable; adding
 * one needs the chain's active pay hook to be the listed collection.
 */

const mocks = vi.hoisted(() => ({ readShop: vi.fn(), resolveShopMedia: vi.fn(), readActiveNftHook: vi.fn(), tierCreationTx: vi.fn(), receipt: vi.fn() }))
vi.mock('@/providers/Providers', () => ({ wagmiConfig: {} }))
vi.mock('wagmi', async original => ({
  ...await original<typeof import('wagmi')>(),
  usePublicClient: () => ({ getTransactionReceipt: mocks.receipt }),
  useReadContract: () => ({ data: undefined }),
  useReadContracts: () => ({ data: undefined }),
}))
vi.mock('@/lib/bendystraw', async original => ({ ...await original<typeof import('@/lib/bendystraw')>(), getShopTierCreationTx: mocks.tierCreationTx }))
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
async function mount(isRevnet = false) {
  await act(async () => {
    root = createRoot(host)
    root.render(
      <QueryClientProvider client={queries}>
        <ShopCartProvider chainId={1}>
          <Probe />
          <ShopTab chainId={1} projectId={4} isRevnet={isRevnet} chains={[[1, 4]]} deployments={[]} />
        </ShopCartProvider>
      </QueryClientProvider>,
    )
  })
  await vi.waitFor(() => expect(host.textContent).toContain('Work Station'))
}
const addButton = () => host.querySelector<HTMLButtonElement>('button[aria-label="Add one Work Station"]')!
const removeButton = () => host.querySelector<HTMLButtonElement>('button[aria-label="Remove one Work Station"]')!
const retry = () => [...host.querySelectorAll('button')].find(button => button.textContent === 'Try again')
const UNAVAILABLE = `NFT purchases are unavailable on ${chainName(1)}.`

beforeEach(() => {
  history.replaceState(null, '', '/eth:4#shop')
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('no network in tests')))
  host = document.createElement('div')
  document.body.append(host)
  queries = new QueryClient()
  mocks.readShop.mockReset().mockResolvedValue(shop)
  mocks.resolveShopMedia.mockReset().mockResolvedValue({ media: { 5: { name: 'Work Station' } }, failedTierIds: [] })
  mocks.tierCreationTx.mockReset()
  mocks.receipt.mockReset()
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
    expect(document.querySelector('dialog')).toBeNull()
    await act(async () => tile.querySelector<HTMLButtonElement>('[aria-label="View details for Work Station"]')!.click())
    expect(document.querySelector('dialog img')?.getAttribute('src')).toBe(source)
    expect(cart.count).toBe(0)
    expect(mocks.resolveShopMedia).toHaveBeenCalledTimes(1)
  })
})

describe('item details', () => {
  it.each([
    { price: 10n ** 16n, votingUnits: 10n ** 16n, expected: 'Same as price' },
    { price: 10n ** 16n, votingUnits: 0n, expected: '0' },
    { price: 1n, votingUnits: 4294967295n, expected: '4,294,967,295' },
    { price: 2750000n, votingUnits: 2750000n, flag: false, expected: 'Same as price' },
    { price: 2750000n, votingUnits: 2750000n, flag: true, expected: '2,750,000' },
    { price: 2750000n, votingUnits: 2750000n, flag: null, expected: '2,750,000' },
  ])('shows voting units as $expected for price=$price, units=$votingUnits, configuration=$flag', async ({ price, votingUnits, flag, expected }) => {
    mocks.readShop.mockResolvedValue({ ...shop, tiers: [{ ...shop.tiers[0], price, votingUnits }] })
    if (flag !== undefined) queries.setQueryData(['shopTierVotingConfig', 1, COLLECTION, 5], flag)
    history.replaceState(null, '', `/eth:4?item=5&collection=${COLLECTION}#shop`)
    await mount()
    const label = [...document.querySelectorAll('dialog dt')].find(term => term.textContent === 'Voting units')
    expect(label?.nextElementSibling?.textContent).toBe(expected)
    expect(mocks.tierCreationTx).not.toHaveBeenCalled()
  })

  it('looks up the selected ambiguous tier and keeps its effective count without a matching creation log', async () => {
    const txHash = `0x${'a'.repeat(64)}`
    mocks.tierCreationTx.mockResolvedValue(txHash)
    mocks.receipt.mockResolvedValue({ logs: [] })
    mocks.readShop.mockResolvedValue({ ...shop, tiers: [{ ...shop.tiers[0], price: 7n, votingUnits: 7n }] })
    history.replaceState(null, '', `/eth:4?item=5&collection=${COLLECTION}#shop`)
    await mount()
    await vi.waitFor(() => expect(mocks.receipt).toHaveBeenCalledWith({ hash: txHash }))
    expect(mocks.tierCreationTx).toHaveBeenCalledWith(1, COLLECTION, 5, expect.any(AbortSignal))
    const label = [...document.querySelectorAll('dialog dt')].find(term => term.textContent === 'Voting units')
    expect(label?.nextElementSibling?.textContent).toBe('7')
  })

  it('opens the linked collection and tier, shares its canonical card, then clears the selection on close', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    const share = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText }, share })
    history.replaceState(null, '', `/eth:4?item=5&collection=${COLLECTION}#shop`)
    await mount()
    const link = host.querySelector<HTMLAnchorElement>('[aria-label="View details for Work Station"]')!
    expect(link.pathname + link.search + link.hash).toBe(`/eth:4?item=5&collection=${COLLECTION}#shop`)
    expect(document.querySelector('dialog h2')?.textContent).toBe('Work Station')
    await act(async () => {
      const button = [...document.querySelectorAll<HTMLButtonElement>('dialog button')].find(button => button.getAttribute('aria-label') === 'Share')!
      button.click()
    })
    expect(document.querySelector('dialog img')?.getAttribute('src')).toBe(`/api/project-og/1/4?item=5&collection=${COLLECTION}&v=${CARD_DESIGN_VERSION}`)
    await act(async () => [...document.querySelectorAll<HTMLButtonElement>('dialog button')].find(button => button.textContent === 'Copy link')!.click())
    expect(writeText).toHaveBeenCalledWith(link.href)
    expect(share).not.toHaveBeenCalled()
    const x = document.querySelector<HTMLAnchorElement>('dialog a[target="_blank"]')!
    expect(x.textContent).toBe('Post on X')
    expect(new URL(x.href).searchParams.get('url')).toBe(link.href)
    expect(new URL(x.href).searchParams.get('text')).toBe('Work Station')
    const options = [...document.querySelectorAll<HTMLButtonElement>('dialog button')].find(button => button.textContent === 'More options')!
    await act(async () => options.click())
    expect(share).toHaveBeenCalledWith({ title: 'Work Station', text: 'Work Station', url: link.href })
    share.mockRejectedValueOnce(new Error('Share unavailable'))
    await act(async () => options.click())
    expect(decodeURIComponent(document.querySelector<HTMLAnchorElement>('dialog a[href^="mailto:"]')!.href)).toContain(link.href)
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Close"]')!.click())
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Close item details"]')!.click())
    expect(location.search).toBe('')
    expect(document.querySelector('dialog')).toBeNull()
    expect(cart.count).toBe(0)
  })

  it('shows a linked item over another tab, outside its own hidden panel, and closing stays on that tab', async () => {
    history.replaceState(null, '', `/eth:4?item=5&collection=${COLLECTION}#overview`)
    await mount()
    expect(document.querySelector('dialog h2')?.textContent).toBe('Work Station')
    expect(host.querySelector('dialog')).toBeNull()
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Close item details"]')!.click())
    expect(location.search + location.hash).toBe('#overview')
    expect(document.querySelector('dialog')).toBeNull()
  })

  it('goes to the shop for a linked item it does not hold, where it says so', async () => {
    history.replaceState(null, '', `/eth:4?item=5&collection=${REPLACEMENT}#overview`)
    await mount()
    expect(location.hash).toBe('#shop')
    expect(host.textContent).toContain('This item is no longer available')
  })

  it('does not substitute the current collection for a shared item from an old collection', async () => {
    history.replaceState(null, '', `/eth:4?item=5&collection=${REPLACEMENT}#shop`)
    await mount()
    expect(document.querySelector('dialog')).toBeNull()
    expect(host.textContent).toContain('This item is no longer available')
    expect(cart.count).toBe(0)
  })

  it.each([false, true])('labels minting below Flags for the project role (Revnet %s)', async isRevnet => {
    const tier = { ...shop.tiers[0], flags: { allowOwnerMint: true } }
    mocks.readShop.mockResolvedValue({ ...shop, tiers: [tier] })
    await mount(isRevnet)
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="View details for Work Station"]')!.click())
    const dialog = document.querySelector('dialog')!
    const text = dialog.textContent!
    expect(text).toMatch(/Supply by chain.*Info.*Item ID.*Flags/s)
    const actions = [...dialog.querySelectorAll('h3')].find(heading => heading.textContent === (isRevnet ? 'Operator actions' : 'Owner actions'))!
    expect(text.indexOf('Flags')).toBeLessThan(text.indexOf(actions.textContent!))
    expect(actions.closest('section')?.querySelector('button')?.textContent).toContain('Mint to a beneficiary without payment')
  })

  it.each([50, TIER_UNLIMITED_SUPPLY])('shows inventory only in Supply by chain for initial supply %s', async initial => {
    const tier = { ...shop.tiers[0], initial, remaining: initial }
    mocks.readShop.mockResolvedValue({ ...shop, tiers: [tier] })
    queries.setQueryData(['shopTierSupply', [[1, 4]], false, 5], [{ chainId: 1, state: 'ready', remaining: initial, initial }])
    await mount()
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="View details for Work Station"]')!.click())
    const dialog = document.querySelector('dialog')!
    expect(dialog.textContent).toContain(initial === TIER_UNLIMITED_SUPPLY ? 'Unlimited' : '50 / 50 left')
    const stepper = dialog.querySelector('[aria-label="Add one Work Station"]')!.parentElement!
    expect(stepper.textContent).not.toMatch(/left|unlimited/i)
  })

  it.each([false, true])('omits empty management for an ineligible or sold-out item (sold out %s)', async soldOut => {
    const tier = { ...shop.tiers[0], remaining: soldOut ? 0 : 3, flags: { allowOwnerMint: soldOut } }
    mocks.readShop.mockResolvedValue({ ...shop, tiers: [tier] })
    await mount()
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="View details for Work Station"]')!.click())
    const text = document.querySelector('dialog')!.textContent
    expect(text).toContain('Item ID')
    if (soldOut) {
      const add = document.querySelector<HTMLButtonElement>('dialog [aria-label="Add one Work Station"]')!
      expect(add.disabled).toBe(true)
      expect(add.parentElement!.textContent).toContain('Sold out')
    }
    expect(text).not.toContain('Owner actions')
    expect(text).not.toContain('Mint to a beneficiary without payment')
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
    expect(host.querySelector('a[aria-label="View details for Work Station"]')).toBeTruthy()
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

  it('shows single-chain Supply for a community item on a multi-chain project without listing other chains', async () => {
    const author = '0x823b92d6a4b2aed4b15675c7917c9f922ea8adad'
    const word = (hex: string) => hex.padStart(64, '0')
    mocks.tierCreationTx.mockResolvedValue(`0x${'7'.repeat(64)}`)
    mocks.receipt.mockResolvedValue({ logs: [{
      address: CT_PUBLISHER,
      topics: ['0x5aaf5ac36e1f6782fd36df62c9e8e9e222d60ffbbb1e72a55615f8b5c5524c73', `0x${word('4')}`, `0x${word(COLLECTION.slice(2))}`, `0x${word(author)}`],
      data: `0x${[word('eeee'), word('1'), word('c0'), word('1'), word('1'), word(author.slice(2)), word('0')].join('')}`,
    }] })
    mocks.readActiveNftHook.mockResolvedValue(COLLECTION)
    mocks.readShop.mockResolvedValue({
      ...shop,
      tiers: [
        ...shop.tiers,
        {
          id: 9, price: 5n * 10n ** 15n, initial: 5, remaining: 4, category: 100, discountPercent: 0, reserveFrequency: 0,
          votingUnits: 0n, splitPercent: 250_000_000, encodedIpfsUri: `0x${'b'.repeat(64)}`, resolvedUri: '',
        },
      ],
    } as Shop)
    mocks.resolveShopMedia.mockResolvedValue({
      media: { 5: { name: 'Work Station' }, 9: { name: 'Sunset Poster' } },
      failedTierIds: [],
    })
    await act(async () => {
      root = createRoot(host)
      root.render(
        <QueryClientProvider client={queries}>
          <ShopCartProvider chainId={1}>
            <Probe />
            <ShopTab chainId={1} projectId={13} isRevnet={false} chains={[[1, 13], [8453, 13], [10, 13]]} deployments={[]} />
          </ShopCartProvider>
        </QueryClientProvider>,
      )
    })
    await vi.waitFor(() => expect(host.textContent).toContain('Sunset Poster'))
    const detailLink = host.querySelector<HTMLAnchorElement>('a[aria-label="View details for Sunset Poster"]')!
    await act(async () => { detailLink.click() })
    await vi.waitFor(() => expect(document.querySelector('#shop-item-detail-title')?.textContent).toBe('Sunset Poster'))
    const dialogText = document.querySelector('dialog')!.textContent!
    expect(dialogText).toContain('#1 in Community items')
    expect(dialogText).toContain('Generated for campaign')
    expect(dialogText).toContain('0.0038 ETH')
    expect(dialogText).toContain('from each sale')
    expect(dialogText.indexOf('Generated for campaign')).toBeLessThan(dialogText.indexOf('Supply'))
    expect(dialogText).toContain('4 / 5 left')
    expect(dialogText).not.toContain('Supply by chain')
    expect(dialogText).not.toContain('Base')
    expect(dialogText).not.toContain('Optimism')
    // The author is whoever the publisher logged, read from the transaction that added the item.
    await vi.waitFor(() => {
      const term = [...document.querySelectorAll('dialog dt')].find(node => node.textContent === 'Author')
      expect(term?.nextElementSibling?.querySelector('a')?.getAttribute('href')).toContain(author.slice(2, 8))
    })
    expect(mocks.tierCreationTx).toHaveBeenCalledWith(1, COLLECTION, 9, expect.anything())
  })

  it('ranks community items on screen by net campaign contribution with rank and raised amount', async () => {
    mocks.readActiveNftHook.mockResolvedValue(COLLECTION)
    mocks.readShop.mockResolvedValue({
      ...shop,
      tiers: [
        ...shop.tiers,
        // Tier 9: 2 sold at 0.1 ETH with 50% poster split -> 0.1 ETH to campaign (#2).
        {
          id: 9, price: 10n ** 17n, initial: 10, remaining: 8, category: 100, discountPercent: 0, reserveFrequency: 0,
          votingUnits: 0n, splitPercent: 500_000_000, encodedIpfsUri: `0x${'b'.repeat(64)}`, resolvedUri: '',
        },
        // Tier 12: 3 sold at 0.1 ETH with 0% poster split -> 0.3 ETH to campaign (#1).
        {
          id: 12, price: 10n ** 17n, initial: 10, remaining: 7, category: 100, discountPercent: 0, reserveFrequency: 0,
          votingUnits: 0n, splitPercent: 0, encodedIpfsUri: `0x${'c'.repeat(64)}`, resolvedUri: '',
        },
      ],
    } as Shop)
    mocks.resolveShopMedia.mockResolvedValue({
      media: { 5: { name: 'Work Station' }, 9: { name: 'Split Poster' }, 12: { name: 'Full Campaign Poster' } },
      failedTierIds: [],
    })
    history.replaceState(null, '', `/eth:4?item=12&collection=${COLLECTION}#shop`)
    await mount()
    await vi.waitFor(() => expect(host.textContent).toContain('Full Campaign Poster'))
    const section = host.querySelector('section[aria-label="Community items"]')!
    expect(section.querySelector('h2')?.textContent).toBe('Community items')
    const cards = [...section.querySelectorAll<HTMLElement>('[data-tier-id]')]
    expect(cards.map(card => Number(card.dataset.tierId))).toEqual([12, 9])
    expect(cards[0].textContent).toContain('#1')
    expect(cards[0].textContent).toContain('0.3 ETH generated')
    expect(cards[1].textContent).toContain('#2')
    expect(cards[1].textContent).toContain('0.1 ETH generated')
    // Deep-linked item opens with its rank and campaign value right up top.
    const dialogText = document.querySelector('dialog')!.textContent!
    expect(dialogText).toContain('#1 in Community items')
    expect(dialogText).toContain('Generated for campaign')
    // Three sales at 0.1 ETH each: the detail shows what one sale contributes.
    expect(dialogText).toContain('0.1 ETH')
    expect(dialogText).toContain('from each sale')
    expect(dialogText.indexOf('Generated for campaign')).toBeLessThan(dialogText.indexOf('Supply'))
  })
})
