import { expect, test, type Page } from '@playwright/test'

// Next re-requests a prefetch without end once more than four links to a
// dynamic route whose segment holds a `:` (every `chain:id` project URN) are in
// view, so project links must never prefetch.
test.use({ viewport: { width: 1280, height: 1000 } })

const QUIET_MS = 2_000
const SETTLE_DEADLINE_MS = 12_000

function watchRscRequests(page: Page) {
  const paths: string[] = []
  let lastAt = 0
  page.on('request', request => {
    if (request.headers()['rsc'] !== '1') return
    paths.push(new URL(request.url()).pathname)
    lastAt = Date.now()
  })
  return {
    paths,
    sinceLast: () => Date.now() - lastAt,
  }
}

function busiest(paths: string[]) {
  const counts = new Map<string, number>()
  for (const path of paths) counts.set(path, (counts.get(path) ?? 0) + 1)
  return [...counts].sort((a, b) => b[1] - a[1]).slice(0, 5)
}

test('home settles with more than four project links in view', async ({
  context,
  page,
}) => {
  await context.route(/^https?:\/\//, async route => {
    const { hostname } = new URL(route.request().url())
    if (['127.0.0.1', 'localhost', '::1'].includes(hostname)) {
      await route.continue()
    } else {
      await route.fulfill({ status: 503, body: 'External browser traffic is disabled' })
    }
  })
  const rsc = watchRscRequests(page)

  await page.goto('/', { waitUntil: 'load' })

  const projectLinks = page.locator('#home-trending-panel a[href*=":"]')
  await expect(projectLinks.first()).toBeVisible()
  const linksInView = await projectLinks.evaluateAll(
    links =>
      new Promise<number>(resolve => {
        const observer = new IntersectionObserver(entries => {
          observer.disconnect()
          resolve(entries.filter(entry => entry.isIntersecting).length)
        })
        for (const link of links) observer.observe(link)
      }),
  )
  expect(linksInView, 'the fold must hold more than four project links').toBeGreaterThan(4)

  // The Learn, Build and Audit links still prefetch, so the prefetcher is
  // running by the time silence is judged.
  await expect
    .poll(() => rsc.paths.length, { message: 'the prefetcher never started' })
    .toBeGreaterThan(0)
  const deadline = Date.now() + SETTLE_DEADLINE_MS
  while (rsc.sinceLast() < QUIET_MS && Date.now() < deadline) {
    await page.waitForTimeout(250)
  }

  expect(
    rsc.sinceLast(),
    `RSC requests never went quiet: ${rsc.paths.length} so far, busiest ${JSON.stringify(busiest(rsc.paths))}`,
  ).toBeGreaterThanOrEqual(QUIET_MS)
  expect(
    rsc.paths.filter(path => path.includes(':')),
    'project routes must not be prefetched',
  ).toEqual([])
})

test('Latest activity opens its project and shows feedback while the route is pending', async ({ page }) => {
  await page.goto('/')
  const row = page.locator('#home-activity-panel li').filter({ hasText: 'Browser Fixture Project' }).first()
  const project = row.getByRole('link', { name: 'Browser Fixture Project', exact: true })
  await expect(project).toBeVisible()
  await row.scrollIntoViewIfNeeded()
  const path = await project.getAttribute('href')
  if (!path) throw new Error('Missing activity project link')

  // The account and explorer sit above the stretched project link.
  const secondary = row.locator('a[href^="/account/"], a[target="_blank"]')
  await expect(secondary).toHaveCount(3)
  for (const link of await secondary.all()) {
    await expect(link).toBeVisible()
    expect(await link.evaluate(anchor => {
      const box = anchor.getBoundingClientRect()
      return document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)?.closest('a') === anchor
    })).toBe(true)
  }

  // A modified click passes through Next to the browser's native link action.
  // Suppress that default only after observing it so no second tab is required.
  await page.evaluate(() => document.addEventListener('click', event => {
    document.documentElement.dataset.projectClickHandled = String(event.defaultPrevented)
    event.preventDefault()
  }, { once: true }))
  await project.click({ modifiers: ['ControlOrMeta'] })
  await expect(page.locator('html')).toHaveAttribute('data-project-click-handled', 'false')

  let release!: () => void
  const paused = new Promise<void>(resolve => { release = resolve })
  await page.route(url => url.pathname === path, async route => {
    await paused
    await route.continue()
  })
  try {
    // Row padding used to highlight on hover without opening anything.
    await row.click({ position: { x: 6, y: 6 } })
    await expect(row.getByText('Opening Browser Fixture Project…')).toBeVisible()
  } finally {
    release()
  }
  await expect(page).toHaveURL(url => url.pathname === path)
  await expect(page.getByRole('heading', { name: 'Browser Fixture Project', exact: true })).toBeVisible()

  await page.goBack()
  await project.focus()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(url => url.pathname === path)
})
