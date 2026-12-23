// @vitest-environment jsdom

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('wagmi', () => ({
  useAccount: () => ({ address: undefined, chainId: 1 }),
}))
vi.mock('next/image', () => ({
  default: (props: Record<string, unknown>) => createElement('img', { ...props, src: 'asset' }),
}))

import { TransactionReviewProvider } from '@/components/TransactionReviewProvider'
import {
  requireFundingChainSelection,
  TransactionReviewCancelledError,
} from '@/lib/transaction-review'
import { chooseSafeNonce } from '@/lib/safe-nonce-choice'
import { requireReview } from '../support/prompt-review'

const OPTIONS = [
  { chainId: 1, label: 'Ethereum · 0.002 ETH' },
  { chainId: 8453, label: 'Base · 0.001 ETH' },
]
let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  act(() => root.render(<TransactionReviewProvider>{null}</TransactionReviewProvider>))
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

function button(label: string) {
  const found = Array.from(document.querySelectorAll<HTMLButtonElement>('dialog button'))
    .find(candidate => candidate.textContent === label)
  if (!found) throw new Error(`Missing button: ${label}`)
  return found
}

function choose(chainId: number) {
  act(() => document.querySelector<HTMLInputElement>(`dialog input[value="${chainId}"]`)!.click())
}

describe('funding chain selection modal', () => {
  it('starts unselected among several quotes without a preferred chain, and returns only the explicit choice', async () => {
    let selection!: Promise<number>
    await act(async () => { selection = requireFundingChainSelection(OPTIONS) })
    await act(async () => { await vi.dynamicImportSettled() })
    const group = document.querySelector('dialog fieldset')!
    const dialog = document.querySelector('dialog')!
    expect(group.querySelector('input:checked')).toBeNull()
    expect(button('Continue').disabled).toBe(true)
    expect(group.querySelector('legend')?.textContent).toBe('Pay on')
    expect(document.getElementById(dialog.getAttribute('aria-labelledby')!)?.textContent).toBe('Choose where to pay')
    expect(document.getElementById(dialog.getAttribute('aria-describedby')!)?.textContent).toBe(
      "One network fee covers every selected chain. Choose a quote to continue.",
    )
    expect(group.textContent).toContain(OPTIONS[0].label)
    expect(group.textContent).toContain(OPTIONS[1].label)

    choose(8453)
    expect(button('Continue').disabled).toBe(false)
    await act(async () => { button('Continue').click() })
    await expect(selection).resolves.toBe(8453)
    expect(document.querySelector('dialog')).toBeNull()
  })

  it('lists a chain the wallet cannot pay on without letting it be chosen or preselected', async () => {
    let selection!: Promise<number>
    await act(async () => {
      selection = requireFundingChainSelection([{ ...OPTIONS[0], unaffordable: true }, OPTIONS[1]], 1)
    })
    await act(async () => { await vi.dynamicImportSettled() })
    const short = document.querySelector<HTMLInputElement>('dialog input[value="1"]')!
    expect(short.disabled).toBe(true)
    expect(short.closest('label')?.textContent).toBe(`${OPTIONS[0].label}, not enough ETH`)
    // The one chain it can pay on is preselected, not the preferred one it cannot.
    expect(document.querySelector<HTMLInputElement>('dialog input:checked')?.value).toBe('8453')
    await act(async () => { button('Continue').click() })
    await expect(selection).resolves.toBe(8453)
  })

  it('preselects the preferred chain when it is quoted', async () => {
    let selection!: Promise<number>
    await act(async () => { selection = requireFundingChainSelection(OPTIONS, 8453) })
    await act(async () => { await vi.dynamicImportSettled() })
    expect(document.querySelector<HTMLInputElement>('dialog input:checked')?.value).toBe('8453')
    expect(button('Continue').disabled).toBe(false)
    await act(async () => { button('Continue').click() })
    await expect(selection).resolves.toBe(8453)
  })

  it('preselects a sole option and cancels on Escape', async () => {
    let selection!: Promise<unknown>
    await act(async () => {
      selection = requireFundingChainSelection([OPTIONS[0]]).catch(error => error)
    })
    await act(async () => { await vi.dynamicImportSettled() })
    expect(document.querySelector<HTMLInputElement>('dialog input:checked')?.value).toBe('1')
    expect(button('Continue').disabled).toBe(false)
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(await selection).toBeInstanceOf(TransactionReviewCancelledError)
    expect(document.querySelector('dialog')).toBeNull()
  })

  it('returns no chain when cancelled, even with a preselected choice', async () => {
    let selection!: Promise<unknown>
    await act(async () => {
      selection = requireFundingChainSelection(OPTIONS, 1).catch(error => error)
    })
    await act(async () => { await vi.dynamicImportSettled() })
    await act(async () => { button('Cancel').click() })
    expect(await selection).toBeInstanceOf(TransactionReviewCancelledError)
    expect(document.querySelector('dialog')).toBeNull()
  })

  it('queues funding choices with transaction reviews and resets each choice', async () => {
    let first!: Promise<number>
    let review!: Promise<unknown>
    let second!: Promise<number>
    await act(async () => {
      first = requireFundingChainSelection(OPTIONS)
      review = requireReview({
        calls: [{ chainId: 1, to: '0x1111111111111111111111111111111111111111', data: '0x' }],
      }).catch(error => error)
      second = requireFundingChainSelection(OPTIONS)
    })
    await act(async () => { await vi.dynamicImportSettled() })
    expect(document.querySelectorAll('dialog')).toHaveLength(1)
    choose(8453)
    await act(async () => { button('Continue').click() })
    await expect(first).resolves.toBe(8453)
    expect(document.querySelector('dialog')?.textContent).toContain('Review transaction')
    expect(document.querySelector('dialog select')).toBeNull()
    await act(async () => { button('Cancel').click() })
    expect(await review).toEqual(expect.objectContaining({ message: 'Review closed. Nothing was sent.' }))
    expect(document.querySelector<HTMLInputElement>('dialog input:checked')?.value).toBeUndefined()
    expect(button('Continue').disabled).toBe(true)
    choose(1)
    await act(async () => { button('Continue').click() })
    await expect(second).resolves.toBe(1)
  })

  it('cancels active and queued requests when the provider unmounts', async () => {
    let requests!: Promise<unknown>[]
    await act(async () => {
      requests = [
        requireFundingChainSelection(OPTIONS),
        requireReview({ calls: [{ chainId: 1, to: '0x1111111111111111111111111111111111111111', data: '0x' }] }),
        requireFundingChainSelection(OPTIONS),
      ].map(request => request.catch(error => error))
    })
    await act(async () => { root.render(null) })
    expect(await Promise.all(requests)).toEqual([
      expect.objectContaining({ message: expect.stringMatching(/selection cancelled/i) }),
      expect.objectContaining({ message: 'Review closed. Nothing was sent.' }),
      expect.objectContaining({ message: expect.stringMatching(/selection cancelled/i) }),
    ])
    await expect(requireFundingChainSelection(OPTIONS)).rejects.toThrow(/selection is unavailable/i)
  })
})

describe('Safe nonce selection modal', () => {
  it('asks only when a queued proposal could be replaced, and returns the pick', async () => {
    // Nothing queued: the next free nonce, with no prompt.
    await expect(chooseSafeNonce({ chainName: 'Ethereum', choices: [7] })).resolves.toBe(7)
    expect(document.querySelector('dialog')).toBeNull()

    let choice!: Promise<number>
    await act(async () => { choice = chooseSafeNonce({ chainName: 'Ethereum', choices: [7, 8, 9] }) })
    await act(async () => { await vi.dynamicImportSettled() })
    const select = document.querySelector<HTMLSelectElement>('dialog select')!
    expect(select.value).toBe('9')
    expect(Array.from(select.options, option => option.textContent)).toEqual([
      '7, replaces what is queued there',
      '8, replaces what is queued there',
      '9, next available',
    ])
    act(() => { select.value = '7'; select.dispatchEvent(new Event('change', { bubbles: true })) })
    await act(async () => { button('Continue to review').click() })
    await expect(choice).resolves.toBe(7)
  })

  it('cancels the action when the prompt is closed', async () => {
    let choice!: Promise<number | Error>
    await act(async () => { choice = chooseSafeNonce({ chainName: 'Ethereum', choices: [7, 8] }).catch(error => error) })
    await act(async () => { await vi.dynamicImportSettled() })
    await act(async () => { button('Cancel').click() })
    expect(await choice).toBeInstanceOf(TransactionReviewCancelledError)
  })
})
