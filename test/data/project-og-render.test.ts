import { NextRequest } from 'next/server'
import { describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ preview: vi.fn() }))
vi.mock('@/lib/project-link-preview', () => ({ getCardLinkPreview: mocks.preview }))
import { GET } from '@/app/api/project-og/[chainId]/[projectId]/route'

// A valid 1x1 PNG, so the sharp conversion path runs without a network fetch.
const PNG_LOGO =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

const read = async (preview: unknown) => {
  mocks.preview.mockResolvedValueOnce(preview)
  return GET(new NextRequest('https://juicebox.money/api/project-og/1/45'), {
    params: Promise.resolve({ chainId: '1', projectId: '45' }),
  })
}

const png = async (preview: unknown) => {
  const response = await read(preview)
  expect(response.status).toBe(200)
  const bytes = Buffer.from(await response.arrayBuffer())
  // PNG signature and IHDR dimensions.
  expect(bytes.subarray(0, 8)).toEqual(Buffer.from('89504e470d0a1a0a', 'hex'))
  expect(bytes.readUInt32BE(16)).toBe(1200)
  expect(bytes.readUInt32BE(20)).toBe(630)
  return bytes
}

describe('project card rendering', () => {
  it('draws the 1200x630 card with artwork, tagline and a verified count', async () => {
    const bytes = await png({
      name: 'Banny Retail',
      tagline: 'Fund your thing',
      logoUri: PNG_LOGO,
      paymentsCount: 1234,
    })
    expect(bytes.length).toBeGreaterThan(0)
  }, 30_000)

  it('holds arbitrary unclamped strings and missing artwork to the frame', async () => {
    await png({
      name: `${'N'.repeat(120)} ${'name '.repeat(60)}`,
      tagline: 'word '.repeat(60) + 'x'.repeat(120),
      logoUri: null,
      paymentsCount: null,
    })
  }, 30_000)

  it('serves the explorer the same identity as its image without fetching artwork', async () => {
    const network = vi.fn()
    vi.stubGlobal('fetch', network)
    const identity = { name: 'Banny Network', tagline: 'Look around.' }
    mocks.preview.mockResolvedValueOnce({ ...identity, logoUri: 'ipfs://logo', paymentsCount: 0 })
    const response = await GET(new NextRequest('https://juicebox.money/api/project-og/8453/4?site=juicescan&format=json'), {
      params: Promise.resolve({ chainId: '8453', projectId: '4' }),
    })
    expect(await response.json()).toEqual(identity)
    expect(response.headers.get('cache-control')).toBe('public, max-age=300, s-maxage=300')
    expect(network).not.toHaveBeenCalled()
  })

  it('cancels oversized unadvertised artwork and renders the fallback', async () => {
    const cancel = vi.fn()
    const body = new ReadableStream<Uint8Array>({
      pull(controller) { controller.enqueue(new Uint8Array(1024 * 1024)) },
      cancel,
    })
    const fetchImage = vi.fn().mockResolvedValue(new Response(body))
    vi.stubGlobal('fetch', fetchImage)
    const project = { name: 'Project', tagline: null, paymentsCount: null }
    const fallback = await png({ ...project, logoUri: null })
    expect(await png({ ...project, logoUri: 'ipfs://logo' })).toEqual(fallback)
    expect(fetchImage).toHaveBeenCalledWith('https://juicebox.center/ipfs/logo', expect.objectContaining({ cache: 'no-store' }))
    expect(cancel).toHaveBeenCalledOnce()
  })

  it('uses the fallback for a small payload with oversized decoded dimensions', async () => {
    const base = { name: 'Project', tagline: null, paymentsCount: null }
    const fallback = await png({ ...base, logoUri: null })
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="8192" height="8192"><rect width="100%" height="100%" fill="red"/></svg>'
    expect(await png({ ...base, logoUri: 'data:image/svg+xml,' + encodeURIComponent(svg) })).toEqual(fallback)
    expect(await png({ ...base, logoUri: PNG_LOGO })).not.toEqual(fallback)
  })

  it('shows the payments fact only when it is verified and nonzero', async () => {
    const base = { name: 'Quiet', tagline: null, logoUri: null }
    const unknown = await png({ ...base, paymentsCount: null })
    const zero = await png({ ...base, paymentsCount: 0 })
    const counted = await png({ ...base, paymentsCount: 7 })
    // Zero and unknown draw the identical card: no fabricated or empty stat.
    expect(zero.equals(unknown)).toBe(true)
    expect(counted.equals(unknown)).toBe(false)
  }, 30_000)
})
