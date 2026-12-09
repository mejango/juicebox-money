import { zeroAddress, zeroHash, type Address } from 'viem'
import { expect, it } from 'vitest'
import {
  DEFAULT_STORE_FLAGS,
  createSimpleProjectStage,
  type LaunchPlan,
  type SplitConfig,
  type StoreItem,
} from '@/lib/launch'
import { chainLaunchReview, launchReview } from '@/lib/launch-review'

const ALICE = '0x1111111111111111111111111111111111111111' as Address
const ETH = 10n ** 18n
const split = (percent: number, beneficiary: Address): SplitConfig => ({
  percent, beneficiary, projectId: 0n, preferAddToBalance: false, lockedUntil: 0, hook: zeroAddress,
})
const item = (discountPercent: number): StoreItem => ({
  price: 2n * ETH, supply: null, encodedIpfsUri: zeroHash, splitPercent: 500_000_000,
  splits: [split(1_000_000_000, zeroAddress)], discountPercent, reserveFrequency: 0, reserveBeneficiary: null,
  category: 0, votingUnits: 0,
  flags: { allowOwnerMint: false, transfersPausable: false, cantBeRemoved: false, allowCredits: true, ownerCanEditDiscount: true },
  perChainSupply: {},
})

/** One chain's compiled plan: routed payouts capped at `limit`, a quarter to Alice and the rest to the caller. */
function plan(limit: bigint): LaunchPlan {
  return {
    accounting: { tokens: ['eth'], custom: null }, issuanceBase: null, flavor: 'project', projectName: 'Test',
    operator: null, ticker: 'TEST', afterMode: 'cycle', approvalDeadline: 'none', approvalCustomAddress: null,
    allowAnyToken: false, owner: ALICE, chains: [1, 10], linkChains: false, bridge: 'ccip',
    stages: [{
      ...createSimpleProjectStage(), payouts: 'routed', surplusAllowanceOn: false, payoutLimitAmount: limit,
      payoutSplits: [split(250_000_000, ALICE), split(750_000_000, zeroAddress)],
    }],
    store: { name: 'Shop', symbol: 'SHOP', currency: 'eth', ...DEFAULT_STORE_FLAGS, items: [item(25), item(200)] },
  }
}
const lines = (launch: LaunchPlan, chainId: number) =>
  chainLaunchReview(launch, chainId, { items: ['Hat', 'Gift'] }).flatMap(group => [group.title, ...group.lines])

it('states each chain as it is compiled: exact amounts, every destination, effective prices', () => {
  const stated = lines(plan(4n * ETH), 1)
  expect(stated).toContain('ETH payouts: up to 4 ETH each cycle:')
  expect(stated).toContain(`  1 ETH (25%) to ${ALICE}`)
  // A zero beneficiary pays whoever sends the payouts, and reads that way.
  expect(stated).toContain('  3 ETH (75%) to Distribution caller')
  expect(stated).toContain('Item: Hat')
  expect(stated).toContain('Sells for 1.75 ETH: 2 ETH less 12.5%')
  // 100% off is free, never the list price.
  expect(stated).toContain('Free: 2 ETH less 100%')
  // A shop split has no caller to pay: its share stays with the project.
  expect(stated).toContain('  50% of the sale to No recipient, stays with the project')
  expect(stated.join('\n')).not.toMatch(/none set/i)
})

it('shares one section between chains that encode the same thing, and splits those that differ', () => {
  const same = launchReview({ 1: plan(4n * ETH), 10: plan(4n * ETH) }, [1, 10])
  expect(same.map(section => section.chainIds)).toEqual([[1, 10]])
  // A chain with its own payout amount is listed with that amount, not the shared one.
  const differ = launchReview({ 1: plan(4n * ETH), 10: plan(8n * ETH) }, [1, 10])
  expect(differ.map(section => section.chainIds)).toEqual([[1], [10]])
  expect(differ[1].groups.flatMap(group => group.lines)).toContain('ETH payouts: up to 8 ETH each cycle:')
})


it('requires a compiled plan for every reviewed destination', () => {
  expect(() => launchReview({ 1: plan(ETH) }, [1, 10])).toThrow('Optimism')
})

it('states what every shop item shares once, and per item only what differs', () => {
  const groups = chainLaunchReview(plan(ETH), 10, { items: ['Hat', 'Gift'] })
  const shared = groups.find(group => group.title === 'All 2 items')!
  const hat = groups.find(group => group.title === 'Item: Hat')!
  expect(shared.lines.length).toBeGreaterThan(0)
  expect(hat.lines.some(line => line.startsWith('Sells for') || line.startsWith('Free'))).toBe(true)
  expect(hat.lines.filter(line => shared.lines.includes(line))).toEqual([])
})

it('the audit prompt carries the summary beside the raw settings, and names a Safe the launch creates', async () => {
  const { launchReview, launchRawJson, launchAuditPrompt } = await import('@/lib/launch-review')
  const plans = { 1: plan(ETH), 10: plan(ETH) }
  const raw = launchRawJson(plans, [1, 10], { 'New Safe created by this launch': { threshold: 2, signers: [ALICE, ALICE] } })
  expect(JSON.parse(raw)['New Safe created by this launch'].threshold).toBe(2)
  expect(Object.keys(JSON.parse(raw))).toHaveLength(3)
  const prompt = launchAuditPrompt(launchReview(plans, [1, 10]), raw)
  expect(prompt).toContain('All 2 items')
  expect(prompt).toContain(raw)
})

it('the signing review lists chains with the same terms once, each fee on its own line', async () => {
  const { launchWalletContext } = await import('@/lib/launch-review')
  const rows = launchWalletContext({ 1: plan(ETH), 10: plan(ETH) }, [{ chainId: 1, fee: 100n }, { chainId: 10, fee: 100n }], 'ipfs://x')
  expect(rows.filter(row => row.label === 'Owner')).toHaveLength(1)
  expect(rows[0].lines?.filter(line => line.startsWith('Creation fee'))).toHaveLength(2)
  expect(rows[0].lines).toContain('Every chain launches with the same terms, listed once below')
  const differing = launchWalletContext({ 1: plan(ETH), 10: plan(2n * ETH) }, [{ chainId: 1, fee: 0n }, { chainId: 10, fee: 0n }], 'ipfs://x')
  expect(differing.filter(row => row.label.startsWith('Ruleset #1 on'))).toHaveLength(2)
})
