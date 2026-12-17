import { afterEach, describe, expect, it, vi } from 'vitest'
import { mainnet } from 'viem/chains'
import { createPublicClient } from 'viem'
import { jbCenterRpcTransport } from '@/lib/jbcenter-rpc'
import {
  jbCenterAppOrigin,
  jbCenterBaseUrl,
} from '@/lib/jbcenter-config'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('Juicebox Center RPC transport', () => {
  it('does not treat other localhost ports as trusted dev clients', () => {
    expect(jbCenterBaseUrl('http://localhost:3000')).toBe(
      'https://juicebox.center',
    )
    expect(jbCenterAppOrigin('http://localhost:3000')).toBe(
      'https://juicebox.money',
    )
  })

  it('routes server reads through Center with the trusted app origin', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x1' }), {
        headers: { 'content-type': 'application/json' },
      }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const client = createPublicClient({
      chain: mainnet,
      transport: jbCenterRpcTransport(mainnet.id),
    })

    await expect(client.getChainId()).resolves.toBe(mainnet.id)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://juicebox.center/v1/rpc/1')
    expect(new Headers(init.headers).get('origin')).toBe(
      'https://juicebox.money',
    )
  })

  it('calls browser fetch with the Window receiver', async () => {
    const browserWindow = {
      fetch: vi.fn(function (this: unknown) {
        if (this !== browserWindow) throw new TypeError('Illegal invocation')
        return Promise.resolve(
          new Response(
            JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x1' }),
            { headers: { 'content-type': 'application/json' } },
          ),
        )
      }),
    }
    vi.stubGlobal('window', browserWindow)
    vi.stubGlobal(
      'fetch',
      vi.fn(function () {
        throw new TypeError('Illegal invocation')
      }),
    )
    const client = createPublicClient({
      chain: mainnet,
      transport: jbCenterRpcTransport(mainnet.id),
    })

    await expect(client.getChainId()).resolves.toBe(mainnet.id)
    expect(browserWindow.fetch).toHaveBeenCalledOnce()
  })

  it.each([
    'https://dev.juicebox.money',
    'http://localhost:3001',
  ])('uses the configured dev Center and app origin for %s', async (siteUrl) => {
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', siteUrl)
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x1' }), {
        headers: { 'content-type': 'application/json' },
      }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const client = createPublicClient({
      chain: mainnet,
      transport: jbCenterRpcTransport(mainnet.id),
    })

    await expect(client.getChainId()).resolves.toBe(mainnet.id)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://dev.juicebox.center/v1/rpc/1')
    expect(new Headers(init.headers).get('origin')).toBe(siteUrl)
  })

  it('shares the browser slots across chain transports while responses remain pending', async () => {
    vi.useFakeTimers()
    vi.resetModules()
    const { jbCenterRpcTransport: transport } = await import('@/lib/jbcenter-rpc')
    const releases: (() => void)[] = []
    const browserWindow = {
      fetch: vi.fn((input: RequestInfo | URL) => new Promise<Response>(resolve => {
        const chainId = Number(String(input).split('/').at(-1))
        releases.push(() => resolve(new Response(JSON.stringify({
          jsonrpc: '2.0', id: 1, result: `0x${chainId.toString(16)}`,
        }), { headers: { 'content-type': 'application/json' } })))
      })),
    }
    vi.stubGlobal('window', browserWindow)
    const chains = Array.from({ length: 18 }, (_, index) => [1, 10, 8453, 42161][index % 4])
    const requests = chains.map(chainId =>
      createPublicClient({ transport: transport(chainId) }).getChainId(),
    )
    await vi.advanceTimersByTimeAsync(0)
    expect(browserWindow.fetch).toHaveBeenCalledTimes(16)
    // A payer's read starts past the full slots, ahead of the waiting reads.
    const payer = createPublicClient({ transport: transport(8453, undefined, 'first') }).getChainId()
    await vi.advanceTimersByTimeAsync(0)
    expect(browserWindow.fetch).toHaveBeenCalledTimes(17)
    expect(String(browserWindow.fetch.mock.calls[16]![0])).toMatch(/8453$/)
    releases.splice(0, 2).forEach(release => release())
    await vi.advanceTimersByTimeAsync(0)
    // The payer holds a slot until it ends, so two freed slots start one waiting read.
    expect(browserWindow.fetch).toHaveBeenCalledTimes(18)
    releases.reverse().forEach(release => release())
    await vi.advanceTimersByTimeAsync(0)
    expect(browserWindow.fetch).toHaveBeenCalledTimes(19)
    releases.splice(0).forEach(release => release())
    await expect(Promise.all(requests)).resolves.toEqual(chains)
    await expect(payer).resolves.toBe(8453)
  })


  it('waits through a 60-second browser cooldown before starting request timeouts', async () => {
    vi.useFakeTimers()
    vi.resetModules()
    const { jbCenterRpcTransport: transport } = await import('@/lib/jbcenter-rpc')
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.signal?.aborted) throw init.signal.reason
      if (fetchMock.mock.calls.length === 1) {
        return Response.json({}, { status: 429, headers: { 'Retry-After': '60' } })
      }
      const { id } = JSON.parse(String(init?.body)) as { id: number }
      return new Response(JSON.stringify({ jsonrpc: '2.0', id, result: '0x1' }), {
        headers: { 'content-type': 'application/json' },
      })
    })
    vi.stubGlobal('window', { fetch: fetchMock })
    const outcomes: unknown[] = []
    const read = () => createPublicClient({ transport: transport(1) }).getChainId()
      .then(result => { outcomes.push(result) }, error => { outcomes.push(error) })
    const first = read()
    await vi.advanceTimersByTimeAsync(0)
    const requests = [first, read()]
    await vi.advanceTimersByTimeAsync(59_999)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(outcomes).toEqual([])
    await vi.advanceTimersByTimeAsync(1_001)
    await Promise.all(requests)
    expect(outcomes).toEqual([1, 1])
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })
})
