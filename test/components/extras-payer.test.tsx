import { createElement, type ReactNode } from 'react'
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer'
import {
  zeroAddress,
  type Address,
} from 'viem'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BsProjectPayer } from '@/lib/bendystraw'

const ALICE = '0x1111111111111111111111111111111111111111' as Address
const ADMIN = '0x2222222222222222222222222222222222222222' as Address
const PAYER = '0x3333333333333333333333333333333333333333' as Address

const mocks = vi.hoisted(() => ({
  address: undefined as Address | undefined,
  connected: true,
  openSignIn: vi.fn(),
  send: vi.fn(),
  reset: vi.fn(),
  refetchPayers: vi.fn(),
  getProjectPayers: vi.fn(),
  /** The payer list query's own, which react-query aborts once no page shows it. */
  query: new AbortController(),
  buildProjectDraftExport: vi.fn(),
  payerRows: [] as BsProjectPayer[],
  payersLoading: false,
  payersError: false,
  payersFetching: false,
  loadPayerDeployment: vi.fn(),
  runPayerDeployments: vi.fn(),
  writeText: vi.fn(),
  resolveSuckers: vi.fn(),
}))
vi.mock('@bananapus/nana-sdk-core', async original => ({ ...await original<typeof import('@bananapus/nana-sdk-core')>(), resolveSuckers: mocks.resolveSuckers }))

vi.mock('next/link', () => ({
  default: ({ href, children, ...props }: Record<string, unknown>) =>
    createElement('a', { href, ...props }, children as never),
}))
// The real shell renders its children behind a close control; the stub keeps
// both so the dismiss path stays reachable without a top-layer <dialog>.
vi.mock('@/components/ui/ModalShell', () => ({
  ModalShell: ({
    children,
    onClose,
  }: {
    children: ReactNode
    onClose: () => void
  }) =>
    createElement(
      'div',
      null,
      createElement('button', { onClick: onClose }, 'Close dialog'),
      children,
    ),
  ModalDialog: ({ children }: { children: ReactNode }) =>
    createElement('div', null, children),
  ModalCloseButton: () => null,
  useEnclosingModalCard: () => null,
  useHoldEnclosingModal: () => {},
}))
vi.mock('@/components/ChainIcon', () => ({ ChainIcon: () => null }))
vi.mock('@/providers/Providers', async () => {
  const chains = await import('viem/chains')
  return { wagmiConfig: {}, SUPPORTED_CHAINS: [chains.mainnet, chains.optimism, chains.base, chains.arbitrum,
    chains.sepolia, chains.optimismSepolia, chains.baseSepolia, chains.arbitrumSepolia] }
})
vi.mock('wagmi', () => ({
  usePublicClient: () => ({ readContract: vi.fn() }),
}))
vi.mock('@tanstack/react-query', () => ({
  useQuery: ({
    queryKey,
    queryFn,
  }: {
    queryKey: readonly unknown[]
    queryFn: (context: { signal: AbortSignal }) => unknown
  }) => {
    if (queryKey[0] === 'projectPayers') {
      // Run the wired query function so a wrong argument list is a test
      // failure rather than an untested detail of the hook call.
      void queryFn({ signal: mocks.query.signal })
      return {
        data: mocks.payerRows,
        isLoading: mocks.payersLoading,
        isError: mocks.payersError,
        isFetching: mocks.payersFetching,
        refetch: mocks.refetchPayers,
      }
    }
    return { data: undefined, isLoading: false, isError: false, isFetching: false }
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
  return { ...original,
    loadPayerDeployment: mocks.loadPayerDeployment,
    finishPayerDeployment: mocks.reset,
    runPayerDeployments: mocks.runPayerDeployments,
  }
})
vi.mock('@/lib/project-draft-export', () => ({
  buildProjectDraftExport: mocks.buildProjectDraftExport,
}))
vi.mock('@/lib/bendystraw', async importOriginal => {
  const original = await importOriginal<typeof import('@/lib/bendystraw')>()
  return { ...original, getProjectPayers: mocks.getProjectPayers }
})

import { ExtrasTab } from '@/components/project/ExtrasTab'
import { clearSuckerGroups } from '@/lib/sucker-group'
import { buildPayerDeploymentReview, payerDeploymentRequest, type PayerDeploymentSession } from '@/lib/payer-relayr'

const props = {
  chainId: 1 as const,
  projectId: 42,
  isRevnet: false,
  profile: { name: 'Test project', ticker: 'TEST', tagline: '', description: '' },
  chains: [[1, 42]] as [number, number][],
  authorities: [[1, ALICE]] as [number, string | null][],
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

function inputLabelled(
  renderer: TestRenderer.ReactTestRenderer,
  label: string,
) {
  return renderer.root
    .findAllByType('input')
    .find(input => input.props['aria-label'] === label)!
}

async function openDialog() {
  let renderer!: TestRenderer.ReactTestRenderer
  await act(async () => {
    renderer = TestRenderer.create(createElement(ExtrasTab, props))
  })
  await act(async () =>
    buttonWith(renderer, 'Create payer address').props.onClick(),
  )
  return renderer
}

function payerRow(overrides: Partial<BsProjectPayer> = {}): BsProjectPayer {
  return {
    chainId: 1,
    projectId: 42,
    version: 6,
    address: PAYER,
    defaultAddToBalance: false,
    defaultBeneficiary: zeroAddress,
    owner: zeroAddress,
    paymentsCount: 0,
    addToBalanceCount: 0,
    totalFacilitated: '0',
    totalFacilitatedUsd: '0',
    lastUsedAt: null,
    createdAt: 0,
    ...overrides,
  }
}

beforeEach(() => {
  clearSuckerGroups()
  mocks.resolveSuckers.mockReset().mockResolvedValue([{ peerChainId: 1, projectId: 42n }, { peerChainId: 10, projectId: 84n }])
  mocks.address = ALICE
  mocks.connected = true
  mocks.payerRows = []
  mocks.payersLoading = false
  mocks.payersError = false
  mocks.payersFetching = false
  mocks.loadPayerDeployment.mockReset().mockReturnValue(null)
  mocks.runPayerDeployments.mockReset().mockImplementation(async (review: PayerDeploymentSession) => {
    mocks.send(payerDeploymentRequest(review.calls[0]))
    return review
  })
  mocks.getProjectPayers.mockResolvedValue([])
  vi.stubGlobal('navigator', { clipboard: { writeText: mocks.writeText } })
})

describe('payer deploy input validation', () => {
  it('reads the indexed payer list for this project on every deployed chain', async () => {
    await openDialog()
    expect(mocks.getProjectPayers).toHaveBeenCalledWith(props.chains, { signal: mocks.query.signal })
  })

  it('refuses a beneficiary that is neither an address nor a resolved name', async () => {
    const renderer = await openDialog()

    await act(async () =>
      inputLabelled(renderer, 'Token beneficiary').props.onChange({
        target: { value: 'not-an-address' },
      }),
    )
    await act(async () => buttonWith(renderer, 'Deploy payer address').props.onClick())

    expect(renderedText(renderer.root)).toContain(
      'Enter a valid beneficiary address or ENS name, or leave it empty.',
    )
    expect(mocks.send).not.toHaveBeenCalled()
    // Never reached review, so there is nothing to confirm.
    expect(renderedText(renderer.root)).not.toContain('Confirm deploy')
  })

  it('refuses an admin that is neither an address nor a resolved name', async () => {
    const renderer = await openDialog()

    await act(async () =>
      renderer.root
        .findAllByType('input')
        .filter(input => input.props.type === 'checkbox')[1]
        .props.onChange({ target: { checked: true } }),
    )
    await act(async () =>
      inputLabelled(renderer, 'Address admin').props.onChange({
        target: { value: 'nope.not-ens' },
      }),
    )
    await act(async () => buttonWith(renderer, 'Deploy payer address').props.onClick())

    expect(renderedText(renderer.root)).toContain(
      'Enter a valid admin address or ENS name.',
    )
    expect(mocks.send).not.toHaveBeenCalled()
  })

  it('names the entered admin as owner rather than the connected wallet', async () => {
    const renderer = await openDialog()

    await act(async () =>
      renderer.root
        .findAllByType('input')
        .filter(input => input.props.type === 'checkbox')[1]
        .props.onChange({ target: { checked: true } }),
    )
    await act(async () =>
      inputLabelled(renderer, 'Address admin').props.onChange({
        target: { value: ADMIN },
      }),
    )
    await act(async () =>
      inputLabelled(renderer, 'Token beneficiary').props.onChange({
        target: { value: ADMIN },
      }),
    )
    // The review stays open in the wallet layer, beside the dialog's rows.
    mocks.runPayerDeployments.mockImplementationOnce(async (review: PayerDeploymentSession) => {
      mocks.send(payerDeploymentRequest(review.calls[0]))
      return new Promise(() => {})
    })
    await act(async () => buttonWith(renderer, 'Deploy payer address').props.onClick())

    expect(renderedText(renderer.root)).toContain(
      `${ADMIN.slice(0, 6)}…${ADMIN.slice(-4)} can change these settings later.`,
    )

    expect(mocks.send).toHaveBeenCalledTimes(1)
    expect(mocks.send.mock.calls[0][0]).toMatchObject({
      functionName: 'deployProjectPayer',
      args: [42n, ADMIN, '', '0x', false, ADMIN],
    })
  })

  it('closes the dialog without sending anything', async () => {
    const renderer = await openDialog()
    expect(renderedText(renderer.root)).toContain('Deploy payer address')

    await act(async () => buttonWith(renderer, 'Close dialog').props.onClick())

    expect(renderedText(renderer.root)).not.toContain('Deploy payer address')
    expect(mocks.send).not.toHaveBeenCalled()
  })
})

describe('indexed payer address list', () => {
  it('reports each address with its behavior, counts and facilitated total', async () => {
    mocks.payerRows = [
      payerRow({
        address: PAYER,
        paymentsCount: 3,
        addToBalanceCount: 2,
        totalFacilitatedUsd: '1234560000000000000000',
      }),
      payerRow({
        chainId: 10,
        address: 'not-an-address',
        defaultAddToBalance: true,
        totalFacilitatedUsd: '5000000000000000',
      }),
    ]
    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => {
      renderer = TestRenderer.create(createElement(ExtrasTab, props))
    })

    const text = renderedText(renderer.root)
    expect(text).toContain('3 pay | 2 balance')
    expect(text).toContain('$1,234.56')
    // Half a cent rounds up, and a row whose address the indexer could not
    // normalize is still shown rather than linked.
    expect(text).toContain('No payments yet')
    expect(text).toContain('$0.01')
    expect(text).not.toContain('$0.00')
    expect(text).toContain('not-an-address')
    expect(text).toContain('Add to balance')
  })

  it('reads a malformed facilitated total as zero instead of crashing the tab', async () => {
    mocks.payerRows = [payerRow({ totalFacilitatedUsd: 'not-a-number' })]
    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => {
      renderer = TestRenderer.create(createElement(ExtrasTab, props))
    })

    expect(renderedText(renderer.root)).toContain('$0.00')
  })
})

describe('payer deployment recovery', () => {
  function saved(verified: boolean): PayerDeploymentSession {
    const review = buildPayerDeploymentReview({ projects: props.chains, selectedChainIds: [1], account: ALICE,
      beneficiary: zeroAddress, owner: zeroAddress, memo: '', addToBalance: false })
    return { ...review, phase: verified ? 'complete' : 'executing', outcomes: [{ chainId: 1,
      state: verified ? 'verified' : 'submitted', hash: `0x${'ab'.repeat(32)}`, ...(verified ? { payer: PAYER } : {}) }] }
  }

  it('shows a verified payer from the original journal and archives it before starting another', async () => {
    mocks.loadPayerDeployment.mockReturnValue(saved(true))
    const renderer = await openDialog()
    expect(renderedText(renderer.root)).toContain(PAYER)
    mocks.writeText.mockResolvedValue(undefined)
    await act(async () => buttonWith(renderer, 'Copy').props.onClick())
    expect(mocks.writeText).toHaveBeenCalledWith(PAYER)
    expect(renderedText(renderer.root)).toContain('Copied')
    await act(async () => buttonWith(renderer, 'Deploy another').props.onClick())
    expect(mocks.reset).toHaveBeenCalledTimes(1)
  })

  it('shows a recovered fee on its funding chain while each payer address awaits its own proof', async () => {
    const paymentHash = `0x${'fe'.repeat(32)}` as const
    const recovered = { ...saved(false), transport: 'relayr', paymentHash, paymentChainId: 8453 }
    mocks.loadPayerDeployment.mockReturnValue(recovered)
    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => { renderer = TestRenderer.create(createElement(ExtrasTab, props)) })
    await act(async () => buttonWith(renderer, 'Resume payer deployment').props.onClick())
    expect(renderedText(renderer.root)).toContain('Payment submitted on Base.')
    expect(renderedText(renderer.root)).not.toContain('Deploy another')
    expect(renderer.root.findAllByType('a').map(link => link.props.href)).toContain(`https://basescan.org/tx/${paymentHash}`)
    expect(renderer.root.findAllByType('a').some(link => link.props.href?.includes('etherscan.io/tx/0xabab'))).toBe(true)
  })

  it.each(['direct', 'safe'] as const)('illustrates the live %s payer deployment only after its onchain hash', async transport => {
    const proposal = `0x${'cd'.repeat(32)}` as const
    const pending = { ...saved(false), transport }
    if (transport === 'safe') pending.outcomes[0] = { chainId: 1, state: 'submitted', safeProposalHash: proposal }
    mocks.loadPayerDeployment.mockReturnValue(pending)
    let report!: (session: PayerDeploymentSession) => void
    mocks.runPayerDeployments.mockImplementationOnce(async (_review, update) => { report = update; return new Promise(() => {}) })
    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => { renderer = TestRenderer.create(createElement(ExtrasTab, props)) })
    await act(async () => buttonWith(renderer, 'Resume payer deployment').props.onClick())
    const pictures = () => renderer.root.findAllByType('picture')
    expect(pictures()).toHaveLength(0)
    await act(async () => buttonWith(renderer, 'Check deployment status').props.onClick())
    expect(pictures()).toHaveLength(transport === 'direct' ? 1 : 0)
    await act(async () => report({ ...pending, outcomes: [{ ...pending.outcomes[0], hash: `0x${'ab'.repeat(32)}` }] }))
    expect(pictures()).toHaveLength(1)
    await act(async () => report({ ...saved(true), transport }))
    expect(pictures()).toHaveLength(0)
  })

  it('keeps an unverified receipt in recovery without offering another deployment', async () => {
    mocks.loadPayerDeployment.mockReturnValue(saved(false))
    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => { renderer = TestRenderer.create(createElement(ExtrasTab, props)) })
    await act(async () => buttonWith(renderer, 'Resume payer deployment').props.onClick())
    expect(renderedText(renderer.root)).toContain('View original transaction')
    expect(renderedText(renderer.root)).toContain('Check deployment status')
    expect(renderedText(renderer.root)).not.toContain('Deploy another')
    expect(renderedText(renderer.root)).not.toContain('Copy')
  })

  it('freezes selected linked-chain project IDs and explicit admin/beneficiary in one review', async () => {
    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => {
      renderer = TestRenderer.create(createElement(ExtrasTab, { ...props, chains: [[1, 42], [10, 84]] }))
    })
    await act(async () => buttonWith(renderer, 'Create payer address').props.onClick())
    await act(async () => {
      renderer.root.findAllByType('button').find(button => button.props['aria-label'] === 'Deploy on Optimism project #84')!.props.onClick()
      inputLabelled(renderer, 'Token beneficiary').props.onChange({ target: { value: ADMIN } })
      renderer.root.findAllByType('input').filter(input => input.props.type === 'checkbox')[1].props.onChange({ target: { checked: true } })
    })
    await act(async () => inputLabelled(renderer, 'Address admin').props.onChange({ target: { value: ADMIN } }))
    // The review stays open in the wallet layer, beside the dialog's rows.
    mocks.runPayerDeployments.mockReturnValueOnce(new Promise(() => {}))
    await act(async () => buttonWith(renderer, 'Deploy payer address').props.onClick())
    expect(renderedText(renderer.root)).toContain('Project #84')
    expect(mocks.runPayerDeployments.mock.calls[0][0]).toMatchObject({
      transport: 'relayr', calls: [
        { chainId: 1, projectId: 42, owner: ADMIN, beneficiary: ADMIN },
        { chainId: 10, projectId: 84, owner: ADMIN, beneficiary: ADMIN },
      ],
    })
  })

  it('refuses an Optimism project the onchain registry does not link, before the review', async () => {
    mocks.resolveSuckers.mockResolvedValue([{ peerChainId: 1, projectId: 42n }, { peerChainId: 10, projectId: 85n }])
    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => { renderer = TestRenderer.create(createElement(ExtrasTab, { ...props, chains: [[1, 42], [10, 84]] })) })
    await act(async () => buttonWith(renderer, 'Create payer address').props.onClick())
    await act(async () => renderer.root.findAllByType('button').find(button => button.props['aria-label'] === 'Deploy on Optimism project #84')!.props.onClick())
    await act(async () => buttonWith(renderer, 'Deploy payer address').props.onClick())
    expect(renderedText(renderer.root)).toContain("The Optimism project listed here isn't linked onchain.")
    expect(renderedText(renderer.root)).not.toContain('Confirm deploy')
    expect(mocks.runPayerDeployments).not.toHaveBeenCalled()
  })

  it('holds the deploy button in its loading state while the registry is read', async () => {
    mocks.resolveSuckers.mockReturnValue(new Promise(() => {}))
    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => { renderer = TestRenderer.create(createElement(ExtrasTab, { ...props, chains: [[1, 42], [10, 84]] })) })
    await act(async () => buttonWith(renderer, 'Create payer address').props.onClick())
    await act(async () => renderer.root.findAllByType('button').find(button => button.props['aria-label'] === 'Deploy on Optimism project #84')!.props.onClick())
    await act(async () => { void buttonWith(renderer, 'Deploy payer address').props.onClick() })
    expect(buttonWith(renderer, 'Checking…').props.disabled).toBe(true)
    expect(renderedText(renderer.root)).not.toContain('Confirm deploy')
  })

  it('uses the route project ID when sibling discovery contains a conflicting home-chain row', async () => {
    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => { renderer = TestRenderer.create(createElement(ExtrasTab, { ...props, chains: [[1, 999], [10, 84]] })) })
    await act(async () => buttonWith(renderer, 'Create payer address').props.onClick())
    await act(async () => buttonWith(renderer, 'Deploy payer address').props.onClick())
    expect(mocks.runPayerDeployments.mock.calls[0][0].calls[0].projectId).toBe(42)
    expect(mocks.getProjectPayers).toHaveBeenCalledWith([[1, 42], [10, 84]], { signal: mocks.query.signal })
  })
})
