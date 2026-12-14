import { createElement } from 'react'
import TestRenderer, { act } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  groupActivity: vi.fn(),
  projectActivity: vi.fn(),
  shop: vi.fn(),
  media: vi.fn(),
}))

vi.mock('@/lib/bendystraw', () => ({
  getProjectActivity: mocks.groupActivity,
  getProjectActivityByProject: mocks.projectActivity,
}))
vi.mock('next/image', () => ({
  default: (props: Record<string, unknown>) => createElement('img', { ...props, src: 'img' }),
}))
vi.mock('@/hooks/useShop721', () => ({ useShop721: mocks.shop, useShop721Media: mocks.media }))
vi.mock('@/hooks/useProjectTokenUnit', () => ({ useProjectTokenUnit: () => 'tokens' }))
vi.mock('@/hooks/useEnsName', () => ({ useEnsName: () => ({ data: null }) }))

import { ActivityList } from '@/components/ActivityList'
import type { BsActivityEvent } from '@/lib/bendystraw'

const NOW = 1_700_000_000_000
type Props = Parameters<typeof ActivityList>[0]
type Page = { items: BsActivityEvent[]; totalCount: number }
let renderer: TestRenderer.ReactTestRenderer | undefined
let visibility: 'visible' | 'hidden'
let visibilityListeners: Set<() => void>

function event(id: string, timestamp: number): BsActivityEvent {
  return {
    id,
    chainId: 1,
    projectId: 2,
    timestamp,
    txHash: `0x${id}`,
    from: '0x1111111111111111111111111111111111111111',
    projectCreateEvent: { from: '0x1111111111111111111111111111111111111111' },
  } as BsActivityEvent
}

async function render(props: Partial<Props> = {}) {
  await act(async () => {
    renderer = TestRenderer.create(
      <ActivityList chainId={1} projectId={2} events={[]} {...props} />,
    )
  })
  return renderer!
}

async function advance(ms: number) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms) })
}

async function show(state: 'visible' | 'hidden') {
  await act(async () => {
    visibility = state
    visibilityListeners.forEach(listener => listener())
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  mocks.groupActivity.mockReset().mockResolvedValue({ items: [], totalCount: 0 })
  mocks.projectActivity.mockReset().mockResolvedValue({ items: [], totalCount: 0 })
  visibility = 'visible'
  visibilityListeners = new Set()
  vi.stubGlobal('window', { setTimeout, clearTimeout })
  vi.stubGlobal('document', {
    get visibilityState() { return visibility },
    addEventListener: (_name: string, listener: () => void) => visibilityListeners.add(listener),
    removeEventListener: (_name: string, listener: () => void) => visibilityListeners.delete(listener),
  })
})

afterEach(async () => {
  if (renderer) await act(async () => renderer!.unmount())
  renderer = undefined
})

describe('activity freshness', () => {
  it.each([{ events: [] }, { events: [event('first', 3)] }])('uses the remaining server freshness before polling, including empty success (%j)', async ({ events }) => {
    await render({ events, initialEventsUpdatedAt: NOW - 5_000 })
    expect(mocks.projectActivity).not.toHaveBeenCalled()
    await advance(24_999)
    await show('visible')
    expect(mocks.projectActivity).not.toHaveBeenCalled()
    await advance(1)
    expect(mocks.projectActivity).toHaveBeenCalledOnce()
    await advance(29_999)
    await show('visible')
    expect(mocks.projectActivity).toHaveBeenCalledOnce()
    await advance(1)
    expect(mocks.projectActivity).toHaveBeenCalledTimes(2)
  })

  it.each([
    { initialEventsUpdatedAt: undefined },
    { initialEventsUpdatedAt: NOW - 30_000 },
    { initialEventsUpdatedAt: NOW + 1_000 },
    { initialEventsUpdatedAt: Number.NaN },
    { initialEventsUpdatedAt: NOW, error: true },
  ])('refreshes immediately when server freshness is unknown, expired or failed (%j)', async props => {
    await render(props)
    expect(mocks.projectActivity).toHaveBeenCalledWith(1, 2, 250, 0, {
      signal: expect.any(AbortSignal),
    })
    expect(JSON.stringify(renderer!.toJSON())).not.toContain('temporarily unavailable')
  })

  it('keeps a server failure visible until a successful retry, then gives an empty success its TTL', async () => {
    mocks.projectActivity.mockRejectedValueOnce(new Error('offline'))
    await render({ error: true, initialEventsUpdatedAt: NOW })
    expect(JSON.stringify(renderer!.toJSON())).toContain('temporarily unavailable')
    await advance(29_999)
    expect(mocks.projectActivity).toHaveBeenCalledOnce()
    await advance(1)
    expect(mocks.projectActivity).toHaveBeenCalledTimes(2)
    expect(JSON.stringify(renderer!.toJSON())).not.toContain('temporarily unavailable')
    await show('visible')
    expect(mocks.projectActivity).toHaveBeenCalledTimes(2)
  })

  it('coalesces timer and visibility triggers while a read is in flight and aborts on unmount', async () => {
    let resolve!: (page: Page) => void
    mocks.projectActivity.mockReturnValueOnce(new Promise<Page>(done => { resolve = done }))
    await render()
    const signal = mocks.projectActivity.mock.calls[0][4].signal as AbortSignal
    await advance(45_000)
    await show('hidden')
    await show('visible')
    await show('visible')
    expect(mocks.projectActivity).toHaveBeenCalledOnce()
    await act(async () => resolve({ items: [], totalCount: 0 }))
    await advance(29_999)
    expect(mocks.projectActivity).toHaveBeenCalledOnce()
    await advance(1)
    expect(mocks.projectActivity).toHaveBeenCalledTimes(2)
    await act(async () => renderer!.unmount())
    renderer = undefined
    expect(signal.aborted).toBe(true)
    expect(visibilityListeners.size).toBe(0)
    await advance(30_000)
    expect(mocks.projectActivity).toHaveBeenCalledTimes(2)
  })

  it('waits while hidden and refreshes an expired feed when visible again', async () => {
    visibility = 'hidden'
    await render({ initialEventsUpdatedAt: NOW })
    await advance(30_000)
    expect(mocks.projectActivity).not.toHaveBeenCalled()
    await show('visible')
    expect(mocks.projectActivity).toHaveBeenCalledOnce()
  })

  it('preserves older pages through failed and successful newest-page refreshes', async () => {
    const first = event('first', 3)
    const older = event('older', 1)
    const newest = event('newest', 5)
    mocks.groupActivity
      // Two rows in all until the newest arrives. The one loaded row is the oldest loaded moment,
      // which the page may have cut, so nothing shows and the feed reads the next page by itself.
      .mockResolvedValueOnce({ items: [older], totalCount: 2 })
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ items: [newest, first], totalCount: 3 })
    const view = await render({
      events: [first], total: 2, suckerGroupId: 'group', initialEventsUpdatedAt: NOW,
    })
    expect(mocks.groupActivity).toHaveBeenNthCalledWith(1, 'group', 250, 1, 1, {
      signal: expect.any(AbortSignal),
    })
    await advance(30_000)
    expect(JSON.stringify(view.toJSON())).toContain('/tx/0xolder')
    await advance(30_000)
    expect(mocks.groupActivity).toHaveBeenNthCalledWith(3, 'group', 250, 1, 0, {
      signal: expect.any(AbortSignal),
    })
    const rowLinks = view.root.findAll(node => node.type === 'a' && node.props.title)
    expect(rowLinks.map(node => node.props.href)).toEqual([
      'https://etherscan.io/tx/0xnewest',
      'https://etherscan.io/tx/0xfirst',
      'https://etherscan.io/tx/0xolder',
    ])
    // Every row offers its share link; no "more" button remains.
    expect(view.root.findAllByType('button').filter(button => !String(button.props['aria-label']).startsWith('Share '))).toHaveLength(0)
    expect(mocks.projectActivity).not.toHaveBeenCalled()
  })

  it('shows one linked frame per purchased collection and tier, counting each minted NFT once', async () => {
    const hook = '0x62d31e021649e0bd229df1699a6a7058e0cfb705'
    const historicalHook = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
    const buyer = '0x1111111111111111111111111111111111111111'
    const txHash = '0x650bb1cea930d76f479db005ce26351e26dde68713410b5a8c1ead8270723eb2'
    const base = { ...event('pay', NOW), projectId: 13, txHash, projectCreateEvent: null }
    const pay = { ...base, payEvent: { amount: '10000000000000000', amountUsd: null, beneficiary: buyer, memo: null, newlyIssuedTokenCount: '0' } }
    const mint = (tokenId: string, tierId: string, collection = hook, beneficiary = buyer, totalAmountPaid = pay.payEvent.amount) =>
      ({ ...base, id: `${collection}:${tokenId}`, mintNftEvent: { hook: collection, tierId, tokenId, beneficiary, totalAmountPaid, from: buyer } })
    const events = [pay, mint('1', '1'), mint('1', '1'), mint('2', '1'), mint('3', '2'),
      mint('1', '1', historicalHook), mint('4', '3', hook, buyer, '0'), mint('5', '3', hook, historicalHook)]
    mocks.shop.mockReturnValue({ data: { hook, tiers: [{ id: 1 }, { id: 2 }, { id: 3 }] } })
    mocks.media.mockReturnValue({ data: { 1: { name: 'Believe In Something', image: '/poster.png' }, 2: { name: 'Print' } } })
    const view = await render({ projectId: 13, isRevnet: false, events, initialEventsUpdatedAt: NOW })
    const gallery = view.root.findByProps({ 'aria-label': 'Items received' })
    expect(gallery.props.tabIndex).toBe(0)
    expect(gallery.findAllByType('figcaption').map(node => node.children.join(''))).toEqual(['2 × Believe In Something', 'Print', 'Shop item #1'])
    expect(gallery.findAllByType('a').map(node => node.props.href)).toEqual([
      `/eth:13?item=1&collection=${hook}#shop`, `/eth:13?item=2&collection=${hook}#shop`, `/eth:13?item=1&collection=${historicalHook}#shop`,
    ])
    expect(gallery.findAllByType('img')).toHaveLength(1)
    const image = gallery.findByType('img')
    expect(image.props).toMatchObject({ src: '/poster.png', alt: '', loading: 'lazy' })
    await act(async () => image.props.onError())
    expect(gallery.findAllByType('img')).toHaveLength(0)
    expect(gallery.findAllByType('figcaption')[0].children.join('')).toBe('2 × Believe In Something')
    expect(view.root.findAllByType('a').some(node => node.props.href === `https://etherscan.io/tx/${txHash}`)).toBe(true)
    expect(mocks.media.mock.calls.every(args => args.length === 2 && args[0] === 1 && args[1].hook === hook)).toBe(true)
    // Keep the purchase with its payment after excluding standalone NFT mint events.
    const mintFilter = view.root.findAllByType('label').find(label => label.children.includes('NFT mints'))!
    await act(async () => mintFilter.findByType('input').props.onChange())
    expect(view.root.findByProps({ 'aria-label': 'Items received' }).findAllByType('figcaption')).toHaveLength(3)
    expect(JSON.stringify(view.toJSON())).not.toContain('minted shop item #3')

  })

  it('aborts a prior scope and ignores its late response after the project changes', async () => {
    let resolve!: (page: Page) => void
    mocks.projectActivity.mockReturnValueOnce(new Promise<Page>(done => { resolve = done }))
    const view = await render()
    const signal = mocks.projectActivity.mock.calls[0][4].signal as AbortSignal
    await act(async () => {
      view.update(<ActivityList chainId={8453} projectId={7} events={[]} />)
    })
    expect(signal.aborted).toBe(true)
    expect(mocks.projectActivity).toHaveBeenNthCalledWith(2, 8453, 7, 250, 0, {
      signal: expect.any(AbortSignal),
    })
    await act(async () => resolve({ items: [event('stale', 5)], totalCount: 1 }))
    expect(JSON.stringify(view.toJSON())).not.toContain('/tx/0xstale')
  })

  it('names a community item added through Croptop and omits the hardcoded Minted from Croptop memo', async () => {
    const hook = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
    const poster = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
    const croptop = '0xCBc84cf9b0293EfE3Ac7Dd1beA128a404f2E6a1c'
    const txHash = `0x${'2'.repeat(64)}`
    const base = { chainId: 1, projectId: 13, timestamp: 100, from: poster, txHash }
    const events = [
      {
        ...base,
        id: 'pay:1',
        payEvent: {
          amount: '5000000000000000',
          amountUsd: '15',
          beneficiary: poster,
          memo: 'Minted from Croptop',
          newlyIssuedTokenCount: '1000000000000000000',
          caller: croptop,
          feeFromProject: 0,
          distributionFromProjectId: 0,
          token: '0x000000000000000000000000000000000000eeee',
          decimals: 18,
          tokenSymbol: 'ETH',
        },
      },
      {
        ...base,
        id: 'add:9',
        addNftTierEvent: { tierId: '9', price: '5000000000000000', category: '100', caller: croptop, from: poster },
      },
      {
        ...base,
        id: 'mint:9',
        mintNftEvent: { hook, tierId: '9', tokenId: '1', beneficiary: poster, totalAmountPaid: '5000000000000000', from: poster },
      },
    ] as unknown as BsActivityEvent[]
    mocks.shop.mockReturnValue({ data: { hook, tiers: [{ id: 9, splitPercent: 0 }] } })
    mocks.media.mockReturnValue({ data: { 9: { name: 'Sunset Poster', image: '/sunset.png' } } })
    const view = await render({ projectId: 13, isRevnet: false, events, initialEventsUpdatedAt: NOW })
    const rendered = JSON.stringify(view.toJSON())
    expect(rendered).toContain('Added via')
    expect(rendered).toContain('Croptop')
    expect(rendered).toContain('Sunset Poster')
    expect(rendered).toContain(' to Community')
    expect(rendered).not.toContain('Minted from Croptop')
    expect(rendered).not.toContain('added shop item #9')
  })
})
