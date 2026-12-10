// @vitest-environment jsdom

import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import { TokenEditor } from '@/components/project/AuthorityEditsCard'
import { ReviewOpenContext } from '@/components/ui/reviewOpen'
import { runAuthorityCalls, type AuthorityResult } from '@/lib/authority'
import type { RelayrProgress } from '@/lib/relayr'
import { deploymentChains, deploymentExecution, deploymentFeeHash, submittedDeploymentFee } from '@/app/tall-confirm-proof/deployment-fixture'

vi.mock('@/providers/Providers', () => ({ wagmiConfig: {}, SUPPORTED_CHAINS: [] }))
vi.mock('@/lib/authority', async original => ({ ...await original<typeof import('@/lib/authority')>(), runAuthorityCalls: vi.fn() }))

describe('ERC-20 deployment review', () => {
  it('updates the original dialog for each proven chain and keeps a single funding summary', async () => {
    const completed = Promise.withResolvers<AuthorityResult>()
    vi.mocked(runAuthorityCalls).mockReturnValue(completed.promise)
    const account = '0x1111111111111111111111111111111111111111' as const
    const rows = deploymentChains.map((project, index) => ({ ...project, projectId: index + 1, indexedAuthority: account,
      authority: account, controller: account, uri: null, token: null, tokenName: null, tokenSymbol: null, error: null }))
    const host = document.body.appendChild(document.createElement('div'))
    const root = createRoot(host)
    const onDone = vi.fn()
    try {
      // Reopened after the global review closed, so there is no open-to-closed transition to observe.
      await act(async () => root.render(<ReviewOpenContext.Provider value={false}>
        <TokenEditor rows={rows} fallbackName="Juicebox SOS" onDone={onDone} onCancel={() => {}} />
      </ReviewOpenContext.Provider>))
      const symbol = host.querySelectorAll<HTMLInputElement>('input[type=text]')[1]
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(symbol, 'SOS')
        symbol.dispatchEvent(new Event('input', { bubbles: true }))
      })
      const deploy = [...host.querySelectorAll('button')].find(button => button.textContent === 'Deploy ERC-20 token')!
      await act(async () => deploy.click())
      expect(runAuthorityCalls).toHaveBeenCalledOnce()
      const run = vi.mocked(runAuthorityCalls).mock.calls[0][0]
      expect(run.calls.map(call => call.chainId)).toEqual(deploymentChains.map(chain => chain.chainId))
      const progress = (event: RelayrProgress) => act(async () => run.onProgress?.({
        kind: 'relayr', message: 'Funding status from the transport', relayrProgress: { callIndexes: [0, 1, 2, 3], event },
      }))
      const dialog = document.querySelector<HTMLDialogElement>('dialog[open]')!
      const checkRows = (labels: string[]) => {
        const items = dialog.querySelectorAll('li')
        expect(items.length).toBeGreaterThanOrEqual(deploymentChains.length)
        deploymentChains.forEach(({ name }, index) => {
          expect(items[index].textContent).toContain(`Deploy the ERC-20 on ${name}`)
          expect(items[index].textContent).toContain(labels[index])
          expect(items[index].dataset.state === 'complete').toBe(labels[index] === 'Confirmed')
        })
      }
      await progress(submittedDeploymentFee)
      checkRows(['Pending', 'Pending', 'Pending', 'Pending'])
      expect(dialog.querySelectorAll('img[src="/assets/orange-juice-yoyo.webp"]')).toHaveLength(1)
      const fee = dialog.querySelector<HTMLAnchorElement>('a[aria-label="View payment on Ethereum"]')!
      expect(fee.textContent).toBe('View transaction')
      expect(fee.href).toBe(`https://etherscan.io/tx/${deploymentFeeHash}`)
      expect(dialog.textContent).not.toContain(deploymentFeeHash)
      expect(dialog.textContent).not.toContain('Funding status from the transport')
      expect(dialog.querySelectorAll('[role=status]')).toHaveLength(1)
      expect(dialog.querySelector('[role=status]')?.textContent).toContain('Payment submitted on Ethereum.')
      await progress(deploymentExecution([8453], [8453, 42161]))
      checkRows(['Pending', 'Confirmed', 'Confirming', 'Pending'])
      const baseTx = dialog.querySelector<HTMLAnchorElement>('a[aria-label="View confirmed transaction on Base"]')!
      const arbitrumTx = dialog.querySelector<HTMLAnchorElement>('a[aria-label="View reported transaction on Arbitrum"]')!
      expect(baseTx.href).toBe(`https://basescan.org/tx/0x${(8453).toString(16).padStart(64, '0')}`)
      expect(arbitrumTx.href).toBe(`https://arbiscan.io/tx/0x${(42161).toString(16).padStart(64, '0')}`)
      await progress(deploymentExecution([8453, 42161], [1, 8453, 42161, 10]))
      checkRows(['Confirming', 'Confirmed', 'Confirmed', 'Confirming'])
      expect(onDone).not.toHaveBeenCalled()
      await act(async () => completed.resolve({ safeResults: [], directResults: [], relayrGroups: 1, relayrResults: [] }))
      expect(dialog.querySelector('h2')?.textContent).toBe('ERC-20 deployed')
      expect(dialog.querySelector('img[src="/assets/orange-juice-yoyo.webp"]')).toBeNull()
      expect(onDone).toHaveBeenCalledOnce()
    } finally {
      await act(async () => root.unmount())
      host.remove()
    }
  })
})
