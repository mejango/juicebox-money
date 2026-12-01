import { describe, expect, it } from 'vitest'
import { parseDraft } from '@/lib/draft'

/** A minimal .jb payload: parseDraft only requires `name` and `stages`. */
function jbFile(stage: Record<string, unknown>): string {
  return JSON.stringify({
    name: 'Test project',
    chains: [10, 8453],
    stages: [stage],
  })
}

/** A .jb payload with top-level fields, one throwaway stage. */
function jbDraft(fields: Record<string, unknown>): string {
  return JSON.stringify({
    name: 'Test project',
    chains: [10, 8453],
    stages: [{}],
    ...fields,
  })
}

const HOOK = '0x' + 'ab'.repeat(20)
const TOKEN = '0x' + 'cd'.repeat(20)

describe('.jb draft authority Safe policy', () => {
  it('keeps legacy address and per-chain authority in existing mode', () => {
    const draft = parseDraft(jbDraft({ owner: HOOK, ownerPerChain: { 10: TOKEN } }))
    expect(draft).toMatchObject({
      authorityMode: 'existing', owner: HOOK, ownerPerChain: { 10: TOKEN },
    })
  })

  it('round-trips a new Safe without reordering signers or losing inactive addresses', () => {
    const fields = {
      authorityMode: 'create', authoritySigners: [TOKEN, HOOK], authorityThreshold: 2,
      owner: HOOK, ownerPerChain: { 8453: TOKEN },
    }
    expect(parseDraft(JSON.stringify(parseDraft(jbDraft(fields))))).toMatchObject(fields)
  })

  it('bounds untrusted signer input without silently producing a different valid Safe', () => {
    for (const authoritySigners of [null, [HOOK], Array(21).fill(HOOK)]) {
      expect(parseDraft(jbDraft({ authorityMode: 'create', authoritySigners })).authoritySigners)
        .toEqual(['', '', ''])
    }
    expect(parseDraft(jbDraft({ authoritySigners: [42, 'a'.repeat(500)] })).authoritySigners)
      .toEqual(['', 'a'.repeat(64)])
  })

  it('keeps malformed or impossible approval policies invalid until explicitly corrected', () => {
    for (const authorityThreshold of [-1, 0, 1.5, 21, '2', null]) {
      expect(parseDraft(jbDraft({ authorityThreshold })).authorityThreshold).toBe(0)
    }
    expect(parseDraft(jbDraft({ authoritySigners: [HOOK, TOKEN], authorityThreshold: 3 })))
      .toMatchObject({ authoritySigners: [HOOK, TOKEN], authorityThreshold: 3 })
  })
})

describe('.jb draft ownerless flavors', () => {
  const dead = '0xDEAD000000000000000000000000000000000000'
  const read = (flavor: string) =>
    parseDraft(JSON.stringify({ name: 'x', flavor, owner: dead, ownerPerChain: { 10: dead }, chains: [10], stages: [{}] }))

  it('gives a simple project an owner, since it has no "no owner" option', () => {
    expect(read('simple')).toMatchObject({ owner: '', ownerPerChain: {} })
  })

  it('keeps "no owner" for custom projects and revnets', () => {
    for (const flavor of ['project', 'revnet']) {
      expect(read(flavor)).toMatchObject({ owner: dead, ownerPerChain: { 10: dead } })
    }
  })
})

describe('.jb draft approval deadline', () => {
  it('round-trips a custom approval hook — deadline AND address', () => {
    // 'custom' is a legal ApprovalDeadline the wizard and the project exporter
    // both produce. Dropping it from the whitelist rewrote every round trip —
    // including the localStorage rehydrate that runs on page load — to a 1-day
    // deadline, so a configured JBRulesetApprovalHook silently never applied.
    const draft = parseDraft(
      jbDraft({ approvalDeadline: 'custom', approvalCustom: HOOK }),
    )
    expect(draft.approvalDeadline).toBe('custom')
    expect(draft.approvalCustom).toBe(HOOK)
    // And it survives a SECOND pass (export → import of an imported draft).
    expect(parseDraft(JSON.stringify(draft)).approvalDeadline).toBe('custom')
  })

  it('keeps the fixed deadlines and falls back to 1 day for anything else', () => {
    for (const deadline of ['none', '3hours', '1day', '3days', '7days']) {
      expect(parseDraft(jbDraft({ approvalDeadline: deadline }))
        .approvalDeadline).toBe(deadline)
    }
    expect(parseDraft(jbDraft({ approvalDeadline: 'forever' })).approvalDeadline)
      .toBe('1day')
    expect(parseDraft(jbDraft({})).approvalDeadline).toBe('1day')
  })
})

describe('.jb draft launch-shape levers', () => {
  it('defaults both levers on when the file omits them', () => {
    // These are the wizard's own defaults, so a hand-written or truncated .jb
    // lands on the configuration the create flow describes rather than a
    // quieter one the review step wouldn't mention.
    const draft = parseDraft(jbDraft({}))
    expect(draft.allowAnyToken).toBe(true)
    expect(draft.linkChains).toBe(true)
  })

  it('carries an explicit false on both through a second pass', () => {
    const draft = parseDraft(
      jbDraft({ allowAnyToken: false, linkChains: false }),
    )
    expect(draft.allowAnyToken).toBe(false)
    expect(draft.linkChains).toBe(false)
    // Export → import of an already-imported draft (and the localStorage
    // rehydrate that runs on page load) must not flip them back on.
    expect(parseDraft(JSON.stringify(draft))).toMatchObject({
      allowAnyToken: false,
      linkChains: false,
    })
  })

  it('carries an explicit true on both through a second pass', () => {
    const draft = parseDraft(jbDraft({ allowAnyToken: true, linkChains: true }))
    expect(parseDraft(JSON.stringify(draft))).toMatchObject({
      allowAnyToken: true,
      linkChains: true,
    })
  })

  it('reads a non-boolean value as off, not as the default', () => {
    // The sanitizer is the security boundary for untrusted files: only a
    // literal `true` turns a lever on.
    const draft = parseDraft(jbDraft({ allowAnyToken: 'yes', linkChains: 1 }))
    expect(draft.allowAnyToken).toBe(false)
    expect(draft.linkChains).toBe(false)
  })
})

describe('.jb draft shop pricing currency', () => {
  it("keeps 'token' pricing alongside the custom accounting token", () => {
    const draft = parseDraft(
      jbDraft({ storeCurrency: 'token', customAddress: TOKEN }),
    )
    expect(draft.storeCurrency).toBe('token')
    expect(draft.customAddress).toBe(TOKEN)
  })

  it("drops 'token' pricing when no custom accounting token is configured", () => {
    // The encoder has no token to price against and would fall through to ETH
    // at 18 decimals — "10 TOKEN" would launch as 10 ETH. null re-derives the
    // pricing from the accepted tokens instead.
    expect(
      parseDraft(jbDraft({ storeCurrency: 'token', customAddress: '' }))
        .storeCurrency,
    ).toBeNull()
    expect(
      parseDraft(jbDraft({ storeCurrency: 'token' })).storeCurrency,
    ).toBeNull()
  })

  it('passes the standard pricing currencies through unchanged', () => {
    expect(parseDraft(jbDraft({ storeCurrency: 'eth' })).storeCurrency).toBe(
      'eth',
    )
    expect(parseDraft(jbDraft({ storeCurrency: 'usd' })).storeCurrency).toBe(
      'usd',
    )
    expect(parseDraft(jbDraft({ storeCurrency: 'gbp' })).storeCurrency).toBeNull()
  })
})

describe('.jb draft auto-issuance rows', () => {
  it('round-trips each row with its chosen mint chain', () => {
    const draft = parseDraft(
      jbFile({
        autoIssuances: [
          { count: '1000', address: '0x' + '11'.repeat(20), chainId: 8453 },
          { count: '5', address: 'someone.eth', chainId: null },
        ],
      }),
    )
    expect(
      draft.stages[0].autoIssuances.map(({ count, address, chainId }) => ({
        count,
        address,
        chainId,
      })),
    ).toEqual([
      { count: '1000', address: '0x' + '11'.repeat(20), chainId: 8453 },
      { count: '5', address: 'someone.eth', chainId: null },
    ])
  })

  it('nulls garbage chain ids but keeps unselected ones for encode-time fallback', () => {
    // A chainId outside the selected set survives verbatim — the encode
    // falls back to the first selected chain (autoIssuanceMintChain) — while
    // non-numeric garbage becomes null (= first selected chain).
    const draft = parseDraft(
      jbFile({
        autoIssuances: [
          { count: '1', address: '0x' + '22'.repeat(20), chainId: 1 },
          { count: '2', address: '0x' + '33'.repeat(20), chainId: 'evil' },
          { count: '3', address: '0x' + '44'.repeat(20), chainId: -5 },
          { count: '4', address: '0x' + '55'.repeat(20) },
        ],
      }),
    )
    expect(draft.stages[0].autoIssuances.map(a => a.chainId)).toEqual([
      1,
      null,
      null,
      null,
    ])
  })
})

describe('.jb saved flavor rules', () => {
  it('round-trips independent Custom and Revnet rules without changing active rules', () => {
    const fields = {
      stages: [{ issuanceRate: '10000', durationValue: '0' }],
      issuanceBase: null, approvalDeadline: 'none',
      savedRules: {
        project: {
          stages: [{ issuanceRate: '1234', durationValue: '86400', reservedPct: '20' }],
          issuanceBase: 'usd', afterMode: 'terminal', approvalDeadline: 'custom',
          approvalCustom: HOOK, approvalPerChain: { 10: TOKEN },
        },
        revnet: {
          stages: [{ issuanceRate: '9876', cashOuts: true, cashOutTax: 1000 }],
          issuanceBase: 'eth', afterMode: 'cycle', approvalDeadline: 'none',
          approvalCustom: '', approvalPerChain: {},
        },
      },
    }
    const first = parseDraft(jbDraft(fields))
    expect(first).toMatchObject(fields)
    expect(parseDraft(JSON.stringify(first))).toMatchObject(fields)
  })

  it('preserves incomplete saved form input as incomplete', () => {
    const savedRules = {
      project: {
        stages: [{
          issuanceRate: '', reservedPct: '20',
          reservedSplits: [{ kind: 'hook', hookKind: 'fundmarket', value: '' }],
        }],
        issuanceBase: 'usd', approvalDeadline: 'custom',
        approvalCustom: '', approvalPerChain: { 10: 'unfinished.eth' },
      },
    }
    const parsed = parseDraft(jbDraft({ savedRules }))
    expect(parsed.savedRules).toMatchObject(savedRules)
    expect(parseDraft(JSON.stringify(parsed)).savedRules).toMatchObject(savedRules)
  })

  it('whitelists only rule fields and editable flavors', () => {
    const rules = {
      stages: [{ issuanceRate: '1000' }],
      owner: TOKEN, chains: [1], savedRules: { revnet: { stages: [{}] } },
      name: 'Injected name', allowAnyToken: false,
    }
    const parsed = parseDraft(jbDraft({ savedRules: {
      project: rules, revnet: rules, simple: rules, arbitrary: rules,
    } }))
    expect(Object.keys(parsed.savedRules!)).toEqual(['project', 'revnet'])
    expect(Object.keys(parsed.savedRules!.project!).sort()).toEqual([
      'afterMode', 'approvalCustom', 'approvalDeadline', 'approvalPerChain',
      'issuanceBase', 'stages',
    ])
    expect(parsed.name).toBe('Test project')
    expect(parsed.chains).toEqual([10, 8453])
    expect(parsed.owner).toBe('')
    expect(parsed.allowAnyToken).toBe(true)
  })

  it('omits empty and malformed snapshots rather than manufacturing saved rules', () => {
    for (const savedRules of [undefined, null, [], 'invalid', {
      project: { stages: [] }, revnet: { stages: 'invalid' },
    }, { project: null, revnet: [] }]) {
      expect(parseDraft(jbDraft({ savedRules }))).not.toHaveProperty('savedRules')
    }
  })

  it('preserves an explicit empty saved map as a normalized draft marker', () => {
    const parsed = parseDraft(jbDraft({ savedRules: {} }))
    expect(parsed.savedRules).toEqual({})
    expect(parseDraft(JSON.stringify(parsed)).savedRules).toEqual({})
    expect(parseDraft(jbDraft({}))).not.toHaveProperty('savedRules')
  })

  it('bounds each saved stage array and reuses the active rule sanitizers', () => {
    const parsed = parseDraft(jbDraft({ savedRules: { project: {
      stages: Array.from({ length: 101 }, () => ({
        issuanceRate: '9'.repeat(50), reservedSplits: Array(101).fill({ value: '1' }),
      })),
      issuanceBase: 'invalid', afterMode: 'invalid', approvalDeadline: 'invalid',
      approvalCustom: 'x'.repeat(100),
      approvalPerChain: { 10: 'y'.repeat(100), invalid: HOOK },
    } } }))
    const saved = parsed.savedRules!.project!
    expect(saved.stages).toHaveLength(100)
    expect(saved.stages[0].issuanceRate).toBe('9'.repeat(15))
    expect(saved.stages[0].reservedSplits).toHaveLength(100)
    expect(saved).toMatchObject({
      issuanceBase: null, afterMode: 'wait', approvalDeadline: '1day',
      approvalCustom: 'x'.repeat(64), approvalPerChain: { 10: 'y'.repeat(64) },
    })
  })
})
