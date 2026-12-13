import AxeBuilder from '@axe-core/playwright'
import { projectAuditPrompt } from '../../src/lib/project-audit-prompt'
import {
  expect,
  test,
  type BrowserContext,
  type Locator,
  type Page,
} from '@playwright/test'

const viewports = [
  { label: 'phone-320', width: 320, height: 720 },
  { label: 'phone-390', width: 390, height: 844 },
  { label: 'tablet-768', width: 768, height: 1024 },
  { label: 'wide-1100', width: 1100, height: 900 },
  { label: 'desktop-1280', width: 1280, height: 800 },
] as const

const routes = [
  {
    path: '/create',
    heading: 'Start a project',
    create: true,
  },
  {
    path: '/',
    heading: 'Fund your thing',
  },
  {
    path: '/eth:1',
    heading: 'Browser Fixture Project',
    project: true,
  },
] as const

function isLocalHostname(hostname: string) {
  return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1'
}

async function blockExternalTraffic(context: BrowserContext) {
  const attempts = { http: [] as string[], webSockets: [] as string[] }
  await context.route(/^https?:\/\//, async route => {
    const url = route.request().url()
    if (isLocalHostname(new URL(url).hostname)) {
      await route.continue()
      return
    }
    attempts.http.push(url)
    // Fulfil locally instead of opening a socket. A fast HTTP failure lets
    // client libraries exercise their normal error handling without turning
    // an intentionally blocked fetch into an unhandled browser exception.
    await route.fulfill({
      status: 503,
      contentType: 'application/json',
      body: JSON.stringify({ error: 'External browser traffic is disabled' }),
    })
  })

  await context.routeWebSocket(
    url => !isLocalHostname(url.hostname),
    socket => {
      attempts.webSockets.push(socket.url())
      socket.close()
    },
  )
  return attempts
}

function securityHeaders(headers: Record<string, string>) {
  expect(headers['content-security-policy']).toContain(
    'frame-ancestors https://app.safe.global https://app.5afe.dev',
  )
  expect(headers['x-frame-options']).toBeUndefined()
  expect(headers['x-content-type-options']).toBe('nosniff')
  expect(headers['referrer-policy']).toBe('strict-origin-when-cross-origin')
  expect(headers['permissions-policy']).toContain('camera=()')
  expect(headers['permissions-policy']).toContain('microphone=()')
  expect(headers['permissions-policy']).toContain('geolocation=()')
}

async function expectNoDocumentOverflow(page: Page, surface: string) {
  const dimensions = await page.evaluate(() => ({
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
  }))
  expect(
    dimensions.scrollWidth,
    `${surface} introduced document-level horizontal overflow`,
  ).toBeLessThanOrEqual(dimensions.clientWidth + 1)
}

async function expectVisibleFocus(page: Page, locator: Locator, surface: string) {
  await locator.focus()
  // Return to the target through keyboard navigation so :focus-visible (not
  // merely :focus after a pointer click) is the state under test. Traverse
  // backwards first: the content mounted by activating a tab can add the next
  // focusable element asynchronously, while the preceding focus order is
  // already stable.
  await locator.press('Shift+Tab')
  await page.keyboard.press('Tab')
  await expect(locator, `${surface} focus target`).toBeFocused()
  const focusIndicator = await locator.evaluate(element => {
    const style = getComputedStyle(element)
    return {
      boxShadow: style.boxShadow,
      outlineStyle: style.outlineStyle,
      outlineWidth: style.outlineWidth,
    }
  })
  expect(
    (focusIndicator.outlineStyle !== 'none' &&
      focusIndicator.outlineWidth !== '0px') ||
      focusIndicator.boxShadow !== 'none',
    `${surface} must expose a visible keyboard focus indicator`,
  ).toBe(true)
}

async function expectAxeClean(page: Page, surface: string) {
  const axe = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze()
  const severe = axe.violations.filter(
    violation =>
      violation.id !== 'color-contrast' &&
      (violation.impact === 'serious' || violation.impact === 'critical'),
  )
  expect(
    severe.map(violation => ({
      id: violation.id,
      impact: violation.impact,
      targets: violation.nodes.map(node => node.target),
    })),
    `${surface} has serious or critical accessibility violations`,
  ).toEqual([])

  const contrastNodes =
    axe.violations.find(violation => violation.id === 'color-contrast')?.nodes ??
    []
  expect(
    contrastNodes.map(node => ({
      target: node.target,
      html: node.html,
      failureSummary: node.failureSummary,
    })),
    `${surface} has color-contrast violations`,
  ).toEqual([])
}

async function expectSurface(page: Page, surface: string) {
  await expectNoDocumentOverflow(page, surface)
  await expectAxeClean(page, surface)
}

async function expectCreateDraftsSurviveEditorNavigation(page: Page) {
  const steps = page.getByRole('navigation', { name: 'Create steps' })
  const back = page.getByRole('button', { name: '← Back' })
  const next = page.getByRole('button', { name: 'Next →' })
  await steps.getByRole('button').nth(2).click()
  const issuance = page.getByRole('button', { name: /^New tokens(?: |$)/ })
  await issuance.click()
  const rate = page.getByPlaceholder('10000', { exact: true })
  await rate.fill('12345.6789')

  await next.click()
  // Inactive editors must unmount so their code is only needed on these steps.
  await expect(rate).toHaveCount(0)
  await page.getByRole('button', { name: '+ Add an item', exact: true }).click()
  const itemName = page.getByPlaceholder('Item name', { exact: true })
  await itemName.fill('Saved shop draft')
  await page.getByRole('checkbox', { name: 'Limited supply', exact: true }).click()
  await page.getByRole('button', { name: 'Set per chain', exact: true }).click()
  await page.getByLabel('Quantity on Ethereum', { exact: true }).fill('7')
  await page.getByLabel('Quantity on Base', { exact: true }).fill('11')
  // The item is edited in a dialog and listed as a summary once closed.
  await page.getByRole('button', { name: 'Done', exact: true }).click()
  await expect(itemName).toHaveCount(0)
  await expect(page.getByText('Saved shop draft', { exact: true })).toBeVisible()

  await back.click()
  await expect(issuance).toHaveAttribute('aria-expanded', 'true')
  await expect(rate).toHaveValue('12345.6789')
  await back.click()
  await expect(rate).toHaveCount(0)
  await next.click()
  await expect(rate).toHaveValue('12345.6789')
  await next.click()
  await page.getByRole('button', { name: 'Edit item 1', exact: true }).click()
  await expect(itemName).toHaveValue('Saved shop draft')
  await expect(page.getByLabel('Quantity on Ethereum', { exact: true })).toHaveValue('7')
  await expect(page.getByLabel('Quantity on Base', { exact: true })).toHaveValue('11')
  await page.getByRole('button', { name: 'Done', exact: true }).click()
  // A second item can be moved above the first, and back.
  await page.getByRole('button', { name: '+ Add an item', exact: true }).click()
  await itemName.fill('Second item')
  await page.getByRole('button', { name: 'Done', exact: true }).click()
  await page.getByRole('button', { name: 'Move item 2 up', exact: true }).click()
  await page.getByRole('button', { name: 'Edit item 1', exact: true }).click()
  await expect(itemName).toHaveValue('Second item')
  await page.getByRole('button', { name: 'Done', exact: true }).click()
  await page.getByRole('button', { name: 'Remove item 1', exact: true }).click()
  await next.click()
  await expect(itemName).toHaveCount(0)
}

async function exerciseCreateWizard(page: Page, viewport: string) {
  const flavor = page.getByLabel('Project flavor')
  const stepper = page.getByRole('navigation', { name: 'Create steps' })

  await expect(page.locator('[data-create-ready="true"]')).toBeVisible()
  await expect(stepper.getByRole('button')).toHaveCount(4)
  const environment = page.getByLabel('Deployment environment')
  await expect(environment).toHaveValue('production')
  await environment.selectOption('testnet')
  await expect(
    page.getByRole('group', { name: 'Chains' }).getByRole('button'),
  ).toHaveCount(4)
  await expect(
    page.getByRole('button', { name: 'Remove Sepolia' }),
  ).toBeVisible()
  await environment.selectOption('production')
  // A state transition is a deterministic hydration handshake; changing the
  // select before React attaches would only mutate the temporary server DOM.
  await page.getByRole('button', { name: 'Next →' }).click()
  await expect(
    page.getByRole('heading', { level: 2, name: 'How should it appear?' }),
  ).toBeVisible()
  await page.getByRole('button', { name: '← Back' }).click()
  await expect(
    page.getByRole('heading', { level: 2, name: 'What are you launching?' }),
  ).toBeVisible()
  await flavor.selectOption('project')
  await expect(flavor).toHaveValue('project')
  await expect(stepper.getByRole('button')).toHaveCount(5)
  await expect(stepper.getByRole('button', { name: 'Rules', exact: true })).toBeVisible()
  await expect(
    page.getByText('Specify exactly what rules you want and how rules can evolve.', { exact: true }),
  ).toBeVisible()
  await flavor.selectOption('revnet')
  await expect(flavor).toHaveValue('revnet')
  await expect(stepper.getByRole('button')).toHaveCount(5)
  await expect(stepper.getByRole('button', { name: 'Stages', exact: true })).toBeVisible()
  await expect(stepper.getByRole('button', { name: 'Rules', exact: true })).toHaveCount(0)
  await expect(
    page.getByText('Tokens backed by a balance sheet with no admin.', { exact: true }),
  ).toBeVisible()

  const steps = [
    { index: 0, heading: 'What are you launching?', label: 'Flavor' },
    { index: 1, heading: 'How should it appear?', label: 'Look & Feel' },
    { index: 2, heading: 'How should it work?', label: 'Stages' },
    { index: 3, heading: 'Stock your shop', label: 'Shop' },
    { index: 4, heading: 'Ready to launch?', label: 'Launch' },
  ] as const

  for (const step of steps) {
    const button = stepper.getByRole('button').nth(step.index)
    await button.click()
    await expect(button).toHaveAttribute('aria-current', 'step')
    await expect(
      page.getByRole('heading', { level: 2, name: step.heading }),
    ).toBeVisible()
    await expectVisibleFocus(page, button, `${viewport} create ${step.label}`)
    await expectSurface(page, `${viewport} create ${step.label}`)
  }

  if (viewport === 'desktop-1280') {
    await expectCreateDraftsSurviveEditorNavigation(page)
  }

  // A revnet's operator defaults to the launching wallet, which is not connected here.
  await expect(
    page.getByText('Wallet connected at launch', { exact: true }),
  ).toBeVisible()
  await expect(page.getByRole('button', { name: 'Sign in to launch' })).toBeVisible()
}

async function exerciseProjectSurfaces(
  page: Page,
  viewport: (typeof viewports)[number],
) {
  const projectTabs = page.getByRole('tablist', { name: 'Project sections' })
  await expect(projectTabs).toBeVisible()
  // Every width opens on Overview; phones reach Latest as a tab beside it.
  await expect(
    projectTabs.getByRole('tab', { name: 'Overview', exact: true }),
  ).toHaveAttribute('aria-selected', 'true')
  const tabScroll = page.locator('[data-project-tab-scroll]')
  await expect(tabScroll).toHaveCSS('touch-action', 'pan-x')
  await expect(tabScroll).toHaveCSS('overflow-y', 'hidden')
  const overviewTab = projectTabs.getByRole('tab', {
    name: 'Overview',
    exact: true,
  })
  const overflowButton = page.getByRole('button', {
    name: /^More project sections/,
  })
  await expect.poll(async () => {
    const [overviewBox, overflowBox] = await Promise.all([
      overviewTab.boundingBox(),
      overflowButton.boundingBox(),
    ])
    if (!overviewBox || !overflowBox) return Number.POSITIVE_INFINITY
    return Math.abs(
      overviewBox.y + overviewBox.height / 2 -
        (overflowBox.y + overflowBox.height / 2),
    )
  }).toBeLessThanOrEqual(1)

  const payCard = page.locator('#project-pay-card')
  await expect(payCard.getByLabel('Amount')).toBeVisible()
  const payBox = await payCard.boundingBox()
  const tabsBox = await projectTabs.boundingBox()
  expect(payBox).not.toBeNull()
  expect(tabsBox).not.toBeNull()
  if (viewport.width > 800) {
    expect(payBox!.x).toBeLessThan(tabsBox!.x)
  } else {
    expect(tabsBox!.y).toBeGreaterThanOrEqual(payBox!.y + payBox!.height)
    // Phones run the pay card edge to edge; wider stacked layouts align it with the tabs.
    if (viewport.width < 640) {
      expect(payBox!.x).toBe(0)
      expect(payBox!.width).toBe(viewport.width)
    } else {
      expect(Math.abs(tabsBox!.x - payBox!.x)).toBeLessThanOrEqual(8)
    }
  }
  // USDC only appears after the ABI-correct accounting-context and ERC-20
  // reads resolve; the unhydrated fallback says ETH.
  await expect(payCard.getByText('USDC', { exact: true }).first()).toBeVisible()
  await expect(
    payCard.getByText("Couldn't load this project's payment details."),
  ).toHaveCount(0)
  await expect(
    payCard.getByText("This project doesn't list the direct payment terminal"),
  ).toHaveCount(0)

  const header = page.locator('main header').filter({ has: page.getByRole('heading', { level: 1 }) })
  const copyAudit = header.getByRole('button', { name: 'Copy audit prompt', exact: true })
  await expect(copyAudit).toBeVisible()
  await expect(page.getByRole('button', { name: 'Copy audit prompt', exact: true, includeHidden: true })).toHaveCount(1)
  // Share sits at the header's top right. Where the logo and the title's first line leave room, the
  // audit prompt sits just left of it on the same row; otherwise (narrow phones, long titles) right below it.
  const share = header.getByRole('button', { name: 'Share', exact: true })
  await expect(share).toBeVisible()
  const actions = await copyAudit.evaluate((audit, shareBox) => {
    const action = audit.getBoundingClientRect()
    const header = audit.closest('header')!.getBoundingClientRect()
    const title = document.createRange()
    title.selectNodeContents(audit.closest('header')!.querySelector('h1')!)
    return {
      row: Math.abs(action.top - shareBox.top) <= 1,
      rightInset: header.right - action.right,
      gapBeforeShare: shareBox.left - action.right,
      gapBelowShare: action.top - shareBox.bottom,
      overlapsTitle: [...title.getClientRects()].some(rect =>
        rect.left < action.right && action.left < rect.right && rect.top < action.bottom && action.top < rect.bottom),
      clearsLogo: action.left > audit.closest('header')!.querySelector(':scope > span[aria-hidden]')!.getBoundingClientRect().right,
    }
  }, await share.evaluate(button => button.getBoundingClientRect().toJSON() as DOMRect))
  if (actions.row) {
    expect(actions.gapBeforeShare).toBeGreaterThanOrEqual(0)
    expect(actions.gapBeforeShare).toBeLessThanOrEqual(8)
  } else {
    expect(Math.abs(actions.rightInset)).toBeLessThanOrEqual(1)
    expect(actions.gapBelowShare).toBeGreaterThanOrEqual(0)
    expect(actions.gapBelowShare).toBeLessThanOrEqual(8)
  }
  // The fixture's short title leaves room on wide screens and beside the logo on a 390px phone;
  // a 320px phone stacks.
  const viewportWidth = page.viewportSize()?.width ?? 0
  if (viewportWidth >= 1100 || viewportWidth === 390) expect(actions.row).toBe(true)
  if (viewportWidth === 320) expect(actions.row).toBe(false)
  expect(actions.overlapsTitle).toBe(false)
  expect(actions.clearsLogo).toBe(true)
  const placement = await share.evaluate(button => {
    const action = button.getBoundingClientRect()
    const header = button.closest('header')!
    const logo = header.querySelector(':scope > span[aria-hidden]')!.getBoundingClientRect()
    const title = header.querySelector('h1')!
    const titleText = document.createRange()
    titleText.selectNodeContents(title)
    const label = document.createRange()
    const outlinedLabel = button.querySelector('span')!
    label.selectNodeContents(outlinedLabel)
    const overlapsTitle = [...titleText.getClientRects()].some(rect =>
      rect.left < action.right && action.left < rect.right && rect.top < action.bottom && action.top < rect.bottom)
    const headerBounds = header.getBoundingClientRect()
    return {
      height: action.height,
      labelHeight: outlinedLabel.getBoundingClientRect().height,
      width: action.width,
      rightInset: headerBounds.right - action.right,
      topInset: action.top - headerBounds.top,
      logoInset: logo.top - headerBounds.top,
      labelInset: label.getBoundingClientRect().top - logo.top,
      logoGap: action.left - logo.right,
      overlapsTitle,
    }
  })
  expect(placement.height).toBeGreaterThanOrEqual(24)
  expect(Math.abs(placement.rightInset)).toBeLessThanOrEqual(1)
  expect(placement.width).toBeGreaterThanOrEqual(24)
  expect(Math.abs(placement.topInset)).toBeLessThanOrEqual(1)
  expect(Math.abs(placement.logoInset)).toBeLessThanOrEqual(1)
  expect(placement.logoGap).toBeGreaterThan(0)
  expect(placement.overlapsTitle).toBe(false)
  if (viewport.width < 640) expect(Math.abs(placement.labelInset)).toBeLessThanOrEqual(6)
  expect(placement.labelHeight).toBeLessThan(placement.height)
  const outlinedLabel = copyAudit.locator('span')
  await expect(outlinedLabel).toHaveCSS('border', '1px solid rgb(212, 209, 199)')
  await expect(outlinedLabel).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await expect(outlinedLabel).toHaveCSS('border-radius', '6px')
  await expect(copyAudit).toHaveCSS('font-size', '12px')
  await expect(copyAudit).toHaveCSS('font-weight', '400')
  await expectVisibleFocus(page, copyAudit, `${viewport.label} project audit prompt`)
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: async (value: string) => { Reflect.set(window, 'copiedProjectAuditPrompt', value) },
    } })
  })
  await copyAudit.press('Enter')
  await expect(header.getByRole('button', { name: 'Copied', exact: true })).toBeVisible()
  expect(await page.evaluate(() => Reflect.get(window, 'copiedProjectAuditPrompt'))).toBe(projectAuditPrompt('eth:1'))

  await expect(page.getByText('2 owners', { exact: true })).toBeVisible()
  const metadataIndex = viewport.width >= 768 ? 1 : 0
  await expect(page.getByText('Flavor:', { exact: true }).nth(metadataIndex)).toBeVisible()
  await expect(page.getByText('Created:', { exact: true }).nth(metadataIndex)).toBeVisible()
  const inlineMetadata = page.locator('[data-project-metadata-inline]')
  if (viewport.width >= 768) {
    await expect(inlineMetadata).toBeVisible()
    // The row centers its items, whose heights differ for chain icons and
    // address links. Compare centers so those metrics cannot look like a wrap.
    const metadataRowSpread = await inlineMetadata.locator(':scope > span').evaluateAll(nodes => {
      const centers = nodes.map(node => {
        const rect = node.getBoundingClientRect()
        return rect.top + rect.height / 2
      })
      return Math.max(...centers) - Math.min(...centers)
    })
    expect(metadataRowSpread).toBeLessThanOrEqual(1)
  } else {
    await expect(inlineMetadata).toBeHidden()
  }

  const statSeparators = await page
    .locator('header [data-project-stats] [data-project-stat]')
    .evaluateAll(nodes =>
      nodes.map(node => {
        const rect = node.getBoundingClientRect()
        return {
          middle: Math.round(rect.top + rect.height / 2),
          left: rect.left,
          right: rect.right,
          hasLeadingSeparator: parseFloat(getComputedStyle(node).borderLeftWidth) > 0,
        }
      }),
    )
  for (let index = 0; index < statSeparators.length; index += 1) {
    const previous = statSeparators[index - 1]
    const sameLine = !!previous && Math.abs(statSeparators[index].middle - previous.middle) <= 1
    expect(statSeparators[index].hasLeadingSeparator).toBe(sameLine)
  }
  if (viewport.width < 768) {
    const firstRowGap = statSeparators[1].left - statSeparators[0].right
    const secondRowGap = statSeparators[3].left - statSeparators[2].right
    expect(Math.abs(firstRowGap - secondRowGap)).toBeLessThanOrEqual(1)
  }

  await expect(payCard.getByText('Shop', { exact: true })).toHaveCount(0)
  const paySpacing = await payCard.evaluate(card => {
    const select = card.querySelector<HTMLSelectElement>('select[aria-label="Payment mode"]')
    const label = select?.previousElementSibling
    const note = card.querySelector<HTMLInputElement>('input[aria-label="Note"]')
    if (!label || !note) return null
    const cardRect = card.getBoundingClientRect()
    const labelRect = label.getBoundingClientRect()
    const noteRect = note.getBoundingClientRect()
    return {
      top: labelRect.top - cardRect.top,
      bottom: cardRect.bottom - noteRect.bottom,
    }
  })
  expect(paySpacing).not.toBeNull()
  expect(Math.abs(paySpacing!.top - paySpacing!.bottom)).toBeLessThanOrEqual(6)

  // Signal keeps the note and drops the amount.
  const payMode = payCard.locator('select[aria-label="Payment mode"]')
  await payMode.selectOption('signal')
  await expect(payCard.getByLabel('Amount', { exact: true })).toBeHidden()
  await expect(payCard.getByPlaceholder('Add a public note')).toBeVisible()
  await expect(payCard.getByRole('button', { name: 'Add a picture' })).toBeVisible()
  await payMode.selectOption('pay')
  await expect(payCard.getByLabel('Amount', { exact: true })).toBeVisible()

  if (viewport.width <= 800) {
    const activity = projectTabs.getByRole('tab', {
      name: 'Latest',
      exact: true,
    })
    await expect(
      activity.locator('[data-project-tab-icon="activity"]'),
    ).toHaveCount(1)
    await activity.click()
    await expect(activity).toHaveAttribute('aria-selected', 'true')
    await expectVisibleFocus(page, activity, `${viewport.label} project Activity`)
  } else {
    await expect(
      page.getByRole('heading', { level: 2, name: 'Latest' }),
    ).toBeVisible()
  }
  await expectSurface(page, `${viewport.label} project Activity`)

  await page.evaluate(() => {
    const monitorWindow = window as typeof window & {
      projectRouteSkeletonObserver?: MutationObserver
    }
    document.documentElement.dataset.projectRouteSkeletonObserved = 'false'
    monitorWindow.projectRouteSkeletonObserver?.disconnect()
    monitorWindow.projectRouteSkeletonObserver = new MutationObserver(() => {
      if (document.querySelector('[aria-label="Loading project"]')) {
        document.documentElement.dataset.projectRouteSkeletonObserved = 'true'
      }
    })
    monitorWindow.projectRouteSkeletonObserver.observe(document.body, {
      childList: true,
      subtree: true,
    })
  })

  const tabs = [
    {
      label: 'Overview',
      icon: 'globe',
      ready: () => page.getByText('Details', { exact: true }),
    },
    {
      label: 'Terms',
      icon: 'stages',
      ready: () => page.getByText('New tokens per payment', { exact: true }),
    },
    {
      label: 'Owners',
      icon: 'stack',
      ready: () => page.getByText('Sign in to see your position.', { exact: true }),
    },
    {
      label: 'Shop',
      icon: 'shop',
      ready: () => page.getByText('No store yet.', { exact: false }),
    },
    {
      label: 'Extras',
      icon: 'extras',
      ready: () => page.getByRole('heading', { level: 2, name: 'Payer address' }),
    },
    {
      label: 'Operator',
      icon: 'operator',
      ready: () => page.getByText('Everyday owner/operator changes.', { exact: false }),
    },
  ] as const

  for (const tab of tabs) {
    const overflow = tab.label === 'Extras' || tab.label === 'Operator'
    const moreButton = page.getByRole('button', { name: /^More project sections/ })
    let button = projectTabs.getByRole('tab', {
      name: tab.label,
      exact: true,
    })
    if (overflow) {
      await expect(
        moreButton.locator('[data-project-tab-icon="more"]'),
      ).toHaveCount(1)
      if ((await button.count()) === 0) await moreButton.click()
      button = projectTabs.getByRole('tab', { name: tab.label, exact: true })
      await expect(
        button.locator(`[data-project-tab-icon="${tab.icon}"]`),
      ).toHaveCount(1)
      await expect(moreButton.locator('[data-overflow-orientation="horizontal"]')).toHaveCount(1)
      await button.click()
      await expect(moreButton).toHaveAttribute(
        'aria-label',
        `More project sections, current: ${tab.label}`,
      )
    } else {
      await expect(
        button.locator(`[data-project-tab-icon="${tab.icon}"]`),
      ).toHaveCount(1)
      await button.click()
      await expect(button).toHaveAttribute('aria-selected', 'true')
    }
    await expect(tab.ready()).toBeVisible()
    await expectVisibleFocus(page, button, `${viewport.label} project ${tab.label}`)
    await expectSurface(page, `${viewport.label} project ${tab.label}`)
  }

  expect(
    await page.locator('html').getAttribute('data-project-route-skeleton-observed'),
  ).toBe('false')
  await page.evaluate(() => {
    const monitorWindow = window as typeof window & {
      projectRouteSkeletonObserver?: MutationObserver
    }
    monitorWindow.projectRouteSkeletonObserver?.disconnect()
    delete monitorWindow.projectRouteSkeletonObserver
    delete document.documentElement.dataset.projectRouteSkeletonObserved
  })

  const moreButton = page.getByRole('button', { name: /^More project sections/ })
  await moreButton.click()
  await expect(moreButton).toHaveAttribute('aria-expanded', 'false')
  await expect(
    moreButton.locator('[data-overflow-orientation="vertical"]'),
  ).toHaveCount(1)
  await expect(
    projectTabs.getByRole('tab', { name: 'Extras', exact: true }),
  ).toHaveCount(0)
}

for (const viewport of viewports) {
  test.describe(viewport.label, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } })

    for (const route of routes) {
      test(`${route.path} keeps its production shape and safety invariants`, async ({
        context,
        page,
      }, testInfo) => {
        if ('project' in route || 'create' in route) {
          testInfo.setTimeout(90_000)
        }

        const pageErrors: string[] = []
        page.on('pageerror', error => pageErrors.push(error.message))
        const externalTraffic = await blockExternalTraffic(context)
        await page.emulateMedia({ reducedMotion: 'reduce' })

        const response = await page.goto(route.path, { waitUntil: 'domcontentloaded' })
        expect(response?.status()).toBe(200)
        securityHeaders(response?.headers() ?? {})

        await page.evaluate(() => document.fonts.ready)
        await expect(page.locator('main:visible')).toHaveCount(1)
        await expect(
          page.getByRole('heading', {
            level: 1,
            name: new RegExp(route.heading, 'i'),
          }),
        ).toBeVisible()

        if ('project' in route) {
          await exerciseProjectSurfaces(page, viewport)
        } else if ('create' in route) {
          await exerciseCreateWizard(page, viewport.label)
        } else {
          const attribution = page.locator('#home-activity-panel li').filter({ hasText: 'Paid by' }).first()
          const payer = attribution.locator('a[href="/account/0x2222222222222222222222222222222222222222"]')
          const recipient = attribution.locator('a[href="/account/0x3333333333333333333333333333333333333333"]')
          await expect(attribution).toContainText(/Paid by .+, tokens to /)
          await expect(payer).toBeVisible()
          await expect(recipient).toBeVisible()
          // The home rail can clip a wrapping attribution even when the document has no overflow.
          expect(await recipient.evaluate(link => {
            const row = link.closest('li')!.getBoundingClientRect()
            const address = link.getBoundingClientRect()
            return address.left >= row.left && address.right <= row.right && address.bottom <= row.bottom
          })).toBe(true)

          // Latest and Trending can both show the same project at xl widths.
          // This assertion exercises the selected Trending feed specifically.
          const fixtureProject = page.locator('#home-trending-panel').getByRole('link', {
            name: 'Open Browser Fixture Project',
            exact: true,
          })
          // The responsive discovery layout starts on Latest (phones) or Top
          // (tablet/desktop). Select Trending when it is not concurrently
          // visible at the xl layout before asserting its fixture card.
          if (viewport.width < 1280) {
            const label = viewport.width < 640
              ? 'Project feeds'
              : 'Project rankings'
            const trendingTab = page
              .getByRole('tablist', { name: label })
              .getByRole('tab', { name: 'Trending', exact: true })
            // The production page can become actionable while React is still
            // hydrating. Retry the user interaction until its selected state
            // confirms that the client handler received it.
            await expect(async () => {
              await trendingTab.click()
              await expect(trendingTab).toHaveAttribute('aria-selected', 'true')
            }).toPass()
          }
          await expect(fixtureProject).toBeVisible()
          if (viewport.width < 640) {
            await page
              .getByRole('tablist', { name: 'Project feeds' })
              .getByRole('tab', { name: 'Latest', exact: true })
              .click()
          }
          await expect(
            page.getByText('5 token credits', { exact: false }),
          ).toBeVisible()
          await page.keyboard.press('Tab')
          await expectVisibleFocus(
            page,
            page.locator(':focus'),
            `${viewport.label} home`,
          )
          await expectSurface(page, `${viewport.label} home`)
        }

        await page.waitForTimeout(500)
        expect(pageErrors).toEqual([])
        expect(externalTraffic).toEqual({ http: [], webSockets: [] })
      })
    }
  })
}

test('the 404 page renders on its own chunks and links home', async ({ context, page }) => {
  const pageErrors: string[] = []
  page.on('pageerror', error => pageErrors.push(error.message))
  const externalTraffic = await blockExternalTraffic(context)
  const scripts: string[] = []
  page.on('request', request => {
    if (request.resourceType() === 'script') scripts.push(new URL(request.url()).pathname)
  })
  // The header's home link prefetches the home page (and its chunk) on purpose.
  await page.route('**/*', route =>
    route.request().headers()['next-router-prefetch'] ? route.abort() : route.fallback(),
  )

  await page.goto('/account/not-an-account', { waitUntil: 'networkidle' })
  await expect(
    page.getByRole('heading', { level: 1, name: /This juicebox is empty/i }),
  ).toBeVisible()
  const illustration = page.getByRole('main').locator('img[aria-hidden="true"]')
  await expect(illustration).toBeVisible()
  await expect.poll(() => illustration.evaluate(img => (img as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
  await expect(page.getByRole('contentinfo').getByRole('img', { name: 'Juicebox' })).toBeVisible()
  // The home page's own chunk rode onto every route through client modules the
  // root layout shares with it (app/page-client.tsx).
  expect(scripts.filter(path => /\/static\/chunks\/app\/page-/.test(path))).toEqual([])

  await page.unroute('**/*')
  await page.getByRole('link', { name: 'Back to home' }).click()
  await expect(page).toHaveURL('/')
  await expect(page.getByRole('heading', { level: 1, name: /Fund your thing/i })).toBeVisible()
  expect(pageErrors).toEqual([])
  expect(externalTraffic).toEqual({ http: [], webSockets: [] })
})
