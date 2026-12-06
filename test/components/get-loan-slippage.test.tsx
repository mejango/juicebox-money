// @vitest-environment jsdom

import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { NATIVE_TOKEN } from '@bananapus/nana-sdk-core'
import { getBorrowableAmount, hasPermissions } from '@bananapus/nana-sdk-core/v6'
import type { Address } from 'viem'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const HOLDER = '0x1111111111111111111111111111111111111111' as Address
const mocks = vi.hoisted(() => ({
  run: vi.fn(),
}))

vi.mock('wagmi', async original => ({
  ...(await original<typeof import('wagmi')>()),
  usePublicClient: () => ({}),
  useReadContract: () => ({ data: 10n * 10n ** 18n }),
}))
vi.mock('@/hooks/useWallet', () => ({
  useWallet: () => ({ isConnected: true, address: HOLDER, openSignIn: vi.fn() }),
}))
vi.mock('@/hooks/useViewedAccount', () => ({
  useViewedAccount: () => ({ address: HOLDER, isViewAs: false }),
}))
vi.mock('@/providers/Providers', () => ({ wagmiConfig: {} }))
vi.mock('@/hooks/useReviewedAction', async original => ({
  ...(await original<typeof import('@/hooks/useReviewedAction')>()),
  useReviewedAction: () => ({
    phase: 'idle',
    busy: false,
    error: null,
    lastStepSent: false,
    settledStep: null,
    run: mocks.run,
    reset: vi.fn(),
    dismiss: vi.fn(),
  }),
}))
vi.mock('@tanstack/react-query', async original => ({
  ...(await original<typeof import('@tanstack/react-query')>()),
  useQuery: (options: { queryKey: unknown[] }) =>
    options.queryKey[0] === 'accountingContexts'
      ? {
          data: [{ token: NATIVE_TOKEN, decimals: 18, currency: 1 }],
          isLoading: false,
          isFetching: false,
          isError: false,
          refetch: vi.fn(),
        }
      : { data: undefined, isLoading: false, isError: false, refetch: vi.fn() },
}))
vi.mock('@bananapus/nana-sdk-core/v6', async original => ({
  ...(await original<typeof import('@bananapus/nana-sdk-core/v6')>()),
  getBorrowableAmount: vi.fn(),
  hasPermissions: vi.fn(),
}))
vi.mock('@/components/ui/TxProgress', async original => ({
  ...(await original<typeof import('@/components/ui/TxProgress')>()),
  TxProgress: ({
    rows,
    preparing,
    start,
    error,
  }: {
    rows: { label: string; value: ReactNode }[]
    preparing: boolean
    start: () => void
    error?: string | null
  }) => (
    <section data-review>
      {rows.map((row, index) => (
        <p key={index} data-label={row.label}>
          {row.value}
        </p>
      ))}
      {error ? <p data-review-error>{error}</p> : null}
      {!preparing ? <button onClick={start}>Confirm loan</button> : null}
    </section>
  ),
}))

import { GetLoanFlow } from '@/components/project/GetLoanFlow'

let host: HTMLDivElement
let root: Root

async function flush() {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 15))
  })
}

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  mocks.run.mockReset().mockResolvedValue(null)
  vi.mocked(hasPermissions).mockReset().mockResolvedValue(true)
  vi.mocked(getBorrowableAmount).mockReset()
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

describe('GetLoanFlow slippage protection', () => {
  it('refuses to submit and updates the review when borrowable capacity drops below the reviewed floor', async () => {
    vi.mocked(getBorrowableAmount)
      .mockResolvedValueOnce({ borrowableNow: 10n * 10n ** 18n } as never)
      .mockResolvedValueOnce({ borrowableNow: 5n * 10n ** 18n } as never)

    await act(async () => {
      root.render(<GetLoanFlow chainId={8453} projectId={6} collateralSymbol="REV" />)
    })
    await flush()

    const maxBtn = [...host.querySelectorAll('button')].find(btn => btn.textContent === 'Max')
    expect(maxBtn).toBeDefined()
    await act(async () => maxBtn!.click())
    await flush()

    const reviewBtn = [...host.querySelectorAll('button')].find(
      btn => btn.textContent === 'Open the loan',
    )
    expect(reviewBtn).toBeDefined()
    await act(async () => reviewBtn!.click())
    await flush()

    expect(host.querySelector('[data-review]')).not.toBeNull()
    const confirmBtn = [...host.querySelectorAll('button')].find(
      btn => btn.textContent === 'Confirm loan',
    )
    expect(confirmBtn).toBeDefined()
    await act(async () => confirmBtn!.click())
    await flush()

    expect(mocks.run).not.toHaveBeenCalled()
    expect(host.querySelector('[data-review-error]')?.textContent).toContain(
      'borrowable amount dropped',
    )
  })
})
