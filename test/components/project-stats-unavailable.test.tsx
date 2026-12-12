import type { TreasurySnapshot } from '@/lib/project-treasury'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ participants: { data: undefined as unknown, isLoading: false, isError: false, isFetching: false } }))
vi.mock('@/hooks/useProjectParticipants', () => ({ useProjectParticipants: () => mocks.participants }))
vi.mock('wagmi', () => ({ useConfig: () => ({}) }))
vi.mock('@tanstack/react-query', async original => ({
  ...await original<typeof import('@tanstack/react-query')>(),
  useQueryClient: () => ({}),
  useQuery: () => ({ data: undefined, isLoading: false }),
}))
import { ProjectBalance, ProjectStats } from '@/components/project/ProjectStats'

const render = () => renderToStaticMarkup(<ProjectStats balance={null} totalRaisedUsd="0" raisedByChain={[]} paymentsCount={0} suckerGroupId={null} chains={[]} isRevnet />)
describe('holder availability', () => {
  beforeEach(() => { mocks.participants = { data: undefined, isLoading: false, isError: false, isFetching: false } })

  it.each([false, true])('shows an unknown holder count instead of zero (query error=%s)', isError => {
    mocks.participants.isError = isError
    const html = render()
    expect(html).toContain('>—</span>')
    expect(html).not.toContain('0+')
    expect(html).toMatch(/—[\s\S]*owners/)
  })

  it('keeps legacy or incomplete persisted participant data unknown', () => {
    for (const data of [{ items: [] }, { totalCount: 0 }, { items: [null], totalCount: 1 }]) {
      mocks.participants.data = data
      expect(render()).toMatch(/—[\s\S]*owners/)
    }
  })

  it('shows zero only after a successful empty participant response', () => {
    mocks.participants.data = { items: [], totalCount: 0 }
    expect(render()).toMatch(/>0<\/span>[\s\S]*owners/)
  })
})

describe('server holder count', () => {
  const streamed = async (serverHolders: Promise<{ count: number; exact: boolean } | null>) => {
    const { prerender } = await import('react-dom/static')
    const { prelude } = await prerender(<ProjectStats balance={null} totalRaisedUsd="0" raisedByChain={[]} paymentsCount={0} suckerGroupId={null} chains={[[1, 4]]} isRevnet={false} serverHolders={serverHolders} />)
    return await new Response(prelude).text()
  }

  it('shows the server count while the live read loads, then the live count wins', async () => {
    mocks.participants = { data: undefined, isLoading: true, isError: false, isFetching: true }
    expect(await streamed(Promise.resolve({ count: 1, exact: true }))).toMatch(/>1<\/span>[\s\S]*holder</)
    expect(await streamed(Promise.resolve(null))).toContain("h-7 w-20")
    mocks.participants = { data: { items: [{ address: '0x1111111111111111111111111111111111111111', balance: '1' }, { address: '0x2222222222222222222222222222222222222222', balance: '1' }], totalCount: 2 }, isLoading: false, isError: false, isFetching: false }
    expect(await streamed(Promise.resolve({ count: 1, exact: true }))).toMatch(/>2<\/span>[\s\S]*holders/)
  })
})

describe('total by chain', () => {
  it('keeps a missing deployment total unknown in the header and its breakdown', () => {
    const html = renderToStaticMarkup(<ProjectStats balance={null} totalRaisedUsd={null} raisedByChain={[]} paymentsCount={0} suckerGroupId={null} chains={[]} isRevnet={false} />)
    expect(html).not.toContain('$0.00')
    expect(html).toMatch(/—[\s\S]*total</)
  })


  it('shows the accounting-token amount above the USD when the indexer knows the token', () => {
    const html = renderToStaticMarkup(
      <ProjectStats
        balance={null}
        totalRaisedUsd="1200000000000000000000"
        raisedByChain={[
          { chainId: 8453, usd: '1188740000000000000000', tokens: [{ volume: '460670000000000000', symbol: 'ETH', decimals: 18 }] },
          { chainId: 1, usd: '12180000000000000000', tokens: [] },
        ]}
        paymentsCount={0}
        suckerGroupId={null}
        chains={[]}
        isRevnet
      />,
    )
    expect(html).toContain('0.4607 ETH')
    expect(html).toContain('$1,188.74')
    expect(html).toContain('$12.18')
  })
})

describe('first rendered treasury balance', () => {
  const renderBalance = (rows: TreasurySnapshot['value']['rows'], failedChainIds: number[] = [], incompleteGroup = false) =>
    renderToStaticMarkup(<ProjectBalance chains={[[1, 13], [8453, 45]]} incompleteGroup={incompleteGroup}
      initial={{ value: { rows, failedChainIds }, updatedAt: 123 }} />)
  const eth = { chainId: 1, symbol: 'ETH', decimals: 18, balance: 10n ** 16n, usd: 15n * 10n ** 18n }
  const stable = { chainId: 8453, symbol: 'USDC', decimals: 6, balance: 2_000_000n, usd: 2n * 10n ** 18n }

  it('renders the verified multi-token total before hydration with each token in its own units', () => {
    const html = renderBalance([eth, stable])
    for (const value of ['$17.00', '0.01 ETH', '2 USDC']) expect(html).toContain(value)
    expect(renderBalance([])).toContain('$0.00')
  })

  it('withholds a total for an unread chain, incomplete membership, and wholly unpriced holdings', () => {
    expect(renderBalance([eth], [8453])).toContain('Unavailable')
    expect(renderBalance([eth], [8453])).toMatch(/—[\s\S]*balance/)
    expect(renderBalance([], [], true)).not.toContain('$0.00')
    const unpriced = { ...stable, usd: null }
    expect(renderBalance([unpriced])).toContain('2 USDC')
    expect(renderBalance([unpriced])).not.toContain('$0.00')
    expect(renderBalance([eth, unpriced])).toContain('$15.00 priced')
  })
})
