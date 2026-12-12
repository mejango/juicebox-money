import { readFileSync } from 'node:fs'
import { QueryClient } from '@tanstack/query-core'
import { NextRequest } from 'next/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cachedOgCard, ogCardCacheKey } from '@/lib/og-card-cache'
import { trimServerQueryCache } from '@/lib/server-query-cache'
import { legacyPageExists } from '@/lib/urn'

const mocks = vi.hoisted(() => ({
  getParticipantsForRefs: vi.fn(),
  getParticipants: vi.fn(),
  getLoans: vi.fn(),
  getBridgeMovements: vi.fn(),
  getRecentActivity: vi.fn(),
  searchProjects: vi.fn(),
  getSuckerGroupProjects: vi.fn(),
  revalidatePath: vi.fn(),
}))

vi.mock('@/lib/bendystraw', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/bendystraw')>()
  return {
    ...actual,
    getParticipantsForRefs: mocks.getParticipantsForRefs,
    getParticipants: mocks.getParticipants,
    getRecentActivity: mocks.getRecentActivity,
    searchProjects: mocks.searchProjects,
    getSuckerGroupProjects: mocks.getSuckerGroupProjects,
  }
})
vi.mock('@/lib/loans-queries', () => ({ getLoans: mocks.getLoans }))
vi.mock('@/lib/suckers-queries', () => ({ getBridgeMovements: mocks.getBridgeMovements }))
vi.mock('next/cache', () => ({
  revalidatePath: mocks.revalidatePath,
  unstable_cache: <T extends (...args: never[]) => unknown>(fn: T) => fn,
}))

import { GET as getParticipantsRoute } from '@/app/api/participants/route'
import { GET as getLoansRoute } from '@/app/api/loans/route'
import { GET as getMovementsRoute } from '@/app/api/movements/route'
import { GET as getActivityRoute } from '@/app/api/activity/route'
import { GET as getSearchRoute } from '@/app/api/search/route'
import { refreshHomepageReserves } from '@/app/actions/homepage-reserves'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe('campaign hardening', () => {
  it('deduplicates and caps /api/participants refs at 8 and caches suckerGroupId reads as live data', async () => {
    mocks.getParticipantsForRefs.mockResolvedValueOnce({ items: [], totalCount: 0 })
    const rawRefs = [
      '1:1', '1:1', '1:2', '1:3', '1:4', '1:5', '1:6', '1:7', '1:8', '1:9', '1:10',
    ].join(',')
    const res = await getParticipantsRoute(
      new Request(`https://juicebox.money/api/participants?refs=${rawRefs}`),
    )
    expect(res.status).toBe(200)
    expect(mocks.getParticipantsForRefs).toHaveBeenCalledOnce()
    expect(mocks.getParticipantsForRefs.mock.calls[0][0]).toHaveLength(8)

    mocks.getParticipants.mockResolvedValueOnce({ items: [], totalCount: 0 })
    const groupRes = await getParticipantsRoute(
      new Request('https://juicebox.money/api/participants?suckerGroupId=g1'),
    )
    expect(groupRes.status).toBe(200)
    expect(groupRes.headers.get('cache-control')).toContain('s-maxage=15, stale-while-revalidate=60')
  })

  it('adds publicReadHeaders to /api/loans and /api/movements on success only', async () => {
    mocks.getLoans.mockResolvedValueOnce({ items: [], totalCount: 0 })
    const loansOk = await getLoansRoute(
      new Request('https://juicebox.money/api/loans?chainId=1&projectId=1'),
    )
    expect(loansOk.status).toBe(200)
    expect(loansOk.headers.get('cache-control')).toContain('s-maxage=60')

    mocks.getBridgeMovements.mockResolvedValueOnce([])
    const movOk = await getMovementsRoute(
      new Request('https://juicebox.money/api/movements?suckerGroupId=g1'),
    )
    expect(movOk.status).toBe(200)
    expect(movOk.headers.get('cache-control')).toContain('s-maxage=60')
  })

  it('caps /api/activity offset at 200', async () => {
    mocks.getRecentActivity.mockResolvedValueOnce([])
    const res = await getActivityRoute(
      new Request('https://juicebox.money/api/activity?rows=8&offset=9999'),
    )
    expect(res.status).toBe(200)
    expect(mocks.getRecentActivity).toHaveBeenCalledWith(
      expect.any(Number),
      200,
      expect.any(Function),
    )
  })

  it('caps /api/search sucker-group fan-out at 12 highest-volume groups and caches results', async () => {
    const groups = Array.from({ length: 16 }, (_, i) => ({
      chainId: 1,
      projectId: i + 1,
      suckerGroupId: `group-${i + 1}`,
      volumeUsd: String((i + 1) * 1000),
      name: `Proj ${i + 1}`,
      logoUri: null,
      projectTagline: null,
      searchTicker: null,
    }))
    mocks.searchProjects.mockResolvedValue(groups)
    mocks.getSuckerGroupProjects.mockImplementation(async (id: string) =>
      groups.filter(g => g.suckerGroupId === id),
    )

    const first = await getSearchRoute(new NextRequest('https://juicebox.money/api/search?q=FanoutCap'))
    expect(first.status).toBe(200)
    expect(first.headers.get('cache-control')).toContain('s-maxage=15')
    const body = await first.json()
    expect(body.projects).toHaveLength(12)
    expect(mocks.getSuckerGroupProjects).toHaveBeenCalledTimes(12)
    // Highest-volume group (projectId 16) is kept; lowest (projectId 1) is dropped.
    expect(body.projects[0].projectId).toBe(16)

    // Repeat query with different casing hits the 15s cache.
    const second = await getSearchRoute(new NextRequest('https://juicebox.money/api/search?q=fanoutcap'))
    expect(second.status).toBe(200)
    expect(mocks.searchProjects).toHaveBeenCalledTimes(1)
  })

  it('coalesces and caches legacyPageExists HEAD checks without caching network errors', async () => {
    let finish!: (res: Response) => void
    const fetcher = vi.fn<typeof fetch>(() => new Promise(resolve => { finish = resolve }))
    vi.stubGlobal('fetch', fetcher)

    const a = legacyPageExists('https://old.juicebox.money/v5/eth:777')
    const b = legacyPageExists('https://old.juicebox.money/v5/eth:777')
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1))
    finish(new Response(null, { status: 200 }))
    expect(await Promise.all([a, b])).toEqual([true, true])

    // Subsequent check hits LRU cache.
    expect(await legacyPageExists('https://old.juicebox.money/v5/eth:777')).toBe(true)
    expect(fetcher).toHaveBeenCalledTimes(1)

    // Network error is NOT cached.
    const errFetch = vi.fn<typeof fetch>()
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
    vi.stubGlobal('fetch', errFetch)
    expect(await legacyPageExists('https://old.juicebox.money/v5/eth:778')).toBe(false)
    expect(await legacyPageExists('https://old.juicebox.money/v5/eth:778')).toBe(true)
    expect(errFetch).toHaveBeenCalledTimes(2)
  })

  it('enforces a 10s cooldown on refreshHomepageReserves', async () => {
    vi.useFakeTimers()
    await refreshHomepageReserves()
    await refreshHomepageReserves()
    expect(mocks.revalidatePath).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(10_000)
    await refreshHomepageReserves()
    expect(mocks.revalidatePath).toHaveBeenCalledTimes(2)
  })

  it('bounds server QueryClient caches via trimServerQueryCache', () => {
    const client = new QueryClient()
    for (let i = 0; i < 5; i++) {
      client.setQueryData(['k', i], i)
    }
    trimServerQueryCache(client, 3)
    expect(client.getQueryCache().getAll()).toHaveLength(3)
  })

  it('coalesces and LRU-caches OG cards via cachedOgCard', async () => {
    const key = ogCardCacheKey(1, 42, 'single-flight-test')
    const render = vi.fn(async () => new Response('png-bytes', { status: 200 }))
    const [r1, r2] = await Promise.all([cachedOgCard(key, render), cachedOgCard(key, render)])
    expect(await r1.text()).toBe('png-bytes')
    expect(await r2.text()).toBe('png-bytes')
    expect(render).toHaveBeenCalledTimes(1)
    const r3 = await cachedOgCard(key, render)
    expect(await r3.text()).toBe('png-bytes')
    expect(render).toHaveBeenCalledTimes(1)
  })

  it('enforces security headers, anchored Safe allowedDomains, and money-path guards', () => {
    const nextConfig = readFileSync('next.config.js', 'utf8')
    expect(nextConfig).toContain("X-Permitted-Cross-Domain-Policies")
    expect(nextConfig).toContain("value: 'none'")

    const connectors = readFileSync('src/providers/wallet-connectors.ts', 'utf8')
    expect(connectors).toContain('/^https:\\/\\/app\\.safe\\.global$/')
    expect(connectors).toContain('/^https:\\/\\/app\\.5afe\\.dev$/')

    const cashOut = readFileSync('src/components/project/CashOutFlow.tsx', 'utf8')
    expect(cashOut).toContain('refreshedBest.minimumReturn < plan.minimumReturn')
    expect(cashOut).toContain('submitting.current')

    const payPanel = readFileSync('src/components/project/PayPanel.tsx', 'utf8')
    expect(payPanel).toMatch(/queryKey: \["prepareUserPay"[\s\S]{0,120}staleTime: 10_000/)
  })
})
