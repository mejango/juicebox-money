import { createElement } from 'react'
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Address } from 'viem'

const mocks = vi.hoisted(() => ({
  account: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' as Address,
  saved: null as null | { id: string; status: string; account: Address; calls: unknown[] },
  claim: vi.fn(), auto: vi.fn(), allocation: vi.fn(), run: vi.fn(), reverifyClaim: vi.fn(), reverifyAuto: vi.fn(), invalidate: vi.fn(), discard: vi.fn(),
  resolveSuckers: vi.fn(),
}))
vi.mock('@bananapus/nana-sdk-core', async original => ({ ...await original<typeof import('@bananapus/nana-sdk-core')>(), resolveSuckers: mocks.resolveSuckers }))
vi.mock('@/lib/relayr', async original => ({ ...await original<typeof import('@/lib/relayr')>(), discardRelayrSession: mocks.discard }))
vi.mock('@/hooks/useWallet', () => ({ useWallet: () => ({ address: mocks.account, openSignIn: vi.fn() }) }))
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({ invalidateQueries: mocks.invalidate }) }))
vi.mock('@/components/ChainIcon', () => ({ ChainIcon: () => null }))
vi.mock('@/lib/authority', () => ({ toggleInSet: (set: Set<number>, value: number) => {
  const next = new Set(set); if (next.has(value)) next.delete(value); else next.add(value); return next
} }))
vi.mock('@/lib/project-batch', () => ({
  projectBatchScope: () => 'claim-test-scope', loadProjectBatch: () => mocks.saved, runProjectBatch: mocks.run,
  projectBatchStartOver: () => null, startOverProjectBatch: vi.fn(),
}))
vi.mock('@/lib/project-token-batch', () => ({
  readClaimCalls: mocks.claim, readAutoIssueCalls: mocks.auto, readAutoIssueAllocationCall: mocks.allocation,
  reverifyClaimCall: mocks.reverifyClaim, reverifyAutoIssueCall: mocks.reverifyAuto,
}))

import { AutoIssueAcrossChains, AutoIssueAllocation, ClaimCreditsAcrossChains } from '@/components/project/ProjectTokenBatchFlow'
import { RelayrDiscardError } from '@/lib/relayr'
import { clearSuckerGroups } from '@/lib/sucker-group'

const ACCOUNT = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' as Address
const BENEFICIARY = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' as Address
const OTHER = '0xcccccccccccccccccccccccccccccccccccccccc' as Address
const chains = [[1, 42], [10, 84]] as const
const call = (chainId: number, projectId: number, index = 1, auto = false) => ({
  id: `call-${chainId}-${index}`, chainId, projectId, authority: ACCOUNT, target: OTHER, data: '0x1234',
  label: auto ? 'Auto-issue allocation' : 'Claim credits',
  context: { kind: auto ? 'auto-issuance' : 'claim-credits', holder: ACCOUNT,
    amount: `${BigInt(index) * 10n ** 18n}`, token: OTHER, symbol: chainId === 1 ? 'ONE' : 'TWO',
    beneficiary: index === 1 ? BENEFICIARY : OTHER, stageId: String(index), stageStart: 500 },
})

function text(instance: ReactTestInstance): string {
  return instance.children.map(child => typeof child === 'object' ? text(child) : String(child)).join('')
}
const button = (renderer: TestRenderer.ReactTestRenderer, label: string) => renderer.root.findAllByType('button').find(item => text(item).includes(label))!
async function render(auto = false, home: readonly [number, number] = chains[0]) {
  let renderer!: TestRenderer.ReactTestRenderer
  await act(async () => { renderer = TestRenderer.create(auto
    ? createElement(AutoIssueAcrossChains, { home, chains })
    : createElement(ClaimCreditsAcrossChains, { home, chains, holder: ACCOUNT })) })
  return renderer
}
// The dialog's own button, when the card behind it carries the same label.
const last = (renderer: TestRenderer.ReactTestRenderer, label: string) => renderer.root.findAllByType('button').filter(item => text(item) === label).at(-1)!
async function clickLast(renderer: TestRenderer.ReactTestRenderer, label: string) {
  await act(async () => { last(renderer, label).props.onClick() })
}
async function click(renderer: TestRenderer.ReactTestRenderer, label: string) {
  await act(async () => { button(renderer, label).props.onClick() })
}

beforeEach(() => {
  clearSuckerGroups()
  mocks.resolveSuckers.mockReset().mockResolvedValue([{ peerChainId: 1, projectId: 42n }, { peerChainId: 10, projectId: 84n }])
  mocks.account = ACCOUNT
  mocks.saved = null
  mocks.claim.mockResolvedValue([call(1, 42), call(10, 84, 2)])
  mocks.auto.mockResolvedValue([call(1, 42, 1, true), call(1, 42, 2, true), call(10, 84, 3, true)])
  mocks.allocation.mockResolvedValue(call(1, 42, 1, true))
  mocks.invalidate.mockResolvedValue(undefined)
  mocks.run.mockImplementation(async ({ calls }) => ({ id: 'batch-1', status: 'complete', account: ACCOUNT, calls: calls ?? mocks.saved!.calls }))
})

describe('aggregate token action reviews', () => {
  it('wallet-action:claim-project-token-credits honors selected local project mappings and shows each claim amount before submission', async () => {
    const renderer = await render()
    await click(renderer, 'Claim credits as ERC-20')
    const checkboxes = renderer.root.findAllByType('input')
    await act(async () => { checkboxes[0].props.onChange() })
    mocks.claim.mockResolvedValueOnce([call(10, 84, 2)])
    await click(renderer, 'Review selected chains')
    expect(mocks.claim).toHaveBeenCalledWith([[10, 84]], ACCOUNT)
    expect(text(renderer.root)).toContain('Project 84')
    expect(text(renderer.root)).toContain('2 TWO')
    expect(mocks.run).toHaveBeenCalledWith(expect.objectContaining({
      action: 'claim-credits', account: ACCOUNT, calls: [call(10, 84, 2)], reverify: mocks.reverifyClaim,
    }))
    expect(text(renderer.root)).toContain('All selected credits are now ERC-20')
  })

  it('refuses an Optimism project the onchain registry does not link, before reading any claim', async () => {
    mocks.resolveSuckers.mockResolvedValue([{ peerChainId: 1, projectId: 42n }])
    const renderer = await render()
    await click(renderer, 'Claim credits as ERC-20')
    await click(renderer, 'Review selected chains')
    expect(text(renderer.root)).toContain("The Optimism project listed here isn't linked onchain.")
    expect(mocks.claim).not.toHaveBeenCalled()
    expect(mocks.run).not.toHaveBeenCalled()
  })

  it('checks against the page\'s own deployment, not the first listed one', async () => {
    mocks.resolveSuckers.mockResolvedValue([{ peerChainId: 10, projectId: 84n }])
    const renderer = await render(false, chains[1])
    await click(renderer, 'Claim credits as ERC-20')
    await click(renderer, 'Review selected chains')
    expect(mocks.resolveSuckers).toHaveBeenCalledWith(expect.objectContaining({ chainId: 10, projectId: 84n }))
    expect(text(renderer.root)).toContain("The Ethereum project listed here isn't linked onchain.")
    expect(mocks.claim).not.toHaveBeenCalled()
  })

  it('refuses a single remote allocation the onchain registry does not link', async () => {
    mocks.resolveSuckers.mockResolvedValue([{ peerChainId: 1, projectId: 42n }])
    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => { renderer = TestRenderer.create(createElement(AutoIssueAllocation,
      { home: chains[0], chainId: 10, projectId: 84, stageId: '1', beneficiary: BENEFICIARY })) })
    await click(renderer, 'Distribute')
    expect(text(renderer.root)).toContain("The Optimism project listed here isn't linked onchain.")
    expect(mocks.allocation).not.toHaveBeenCalled()
  })

  it('resumes persisted claims without rebuilding changed credit balances', async () => {
    mocks.saved = { id: 'batch-1', status: 'pending', account: ACCOUNT, calls: [call(1, 42), call(10, 84, 2)] }
    const renderer = await render()
    expect(text(renderer.root)).toContain('Confirm claims')
    await clickLast(renderer, 'Resume')
    expect(mocks.claim).not.toHaveBeenCalled()
    expect(mocks.run.mock.calls[0][0].calls).toEqual(mocks.saved.calls)
    expect(mocks.run.mock.calls[0][0].expectedBatchId).toBe('batch-1')
    expect(mocks.run.mock.calls[0][0].reverify).toBe(mocks.reverifyClaim)
  })

  it('does not label a still-pending batch complete', async () => {
    const renderer = await render()
    await click(renderer, 'Claim credits as ERC-20')
    mocks.run.mockImplementation(async ({ calls }) => ({ id: 'batch-1', status: 'pending', account: ACCOUNT, calls }))
    await click(renderer, 'Review selected chains')
    expect(text(renderer.root)).toContain('remaining calls')
    expect(text(renderer.root)).not.toContain('All selected credits are now ERC-20')
    expect(mocks.invalidate).not.toHaveBeenCalled()
  })

  it("keeps the batch's own line when it comes back pending, so a scan still reading says so", async () => {
    const renderer = await render()
    await click(renderer, 'Claim credits as ERC-20')
    const line = "This Safe proposal's history is still being read. Check this batch again to continue."
    mocks.run.mockImplementation(async ({ calls, onProgress }) => {
      onProgress({ message: line, completed: 0, total: 2, round: 1, rounds: 1 })
      return { id: 'batch-1', status: 'pending', account: ACCOUNT, calls }
    })
    await click(renderer, 'Review selected chains')
    expect(text(renderer.root)).toContain(line)
    expect(text(renderer.root)).not.toContain('remaining calls')
  })

  it('shows a different batch saved by another tab before allowing its recovery', async () => {
    const renderer = await render()
    await click(renderer, 'Claim credits as ERC-20')
    // Another tab saves its batch while this review is prepared: the review's start finds it.
    mocks.claim.mockImplementationOnce(async () => {
      mocks.saved = { id: 'batch-2', status: 'pending', account: ACCOUNT, calls: [call(10, 84, 9)] }
      return [call(1, 42)]
    })
    await click(renderer, 'Review selected chains')
    // The saved batch is never started for it: its own button shows it first.
    await clickLast(renderer, 'Resume')
    expect(mocks.run).not.toHaveBeenCalled()
    expect(text(renderer.root)).toContain('9 TWO')
    expect(text(renderer.root)).toContain('different calls')
    await clickLast(renderer, 'Resume')
    expect(mocks.run).toHaveBeenCalledOnce()
    expect(mocks.run.mock.calls[0][0].calls).toEqual(mocks.saved!.calls)
    expect(mocks.run.mock.calls[0][0].expectedBatchId).toBe('batch-2')
  })

  it('retains the displayed recovery ID if another tab completes that batch before submission', async () => {
    mocks.saved = { id: 'batch-1', status: 'pending', account: ACCOUNT, calls: [call(1, 42)] }
    const renderer = await render()
    mocks.saved = null
    mocks.run.mockRejectedValueOnce(new Error('The original batch already completed.'))
    await clickLast(renderer, 'Resume')
    expect(mocks.run.mock.calls[0][0].expectedBatchId).toBe('batch-1')
    expect(mocks.run.mock.calls[0][0].calls).toEqual([call(1, 42)])
    expect(text(renderer.root)).toContain('already completed')
    expect(mocks.claim).not.toHaveBeenCalled()
  })

  it('wallet-action:auto-issue-tokens retains every same-chain beneficiary call in the auto-issuance review', async () => {
    const renderer = await render(true)
    await click(renderer, 'Distribute unlocked allocations')
    await click(renderer, 'Review selected chains')
    expect(mocks.auto).toHaveBeenCalledWith(chains, ACCOUNT)
    expect(text(renderer.root)).toContain(BENEFICIARY)
    expect(text(renderer.root)).toContain(OTHER)
    expect(mocks.run.mock.calls[0][0].calls).toHaveLength(3)
    expect(mocks.run.mock.calls[0][0].calls.map((item: { chainId: number }) => item.chainId)).toEqual([1, 1, 10])
    expect(mocks.run.mock.calls[0][0].reverify).toBe(mocks.reverifyAuto)
  })

  it('routes an individual row into its already-pending aggregate instead of writing around it', async () => {
    const original = [call(1, 42, 1, true), call(1, 42, 2, true), call(10, 84, 3, true)]
    mocks.saved = { id: 'aggregate', status: 'pending', account: ACCOUNT, calls: original }
    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => { renderer = TestRenderer.create(createElement(AutoIssueAllocation,
      { home: chains[0], chainId: 1, projectId: 42, stageId: '1', beneficiary: BENEFICIARY })) })
    expect(text(renderer.root)).not.toContain('Confirm auto issuance')
    await click(renderer, 'Resume')
    expect(text(renderer.root)).toContain('Project 84')
    await clickLast(renderer, 'Resume')
    expect(mocks.allocation).not.toHaveBeenCalled()
    expect(mocks.auto).not.toHaveBeenCalled()
    expect(mocks.run).toHaveBeenCalledWith(expect.objectContaining({
      action: 'auto-issuance', expectedBatchId: 'aggregate', calls: original,
    }))
  })

  it('clears an abandoned local review so live amounts can be prepared again', async () => {
    const renderer = await render()
    await click(renderer, 'Claim credits as ERC-20')
    mocks.run.mockRejectedValueOnce(new Error('Wallet rejected before submission.'))
    await click(renderer, 'Review selected chains')
    expect(text(renderer.root)).toContain('Review selected chains')
    expect(text(renderer.root)).not.toContain('Resume')
    mocks.claim.mockResolvedValueOnce([call(1, 42, 8)])
    await click(renderer, 'Review selected chains')
    expect(mocks.run.mock.calls[1][0].calls).toEqual([call(1, 42, 8)])
    expect(mocks.run.mock.calls[1][0].expectedBatchId).toBeUndefined()
  })

  it('shows the line and Discard in place of the error when its Relayr round can only be discarded, and then returns to a fresh review', async () => {
    mocks.saved = { id: 'batch-1', status: 'pending', account: ACCOUNT, calls: [call(1, 42), call(10, 84, 2)] }
    mocks.run.mockRejectedValueOnce(new RelayrDiscardError('project-batch:batch-1:0', 'ran'))
    const renderer = await render()
    await clickLast(renderer, 'Resume')
    expect(text(renderer.root).match(/may already have run/g)).toHaveLength(1)
    expect(last(renderer, 'Resume').props.disabled).toBe(true)
    // Discard abandons the saved batch, so its calls go out again only after a fresh review (ruling R114 (f)).
    mocks.discard.mockImplementation(async () => { mocks.saved = null })
    await act(async () => { await button(renderer, 'Discard').props.onClick() })
    expect(mocks.discard).toHaveBeenCalledWith('project-batch:batch-1:0')
    expect(text(renderer.root)).not.toContain('may already have run')
    expect(last(renderer, 'Resume')).toBeUndefined()
    expect(text(renderer.root)).toContain('Review selected chains')
    expect(mocks.run).toHaveBeenCalledOnce()
  })

  it('refuses recovery with a wallet different from the original batch account', async () => {
    mocks.saved = { id: 'batch-1', status: 'pending', account: OTHER, calls: [call(1, 42, 1, true)] }
    const renderer = await render(true)
    await clickLast(renderer, 'Resume')
    expect(mocks.run).not.toHaveBeenCalled()
    expect(text(renderer.root)).toContain('wallet that started')
  })
})
