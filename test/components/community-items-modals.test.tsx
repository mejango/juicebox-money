// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { Address } from 'viem'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CommunitySettingsModal, PostCommunityItemModal } from '@/components/project/CommunityItemModals'
import { CommunityShopSection } from '@/components/project/CommunityShopSection'
import { combinedActivityParts } from '@/components/activity-summary'
import { COMMUNITY_CATEGORY, CROPTOP_DEFAULT_MEMO, CT_PUBLISHER, type CommunityStatus } from '@/lib/community-items'
import type { BsActivityEvent } from '@/lib/bendystraw'

const mocks = vi.hoisted(() => ({
  run: vi.fn(),
  reset: vi.fn(),
  txState: {
    busy: false,
    settled: false,
    receiptPending: false,
    phase: 'idle' as string,
    step: 0,
    hash: null as string | null,
    notice: null as string | null,
    error: null as string | null,
  },
  wallet: {
    isConnected: true,
    address: '0x3333333333333333333333333333333333333333' as Address,
    openSignIn: vi.fn(),
  },
  readCommunityStatus: vi.fn(),
  buildPublisherGrantRequest: vi.fn(),
  quotePost: vi.fn(),
  pinItemMedia: vi.fn(),
  pinJson: vi.fn(),
  readPostedTierId: vi.fn(),
  resolveCommunityPostChains: vi.fn(),
  resolveCommunitySettingsChains: vi.fn(),
  estimatePostForwardGas: vi.fn(),
  batchRun: vi.fn(),
  readActiveNftHook: vi.fn(),
}))

vi.mock('wagmi', async original => ({
  ...await original<typeof import('wagmi')>(),
  useConfig: () => ({}),
  usePublicClient: () => ({}),
}))
vi.mock('wagmi/actions', () => ({
  getPublicClient: () => ({
    getCode: vi.fn().mockResolvedValue('0x1234'),
    readContract: vi.fn().mockResolvedValue('0x5555555555555555555555555555555555555555'),
  }),
}))
vi.mock('@/hooks/useWallet', () => ({ useWallet: () => mocks.wallet }))
vi.mock('@/hooks/useReviewedAction', () => ({
  reviewedCall: (request: Record<string, unknown>, extra?: Record<string, unknown>) => ({ ...request, ...extra }),
  useReviewedAction: () => ({
    ...mocks.txState,
    run: mocks.run,
    reset: mocks.reset,
  }),
}))
vi.mock('@/lib/wallet-context', () => ({ captureWalletContext: () => () => {} }))
vi.mock('@/lib/store-items', async original => ({
  ...await original<typeof import('@/lib/store-items')>(),
  pinItemMedia: mocks.pinItemMedia,
}))
vi.mock('@/lib/jbcenter-ipfs', async original => ({
  ...await original<typeof import('@/lib/jbcenter-ipfs')>(),
  jbCenterIpfs: { pinJson: mocks.pinJson },
}))
vi.mock('@/components/project/ProjectBatchFeedback', () => ({
  ProjectBatchTransactions: () => null,
  useProjectBatchRun: () => ({
    run: mocks.batchRun,
    progress: undefined,
    finished: undefined,
    txProgress: { receiptPending: false, relayrProgress: undefined, stepsIntro: undefined },
  }),
}))
vi.mock('@/lib/nft-checkout-authority', () => ({ readActiveNftHook: mocks.readActiveNftHook }))
vi.mock('@/lib/community-items-calls', async original => {
  const actual = await original<typeof import('@/lib/community-items-calls')>()
  return {
    ...actual,
    readCommunityStatus: mocks.readCommunityStatus,
    buildPublisherGrantRequest: mocks.buildPublisherGrantRequest,
    quotePost: mocks.quotePost,
    readPostedTierId: mocks.readPostedTierId,
    resolveCommunityPostChains: mocks.resolveCommunityPostChains,
    resolveCommunitySettingsChains: mocks.resolveCommunitySettingsChains,
    estimatePostForwardGas: mocks.estimatePostForwardGas,
  }
})

const HOOK = '0x1111111111111111111111111111111111111111' as Address
const OWNER = '0x3333333333333333333333333333333333333333' as Address
const OPERATOR = '0x6666666666666666666666666666666666666666' as Address
const SHOP = {
  chainId: 1 as const,
  projectId: 13,
  hook: HOOK,
  pricing: { currency: 1, decimals: 18, symbol: 'ETH' },
}

let host: HTMLDivElement
let root: Root | undefined
let queries: QueryClient

beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  queries = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement) { this.setAttribute('open', '') })
  HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement) { this.removeAttribute('open') })
  URL.createObjectURL = vi.fn(() => 'blob:mock-preview')
  URL.revokeObjectURL = vi.fn()
  mocks.txState.busy = false
  mocks.txState.settled = false
  mocks.txState.receiptPending = false
  mocks.txState.phase = 'idle'
  mocks.txState.step = 0
  mocks.txState.hash = null
  mocks.txState.notice = null
  mocks.txState.error = null
  mocks.wallet.isConnected = true
  mocks.wallet.address = OWNER
  mocks.run.mockReset().mockImplementation(async (action: { calls: unknown[]; scope?: string }) => {
    if (action.calls.length > 1 && !action.scope) {
      throw new Error('This action has more than one step and no scope to resume it by.')
    }
    return { status: 'done' }
  })
  mocks.reset.mockReset()
  mocks.readCommunityStatus.mockReset()
  mocks.buildPublisherGrantRequest.mockReset().mockResolvedValue({
    chainId: 1,
    address: '0x2222222222222222222222222222222222222222' as Address,
    abi: [],
    functionName: 'setPermissionsFor',
    args: [],
  })
  mocks.quotePost.mockReset()
  mocks.pinItemMedia.mockReset().mockResolvedValue({ uri: 'ipfs://QmMedia', type: 'image/png' })
  mocks.pinJson.mockReset().mockResolvedValue({ cid: 'QmYjtig7VJQ6XsnUjqqJvj7QaMcCAwtrgNdahSiFofrE7o' })
  mocks.readPostedTierId.mockReset().mockResolvedValue(0n)
  mocks.resolveCommunityPostChains.mockReset().mockImplementation(async (_chains: unknown, current: unknown) => ({ targets: [current], unavailable: [] }))
  mocks.resolveCommunitySettingsChains.mockReset().mockImplementation(async (_chains: unknown, current: unknown) => ({ targets: [current], unavailable: [] }))
  mocks.estimatePostForwardGas.mockReset().mockResolvedValue(900_000n)
  mocks.batchRun.mockReset().mockResolvedValue({ status: 'complete', calls: [], completedIds: [], rounds: [], submissions: {}, relayrRounds: [] })
  mocks.readActiveNftHook.mockReset()
})

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = undefined
  host.remove()
})

function setInputValue(input: HTMLInputElement, value: string) {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!
  descriptor.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

describe('CommunitySettingsModal & CommunityShopSection', () => {
  it('sends the publisher grant and the opening from a wallet through the batch runner as one run', async () => {
    const status: CommunityStatus = {
      owner: OWNER,
      publisherAllowed: false,
      configured: false,
      open: false,
      minimumPrice: 1n,
      minimumTotalSupply: 0,
      maximumTotalSupply: 0,
      maximumSplitPercent: 500_000_000,
      viewerCanConfigure: true,
      viewerCanGrant: true,
    }
    mocks.readCommunityStatus.mockResolvedValue(status)
    mocks.readActiveNftHook.mockResolvedValue(HOOK)
    mocks.buildPublisherGrantRequest.mockResolvedValue({
      expectedBitmap: 0n, chainId: 1, address: '0x2222222222222222222222222222222222222222' as Address,
      abi: [{ type: 'function', name: 'setPermissionsFor', inputs: [], outputs: [], stateMutability: 'nonpayable' }],
      functionName: 'setPermissionsFor', args: [],
    })
    const renderModal = () => (
      <QueryClientProvider client={queries}>
        <CommunitySettingsModal shop={SHOP} status={status} isRevnet={false} onClose={() => {}} />
      </QueryClientProvider>
    )
    await act(async () => {
      root = createRoot(host)
      root.render(renderModal())
    })

    const turnOnButton = [...host.querySelectorAll('button')].find(btn => btn.textContent === 'Turn on')!
    await act(async () => {
      turnOnButton.click()
      await Promise.resolve()
    })

    // A wallet's grant and settings go to the batch runner together: one relayed bundle, one payment.
    await vi.waitFor(() => expect(mocks.batchRun).toHaveBeenCalledTimes(1))
    expect(mocks.run).not.toHaveBeenCalled()
    const call = mocks.batchRun.mock.calls[0][0] as { action: string; scope: string; calls: { id: string }[] }
    expect(call.action).toBe('community-settings')
    expect(call.scope).toBeTruthy()
    expect(call.calls.map(item => item.id)).toEqual(['grant:1:13', 'criteria:1:13'])
  })

  it('starts a saved settings update over when nothing was signed, and opens the form again', async () => {
    const target = '0x2222222222222222222222222222222222222222' as Address
    const saved = { version: 1, id: 'left', scope: 'community-settings:1:13', action: 'community-settings', account: OWNER, title: 'Open community items',
      status: 'pending', completedIds: [], rounds: [['criteria:1:13']], submissions: {}, relayrRounds: [0], relayrCallIds: { 0: ['criteria:1:13'] },
      calls: [{ id: 'criteria:1:13', chainId: 1, projectId: 13, authority: OWNER, target, data: '0x1234', label: 'Open community items', context: { kind: 'open' } }] }
    window.localStorage.setItem('jb-project-batch:v1:journal:left', JSON.stringify(saved))
    window.localStorage.setItem('jb-project-batch:v1:alias:community-settings:1:13', 'left')
    const status: CommunityStatus = { owner: OWNER, publisherAllowed: true, configured: false, open: false, minimumPrice: 0n,
      minimumTotalSupply: 0, maximumTotalSupply: 0, maximumSplitPercent: 0, viewerCanConfigure: true, viewerCanGrant: true }
    await act(async () => {
      root = createRoot(host)
      root.render(<QueryClientProvider client={queries}><CommunitySettingsModal shop={SHOP} status={status} isRevnet={false} onClose={() => {}} /></QueryClientProvider>)
    })
    const button = (label: string) => [...host.querySelectorAll('button')].find(item => item.textContent === label)
    expect(button('Resume saved update')).toBeTruthy()
    expect(host.querySelector<HTMLInputElement>('input[inputmode="decimal"]')!.disabled).toBe(true)
    await act(async () => { button('Start over')!.click(); await new Promise(resolve => setTimeout(resolve, 20)) })
    expect(button('Start over')).toBeUndefined()
    expect(button('Turn on')).toBeTruthy()
    expect(host.querySelector<HTMLInputElement>('input[inputmode="decimal"]')!.disabled).toBe(false)
    expect(mocks.batchRun).not.toHaveBeenCalled()
    window.localStorage.clear()
  })

  it('uses one-action progress wording when the publisher is already granted', async () => {
    const status: CommunityStatus = {
      owner: OWNER,
      publisherAllowed: true,
      configured: true,
      open: false,
      minimumPrice: 123_456_000_000_000_000n,
      minimumTotalSupply: 2,
      maximumTotalSupply: 50,
      maximumSplitPercent: 0,
      viewerCanConfigure: true,
      viewerCanGrant: false,
    }
    mocks.wallet.address = OPERATOR
    let finishRun!: () => void
    mocks.run.mockImplementationOnce(async () => {
      mocks.txState.busy = true
      await new Promise<void>(resolve => { finishRun = resolve })
      mocks.txState.busy = false
      return { status: 'done' }
    })

    const renderModal = () => (
      <QueryClientProvider client={queries}>
        <CommunitySettingsModal shop={SHOP} status={status} isRevnet={false} onClose={() => {}} />
      </QueryClientProvider>
    )
    await act(async () => {
      root = createRoot(host)
      root.render(renderModal())
    })

    const turnOnButton = [...host.querySelectorAll('button')].find(btn => btn.textContent === 'Turn on')!
    await act(async () => {
      turnOnButton.click()
      await Promise.resolve()
    })
    await act(async () => { root!.render(renderModal()) })

    const call = mocks.run.mock.calls[0][0] as { calls: { args: [{ minimumPrice: bigint; minimumTotalSupply: number; maximumTotalSupply: number; maximumSplitPercent: number }[]] }[]; scope?: string }
    expect(call.calls).toHaveLength(1)
    expect(call.scope).toBeUndefined()
    // Preserves exact 0.123456 ETH minimum, stored 0% share, and existing supply bounds.
    expect(call.calls[0].args[0][0]).toMatchObject({
      minimumPrice: 123_456_000_000_000_000n,
      minimumTotalSupply: 2,
      maximumTotalSupply: 50,
      maximumSplitPercent: 0,
    })
    expect(host.textContent).toContain('Your wallet will ask for one action.')

    await act(async () => { finishRun() })
  })

  it('lets a ROOT operator turn community items on and hides Turn on for a non-ROOT shop operator when grant is missing', async () => {
    mocks.wallet.address = OPERATOR
    // 1. Non-ROOT ADJUST_721_TIERS operator without publisher grant: section stays hidden (no dead-end Turn on).
    mocks.readCommunityStatus.mockResolvedValueOnce({
      owner: OWNER,
      publisherAllowed: false,
      configured: false,
      open: false,
      minimumPrice: 1n,
      minimumTotalSupply: 0,
      maximumTotalSupply: 0,
      maximumSplitPercent: 500_000_000,
      viewerCanConfigure: true,
      viewerCanGrant: false,
    } satisfies CommunityStatus)
    await act(async () => {
      root = createRoot(host)
      root.render(
        <QueryClientProvider client={queries}>
          <CommunityShopSection
            chainId={1}
            projectId={13}
            isRevnet={false}
            canPost={true}
            shop={{ hook: HOOK, pricing: SHOP.pricing, preventOverspending: false }}
            tiers={[]}
            viewer={OPERATOR}
            renderTier={() => null}
          />
        </QueryClientProvider>,
      )
    })
    await vi.waitFor(() => expect(mocks.readCommunityStatus).toHaveBeenCalledTimes(1))
    expect(host.textContent).not.toContain('Turn on')

    // 2. ROOT operator without publisher grant: can submit both calls without owner-only error.
    const rootStatus: CommunityStatus = {
      owner: OWNER,
      publisherAllowed: false,
      configured: false,
      open: false,
      minimumPrice: 1n,
      minimumTotalSupply: 0,
      maximumTotalSupply: 0,
      maximumSplitPercent: 500_000_000,
      viewerCanConfigure: true,
      viewerCanGrant: true,
    }
    await act(async () => {
      root!.render(
        <QueryClientProvider client={queries}>
          <CommunitySettingsModal shop={SHOP} status={rootStatus} isRevnet={false} onClose={() => {}} />
        </QueryClientProvider>,
      )
    })
    mocks.readCommunityStatus.mockResolvedValue(rootStatus)
    mocks.readActiveNftHook.mockResolvedValue(HOOK)
    mocks.buildPublisherGrantRequest.mockResolvedValue({
      expectedBitmap: 0n, chainId: 1, address: '0x2222222222222222222222222222222222222222' as Address,
      abi: [{ type: 'function', name: 'setPermissionsFor', inputs: [], outputs: [], stateMutability: 'nonpayable' }],
      functionName: 'setPermissionsFor', args: [],
    })
    const turnOnButton = [...host.querySelectorAll('button')].find(btn => btn.textContent === 'Turn on')!
    await act(async () => { turnOnButton.click() })
    await vi.waitFor(() => expect(mocks.batchRun).toHaveBeenCalledTimes(1))
    expect(host.textContent).not.toContain('Connect the project owner')
  })
})

describe('PostCommunityItemModal validation order and exact ETH review totals', () => {
  const openStatus: CommunityStatus = {
    owner: OWNER,
    publisherAllowed: true,
    configured: true,
    open: true,
    minimumPrice: 1n,
    minimumTotalSupply: 1,
    maximumTotalSupply: 0,
    maximumSplitPercent: 500_000_000,
    viewerCanConfigure: false,
    viewerCanGrant: false,
  }

  it('validates fields in form order (picture -> name -> price) and shows exact ETH parts that add up', async () => {
    mocks.readCommunityStatus.mockResolvedValue(openStatus)
    mocks.quotePost.mockResolvedValue({
      price: 5_000_000_000_000_000n, // 0.005 ETH
      fee: 250_000_000_000_000n,     // 0.00025 ETH
      value: 5_250_000_000_000_000n, // 0.00525 ETH
    })

    await act(async () => {
      root = createRoot(host)
      root.render(
        <QueryClientProvider client={queries}>
          <PostCommunityItemModal shop={SHOP} status={openStatus} preventOverspending={false} onClose={() => {}} />
        </QueryClientProvider>,
      )
    })

    const reviewBtn = () => [...host.querySelectorAll('button')].find(btn => btn.textContent === 'Review')!

    // 1. Empty form asks for media first, not price.
    await act(async () => { reviewBtn().click() })
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('Choose media.')

    // 2. Media selected (non-image video/audio/pdf allowed too; here PNG), name still empty -> asks for name.
    expect(host.textContent).toContain('Upload media')
    const fileInput = host.querySelector<HTMLInputElement>('input[type="file"]')!
    expect(fileInput.accept).toContain('video/*')
    const file = new File(['png'], 'art.png', { type: 'image/png' })
    Object.defineProperty(fileInput, 'files', { value: [file], configurable: true })
    await act(async () => { fileInput.dispatchEvent(new Event('change', { bubbles: true })) })
    expect(host.textContent).toContain('Change media')
    await act(async () => { reviewBtn().click() })
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('Name the item.')

    // 3. Name filled, price empty -> asks for price.
    const inputs = host.querySelectorAll<HTMLInputElement>('input')
    await act(async () => { setInputValue(inputs[1], 'Sunset Poster') })
    await act(async () => { reviewBtn().click() })
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('Enter a price.')

    // 4. Fill price 0.005 ETH -> review shows exact 0.00525 ETH (first copy 0.005 ETH, Croptop fee 0.00025 ETH).
    await act(async () => { setInputValue(inputs[2], '0.005') })
    await act(async () => { reviewBtn().click() })
    await vi.waitFor(() => expect(mocks.run).toHaveBeenCalledTimes(1))

    const runArg = mocks.run.mock.calls[0][0] as { context: { label: string; value: string }[] }
    const payRow = runArg.context.find(row => row.label === 'You pay')
    expect(payRow?.value).toBe('0.00525 ETH (first copy 0.005 ETH, Croptop fee 0.00025 ETH)')
  })

  it('lets posters choose multiple open chains, notes buying the first copy on each, and routes via Relayr batch', async () => {
    const baseHook = '0x8888888888888888888888888888888888888888' as Address
    const openStatus: CommunityStatus = {
      owner: OWNER,
      publisherAllowed: true,
      configured: true,
      open: true,
      minimumPrice: 1n,
      minimumTotalSupply: 1,
      maximumTotalSupply: 100,
      maximumSplitPercent: 500_000_000,
      viewerCanConfigure: false,
      viewerCanGrant: false,
    }
    mocks.resolveCommunityPostChains.mockResolvedValue({
      targets: [
        { chainId: 1, projectId: 13, hook: HOOK, pricing: SHOP.pricing, preventOverspending: false, status: openStatus },
        { chainId: 8453, projectId: 42, hook: baseHook, pricing: SHOP.pricing, preventOverspending: false, status: openStatus },
      ],
      unavailable: [
        { chainId: 42161, projectId: 99, reason: 'closed' },
      ],
    })
    mocks.readCommunityStatus.mockResolvedValue(openStatus)
    mocks.quotePost.mockResolvedValue({
      price: 5_000_000_000_000_000n,
      fee: 250_000_000_000_000n,
      value: 5_250_000_000_000_000n,
    })

    await act(async () => {
      root = createRoot(host)
      root.render(
        <QueryClientProvider client={queries}>
          <PostCommunityItemModal
            shop={SHOP}
            status={openStatus}
            preventOverspending={false}
            chains={[[1, 13], [8453, 42], [42161, 99]]}
            onClose={() => {}}
          />
        </QueryClientProvider>,
      )
    })

    await vi.waitFor(() => expect(host.textContent).toContain('You must buy the first copy on each chain you choose.'))
    expect(host.textContent).toContain('Add on')
    expect(host.textContent).toContain('Community items are not open on Arbitrum.')
    const arbBtn = [...host.querySelectorAll('button')].find(btn => btn.textContent?.includes('Arbitrum'))!
    expect(arbBtn.disabled).toBe(true)
    const allBtn = [...host.querySelectorAll('button')].find(btn => btn.textContent?.includes('All open chains'))!
    await act(async () => { allBtn.click() })
    expect(host.textContent).toContain('Multi-chain items settle from one payment.')

    const fileInput = host.querySelector('input[type="file"]') as HTMLInputElement
    const inputs = [...host.querySelectorAll('input:not([type="file"])')] as HTMLInputElement[]
    const file = new File(['png'], 'art.png', { type: 'image/png' })
    Object.defineProperty(fileInput, 'files', { value: [file], configurable: true })
    await act(async () => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }))
      setInputValue(inputs[0], 'Omni Hat')
      setInputValue(inputs[1], '0.005')
    })
    const reviewBtn = [...host.querySelectorAll('button')].find(btn => btn.textContent?.trim() === 'Review')!
    await act(async () => { reviewBtn.click() })
    await vi.waitFor(() => expect(mocks.batchRun).toHaveBeenCalledTimes(1))

    // Pins once, submits two Relayr-eligible calls with ETH value and measured gas.
    expect(mocks.pinItemMedia).toHaveBeenCalledTimes(1)
    expect(mocks.pinJson).toHaveBeenCalledTimes(1)
    const batchArg = mocks.batchRun.mock.calls[0][0] as { calls: { chainId: number; value: bigint; gas: bigint }[] }
    expect(batchArg.calls.map(c => c.chainId)).toEqual([1, 8453])
    expect(batchArg.calls.every(c => c.value === 5_250_000_000_000_000n && c.gas === 900_000n)).toBe(true)
  })

  it('itemizes each chain\'s first copy in a saved submission, so its total is explained', async () => {
    const big = (value: bigint) => ({ $projectBatchBigInt: value.toString() })
    const openStatus: CommunityStatus = { owner: OWNER, publisherAllowed: true, configured: true, open: true, minimumPrice: 1n,
      minimumTotalSupply: 1, maximumTotalSupply: 100, maximumSplitPercent: 0, viewerCanConfigure: false, viewerCanGrant: false }
    const call = (chainId: number, projectId: number) => ({
      id: `community-post:${chainId}:${projectId}`, chainId, projectId, authority: mocks.wallet.address, target: CT_PUBLISHER, data: '0x1234',
      value: big(10_500_000_000_000_000n), label: 'Add Shag Rug and buy the first copy',
      context: { itemName: 'Shag Rug', projectId, hook: HOOK, pricing: SHOP.pricing, preventOverspending: false, price: big(10n ** 16n), supply: 100,
        splitPercent: 0, encodedIpfsUri: '0x01', quote: { price: big(10n ** 16n), fee: big(5n * 10n ** 14n), value: big(10_500_000_000_000_000n) } },
    })
    const calls = [call(1, 13), call(8453, 42)]
    const saved = { version: 1, id: 'rug', scope: 'community-post-item:1:13', action: 'community-post-item', account: mocks.wallet.address,
      title: 'Add Shag Rug on 2 chains', status: 'pending', completedIds: [], rounds: [calls.map(item => item.id)], submissions: {},
      relayrRounds: [0], relayrCallIds: { 0: calls.map(item => item.id) }, calls }
    window.localStorage.setItem('jb-project-batch:v1:journal:rug', JSON.stringify(saved))
    window.localStorage.setItem('jb-project-batch:v1:alias:community-post-item:1:13', 'rug')
    await act(async () => {
      root = createRoot(host)
      root.render(<QueryClientProvider client={queries}><PostCommunityItemModal shop={SHOP} status={openStatus} preventOverspending={false} onClose={() => {}} /></QueryClientProvider>)
    })
    const resume = () => [...host.querySelectorAll('button')].find(item => item.textContent === 'Resume saved submission')
    await vi.waitFor(() => expect(resume()).toBeTruthy())
    mocks.batchRun.mockRejectedValueOnce(new Error('Relayr could not quote this (error 500).'))
    await act(async () => { resume()!.click() })
    await vi.waitFor(() => expect(document.body.textContent).toContain('Total (before relay fee)'))
    expect(document.body.textContent).toContain('First copy on each chain')
    expect(document.body.textContent).toContain('0.0105 ETH (first copy 0.01 ETH, Croptop fee 0.0005 ETH)')
    expect(document.body.textContent).toContain('0.021 ETH')
    window.localStorage.clear()
  })

  it('routes community post splits to another Juicebox project with per-chain project ID overrides and enforces shop split cap', async () => {
    const baseHook = '0x8888888888888888888888888888888888888888' as Address
    const beneficiary = '0x4444444444444444444444444444444444444444' as Address
    const cappedStatus: CommunityStatus = {
      owner: OWNER,
      publisherAllowed: true,
      configured: true,
      open: true,
      minimumPrice: 1n,
      minimumTotalSupply: 1,
      maximumTotalSupply: 100,
      maximumSplitPercent: 400_000_000, // 40% cap
      viewerCanConfigure: false,
      viewerCanGrant: false,
    }
    mocks.resolveCommunityPostChains.mockResolvedValue({
      targets: [
        { chainId: 1, projectId: 13, hook: HOOK, pricing: SHOP.pricing, preventOverspending: false, status: cappedStatus },
        { chainId: 8453, projectId: 42, hook: baseHook, pricing: SHOP.pricing, preventOverspending: false, status: cappedStatus },
      ],
      unavailable: [],
    })
    mocks.readCommunityStatus.mockResolvedValue(cappedStatus)
    mocks.quotePost.mockResolvedValue({
      price: 5_000_000_000_000_000n,
      fee: 250_000_000_000_000n,
      value: 5_250_000_000_000_000n,
    })

    await act(async () => {
      root = createRoot(host)
      root.render(
        <QueryClientProvider client={queries}>
          <PostCommunityItemModal
            shop={SHOP}
            status={cappedStatus}
            preventOverspending={false}
            chains={[[1, 13], [8453, 42]]}
            onClose={() => {}}
          />
        </QueryClientProvider>,
      )
    })

    await vi.waitFor(() => expect(host.textContent).toContain('All open chains'))
    const allBtn = [...host.querySelectorAll('button')].find(btn => btn.textContent?.includes('All open chains'))!
    await act(async () => { allBtn.click() })

    // Fill media, name, price.
    const fileInput = host.querySelector('input[type="file"]') as HTMLInputElement
    const file = new File(['png'], 'art.png', { type: 'image/png' })
    Object.defineProperty(fileInput, 'files', { value: [file], configurable: true })
    await act(async () => { fileInput.dispatchEvent(new Event('change', { bubbles: true })) })
    const nameInput = host.querySelector<HTMLInputElement>('input[aria-label="Item name"]')!
    const priceInput = host.querySelector<HTMLInputElement>('input[inputmode="decimal"]')!
    await act(async () => {
      setInputValue(nameInput, 'Project Split Sticker')
      setInputValue(priceInput, '0.005')
    })

    // Add a Project split row routed to project #1 on Ethereum, #77 on Base.
    const addRecipientBtn = [...host.querySelectorAll('button')].find(btn => btn.textContent?.includes('Add a recipient'))!
    await act(async () => { addRecipientBtn.click() })

    const typeSelect = host.querySelector<HTMLSelectElement>('select[aria-label="Recipient type"]')!
    await act(async () => {
      typeSelect.value = 'project'
      typeSelect.dispatchEvent(new Event('change', { bubbles: true }))
    })
    const pctInput = host.querySelector<HTMLInputElement>('input[aria-label="Percent"]')!
    const projectIdInput = host.querySelector<HTMLInputElement>('input[aria-label="Project id"]')!
    const benefInput = host.querySelector<HTMLInputElement>('input[aria-label="Token beneficiary"]')!
    await act(async () => {
      setInputValue(pctInput, '50') // exceeds 40% cap
      setInputValue(projectIdInput, '1')
      setInputValue(benefInput, beneficiary)
    })
    const reviewBtn = () => [...host.querySelectorAll('button')].find(btn => btn.textContent?.trim() === 'Review')!
    await act(async () => { reviewBtn().click() })
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('Sale splits can be up to 40%.')

    // Reduce to 25% and set per-chain project ID override on Base (#77).
    await act(async () => { setInputValue(pctInput, '25') })
    const perChainBtn = [...host.querySelectorAll('button')].find(btn => btn.textContent?.includes('Set per chain'))!
    await act(async () => { perChainBtn.click() })
    const baseProjectInput = host.querySelector<HTMLInputElement>('input[aria-label="Project ID on Base"]')!
    await act(async () => { setInputValue(baseProjectInput, '77') })

    await act(async () => { reviewBtn().click() })
    await vi.waitFor(() => expect(mocks.batchRun).toHaveBeenCalledTimes(1))

    const batchArg = mocks.batchRun.mock.calls[0][0] as {
      calls: { chainId: number; args: [Address, readonly { totalSupply: number; splitPercent: number; splits: readonly { percent: number; projectId: bigint; beneficiary: Address; lockedUntil: number }[] }[]] }[]
    }
    expect(batchArg.calls).toHaveLength(2)
    const ethPost = batchArg.calls.find(c => c.chainId === 1)!.args[1][0]
    const basePost = batchArg.calls.find(c => c.chainId === 8453)!.args[1][0]
    expect(ethPost.totalSupply).toBe(100)
    expect(basePost.totalSupply).toBe(100)
    expect(ethPost.splitPercent).toBe(250_000_000)
    expect(ethPost.splits).toHaveLength(1)
    expect(ethPost.splits[0]).toMatchObject({ percent: 1_000_000_000, projectId: 1n, beneficiary, lockedUntil: 2 ** 48 - 1 })
    expect(basePost.splitPercent).toBe(250_000_000)
    expect(basePost.splits[0]).toMatchObject({ percent: 1_000_000_000, projectId: 77n, beneficiary, lockedUntil: 2 ** 48 - 1 })
  })

  it('defaults to unlimited supply when allowed and reveals quantity input only when Limited supply is checked', async () => {
    const openStatus: CommunityStatus = {
      owner: OWNER,
      publisherAllowed: true,
      configured: true,
      open: true,
      minimumPrice: 1n,
      minimumTotalSupply: 1,
      maximumTotalSupply: 0,
      maximumSplitPercent: 500_000_000,
      viewerCanConfigure: false,
      viewerCanGrant: false,
    }
    mocks.readCommunityStatus.mockResolvedValue(openStatus)
    mocks.quotePost.mockResolvedValue({
      price: 5_000_000_000_000_000n,
      fee: 250_000_000_000_000n,
      value: 5_250_000_000_000_000n,
    })

    await act(async () => {
      root = createRoot(host)
      root.render(
        <QueryClientProvider client={queries}>
          <PostCommunityItemModal shop={SHOP} status={openStatus} preventOverspending={false} onClose={() => {}} />
        </QueryClientProvider>,
      )
    })

    const checkbox = host.querySelector<HTMLButtonElement>('button[role="checkbox"]')!
    expect(checkbox.getAttribute('aria-checked')).toBe('false')
    expect(host.querySelector('input[aria-label="Quantity"]')).toBeNull()

    // Checking reveals quantity input; unchecking hides it again.
    await act(async () => { checkbox.click() })
    expect(checkbox.getAttribute('aria-checked')).toBe('true')
    const qtyInput = host.querySelector<HTMLInputElement>('input[aria-label="Quantity"]')!
    expect(qtyInput).not.toBeNull()
    await act(async () => { checkbox.click() })
    expect(host.querySelector('input[aria-label="Quantity"]')).toBeNull()

    // Review with unchecked Limited supply shows Unlimited.
    const fileInput = host.querySelector('input[type="file"]') as HTMLInputElement
    const file = new File(['png'], 'art.png', { type: 'image/png' })
    Object.defineProperty(fileInput, 'files', { value: [file], configurable: true })
    await act(async () => { fileInput.dispatchEvent(new Event('change', { bubbles: true })) })
    await act(async () => {
      setInputValue(host.querySelector<HTMLInputElement>('input[aria-label="Item name"]')!, 'Open Edition')
      setInputValue(host.querySelector<HTMLInputElement>('input[inputmode="decimal"]')!, '0.005')
    })
    const reviewBtn = [...host.querySelectorAll('button')].find(btn => btn.textContent?.trim() === 'Review')!
    await act(async () => { reviewBtn.click() })
    await vi.waitFor(() => expect(host.textContent).toContain('Unlimited'))
  })

  it('submits omnichain CommunitySettingsModal updates across selected chains', async () => {
    const ethStatus: CommunityStatus = {
      owner: OWNER,
      publisherAllowed: true,
      configured: true,
      open: true,
      minimumPrice: 1n,
      minimumTotalSupply: 1,
      maximumTotalSupply: 0,
      maximumSplitPercent: 500_000_000,
      viewerCanConfigure: true,
      viewerCanGrant: true,
    }
    const baseHook = '0x8888888888888888888888888888888888888888' as Address
    const baseStatus: CommunityStatus = { ...ethStatus, publisherAllowed: false, configured: false, open: false }
    mocks.resolveCommunitySettingsChains.mockResolvedValue({
      targets: [
        { chainId: 1, projectId: 13, hook: HOOK, pricing: SHOP.pricing, status: ethStatus },
        { chainId: 8453, projectId: 13, hook: baseHook, pricing: SHOP.pricing, status: baseStatus },
      ],
      unavailable: [],
    })
    mocks.readCommunityStatus.mockImplementation(async (_client: unknown, args: { chainId: number }) =>
      args.chainId === 8453 ? baseStatus : ethStatus,
    )
    mocks.readActiveNftHook.mockImplementation(async (_client: unknown, args: { chainId: number }) =>
      args.chainId === 8453 ? baseHook : HOOK,
    )
    mocks.buildPublisherGrantRequest.mockResolvedValue({
      expectedBitmap: 0n,
      chainId: 8453,
      address: '0x2222222222222222222222222222222222222222' as Address,
      abi: [{ type: 'function', name: 'setPermissionsFor', inputs: [], outputs: [], stateMutability: 'nonpayable' }],
      functionName: 'setPermissionsFor',
      args: [],
    })

    await act(async () => {
      root = createRoot(host)
      root.render(
        <QueryClientProvider client={queries}>
          <CommunitySettingsModal
            shop={SHOP}
            status={ethStatus}
            isRevnet={false}
            chains={[[1, 13], [8453, 13]]}
            onClose={() => {}}
          />
        </QueryClientProvider>,
      )
    })

    await vi.waitFor(() => {
      expect(host.textContent).toContain('Not open yet on Base.')
    })
    const saveBtn = [...host.querySelectorAll('button')].find(btn => btn.textContent?.trim() === 'Save and turn on')!
    await act(async () => { saveBtn.click() })
    await vi.waitFor(() => expect(mocks.batchRun).toHaveBeenCalledTimes(1))

    const batchArg = mocks.batchRun.mock.calls[0][0] as {
      action: string
      calls: { id: string; chainId: number; context: Record<string, unknown> }[]
      reverify: (call: unknown) => Promise<void>
    }
    expect(batchArg.action).toBe('community-settings')
    // A hook replaced after review refuses the saved call instead of updating the retired shop.
    mocks.readActiveNftHook.mockResolvedValue('0x9999999999999999999999999999999999999999')
    await expect(batchArg.reverify(batchArg.calls[0])).rejects.toThrow('changed')
    // Ethereum needs criteria only; Base needs grant + criteria.
    expect(batchArg.calls.map(c => c.id)).toEqual(['criteria:1:13', 'grant:8453:13', 'criteria:8453:13'])
  })
})

describe('Croptop feed formatting', () => {
  it('suppresses the hardcoded Minted from Croptop memo on Croptop posts', () => {
    const poster = '0x4444444444444444444444444444444444444444'
    const events = [
      {
        id: '1',
        chainId: 1,
        projectId: 13,
        timestamp: 1_700_000_000,
        from: poster,
        txHash: `0x${'ab'.repeat(32)}`,
        payEvent: {
          amount: '5000000000000000',
          amountUsd: '15',
          beneficiary: poster,
          memo: CROPTOP_DEFAULT_MEMO,
          newlyIssuedTokenCount: '1000000000000000000',
          caller: CT_PUBLISHER,
          feeFromProject: 0,
          distributionFromProjectId: 0,
          token: '0x000000000000000000000000000000000000eeee',
          decimals: 18,
          tokenSymbol: 'ETH',
        },
      },
      {
        id: '2',
        chainId: 1,
        projectId: 13,
        timestamp: 1_700_000_000,
        from: poster,
        txHash: `0x${'ab'.repeat(32)}`,
        addNftTierEvent: {
          tierId: '9',
          price: '5000000000000000',
          category: String(COMMUNITY_CATEGORY),
          caller: CT_PUBLISHER,
          from: poster,
        },
      },
    ] as unknown as BsActivityEvent[]
    const parts = combinedActivityParts(events, 'SOS')
    expect(parts.memo).toBeNull()
  })
})
