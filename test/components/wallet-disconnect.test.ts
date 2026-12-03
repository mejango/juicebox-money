// @vitest-environment jsdom
import { createElement } from 'react'
import TestRenderer, { act } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'

const disconnectAsync = vi.hoisted(() => vi.fn())
vi.mock('wagmi', () => ({
  useAccount: () => ({ address: '0x1234567890abcdef1234567890abcdef12345678', isConnected: true }),
  useConnect: () => ({ connectAsync: vi.fn(), connectors: [] }),
  useDisconnect: () => ({ disconnectAsync }),
}))
vi.mock('@/providers/Providers', () => ({ IS_DETERMINISTIC_BROWSER: false }))

const { useWallet } = await import('@/hooks/useWallet')

const roots: TestRenderer.ReactTestRenderer[] = []
afterEach(async () => { await act(async () => { for (const root of roots.splice(0)) root.unmount() }) })
async function walletHook() {
  let wallet: ReturnType<typeof useWallet> | undefined
  function Probe() {
    wallet = useWallet()
    return null
  }
  await act(async () => { roots.push(TestRenderer.create(createElement(Probe))) })
  return wallet!
}

it('joins a second sign-out to the one under way, and allows another after it', async () => {
  let complete!: () => void
  disconnectAsync.mockReset().mockImplementationOnce(() => new Promise<void>(resolve => { complete = resolve }))
  const wallet = await walletHook()
  const first = wallet.disconnect()
  const second = wallet.disconnect()
  expect(disconnectAsync).toHaveBeenCalledOnce()
  complete()
  await Promise.all([first, second])
  disconnectAsync.mockRejectedValueOnce(new Error('Local reset failed'))
  await expect(wallet.disconnect()).rejects.toThrow('Local reset failed')
  expect(disconnectAsync).toHaveBeenCalledTimes(2)
})
