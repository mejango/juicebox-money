import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/providers/Providers', () => ({
  wagmiConfig: {},
  SUPPORTED_CHAINS: [
    { id: 1, name: 'Ethereum' },
    { id: 10, name: 'Optimism' },
  ],
}))

import {
  fetchRelayrBundlesByAccount,
  hasRelayrPendingEvidence,
  listRelayrPendingScopes,
  resumeRelayrSession,
  type RelayrPendingSession,
} from '@/lib/relayr'

const PREFIX = 'jb-relayr-pending-v1:'
const ALICE = '0x1111111111111111111111111111111111111111'
const BOB = '0x2222222222222222222222222222222222222222'

function localStorageStub() {
  const store = new Map<string, string>()
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, String(value))
    },
    removeItem: (key: string) => {
      store.delete(key)
    },
    key: (index: number) => [...store.keys()][index] ?? null,
    get length() {
      return store.size
    },
  }
}

function session(
  overrides: Partial<RelayrPendingSession> = {},
): RelayrPendingSession {
  return {
    bundleUuid: 'bundle-1',
    paymentHash: null,
    paymentChainId: 1,
    paymentStatus: 'confirmed',
    chainIds: [1, 10],
    expectedCount: 2,
    records: [],
    itemCount: 2,
    account: ALICE,
    createdAt: 1_700_000_000_000,
    ...overrides,
  }
}

let storage: ReturnType<typeof localStorageStub>

beforeEach(() => {
  storage = localStorageStub()
  vi.stubGlobal('window', { localStorage: storage })
})

function seed(scope: string, value: RelayrPendingSession) {
  storage.setItem(`${PREFIX}${scope}`, JSON.stringify(value))
}

describe('pending-session enumeration', () => {
  it('lists only prefixed scopes', () => {
    seed('authority:0xaaa', session())
    seed('authority:0xbbb', session())
    storage.setItem('jb-safe-api-key', 'not-a-session')

    expect(listRelayrPendingScopes().sort()).toEqual([
      'authority:0xaaa',
      'authority:0xbbb',
    ])
  })

  it('returns an empty list without a window (server render)', async () => {
    vi.stubGlobal('window', undefined)
    expect(listRelayrPendingScopes()).toEqual([])
    await expect(fetchRelayrBundlesByAccount(ALICE)).resolves.toEqual([])
  })

  it('filters bundles to the account, case-insensitively, newest first', async () => {
    seed('authority:old', session({ createdAt: 1_000, bundleUuid: 'old' }))
    seed(
      'authority:new',
      session({
        createdAt: 2_000,
        bundleUuid: 'new',
        account: ALICE.toUpperCase().replace('0X', '0x'),
      }),
    )
    seed('authority:other', session({ account: BOB }))
    storage.setItem(`${PREFIX}authority:junk`, '{not json')

    const bundles = await fetchRelayrBundlesByAccount(ALICE)

    expect(bundles.map(bundle => bundle.session.bundleUuid)).toEqual([
      'new',
      'old',
    ])
    expect(bundles.map(bundle => bundle.scope)).toEqual([
      'authority:new',
      'authority:old',
    ])
  })
})

describe('resume-by-session entry point', () => {
  it('rejects a missing session', async () => {
    await expect(
      resumeRelayrSession({ scope: 'authority:none', account: ALICE }),
    ).rejects.toThrow('No pending Relayr bundle')
  })

  it('rejects the wrong wallet before doing anything', async () => {
    seed('authority:0xaaa', session())
    await expect(
      resumeRelayrSession({ scope: 'authority:0xaaa', account: BOB }),
    ).rejects.toThrow('Switch back to')
  })

  it('retains a legacy successful session until exact onchain proof is available', async () => {
    const records = [
      {
        chain: 1,
        status: {
          state: 'success',
          data: { hash: `0x${'ab'.repeat(32)}` as const },
        },
      },
      { chain: 10, status: { state: 'completed' } },
    ]
    seed('authority:0xaaa', session({ records }))
    const progress: number[] = []

    await expect(resumeRelayrSession({
      scope: 'authority:0xaaa',
      account: ALICE,
      onProgress: update => {
        if (update.phase === 'executing') progress.push(update.done)
      },
    })).rejects.toThrow(/lacks exact destination proof/)

    // The two provider success labels carry no canonical transaction proof.
    expect(progress).toEqual([0])
    expect(storage.getItem(`${PREFIX}authority:0xaaa`)).not.toBeNull()
  })

  it('retains an all-failed saved session because API failure cannot prove non-execution', async () => {
    seed(
      'authority:0xaaa',
      session({
        records: [
          { chain: 1, status: { state: 'failed' } },
          { chain: 10, status: { state: 'Failed' } },
        ],
      }),
    )

    await expect(
      resumeRelayrSession({ scope: 'authority:0xaaa', account: ALICE }),
    ).rejects.toThrow(/lacks exact destination proof/)
    expect(storage.getItem(`${PREFIX}authority:0xaaa`)).not.toBeNull()
  })

  it('never clears a SafeQueue session from API status without onchain proof', async () => {
    const scope = `safe-queue:${ALICE.toLowerCase()}`
    seed(
      scope,
      session({
        chainIds: [1],
        expectedCount: 1,
        itemCount: 1,
        records: [{ chain: 1, status: { state: 'success' } }],
        expectedEntries: [
          { chain: 1, target: ALICE, data: '0x1234', value: '0' },
        ],
        expectedSafeExecutions: [
          {
            chainId: 1,
            safe: ALICE,
            nonce: 7,
            safeTxHash: `0x${'ab'.repeat(32)}`,
            txUuid: 'fedcba98-7654-3210-fedc-ba9876543210',
          },
        ],
      }),
    )

    await expect(
      resumeRelayrSession({ scope, account: ALICE }),
    ).rejects.toThrow(/Owner\/Operator queue/i)
    expect(storage.getItem(`${PREFIX}${scope}`)).not.toBeNull()
  })

  it('requires the project completion checkpoint when recovering a project batch', async () => {
    const scope = 'project-batch:original-action:0'
    seed(scope, session())
    await expect(resumeRelayrSession({ scope, account: ALICE })).rejects.toThrow('original project action')
    expect(storage.getItem(`${PREFIX}${scope}`)).not.toBeNull()
  })
})


describe('strict saved-session evidence', () => {
  it('retains malformed and empty stored records as possible publication evidence', () => {
    expect(hasRelayrPendingEvidence('evidence-only')).toBe(false)
    storage.setItem(`${PREFIX}evidence-only`, '{broken')
    expect(hasRelayrPendingEvidence('evidence-only')).toBe(true)
    storage.setItem(`${PREFIX}evidence-only`, '')
    expect(hasRelayrPendingEvidence('evidence-only')).toBe(true)
  })
  it('propagates unavailable storage instead of proving an empty draft', () => {
    vi.spyOn(storage, 'getItem').mockImplementation(() => { throw new Error('storage unavailable') })
    expect(() => hasRelayrPendingEvidence('unreadable-evidence')).toThrow('storage unavailable')
  })
})
