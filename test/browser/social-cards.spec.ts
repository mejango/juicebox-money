import { expect, test } from '@playwright/test'
import sharp from 'sharp'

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
    const png = await request.get(url.pathname + url.search)
    expect(png.ok()).toBe(true)
    expect(await sharp(await png.body()).metadata()).toMatchObject({ format: 'png', width: 1200, height: 630 })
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
