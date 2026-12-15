import { createElement, type ReactNode } from 'react'
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer'
import { zeroAddress, type Address } from 'viem'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  address: '0x1111111111111111111111111111111111111111' as Address | undefined,
  connected: true,
  openSignIn: vi.fn(),
  send: vi.fn(),
  reset: vi.fn(),
  readAutoAllocation: vi.fn(),
  runProjectBatch: vi.fn(),
  reverifyAutoIssue: vi.fn(),
  prepareCashOut: vi.fn(),
  clientAvailable: true,
  publicClient: { readContract: vi.fn() },
  refetchBalance: vi.fn(),
  balance: 5n * 10n ** 18n as bigint | undefined,
  directSell: false,
  cashOutOff: false,
  failedSetup: '' as string,
  retrySetup: vi.fn(),
  txPhase: 'idle',
  txBusy: false,
  txLastStepSent: false,
  txHash: null as string | null,
  txError: null as Error | null,
  buildProjectDraftExport: vi.fn(),
  tokenSymbol: { address: '0x3333333333333333333333333333333333333333', symbol: 'JBT' } as { address: string; symbol: string } | undefined,
}))

vi.mock('next/link', () => ({
  default: ({ href, children, ...props }: Record<string, unknown>) =>
    createElement('a', { href, ...props }, children as never),
}))
vi.mock('@/components/ui/ModalShell', () => ({
  ModalShell: ({ children }: { children: ReactNode }) =>
    createElement('div', null, children),
  ModalDialog: ({ children }: { children: ReactNode }) =>
    createElement('div', null, children),
  ModalCloseButton: (props: Record<string, unknown>) =>
    createElement('button', props),
  useEnclosingModalCard: () => null,
  useHoldEnclosingModal: () => {},
}))
vi.mock('@/providers/Providers', async () => {
  const chains = await import('viem/chains')
  return { wagmiConfig: {}, SUPPORTED_CHAINS: [chains.mainnet, chains.optimism, chains.base, chains.arbitrum,
    chains.sepolia, chains.optimismSepolia, chains.baseSepolia, chains.arbitrumSepolia] }
})
vi.mock('wagmi', () => ({
  usePublicClient: () =>
    mocks.clientAvailable ? mocks.publicClient : undefined,
  useReadContract: () => ({
    data: mocks.balance,
    refetch: mocks.refetchBalance,
  }),
}))
vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: vi.fn().mockResolvedValue(undefined) }),
  useQuery: ({ queryKey }: { queryKey: readonly unknown[] }) => {
    switch (queryKey[0]) {
      case 'projectTokenSymbol':
        return {
          data: mocks.tokenSymbol,
          isFetching: false,
          isError: false,
        }
      case 'cashOutContext':
        if (mocks.failedSetup === 'context') return { isError: true, refetch: mocks.retrySetup }
        return {
          data: {
            token: '0x4444444444444444444444444444444444444444',
            decimals: 6,
            currency: 2,
          },
        }
      case 'cashOutTerminal':
        if (mocks.failedSetup === 'terminal') return { isError: true, refetch: mocks.retrySetup }
        return {
          data: {
            address: '0x5555555555555555555555555555555555555555',
            isRouter: false,
          },
        }
      case 'cashOutAvailability': {
        const data = mocks.cashOutOff ? 'disabled-by-tax' : 'use-preview'
        return { data, refetch: async () => ({ data, isError: false }) }
      }
      case 'cashOutQuote': {
        const data = {
          route: 'treasury',
          expectedReturn: 9_750n,
          minimumReturn: 9_652n,
          terminalMinimum: 9_652n,
          metadata: '0x',
          treasuryGross: 10_000n,
          treasuryProtocolFee: 250n,
          treasuryNet: 9_750n,
          buyback: null,
        }
        return { data, isFetching: false, isError: false, refetch: vi.fn(async () => ({ data, isError: false })) }
      }
      case 'cashOutReceiveSymbol':
        return { data: 'USDC' }
      case 'accountingContexts':
        return { data: [{ token: '0x4444444444444444444444444444444444444444', decimals: 6, currency: 1 }] }
      case 'cashOutMarket':
        return {
          data: mocks.directSell
            ? {
                status: 'pool',
                poolId: '0x' + 'ab'.repeat(32),
                key: {
                  currency0: '0x3333333333333333333333333333333333333333',
                  currency1: '0x4444444444444444444444444444444444444444',
                  fee: 10_000,
                  tickSpacing: 200,
                  hooks: '0x6666666666666666666666666666666666666666',
                },
                sqrtP: 1n << 96n,
              }
            : { status: 'none' },
        }
      case 'claimedCashOutBalance':
        return { data: mocks.directSell ? 5n * 10n ** 18n : 0n }
      case 'directCashOutSell':
        // Well above the treasury's 9,750 so the pool wins even after slippage.
        return { data: mocks.directSell ? 30_000n : undefined, isFetching: false }
      case 'cashOutTokenAllowance':
        return { data: 0n, refetch: vi.fn(async () => ({ data: 0n })) }
      case 'cashOutPermit2Allowance':
        return { data: [0n, 0n, 0n], refetch: vi.fn(async () => ({ data: [0n, 0n, 0n] })) }
      default:
        return { data: undefined, isFetching: false, isError: false }
    }
  },
}))
vi.mock('@/hooks/useWallet', () => ({
  useWallet: () => ({
    isConnected: mocks.connected,
    address: mocks.address,
    openSignIn: mocks.openSignIn,
  }),
}))
vi.mock('@/lib/payer-relayr', async importOriginal => {
  const original = await importOriginal<typeof import('@/lib/payer-relayr')>()
  return { ...original, loadPayerDeployment: () => null,
    runPayerDeployments: async (review: import('@/lib/payer-relayr').PayerDeploymentSession) => {
      mocks.send(original.payerDeploymentRequest(review.calls[0]))
      return review
    },
  }
})
vi.mock('@/hooks/useReviewedAction', async () => {
  return {
    ...(await import('@/lib/reviewed-call')),
    useReviewedAction: () => ({
        phase: mocks.txPhase,
        busy: mocks.txBusy,
        hash: mocks.txHash,
        lastStepSent: mocks.txLastStepSent,
        receipt: null,
        error: mocks.txError,
        isSafe: false,
        // Each step's call as its builder made it, with the run's other options beside it; told as sent.
        run: async (action: import('@/hooks/useReviewedAction').ReviewedRun) => {
          const hashes: `0x${string}`[] = []
          for (const [step, call] of action.calls.entries()) {
            const { chainId, to, abi, functionName, args, value, intent, legacy, simulationBlockNumber } = call
            const hash = await mocks.send({ chainId, address: to, abi, functionName, args, value }, { ...action, intent, legacy, simulationBlockNumber })
            if (!hash) return null
            hashes.push(hash)
            await action.onSubmitted?.(call, step, hash, { safe: false, adopted: false })
            mocks.txLastStepSent = step === action.calls.length - 1
          }
          return { status: 'done' as const, hashes, receipts: [] }
        },
        reset: mocks.reset,
      }),
    txPhaseLabel: (
      phase: string,
      labels: Record<string, string> = {},
    ) => labels[phase] ?? phase,
  }
})
vi.mock('@/lib/ens', async importOriginal => {
  const original = await importOriginal<typeof import('@/lib/ens')>()
  return {
    ...original,
    lookupEnsAddress: vi.fn(),
    lookupEnsName: vi.fn(),
  }
})
vi.mock('@/lib/project-draft-export', () => ({
  buildProjectDraftExport: mocks.buildProjectDraftExport,
}))
vi.mock('@/lib/project-batch', () => ({
  projectBatchScope: (action: string, chain: number, project: number) => `${action}:${chain}:${project}`,
  loadProjectBatch: () => null,
  projectBatchStartOver: () => null, startOverProjectBatch: vi.fn(),
  runProjectBatch: mocks.runProjectBatch,
}))
vi.mock('@/lib/project-token-batch', () => ({
  readAutoIssueAllocationCall: mocks.readAutoAllocation,
  readAutoIssueCalls: vi.fn(), readClaimCalls: vi.fn(),
  reverifyAutoIssueCall: mocks.reverifyAutoIssue, reverifyClaimCall: vi.fn(),
}))
vi.mock('@bananapus/nana-sdk-core/v6', async importOriginal => {
  const original = await importOriginal<
    typeof import('@bananapus/nana-sdk-core/v6')
  >()
  return {
    ...original,
    prepareHookAwareCashOut: mocks.prepareCashOut,
    // The pool still beats the treasury when the sale is built.
    quoteUniswapV4ExactInputSingle: vi.fn(async () => 30_000n),
  }
})

import { jbMultiTerminalAbi } from '@bananapus/nana-sdk-core'
import { ExtrasTab } from '@/components/project/ExtrasTab'
import { DistributeFlow } from '@/components/project/AutoIssuanceSection'
import { BurnTokensFlow } from '@/components/project/BurnTokensFlow'
import { CashOutPanel } from '@/components/project/CashOutFlow'
import { GetLoanFlow } from '@/components/project/GetLoanFlow'
import { clearViewAs, setViewAs } from '@/lib/viewAs'
import { parseDraft } from '@/lib/draft'
import { approvalIntent, cashOutIntent } from '@bananapus/nana-sdk-core/review'
import { legacyCashOutKeys } from '@/lib/legacy-intents'

const ALICE = '0x1111111111111111111111111111111111111111' as Address
const AUTO_ISSUE_CALL = {
  id: 'auto:1:42:3:alice', chainId: 1, projectId: 42, authority: ALICE,
  target: '0x2222222222222222222222222222222222222222', data: '0x1234',
  label: 'Auto-issue stage 3 allocation',
  context: { kind: 'auto-issuance', amount: '10', stageId: '3', beneficiary: ALICE,
    token: '0x3333333333333333333333333333333333333333', symbol: 'JBT' },
}

function renderedText(instance: ReactTestInstance): string {
  return instance.children
    .map(child =>
      typeof child === 'string'
        ? child
        : typeof child === 'number'
          ? String(child)
          : renderedText(child),
    )
    .join('')
}

function buttonWith(renderer: TestRenderer.ReactTestRenderer, text: string) {
  return renderer.root
    .findAllByType('button')
    .find(button => renderedText(button).includes(text))!
}

function stubDraftDownload() {
  const anchor = {
    href: '',
    download: '',
    click: vi.fn(),
  }
  const confirm = vi.fn(() => true)
  vi.stubGlobal('document', {
    createElement: vi.fn(() => anchor),
  })
  vi.stubGlobal('window', { confirm })
  const createObjectURL = vi
    .spyOn(URL, 'createObjectURL')
    .mockReturnValue('blob:project-draft')
  const revokeObjectURL = vi
    .spyOn(URL, 'revokeObjectURL')
    .mockImplementation(() => undefined)
  return { anchor, confirm, createObjectURL, revokeObjectURL }
}

beforeEach(() => {
  mocks.address = ALICE
  mocks.clientAvailable = true
  mocks.connected = true
  mocks.balance = 5n * 10n ** 18n
  mocks.failedSetup = ''
  mocks.cashOutOff = false
  mocks.directSell = false
  mocks.txPhase = 'idle'
  mocks.txLastStepSent = false
  mocks.txBusy = false
  mocks.txHash = null
  mocks.txError = null
  mocks.tokenSymbol = { address: '0x3333333333333333333333333333333333333333', symbol: 'JBT' }
  mocks.readAutoAllocation.mockResolvedValue(AUTO_ISSUE_CALL)
  mocks.runProjectBatch.mockImplementation(async ({ calls }) => ({ id: 'auto-batch', calls, status: 'complete' }))
  mocks.prepareCashOut.mockResolvedValue({
    route: {
      route: 'treasury',
      expectedReturn: 9_750n,
      minimumReturn: 9_652n,
      terminalMinimum: 9_652n,
      metadata: '0x',
      treasuryGross: 10_000n,
      treasuryProtocolFee: 250n,
      treasuryNet: 9_750n,
      buyback: null,
    },
    transaction: {
      chainId: 1,
      address: '0x5555555555555555555555555555555555555555',
      abi: jbMultiTerminalAbi,
      functionName: 'cashOutTokensOf',
      args: [
        ALICE,
        42n,
        2n * 10n ** 18n,
        '0x4444444444444444444444444444444444444444',
        9_652n,
        ALICE,
        '0x',
      ],
    },
  })
  mocks.send.mockResolvedValue('0xhash')
  mocks.buildProjectDraftExport.mockReset()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('project draft export', () => {
  const extrasProps = {
    chainId: 1 as const,
    projectId: 42,
    isRevnet: false,
    profile: {
      name: 'Test project',
      ticker: 'TEST',
      tagline: '',
      description: '',
    },
    chains: [
      [1, 42],
      [10, 84],
    ] as [number, number][],
    authorities: [
      [1, ALICE],
      [10, null],
    ] as [number, string | null][],
  }

  it('downloads a verified draft with the available chain authority', async () => {
    const download = stubDraftDownload()
    mocks.buildProjectDraftExport.mockResolvedValue({
      draft: parseDraft(JSON.stringify({ name: 'Test project', chains: [1, 10], stages: [{}] })),
      warnings: [],
    })
    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => {
      renderer = TestRenderer.create(createElement(ExtrasTab, extrasProps))
    })

    await act(async () => buttonWith(renderer, 'Export .jb').props.onClick())

    expect(mocks.buildProjectDraftExport).toHaveBeenCalledWith({
      client: mocks.publicClient,
      chainId: 1,
      projectId: 42,
      isRevnet: false,
      profile: extrasProps.profile,
      chains: [1, 10],
      authorityByChain: { 1: ALICE },
    })
    // The file mapper loads on demand, so the download lands a moment after the click.
    await act(async () => { await vi.waitFor(() => expect(download.createObjectURL).toHaveBeenCalled()) })
    expect(download.confirm).not.toHaveBeenCalled()
    expect(download.createObjectURL).toHaveBeenCalledWith(expect.any(Blob))
    expect(download.anchor.download).toBe('test-project.jb')
    expect(download.anchor.click).toHaveBeenCalledTimes(1)
    expect(download.revokeObjectURL).toHaveBeenCalledWith('blob:project-draft')
    expect(renderedText(renderer.root)).toContain('Exported .jb')
  })

  it('honors cancellation when reconstructing the draft produces warnings', async () => {
    const download = stubDraftDownload()
    mocks.buildProjectDraftExport.mockResolvedValue({
      draft: parseDraft(JSON.stringify({ name: 'Test project', chains: [1, 10], stages: [{}] })),
      warnings: ['Review the reconstructed rules.'],
    })
    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => {
      renderer = TestRenderer.create(createElement(ExtrasTab, extrasProps))
    })

    await act(async () => buttonWith(renderer, 'Export .jb').props.onClick())

    // The warnings and the question show inline; nothing downloads until it is answered.
    expect(download.confirm).not.toHaveBeenCalled()
    expect(renderedText(renderer.root)).toContain('Review the reconstructed rules.')
    expect(renderedText(renderer.root)).toContain('Export this editable .jb anyway?')
    expect(download.createObjectURL).not.toHaveBeenCalled()

    await act(async () => buttonWith(renderer, 'Cancel').props.onClick())
    expect(download.createObjectURL).not.toHaveBeenCalled()
    expect(download.anchor.click).not.toHaveBeenCalled()
    expect(renderedText(renderer.root)).toContain('Cancelled')

    await act(async () => buttonWith(renderer, 'Export .jb').props.onClick())
    await act(async () => buttonWith(renderer, 'Export anyway').props.onClick())
    // The file mapper loads on demand, so the download lands a moment after the click.
    await act(async () => { await vi.waitFor(() => expect(download.createObjectURL).toHaveBeenCalled()) })
    expect(download.anchor.click).toHaveBeenCalledTimes(1)
    expect(renderedText(renderer.root)).toContain('Exported .jb')
  })

  it('shows a verified reconstruction error without creating a download', async () => {
    const download = stubDraftDownload()
    mocks.buildProjectDraftExport.mockRejectedValue(
      new Error('No live ruleset could be verified.'),
    )
    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => {
      renderer = TestRenderer.create(createElement(ExtrasTab, extrasProps))
    })

    await act(async () => buttonWith(renderer, 'Export .jb').props.onClick())

    expect(download.createObjectURL).not.toHaveBeenCalled()
    expect(download.anchor.click).not.toHaveBeenCalled()
    expect(renderedText(renderer.root)).toContain(
      'No live ruleset could be verified.',
    )
  })

  it('keeps export disabled when no public client is available', async () => {
    mocks.clientAvailable = false
    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => {
      renderer = TestRenderer.create(createElement(ExtrasTab, extrasProps))
    })

    const exportButton = buttonWith(renderer, 'Export .jb')
    expect(exportButton.props.disabled).toBe(true)
    await act(async () => exportButton.props.onClick())
    expect(mocks.buildProjectDraftExport).not.toHaveBeenCalled()
  })
})

describe('project payer write flow', () => {
  const extrasProps = {
    chainId: 1 as const,
    projectId: 42,
    isRevnet: false,
    profile: {
      name: 'Test project',
      ticker: 'TEST',
      tagline: '',
      description: '',
    },
    chains: [[1, 42] as [number, number]],
    authorities: [[1, ALICE] as [number, string]],
  }

  it('freezes the edited payer settings at review and sends that exact request', async () => {
    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => {
      renderer = TestRenderer.create(
        createElement(ExtrasTab, {
          ...extrasProps,
          chains: [[1, 42], [10, 84]],
        }),
      )
    })
    await act(async () =>
      buttonWith(renderer, 'Create payer address').props.onClick(),
    )

    // The memo field sits behind the first checkbox; "Let me edit this later" is the second.
    const checkbox = (index: number) =>
      renderer.root.findAllByType('input').filter(input => input.props.type === 'checkbox')[index]
    await act(async () => {
      buttonWith(renderer, 'Add to balance').props.onClick()
      checkbox(0).props.onChange({ target: { checked: true } })
    })
    await act(async () => {
      renderer.root
        .findAllByType('input')
        .find(input => input.props['aria-label'] === 'Memo')!
        .props.onChange({ target: { value: ' treasury top-up ' } })
      checkbox(1).props.onChange({ target: { checked: true } })
    })
    await act(async () => buttonWith(renderer, 'Deploy payer address').props.onClick())

    expect(mocks.send).toHaveBeenCalledTimes(1)
    expect(mocks.send.mock.calls[0][0]).toMatchObject({
      chainId: 1,
      functionName: 'deployProjectPayer',
      args: [42n, zeroAddress, 'treasury top-up', '0x', true, ALICE],
    })
  })

  it('opens sign-in without constructing or sending a write when disconnected', async () => {
    mocks.connected = false
    mocks.address = undefined
    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => {
      renderer = TestRenderer.create(createElement(ExtrasTab, extrasProps))
    })
    await act(async () =>
      buttonWith(renderer, 'Create payer address').props.onClick(),
    )

    await act(async () =>
      buttonWith(renderer, 'Sign in to continue').props.onClick(),
    )

    expect(mocks.openSignIn).toHaveBeenCalledTimes(1)
    expect(mocks.send).not.toHaveBeenCalled()
  })

  it('closes the review and sends nothing more once the connected account changes', async () => {
    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => {
      renderer = TestRenderer.create(createElement(ExtrasTab, extrasProps))
    })
    await act(async () =>
      buttonWith(renderer, 'Create payer address').props.onClick(),
    )
    await act(async () => buttonWith(renderer, 'Deploy payer address').props.onClick())

    mocks.address = '0x3333333333333333333333333333333333333333'
    await act(async () =>
      renderer.update(createElement(ExtrasTab, extrasProps)),
    )

    // Only the deploy the first account reviewed went out.
    expect(mocks.send).toHaveBeenCalledTimes(1)
    expect(renderedText(renderer.root)).not.toContain('Confirm deploy')
  })
})

describe('auto-issuance write flow', () => {
  const props = {
    home: [1, 42] as const,
    chainId: 1 as const,
    projectId: 42,
    stageId: '3',
    beneficiary: ALICE,
    onDone: vi.fn(),
  }

  it('wallet-action:auto-issue-tokens prepares the live allocation and submits it through the shared project alias', async () => {
    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => {
      renderer = TestRenderer.create(createElement(DistributeFlow, props))
    })
    await act(async () => buttonWith(renderer, 'Distribute').props.onClick())

    expect(mocks.readAutoAllocation).toHaveBeenCalledWith(1, 42, '3', ALICE, ALICE)
    expect(mocks.send).not.toHaveBeenCalled()
    expect(mocks.runProjectBatch).toHaveBeenCalledWith(expect.objectContaining({
      scope: 'auto-issuance:1:42', action: 'auto-issuance', account: ALICE,
      calls: [AUTO_ISSUE_CALL], reverify: mocks.reverifyAutoIssue,
    }))
  })

  it('fails closed when the latest on-chain allocation is already empty', async () => {
    mocks.readAutoAllocation.mockRejectedValueOnce(new Error('Nothing left to distribute for this stage.'))
    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => {
      renderer = TestRenderer.create(createElement(DistributeFlow, props))
    })
    await act(async () => buttonWith(renderer, 'Distribute').props.onClick())

    expect(mocks.send).not.toHaveBeenCalled()
    expect(mocks.runProjectBatch).not.toHaveBeenCalled()
    expect(renderedText(renderer.root)).not.toContain('Confirm distribution')
    expect(renderedText(renderer.root)).toMatch(/nothing left to distribute/i)
  })

  it('requests sign-in before any authoritative read when disconnected', async () => {
    mocks.connected = false
    mocks.address = undefined
    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => {
      renderer = TestRenderer.create(createElement(DistributeFlow, props))
    })
    await act(async () => buttonWith(renderer, 'Distribute').props.onClick())

    expect(mocks.openSignIn).toHaveBeenCalledTimes(1)
    expect(mocks.readAutoAllocation).not.toHaveBeenCalled()
    expect(mocks.send).not.toHaveBeenCalled()
  })

  it('fails closed when the live chain read is unavailable', async () => {
    mocks.readAutoAllocation.mockRejectedValueOnce(new Error('The chain could not be read.'))
    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => {
      renderer = TestRenderer.create(createElement(DistributeFlow, props))
    })
    await act(async () => buttonWith(renderer, 'Distribute').props.onClick())

    expect(mocks.send).not.toHaveBeenCalled()
    expect(mocks.runProjectBatch).not.toHaveBeenCalled()
    expect(renderedText(renderer.root)).toContain('chain could not be read')
  })
})

describe('cash out write flow', () => {
  it.each(['context', 'terminal'])('retries a failed %s lookup without preparing a spend', async failed => {
    mocks.failedSetup = failed
    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => { renderer = TestRenderer.create(createElement(CashOutPanel, { chainId: 1, projectId: 42 })) })
    expect(renderedText(renderer.root)).toContain('Quote unavailable')
    await act(async () => buttonWith(renderer, 'Try again').props.onClick())
    expect(mocks.retrySetup).toHaveBeenCalledOnce()
    expect(mocks.send).not.toHaveBeenCalled()
  })

  it('explains full-tax cash outs before entering an amount and cannot prepare a treasury transaction', async () => {
    mocks.cashOutOff = true
    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => { renderer = TestRenderer.create(createElement(CashOutPanel, { chainId: 1, projectId: 42 })) })
    expect(renderedText(renderer.root)).toContain('The current cash-out tax is 100%')
    expect(renderer.root.findAllByType('button')).toHaveLength(0)
    expect(mocks.prepareCashOut).not.toHaveBeenCalled()
    expect(mocks.send).not.toHaveBeenCalled()
  })

  it('can review an independently quoted pool sale when treasury cash outs are off', async () => {
    mocks.cashOutOff = true
    mocks.directSell = true
    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => { renderer = TestRenderer.create(createElement(CashOutPanel, { chainId: 1, projectId: 42 })) })
    await act(async () => buttonWith(renderer, 'Max').props.onClick())
    const sell = buttonWith(renderer, 'Sell 5 JBT on the pool')
    expect(sell.props.disabled).toBe(false)
    await act(async () => sell.props.onClick())
    expect(renderedText(renderer.root)).toContain('Confirm pool sale')
    expect(mocks.prepareCashOut).not.toHaveBeenCalled()
    expect(mocks.send.mock.calls[0][0].functionName).toBe('approve')
  })

  it('wallet-action:cash-out-project-tokens debounces the amount and sends the exact freshly rendered quote floor', async () => {
    vi.useFakeTimers()
    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => {
      renderer = TestRenderer.create(
        createElement(CashOutPanel, {
          chainId: 1,
          projectId: 42,
          projectName: 'Safe Project',
        }),
      )
    })
    const amount = renderer.root
      .findAllByType('input')
      .find(input => String(input.props['aria-label']).startsWith('Amount of'))!

    await act(async () => {
      amount.props.onChange({ target: { value: '2' } })
    })
    await act(async () => {
      vi.advanceTimersByTime(400)
    })
    await act(async () => buttonWith(renderer, 'Cash out 2 JBT').props.onClick())
    expect(renderedText(renderer.root)).toContain('Confirm cash out')

    expect(mocks.send).toHaveBeenCalledTimes(1)
    expect(mocks.send.mock.calls[0][0]).toMatchObject({
      chainId: 1,
      address: '0x5555555555555555555555555555555555555555',
      functionName: 'cashOutTokensOf',
      args: [
        ALICE,
        42n,
        2n * 10n ** 18n,
        '0x4444444444444444444444444444444444444444',
        9_652n,
        ALICE,
        '0x',
      ],
    })
  })

  /** Cash out 2 tokens through the treasury and return the send's write intent. */
  async function cashOutIntentSent(): Promise<string> {
    vi.useFakeTimers()
    mocks.send.mockClear()
    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => {
      renderer = TestRenderer.create(createElement(CashOutPanel, {
        chainId: 1, projectId: 42, projectName: 'Safe Project',
      }))
    })
    const amount = renderer.root.findAllByType('input').find(input => String(input.props['aria-label']).startsWith('Amount of'))!
    await act(async () => { amount.props.onChange({ target: { value: '2' } }) })
    await act(async () => { vi.advanceTimersByTime(400) })
    await act(async () => buttonWith(renderer, 'Cash out 2').props.onClick())
    const [, options] = mocks.send.mock.calls.at(-1)! as [unknown, { intent: string }]
    await act(async () => renderer.unmount())
    return options.intent
  }

  it('passes the key the last release built for this cash out as legacy, so its unresolved attempt still holds the retry', async () => {
    vi.useFakeTimers()
    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => {
      renderer = TestRenderer.create(createElement(CashOutPanel, {
        chainId: 1, projectId: 42, projectName: 'Safe Project',
      }))
    })
    const amount = renderer.root.findAllByType('input').find(input => String(input.props['aria-label']).startsWith('Amount of'))!
    await act(async () => { amount.props.onChange({ target: { value: '2' } }) })
    await act(async () => { vi.advanceTimersByTime(400) })
    await act(async () => buttonWith(renderer, 'Cash out 2').props.onClick())
    const [, options] = mocks.send.mock.calls.at(-1)! as [unknown, { legacy?: string[] }]
    expect(options.legacy).toEqual(legacyCashOutKeys({ chainId: 1, projectId: 42, amount: '2', beneficiary: ALICE }))
    await act(async () => renderer.unmount())
  })

  it("keys a cash out by its project, never by a token address that loads later", async () => {
    // The symbol read failed: the cash-out still proceeds through the terminal.
    mocks.tokenSymbol = undefined
    const before = await cashOutIntentSent()
    expect(before).toBe(cashOutIntent({ chainId: 1, project: 42, holder: ALICE, beneficiary: ALICE }))
    mocks.tokenSymbol = { address: '0x3333333333333333333333333333333333333333', symbol: 'JBT' }
    expect(await cashOutIntentSent()).toBe(before)
  })

  it("holds the pool sale's token approval as a step of the cash-out, never by its amount", async () => {
    vi.useFakeTimers()
    mocks.directSell = true
    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => {
      renderer = TestRenderer.create(createElement(CashOutPanel, {
        chainId: 1, projectId: 42, projectName: 'Safe Project',
      }))
    })
    await act(async () => buttonWith(renderer, 'Max').props.onClick())
    await act(async () => { vi.advanceTimersByTime(400) })
    await act(async () => buttonWith(renderer, 'Sell 5 JBT on the pool').props.onClick())
    const [request, options] = mocks.send.mock.calls[0] as [{ functionName: string }, { intent?: string }]
    expect(request.functionName).toBe('approve')
    const parent = cashOutIntent({ chainId: 1, project: 42, holder: ALICE, beneficiary: ALICE })
    const spender = (request as unknown as { args: readonly string[] }).args[0]
    expect(options.intent).toBe(approvalIntent(parent, { step: 'token-approval', token: '0x3333333333333333333333333333333333333333', spender }))
  })

  it('names the whole approval queue when the pool out-quotes the treasury', async () => {
    vi.useFakeTimers()
    mocks.directSell = true
    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => {
      renderer = TestRenderer.create(
        createElement(CashOutPanel, {
          chainId: 1,
          projectId: 42,
          projectName: 'Safe Project',
        }),
      )
    })
    const amount = renderer.root
      .findAllByType('input')
      .find(input => String(input.props['aria-label']).startsWith('Amount of'))!
    await act(async () => {
      amount.props.onChange({ target: { value: '2' } })
    })
    await act(async () => {
      vi.advanceTimersByTime(400)
    })

    // The first approval waits in the wallet.
    mocks.send.mockReturnValueOnce(new Promise(() => {}))
    await act(async () =>
      buttonWith(renderer, 'Sell 2 JBT on the pool').props.onClick(),
    )

    // Both allowances are empty, so the queue is approve → authorize → sell,
    // and the first step is the one under review.
    expect(renderedText(renderer.root)).toContain('Confirm pool sale')
    const steps = renderer.root.findAllByType('li').map(step => renderedText(step))
    expect(steps).toEqual([
      expect.stringContaining('Approve JBT for the swap router'),
      expect.stringContaining('Authorize the swap router'),
      expect.stringContaining('Sell JBT on the pool'),
    ])
    const current = renderer.root
      .findAllByType('li')
      .filter(step => step.props['aria-current'] === 'step')
    expect(current).toHaveLength(1)
    expect(renderedText(current[0])).toContain('Approve JBT for the swap router')
    expect(mocks.send.mock.calls.map(([request]) => (request as { functionName: string }).functionName)).toEqual(['approve'])
  })

  it('uses the full balance, changes slippage, and rejects malformed amounts', async () => {
    vi.useFakeTimers()
    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => {
      renderer = TestRenderer.create(
        createElement(CashOutPanel, {
          chainId: 1,
          projectId: 42,
        }),
      )
    })

    await act(async () => buttonWith(renderer, 'Max').props.onClick())
    expect(buttonWith(renderer, 'Cash out 5 JBT')).toBeDefined()

    const custom = () => renderer.root.findByProps({ type: 'checkbox' })
    await act(async () => custom().props.onChange({ target: { checked: true } }))
    await act(async () => buttonWith(renderer, '3%').props.onClick())
    expect(buttonWith(renderer, '3%').props['aria-pressed']).toBe(true)
    await act(async () => custom().props.onChange({ target: { checked: false } }))
    expect(buttonWith(renderer, '3%')).toBeUndefined()
    expect(renderedText(custom().parent!)).toContain('(1%)')

    const amount = renderer.root
      .findAllByType('input')
      .find(input => String(input.props['aria-label']).startsWith('Amount of'))!
    await act(async () => amount.props.onChange({ target: { value: '1.2.3' } }))
    await act(async () => {
      vi.advanceTimersByTime(400)
    })

    expect(buttonWith(renderer, 'Cash out').props.disabled).toBe(true)
    expect(mocks.send).not.toHaveBeenCalled()
  })

  it('accepts a valid custom slippage and ignores invalid custom values', async () => {
    vi.useFakeTimers()
    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => {
      renderer = TestRenderer.create(
        createElement(CashOutPanel, {
          chainId: 1,
          projectId: 42,
        }),
      )
    })

    await act(async () => renderer.root.findByProps({ type: 'checkbox' }).props.onChange({ target: { checked: true } }))
    const customSlippage = renderer.root
      .findAllByType('input')
      .find(input => input.props.type === 'number')!
    for (const value of ['invalid', '-1', '100', '2.5']) {
      await act(async () => customSlippage.props.onChange({ target: { value } }))
    }

    const amount = renderer.root
      .findAllByType('input')
      .find(input => String(input.props['aria-label']).startsWith('Amount of'))!
    await act(async () => amount.props.onChange({ target: { value: '2' } }))
    await act(async () => {
      vi.advanceTimersByTime(400)
    })
    await act(async () => buttonWith(renderer, 'Cash out 2 JBT').props.onClick())

    expect(mocks.prepareCashOut).toHaveBeenCalledWith(
      mocks.publicClient,
      expect.objectContaining({ slippageBps: 250n }),
    )
    expect(mocks.send).toHaveBeenCalledTimes(1)
  })

  it('fails closed when the freshly prepared route has no return', async () => {
    vi.useFakeTimers()
    mocks.prepareCashOut.mockResolvedValueOnce({
      route: { expectedReturn: 0n },
      transaction: {},
    })
    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => {
      renderer = TestRenderer.create(
        createElement(CashOutPanel, {
          chainId: 1,
          projectId: 42,
        }),
      )
    })

    const amount = renderer.root
      .findAllByType('input')
      .find(input => String(input.props['aria-label']).startsWith('Amount of'))!
    await act(async () => amount.props.onChange({ target: { value: '2' } }))
    await act(async () => {
      vi.advanceTimersByTime(400)
    })
    await act(async () => buttonWith(renderer, 'Cash out 2 JBT').props.onClick())

    expect(mocks.send).not.toHaveBeenCalled()
    expect(renderedText(renderer.root)).not.toContain('Confirm cash out')
    expect(renderedText(renderer.root)).toContain(
      'The cash out quote is no longer available.',
    )
  })

  it('signs in before attempting a cash out and links an empty holder to pay', async () => {
    mocks.connected = false
    mocks.address = undefined
    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => {
      renderer = TestRenderer.create(
        createElement(CashOutPanel, {
          chainId: 1,
          projectId: 42,
        }),
      )
    })

    await act(async () =>
      buttonWith(renderer, 'Sign in to cash out').props.onClick(),
    )
    expect(mocks.openSignIn).toHaveBeenCalledTimes(1)
    expect(mocks.send).not.toHaveBeenCalled()

    const onGoToPay = vi.fn()
    mocks.connected = true
    mocks.address = ALICE
    mocks.balance = 0n
    await act(async () => {
      renderer.update(
        createElement(CashOutPanel, {
          chainId: 1,
          projectId: 42,
          onGoToPay,
        }),
      )
    })
    await act(async () => buttonWith(renderer, 'Pay to get some').props.onClick())
    expect(onGoToPay).toHaveBeenCalledTimes(1)
  })

  it('shows the balance loading state before the holder query resolves', async () => {
    mocks.balance = undefined
    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => {
      renderer = TestRenderer.create(
        createElement(CashOutPanel, {
          chainId: 1,
          projectId: 42,
        }),
      )
    })

    expect(renderedText(renderer.root)).toContain('Checking your balance…')
  })

  it('shows a confirmed cash-out, links its receipt, and resets for another', async () => {
    vi.useFakeTimers()
    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => {
      renderer = TestRenderer.create(
        createElement(CashOutPanel, {
          chainId: 1,
          projectId: 42,
        }),
      )
    })
    const amount = renderer.root.findAllByType('input').find(input => String(input.props['aria-label']).startsWith('Amount of'))!
    await act(async () => { amount.props.onChange({ target: { value: '2' } }) })
    await act(async () => { vi.advanceTimersByTime(400) })
    await act(async () => buttonWith(renderer, 'Cash out 2 JBT').props.onClick())
    // The cash-out it sent confirms.
    mocks.txPhase = 'done'
    mocks.txHash = `0x${'1'.repeat(64)}`
    await act(async () => {
      renderer.update(createElement(CashOutPanel, { chainId: 1, projectId: 42 }))
    })

    expect(renderedText(renderer.root)).toContain('Cashed out')
    expect(renderedText(renderer.root)).toContain(
      "Your cash out from the project is confirmed.",
    )
    const receipt = renderer.root.findByType('a')
    expect(receipt.props.href).toContain(mocks.txHash)
    expect(mocks.refetchBalance).toHaveBeenCalled()

    await act(async () => {
      renderer.update(
        createElement(CashOutPanel, {
          chainId: 1,
          projectId: 42,
          projectName: 'Safe Project',
        }),
      )
    })
    expect(renderedText(renderer.root)).toContain(
      "Your cash out from Safe Project is confirmed.",
    )

    await act(async () => buttonWith(renderer, 'Done').props.onClick())
    expect(mocks.reset).toHaveBeenCalled()
  })
})

describe('holder dialogs', () => {
  const VIEWED = '0x7777777777777777777777777777777777777777'
  const flows = [
    ['Exit View as to cash out', 'Balance: 5 JBT', () => createElement(CashOutPanel, { chainId: 1, projectId: 42 })],
    ['Exit View as to burn', 'Balance: 5 JBT', () => createElement(BurnTokensFlow, { chainId: 1, projectId: 42, tokenSymbol: 'JBT' })],
    ['Exit View as to get a loan', 'Balance: 5 JBT', () => createElement(GetLoanFlow, { chainId: 1, projectId: 42, collateralSymbol: 'JBT' })],
  ] as const

  it.each(flows)('show the viewed balance and %s, with no wallet connected', async (label, balanceLine, flow) => {
    mocks.connected = false
    mocks.address = undefined
    setViewAs(VIEWED)
    let renderer!: TestRenderer.ReactTestRenderer
    try {
      await act(async () => { renderer = TestRenderer.create(flow()) })
      expect(renderedText(renderer.root)).toContain(balanceLine)
      expect(renderedText(renderer.root)).not.toContain('Sign in')
      expect(buttonWith(renderer, label).props.disabled).toBe(true)
      expect(mocks.send).not.toHaveBeenCalled()
    } finally {
      clearViewAs()
    }
  })

  it('name the quote line with the token symbol, after fees, with the minimum above the action', async () => {
    vi.useFakeTimers()
    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => { renderer = TestRenderer.create(createElement(CashOutPanel, { chainId: 1, projectId: 42 })) })
    const amount = renderer.root.findAllByType('input').find(input => String(input.props['aria-label']).startsWith('Amount of'))!
    await act(async () => { amount.props.onChange({ target: { value: '2' } }) })
    await act(async () => { vi.advanceTimersByTime(400) })
    const text = renderedText(renderer.root)
    expect(text).toMatch(/You'll receive ~\S+ USDC after fees, at least \S+ USDC\./)
    expect(text).not.toContain('0x4444')
    expect(text).not.toContain('This is called slippage')
    vi.useRealTimers()
  })
})
