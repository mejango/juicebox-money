import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { TxSteps } from '@/components/ui/TxSteps'

it('shows each step’s own state and status when results arrive out of order', () => {
  const html = renderToStaticMarkup(createElement(TxSteps, { activeIndex: -1, steps: [
    { key: 'a', title: 'A', state: 'complete', status: 'Confirmed' },
    { key: 'b', title: 'B', state: 'failed', status: 'Reverted' },
    { key: 'c', title: 'C' },
  ] }))
  expect(html).toContain('data-state="complete"')
  expect(html).toContain('data-state="failed"')
  expect(html).toContain('data-state="pending"')
  expect(html).toContain('Confirmed')
  expect(html).toContain('Reverted')
  expect(html).toContain('×')
})

const fourChains = ['Ethereum', 'Base', 'Arbitrum', 'Optimism']
const steps = fourChains.map(title => ({ title: `Deploy the ERC-20 on ${title}` }))
const callIndexes = [0, 1, 2, 3]
const hash = `0x${'12'.repeat(32)}` as const

function rows(event: import('@/lib/relayr').RelayrProgress, at = callIndexes, stopped = false) {
  const html = renderToStaticMarkup(createElement(TxSteps, {
    steps, activeIndex: 0, relayrProgress: { event, callIndexes: at }, stopped,
  }))
  return [...html.matchAll(/<li\b.*?<\/li>/gs)].map(([row]) => row)
}

it('highlights the wallet request in the reviewed list and keeps the payment distinct', () => {
  for (const current of [1, 2, 3, 4]) {
    const items = rows({ phase: 'signing', current, total: 4, chainId: [1, 8453, 42161, 10][current - 1] })
    expect(items).toHaveLength(5)
    expect(items.map(row => row.match(/data-state="(\w+)"/)?.[1])).toEqual(
      items.map((_, index) => index < current - 1 ? 'complete' : index === current - 1 ? 'active' : 'pending'),
    )
    expect(items[current - 1]).toContain('Sign in wallet')
    for (const signed of items.slice(0, current - 1)) expect(signed).toContain('Signed')
  }
  const chosen = rows({ phase: 'choosing' })
  expect(chosen.slice(0, 4).every(row => row.includes('Signed'))).toBe(true)
  expect(chosen[4]).toContain('Choose a network')
})

it('maps non-sequential requests and stops a rejected signature without checking it off', () => {
  const items = rows({ phase: 'signing', current: 2, total: 2, chainId: 10 }, [2, 0], true)
  expect(items[0]).toContain('Signature not confirmed')
  expect(items[0]).toContain('data-state="pending"')
  expect(items[1]).toContain('data-state="pending"')
  expect(items[2]).toContain('Signed')
  expect(items[3]).toContain('data-state="pending"')
  expect(items[4]).toContain('data-state="pending"')
})

it('shows funding on its actual network and separates reported destination transactions from completed calls', () => {
  const items = rows({ phase: 'executing', done: 1, total: 4, records: [], bundleUuid: 'fixture',
    signedCount: 4, paymentHash: hash, paymentChainId: 8453, paymentStatus: 'confirmed', receiptConfirmed: true,
    destinations: [{ chainId: 1, hash: null }, { chainId: 8453, hash }],
  })
  expect(items[0]).toContain('Pending')
  expect(items[1]).toContain('Confirming')
  expect(items[1]).toContain(`https://basescan.org/tx/${hash}`)
  expect(items[1]).toContain('data-state="pending"')
  expect(items[4]).toContain('Network payment on Base')
  expect(items[4]).toContain('Paid')
  expect(rows({ phase: 'executing', done: 0, total: 4, records: [], bundleUuid: 'legacy', paymentHash: null })
    .every(row => !row.includes('Signed') && !row.includes('Paid'))).toBe(true)
})

it('shows the orange while checking externally funded destinations without claiming a local payment', () => {
  const html = renderToStaticMarkup(createElement(TxSteps, {
    steps, activeIndex: -1, relayrProgress: { callIndexes: [], event: { phase: 'executing',
      done: 0, total: 4, records: [], bundleUuid: 'fixture', paymentHash: null, signedCount: 0 } },
  }))
  expect(html).toContain('orange-juice-yoyo.webp')
  expect(html).toContain('Checking destination transactions')
  expect(html).not.toContain('Payment confirmed')
})

it('groups requests under their chain, each chain with its own transaction and status', () => {
  const settings = [
    { title: 'Open community items on Ethereum (min 0.01 ETH)' },
    { title: 'Let Croptop add items on Base' },
    { title: 'Open community items on Base (min 0.01 ETH)' },
  ]
  const render = (event: import('@/lib/relayr').RelayrProgress) => renderToStaticMarkup(createElement(TxSteps, {
    steps: settings, activeIndex: 0, relayrProgress: { event, callIndexes: [0, 1, 2], chainIds: [1, 8453, 8453] },
  }))
  const signing = render({ phase: 'signing', current: 3, total: 3, chainId: 8453 })
  expect(signing.indexOf('>Ethereum<')).toBeLessThan(signing.indexOf('>Base<'))
  expect(signing).toContain('Let Croptop add items</span>')
  expect(signing).toContain('Open community items (min 0.01 ETH)')
  expect(signing).not.toContain('on Base')
  expect(signing).toContain('Sign in wallet')
  // Relayr reports one destination per chain: Base's two requests share the second.
  const running = render({ phase: 'executing', done: 1, total: 2, records: [], bundleUuid: 'fixture', signedCount: 2,
    paymentHash: hash, paymentChainId: 1, paymentStatus: 'confirmed', receiptConfirmed: true,
    destinations: [{ chainId: 1, hash: null }, { chainId: 8453, hash, confirmed: true }] })
  expect(running.match(/https:\/\/basescan\.org\/tx\//g)).toHaveLength(1)
  expect(running).toContain('Confirmed')
  expect(running.match(/data-state="complete"/g)).toHaveLength(3)
})

it('shows nothing for an empty step list', () => {
  expect(renderToStaticMarkup(createElement(TxSteps, { steps: [], activeIndex: -1 }))).toBe('')
})
