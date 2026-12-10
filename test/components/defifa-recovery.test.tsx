// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { erc20Abi, erc721Abi, TransactionNotFoundError, type Address, type Hex } from 'viem'
import { jbMultiTerminalAbi } from '@bananapus/nana-sdk-core'
import { DefifaNftTransactionRevertedError } from '@bananapus/nana-sdk-core/v6'
import { DefifaRecovery } from '@/components/project/DefifaRecovery'
import { defifaWriteNamespace, readDefifaWriteRecovery, type DefifaWriteAction } from '@/lib/defifa-write-recovery'
import { writeHolds } from '@/lib/write-holds'
import { encodeFunctionData } from 'viem'
import type { TxRequest } from '@/lib/reviewed-call'

const ACCOUNT = '0x1111111111111111111111111111111111111111' as Address
const HOOK = '0x2222222222222222222222222222222222222222' as Address
const RECIPIENT = '0x3333333333333333333333333333333333333333' as Address
const HASH = `0x${'a'.repeat(64)}` as Hex
const EXECUTION = `0x${'b'.repeat(64)}` as Hex
const scope = { chainId: 8453, projectId: 27, account: ACCOUNT, action: 'transfer' as DefifaWriteAction }
const request: TxRequest = { chainId: 8453, address: HOOK, abi: erc721Abi, functionName: 'safeTransferFrom', args: [ACCOUNT, RECIPIENT, 123n] }
const m = vi.hoisted(() => ({ transaction: vi.fn(), receipt: vi.fn(), restore: vi.fn(), verify: vi.fn(), approval: vi.fn(), safe: vi.fn(), reported: vi.fn() }))
// One client, as wagmi gives: the node knows the saved hash and it hasn't been mined yet.
const client = vi.hoisted(() => ({} as Record<string, unknown>))
vi.mock('wagmi', () => ({ usePublicClient: () => Object.assign(client, {
  getTransactionReceipt: m.receipt,
  getChainId: async () => 8453,
  getBlockNumber: async () => 100n,
  getTransactionCount: async () => 3,
  getBlock: async () => ({ number: 100n, hash: `0x${'f1'.repeat(32)}`, timestamp: 1n }),
  getTransaction: m.transaction,
}) }))
vi.mock('@bananapus/nana-sdk-core/v6', async original => ({ ...await original(), restoreDefifaNftReceiptContext: m.restore, verifyDefifaNftTransaction: m.verify }))
vi.mock('@bananapus/nana-sdk-core/review', async original => ({ ...await original(), verifyReviewedWriteReceipt: m.approval }))
vi.mock('@/lib/safe-connector', () => ({ waitForSafeExecutionHash: m.safe, reportedSafeExecution: m.reported }))

let root: Root | undefined
let host: HTMLDivElement
let queries: QueryClient
const settle = async () => { for (let i = 0; i < 5; i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) }) }
const render = async (account = ACCOUNT, action: DefifaWriteAction = 'transfer') => {
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  queries = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  await act(async () => root!.render(<QueryClientProvider client={queries}><DefifaRecovery chainId={8453} projectId={27} account={account} hook={HOOK} actions={[action]} active={false}><p>Fresh NFT controls</p></DefifaRecovery></QueryClientProvider>))
  await settle()
}
/** A Defifa write as a reviewed run sends it: under the SDK hold of its namespace, its wallet reply saved when it returned one. */
const save = async (known = true, safe = false, action: DefifaWriteAction = 'transfer', client: Record<string, unknown> = {}, payment?: TxRequest) => {
  const sent = payment ?? (action === 'pay' ? { ...request, abi: erc20Abi, functionName: 'approve', args: [RECIPIENT, 7n] } as TxRequest : request)
  const hold = writeHolds.open({ chainId: 8453, account: ACCOUNT, safe, namespace: defifaWriteNamespace({ ...scope, action }),
    call: { to: sent.address, data: encodeFunctionData(sent as never), value: 0n } })
  await hold.send({ getChainId: async () => 8453, getBlockNumber: async () => 100n, getTransactionCount: async () => 3, ...client } as never, async gate => {
    await gate.beforeSend()
    if (!known) throw new Error('The wallet reply was lost.')
    gate.afterSubmit(HASH)
    return HASH
  }).catch(() => undefined)
}
const click = async () => { await act(async () => host.querySelector<HTMLButtonElement>('button')!.click()); await settle() }
beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal('navigator', { locks: { request: (_key: string, _options: unknown, run: (lock: object) => Promise<unknown>) => run({}) } })
  m.transaction.mockReset().mockImplementation(async ({ hash }: { hash: Hex }) => ({ hash, from: ACCOUNT, nonce: 0, blockNumber: null }))
  m.receipt.mockReset().mockResolvedValue({ transactionHash: HASH, blockNumber: 50n })
  m.restore.mockReset().mockResolvedValue({ hook: HOOK, implementation: HOOK, account: ACCOUNT, transaction: request })
  m.verify.mockReset().mockResolvedValue(undefined)
  m.approval.mockReset().mockResolvedValue('success')
  m.safe.mockReset().mockResolvedValue(EXECUTION)
  m.reported.mockReset().mockResolvedValue(null)
})
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = undefined; queries?.clear(); document.body.innerHTML = ''; localStorage.clear() })

describe('original native action recovery', () => {
  it('holds a hashless write across unmount and reload, with one line and the exit', async () => {
    await save(false); await render()
    expect(host.textContent).toContain("Your earlier NFT transfer hasn't confirmed yet. Check your wallet.")
    expect(host.textContent).not.toContain('Fresh NFT controls')
    expect(host.querySelector('input')).toBeNull()
    expect([...host.querySelectorAll('button')].map(button => button.textContent)).toEqual(['I checked my wallet'])
    await act(async () => root!.unmount()); root = undefined
    await render()
    expect(host.textContent).toContain("Your earlier NFT transfer hasn't confirmed yet.")
    expect(readDefifaWriteRecovery(scope)?.hash).toBeUndefined()
    expect(m.verify).not.toHaveBeenCalled()
    await click()
    expect(readDefifaWriteRecovery(scope)).toBeNull()
    expect(host.textContent).toContain('Fresh NFT controls')
  })

  it('offers the checked-wallet exit for a Safe reservation with no hash', async () => {
    await save(false, true); await render()
    expect([...host.querySelectorAll('button')].map(button => button.textContent)).toEqual(['I checked my wallet'])
    await click()
    expect(readDefifaWriteRecovery(scope)).toBeNull()
    expect(host.textContent).toContain('Fresh NFT controls')
  })

  /** A hash the node never sees, saved with the account's nonce: held, and its exit due 30 minutes after the wallet returned it. */
  const saveUnseen = async () => {
    m.transaction.mockImplementation(async ({ hash }: { hash: Hex }) => { throw new TransactionNotFoundError({ hash }) })
    await save(true, false, 'transfer', { getTransaction: m.transaction })
  }
  const buttons = () => [...host.querySelectorAll('button')].map(button => button.textContent)

  it('rechecks the hold while shown, so an exit that becomes due appears and releases', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    try {
      await saveUnseen(); await render()
      expect(buttons()).toEqual(['Check original transaction'])
      vi.setSystemTime(Date.now() + 31 * 60_000)
      // The view reads again on focus; while it follows the write its follower makes the timed reads.
      await act(async () => { window.dispatchEvent(new Event('focus')) }); await settle()
      expect(host.textContent).toContain("This transaction can't be checked onchain.")
      expect(buttons()).toContain('I checked my wallet')
      await act(async () => [...host.querySelectorAll('button')].find(button => button.textContent === 'I checked my wallet')!.click()); await settle()
      expect(readDefifaWriteRecovery(scope)).toBeNull()
      expect(host.textContent).toContain('Fresh NFT controls')
    } finally {
      vi.useRealTimers()
    }
  })

  it('refreshes the hold after a manual check', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      await saveUnseen(); m.verify.mockRejectedValue(new Error('RPC unavailable')); await render()
      expect(buttons()).toEqual(['Check original transaction'])
      vi.setSystemTime(Date.now() + 31 * 60_000)
      await click()
      expect(host.textContent).toContain('RPC unavailable')
      expect(buttons()).toContain('I checked my wallet')
    } finally {
      vi.useRealTimers()
    }
  })

  it('gives a saved hash still pending one line and no exit', async () => {
    await save(); await render()
    // The SDK view's one line for a write the wallet just sent.
    expect(host.textContent).toContain('Confirming your transaction.')
    expect([...host.querySelectorAll('button')].map(button => button.textContent)).toEqual(['Check original transaction'])
  })

  it('recovers the known original request without a new quote and releases only after native proof', async () => {
    await save(); await render(); await click()
    expect(m.receipt).toHaveBeenCalledWith({ hash: HASH })
    expect(m.restore.mock.calls[0][1]).toMatchObject({ chainId: 8453, projectId: 27n, record: { hash: HASH }, expectedHook: HOOK })
    expect(m.verify).toHaveBeenCalledOnce()
    expect(readDefifaWriteRecovery(scope)).toBeNull()
    expect(host.textContent).toContain('Fresh NFT controls')
    expect(host.querySelector('a')?.href).toContain(HASH)
  })

  it('offers sharing when the recovered transaction verifies as a payment', async () => {
    const paid = { ...request, abi: jbMultiTerminalAbi, functionName: 'pay', args: [27n, RECIPIENT, 1n, ACCOUNT, 0n, '', '0x'] }
    m.restore.mockResolvedValue({ hook: HOOK, implementation: HOOK, account: ACCOUNT, transaction: paid })
    await save(true, false, 'pay', {}, paid); await render(ACCOUNT, 'pay'); await click()
    expect(host.textContent).toContain('Share payment')
    expect(host.querySelector('a')?.href).toContain(HASH)
  })

  it('retains the exact record on proof outages and permits only read-only rechecks', async () => {
    await save(); m.verify.mockRejectedValue(new Error('RPC unavailable')); await render(); await click()
    expect(host.textContent).toContain('RPC unavailable')
    expect(host.textContent).not.toContain('Fresh NFT controls')
    expect(readDefifaWriteRecovery(scope)?.hash).toBe(HASH)
    m.verify.mockResolvedValue(undefined); await click()
    expect(m.verify).toHaveBeenCalledTimes(2)
    expect(readDefifaWriteRecovery(scope)).toBeNull()
  })

  it('releases an authenticated finalized revert and preserves the original failed link', async () => {
    await save(); m.verify.mockRejectedValue(new DefifaNftTransactionRevertedError(HASH, 8453)); await render(); await click()
    expect(readDefifaWriteRecovery(scope)).toBeNull()
    expect(host.textContent).toContain('Original transaction failed onchain')
    expect(host.textContent).not.toContain('Share payment')
    expect(host.querySelector('a')?.href).toContain(HASH)
  })

  it('keeps proposal and actual execution identities separate for Safe recovery', async () => {
    await save(true, true)
    let execute!: (hash: typeof EXECUTION) => void
    let mine!: (receipt: { transactionHash: typeof EXECUTION; blockNumber: bigint }) => void
    m.safe.mockImplementationOnce(() => new Promise(resolve => { execute = resolve }))
    const executionReceipt = new Promise(resolve => { mine = resolve })
    m.receipt.mockImplementation(async ({ hash }) => {
      if (hash === EXECUTION) return executionReceipt
      throw new Error('The proposal has no onchain receipt.')
    })
    await render(); await click()
    expect(host.querySelector('picture')).toBeNull()
    await act(async () => execute(EXECUTION))
    expect(host.querySelector('picture')?.nextElementSibling?.textContent).toContain('Checking the original transaction onchain')
    await act(async () => mine({ transactionHash: EXECUTION, blockNumber: 50n }))
    await settle()
    expect(host.querySelector('picture')).toBeNull()
    expect(m.safe.mock.calls[0].slice(0, 2)).toEqual([8453, HASH])
    expect(m.receipt).toHaveBeenCalledWith({ hash: EXECUTION })
    expect(m.restore.mock.calls[0][1].record.hash).toBe(HASH)
    expect(host.querySelector('a')?.href).toContain(EXECUTION)
  })

  it('aborts Safe execution lookup on unmount while retaining the original saved proposal', async () => {
    let signal!: AbortSignal
    m.safe.mockImplementation((_chain: number, _hash: Hex, options: { signal: AbortSignal }) => new Promise((_resolve, reject) => {
      signal = options.signal
      signal.addEventListener('abort', () => reject(new Error('Lookup aborted')), { once: true })
    }))
    await save(true, true); await render(); await click()
    expect(signal.aborted).toBe(false)
    await act(async () => root!.unmount()); root = undefined
    await settle()
    expect(signal.aborted).toBe(true)
    expect(readDefifaWriteRecovery(scope)?.hash).toBe(HASH)
    // No execution's receipt was read (the write hold only asks whether the reply ran at once).
    expect(m.receipt).not.toHaveBeenCalledWith({ hash: EXECUTION })
    expect(m.verify).not.toHaveBeenCalled()
  })

  it('does not display an old account’s proof as the newly connected account’s success', async () => {
    let finish!: () => void
    m.verify.mockImplementation(() => new Promise<void>(resolve => { finish = resolve }))
    await save(); await render(); await click()
    expect(readDefifaWriteRecovery(scope)).not.toBeNull()
    await act(async () => root!.render(<QueryClientProvider client={queries}><DefifaRecovery chainId={8453} projectId={27} account={RECIPIENT} hook={HOOK} actions={['transfer']} active={false}><p>Fresh NFT controls</p></DefifaRecovery></QueryClientProvider>))
    await settle()
    await act(async () => finish()); await settle()
    expect(readDefifaWriteRecovery(scope)).toBeNull()
    expect(host.textContent).toContain('Fresh NFT controls')
    expect(host.textContent).not.toContain('Original transaction verified')
  })

  it('surfaces corrupt saved evidence rather than guessing an empty journal', async () => {
    await save()
    vi.spyOn(Storage.prototype, 'getItem').mockReturnValue('{broken')
    await render()
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    expect(host.textContent).toContain('Retry saved action')
    expect(host.textContent).not.toContain('Fresh NFT controls')
  })

  it('verifies a saved failed approval separately without claiming the NFT operation succeeded', async () => {
    await save(true, false, 'pay'); m.approval.mockResolvedValue('failed'); await render(ACCOUNT, 'pay'); await click()
    expect(m.approval).toHaveBeenCalledOnce()
    expect(m.restore).not.toHaveBeenCalled()
    expect(m.verify).not.toHaveBeenCalled()
    expect(readDefifaWriteRecovery({ ...scope, action: 'pay' })).toBeNull()
    expect(host.textContent).toContain('Original transaction failed onchain')
    expect(host.textContent).not.toContain('Share payment')
  })
})
