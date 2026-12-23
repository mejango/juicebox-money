import { describe, expect, it } from 'vitest'
import { CT_PUBLISHER, communityItemAuthor } from '@/lib/community-items'

const HOOK = '0x62d31e021649e0bd229df1699a6a7058e0cfb705'
const word = (hex: string) => hex.padStart(64, '0')
// Mainnet 0x7b58…6399: relayed, so the sender is a relayer and only this log names who added the item.
const log = {
  address: CT_PUBLISHER.toLowerCase(),
  topics: [
    '0x5aaf5ac36e1f6782fd36df62c9e8e9e222d60ffbbb1e72a55615f8b5c5524c73',
    `0x${word('d')}`,
    `0x${word(HOOK.slice(2))}`,
    `0x${word('823b92d6a4b2aed4b15675c7917c9f922ea8adad')}`,
  ],
  data: `0x${[
    word('eeee'), word('823b92d6a4b2aed4b15675c7917c9f922ea8adad'), word('c0'),
    word((10n ** 16n).toString(16)), word((105n * 10n ** 14n).toString(16)),
    word('823b92d6a4b2aed4b15675c7917c9f922ea8adad'), word('1'),
  ].join('')}`,
}

describe('communityItemAuthor', () => {
  it("reads the publisher's logged caller for the collection", () => {
    expect(communityItemAuthor([{ ...log, address: HOOK }, log], HOOK.toUpperCase().replace('0X', '0x')))
      .toBe('0x823b92d6a4b2AED4b15675c7917c9f922ea8ADAD')
  })

  it.each([
    ['another collection', [log], `0x${'11'.repeat(20)}`],
    ['another contract', [{ ...log, address: HOOK }], HOOK],
    ['another event', [{ ...log, topics: [`0x${word('1')}`, ...log.topics.slice(1)] }], HOOK],
    ['cut-off data', [{ ...log, data: log.data.slice(0, 2 + 5 * 64 + 10) }], HOOK],
    ['no logs', [], HOOK],
    ['two callers in one transaction', [log, { ...log, data: log.data.replace(/823b92d6a4b2aed4b15675c7917c9f922ea8adad(?=0{63}1$)/, '11'.repeat(20)) }], HOOK],
  ])('names no one for %s', (_name, logs, hook) => {
    expect(communityItemAuthor(logs, hook)).toBeUndefined()
  })
})
