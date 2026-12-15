// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const fixture = vi.hoisted(() => ({
  holder: '0x59733c7cd78d08dab90368ad2cc09c8c81f097c0',
  token: '0xfb00e439958f02A4AfA53b21fc74d229D6D97391',
  read: vi.fn(),
  quote: vi.fn(),
  availability: vi.fn(),
  loan: vi.fn(),
}))
vi.mock('wagmi', async importOriginal => ({
  ...(await importOriginal<typeof import('wagmi')>()),
  usePublicClient: () => ({ readContract: fixture.read }),
}))
vi.mock('@/lib/authority', () => ({ clientFor: () => ({ readContract: fixture.read }) }))
vi.mock('@/lib/sucker-group', () => ({
  useLinkedDeployments: (_home: unknown, deployments: unknown) => ({ deployments, pending: false }),
}))
vi.mock('@/hooks/useWallet', () => ({ useWallet: () => ({}) }))
vi.mock('@/hooks/useViewedAccount', () => ({ useViewedAccount: () => ({ address: fixture.holder }) }))
vi.mock('@/hooks/useProjectTokenSymbol', () => ({
  useProjectTokenSymbol: () => ({ data: { symbol: 'GLAMSTERDAMNED' } }),
}))
vi.mock('@/hooks/useProjectParticipants', () => ({ useProjectParticipants: () => ({ isLoading: true }) }))
vi.mock('@/components/project/TokenPanel', () => ({ TokenPanel: () => null }))
vi.mock('@/components/project/ProjectTokenBatchFlow', () => ({ ClaimCreditsAcrossChains: () => null }))
vi.mock('@/components/project/LiquidityPositions', () => ({
  useUserLpSummary: () => ({ positions: [{}] }),
}))
vi.mock('@bananapus/nana-sdk-core/v6', async importOriginal => ({
  ...(await importOriginal<typeof import('@bananapus/nana-sdk-core/v6')>()),
  getAccountingContexts: async () => [{ token: '0x000000000000000000000000000000000000EEEe', decimals: 18, currency: 61166 }],
  getCreditBalance: async () => 0n,
  getTokenAddress: async () => fixture.token,
  resolvePaymentTerminal: async () => ({ address: fixture.token }),
  getHookAwareCashOutQuote: fixture.quote,
  getFungibleCashOutAvailability: fixture.availability,
  getBorrowableAmount: fixture.loan,
}))

import { OwnersTab } from '@/components/project/OwnersTab'

const unit = 10n ** 18n
let root: Root
let cache: QueryClient
let container: HTMLDivElement

async function mount(amount: bigint, isRevnet = false, totalFails = false) {
  fixture.read.mockImplementation(async ({ functionName }) => {
    if (functionName === 'totalBalanceOf' && totalFails) throw new Error('total unavailable')
    if (functionName === 'totalBalanceOf' || functionName === 'balanceOf') return amount
    throw new Error(functionName)
  })
  cache = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } })
  container = document.createElement('div')
  root = createRoot(container)
  await act(async () => root.render(
    <QueryClientProvider client={cache}>
      <OwnersTab chainId={8453} projectId={45} isRevnet={isRevnet} suckerGroupId={null} chains={[[8453, 45]]} />
    </QueryClientProvider>,
  ))
}

function cells() {
  return [...container.querySelectorAll('table:first-of-type tbody tr:first-child td')].slice(0, 5).map(cell => cell.textContent)
}

async function settled(assertion: () => void) {
  await vi.waitFor(async () => {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)) })
    assertion()
  })
}

beforeEach(() => {
  fixture.availability.mockReset().mockResolvedValue('use-preview')
  fixture.quote.mockReset()
  fixture.loan.mockReset()
})

afterEach(async () => {
  if (root) await act(async () => root.unmount())
  cache?.clear()
})

it('retains the Base holding and LP when its full-balance cash-out preview reverts, and retries the failed estimate', async () => {
  fixture.quote.mockRejectedValue(new Error('arithmetic overflow'))
  await mount(100n * unit)
  await settled(() => expect(cells()).toEqual(['Base', '100 GLAMSTERDAMNED0 credits | 100 ERC-20', 'Quote unavailableTry again', '—', '1 position']))
  expect(fixture.quote).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ holder: fixture.holder, cashOutCount: 100n * unit }))
  fixture.quote.mockResolvedValue({ expectedReturn: unit })
  const retry = container.querySelector<HTMLButtonElement>('button[aria-label="Try again: cash-out quote on Base"]')!
  await act(async () => retry.click())
  await settled(() => expect(cells()).toEqual(['Base', '100 GLAMSTERDAMNED0 credits | 100 ERC-20', '~1 ETH', '—', '1 position']))
  expect(fixture.loan).not.toHaveBeenCalled()
})

it('shows a verified 100% effective tax without retrying a preview or losing the holding', async () => {
  fixture.availability.mockResolvedValue('disabled-by-tax')
  await mount(100n * unit)
  await settled(() => expect(cells()).toEqual(['Base', '100 GLAMSTERDAMNED0 credits | 100 ERC-20', 'Cash outs off', '—', '1 position']))
  expect(fixture.availability).toHaveBeenCalledWith(expect.anything(), { chainId: 8453, projectId: 45n, terminal: fixture.token, holder: fixture.holder })
  expect(fixture.quote).not.toHaveBeenCalled()
})

it('skips both quote calls for a verified zero balance', async () => {
  await mount(0n, true)
  await settled(() => expect(cells()).toEqual(['Base', '0 GLAMSTERDAMNED0 ERC-20', '~0 ETH', '—', '1 position']))
  expect(fixture.quote).not.toHaveBeenCalled()
  expect(fixture.loan).not.toHaveBeenCalled()
})

it('says cash outs are off on a chain where the holder has nothing, like every other chain', async () => {
  fixture.availability.mockResolvedValue('disabled-by-tax')
  await mount(0n)
  await settled(() => expect(cells()).toEqual(['Base', '0 GLAMSTERDAMNED0 credits | 0 ERC-20', 'Cash outs off', '—', '1 position']))
  expect(fixture.quote).not.toHaveBeenCalled()
})

it('keeps the independent cash-out quote when a revnet loan read fails', async () => {
  fixture.quote.mockResolvedValue({ expectedReturn: unit })
  fixture.loan.mockRejectedValue(new Error('loan unavailable'))
  await mount(100n * unit, true)
  await settled(() => expect(cells()).toEqual(['BaseTry again', '100 GLAMSTERDAMNED100 ERC-20', '~1 ETH', 'Unavailable', '1 position']))
})

it('shows verified credits and ERC-20s when the total fails, without quoting a guessed balance', async () => {
  await mount(100n * unit, false, true)
  await settled(() => expect(cells()).toEqual(['BaseTry again', 'Unavailable0 credits | 100 ERC-20', 'Unavailable', '—', '1 position']))
  expect(fixture.quote).not.toHaveBeenCalled()
  expect(fixture.loan).not.toHaveBeenCalled()
})
