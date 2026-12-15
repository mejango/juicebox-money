'use client'

import { getAccount } from '@wagmi/core'
import { PROJECT_BATCH_PREFIX } from '@/lib/project-batch-keys'
import { isAddress, isAddressEqual, type Address, type Hex, type TransactionReceipt } from 'viem'
import { wagmiConfig } from '@/providers/Providers'
import { clientFor, runAuthorityCalls, type AuthorityCall } from '@/lib/authority'
import { readAuthorityIdentity } from '@bananapus/nana-sdk-core/safe'
import {
  canonicalSafeTxHash,
  safeTransactionMatchesCall,
  type SafeQueuedTransaction,
} from '@/lib/safe-service-config'
import { isSafeExecutionLog, SAFE_SERVICE } from '@/lib/safe'
import {
  isSafeConnection,
  readSafeAppExecution,
  reportedSafeExecution,
  SAFE_NONCE_GUIDANCE,
  SAFE_PROPOSAL_UNCONFIRMED,
  waitForSafeExecutionHash,
} from '@/lib/safe-connector'
import {
  discardRelayrSession, hasRelayrPendingEvidence, loadRelayrPendingSession, relayrForwardGas, relayrTargetSupportsForwarder, relayrUnpaidUntil,
  runRelayrCalls, withRelayrScopeLock, type RelayrPendingSession, type RelayrProgress, type RelayrStepProgress,
} from '@/lib/relayr'
import { isDefiniteWalletRejection, writeIntentKey, type ReviewedPlan, type SavedAttempt, type WriteHoldClient } from '@bananapus/nana-sdk-core/review'
import { recoverSaved, safeHoldNamespace, safeProposalKey, strictRetirable } from '@/lib/write-holds'
import { loadReviewEngine } from '@/lib/preload-review'
import { reviewedSendDeps } from '@/lib/reviewed-send'
import { assertNoViewAs } from '@/lib/viewAs'
import { isRawRelayrSessionReleased, loadRawRelayrSession, runRawRelayrCalls, type RawAttempt } from '@/lib/raw-relayr'
import { fence, type TabLocks } from '@/lib/tab-locks'
import { rawRelayrFunding, RawQuoteNotObtainedError } from '@/lib/raw-relayr-lifecycle'
import { mapConcurrentChecks } from '@/lib/concurrent-checks'
import { relayrDestinationHash, relayrPaymentChains, relayrRecordChain, relayrSupportsChain } from '@bananapus/nana-sdk-core/review/relayr'

export type ProjectBatchCall = AuthorityCall & {
  id: string
  projectId: number
  /** Permissionless calls are independent raw entries, with no forwarding wrapper. */
  relayr?: false | 'permissionless'
  /** Immutable, serializable application preconditions and review details. */
  context?: unknown
}

type CallSubmission = {
  kind: 'direct' | 'safe-connector' | 'safe'
  hash?: Hex
  safeTx?: SafeQueuedTransaction
  fromBlock?: bigint
  /** The last block a Safe submission's execution scan has read, so the next look starts after it. */
  scannedTo?: bigint
}

export type ProjectBatch = {
  version: 1
  id: string
  scope: string
  action: string
  account: Address
  title: string
  status: 'pending' | 'complete'
  calls: ProjectBatchCall[]
  completedIds: string[]
  rounds: string[][]
  submissions: Record<string, CallSubmission>
  relayrRounds: number[]
  relayrCallIds?: Record<string, string[]>
  /** Receipt links kept after a finished round releases its transport journal. */
  relayrFees?: Record<string, BatchFee>
  relayrExecutions?: Record<string, Hex>
  /** Rounds whose Relayr session was published: its signed requests left this browser. */
  relayrPublished?: number[]
  /** Freeze chain eligibility; older journals retain their original mainnet-only routing. */
  relayrChainIds?: number[]
  abandoned?: boolean
}

const PREFIX = PROJECT_BATCH_PREFIX
const encode = (value: unknown) => JSON.stringify(value, (_key, item) =>
  typeof item === 'bigint' ? { $projectBatchBigInt: item.toString() } : item)
const decode = <T,>(value: string): T => JSON.parse(value, (_key, item) =>
  item && typeof item === 'object' && Object.keys(item).length === 1 &&
  typeof item.$projectBatchBigInt === 'string' ? BigInt(item.$projectBatchBigInt) : item) as T

export function projectBatchScope(action: string, chainId: number, projectId: number): string {
  return `${action}:${chainId}:${projectId}`
}

function aliases(batch: Pick<ProjectBatch, 'scope' | 'action' | 'calls'>): string[] {
  return [...new Set([batch.scope, ...batch.calls.map(call =>
    projectBatchScope(batch.action, call.chainId, call.projectId))])].sort()
}

function readBatch(scope: string): ProjectBatch | null {
  if (typeof window === 'undefined') return null
  const id = window.localStorage.getItem(`${PREFIX}alias:${scope}`)
  if (!id) return null
  const raw = window.localStorage.getItem(`${PREFIX}journal:${id}`)
  if (!raw) throw new Error('The saved project action is incomplete. Restore its recovery data before submitting again.')
  const batch = decode<ProjectBatch>(raw)
  if (batch.version !== 1 || batch.id !== id || !isAddress(batch.account ?? '') ||
      typeof batch.scope !== 'string' || typeof batch.action !== 'string' ||
      !['pending', 'complete'].includes(batch.status) || !Array.isArray(batch.calls) || !batch.calls.length ||
      batch.calls.some(call => !call || typeof call.id !== 'string' || !Number.isSafeInteger(call.chainId) ||
        !Number.isSafeInteger(call.projectId) || call.projectId <= 0 || !isAddress(call.authority ?? '') ||
        !isAddress(call.target ?? '') || !/^0x(?:[0-9a-f]{2})*$/iu.test(call.data ?? '')) ||
      new Set(batch.calls.map(call => call.id)).size !== batch.calls.length ||
      !Array.isArray(batch.completedIds) || batch.completedIds.some(id => !batch.calls.some(call => call.id === id)) ||
      !Array.isArray(batch.rounds) || encode(batch.rounds) !== encode(projectBatchRounds(batch.calls)) ||
      (batch.relayrPublished !== undefined && (!Array.isArray(batch.relayrPublished) ||
        batch.relayrPublished.some(round => !Number.isSafeInteger(round) || round < 0 || round >= batch.rounds.length))) ||
      (batch.relayrChainIds !== undefined && (!Array.isArray(batch.relayrChainIds) ||
        new Set(batch.relayrChainIds).size !== batch.relayrChainIds.length ||
        batch.relayrChainIds.some(chainId => !relayrSupportsChain(chainId) ||
          !batch.calls.some(call => call.chainId === chainId)))) ||
      !batch.submissions || !Array.isArray(batch.relayrRounds) || !aliases(batch).includes(scope)) {
    throw new Error('The saved project action could not be verified. Keep the original action pending.')
  }
  return batch
}

/** A batch call's direct send: held by the batch and call, so its journal recovers it by name. */
const batchCallNamespace = (batch: Pick<ProjectBatch, 'id'>, call: Pick<ProjectBatchCall, 'id'>) =>
  writeIntentKey('project-batch-call', { batch: batch.id, call: call.id })

/**
 * A batch call whose wallet submission the journal saved without its hash, as
 * the SDK's saved-attempt recovery reads it: held by the key its send was held
 * by. Its domain check is the call's own verified receipt; the journal's strict
 * re-read is the final say before a check or exit retires it.
 */
function batchCallAttempt(batch: ProjectBatch, call: ProjectBatchCall, kind: CallSubmission['kind'], verify: (hash: Hex) => Promise<TransactionReceipt>): SavedAttempt<TransactionReceipt> {
  const exact = { to: call.target, data: call.data, value: call.value ?? 0n }
  const attempt: SavedAttempt<TransactionReceipt> = {
    chainId: call.chainId,
    account: call.authority,
    safe: kind !== 'direct',
    namespaces: [kind === 'direct' ? batchCallNamespace(batch, call) : safeHoldNamespace(safeProposalKey(call.chainId, call.authority, exact))],
    saved: { started: true },
    async authenticate(hash) {
      if (!hash) return { result: 'unknown' }
      return verify(hash).then(receipt => ({ result: 'proven' as const, value: receipt }), () => ({ result: 'unknown' as const }))
    },
    // A strict, fresh read: storage that can't be read refuses (but under the warned exit).
    confirmRetirable: strictRetirable(() => attempt, () => {
      const now = readBatch(batch.scope)
      return !!now && now.id === batch.id && !now.completedIds.includes(call.id) && !now.submissions[call.id]?.hash
    }),
  }
  return attempt
}

const relayrScopeOf = (batch: Pick<ProjectBatch, 'id'>, round: number) => `project-batch:${batch.id}:${round}`
type BatchFee = Pick<RelayrPendingSession, 'paymentHash' | 'paymentChainId' | 'paymentStatus'> & { receiptConfirmed?: boolean }

/** Read the round's own funding identity. A discarded or unrelated transaction is never a funding receipt. */
function savedRoundFee(scope: string): BatchFee | null {
  try {
    const signed = loadRelayrPendingSession(scope)
    if (signed) return signed.paymentUnmatched || signed.discardable || signed.paymentStatus === 'unpaid' ? null :
      { paymentHash: signed.paymentHash, paymentChainId: signed.paymentChainId, paymentStatus: signed.paymentStatus }
    const raw = loadRawRelayrSession(scope)
    const fee = raw && rawRelayrFunding(raw)
    return fee ? { ...fee, receiptConfirmed: fee.paymentStatus === 'confirmed' } : null
  } catch {
    // The transport owns recovery from unreadable storage. Receipt links are optional.
    return null
  }
}

/** A batch can pay multiple independent fees. Never borrow the fee from an earlier round. */
export function projectBatchFees(batch: ProjectBatch) {
  return batch.rounds.flatMap((_ids, round) => {
    const fee = batch.relayrFees?.[round] ?? savedRoundFee(relayrScopeOf(batch, round))
    return fee?.paymentHash && /^0x[0-9a-f]{64}$/iu.test(fee.paymentHash) && Number.isSafeInteger(fee.paymentChainId) &&
      fee.paymentChainId && fee.paymentChainId > 0 && ['confirmed', 'reverted', 'submitted'].includes(fee.paymentStatus)
      ? [{ ...fee, round, paymentChainId: fee.paymentChainId, paymentHash: fee.paymentHash }] : []
  })
}

/** A round Relayr runs from its own account: every call permissionless, on chains it can be paid on, with no Safe connected. */
const relayrRuns = (calls: ProjectBatchCall[]) => !isSafeConnection(wagmiConfig) &&
  calls.every(call => call.relayr === 'permissionless' && relayrSupportsChain(call.chainId)) && relayrPaymentChains(calls.map(call => call.chainId)).length > 0
const savedRelayrRound = (scope: string) => loadRelayrPendingSession(scope) ?? loadRawRelayrSession(scope)

/**
 * The calls Relayr forwards for `account` under one payment: its own EOA's
 * calls on Relayr chains whose targets trust the forwarder, in the first
 * network family with more than one. Several on one chain run in order. Real and test funds never mix;
 * every other call keeps the separately reviewed direct path.
 */
async function relayGroupOf(batch: ProjectBatch, pending: ProjectBatchCall[], account: Address): Promise<ProjectBatchCall[]> {
  const relayrChainIds = batch.relayrChainIds ?? [1, 10, 8453, 42161]
  const eligibility = await Promise.all(pending.map(async call => {
    if (call.relayr !== undefined || !relayrChainIds.includes(call.chainId) || !relayrSupportsChain(call.chainId) || !isAddressEqual(call.authority, account) || batch.submissions[call.id]) return false
    const identity = await readAuthorityIdentity(clientFor(call.chainId), call.authority)
    return (identity?.kind === 'eoa' || identity?.kind === 'delegated-eoa') && await relayrTargetSupportsForwarder(call)
  }))
  const families = new Map<number, ProjectBatchCall[]>()
  for (const call of pending.filter((_call, index) => eligibility[index])) {
    const family = relayrPaymentChains([call.chainId])[0]
    if (family === undefined) continue
    families.set(family, [...(families.get(family) ?? []), call])
  }
  const group = [...families.values()].find(calls => calls.length > 1) ?? []
  // One bundle entry per chain runs that chain's calls in the order given: keep each chain's together.
  const chains = [...new Set(group.map(call => call.chainId))]
  return chains.flatMap(chainId => group.filter(call => call.chainId === chainId))
}

/** The calls of `round` and every later one: a relayed round also takes the later calls on its chains, under its one payment. */
const fromRound = (batch: ProjectBatch, round: number) => batch.rounds.slice(round).flat()
  .map(id => batch.calls.find(call => call.id === id)!)

/**
 * The calls one bundle forwards from `round` on: {@link relayGroupOf} over
 * `ahead` (the round's and later rounds' open calls), keeping on each chain
 * only the calls no other open call must run before. A later call never
 * overtakes an earlier one on its chain that goes another way, and a call
 * that carries value never shares its chain's entry.
 */
async function relayGroupFrom(batch: ProjectBatch, ahead: ProjectBatchCall[], account: Address): Promise<ProjectBatchCall[]> {
  const group = await relayGroupOf(batch, ahead, account)
  const blocked = new Set<number>()
  const heads = new Map<number, ProjectBatchCall>()
  const ordered = ahead.filter(call => {
    const head = heads.get(call.chainId)
    // A call that carries value keeps its chain's entry to itself (see RELAYR_BATCH_VALUE_LINE).
    if (!blocked.has(call.chainId) && group.includes(call) && !(head && ((head.value ?? 0n) > 0n || (call.value ?? 0n) > 0n))) {
      if (!head) heads.set(call.chainId, call)
      return true
    }
    blocked.add(call.chainId)
    return false
  })
  return ordered.length > 1 ? group.filter(call => ordered.includes(call)) : []
}

/**
 * "Round 1/2: quoting…" while rounds remain after this one, counting only rounds
 * left with calls this round's bundle did not take; "Quoting…" for a run's only round.
 */
export function roundLabel(batch: ProjectBatch, round: number, taken: ProjectBatchCall[], phase: string): string {
  const later = batch.rounds.slice(round + 1).filter(ids => ids.some(id =>
    !batch.completedIds.includes(id) && !taken.some(call => call.id === id))).length
  const total = round + 1 + later
  return total > 1 ? `Round ${round + 1}/${total}: ${phase}…` : `${phase[0].toUpperCase()}${phase.slice(1)}…`
}

/** A round the batch review showed as one Relayr round: its scope, the chain its fee bound is on, and its calls. */
type RelayedRound = { round: string; chainId: number; ids: string[]; raw: boolean }

/**
 * No relay session or publication marker shows that anything left this browser.
 * `relayrRounds` and `relayrCallIds` only plan a round: they are saved before its
 * first signature, and its session is saved before anything is posted.
 */
function withoutRelayEvidence(batch: ProjectBatch): boolean {
  return (batch.relayrPublished?.length ?? 0) === 0 &&
    batch.rounds.every((_round, index) => !hasRelayrPendingEvidence(relayrScopeOf(batch, index)) &&
      !loadRawRelayrSession(relayrScopeOf(batch, index)))
}

/** Only an untouched local intent may be replaced; zero receipts alone proves nothing. */
export function isProjectBatchDraft(batch: ProjectBatch): boolean {
  try {
    return batch.status === 'pending' && !batch.abandoned && batch.completedIds.length === 0 &&
      Object.keys(batch.submissions).length === 0 && withoutRelayEvidence(batch)
  } catch { return false }
}

/**
 * An untouched intent, or routing payments whose only attempt is a direct wallet
 * request that returned no hash. The router refuses a payment it has already
 * handled, so a fresh review cannot run one twice; the old journal stays abandoned.
 */
export function isReplaceableProjectBatch(batch: ProjectBatch): boolean {
  if (isProjectBatchDraft(batch)) return true
  try {
    const attempts = Object.values(batch.submissions)
    return batch.status === 'pending' && !batch.abandoned && batch.completedIds.length === 0 &&
      batch.calls.every(call => call.relayr === 'permissionless') &&
      attempts.length > 0 && attempts.every(attempt => attempt.kind === 'direct' && !attempt.hash) &&
      withoutRelayEvidence(batch)
  } catch { return false }
}

/**
 * Whether a saved batch can be dropped for a fresh review: `ready` when nothing
 * of it can still run, or `until` (milliseconds) when only signatures that were
 * never paid for hold it. Null while an outcome is unknown: resuming it decides.
 * Completed calls stay done, and a fresh review reads live state.
 */
export function projectBatchStartOver(batch: ProjectBatch, nowMs = Date.now()): 'ready' | { until: number } | null {
  const done = (id: string) => batch.completedIds.includes(id)
  if (batch.status !== 'pending' || batch.abandoned || !Object.keys(batch.submissions).every(done)) return null
  try {
    let until = 0
    for (let round = 0; round < batch.rounds.length; round++) {
      const scope = relayrScopeOf(batch, round)
      if (loadRawRelayrSession(scope)) return null
      if (hasRelayrPendingEvidence(scope)) {
        const session = loadRelayrPendingSession(scope)
        const expires = session && (session.discardable ? nowMs : relayrUnpaidUntil(session))
        if (!expires) return null
        until = Math.max(until, expires)
      } else if (batch.relayrPublished?.includes(round) && !(batch.relayrCallIds?.[String(round)] ?? batch.rounds[round]).every(done)) return null
    }
    return until > nowMs ? { until } : 'ready'
  } catch { return null }
}

/** Drop a saved batch that {@link projectBatchStartOver} clears, decided again under its locks. */
export async function startOverProjectBatch(scope: string, expectedId: string): Promise<void> {
  const original = readBatch(scope)
  // Finished or replaced in another tab: nothing is left to drop.
  if (original?.id !== expectedId) return
  return locked(aliases(original), async locks => {
    const batch = readBatch(scope)
    if (batch?.id !== expectedId || batch.status !== 'pending' || batch.abandoned) return
    if (projectBatchStartOver(batch) !== 'ready') throw new Error('Part of this action may still go through. Resume it to check.')
    for (let round = 0; round < batch.rounds.length; round++) {
      if (hasRelayrPendingEvidence(relayrScopeOf(batch, round))) await discardRelayrSession(relayrScopeOf(batch, round))
    }
    batch.abandoned = true
    await fence(locks, persist)(batch)
  })
}

/** Explain persisted evidence, never infer unpaid status from a zero completion count. */
export function projectBatchRecoveryReason(batch: ProjectBatch): string {
  if (batch.completedIds.length) return 'This batch has handled attempts. Resume it to finish checking the remaining outcomes.'
  if (Object.values(batch.submissions).some(submission => !submission.hash)) return 'A wallet request was opened without a saved transaction hash. It may still be submitted.'
  if (Object.keys(batch.submissions).length) return 'A transaction or Safe proposal was submitted. Its final outcome still needs checking.'
  try {
    for (let round = 0; round < batch.rounds.length; round++) {
      const session = loadRawRelayrSession(relayrScopeOf(batch, round))
      if (session?.phase === 'quoted') return 'A quote is saved. Re-check it to see whether it expired without funding.'
      if (session?.phase === 'publishing') return 'The fee quote did not arrive. Nothing was paid.'
      if (session) return 'A funding or execution attempt is saved. Resume it to verify its outcome before starting another batch.'
    }
  } catch { return 'Saved recovery data could not be verified. Keep it until its status can be checked.' }
  return 'This saved batch contains submission or relay evidence. Its status must be checked before replacing it.'
}

/** Reconcile expired, provably unfunded raw quotes without requesting signatures or payments. */
export async function recheckProjectBatch(scope: string, expectedId: string): Promise<boolean> {
  const original = readBatch(scope)
  if (!original || original.id !== expectedId) throw new Error('This saved batch changed. Reopen pending payments.')
  return locked(aliases(original), async batchLocks => {
    const batch = readBatch(scope)
    if (!batch || batch.id !== expectedId || encode(aliases(batch)) !== encode(aliases(original))) throw new Error('This saved batch changed. Reopen pending payments.')
    if (isProjectBatchDraft(batch)) return true
    if (batch.status !== 'pending' || batch.abandoned || batch.completedIds.length || Object.keys(batch.submissions).length) return false
    const scopes = batch.rounds.map((_round, index) => relayrScopeOf(batch, index))
    const verify = async (index: number, locks: TabLocks): Promise<boolean> => {
      if (index < scopes.length) return withRelayrScopeLock(`raw:${scopes[index]}`, raw => verify(index + 1, [...locks, ...raw]))
      for (const pendingScope of scopes) {
        if (hasRelayrPendingEvidence(pendingScope) || !await isRawRelayrSessionReleased(pendingScope)) return false
      }
      batch.abandoned = true
      await fence(locks, persist)(batch)
      return true
    }
    return verify(0, batchLocks)
  })
}

/**
 * A round whose published Relayr session is gone before its calls completed
 * was discarded, and its calls may already have run.
 */
function discardedRound(batch: ProjectBatch): boolean {
  return (batch.relayrPublished ?? []).some(round => !savedRelayrRound(relayrScopeOf(batch, round)) &&
    (batch.relayrCallIds?.[String(round)] ?? []).some(id => !batch.completedIds.includes(id)))
}

/**
 * Completed journals remain as tombstones; the next reviewed action can
 * replace their aliases. A journal one of whose rounds was discarded is
 * abandoned (ruling R114 (f)): nothing sends its reviewed calls again, and
 * the next review reads live state.
 */
export function loadProjectBatch(scope: string): ProjectBatch | null {
  const batch = readBatch(scope)
  if (batch?.status === 'pending' && !batch.abandoned && discardedRound(batch)) {
    batch.abandoned = true
    persist(batch)
  }
  return batch?.status === 'pending' && !batch.abandoned ? batch : null
}

/** Discover durable action journals without rewriting their original recovery identities. */
export function loadProjectBatches(action: string): ProjectBatch[] {
  if (typeof window === 'undefined') return []
  const storage = window.localStorage
  const prefix = `${PREFIX}alias:${action}:`
  const scopes: string[] = []
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index)
    if (key?.startsWith(prefix)) scopes.push(key.slice(`${PREFIX}alias:`.length))
  }
  const batches = new Map<string, ProjectBatch>()
  for (const scope of scopes) {
    const batch = loadProjectBatch(scope)
    if (batch) batches.set(batch.id, batch)
  }
  return [...batches.values()]
}

function persist(batch: ProjectBatch, attach = false): void {
  const key = `${PREFIX}journal:${batch.id}`
  const raw = encode(batch)
  try {
    window.localStorage.setItem(key, raw)
    if (window.localStorage.getItem(key) !== raw) throw new Error('Storage verification failed')
    if (attach) for (const alias of aliases(batch)) {
      const aliasKey = `${PREFIX}alias:${alias}`
      window.localStorage.setItem(aliasKey, batch.id)
      if (window.localStorage.getItem(aliasKey) !== batch.id) throw new Error('Storage verification failed')
    }
  } catch {
    throw new Error('Could not save project transaction recovery. Keep this action open and restore browser storage before continuing.')
  }
}

function identity(calls: ProjectBatchCall[]): string {
  return encode(calls.map(({ reverifyAuthority: _verify, onSending: _sending,
    onSubmitted: _submitted, onSafePrepared: _safe, onBeforeSubmissionAborted: _aborted, gas: _gas, ...call }) => call))
}

/** A later call on the same chain waits for the earlier call's canonical receipt. */
export function projectBatchRounds(calls: ProjectBatchCall[]): string[][] {
  // These calls authenticate independent retained payments; none depends on
  // another's nonce or execution. Relayr quotes all entries with one payment.
  if (calls.length && calls.every(call => call.relayr === 'permissionless')) return [calls.map(call => call.id)]
  const next = new Map<number, number>()
  const rounds: string[][] = []
  for (const call of calls) {
    const round = next.get(call.chainId) ?? 0
    ;(rounds[round] ??= []).push(call.id)
    next.set(call.chainId, round + 1)
  }
  return rounds
}

/** `run` under every scope's lock, handed all of them. */
async function locked<T>(scopes: string[], run: (locks: TabLocks) => Promise<T>, index = 0, held: TabLocks = []): Promise<T> {
  if (index === scopes.length) return run(held)
  return withRelayrScopeLock(`project-batch:${scopes[index]}`, locks => locked(scopes, run, index + 1, [...held, ...locks]))
}

/**
 * An authenticated inner failure consumed the saved proposal's nonce, so its
 * call can be released. Outer reverts and missing proof keep the journal held.
 */
class SafeSubmissionSettled extends Error {}

/** A saved Safe proposal whose authenticated inner call failed. */
const SAFE_SUBMISSION_FAILED = 'The saved Safe proposal failed onchain. Review it again.'

async function verifyReceipt(call: ProjectBatchCall, hash: Hex, safeHash?: Hex, acceptReverted = false): Promise<TransactionReceipt> {
  const client = clientFor(call.chainId)
  const [tx, receipt] = await Promise.all([
    client.getTransaction({ hash }), client.getTransactionReceipt({ hash }),
  ])
  if (tx.hash.toLowerCase() !== hash.toLowerCase() || tx.chainId !== call.chainId ||
      receipt.transactionHash.toLowerCase() !== hash.toLowerCase() || tx.blockHash !== receipt.blockHash) {
    throw new Error('The original transaction has not proven successful. Keep its saved recovery record.')
  }
  // Only a canonical receipt decides a saved call, a release included.
  const block = await client.getBlock({ blockNumber: receipt.blockNumber })
  if (!block.hash || block.hash !== receipt.blockHash) {
    throw new Error('The original project receipt is no longer canonical. Check it again before continuing.')
  }
  if (safeHash) {
    const execution = await readSafeAppExecution({
      client: { getTransaction: async () => tx },
      receipt,
      safe: call.authority,
      proposalHash: safeHash,
      calls: [{ to: call.target, data: call.data, value: call.value }],
    })
    if (execution.status === 'failed') throw new SafeSubmissionSettled(SAFE_SUBMISSION_FAILED)
    if (execution.status !== 'success') throw new Error(SAFE_PROPOSAL_UNCONFIRMED)
    return receipt
  }
  if (receipt.status !== 'success' && !(acceptReverted && receipt.status === 'reverted')) {
    throw new Error('The original transaction has not proven successful. Keep its saved recovery record.')
  }
  if (!tx.to || !isAddressEqual(tx.from, call.authority) ||
      !isAddressEqual(tx.to, call.target) || tx.input.toLowerCase() !== call.data.toLowerCase() ||
      tx.value !== (call.value ?? 0n)) {
    throw new Error('The receipt belongs to a different project transaction. Keep the original action pending.')
  }
  return receipt
}

/** JB Center's RPC answers eth_getLogs over at most this many blocks. */
const LOG_WINDOW_BLOCKS = 500n
/**
 * One look scans at most this many windows (50,000 blocks). Past that it
 * stops, records how far it read, and the next resume continues from there.
 */
const LOG_WINDOWS_PER_LOOK = 100
/**
 * A scan records blocks as read only this far behind the latest one: a reorg
 * there could still add the execution, so every look reads them again. One
 * window (one more request a look) is deeper than Ethereum's 64-block finality
 * and minutes of blocks on the L2s.
 */
const SCAN_SETTLED_DEPTH = LOG_WINDOW_BLOCKS

/**
 * The Safe's execution of `submission` in its logs since the submission,
 * null when the scan read up to the latest block and found none, or
 * 'unfinished' when it stopped at its bound first, so its absence proves
 * nothing yet.
 */
async function safeExecution(
  call: ProjectBatchCall,
  submission: CallSubmission,
  recordScan: (scannedTo: bigint) => Promise<void>,
): Promise<Hex | null | 'unfinished'> {
  if (!submission.hash || submission.fromBlock === undefined) return null
  const client = clientFor(call.chainId)
  const latest = await client.getBlockNumber()
  const settled = latest - SCAN_SETTLED_DEPTH
  // Event provenance is the Safe contract itself; a service status cannot complete a call.
  let start = submission.scannedTo !== undefined ? submission.scannedTo + 1n : submission.fromBlock
  for (let window = 0; window < LOG_WINDOWS_PER_LOOK && start <= latest; window += 1) {
    const end = start + LOG_WINDOW_BLOCKS - 1n < latest ? start + LOG_WINDOW_BLOCKS - 1n : latest
    const logs = await client.getLogs({ address: call.authority, fromBlock: start, toBlock: end })
    // Its ExecutionFailure is a result too: a failed call is settled, never left pending.
    const log = logs.find(log => isSafeExecutionLog(log, call.authority, submission.hash!))
    if (log?.transactionHash) return log.transactionHash
    const read = end < settled ? end : settled
    if (read >= start) await recordScan(read)
    start = end + 1n
  }
  return start <= latest ? 'unfinished' : null
}

export async function runProjectBatch({
  scope, action, account, calls, expectedBatchId, replaceDraft, title = 'Review project actions', reverify, reconcileUnsubmitted, reconcileObsoleteSafe, acceptRevertedTransactions = false, verifyCompletion, onProgress, onRelayrProgress, onRelayPlanned, onReceiptPending, onBeforePayment, onAttempts, signal,
}: {
  scope: string
  action: string
  account: Address
  /**
   * The flow's: when it aborts, a wait for a Safe to execute a call ends, and
   * the call stays submitted in the journal.
   */
  signal: AbortSignal
  calls?: ProjectBatchCall[]
  /** Bind an open recovery review to its original journal, even if another tab completes it. */
  expectedBatchId?: string
  /** Replace only this untouched intent, revalidated under every old and new alias lock. */
  replaceDraft?: { scope: string; id: string }
  title?: string
  reverify?: (call: ProjectBatchCall) => Promise<void>
  /** Permissionless actions may change elsewhere. Never applies to a submitted call. */
  reconcileUnsubmitted?: (call: ProjectBatchCall) => Promise<boolean>
  /** Retain the authenticated proposal while marking an irrevocably resolved payment obsolete. */
  reconcileObsoleteSafe?: (call: ProjectBatchCall, proposal: SafeQueuedTransaction) => Promise<boolean>
  /** Finish canonical, exact direct attempts that reverted; callers must display that outcome. */
  acceptRevertedTransactions?: boolean
  /** Application events may report a failed distribution despite a successful outer receipt. */
  verifyCompletion?: (call: ProjectBatchCall, receipt: TransactionReceipt) => Promise<void>
  onReceiptPending?: (pending: boolean) => void
  onRelayrProgress?: (progress: RelayrStepProgress | undefined) => void
  /** How many of the reviewed calls Relayr forwards under one payment. */
  onRelayPlanned?: (count: number) => void
  onProgress?: (progress: { message: string; completed: number; total: number; round: number; rounds: number }) => void
  /** Nothing left to cancel without cost: the fee quote is saved, or this run needs no quote. */
  onBeforePayment?: () => void
  /** Display only: each routing payment's progress, by call id. */
  onAttempts?: (attempts: Record<string, RawAttempt>) => void
}): Promise<ProjectBatch> {
  assertNoViewAs()
  const startChainId = getAccount(wagmiConfig).chainId
  const previous = loadProjectBatch(scope)
  const proposedCalls = calls ?? previous?.calls
  if (!proposedCalls?.length) throw new Error('Choose at least one project action.')
  if (proposedCalls.some(call => call.relayr === 'permissionless') && !reverify) {
    throw new Error('Permissionless routing calls require live validation before Relayr submission.')
  }
  if (new Set(proposedCalls.map(call => call.id)).size !== proposedCalls.length) {
    throw new Error('Each reviewed project call must have a unique identifier.')
  }
  const draft = replaceDraft ? readBatch(replaceDraft.scope) : null
  if (replaceDraft && (!calls || expectedBatchId || draft?.id !== replaceDraft.id || !isReplaceableProjectBatch(draft))) {
    throw new Error('This saved batch may already be underway. Reopen pending payments to resume it.')
  }
  const scopes = [...new Set([...aliases({ scope, action, calls: proposedCalls }), ...(draft ? aliases(draft) : [])])].sort()
  return locked(scopes, async locks => {
    const save = fence(locks, persist)
    const replacing = replaceDraft ? readBatch(replaceDraft.scope) : null
    if (replaceDraft && (replacing?.id !== replaceDraft.id || !isReplaceableProjectBatch(replacing) ||
      encode(aliases(replacing)) !== encode(aliases(draft!)))) {
      throw new Error('This saved batch changed in another tab. Reopen pending payments to resume it.')
    }
    let batch = loadProjectBatch(scope)
    if (batch?.id === replacing?.id) batch = null
    for (const alias of scopes) {
      const saved = loadProjectBatch(alias)
      if (!saved || saved.id === replacing?.id) continue
      if (batch && batch.id !== saved.id) throw new Error('Another selected project already has an unfinished action. Resume it first.')
      batch = saved
    }
    if (expectedBatchId && batch?.id !== expectedBatchId) {
      throw new Error('This saved action completed or changed in another tab. Reopen the project action to review its current status.')
    }
    if (batch && (batch.action !== action || !isAddressEqual(batch.account, account) ||
        (calls && identity(calls) !== identity(batch.calls)))) {
      throw new Error('An unfinished action has different reviewed settings or a different wallet. Resume its original saved calls first.')
    }
    const checkAccount = () => {
      assertNoViewAs()
      const live = getAccount(wagmiConfig).address
      if (!live || !isAddressEqual(live, account)) throw new Error('Connected wallet changed. Switch back to the wallet that reviewed this action.')
    }
    checkAccount()
    if (replacing) { replacing.abandoned = true; await save(replacing) }
    // This run's one review of every call, and whether it showed them as Safe-app proposals.
    let reviewed: { plan: ReviewedPlan; viaSafe: boolean; relayed: Map<number, RelayedRound> } | undefined
    try {
    if (!batch) {
      const frozen = decode<ProjectBatchCall[]>(encode(proposedCalls))
      batch = { version: 1, id: crypto.randomUUID(), scope, action, account, title,
        status: 'pending', calls: frozen, completedIds: [], rounds: projectBatchRounds(frozen),
        submissions: {}, relayrRounds: [],
        relayrChainIds: [...new Set(frozen.map(call => call.chainId).filter(relayrSupportsChain))] }
      // Save the entire intent and every participant before any signature can escape.
      await save(batch, true)
      if (batch.calls.every(call => call.relayr === 'permissionless')) {
        await mapConcurrentChecks(batch.calls, async call => { await reverify?.(call) })
      } else for (const call of batch.calls) await reverify?.(call)
      // This one review covers each wallet send below. A call's gas cap is not
      // its sent gas limit, which is measured at send time, so it is not shown.
      const viaSafe = isSafeConnection(wagmiConfig)
      const { reviewPlan } = await loadReviewEngine()
      const planned = batch
      // A round is shown as one Relayr round, its fee bound on the wallet's
      // chain, when Relayr takes payment there.
      const relayed = new Map<number, RelayedRound>()
      if (!viaSafe && startChainId !== undefined) for (const [index, ids] of planned.rounds.entries()) {
        const calls = ids.map(id => planned.calls.find(item => item.id === id)!)
        const raw = relayrRuns(calls)
        // An earlier relayed round already took the later calls it could.
        const taken = [...relayed.values()].flatMap(round => round.ids)
        const group = raw ? calls : await relayGroupFrom(planned, fromRound(planned, index).filter(call => !taken.includes(call.id)), account)
        if (group.length && relayrPaymentChains(group.map(call => call.chainId)).includes(startChainId)) {
          relayed.set(index, { round: relayrScopeOf(planned, index), chainId: startChainId, ids: group.map(call => call.id), raw })
        }
      }
      onRelayPlanned?.([...relayed.values()].reduce((count, round) => count + round.ids.length, 0))
      const relayedOf = (call: ProjectBatchCall) => [...relayed.values()].find(({ ids }) => ids.includes(call.id))
      const plan = await reviewPlan({ account, title,
        description: `${batch.calls.every(call => call.relayr === 'permissionless') && !viaSafe ? 'Pay network fees once for this batch. Each payment has its own result.' : relayed.size === 1 && [...relayed.values()][0].ids.length === batch.calls.length ? 'Pay network fees once for this batch. Calls on the same chain run in order.' : 'Review each destination and its amounts. Later calls on the same chain wait for earlier calls to finish.'}${viaSafe ? ` ${SAFE_NONCE_GUIDANCE}` : ''}`,
        ...(viaSafe ? { confirmLabel: 'Agree & continue to Safe' } : {}),
        // A round Relayr runs goes from its own account; every other call from its authority.
        // A forwarded round's requests show with the gas each signs, as the account's own.
        ...(relayed.size ? { relayrRounds: Object.fromEntries([...relayed.values()].map(({ round, chainId }) => [round, { paymentChainId: chainId }])) } : {}),
        calls: batch.calls.map(call => { const tag = relayedOf(call); return { chainId: call.chainId,
          from: relayrRuns(planned.rounds.find(ids => ids.includes(call.id))!.map(id => planned.calls.find(item => item.id === id)!)) ? 'relayr' as const : tag ? account : call.authority,
          ...(tag && !tag.raw ? { gas: relayrForwardGas(call) } : {}), ...(tag ? { relayrRound: tag.round } : {}),
          to: call.target, data: call.data, value: call.value ?? 0n, label: call.label, abi: call.abi,
          functionName: call.functionName, args: call.args, contractName: call.contractName } }) }, reviewedSendDeps)
      reviewed = { plan, viaSafe, relayed }
    }
    const journal = batch
    const reportRelayr = (event: RelayrProgress, signedCalls: ProjectBatchCall[]) =>
      onRelayrProgress?.({ event, callIndexes: signedCalls.map(call => journal.calls.findIndex(item => item.id === call.id)),
        chainIds: signedCalls.map(call => call.chainId) })
    const rememberRound = (round: number, executions: [string, Hex][]) => {
      const fee = savedRoundFee(relayrScopeOf(journal, round))
      if (fee) (journal.relayrFees ??= {})[round] = fee
      Object.assign(journal.relayrExecutions ??= {}, Object.fromEntries(executions))
    }
    const complete = async (ids: string[]) => {
      journal.completedIds = [...new Set([...journal.completedIds, ...ids])]
      if (journal.completedIds.length === journal.calls.length) journal.status = 'complete'
      await save(journal)
    }
    if (journal.completedIds.length === journal.calls.length) { await complete([]); return journal }
    const report = (message: string, round: number) => onProgress?.({ message,
      completed: journal.completedIds.length, total: journal.calls.length, round: round + 1, rounds: journal.rounds.length })
    // Only an authenticated inner failure releases a saved Safe submission.
    // Uncertain execution evidence keeps the original call held across resume.
    const verifySubmitted = async (call: ProjectBatchCall, execution: Hex, safeHash?: Hex) => {
      onReceiptPending?.(true)
      try {
        return await verifyReceipt(call, execution, safeHash, acceptRevertedTransactions)
      } catch (error) {
        if (error instanceof SafeSubmissionSettled) {
          delete journal.submissions[call.id]
          await save(journal)
        }
        throw error
      } finally { onReceiptPending?.(false) }
    }

    for (let round = 0; round < journal.rounds.length; round++) {
      let pending = journal.rounds[round].filter(id => !journal.completedIds.includes(id))
        .map(id => journal.calls.find(call => call.id === id)!)
      if (!pending.length) continue
      onRelayrProgress?.(undefined)
      checkAccount()
      const relayrScope = relayrScopeOf(journal, round)
      // This run's review showed this round as one Relayr round; a changed connection reviews it again.
      const tag = reviewed && reviewed.viaSafe === isSafeConnection(wagmiConfig) ? reviewed.relayed.get(round) : undefined
      const parent = tag && reviewed ? { plan: reviewed.plan, round: tag.round, chainId: tag.chainId } : undefined
      const rawSaved = loadRawRelayrSession(relayrScope)
      if (rawSaved || (relayrRuns(pending) && pending.every(call => !journal.submissions[call.id]))) {
        const boundIds = journal.relayrCallIds?.[String(round)]
        let rawCalls = boundIds ? pending.filter(call => boundIds.includes(call.id)) : pending
        if (!rawSaved && !boundIds) {
          for (const call of rawCalls) if (await reconcileUnsubmitted?.(call)) await complete([call.id])
          rawCalls = rawCalls.filter(call => !journal.completedIds.includes(call.id))
        }
        if (rawCalls.length) {
          ;(journal.relayrCallIds ??= {})[String(round)] = rawCalls.map(call => call.id)
          await save(journal)
          const notePublished = async () => {
            if (!loadRawRelayrSession(relayrScope) || journal.relayrPublished?.includes(round)) return
            ;(journal.relayrPublished ??= []).push(round)
            await save(journal)
          }
          try {
            await runRawRelayrCalls({ calls: rawCalls, account, pendingScope: relayrScope,
              preferredPaymentChainId: startChainId, signal, onQuoted: onBeforePayment, ...(tag?.raw ? { planned: parent } : {}),
              onRelayrProgress: event => reportRelayr(event, []),
              onAttempts: attempts => onAttempts?.(Object.fromEntries(rawCalls.map((item, index) => [item.id, attempts[index]]))),
              reverify: async () => { checkAccount(); await mapConcurrentChecks(rawCalls, async call => { await reverify?.(call) }); checkAccount() },
              // Best effort while it runs: the `finally` below records it for certain.
              onProgress: progress => { void notePublished().catch(() => undefined); report(progress.message, round) },
              onComplete: async receipts => {
                if (receipts.length !== rawCalls.length) throw new Error('The original bundle has not identified an exact receipt for every pending payment.')
                for (let index = 0; index < rawCalls.length; index++) {
                  if (receipts[index].status === 'reverted' && !acceptRevertedTransactions) throw new Error('A relayed project action reverted.')
                  await verifyCompletion?.(rawCalls[index], receipts[index])
                }
                rememberRound(round, rawCalls.map((call, index) => [call.id, receipts[index].transactionHash]))
                await complete(rawCalls.map(call => call.id))
              },
            })
          } finally { await notePublished() }
        }
        pending = pending.filter(call => !journal.completedIds.includes(call.id))
        if (!pending.length) continue
      }
      onBeforePayment?.()
      const boundRelayIds = journal.relayrCallIds?.[String(round)]
      // A relayed round also runs the later calls on its chains: one bundle, one payment.
      const ahead = fromRound(journal, round).filter(call => !journal.completedIds.includes(call.id))
      // The saved ids keep each chain's calls together, in order: the bundle needs them that way.
      const inOrder = (ids: string[]) => ids.flatMap(id => ahead.filter(call => call.id === id))
      let relayCalls = boundRelayIds ? inOrder(boundRelayIds) : []
      const savedRelay = loadRelayrPendingSession(relayrScope)
      if (!boundRelayIds && (journal.relayrRounds.includes(round) || savedRelay)) relayCalls = pending
      if (!boundRelayIds && !journal.relayrRounds.includes(round) && !savedRelay && !isSafeConnection(wagmiConfig)) {
        // The calls the review showed as this round's Relayr round go as that round; a saved round owns one paid bundle.
        relayCalls = tag && !tag.raw ? inOrder(tag.ids) : await relayGroupFrom(journal, ahead, account)
      }
      if (relayCalls.length) {
        onRelayPlanned?.(relayCalls.length)
        if (!journal.relayrRounds.includes(round)) journal.relayrRounds.push(round)
        ;(journal.relayrCallIds ??= {})[String(round)] = relayCalls.map(call => call.id)
        await save(journal)
        report('Preparing cross-chain transactions…', round)
        // Once its signed requests leave this browser, a session that later goes
        // without completing these calls was discarded (see loadProjectBatch).
        const notePublished = async () => {
          if (!loadRelayrPendingSession(relayrScope) || journal.relayrPublished?.includes(round)) return
          ;(journal.relayrPublished ??= []).push(round)
          await save(journal)
        }
        await notePublished()
        try {
          await runRelayrCalls({ calls: relayCalls, account, pendingScope: relayrScope, preferredPaymentChainId: startChainId,
            ...(tag && !tag.raw ? { parent } : {}),
            reverify: async () => { checkAccount(); for (const call of relayCalls) await reverify?.(call) },
            onProgress: progress => {
              reportRelayr(progress, relayCalls)
              report(progress.phase === 'executing'
              ? `Reported status: ${progress.done}/${progress.total} destinations complete; verifying their transactions…`
              : roundLabel(journal, round, relayCalls, progress.phase.replaceAll('-', ' ')), round)
            },
            onComplete: async records => {
              const executions: [string, Hex][] = []
              for (const call of relayCalls) {
                const matching = records.filter(record => relayrRecordChain(record) === call.chainId)
                const hash = matching.length === 1 ? relayrDestinationHash(matching[0]) : null
                if (hash) executions.push([call.id, hash])
                if (verifyCompletion) {
                  if (!hash) throw new Error('The original bundle has not identified an exact receipt for every project action.')
                  await verifyCompletion(call, await clientFor(call.chainId).getTransactionReceipt({ hash }))
                }
              }
              rememberRound(round, executions)
              await complete(relayCalls.map(call => call.id))
            },
          })
        } finally {
          await notePublished()
        }
        pending = pending.filter(call => !journal.completedIds.includes(call.id))
      }
      for (const call of pending) {
        onRelayrProgress?.(undefined)
        checkAccount()
        let saved: CallSubmission | undefined = journal.submissions[call.id]
        if (saved && !saved.hash && saved.kind !== 'safe') {
          // A submission saved without its hash (a reload between the hold saving it and the journal):
          // the SDK recovers it from its hold first, never resending what may be out.
          const recovered = await recoverSaved(
            batchCallAttempt(journal, call, saved.kind, hash => verifySubmitted(call, hash)),
            clientFor(call.chainId) as unknown as WriteHoldClient,
          )
          if (recovered.status === 'done' && recovered.result === 'success' && recovered.authenticated) {
            await verifyCompletion?.(call, recovered.value)
            await complete([call.id])
            continue
          }
          if (recovered.status === 'done' && recovered.result === 'success') {
            if (!recovered.hash) throw new Error('This project action went through. Its result is still confirming. Check this batch again.')
            if (saved.kind === 'safe-connector') {
              // The hold settled the Safe's execution of this exact call (its hash is the execution, not a proposal):
              // the action is done, checked by its own completion rule.
              await verifyCompletion?.(call, await clientFor(call.chainId).getTransactionReceipt({ hash: recovered.hash }))
              await complete([call.id])
              continue
            }
            journal.submissions[call.id] = { ...saved, hash: recovered.hash }
            await save(journal)
          } else {
            // A proven revert, or retired (the user's check or exit): nothing is out, so it is sent again.
            delete journal.submissions[call.id]
            await save(journal)
          }
          saved = journal.submissions[call.id]
        }
        if (saved) {
          if (!saved.hash) throw new Error('A wallet submission may still be pending. Check the original wallet activity; do not submit this call again.')
          let execution: Hex | null = null
          const recordScan = async (scannedTo: bigint) => {
            journal.submissions[call.id] = { ...journal.submissions[call.id], scannedTo }
            await save(journal)
          }
          if (saved.kind === 'direct') execution = saved.hash
          else if (saved.kind === 'safe') {
            const scanned = await safeExecution(call, saved, recordScan)
            // A scan stopped at its bound proves no absence: neither obsolete nor still queued yet.
            if (scanned === 'unfinished') {
              report("This Safe proposal's history is still being read. Check this batch again to continue.", round)
              return journal
            }
            execution = scanned
          } else {
            const scanned = await safeExecution(call, saved, recordScan)
            execution = scanned === 'unfinished' ? null : scanned
            try { execution ??= await waitForSafeExecutionHash(call.chainId, saved.hash, { signal, lookMs: 15_000 }) }
            catch (error) {
              // Safe's service says it ran and failed: its own receipt decides.
              // Anything else may still execute.
              const recorded = await reportedSafeExecution(error, call.chainId, call.authority, saved.hash, SAFE_SERVICE)
              if (recorded) execution = recorded
              else {
                report('The saved Safe proposal is still pending. Execute it in Safe, then check this batch again.', round)
                return journal
              }
            }
          }
          if (execution) {
            const receipt = await verifySubmitted(call, execution, saved.kind === 'direct' ? undefined : saved.hash)
            await verifyCompletion?.(call, receipt)
            await complete([call.id])
            continue
          }
          const proposal = saved.safeTx
          if (saved.kind === 'safe' && proposal && reconcileObsoleteSafe &&
            safeTransactionMatchesCall(proposal, { to: call.target, data: call.data, value: call.value }) &&
            canonicalSafeTxHash(call.chainId, call.authority, proposal).toLowerCase() === saved.hash.toLowerCase() &&
            await reconcileObsoleteSafe(call, { ...proposal, safeTxHash: saved.hash })) {
            await complete([call.id])
            continue
          }
          if (saved.kind !== 'safe') return journal
        }
        if (!saved && await reconcileUnsubmitted?.(call)) {
          await complete([call.id])
          continue
        }
        await reverify?.(call)
        // Capture the scan floor before looking up an existing Safe proposal: it
        // can execute between that lookup and the prepared callback.
        const fromBlock = saved?.fromBlock ?? await clientFor(call.chainId).getBlockNumber()
        let result
        let sending: CallSubmission | undefined
        try {
          result = await runAuthorityCalls({ calls: [{ ...call,
          holdNamespace: batchCallNamespace(journal, call),
          reverifyAuthority: async () => { checkAccount(); await reverify?.(call) },
          onSending: async kind => {
            sending = { kind, fromBlock }
            journal.submissions[call.id] = sending
            await save(journal)
          },
          onBeforeSubmissionAborted: async () => {
            if (!sending || journal.submissions[call.id] !== sending || sending.hash) return
            delete journal.submissions[call.id]
            await save(journal)
          },
          onSubmitted: async (hash, kind) => { journal.submissions[call.id] = { kind, hash, fromBlock }; await save(journal) },
          onSafePrepared: async tx => {
            const hash = canonicalSafeTxHash(call.chainId, call.authority, tx)
            if (saved?.hash && hash.toLowerCase() !== saved.hash.toLowerCase()) {
              throw new Error('The Safe nonce changed. Keep checking the exact original proposal before creating another one.')
            }
            // The same proposal again keeps what its submission already holds, its scan included.
            journal.submissions[call.id] = { ...journal.submissions[call.id], kind: 'safe', hash, safeTx: tx,
              fromBlock }
            await save(journal)
          },
          }], locks, onProgress: progress => {
            onReceiptPending?.(!!progress.receiptPending)
            report(progress.message, round)
          },
          // A resumed batch, or a connection that changed since, reviews each send again.
          ...(reviewed && reviewed.viaSafe === isSafeConnection(wagmiConfig) ? { plan: reviewed.plan } : {}), signal })
        } catch (error) {
          const submission = journal.submissions[call.id]
          const receipt = acceptRevertedTransactions && submission?.kind === 'direct' && submission.hash
            ? await verifyReceipt(call, submission.hash, undefined, true).catch(() => null)
            : null
          if (receipt?.status !== 'reverted') throw error
          await verifyCompletion?.(call, receipt)
          await complete([call.id])
          continue
        }
        const submission = journal.submissions[call.id]
        const safeResult = result.safeResults[0]
        const execution = result.directResults[0] ?? (safeResult?.status === 'executed' ? safeResult.transactionHash : undefined)
        if (execution) {
          const receipt = await verifySubmitted(call, execution, submission?.kind !== 'direct' ? submission?.hash : undefined)
          await verifyCompletion?.(call, receipt)
          await complete([call.id])
        } else {
          report('The saved Safe proposal is awaiting execution. Continue it in the multisig queue, then resume this batch.', round)
          return journal
        }
      }
    }
    return journal
    } catch (error) {
      if (batch) {
        // An unsigned quote request that returned nothing reserved nothing: the next review starts clean.
        if (error instanceof RawQuoteNotObtainedError && !Object.keys(batch.submissions).length) { batch.abandoned = true; await save(batch) }
        if (isDefiniteWalletRejection(error)) {
          let changed = false
          for (const [id, submission] of Object.entries(batch.submissions)) {
            if (!submission.hash) { delete batch.submissions[id]; changed = true }
          }
          if (changed) await save(batch)
        }
        // A cancelled review or failed preflight exposes no executable request.
        // Published signatures, unknown sends, and completed calls remain recoverable.
        if (isProjectBatchDraft(batch)) { batch.abandoned = true; await save(batch) }
      }
      throw error
    }
  })
}
