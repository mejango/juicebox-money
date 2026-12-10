// @vitest-environment jsdom
import { act, Profiler, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { createConfig, getPublicClient } from '@wagmi/core'
import { WagmiProvider } from 'wagmi'
import { custom, encodeFunctionData, parseAbi, parseEther, toHex, type Address, type Hash } from 'viem'
import { mainnet, base } from 'viem/chains'
import { expect, it, vi } from 'vitest'
import { HELD_AWAY_SUCCESS_LINE, type SavedAttempt, type WriteHoldClient } from '@bananapus/nana-sdk-core/review'
import { jbMultiTerminalAbi } from '@bananapus/nana-sdk-core'
import { writeHolds } from '@/lib/write-holds'
import HeldWritesList from '@/components/ui/HeldWritesList'
import SavedAttemptRecovery from '@/components/ui/SavedAttemptRecovery'

vi.mock('@/providers/Providers', () => ({ get wagmiConfig() { return config } }))
vi.mock('@/lib/chains', () => ({ SUPPORTED_CHAINS: [{ id: 1 }, { id: 8453 }] }))

const account: Address = '0x1111111111111111111111111111111111111111'
const otherAccount: Address = '0x2222222222222222222222222222222222222222'
const hash = `0x${'12'.repeat(32)}` as Hash
const block = { number: '0x20', hash: `0x${'ab'.repeat(32)}`, timestamp: '0x10' }
const value = parseEther('0.01')
const payments = [
  { name: 'direct ETH shop payment', chainId: 1, to: '0x130f5dd2bd8805443cf41755253d778a75a67f53' as Address, value,
    data: encodeFunctionData({ abi: jbMultiTerminalAbi, functionName: 'pay', args: [13n, '0x000000000000000000000000000000000000EEEe', value, account, 0n, '', '0x1234'] }) },
  { name: 'Relayr funding', chainId: 8453, to: '0x3333333333333333333333333333333333333333' as Address, value,
    data: encodeFunctionData({ abi: parseAbi(['function prepayment(bytes16,uint40)']), args: ['0x0123456789abcdef0123456789abcdef', 2000000000] }) },
] as const

function chainRpc(id: number) {
  const payment = payments.find(payment => payment.chainId === id)!
  const mined = { from: account, to: payment.to, blockHash: block.hash, blockNumber: block.number, transactionIndex: '0x0' }
  return vi.fn(async ({ method }: { method: string }) => {
    switch (method) {
      case 'eth_chainId': return toHex(id)
      case 'eth_getBlockByNumber': return block
      case 'eth_blockNumber': return block.number
      case 'eth_getTransactionCount': return '0x1'
      case 'eth_getTransactionByHash': return { ...mined, hash, chainId: toHex(id), input: payment.data, value: toHex(payment.value), nonce: '0x1' }
      case 'eth_getTransactionReceipt': return await receiptAvailable && { ...mined, transactionHash: hash, status: '0x1', logs: [] }
      default: throw new Error(`Unexpected RPC ${method}`)
    }
  })
}

let receiptAvailable: Promise<boolean>
const rpc = { 1: chainRpc(1), 8453: chainRpc(8453) }
const config = createConfig({ chains: [mainnet, base], transports: {
  [mainnet.id]: custom({ request: rpc[1] }, { retryCount: 0 }),
  [base.id]: custom({ request: rpc[8453] }, { retryCount: 0 }),
}})

it.each(payments)('keeps the stored $name responsive and follows its canonical receipt', async payment => {
  const receipt = Promise.withResolvers<boolean>()
  receiptAvailable = receipt.promise
  const namespace = `payment-${payment.chainId}`
  const call = { to: payment.to, data: payment.data, value: payment.value }
  const hold = writeHolds.open({ chainId: payment.chainId, account, safe: false, namespace, call })
  const client = getPublicClient(config, { chainId: payment.chainId }) as WriteHoldClient
  await hold.send(client, async gate => { await gate.beforeSend(); gate.afterSubmit(hash) })
  expect(Object.values(localStorage).some(raw => raw.includes(hash))).toBe(true)
  const host = document.createElement('div')
  const root = createRoot(host)
  const reads = rpc[payment.chainId]
  const otherReads = rpc[payment.chainId === 1 ? 8453 : 1]
  let commits = 0
  let beats = 0
  const beat = setInterval(() => beats++, 1)
  const clicked = vi.fn()
  const attempt: SavedAttempt<never> = { chainId: payment.chainId, account, namespaces: [namespace], call, saved: { started: true, hash },
    confirmRetirable: async () => false, authenticate: async () => ({ result: 'unknown' }) }
  const render = async (contents: ReactNode) => act(async () => root.render(<WagmiProvider config={config}>
    <Profiler id="held" onRender={() => {
      // Bound the original synchronous loop so this regression fails without hanging CI.
      if (++commits > 25) throw new Error(`Observer loop: ${commits} commits, ${beats} heartbeats, ${reads.mock.calls.length} RPCs`)
    }}>{contents}</Profiler>
    <button onClick={clicked}>Dismiss</button>
  </WagmiProvider>))
  try {
    const pending = <><HeldWritesList account={account} />{payment.chainId === base.id &&
      <SavedAttemptRecovery attempt={attempt} checkNext="Review funding" onFollow={vi.fn()} onRetired={vi.fn()} />}</>
    await render(pending)
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); host.querySelector('button')!.click() })
    expect(host.querySelector('[data-phase="confirming"]')).toBeTruthy()
    expect(clicked).toHaveBeenCalledOnce()
    expect(beats).toBeGreaterThan(0)
    expect(commits).toBeLessThan(10)
    // A wallet/account switch followed by a disconnect releases its UI subscriptions.
    await render(<HeldWritesList account={otherAccount} />)
    expect(host.querySelector('[data-phase]')).toBeNull()
    await render(null)
    await render(<HeldWritesList account={account} />)
    expect(host.querySelector('[data-phase="confirming"]')).toBeTruthy()
    await act(async () => { receipt.resolve(true) })
    expect(host.textContent).toContain(HELD_AWAY_SUCCESS_LINE)
    expect(hold.peek()).toMatchObject({ status: 'clear', settled: { hash, result: 'success' } })
    expect(otherReads).not.toHaveBeenCalled()
  } finally {
    receipt.resolve(true)
    clearInterval(beat)
    await act(async () => root.unmount())
  }
})
