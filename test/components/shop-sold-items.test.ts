import { expect, it } from 'vitest'
import { soldItems } from '@/components/project/ShopTab'

const buy = (tierId: number, beneficiary: string) => ({ tierId, beneficiary, chainId: 1 }) as Parameters<typeof soldItems>[0][number]

it('groups sales by item, best sellers first, each with its buyers and how many they bought', () => {
  const rows = soldItems([
    buy(2, '0xA'), buy(1, '0xB'), buy(1, '0xb'), buy(1, '0xC'), buy(2, '0xD'), buy(3, '0xE'),
  ], { 1: 'Believe In Something', 2: 'Reporting For Duty', 3: 'Relax' })
  expect(rows.map(row => [row.label, row.sold, row.buyers.map(buyer => [buyer.address.toLowerCase(), buyer.count])])).toEqual([
    ['Believe In Something', 3, [['0xb', 2], ['0xc', 1]]],
    ['Reporting For Duty', 2, [['0xa', 1], ['0xd', 1]]],
    ['Relax', 1, [['0xe', 1]]],
  ])
})
