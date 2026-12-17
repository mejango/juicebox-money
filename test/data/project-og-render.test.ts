import sharp from 'sharp'
import { crc32 } from 'node:zlib'
import { NextRequest } from 'next/server'
import { describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ preview: vi.fn(), item: vi.fn(), activity: vi.fn() }))
vi.mock('@/lib/project-link-preview', () => ({ getCardLinkPreview: mocks.preview }))
vi.mock('@/lib/project-server-data', () => ({ getShopItemPreview: mocks.item }))
vi.mock('@/lib/activity-preview.server', () => ({ getActivityPreview: mocks.activity }))
import { GET } from '@/app/api/project-og/[chainId]/[projectId]/route'

// A valid 1x1 PNG, so the sharp conversion path runs without a network fetch.
const PNG_LOGO =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

const quiet = {
  name: 'Quiet',
  tagline: null,
  logoUri: null,
  volumeUsd: null,
  holders: null,
  isRevnet: false,
}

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
  it('draws the 1200x630 card with artwork, tagline and both metrics, reading stats', async () => {
    // Banny on four chains today: zero lifetime USD, 129 verified owners.
    const bytes = await png({
      name: 'Banny Retail',
      tagline: 'Fund your thing',
      logoUri: PNG_LOGO,
      volumeUsd: '0',
      holders: { count: 129, exact: true },
      isRevnet: true,
    })
    expect(bytes.length).toBeGreaterThan(0)
    expect(mocks.preview).toHaveBeenLastCalledWith(1, 45, true)
  }, 30_000)

  it('holds a long name, two-line tagline, large numbers and missing artwork to the frame', async () => {
    await png({
      ...quiet,
      name: `${'N'.repeat(120)} ${'name '.repeat(60)}`,
      tagline: 'word '.repeat(60) + 'x'.repeat(120),
      // $987.7B lifetime, over a million bounded holders: both compact.
      volumeUsd: '987654321000' + '0'.repeat(18),
      holders: { count: 1_234_567, exact: false },
    })
    await png({
      ...quiet,
      name: 'Busy',
      tagline: 'A tagline that wraps across the column onto a second rendered line of text.',
      volumeUsd: '999999490000000000000000', // $999,999 — the widest uncompacted figure.
      holders: { count: 999_999, exact: false },
    })
  }, 30_000)

  it('draws item art and price in each theme, shares its identity, and refuses stale collections', async () => {
    const collection = '0x1111111111111111111111111111111111111111'
    const readItem = (suffix = '') => GET(
      new NextRequest(`https://juicebox.money/api/project-og/8453/4?item=5&collection=${collection}${suffix}`),
      { params: Promise.resolve({ chainId: '8453', projectId: '4' }) },
    )
    mocks.preview.mockResolvedValue({ ...quiet, name: 'Banny Network', isRevnet: true })
    mocks.item.mockResolvedValue({ name: 'Work Station', price: '0.01 ETH', logoUri: 'ipfs://art' })
    const raw = globalThis.fetch
    let paint = '.st1{fill:#198c40}'
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => String(input).startsWith('https://juicebox.center/ipfs/')
      ? Promise.resolve(new Response(`<svg xmlns="http://www.w3.org/2000/svg" width="50" height="50"><style>${paint}</style><rect class="st1" width="50" height="50"/></svg>`))
      : raw(input, init))
    const center = async (suffix: string) => {
      const response = await readItem(suffix)
      expect(response.status).toBe(200)
      return [...await sharp(Buffer.from(await response.arrayBuffer())).extract({ left: 934, top: 280, width: 1, height: 1 }).removeAlpha().raw().toBuffer()]
    }
    expect(await center('')).toEqual([25, 140, 64])
    expect(await center('&site=juicescan')).toEqual([25, 140, 64])
    expect(await (await readItem('&site=juicescan&format=json')).json()).toEqual({ name: 'Work Station', tagline: 'Banny Network — 0.01 ETH' })
    expect(mocks.preview).toHaveBeenLastCalledWith(8453, 4, false)
    expect(mocks.item).toHaveBeenLastCalledWith(8453, 4, true, { collection, tierId: 5 })
    paint = '.st1{fill:#198c40;stroke:currentColor}'
    expect(await center('')).not.toEqual([25, 140, 64])
    mocks.item.mockResolvedValue(null)
    expect((await readItem()).status).toBe(404)
    mocks.item.mockRejectedValue(new Error('offline'))
    expect((await readItem()).status).toBe(503)
  })

  it('renders a PNG containing SVG text in its provenance metadata', async () => {
    const color = [228, 54, 163]
    const original = await sharp({ create: { width: 40, height: 40, channels: 3, background: { r: color[0], g: color[1], b: color[2] } } }).png().toBuffer()
    const chunk = Buffer.from('tEXtProvenance\0<svg/>')
    const size = Buffer.alloc(4)
    size.writeUInt32BE(chunk.length - 4)
    const checksum = Buffer.alloc(4)
    checksum.writeUInt32BE(crc32(chunk))
    const poster = Buffer.concat([original.subarray(0, 33), size, chunk, checksum, original.subarray(33)])
    const raw = globalThis.fetch
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => String(input) === 'https://juicebox.center/ipfs/poster'
      ? Promise.resolve(new Response(poster))
      : raw(input, init))
    const card = await png({ ...quiet, name: 'Believe In Something', logoUri: 'ipfs://poster' })
    expect([...await sharp(card).extract({ left: 934, top: 280, width: 1, height: 1 }).removeAlpha().raw().toBuffer()]).toEqual(color)
  })

  it('serves the explorer the same identity as its image without stats or artwork reads', async () => {
    const network = vi.fn()
    vi.stubGlobal('fetch', network)
    const identity = { name: 'Banny Network', tagline: 'Look around.' }
    mocks.preview.mockResolvedValueOnce({ ...quiet, ...identity, logoUri: 'ipfs://logo' })
    const response = await GET(new NextRequest('https://juicebox.money/api/project-og/8453/4?site=juicescan&format=json'), {
      params: Promise.resolve({ chainId: '8453', projectId: '4' }),
    })
    expect(await response.json()).toEqual(identity)
    expect(response.headers.get('cache-control')).toBe('public, max-age=300, s-maxage=300')
    expect(network).not.toHaveBeenCalled()
    expect(mocks.preview).toHaveBeenLastCalledWith(8453, 4, false)
  })

  it.each([
    ['Defifa Game Network', 'Money games with friends – may the best strategy win.'],
    ['WWW WWW WWW WWW', 'W'.repeat(1500)],
    ['AnExtremelyLongUnbrokenProjectName'.repeat(10), 'WWW '.repeat(300)],
  ])('keeps the explorer tagline above the footer for %s', async (name, tagline) => {
    mocks.preview.mockResolvedValueOnce({ ...quiet, name, tagline })
    const response = await GET(
      new NextRequest('https://juicebox.money/api/project-og/1/45?site=juicescan'),
      { params: Promise.resolve({ chainId: '1', projectId: '45' }) },
    )
    expect(response.status).toBe(200)
    const bytes = Buffer.from(await response.arrayBuffer())
    // A 30px clear strip above the footer rule at y=510, in the text column.
    const strip = await sharp(bytes).extract({ left: 58, top: 480, width: 670, height: 30 })
      .removeAlpha().raw().toBuffer()
    const peach = [246, 201, 192]
    expect(strip.every((channel, index) => channel === peach[index % 3])).toBe(true)
  }, 30_000)

  it('cancels oversized unadvertised artwork and renders the fallback', async () => {
    const cancel = vi.fn()
    const body = new ReadableStream<Uint8Array>({
      pull(controller) { controller.enqueue(new Uint8Array(1024 * 1024)) },
      cancel,
    })
    const fetchImage = vi.fn().mockResolvedValue(new Response(body))
    vi.stubGlobal('fetch', fetchImage)
    const project = { ...quiet, name: 'Project' }
    const fallback = await png({ ...project, logoUri: null })
    expect(await png({ ...project, logoUri: 'ipfs://logo' })).toEqual(fallback)
    expect(fetchImage).toHaveBeenCalledWith('https://juicebox.center/ipfs/logo', expect.objectContaining({ cache: 'no-store' }))
    expect(cancel).toHaveBeenCalledOnce()
  })

  it('uses the fallback for a small payload with oversized decoded dimensions', async () => {
    const base = { ...quiet, name: 'Project' }
    const fallback = await png({ ...base, logoUri: null })
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="8192" height="8192"><rect width="100%" height="100%" fill="red"/></svg>'
    expect(await png({ ...base, logoUri: 'data:image/svg+xml,' + encodeURIComponent(svg) })).toEqual(fallback)
    expect(await png({ ...base, logoUri: PNG_LOGO })).not.toEqual(fallback)
  })

  it('shows volume when verified, zero included, and omits it when unknown', async () => {
    const unknown = await png(quiet)
    const zero = await png({ ...quiet, volumeUsd: '0' })
    const counted = await png({ ...quiet, volumeUsd: '1234' + '0'.repeat(18) })
    const unreadable = await png({ ...quiet, volumeUsd: 'not-a-number' })
    // A verified zero is a fact worth drawing; an unreadable value is not.
    expect(zero.equals(unknown)).toBe(false)
    expect(counted.equals(unknown)).toBe(false)
    expect(counted.equals(zero)).toBe(false)
    expect(unreadable.equals(unknown)).toBe(true)
  }, 30_000)

  it('shows holders independently of volume, suppressing only the empty lower bound', async () => {
    const unknown = await png(quiet)
    const exact = await png({ ...quiet, holders: { count: 129, exact: true } })
    const bounded = await png({ ...quiet, holders: { count: 129, exact: false } })
    const exactZero = await png({ ...quiet, holders: { count: 0, exact: true } })
    const boundedZero = await png({ ...quiet, holders: { count: 0, exact: false } })
    expect(exact.equals(unknown)).toBe(false)
    // An incomplete positive count still shows, as a "+" lower bound.
    expect(bounded.equals(exact)).toBe(false)
    expect(bounded.equals(unknown)).toBe(false)
    // "0 holders" is verified; "0+" says nothing and is suppressed.
    expect(exactZero.equals(unknown)).toBe(false)
    expect(boundedZero.equals(unknown)).toBe(true)
  }, 30_000)

  it('labels a revnet with owners and a verified single holder in the singular', async () => {
    const holders = { count: 129, exact: true }
    const revnet = await png({ ...quiet, holders, isRevnet: true })
    const custom = await png({ ...quiet, holders })
    expect(revnet.equals(custom)).toBe(false)
    const one = await png({ ...quiet, holders: { count: 1, exact: true } })
    const atLeastOne = await png({ ...quiet, holders: { count: 1, exact: false } })
    // "1 holder" and "1+ holders" are different facts and draw differently.
    expect(one.equals(atLeastOne)).toBe(false)
  }, 30_000)

  it('rejects gzipped SVG, oversized SVG, unsafe SVG markup, and redirects in logoDataUri', async () => {
    const base = { ...quiet, name: 'Hardened' }
    const fallback = await png({ ...base, logoUri: null })

    // Redirect (302) must not be followed (redirect: 'manual') and falls back cleanly.
    const redirectFetch = vi.fn().mockResolvedValue(
      new Response(null, { status: 302, headers: { location: 'https://evil.example/logo.png' } }),
    )
    vi.stubGlobal('fetch', redirectFetch)
    expect(await png({ ...base, logoUri: 'ipfs://redirect-logo' })).toEqual(fallback)
    expect(redirectFetch).toHaveBeenCalledWith(
      'https://juicebox.center/ipfs/redirect-logo',
      expect.objectContaining({ redirect: 'manual' }),
    )

    // Gzip magic bytes (compressed SVG) are rejected before sharp.
    const gzipFetch = vi.fn().mockResolvedValue(new Response(new Uint8Array([0x1f, 0x8b, 0x08, 0x00])))
    vi.stubGlobal('fetch', gzipFetch)
    expect(await png({ ...base, logoUri: 'ipfs://gzip-logo' })).toEqual(fallback)

    // Oversized SVG (>256 KB) is rejected.
    const hugeSvg = `<svg xmlns="http://www.w3.org/2000/svg">${' '.repeat(260_000)}</svg>`
    const hugeFetch = vi.fn().mockResolvedValue(new Response(hugeSvg))
    vi.stubGlobal('fetch', hugeFetch)
    expect(await png({ ...base, logoUri: 'ipfs://huge-svg' })).toEqual(fallback)

    // Active SVG markup (<script>) is rejected.
    const xssSvg = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'
    const xssFetch = vi.fn().mockResolvedValue(new Response(xssSvg))
    vi.stubGlobal('fetch', xssFetch)
    expect(await png({ ...base, logoUri: 'ipfs://xss-svg' })).toEqual(fallback)
  }, 30_000)

  it('draws Bought on its own line and omits fallback art on site=juicescan activity cards', async () => {
    const txHash = '0x' + 'a'.repeat(64)
    const purchase = {
      label: 'Bought',
      name: 'Sunset Poster',
      title: 'Bought Sunset Poster',
      by: 'By alice.eth for 0.005 ETH',
      note: null,
      pictureUri: PNG_LOGO,
    }
    mocks.preview.mockResolvedValue({ ...quiet, name: 'SOS' })
    mocks.activity.mockResolvedValueOnce(purchase)
    const jsonRes = await GET(
      new NextRequest(`https://juicebox.money/api/project-og/1/13?site=juicescan&activity=1:${txHash}&format=json`),
      { params: Promise.resolve({ chainId: '1', projectId: '13' }) },
    )
    expect(await jsonRes.json()).toEqual({ name: 'Bought Sunset Poster', tagline: 'By alice.eth for 0.005 ETH on SOS' })

    mocks.activity.mockResolvedValueOnce(purchase)
    const withLabel = Buffer.from(await (await GET(
      new NextRequest(`https://juicebox.money/api/project-og/1/13?site=juicescan&activity=1:${txHash}`),
      { params: Promise.resolve({ chainId: '1', projectId: '13' }) },
    )).arrayBuffer())
    mocks.activity.mockResolvedValueOnce({ ...purchase, label: null, title: 'Sunset Poster' })
    const withoutLabel = Buffer.from(await (await GET(
      new NextRequest(`https://juicebox.money/api/project-og/1/13?site=juicescan&activity=1:${txHash}`),
      { params: Promise.resolve({ chainId: '1', projectId: '13' }) },
    )).arrayBuffer())
    // "Bought" kicker renders distinctly above the item name, and leaves the 30px strip above footer clear.
    expect(withLabel.equals(withoutLabel)).toBe(false)
    const strip = await sharp(withLabel).extract({ left: 58, top: 480, width: 670, height: 30 })
      .removeAlpha().raw().toBuffer()
    const peach = [246, 201, 192]
    expect(strip.every((channel, index) => channel === peach[index % 3])).toBe(true)

    // Plain payment without picture omits the 350x350 right-hand fallback initial box (stays plain peach background).
    mocks.activity.mockResolvedValueOnce({
      label: null,
      name: '0.01 ETH in',
      title: '0.01 ETH in',
      by: 'By alice.eth',
      note: null,
      pictureUri: null,
    })
    const plain = Buffer.from(await (await GET(
      new NextRequest(`https://juicebox.money/api/project-og/1/13?site=juicescan&activity=1:${txHash}`),
      { params: Promise.resolve({ chainId: '1', projectId: '13' }) },
    )).arrayBuffer())
    // Right-hand slot where the 350x350 teal-bordered box would sit stays background peach.
    const artRegion = await sharp(plain).extract({ left: 820, top: 200, width: 200, height: 200 })
      .removeAlpha().raw().toBuffer()
    expect(artRegion.every((channel, index) => channel === peach[index % 3])).toBe(true)
  }, 30_000)
})
