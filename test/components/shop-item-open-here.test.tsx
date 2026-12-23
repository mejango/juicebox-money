// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { NftCartLine } from '@/components/project/NftCartLine'
import { PurchasedItemArtwork } from '@/components/project/PurchasedItemArtwork'
import { ProjectTabs } from '@/components/project/Tabs'

const ITEM = `item=7&collection=0x${'ab'.repeat(20)}`
const HREF = `/eth:1?${ITEM}#shop`
let host: HTMLDivElement
let root: Root | undefined

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

async function page(url: string) {
  history.replaceState(null, '', url)
  window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as never
  await act(async () => {
    root = createRoot(host)
    root.render(
      <ProjectTabs
        tabs={[{ label: 'Overview', content: <p>overview</p> }, { label: 'Shop', content: <p>shop</p> }]}
        sidebar={<NftCartLine tierId={7} name="Poster" href={HREF} quantity={1} onAdd={() => {}} onRemove={() => {}} />}
        activity={<PurchasedItemArtwork compact items={[{ tierId: 7, name: 'Print', quantity: 1, href: HREF }]} />}
        itemPath="/eth:1"
      />,
    )
  })
}

const selected = () => host.querySelector('[role="tab"][aria-selected="true"]')?.textContent
const panel = (text: string) => [...host.querySelectorAll('p')].find(node => node.textContent === text)

beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
})
afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  host.remove()
})

describe('opening a shop item from the pay card or the feed', () => {
  it.each([
    ['the pay card picture', () => host.querySelector<HTMLAnchorElement>('a[aria-label="View Poster"]')!],
    ['the pay card name', () => [...host.querySelectorAll<HTMLAnchorElement>('a')].find(link => link.textContent === 'Poster')!],
    ['the feed picture', () => host.querySelector<HTMLAnchorElement>('[aria-label="Items received"] a')!],
  ])('%s opens the item over the tab the visitor is on, with the shop mounted hidden', async (_name, link) => {
    await page('/eth:1')
    expect(panel('shop')).toBeUndefined()
    await act(async () => link().click())

    expect(location.search).toBe(`?${ITEM}`)
    expect(location.hash).toBe('')
    expect(selected()).toBe('Overview')
    expect(panel('shop')!.closest('[hidden]')).not.toBeNull()
  })

  it('keeps the tab named in the address', async () => {
    await page('/eth:1#overview')
    await act(async () => host.querySelector<HTMLAnchorElement>('a[aria-label="View Poster"]')!.click())
    expect(location.hash).toBe('#overview')
    expect(selected()).toBe('Overview')
  })

  it('lands an item link without a tab on the shop', async () => {
    await page(`/eth:1?${ITEM}`)
    expect(location.hash).toBe('#shop')
    expect(selected()).toBe('Shop')
  })

  it('leaves a feed picture from another deployment to navigate', async () => {
    await act(async () => {
      root = createRoot(host)
      root.render(<ProjectTabs tabs={[{ label: 'Overview', content: <p>overview</p> }]} sidebar={null}
        itemPath="/base:9"
        activity={<PurchasedItemArtwork compact items={[{ tierId: 7, name: 'Print', quantity: 1, href: HREF }]} />} />)
    })
    history.replaceState(null, '', '/eth:1')
    await act(async () => host.querySelector<HTMLAnchorElement>('[aria-label="Items received"] a')!.click())
    expect(location.search).toBe('')
  })

  it('leaves the links to navigate away from a project page', async () => {
    await act(async () => {
      root = createRoot(host)
      root.render(<PurchasedItemArtwork compact items={[{ tierId: 7, name: 'Print', quantity: 1, href: HREF }]} />)
    })
    history.replaceState(null, '', '/')
    await act(async () => host.querySelector('a')!.click())
    expect(location.search).toBe('')
  })
})
