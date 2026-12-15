import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { ProjectBatchTransactions } from '@/components/project/ProjectBatchFeedback'
import type { ProjectBatch } from '@/lib/project-batch'

const tx = (byte: string) => `0x${byte.repeat(32)}`

it('lists the network payment, then each chain once with its calls beneath', () => {
  const calls = [
    { id: 'a', chainId: 1, label: 'Open community items on Ethereum (min 0.01 ETH)' },
    { id: 'b', chainId: 8453, label: 'Let Croptop add items on Base' },
    { id: 'c', chainId: 8453, label: 'Open community items on Base (min 0.01 ETH)' },
  ]
  const batch = {
    calls, rounds: [['a', 'b', 'c']], completedIds: ['a', 'b', 'c'], status: 'complete', relayrRounds: [0],
    relayrFees: { 0: { paymentHash: tx('11'), paymentChainId: 1, paymentStatus: 'confirmed' } },
    relayrExecutions: { a: tx('22'), b: tx('33'), c: tx('33') },
  } as unknown as ProjectBatch
  const html = renderToStaticMarkup(createElement(ProjectBatchTransactions, { batch }))
  const text = html.replace(/<[^>]+>/g, '|')
  expect(text.indexOf('Network payment on Ethereum')).toBeLessThan(text.indexOf('|Base|'))
  // Base's two calls share its one transaction: one link on its heading.
  expect(html.match(new RegExp(`basescan.org/tx/${tx('33')}`, 'g'))).toHaveLength(1)
  expect(text).toContain('|Let Croptop add items|')
  expect(text).toContain('|Open community items (min 0.01 ETH)|')
  expect(text).not.toContain('on Base')
  expect(html.match(/>View transaction</g)).toHaveLength(3)
})
