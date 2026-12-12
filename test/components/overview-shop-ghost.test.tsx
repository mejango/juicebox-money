import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { expect, it } from 'vitest'
import { OverviewShopPreviewHost, ShopCartProvider, useSettleOverviewShopPreview } from '@/components/project/ShopCartProvider'

function PayCard({ settled }: { settled: boolean }) {
  useSettleOverviewShopPreview(settled)
  return null
}

const ghosts = (renderer: ReactTestRenderer) =>
  renderer.root.findAll(node => node.props['aria-label'] === 'Loading shop').length

async function mount(hasItems: Promise<boolean>, settled: boolean) {
  let renderer!: ReactTestRenderer
  await act(async () => {
    renderer = create(
      <ShopCartProvider chainId={1}>
        <OverviewShopPreviewHost hasItems={hasItems} />
        <PayCard settled={settled} />
      </ShopCartProvider>,
    )
  })
  return renderer
}

it('holds the shop preview with ghost cards when the server says the shop has items', async () => {
  expect(ghosts(await mount(Promise.resolve(true), false))).toBe(1)
  expect(ghosts(await mount(Promise.resolve(false), false))).toBe(0)
})

it('drops the ghost cards once the pay card resolves the shop, and never brings them back', async () => {
  const renderer = await mount(Promise.resolve(true), true)
  expect(ghosts(renderer)).toBe(0)
  await act(async () => {
    renderer.update(
      <ShopCartProvider chainId={1}>
        <OverviewShopPreviewHost hasItems={Promise.resolve(true)} />
        <PayCard settled={false} />
      </ShopCartProvider>,
    )
  })
  expect(ghosts(renderer)).toBe(0)
})
