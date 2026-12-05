import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'

const asset = (file, mime) => {
  const bytes = readFileSync(new URL(`../${file}`, import.meta.url))
  return `data:${mime};base64,${bytes.toString('base64')}`
}

const browser = await chromium.launch()
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 })
  await page.setContent(`<style>
    @font-face { font-family: Display; src: url(${asset('public/fonts/PPAgrandir-WideBold.woff2', 'font/woff2')}) }
    @font-face { font-family: Body; src: url(${asset('public/fonts/Beatrice-Medium.woff2', 'font/woff2')}) }
    * { box-sizing: border-box }
    body {
      position: relative; width: 1200px; height: 630px; margin: 0; overflow: hidden;
      background: #fff7e8; color: #201e1a;
    }
    .brand { position: absolute; left: 58px; top: 45px; width: 220px }
    .art { position: absolute; right: 5px; top: 17px; width: 595px; height: 595px; object-fit: contain }
    h1 {
      position: absolute; left: 54px; top: 161px; margin: 0;
      font: normal 101px/1.01 Display, sans-serif; letter-spacing: -5px;
    }
    h1 span { color: #bd5406 }
    p {
      position: absolute; left: 59px; bottom: 144px; margin: 0;
      font: 34px/1.24 Body, sans-serif; letter-spacing: -.8px;
    }
  </style>
  <img class="art" src="${asset('src/assets/illustrations/juicebox-hero.png', 'image/png')}">
  <img class="brand" src="${asset('src/assets/brand/logo-full.svg', 'image/svg+xml')}">
  <h1>Fund your<br>thing<span>.</span></h1>
  <p>Accept money from anyone,<br>anywhere, on your terms.</p>`)
  await page.evaluate(() => document.fonts.ready)
  await page.locator('img').evaluateAll(images => Promise.all(images.map(image => image.decode())))
  const output = new URL('../public/assets/juicebox-share.png', import.meta.url)
  await page.screenshot({ path: fileURLToPath(output) })
} finally {
  await browser.close()
}
