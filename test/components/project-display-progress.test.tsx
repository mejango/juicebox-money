// @vitest-environment jsdom
import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { zeroAddress } from 'viem'

const reads = vi.hoisted(() => ({
  contexts: vi.fn(),
  current: vi.fn(),
  all: vi.fn(),
  upcoming: vi.fn(),
  contract: vi.fn(),
}))
vi.mock('@bananapus/nana-sdk-core/v6', async (original) => ({
  ...(await original<typeof import('@bananapus/nana-sdk-core/v6')>()),
  getAccountingContexts: reads.contexts,
  getCurrentRuleset: reads.current,
  getAllRulesets: reads.all,
  getUpcomingRuleset: reads.upcoming,
}))
vi.mock('next/link', () => ({
  default: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}))
vi.mock('wagmi', () => ({
  useConfig: () => ({}),
  usePublicClient: () => ({ readContract: reads.contract }),
  useReadContract: () => ({ data: undefined }),
}))
vi.mock('wagmi/actions', () => ({
  getPublicClient: () => ({ readContract: reads.contract }),
}))
vi.mock('@wagmi/core', () => ({
  getPublicClient: () => ({ readContract: reads.contract }),
}))
vi.mock('@/providers/Providers', () => ({ wagmiConfig: {} }))
vi.mock('@/hooks/useViewedAccount', () => ({
  useViewedAccount: () => ({ address: undefined }),
}))
vi.mock('@/hooks/useProjectTokenSymbol', () => ({
  useProjectTokenSymbol: () => ({ data: { symbol: 'TEST' } }),
}))
vi.mock('@/components/ChainIcon', () => ({
  ChainIcon: ({ chainId }: { chainId: number }) => <span>Chain {chainId}</span>,
}))
vi.mock('@/components/project/DistributionBatchFlow', () => ({
  DistributionBatchFlow: () => <span>Distribution controls</span>,
}))
vi.mock('@/components/project/QueueRulesetFlow', () => ({
  QueueRulesetFlow: () => null,
}))
vi.mock('@/components/project/EditSplitsFlow', () => ({
  EditSplitsFlow: ({ title, showTrigger = true }: { title: string; showTrigger?: boolean }) =>
    showTrigger ? <button>Edit {title}</button> : null,
}))

import { FundsTab } from '@/components/project/FundsTab'
import { RulesetsTab } from '@/components/project/RulesetsTab'

const context = {
  token: '0x000000000000000000000000000000000000EEEe',
  currency: 1,
  decimals: 18,
}
const current = {
  ruleset: {
    id: 2,
    cycleNumber: 2,
    start: 2,
    duration: 0,
    weight: 1n,
    weightCutPercent: 0,
    approvalHook: zeroAddress,
  },
  metadata: {
    baseCurrency: 1,
    cashOutTaxRate: 0,
    reservedPercent: 0,
    dataHook: zeroAddress,
  },
}
let cache: QueryClient
let renderer: ReactTestRenderer | undefined
const flush = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10))
  })
const text = () => JSON.stringify(renderer?.toJSON())

beforeEach(() => {
  cache = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  reads.contexts.mockResolvedValue([context])
  reads.current.mockResolvedValue(current)
  reads.all.mockResolvedValue([current])
  reads.upcoming.mockResolvedValue({
    ...current,
    ruleset: { ...current.ruleset, id: 0 },
  })
  reads.contract.mockImplementation(
    async ({ functionName }: { functionName: string }) => {
      if (
        ['payoutLimitsOf', 'surplusAllowancesOf', 'splitsOf'].includes(
          functionName,
        )
      )
        return []
      if (functionName === 'balanceOf') return 10n ** 18n
      if (functionName === 'pricePerUnitOf') return 10n ** 18n
      return 0n
    },
  )
})
afterEach(async () => {
  if (renderer) await act(async () => renderer!.unmount())
  renderer = undefined
  cache.clear()
})

describe('project display request dependencies', () => {
  it('renders a ready chain while another chain is still waiting and keeps totals unknown', async () => {
    let finish!: (value: unknown) => void
    const slow = new Promise((resolve) => {
      finish = resolve
    })
    reads.contexts.mockImplementation((_client, args) =>
      args.chainId === 10 ? slow : Promise.resolve([context]),
    )
    await act(async () => {
      renderer = create(
        <QueryClientProvider client={cache}>
          <FundsTab
            chainId={1}
            projectId={1}
            chains={[
              [1, 1],
              [10, 1],
            ]}
          />
        </QueryClientProvider>,
      )
    })
    // The ready chain's reads settle in their own time under a loaded run.
    for (let attempt = 0; attempt < 100 && !text().includes('1 ETH'); attempt++) await flush()
    expect(text()).toContain('1 ETH')
    expect(text()).toContain('Loading…')
    expect(text()).toContain('Verified balance so far')
    expect(text()).toContain('Distribution controls')
    expect(text()).toContain('—')
    // The home contexts used by descriptors and snapshot are fetched once.
    expect(
      reads.contexts.mock.calls.filter(([, args]) => args.chainId === 1),
    ).toHaveLength(1)
    await act(async () => finish([context]))
    await flush()
    expect(text()).not.toContain('Loading…')
    expect(text()).not.toContain('Verified balance so far')
  })

  it.each([0, 2500])('offers reserved recipient editing only at a positive reserved rate, even with empty splits (%i)', async reservedPercent => {
    const entry = { ...current, metadata: { ...current.metadata, reservedPercent } }
    reads.current.mockResolvedValue(entry)
    reads.all.mockResolvedValue([entry])
    await act(async () => {
      renderer = create(<QueryClientProvider client={cache}><RulesetsTab chainId={1} projectId={13} chains={[[1, 13]]} /></QueryClientProvider>)
    })
    await vi.waitFor(async () => { await flush(); expect(text()).toContain('Recipients') })
    const edit = renderer!.root.findAllByType('button').filter(button => button.children.includes('reserved recipients'))
    expect(edit).toHaveLength(reservedPercent ? 1 : 0)
  })

  it('places the payout edit action below the entire recipient list', async () => {
    reads.contract.mockImplementation(async ({ functionName }) => {
      if (functionName === 'payoutLimitsOf') return [{ amount: 1n, currency: 1 }]
      if (functionName === 'splitsOf') return [300_000_000, 700_000_000].map(percent => ({
        percent, projectId: 0n, beneficiary: zeroAddress, hook: zeroAddress, lockedUntil: 0, preferAddToBalance: false,
      }))
      return []
    })
    await act(async () => {
      renderer = create(<QueryClientProvider client={cache}><RulesetsTab chainId={1} projectId={13} chains={[[1, 13]]} /></QueryClientProvider>)
    })
    await vi.waitFor(async () => { await flush(); expect(text()).toContain('ETH payout splits') })
    const editor = renderer!.root.findAllByType('button').find(button => button.children.includes('ETH payout splits'))!
    const group = editor.parent!.parent!
    expect(group.props.className).toContain('mt-3')
    const section = group.parent!
    expect(section.children.at(-1)).toBe(group)
    expect(section.findByType('dl').findAllByType('dt')).toHaveLength(2)
  })

  it('explains the SOS shop from its selected ruleset and links to the actual contracts', async () => {
    const wrapper = '0xB853758A70a6b4216c09f1d071eA2344AbA0a34f'
    const shop = '0x62d31E021649E0Bd229df1699a6a7058E0cFb705'
    const extra = '0x1111111111111111111111111111111111111111'
    const metadata = { ...current.metadata, dataHook: wrapper, useDataHookForPay: true, useDataHookForCashOut: true, scopeCashOutsToLocalBalances: false }
    reads.current.mockResolvedValue({ ...current, metadata })
    reads.upcoming.mockResolvedValue({ ruleset: { ...current.ruleset, id: 3, start: 3 }, metadata })
    reads.contract.mockImplementation(async ({functionName, args}) => {
      if (functionName === 'tiered721HookOf') return [shop, args[1] === 3n]
      if (functionName === 'extraDataHookOf') return { dataHook: args[1] === 3n ? extra : zeroAddress, useDataHookForPay: true, useDataHookForCashOut: true }
      return []
    })
    await act(async () => {
      renderer = create(<QueryClientProvider client={cache}><RulesetsTab chainId={1} projectId={13} chains={[[1, 13]]} /></QueryClientProvider>)
    })
    for (let i = 0; i < 50 && !text().includes('NFT shop'); i++) await flush()
    expect(text()).toContain('Juicebox omnichain deployer')
    expect(text()).toContain('can issue items on payments.')
    expect(text()).toContain('Cash outs include supply and surplus from linked chains.')
    for (const address of [wrapper, shop]) expect(renderer!.root.findByProps({ href: `https://etherscan.io/address/${address}` }).type).toBe('a')
    expect(text()).not.toContain('Unrecognized data hook')
    await act(async () => renderer!.root.findByProps({ 'aria-label': 'Later ruleset' }).props.onClick())
    for (let i = 0; i < 50 && !text().includes('Unrecognized data hook'); i++) await flush()
    expect(text()).toContain('can issue items on payments and redeem them on cash outs.')
    expect(text()).not.toContain('Cash outs include supply and surplus from linked chains.')
    const extraLine = renderer!.root.findAllByType('span').find(span => span.children.includes('payments') && span.findAllByProps({ href: `https://etherscan.io/address/${extra}` }).length > 0)
    expect(extraLine).toBeDefined()
    expect(reads.contract.mock.calls.filter(([call]) => call.functionName === 'tiered721HookOf').map(([call]) => call.args)).toEqual([[13n, 2n],[13n, 3n]])
  })

  it('renders the current rules before slow history and keeps the selected rule stable as history arrives', async () => {
    let finish!: (value: unknown) => void
    reads.all.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    reads.upcoming.mockResolvedValue({
      ...current,
      ruleset: { ...current.ruleset, id: 3, cycleNumber: 3, start: 3 },
    })
    await act(async () => {
      renderer = create(
        <QueryClientProvider client={cache}>
          <RulesetsTab chainId={1} projectId={1} chains={[[1, 1]]} />
        </QueryClientProvider>,
      )
    })
    await flush()
    expect(text()).toContain('Current')
    expect(text()).toContain('Loading past and upcoming rules')
    const later = renderer!.root.findByProps({ 'aria-label': 'Later ruleset' })
    await act(async () => later.props.onClick())
    expect(text()).toContain('Upcoming')
    await act(async () =>
      finish([
        {
          ...current,
          ruleset: { ...current.ruleset, id: 1, cycleNumber: 1, start: 1 },
        },
        current,
      ]),
    )
    await flush()
    const heading = renderer!.root.findByType('h2')
    expect(heading.findByType('span').children).toContain('Upcoming')
    expect(text()).not.toContain('Loading past and upcoming rules')
  })
})
