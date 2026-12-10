import { expect, it, vi } from 'vitest'
import { readShopItemPreview } from '@/lib/shop-item-preview.server'

const mock = vi.hoisted(() => ({ inventory: vi.fn() }))
vi.mock('@bananapus/nana-sdk-core/v6', async importOriginal => ({
  ...await importOriginal<typeof import('@bananapus/nana-sdk-core/v6')>(),
  getProjectNftInventory: mock.inventory,
}))

it('binds the item to its project collection and inclusive cursor, retaining bare IPFS artwork', async () => {
  const collection = '0x1111111111111111111111111111111111111111'
  const item = { collection, tierId: 5 }
  const tier = {
    id: 5, price: 10n ** 16n, discountPercent: 0,
    encodedIpfsUri: '0x5665b0c125d1bccccb78cc0ffc429e66ce41ed3bccebba51209d04636cadbd2c',
    resolvedUri: 'data:application/json;base64,' + Buffer.from(JSON.stringify({ name: 'Work Station' })).toString('base64'),
  }
  const shop = { hook: collection, protocol: 'jb721', pricing: { currency: 1, decimals: 18 }, tiers: [tier] }
  mock.inventory.mockResolvedValue(shop)
  const preview = await readShopItemPreview(8453, 4, true, item)
  expect(preview).toMatchObject({ name: 'Work Station', price: '0.01 ETH', logoUri: 'ipfs://QmU9uhxuqnVroHrhkzFWH768r9VEsJHJb7nFEPoLT45zwV' })
  expect(mock.inventory).toHaveBeenCalledWith(expect.anything(), { chainId: 8453, projectId: 4n, isRevnet: true, startingId: 5n, tierLimit: 1, includeResolvedUri: true })
  expect(await readShopItemPreview(8453, 4, true, { ...item, collection: '0x2222222222222222222222222222222222222222' })).toBeNull()
  expect(await readShopItemPreview(8453, 4, true, { ...item, tierId: 7 })).toBeNull()
})
