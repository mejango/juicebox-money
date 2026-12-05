import { expect, test } from '@playwright/test'
import sharp from 'sharp'

// Juicebox Design System Bone (#FFF7E8): both Juicebox cards use it edge to edge.
const BONE = [255, 247, 232]

async function pixelAt(png: Buffer, left: number, top: number): Promise<number[]> {
  return [...await sharp(png).extract({ left, top, width: 1, height: 1 }).removeAlpha().raw().toBuffer()]
}

test('link crawlers receive full-size home and project cards without running scripts', async ({ browser, request, baseURL }) => {
  const context = await browser.newContext({ baseURL, javaScriptEnabled: false, userAgent: 'Twitterbot/1.0' })
  const page = await context.newPage()
  let projectImage = ''
  for (const path of ['/', '/eth:1', '/@browser-fixture']) {
    await page.goto(path, { waitUntil: 'domcontentloaded' })
    const head = page.locator('head')
    const asset = await head.locator('meta[property="og:image"]').getAttribute('content')
    expect(asset).toBeTruthy()
    await expect(head.locator('meta[name="twitter:image"]')).toHaveAttribute('content', asset!)
    await expect(head.locator('meta[name="twitter:card"]')).toHaveAttribute('content', 'summary_large_image')
    await expect(head.locator('meta[property="og:image:width"]')).toHaveAttribute('content', '1200')
    await expect(head.locator('meta[property="og:image:height"]')).toHaveAttribute('content', '630')
    const alt = await head.locator('meta[property="og:image:alt"]').getAttribute('content')
    expect(alt).toContain(path === '/' ? 'Juicebox' : 'Browser Fixture Project')
    await expect(head.locator('meta[name="twitter:image:alt"]')).toHaveAttribute('content', alt!)
    if (path === '/@browser-fixture') {
      expect(asset).toBe(projectImage)
      continue
    }
    if (path === '/eth:1') projectImage = asset!
    const url = new URL(asset!)
    // The cream correction reshipped the cards: a lower version would hand
    // crawlers their cached pre-cream image under an unchanged URL.
    const version = url.searchParams.get('v')
    expect(Number(path === '/' ? version : version?.split('-')[0])).toBeGreaterThanOrEqual(path === '/' ? 2 : 4)
    const png = await request.get(url.pathname + url.search)
    expect(png.ok()).toBe(true)
    const body = await png.body()
    expect(await sharp(body).metadata()).toMatchObject({ format: 'png', width: 1200, height: 630 })
    // Bone reaches every edge: sample the corners and, on the project card,
    // the right pane beside the centered 408px art (outside it either way).
    const samples = [[0, 0], [1199, 0], [1199, 629], [1199, 315]]
    for (const [left, top] of samples) expect(await pixelAt(body, left, top)).toEqual(BONE)
  }
  const explorer = await request.get('/api/project-og/1/1?site=juicescan')
  expect(explorer.ok()).toBe(true)
  const explorerImage = sharp(await explorer.body())
  expect(await explorerImage.metadata()).toMatchObject({ format: 'png', width: 1200, height: 630 })
  // Verify the explorer artwork actually rendered through the shared endpoint.
  const corner = await explorerImage.extract({ left: 0, top: 0, width: 1, height: 1 }).removeAlpha().raw().toBuffer()
  expect([...corner]).toEqual([246, 201, 192])
  await context.close()
})

test('project card inks the black Juicebox wordmark bottom-right, below the art', async ({ request }) => {
  const card = await request.get('/api/project-og/1/1')
  expect(card.ok()).toBe(true)
  const body = await card.body()
  expect(await sharp(body).metadata()).toMatchObject({ format: 'png', width: 1200, height: 630 })
  // The 1200x630 card places the 408px art at (728, 64) and the 280x63 wordmark
  // lockup at x856..1136 y510..573. Sample inset from those bounds so a pixel of
  // layout drift or edge antialiasing cannot flake the check.
  const region = { left: 1103, top: 516, width: 28, height: 51 }
  const pixels = await sharp(body).extract(region).removeAlpha().raw().toBuffer()
  let dark = 0
  for (let i = 0; i < pixels.length; i += 3) {
    if (pixels[i] < 100 && pixels[i + 1] < 100 && pixels[i + 2] < 100) dark++
  }
  // These glyphs occupy the far right of the signature. The old centered
  // signature and a missing signature both leave this region plain cream.
  expect(dark / (region.width * region.height)).toBeGreaterThan(0.08)
  // Both outer 64px gutters stay cream throughout the card.
  for (const left of [0, 1136]) {
    const gutter = await sharp(body).extract({ left, top: 0, width: 64, height: 630 }).removeAlpha().raw().toBuffer()
    expect(gutter.every((channel, index) => channel === BONE[index % 3])).toBe(true)
  }
})
