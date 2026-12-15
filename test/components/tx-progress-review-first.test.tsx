// @vitest-environment jsdom

/** The review comes first: a self-starting action's progress shows only a wait until its review is answered. */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { TxProgress } from '@/components/ui/TxProgress'
import { ReviewOpenContext } from '@/components/ui/reviewOpen'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe('progress waits behind the review', () => {
  let host: HTMLDivElement
  let root: Root
  beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host) })
  afterEach(() => { act(() => root.unmount()); host.remove() })

  const draw = (reviewOpen: boolean | null, props: Partial<Parameters<typeof TxProgress>[0]> = {}) => act(async () => {
    root.render(
      <ReviewOpenContext.Provider value={reviewOpen}>
        <TxProgress open onClose={() => {}} title="Confirm payment" rows={[{ label: 'Send', value: '1 ETH' }]} steps={[{ title: 'Execute the payment' }]} activeIndex={0} start={() => {}} busy {...props} />
      </ReviewOpenContext.Provider>,
    )
  })
  const text = () => document.body.textContent ?? ''

  it('holds the summary and steps back until the review has been answered', async () => {
    await draw(false)
    expect(text()).not.toContain('1 ETH')
    expect(text()).not.toContain('Execute the payment')
    await draw(true)
    expect(text()).not.toContain('1 ETH')
    await draw(false)
    expect(text()).toContain('1 ETH')
    expect(text()).toContain('Execute the payment')
  })

  it('keeps the submitted payment status and hides instructions to send it', async () => {
    await draw(null, { hideSteps: true, receiptPending: true, status: 'Submitted. Waiting for onchain confirmation…' })
    expect(host.querySelector('picture')?.nextElementSibling?.getAttribute('role')).toBe('status')
    expect(text()).toContain('Waiting for onchain confirmation')
    expect(text()).not.toContain('Your wallet will ask')
    expect(text()).not.toContain('Execute the payment')
  })

  it('drops a stopped run\'s last progress line beside its error, and keeps a finished status', async () => {
    await draw(null, { busy: false, start: undefined, status: 'Round 1/2: quoting…', error: 'Relayr could not quote this.' })
    expect(text()).not.toContain('quoting')
    expect(text()).toContain('could not quote this.')
    await draw(null, { busy: false, start: undefined, status: 'Check your wallet before taking further action.', error: 'Failed.' })
    expect(text()).toContain('Check your wallet')
  })

  it('illustrates an active receipt with its status below the artwork and clears it at each boundary', async () => {
    const artwork = () => host.querySelector('img[src="/assets/orange-juice-yoyo.webp"]')
    await draw(null, { status: 'Confirm in your wallet' })
    expect(artwork()).toBeNull()
    await draw(false, { receiptPending: true })
    expect(artwork()?.closest('picture')?.nextElementSibling?.textContent).toContain('Waiting for onchain confirmation')
    for (const settled of [{ complete: true }, { error: 'Transaction reverted.' }, { preparing: true }]) {
      await draw(null, { receiptPending: true, ...settled })
      expect(artwork()).toBeNull()
    }
  })

  it('finishes with static receipt details and the recorded outcome for each step', async () => {
    let closed = false
    const props = { title: 'Distributions confirmed', steps: [
      { title: 'Distribute on Ethereum', status: 'Confirmed' },
      { title: 'Distribute on Base', status: 'Confirmed' },
    ], onClose: () => { closed = true } }
    await draw(null, { ...props, status: 'Confirming distributions…' })
    expect(host.querySelector('.loading-dots')).toBeTruthy()
    await draw(null, { ...props, busy: false, complete: true, status: 'Receipt verified.' })
    expect(host.querySelector('h2[aria-live="polite"]')?.textContent).toBe(props.title)
    expect(host.querySelector('[role="status"]')?.textContent).toBe('Receipt verified.')
    expect(text()).not.toContain('Your wallet will ask')
    expect(host.querySelector('.loading-dots')).toBeNull()
    expect(host.querySelectorAll('li[data-state="complete"] svg')).toHaveLength(2)
    expect(host.querySelector('ol')?.textContent).toContain('Distribute on BaseConfirmed')
    const done = [...host.querySelectorAll('button')].find(button => button.textContent === 'Done')
    done?.click()
    expect(closed).toBe(true)

    await draw(null, { ...props, complete: true, busy: false, steps: [
      props.steps[0], { title: 'Distribute on Base', state: 'failed', status: 'Reverted' },
      { title: 'Distribute on Optimism', state: 'pending', status: 'Unconfirmed' },
    ] })
    expect([...host.querySelectorAll('li')].map(row => row.dataset.state)).toEqual(['complete', 'failed', 'pending'])
  })

  it('shows everything when there is an error to read, a choice to make, or no review surface', async () => {
    await draw(false, { error: 'Nothing was sent.', busy: false })
    expect(text()).toContain('1 ETH')
    await draw(false, { next: { label: 'Try again', onClick: () => {} }, busy: false })
    expect(text()).toContain('1 ETH')
    await draw(null)
    expect(text()).toContain('1 ETH')
  })

  it('keeps waiting for an action under way that no longer offers its start', async () => {
    await draw(false, { start: undefined, awaitsReview: true })
    expect(text()).not.toContain('1 ETH')
    expect(text()).toContain('Preparing your review')
    await draw(true, { start: undefined, awaitsReview: true })
    await draw(false, { start: undefined, awaitsReview: true })
    expect(text()).toContain('Execute the payment')
  })
})
