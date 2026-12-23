'use client'

import { fence, withTabLocks, type TabLocks } from '@/lib/tab-locks'
import { assertLocksHeld, keepOutcome, LockLostError } from '@bananapus/nana-sdk-core/review/locks'
import { relayrPaymentReview } from '@/lib/relayr-payment-review'

import { getAccount } from '@wagmi/core'
import {
  JBCoreContracts,
  erc2771ForwarderAbi,
  jbV6ContractAddress,
  type JBChainId,
} from '@bananapus/nana-sdk-core'
import {
  decodeFunctionResult,
  encodeFunctionData,
  formatEther,
  isAddress,
  isAddressEqual,
  isHash,
  keccak256,
  maxUint256,
  stringToHex,
  type Abi,
  type Address,
  type Hex,
  type TransactionReceipt,
} from 'viem'
import { SUPPORTED_CHAINS, wagmiConfig } from '@/providers/Providers'
import { requireFundingChainSelection } from '@/lib/transaction-review'
import { loadReviewEngine, loadReviewedSendDeps } from '@/lib/preload-review'
import type { ReviewContextRow, ReviewedPlan } from '@bananapus/nana-sdk-core/review'
import {
  isDefiniteWalletRejection,
  WalletNotInvokedError,
  relayrDiscardLine,
  relayrHeldMessage as sharedRelayrHeldMessage,
  simulateStateChangingTransaction,
} from '@bananapus/nana-sdk-core/review'
import { assertNoViewAs } from '@/lib/viewAs'
import { captureWalletContext } from '@/lib/wallet-context'
import { withForwarderAuthorizationLock } from '@/lib/forwarder-authorization'
import {
  MAX_RELAYR_SENT_PAYMENTS,
  RELAYR_API,
  RELAYR_REQUEST_RUN_MARGIN_SECONDS,
  RELAYR_PAYMENT_GAS,
  RELAYR_UUID_RE,
  RelayrDestinationRevertedError,
  RelayrPaymentNotSentError,
  RelayrPaymentRevertedError,
  RelayrProofError,
  TRUSTED_FORWARDER_ABI,
  bindRelayrQuote,
  isRelayrDiscardReason,
  proveSavedRelayrPayment,
  relayrBundleRequest,
  relayrDestinationHash,
  relayrDestinationHashes,
  RELAYR_BATCH_VALUE_LINE,
  relayrForwardEntry,
  relayrForwardRequest,
  relayrForwardRequests,
  relayrForwarderDeadline,
  relayrPaymentChains,
  relayrPaymentDetails,
  relayrPaymentOptions,
  relayrProgress,
  relayrQuotedOptions,
  relayrRecordChain,
  relayrRequestStates,
  relayrRequestsDead,
  relayrRequestsVerdict,
  relayrRetryOption,
  relayrSentPaymentsSnapshot,
  relayrSessionOutcome,
  relayrSignedRequests,
  simulateRelayrForwardEntry,
  relayrStateIsSuccess,
  relayrSupportsChain,
  relayrWalletPaymentError,
  requireRelayrPaymentRuntime,
  requireRelayrRetry,
  revertedRelayrQuote,
  sentRelayrPayment,
  simulateRelayrPayment,
  verifyRelayrDestinations,
  verifyRelayrDestination,
  verifyRelayrPayment,
  type RelayrDiscardReason,
  type RelayrEntry,
  type RelayrPayment,
  type RelayrPaymentDetails,
  type RelayrQuote,
  type RelayrRequestsVerdict,
  type RelayrSentPayment,
  type RelayrSessionOutcome,
  type RelayrTransactionRecord,
} from '@bananapus/nana-sdk-core/review/relayr'
import { isSafeConnection } from '@/lib/safe-connector'
import { formatDateTime } from '@/lib/format'
import type { SafeRelayrSession } from '@bananapus/nana-sdk-core/review/safe-relayr'
import { publicClient } from '@/lib/wallet-core'

const RELAYR_PENDING_PREFIX = 'jb-relayr-pending-v1:'
/** Room for a failed ask and a second one: a four-chain quote takes about 20 s, and a failure up to 40. */
const RELAYR_QUOTE_TIMEOUT_MS = 90_000
const RELAYR_QUOTE_ATTEMPTS = 3
/**
 * A saved request is reused for a new quote only while it has this long left:
 * a quote's payment window (about 10 minutes, with slack) plus the time the
 * SDK leaves Relayr to run a paid bundle. Any less and the quote offers no
 * payable option, so the session waits for its requests to expire and signs again.
 */
export const RELAYR_REQUEST_REFRESH_SECONDS = 15 * 60 + RELAYR_REQUEST_RUN_MARGIN_SECONDS
/** A staged request must leave the existing quote and execution safety window intact. */
export function assertRelayrScheduleWindow(deadline: number | undefined): void {
  if (deadline !== undefined && deadline <= Math.floor(Date.now() / 1000) + RELAYR_REQUEST_REFRESH_SECONDS) {
    throw new Error(`This schedule expires too soon for Relayr. Allow at least ${Math.ceil(RELAYR_REQUEST_REFRESH_SECONDS / 60)} minutes to complete it, then review again.`)
  }
}
/** The longest a request may be signed for (Relayr refuses 48 hours); sessions saved before 2-hour signing used it. */
const RELAYR_LONGEST_DEADLINE_SECONDS = 47 * 60 * 60
const RELAYR_STATUS_REQUEST_TIMEOUT_MS = 15_000
/** Consecutive 404s that prove the uuid was never Relayr's, not a blip. */
const RELAYR_NOT_FOUND_ATTEMPTS = 3

const activeRelayrScopes = new Set<string>()

/** Serialize payment and recovery for one saved action across tabs as well as components. */
export async function withRelayrScopeLock<T>(scope: string, execute: (locks: TabLocks) => Promise<T>): Promise<T> {
  if (activeRelayrScopes.has(scope)) throw new Error('This Relayr action is already being processed.')
  activeRelayrScopes.add(scope)
  try {
    return await withTabLocks([`jb-relayr:${scope}`], 'This Relayr action is already being processed in another tab.', execute)
  } finally { activeRelayrScopes.delete(scope) }
}

/** The gas a call's forward request signs: its measured gas, or 500k when it measured none. */
export const relayrForwardGas = (call: { gas?: bigint }): bigint => call.gas ?? 500_000n

export type RelayrCall = {
  /** An application schedule may expire sooner than a generic forward request. */
  deadline?: number
  chainId: JBChainId
  target: Address
  data: Hex
  value?: bigint
  gas?: bigint
  label?: string
  abi?: Abi
  functionName?: string
  args?: readonly unknown[]
  contractName?: string
}

/** Stable storage key for a particular set of authority calls. */
export function relayrCallsScope(calls: RelayrCall[]): string {
  const stableCalls = calls.map(call => [
    Number(call.chainId),
    call.target.toLowerCase(),
    call.data.toLowerCase(),
    (call.value ?? 0n).toString(),
  ])

  return `authority:${keccak256(stringToHex(JSON.stringify(stableCalls)))}`
}

/** The line a new payment's review shows when it replaces a payment that was never matched to its quote. */
const RELAYR_PAYMENT_UNMATCHED_NOTE = 'The earlier payment couldn\'t be matched to this action and isn\'t refunded.'

/**
 * A saved session none of whose requests can run again: Discard ends it, and
 * its message is the SDK's discard line. `cause` is why its calls were not proven.
 */
export class RelayrDiscardError extends Error {
  readonly name = 'RelayrDiscardError'

  constructor(
    readonly scope: string,
    readonly reason: RelayrDiscardReason,
    cause?: unknown,
    readonly paymentUnmatched = false,
  ) {
    super(relayrDiscardLine(reason, { paymentUnmatched }), cause === undefined ? undefined : { cause })
  }
}

/** The SDK's line for a session one of whose old requests can still run, in this app's time format. */
export function relayrHeldMessage(until: number, nowMs = Date.now()): string {
  return sharedRelayrHeldMessage(until, { nowMs, formatTime: ms => formatDateTime(ms / 1_000) })
}

export type RelayrPendingSession = {
  /** Shared Safe lifecycle journal; legacy receipt fields remain readable. */
  safeLifecycle?: SafeRelayrSession
  bundleUuid: string
  paymentHash: Hex | null
  paymentChainId: number | null
  /** `reverted`: the latest payment canonically reverted; only the SDK's retry rule lets the quote be paid again. */
  paymentStatus: 'unpaid' | 'sending' | 'submitted' | 'confirmed' | 'reverted'
  chainIds: number[]
  expectedCount: number
  records: RelayrTransactionRecord[]
  itemCount: number
  account: string | null
  createdAt: number
  /** Exact outer calls paid for by a SafeQueue Relayr bundle. */
  expectedEntries?: RelayrEntry[]
  /** Safe postconditions which must be proven before that bundle is cleared. */
  expectedSafeExecutions?: RelayrSafeExecutionProof[]
  /** Exact signed calls and quote-bound IDs, independent of status API claims. */
  expectedTransactions?: RelayrQuote['expectedTransactions']
  /** Preserve published signatures even when the quote response is lost or payment is canceled. */
  publishedEntries?: RelayrEntry[]
  /** The forwarder nonce each published request was signed with, in order, in decimal. */
  publishedNonces?: string[]
  /** Every payment sent for this bundle, as relayrPaymentDetails authenticated it, under the hash it was mined. */
  payments?: RelayrSentPayment[]
  /**
   * Every option of the quote that relayrPaymentDetails accepts before it
   * expires, several on one chain included, authenticated again whenever one
   * is used. Empty when the quote offered none.
   */
  paymentOptions?: RelayrPayment[]
  /** A reverted quote nothing can fund any more (ruling R104): its action quotes its calls again. */
  released?: true
  /**
   * Every request it published is dead at a canonical finalized block, and
   * why (ruling R114). discardRelayrSession ends it, and it reserves no
   * forwarder nonce (ruling R117). Its action classifies it again on every
   * run, so a paid bundle that ran still completes.
   */
  discardable?: RelayrDiscardReason
  /**
   * Its latest saved payment proved to be another transaction: it was never
   * matched to this quote, so nothing here pays or polls on it, and nothing
   * refunds it. Its Discard line says so once every request expired unused.
   */
  paymentUnmatched?: true
}

/**
 * Whether a saved session waits on a payment, unpaid or after its payment
 * reverted, so that only its original action, which re-proves its calls, may
 * continue it.
 */
export function relayrSessionAwaitsPayment(session: Pick<RelayrPendingSession, 'paymentStatus'>): boolean {
  return session.paymentStatus === 'unpaid' || session.paymentStatus === 'reverted'
}

/**
 * Whether nothing can fund an unpaid quote any more: none of its saved
 * payment options passes relayrPaymentDetails (the SDK expires a quote 15
 * seconds before its deadline, and a quote may offer no option it accepts at
 * all), or every request it published is past its deadline by the device
 * clock, which also covers a publication whose quote response was lost. A
 * quote whose payments reverted is released only once the SDK's
 * revertedRelayrQuote proved it (ruling R104). This says what to show; its requests reserve the
 * wallet's forwarder nonces while one can still run (ruling R117).
 */
export function relayrQuoteReleased(session: RelayrPendingSession, nowMs = Date.now()): boolean {
  if (session.paymentStatus === 'reverted') return session.released === true
  if (session.paymentStatus !== 'unpaid' || session.payments?.length) return false
  const nowSeconds = nowMs / 1_000
  const requests = (session.publishedEntries ?? []).flatMap(entry => relayrForwardRequests(entry) ?? [null])
  if (requests.length && requests.every(request => request && request.deadline <= nowSeconds)) return true
  return !!session.paymentOptions && !relayrPaymentOptions(
    { bundle_uuid: session.bundleUuid, payment_info: session.paymentOptions }, session.chainIds, nowSeconds).length
}

export type RelayrSafeExecutionProof = {
  chainId: number
  safe: Address
  nonce: number
  safeTxHash: Hex
  txUuid: string
}

type RelayrExecutionErrorCode =
  | 'RELAYR_FAILED'
  | 'RELAYR_TIMEOUT'
  | 'RELAYR_NOT_FOUND'

class RelayrExecutionError extends Error {
  readonly name = 'RelayrExecutionError'

  constructor(
    message: string,
    readonly code: RelayrExecutionErrorCode,
    readonly bundleUuid: string,
    readonly records: RelayrTransactionRecord[],
    readonly retryable: boolean,
  ) {
    super(message)
  }
}

/**
 * The Relayr payment has a real transaction hash, but its receipt could not be
 * read. This is an unknown submitted outcome, never a failed/no-op outcome.
 */
export class RelayrPaymentSubmittedError extends Error {
  readonly name = 'RelayrPaymentSubmittedError'

  constructor(
    readonly hash: Hex,
    readonly chainId: number,
  ) {
    super(
      `Relayr payment ${hash} was submitted on chain ${chainId}, but confirmation is not available yet. Do not pay again; resume the saved bundle instead.`,
    )
  }
}

export class RelayrPaymentSendingError extends Error {
  readonly name = 'RelayrPaymentSendingError'
  constructor() {
    super('Your wallet may have sent the Relayr payment without returning its hash. Check the saved bundle and wallet activity; do not pay again.')
  }
}

const relayrPendingMemory = new Map<string, RelayrPendingSession>()
/** Prevent a failed localStorage removal from resurrecting a cleared bundle. */
const relayrClearedMemory = new Set<string>()
/** Scopes whose newest write exists only in memory after storage failed. */
const relayrMemoryAuthoritative = new Set<string>()
const MAX_UINT256 = (1n << 256n) - 1n

/**
 * True once a session's signed ForwardRequests can no longer be executed.
 *
 * `createdAt` is stored in MILLISECONDS (`Date.now()`), while the on-chain deadline is in
 * seconds — mixing the two would mark every session either permanently live or instantly
 * expired, so both arguments here are milliseconds.
 */
export function relayrSessionExpired(
  session: Pick<RelayrPendingSession, 'createdAt' | 'publishedEntries'>,
  nowMs: number = Date.now(),
): boolean {
  return nowMs >= relayrSessionExpiresAt(session)
}

/**
 * When a session's signatures stop being executable, in milliseconds: its
 * latest signed request's deadline. A session whose requests can't be read
 * falls back to the longest deadline Relayr accepts, so it is never reported
 * expired early. Pending sessions persist in localStorage indefinitely, so a
 * bundle resumed days later would fail at the forwarder; the resume UI says so instead.
 */
export function relayrSessionExpiresAt(session: Pick<RelayrPendingSession, 'createdAt' | 'publishedEntries'>): number {
  const deadlines = (session.publishedEntries ?? []).flatMap(entry => relayrForwardRequests(entry)?.map(request => request.deadline) ?? [undefined])
  if (deadlines.length && deadlines.every(deadline => deadline !== undefined)) {
    return Math.max(...(deadlines as number[])) * 1000
  }
  return session.createdAt + RELAYR_LONGEST_DEADLINE_SECONDS * 1000
}

class RelayrHttpTimeoutError extends Error {
  readonly name = 'RelayrHttpTimeoutError'
}

/** The quote request ran out of time; nothing was signed or paid. */
export class RelayrQuoteTimeoutError extends Error {
  readonly name = 'RelayrQuoteTimeoutError'
}

async function relayrFetch(
  url: string,
  init: RequestInit | undefined,
  timeoutMs: number,
  cancel?: AbortSignal,
): Promise<Response> {
  try {
    const timeout = AbortSignal.timeout(Math.max(1, timeoutMs))
    return await fetch(url, {
      ...init,
      signal: cancel ? AbortSignal.any([timeout, cancel]) : timeout,
    })
  } catch (error) {
    if (error instanceof DOMException && error.name === 'TimeoutError') {
      throw new RelayrHttpTimeoutError('Relayr did not respond in time.')
    }
    throw error
  }
}

function relayrRecordSnapshot(
  record: RelayrTransactionRecord,
): RelayrTransactionRecord {
  const hash = relayrDestinationHash(record)
  const request = record.request ? relayrEntrySnapshot(record.request) : null
  const chain = relayrRecordChain(record)
  return {
    ...(chain !== null ? { chain } : {}),
    ...(request
      ? {
          request: {
            ...request,
            ...(Number.isSafeInteger(record.request?.virtual_nonce) &&
            Number(record.request?.virtual_nonce) >= 0
              ? { virtual_nonce: Number(record.request?.virtual_nonce) }
              : {}),
          },
        }
      : {}),
    ...(typeof record.tx_uuid === 'string' && record.tx_uuid.length <= 128
      ? { tx_uuid: record.tx_uuid }
      : {}),
    status: {
      ...(typeof record.status?.state === 'string'
        ? { state: record.status.state }
        : {}),
      ...(hash ? { data: { hash } } : {}),
    },
  }
}

function relayrEntrySnapshot(entry: RelayrEntry): RelayrEntry | null {
  if (
    !entry ||
    typeof entry !== 'object' ||
    !Number.isSafeInteger(entry.chain) ||
    entry.chain < 1 ||
    !isAddress(entry.target) ||
    typeof entry.data !== 'string' ||
    !/^0x(?:[0-9a-fA-F]{2})*$/u.test(entry.data)
  ) {
    return null
  }
  let value: bigint
  try {
    value = BigInt(entry.value)
  } catch {
    return null
  }
  if (value < 0n || value > MAX_UINT256) return null
  return {
    chain: entry.chain,
    target: entry.target,
    data: entry.data,
    value: value.toString(),
    ...(Number.isSafeInteger(entry.virtual_nonce) &&
    Number(entry.virtual_nonce) >= 0
      ? { virtual_nonce: Number(entry.virtual_nonce) }
      : {}),
  }
}

function relayrSafeExecutionSnapshot(
  proof: RelayrSafeExecutionProof,
): RelayrSafeExecutionProof | null {
  if (
    !proof ||
    typeof proof !== 'object' ||
    !Number.isSafeInteger(proof.chainId) ||
    proof.chainId < 1 ||
    !isAddress(proof.safe) ||
    !Number.isSafeInteger(proof.nonce) ||
    proof.nonce < 0 ||
    typeof proof.safeTxHash !== 'string' ||
    !/^0x[0-9a-fA-F]{64}$/u.test(proof.safeTxHash) ||
    typeof proof.txUuid !== 'string' ||
    !RELAYR_UUID_RE.test(proof.txUuid.toLowerCase())
  ) {
    return null
  }
  return {
    chainId: proof.chainId,
    safe: proof.safe,
    nonce: proof.nonce,
    safeTxHash: proof.safeTxHash,
    txUuid: proof.txUuid.toLowerCase(),
  }
}

function exactSnapshots<T>(
  values: readonly T[] | undefined,
  snapshot: (value: T) => T | null,
): T[] | undefined {
  if (
    !Array.isArray(values) ||
    values.length < 1
  ) {
    return undefined
  }
  const snapshots = values.map(snapshot)
  return snapshots.every((value): value is T => value !== null)
    ? snapshots
    : undefined
}

function relayrNonceSnapshot(nonce: string): string | null {
  return typeof nonce === 'string' && /^\d{1,78}$/u.test(nonce) ? nonce : null
}

function relayrPaymentOptionSnapshot(payment: RelayrPayment): RelayrPayment | null {
  if (!payment || typeof payment !== 'object' || !Number.isSafeInteger(payment.chain) ||
      typeof payment.amount !== 'string' || typeof payment.calldata !== 'string' || typeof payment.target !== 'string' ||
      (payment.token !== undefined && typeof payment.token !== 'string') ||
      (payment.payment_deadline !== undefined && typeof payment.payment_deadline !== 'number' &&
        typeof payment.payment_deadline !== 'string')) {
    return null
  }
  return {
    chain: payment.chain,
    amount: payment.amount,
    calldata: payment.calldata,
    target: payment.target,
    ...(payment.token !== undefined ? { token: payment.token } : {}),
    ...(payment.payment_deadline !== undefined ? { payment_deadline: payment.payment_deadline } : {}),
  }
}

function relayrBindingSnapshot(
  binding: NonNullable<RelayrQuote['expectedTransactions']>[number],
): NonNullable<RelayrQuote['expectedTransactions']>[number] | null {
  const entry = binding && relayrEntrySnapshot(binding.entry)
  if (!entry || binding.chain !== entry.chain ||
      typeof binding.txUuid !== 'string' || !RELAYR_UUID_RE.test(binding.txUuid.toLowerCase())) return null
  return { chain: entry.chain, txUuid: binding.txUuid.toLowerCase(), entry }
}

/** Persist only the receipt/status data needed to resume polling a paid bundle. */
export function saveRelayrPendingSession(
  scope: string,
  session: RelayrPendingSession,
): RelayrPendingSession {
  const expectedEntries = exactSnapshots(
    session.expectedEntries,
    relayrEntrySnapshot,
  )
  const expectedSafeExecutions = exactSnapshots(
    session.expectedSafeExecutions,
    relayrSafeExecutionSnapshot,
  )
  const expectedTransactions = exactSnapshots(session.expectedTransactions, relayrBindingSnapshot)
  const publishedEntries = exactSnapshots(session.publishedEntries, relayrEntrySnapshot)
  const publishedNonces = exactSnapshots(session.publishedNonces, relayrNonceSnapshot)
  // The retry rule and the release read these, so either is kept exactly or the save fails.
  const payments = session.payments?.length ? relayrSentPaymentsSnapshot(session.payments) : undefined
  if (payments === null) {
    throw new Error('The payments sent for this Relayr quote cannot be saved exactly. Keep it pending; do not pay again.')
  }
  const paymentOptions = session.paymentOptions === undefined ? undefined
    : Array.isArray(session.paymentOptions) && !session.paymentOptions.length ? []
      : exactSnapshots(session.paymentOptions, relayrPaymentOptionSnapshot) ?? null
  if (paymentOptions === null) {
    throw new Error('The payment options of this Relayr quote cannot be saved exactly. Keep it pending; do not pay again.')
  }
  const safeSession: RelayrPendingSession = {
    ...(session.safeLifecycle ? { safeLifecycle: structuredClone(session.safeLifecycle) } : {}),
    bundleUuid: session.bundleUuid,
    paymentHash: session.paymentHash,
    paymentChainId: session.paymentChainId,
    paymentStatus: session.paymentStatus,
    chainIds: session.chainIds.filter(
      chainId => Number.isSafeInteger(chainId) && chainId > 0,
    ),
    expectedCount: session.expectedCount,
    records: (Array.isArray(session.records) ? session.records : [])
      .filter(
        (record): record is RelayrTransactionRecord =>
          !!record && typeof record === 'object',
      )
      .map(relayrRecordSnapshot),
    itemCount: session.itemCount,
    account: session.account,
    createdAt: session.createdAt,
    ...(expectedEntries ? { expectedEntries } : {}),
    ...(expectedSafeExecutions ? { expectedSafeExecutions } : {}),
    ...(expectedTransactions ? { expectedTransactions } : {}),
    ...(publishedEntries ? { publishedEntries } : {}),
    ...(publishedNonces ? { publishedNonces } : {}),
    ...(payments ? { payments } : {}),
    ...(paymentOptions ? { paymentOptions } : {}),
    ...(session.released === true && session.paymentStatus === 'reverted' ? { released: true as const } : {}),
    ...(isRelayrDiscardReason(session.discardable) ? { discardable: session.discardable } : {}),
    ...(session.paymentUnmatched === true ? { paymentUnmatched: true as const } : {}),
  }
  relayrClearedMemory.delete(scope)
  relayrPendingMemory.set(scope, safeSession)
  if (typeof window === 'undefined') {
    relayrMemoryAuthoritative.add(scope)
    return safeSession
  }
  try {
    window.localStorage.setItem(
      `${RELAYR_PENDING_PREFIX}${scope}`,
      JSON.stringify(safeSession),
    )
    relayrMemoryAuthoritative.delete(scope)
  } catch {
    // Storage may be unavailable; the in-memory session still drives the flow.
    relayrMemoryAuthoritative.add(scope)
  }
  return safeSession
}

/** Require a durable journal before publishing signatures or opening the payment wallet. */
export function saveRelayrPendingSessionDurably(scope: string, session: RelayrPendingSession, preserveOnFailure = false): RelayrPendingSession {
  const previous = loadRelayrPendingSession(scope)
  const saved = saveRelayrPendingSession(scope, session)
  if (typeof window !== 'undefined') {
    try {
      if (window.localStorage.getItem(`${RELAYR_PENDING_PREFIX}${scope}`) !== JSON.stringify(saved)) throw new Error()
    } catch {
      // Before a write, restore the previous journal. After publication or a
      // returned wallet hash, keep the latest evidence available in memory.
      if (!preserveOnFailure) {
        if (previous) saveRelayrPendingSession(scope, previous)
        else clearRelayrPendingSession(scope)
      }
      throw new Error('Enable browser storage before publishing relay authorizations or sending their payment.')
    }
  }
  return saved
}

async function persistRelayrPublication(locks: TabLocks, scope: string, session: RelayrPendingSession): Promise<RelayrPendingSession> {
  const saved = await fence(locks, saveRelayrPendingSessionDurably)(scope, session)
  if (saved.publishedEntries?.length !== saved.expectedCount ||
      (session.publishedNonces && saved.publishedNonces?.length !== session.publishedNonces.length) ||
      (session.expectedTransactions && saved.expectedTransactions?.length !== saved.expectedCount)) {
    throw new Error('This Relayr action is too large to save its exact recovery information. No further transaction was sent.')
  }
  return saved
}

/** Evidence checks must preserve malformed records and propagate storage failures. */
export function hasRelayrPendingEvidence(scope: string): boolean {
  if (typeof window === 'undefined') throw new Error('Browser storage is required to verify a saved Relayr action.')
  return relayrPendingMemory.has(scope) || window.localStorage.getItem(`${RELAYR_PENDING_PREFIX}${scope}`) !== null
}

export function loadRelayrPendingSession(
  scope: string,
  requireExactFunding = false,
): RelayrPendingSession | null {
  if (relayrClearedMemory.has(scope)) return null
  const memory = relayrPendingMemory.get(scope)
  if (relayrMemoryAuthoritative.has(scope) && memory) return memory
  if (typeof window === 'undefined') return memory ?? null
  try {
    const raw = window.localStorage.getItem(`${RELAYR_PENDING_PREFIX}${scope}`)
    if (!raw) return null
    const value = JSON.parse(raw) as Partial<RelayrPendingSession>
    // A tolerant display read may omit malformed optional fields. Safe recovery
    // must distinguish missing history from unreadable history before the SDK
    // can decide that an unfunded publication is obsolete.
    if (requireExactFunding && (
      (value.paymentHash !== undefined && value.paymentHash !== null && !isHash(value.paymentHash)) ||
      (value.paymentChainId !== undefined && value.paymentChainId !== null &&
        (!Number.isSafeInteger(value.paymentChainId) || value.paymentChainId <= 0)) ||
      (value.payments !== undefined && !relayrSentPaymentsSnapshot(value.payments)) ||
      (value.paymentOptions !== undefined && !(Array.isArray(value.paymentOptions) && !value.paymentOptions.length) &&
        !exactSnapshots(value.paymentOptions, relayrPaymentOptionSnapshot))
    )) throw new Error('The saved Safe bundle has unreadable funding information. Keep it saved and check its original payment.')
    if (
      typeof value.bundleUuid !== 'string' ||
      !value.bundleUuid ||
      typeof value.expectedCount !== 'number' ||
      !Number.isSafeInteger(value.expectedCount) ||
      value.expectedCount < 1 ||
      typeof value.itemCount !== 'number' ||
      !Number.isSafeInteger(value.itemCount) ||
      value.itemCount < 1 ||
      typeof value.createdAt !== 'number' ||
      !Array.isArray(value.records)
    ) {
      return relayrPendingMemory.get(scope) ?? null
    }
    const restored: RelayrPendingSession = {
      ...(value.safeLifecycle ? { safeLifecycle: value.safeLifecycle } : {}),
      bundleUuid: value.bundleUuid,
      paymentHash:
        typeof value.paymentHash === 'string' && /^0x[0-9a-fA-F]+$/.test(value.paymentHash)
          ? (value.paymentHash as Hex)
          : null,
      paymentChainId:
        typeof value.paymentChainId === 'number' ? value.paymentChainId : null,
      paymentStatus:
        value.paymentStatus === 'unpaid' ? 'unpaid' : value.paymentStatus === 'sending' ? 'sending' :
          value.paymentStatus === 'submitted' ? 'submitted' : value.paymentStatus === 'reverted' ? 'reverted' : 'confirmed',
      chainIds: Array.isArray(value.chainIds)
        ? value.chainIds.filter(
            (chainId): chainId is number =>
              typeof chainId === 'number' &&
              Number.isSafeInteger(chainId) &&
              chainId > 0,
          )
        : value.records
            .map(relayrRecordChain)
            .filter((chainId): chainId is number => typeof chainId === 'number'),
      expectedCount: value.expectedCount,
      records: value.records,
      itemCount: value.itemCount,
      account: typeof value.account === 'string' ? value.account : null,
      createdAt: value.createdAt,
      expectedEntries: Array.isArray(value.expectedEntries)
        ? (value.expectedEntries as RelayrEntry[])
        : undefined,
      expectedSafeExecutions: Array.isArray(value.expectedSafeExecutions)
        ? (value.expectedSafeExecutions as RelayrSafeExecutionProof[])
        : undefined,
      expectedTransactions: Array.isArray(value.expectedTransactions)
        ? value.expectedTransactions
        : undefined,
      publishedEntries: Array.isArray(value.publishedEntries) ? value.publishedEntries : undefined,
      publishedNonces: Array.isArray(value.publishedNonces) ? value.publishedNonces : undefined,
      payments: Array.isArray(value.payments) ? value.payments : undefined,
      paymentOptions: Array.isArray(value.paymentOptions) ? value.paymentOptions : undefined,
      ...(value.released === true && value.paymentStatus === 'reverted' ? { released: true as const } : {}),
      ...(isRelayrDiscardReason(value.discardable) ? { discardable: value.discardable } : {}),
      ...(value.paymentUnmatched === true ? { paymentUnmatched: true as const } : {}),
    }
    // Reading a tolerant UI view must not erase malformed durable evidence before
    // the authorization path can inspect the original record strictly.
    relayrPendingMemory.set(scope, restored)
    return restored
  } catch (error) {
    if (requireExactFunding) throw error
    return relayrPendingMemory.get(scope) ?? null
  }
}

/** Scopes of every persisted pending-bundle session on this device. */
export function listRelayrPendingScopes(): string[] {
  if (typeof window === 'undefined') return [...relayrPendingMemory.keys()]
  try {
    const scopes = new Set<string>(relayrPendingMemory.keys())
    for (let index = 0; index < window.localStorage.length; index++) {
      const key = window.localStorage.key(index)
      if (key?.startsWith(RELAYR_PENDING_PREFIX)) {
        scopes.add(key.slice(RELAYR_PENDING_PREFIX.length))
      }
    }
    return [...scopes].filter(scope => !relayrClearedMemory.has(scope))
  } catch {
    return [...relayrPendingMemory.keys()]
  }
}

/**
 * The saved sessions that may reserve the wallet's forwarder nonces: every
 * one but those marked for Discard, whose requests are all dead. The
 * forwarder lock classifies the rest, since each reserves exactly while one
 * of its requests is live (ruling R117). Unlike UI reads, this scan never
 * reads unreadable storage as empty.
 */
export function readRelayrPendingSessionsForAuthorization(): { scope: string; session: RelayrPendingSession }[] {
  try {
    if (typeof window === 'undefined') throw new Error()
    const storage = window.localStorage
    const length = storage.length
    if (!Number.isSafeInteger(length) || length < 0) throw new Error()
    const scopes = new Set([...relayrPendingMemory.keys()].filter(scope => !relayrClearedMemory.has(scope)))
    for (let index = 0; index < length; index++) {
      const key = storage.key(index)
      if (typeof key !== 'string') throw new Error()
      if (key.startsWith(RELAYR_PENDING_PREFIX)) scopes.add(key.slice(RELAYR_PENDING_PREFIX.length))
    }
    return [...scopes].flatMap(scope => {
      const raw = storage.getItem(`${RELAYR_PENDING_PREFIX}${scope}`)
      const value = (raw === null ? relayrPendingMemory.get(scope) : JSON.parse(raw)) as RelayrPendingSession | undefined
      if (!value) { if (raw !== null) throw new Error(); return [] }
      if (typeof value !== 'object' || typeof value.bundleUuid !== 'string' || !value.bundleUuid ||
          !Number.isSafeInteger(value.expectedCount) || value.expectedCount < 1 ||
          !Number.isSafeInteger(value.itemCount) || value.itemCount < 1 || !Number.isFinite(value.createdAt) ||
          !Array.isArray(value.records) || !value.records.every(record => record && typeof record === 'object') ||
          !Array.isArray(value.chainIds) || !value.chainIds.length || !value.chainIds.every(chain => Number.isSafeInteger(chain) && chain > 0) ||
          (value.account !== null && !isAddress(value.account)) ||
          !['unpaid', 'sending', 'submitted', 'confirmed', 'reverted'].includes(value.paymentStatus) ||
          (value.paymentHash !== null && !/^0x[0-9a-fA-F]{64}$/u.test(value.paymentHash)) ||
          (value.paymentChainId !== null && (!Number.isSafeInteger(value.paymentChainId) || value.paymentChainId < 1)) ||
          (value.released !== undefined && (value.released !== true || value.paymentStatus !== 'reverted')) ||
          (value.discardable !== undefined && !isRelayrDiscardReason(value.discardable)) ||
          (value.paymentUnmatched !== undefined && value.paymentUnmatched !== true)) throw new Error()
      for (const entries of [value.publishedEntries, value.expectedEntries]) {
        if (entries !== undefined && (!Array.isArray(entries) || entries.length !== value.expectedCount ||
            !entries.every(entry => relayrEntrySnapshot(entry) && value.chainIds.includes(entry.chain)))) throw new Error()
      }
      if (value.publishedNonces !== undefined && (!Array.isArray(value.publishedNonces) ||
          value.publishedNonces.length !== value.itemCount || !value.publishedNonces.every(relayrNonceSnapshot))) throw new Error()
      if (value.expectedTransactions !== undefined && (!Array.isArray(value.expectedTransactions) ||
          value.expectedTransactions.length !== value.expectedCount || !value.expectedTransactions.every(binding => relayrBindingSnapshot(binding) && value.chainIds.includes(binding.chain)))) throw new Error()
      if (value.expectedSafeExecutions !== undefined && (!Array.isArray(value.expectedSafeExecutions) ||
          value.expectedSafeExecutions.length !== value.expectedCount || !value.expectedSafeExecutions.every(relayrSafeExecutionSnapshot))) throw new Error()
      if ((value.payments !== undefined && !relayrSentPaymentsSnapshot(value.payments)) ||
          (value.paymentOptions !== undefined && !(Array.isArray(value.paymentOptions) && !value.paymentOptions.length) &&
            !exactSnapshots(value.paymentOptions, relayrPaymentOptionSnapshot))) throw new Error()
      // A session marked for Discard has no live request, so it reserves no forwarder nonce.
      return value.discardable ? [] : [{ scope, session: value }]
    })
  } catch {
    throw new Error('Saved Relayr authorization records could not be read completely. Restore browser storage and recover the original actions before signing or paying for another.')
  }
}

// Relayr is expected to ship a query-by-account API soon. When it does,
// replace this localStorage scan with a fetch against that endpoint so
// any viewer (and any device) sees the account's Relayr history/state.
export async function fetchRelayrBundlesByAccount(
  address: string,
): Promise<{ scope: string; session: RelayrPendingSession }[]> {
  const wanted = address.toLowerCase()
  return listRelayrPendingScopes()
    .map(scope => ({ scope, session: loadRelayrPendingSession(scope) }))
    .filter(
      (entry): entry is { scope: string; session: RelayrPendingSession } =>
        entry.session?.account?.toLowerCase() === wanted,
    )
    .sort((a, b) => b.session.createdAt - a.session.createdAt)
}

/**
 * When a session whose fee never reached the wallet stops being able to run,
 * in milliseconds by the device clock. Null once a payment was opened or sent.
 */
export function relayrUnpaidUntil(session: RelayrPendingSession): number | null {
  return session.paymentStatus === 'unpaid' && !session.payments?.length && !session.paymentHash
    ? relayrSessionExpiresAt(session) : null
}

/**
 * Discard a session whose requests are all dead, so its action can be reviewed
 * afresh: one already marked (see `discardable`), or a never-paid one whose
 * requests are proven dead here. Only the session goes; what the action saved
 * stays. A fresh review signs at the live nonces, which no old request can
 * use. Every other session is refused.
 */
export async function discardRelayrSession(scope: string): Promise<void> {
  return withRelayrScopeLock(scope, async () => {
    const saved = loadRelayrPendingSession(scope)
    const until = saved && relayrUnpaidUntil(saved)
    if (saved && !saved.discardable && until && Date.now() >= until) {
      // The device clock only says when to look: a finalized block on every chain decides (ruling R114).
      const verdict = await savedRequestsVerdict(saved)
      if (!verdict || (await relayrSessionOutcome(verdict, { nonces: saved.publishedNonces })).kind !== 'discard') {
        throw new Error('The earlier signatures are still expiring. Try again in a few minutes.')
      }
    } else if (!saved?.discardable) {
      throw new Error('Only an action whose earlier signatures can no longer run can be discarded.')
    }
    clearRelayrPendingSession(scope)
  })
}

export function clearRelayrPendingSession(scope: string): void {
  relayrClearedMemory.add(scope)
  relayrMemoryAuthoritative.delete(scope)
  relayrPendingMemory.delete(scope)
  if (typeof window === 'undefined') return
  try {
    window.localStorage.removeItem(`${RELAYR_PENDING_PREFIX}${scope}`)
    relayrClearedMemory.delete(scope)
  } catch {
    // Storage may be unavailable. There is no sensitive payload to clean up.
  }
}

export type RelayrProgress =
  | { phase: 'signing' | 'signed'; current: number; total: number; chainId: number }
  | { phase: 'quoting' | 'choosing' }
  | { phase: 'paying'; payment: RelayrPayment }
  | {
      phase: 'payment-submitted'
      payment: RelayrPayment
      paymentHash: Hex
      bundleUuid: string
    }
  | {
      phase: 'payment-confirmed'
      payment: RelayrPayment
      paymentHash: Hex
      bundleUuid: string
    }
  | {
      phase: 'executing'
      done: number
      total: number
      records: RelayrTransactionRecord[]
      bundleUuid: string
      paymentHash: Hex | null
      paymentChainId?: number | null
      paymentStatus?: RelayrPendingSession['paymentStatus']
      receiptConfirmed?: boolean
      signedCount?: number
      destinations?: readonly { chainId: number; hash: Hex | null; confirmed?: boolean }[]
    }

/** Positions of one relay group's requests in the action's displayed call list, in signing order. */
export type RelayrStepProgress = {
  event: RelayrProgress
  callIndexes: readonly number[]
  /** The chain of each request in `callIndexes`. A chain's requests run in its one bundle entry, in order. */
  chainIds?: readonly number[]
  priorOutcomes?: Readonly<Record<number, 'confirmed' | import('@/lib/safe').SafeCallResult['status']>>
}

/** Relayr requires an ordinary wallet in the context captured before review. */
function captureRelayrWallet(account: Address, chainId: JBChainId): () => void {
  const message = 'Connected wallet changed. Review the relayed transaction again.'
  const assertWallet = captureWalletContext(wagmiConfig, { account, chainId, message })
  return () => {
    assertWallet()
    if (isSafeConnection(wagmiConfig)) throw new Error(message)
  }
}

/** A relayed call must preserve the real sender through the canonical forwarder. */
export async function relayrTargetSupportsForwarder(call: RelayrCall): Promise<boolean> {
  if (!relayrSupportsChain(call.chainId)) return false
  const forwarder = jbV6ContractAddress[JBCoreContracts.ERC2771Forwarder][call.chainId]
  if (!forwarder) return false
  try {
    const data = await simulateStateChangingTransaction(publicClient(call.chainId), {
      from: forwarder,
      to: call.target,
      data: encodeFunctionData({ abi: TRUSTED_FORWARDER_ABI, functionName: 'isTrustedForwarder', args: [forwarder] }),
      gas: 100_000n,
    })
    return decodeFunctionResult({ abi: TRUSTED_FORWARDER_ABI, functionName: 'isTrustedForwarder', data })
  } catch { return false }
}

/** One entry per chain for per-call `entries`: a chain's requests run in order (the SDK's `relayrForwardEntry`). */
function chainEntries(entries: readonly RelayrEntry[]): RelayrEntry[] {
  const chains = new Map<number, NonNullable<ReturnType<typeof relayrForwardRequest>>[]>()
  for (const entry of entries) {
    const request = relayrForwardRequest(entry)
    if (!request) throw new Error('Invalid relay authorization.')
    chains.set(entry.chain, [...(chains.get(entry.chain) ?? []), request])
  }
  return [...chains].map(([chain, requests]) => relayrForwardEntry(chain, requests))
}

/** The per-call entries of published per-chain ones, in order. Null when one cannot be read. */
function callEntries(published: readonly RelayrEntry[]): RelayrEntry[] | null {
  const entries: RelayrEntry[] = []
  for (const entry of published) {
    const requests = relayrForwardRequests(entry)
    if (!requests) return null
    entries.push(...requests.map(request => relayrForwardEntry(entry.chain, [request])))
  }
  return entries
}

/** `entries` are one per chain; each carries that chain's `calls`, in order. */
async function verifyForwardedEntries(entries: RelayrEntry[], account: Address, calls: readonly RelayrCall[]): Promise<void> {
  if (entries.reduce((total, entry) => total + (relayrForwardRequests(entry)?.length ?? 0), 0) !== calls.length) {
    throw new Error('The saved authorization no longer matches the reviewed action. Recover the original bundle before continuing.')
  }
  for (const entry of entries) {
    const requests = relayrForwardRequests(entry)
    if (!requests) throw new Error('Invalid relay authorization.')
    const chainCalls = calls.filter(call => call.chainId === entry.chain)
    const client = publicClient(entry.chain as JBChainId)
    for (const [index, request] of requests.entries()) {
      const call = chainCalls[index]
      if (chainCalls.length !== requests.length || !isAddressEqual(call.target, request.to) || call.data.toLowerCase() !== request.data.toLowerCase()) {
        throw new Error('The saved authorization no longer matches the reviewed action. Recover the original bundle before continuing.')
      }
      if (request.deadline > (call.deadline ?? Infinity)) {
        throw new Error('The saved authorization outlives its reviewed schedule. Recover the original bundle before continuing.')
      }
      if (!isAddressEqual(request.from, account) ||
          request.deadline <= Math.floor(Date.now() / 1000) + RELAYR_REQUEST_REFRESH_SECONDS ||
          !await relayrTargetSupportsForwarder({ chainId: entry.chain as JBChainId, target: request.to, data: request.data }) ||
          // The forwarder verifies a request at its live nonce: only a chain's first. The simulation below proves the rest.
          (index === 0 && !await client.readContract({ address: entry.target, abi: erc2771ForwarderAbi, functionName: 'verify', args: [request] }))) {
        throw new Error('The relay authorization or trusted forwarder changed. Review the original action again.')
      }
    }
    const value = requests.reduce((total, request) => total + request.value, 0n)
    if (value !== BigInt(entry.value)) throw new Error('The relay authorization or trusted forwarder changed. Review the original action again.')
    await simulateRelayrForwardEntry(client, {
      entry,
      from: account,
      gas: requests.reduce((total, request) => total + request.gas + request.gas / 63n + 100_000n, 0n),
      // Relayr supplies call value on destination chains, where the signer may hold 0 native balance.
      ...(value > 0n ? { balance: maxUint256 } : {}),
    })
  }
}

/** Sign one EIP-2771 request for a Relayr destination transaction. */
export async function buildForwardedTx(...args: Parameters<typeof signForwardedRequest>): Promise<RelayrEntry> {
  return (await signForwardedRequest(...args)).entry
}

/** Sign one EIP-2771 request for a Relayr destination transaction, with the forwarder nonce it was signed with. */
async function signForwardedRequest(
  call: RelayrCall,
  expectedAccount: Address,
  expectedNonce: bigint | undefined,
  context: { description: string; rows?: readonly ReviewContextRow[] } | undefined,
  /** The plan that already reviewed this request: it is signed with no prompt of its own. */
  plan: ReviewedPlan | undefined,
  /** The locks the signing runs under: a lost one signs nothing. */
  locks: TabLocks,
  /** How many of this run's requests on the chain are signed before this one: it takes the nonce that many after the live one. */
  offset = 0,
): Promise<{ entry: RelayrEntry; nonce: bigint }> {
  const forwarder = jbV6ContractAddress[JBCoreContracts.ERC2771Forwarder][
    call.chainId
  ] as Address | undefined
  if (!forwarder) throw new Error(`No ERC-2771 forwarder on chain ${call.chainId}.`)

  const client = publicClient(call.chainId)
  const activeAccount = getAccount(wagmiConfig).address
  if (!activeAccount || activeAccount.toLowerCase() !== expectedAccount.toLowerCase()) {
    throw new Error('Connected account changed. Review the cross-chain request again.')
  }
  const assertWallet = captureRelayrWallet(expectedAccount, call.chainId)

  const nonce = await client.readContract({
    address: forwarder,
    abi: erc2771ForwarderAbi,
    functionName: 'nonces',
    args: [expectedAccount],
  }) + BigInt(offset)
  if (expectedNonce !== undefined && nonce !== expectedNonce) {
    throw new Error('The previous relay authorization may have executed. Check its original bundle before signing again.')
  }

  const value = call.value ?? 0n
  const request = {
    from: expectedAccount,
    to: call.target,
    value,
    gas: relayrForwardGas(call),
    nonce,
    deadline: Math.min(relayrForwarderDeadline(), call.deadline ?? Infinity),
    data: call.data,
  }
  assertRelayrScheduleWindow(request.deadline)
  // Core reviews the exact ERC-2771 request, decoded, and signs it on the canonical forwarder's domain.
  const { signReviewed } = await loadReviewEngine()
  const reviewedSendDeps = await loadReviewedSendDeps()
  const [signature] = await signReviewed([{ kind: 'forward-request', chainId: call.chainId, request }], {
    account: expectedAccount,
    title: 'Review relayed transaction',
    description: [
      context?.description,
      'Your signature authorizes submission of this exact destination call onchain. The separate payment is reviewed before it is sent.',
    ].filter(Boolean).join('\n\n'),
    ...(context?.rows ? { context: context.rows } : {}),
    ...(plan ? { plan } : {}),
    locks,
    reverify: async () => {
      assertWallet()
      assertRelayrScheduleWindow(request.deadline)
    },
  }, reviewedSendDeps)

  const live = getAccount(wagmiConfig).address
  if (!live || live.toLowerCase() !== expectedAccount.toLowerCase()) {
    throw new Error('Connected account changed. Review the cross-chain request again.')
  }

  return {
    entry: {
      chain: call.chainId,
      target: forwarder,
      data: encodeFunctionData({
        abi: erc2771ForwarderAbi,
        functionName: 'execute',
        args: [{
          from: request.from,
          to: request.to,
          value: request.value,
          gas: request.gas,
          deadline: request.deadline,
          data: request.data,
          signature,
        }],
      }),
      value: value.toString(),
    },
    nonce,
  }
}

/**
 * Post the signed calls and bind Relayr's quote to them with the SDK: each call
 * takes the one quoted ID whose record carries its exact request, and the
 * bundle's records are exactly the quoted IDs. Throws, with nothing paid,
 * otherwise.
 */
export async function relayrPostBundle(
  transactions: RelayrEntry[],
  { timeoutMs = RELAYR_QUOTE_TIMEOUT_MS, signal }: { timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<RelayrQuote> {
  const request = relayrBundleRequest(transactions)
  // Relayr's server fails some quotes (500, 502) of a bundle it quotes on the next ask: an unpaid
  // quote binds nothing, so the same request is asked again, all within the caller's `timeoutMs`.
  const deadline = Date.now() + timeoutMs
  for (let attempt = 1; ; attempt++) {
    try { return await relayrQuoteOnce(request, deadline - Date.now(), signal) }
    catch (error) {
      const wait = 500 * attempt
      if (attempt >= RELAYR_QUOTE_ATTEMPTS || Date.now() + wait >= deadline ||
        !(error instanceof Error && /^Relayr HTTP 5\d\d\b/.test(error.message))) throw error
      await new Promise(resolve => setTimeout(resolve, wait))
      signal?.throwIfAborted()
      // A suspended tab can wake past the deadline: the failure stands.
      if (Date.now() >= deadline) throw error
    }
  }
}

async function relayrQuoteOnce(
  request: ReturnType<typeof relayrBundleRequest>,
  timeoutMs: number,
  signal: AbortSignal | undefined,
): Promise<RelayrQuote> {
  let response: Response
  const deadline = Date.now() + timeoutMs
  try {
    response = await relayrFetch(
      `${RELAYR_API}/v1/bundle/prepaid`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(request),
      },
      timeoutMs,
      signal,
    )
  } catch (error) {
    if (error instanceof RelayrHttpTimeoutError) {
      throw new RelayrQuoteTimeoutError(
        'Relayr did not return a quote in time. Nothing was paid; it is safe to try again.',
      )
    }
    throw error
  }
  // Binding may read the bundle back: that read shares the caller's deadline and cancel.
  const bound = await bindRelayrQuote(response, request, {
    fetch: async (input, init) => {
      try { return await relayrFetch(String(input), init, deadline - Date.now(), signal) }
      catch (error) {
        if (error instanceof RelayrHttpTimeoutError) throw new RelayrQuoteTimeoutError('Relayr did not return a quote in time. Nothing was paid; it is safe to try again.')
        throw error
      }
    },
  }).catch(error => {
    // The binding read treats a cancelled fetch as a missing record; the cancel is the cause.
    signal?.throwIfAborted()
    throw error
  })
  signal?.throwIfAborted()
  return bound
}

export function relayrPaymentLabel(payment: RelayrPayment): string {
  const chain = SUPPORTED_CHAINS.find(item => item.id === Number(payment.chain))
  return `${chain?.name ?? `Chain ${payment.chain}`} (${formatEther(BigInt(payment.amount))} ETH)`
}

/**
 * The quoted chains `account` is known not to hold the payment on, shown as
 * unavailable. Refuses, with the SDK's line, when that is every one of them.
 */
export async function relayrUnaffordable(options: readonly RelayrPayment[], account: Address): Promise<Set<number>> {
  const { unaffordableRelayrPayments } = await loadReviewEngine()
  return unaffordableRelayrPayments(
    options.map(option => ({ chain: option.chain, amount: BigInt(option.amount) })),
    account,
    chainId => publicClient(chainId as JBChainId),
  )
}

/** The reviewed chain is a preference. Only explicit confirmation selects an exact fresh offer. */
export async function chooseRelayrPayment(options: readonly RelayrPayment[], preferredChainId?: number): Promise<RelayrPayment> {
  const account = getAccount(wagmiConfig).address
  const short = account ? await relayrUnaffordable(options, account) : new Set<number>()
  const chainId = await requireFundingChainSelection(
    options.map(option => ({
      chainId: option.chain, label: relayrPaymentLabel(option), ...(short.has(option.chain) ? { unaffordable: true } : {}),
    })),
    preferredChainId,
  )
  const payment = options.find(option => option.chain === chainId)
  if (!payment) throw new Error('Choose one of the quoted funding chains.')
  return payment
}

/**
 * The client the SDK's rules read a chain through: its session rules
 * (relayrRequestStates, relayrRequestsDead and relayrDeadlinePassed), and its
 * quote and payment rules (revertedRelayrQuote, requireRelayrRetry and
 * proveSavedRelayrPayment). None while the chain has no client here, which
 * those rules read as unknown.
 */
export function relayrChainClient(chainId: number): ReturnType<typeof publicClient> | undefined {
  try {
    return publicClient(chainId as JBChainId)
  } catch {
    return undefined
  }
}

/**
 * Review, simulate and send one payment for a quote from the account it was
 * reviewed for, then prove it from the chain with the SDK. The option is read
 * through relayrPaymentDetails before the review, after it and right before
 * sending, and must not change in between. A quote that was paid before is
 * paid again only when the SDK's retry rule clears every payment `sent` for
 * it, right before the wallet opens. Resolves with the hash the payment was
 * mined under and every payment sent for the quote.
 */
export async function relayrPay({
  payment,
  account: expectedAccount,
  bundleUuid,
  destinationChainIds,
  sent = [],
  note,
  reverify,
  reverifyBeforeSendOnly = false,
  onSending,
  onSent,
  onUnsent,
  onConfirming,
  planned,
  locks,
}: {
  /** One of the quote's payment options, as Relayr returned it. */
  payment: RelayrPayment
  /** The account the payment was reviewed for. */
  account: Address
  bundleUuid: string
  destinationChainIds: readonly number[]
  /** Every payment this session already sent for the quote, each under the hash it was mined. */
  sent?: readonly RelayrSentPayment[]
  /** A first line for the payment's review. */
  note?: string
  /** Re-prove the bundle's calls before the review, after it and right before sending. */
  reverify?: () => Promise<void>
  /** Run `reverify` only right before sending, for callers that already checked when the quote was made. */
  reverifyBeforeSendOnly?: boolean
  /** Save the payment attempt before the wallet opens. */
  onSending?: (details: RelayrPaymentDetails) => void | Promise<void>
  /** Save every payment sent for the quote, again when this one is mined under another hash. */
  onSent?: (payments: RelayrSentPayment[]) => void | Promise<void>
  /** Restore the record `onSending` saved once nothing was sent (a 4001 or a refusal before the wallet), kept for a lost lock. */
  onUnsent?: () => Promise<void>
  /** The sent payment's receipt is still confirming, with the line to show: it is followed before this resolves. */
  onConfirming?: (line: string) => void
  /**
   * The plan whose review showed this quote's Relayr round and its fee bound:
   * a first payment within it is sent with no prompt of its own.
   */
  planned?: { plan: ReviewedPlan; round: string; quote: RelayrQuote }
  /** The locks the payment runs under: a lost one pays nothing. */
  locks: TabLocks
}): Promise<{ hash: Hex; payments: RelayrSentPayment[] }> {
  assertNoViewAs()
  // A Safe pays through its own execution, which no proof can read as this payment.
  if (isSafeConnection(wagmiConfig)) {
    throw new Error('Pay the network fee from an ordinary wallet. Nothing was sent.')
  }
  if (sent.length >= MAX_RELAYR_SENT_PAYMENTS) {
    throw new Error('This Relayr quote was paid too many times to pay again. Keep it pending; do not pay again.')
  }
  const reviewed = relayrPaymentDetails(payment, { bundleUuid, destinationChainIds })
  const readReviewed = () => {
    const current = relayrPaymentDetails(payment, { bundleUuid, destinationChainIds })
    if (current.chainId !== reviewed.chainId || current.amount !== reviewed.amount || current.calldata !== reviewed.calldata) {
      throw new Error('The Relayr payment changed. Review the original funding choice again.')
    }
    return current
  }
  const chainId = reviewed.chainId as JBChainId
  const chain = SUPPORTED_CHAINS.find(candidate => candidate.id === chainId)
  if (!chain) throw new Error('The reviewed payment chain is not configured.')
  const client = publicClient(chainId)
  const assertWallet = captureRelayrWallet(expectedAccount, chainId)
  const assertReadyToPay = () => {
    assertWallet()
    readReviewed()
  }
  // A retry can only fund the same quote. Verify the earlier payments before offering it again.
  if (sent.length) {
    const assertRetryWallet = captureRelayrWallet(expectedAccount, (getAccount(wagmiConfig).chainId ?? chainId) as JBChainId)
    await requireRelayrRetry(relayrChainClient, { payments: sent, from: expectedAccount, bundleUuid })
    assertRetryWallet()
    await chooseRelayrPayment([payment], chainId)
    assertRetryWallet()
    readReviewed()
  }
  if (!reverifyBeforeSendOnly) await reverify?.()
  await requireRelayrPaymentRuntime(client)

  const { sendReviewed, payRelayrReviewed, ReviewedCallRevertedError, HELD_CONFIRMING_LINE } = await loadReviewEngine()
  const reviewedSendDeps = await loadReviewedSendDeps()
  if (planned && !sent.length) {
    // The plan's review showed this round's fee bound: core spends it, pays
    // with no prompt within it, and proves the mined payment.
    let sentHash: Hex | undefined
    let opened = false
    let payments: RelayrSentPayment[] = []
    try {
      const { hash } = await payRelayrReviewed(planned.quote, chainId, {
        account: expectedAccount,
        plan: planned.plan,
        relayrRound: planned.round,
        locks,
        ...(onUnsent ? { onUnsent } : {}),
        onSending: async () => {
          readReviewed()
          await reverify?.()
          assertReadyToPay()
          await onSending?.(reviewed)
          opened = true
        },
        onSent: async submitted => {
          sentHash = submitted
          payments = [sentRelayrPayment(reviewed, submitted)]
          try {
            await onSent?.(payments)
          } catch (error) {
            // A lost lock's refusal is the SDK's to keep (keepOutcome): the hash is saved once the locks are back.
            if (error instanceof LockLostError) throw error
            throw new RelayrPaymentSubmittedError(submitted, chainId)
          }
        },
      }, reviewedSendDeps) as { hash: Hex }
      return { hash, payments }
    } catch (error) {
      if (sentHash) {
        if (error instanceof RelayrPaymentSubmittedError || error instanceof RelayrProofError) throw error
        // A reverted payment is proven as the unplanned path proves it: its proof decides a reverted quote.
        if (error instanceof ReviewedCallRevertedError) {
          await verifyRelayrPayment(client, { hash: error.hash, from: expectedAccount, payment: reviewed }).catch(proof => {
            if (proof instanceof RelayrProofError) throw proof
          })
          throw new RelayrPaymentSubmittedError(error.hash, chainId)
        }
        throw new RelayrPaymentSubmittedError(sentHash, chainId)
      }
      if (error instanceof RelayrPaymentNotSentError || !opened) throw error
      const walletError = relayrWalletPaymentError(error)
      if (isDefiniteWalletRejection(walletError)) throw walletError
      throw new RelayrPaymentSendingError()
    }
  }
  let details = reviewed
  let walletOpened = false
  /** The last gate passed after onSending: from here an error may come from the wallet. */
  let ready = false
  let hash: Hex | undefined
  let payments: RelayrSentPayment[] = [...sent]
  let receipt: TransactionReceipt
  try {
    // Core reviews and sends the exact payment once; the quote is re-read before the wallet opens.
    const result = await sendReviewed({
      account: expectedAccount,
      calls: [{
        chainId,
        to: reviewed.target,
        value: reviewed.amount,
        data: reviewed.calldata,
        gas: RELAYR_PAYMENT_GAS,
        label: 'Pay network fee',
        ...relayrPaymentReview(reviewed.calldata),
      }],
      title: 'Review execution payment',
      locks,
      follow: { onConfirming: () => onConfirming?.(HELD_CONFIRMING_LINE) },
      description: [note,
        'This payment covers execution on each selected chain. Review its exact chain, destination, native value, and calldata before opening your wallet.',
      ].filter(Boolean).join(' '),
      confirmLabel: 'Pay',
      guard: assertNoViewAs,
      reverify: async () => {
        readReviewed()
        await reverify?.()
        await requireRelayrPaymentRuntime(client)
        await simulateRelayrPayment(client, { from: expectedAccount, payment: reviewed })
        details = readReviewed()
        if (sent.length) await requireRelayrRetry(relayrChainClient, { payments: sent, from: expectedAccount, bundleUuid: details.bundleUuid })
        assertReadyToPay()
      },
      assertWriteState: () => {
        assertReadyToPay()
        if (walletOpened) ready = true
      },
      beforeWallet: async () => {
        await onSending?.(details)
        walletOpened = true
      },
      ...(onUnsent ? { onUnsent: () => onUnsent() } : {}),
      onSubmitted: async (_call, _step, submitted) => {
        hash = submitted
        // Once the wallet returns a hash, a storage, receipt or proof failure is an
        // uncertain submitted outcome, never permission to quote and pay again.
        payments = [...sent, sentRelayrPayment(details, submitted)]
        try {
          await onSent?.(payments)
        } catch (error) {
          if (error instanceof LockLostError) throw error
          throw new RelayrPaymentSubmittedError(submitted, chainId)
        }
      },
    }, reviewedSendDeps)
    if (result.status !== 'done') throw new Error('Pay the network fee from an ordinary wallet. Nothing was sent.')
    receipt = result.receipts[0]
  } catch (error) {
    // A reverted payment is proven below, as its proof decides a reverted quote.
    if (hash && error instanceof ReviewedCallRevertedError) receipt = error.receipt
    else if (hash) throw error instanceof RelayrPaymentSubmittedError ? error : new RelayrPaymentSubmittedError(hash, chainId)
    else if (walletOpened && (!ready || error instanceof WalletNotInvokedError)) {
      // The saved marker can be withdrawn because the wallet has not been invoked.
      throw new RelayrPaymentNotSentError(error)
    } else if (walletOpened) {
      const walletError = relayrWalletPaymentError(error)
      if (isDefiniteWalletRejection(walletError)) throw walletError
      throw new RelayrPaymentSendingError()
    } else throw error
  }
  // A wallet that sped the payment up mined it under another hash; that
  // transaction is the payment to prove and to remember.
  const mined = receipt.transactionHash
  if (typeof mined !== 'string' || !isHash(mined)) throw new RelayrPaymentSubmittedError(hash!, chainId)
  if (mined.toLowerCase() !== hash!.toLowerCase()) {
    payments = [...sent, sentRelayrPayment(details, mined)]
    const replaced = payments
    try {
      await keepOutcome(locks, () => onSent?.(replaced))
    } catch {
      throw new RelayrPaymentSubmittedError(mined, chainId)
    }
  }
  try {
    await verifyRelayrPayment(client, { hash: mined, from: expectedAccount, payment: details })
  } catch (error) {
    // A proof error is final: the payment reverted, or the mined transaction is another one.
    if (error instanceof RelayrProofError) throw error
    throw new RelayrPaymentSubmittedError(mined, chainId)
  }
  return { hash: mined, payments }
}

type RelayrBundleRead = { paymentReceived: unknown; records: RelayrTransactionRecord[] }

/**
 * One read of Relayr's bundle, never from a cache: a cached answer could hide
 * a payment or a destination result. Resolves with what Relayr reports when
 * the answer names exactly this bundle, null when it does not, and
 * 'not-found' on a 404. Throws while Relayr is unreachable.
 */
async function readRelayrBundle(
  uuid: string,
  timeoutMs = RELAYR_STATUS_REQUEST_TIMEOUT_MS,
): Promise<RelayrBundleRead | 'not-found' | null> {
  const response = await relayrFetch(`${RELAYR_API}/v1/bundle/${uuid}`, { cache: 'no-store' }, timeoutMs)
  if (response.status === 404) return 'not-found'
  if (!response.ok) return null
  const { bundle_uuid: echoed, transactions, payment_received: paymentReceived } =
    ((await response.json()) ?? {}) as { bundle_uuid?: unknown; transactions?: unknown; payment_received?: unknown }
  return typeof echoed === 'string' && echoed.toLowerCase() === uuid.toLowerCase() && Array.isArray(transactions)
    ? { paymentReceived, records: transactions as RelayrTransactionRecord[] }
    : null
}

/**
 * Ruling R114 for a saved session: the requests it published, each at a
 * canonical finalized block on its chain, with the nonces it saved. Null
 * when one of them is not a forwarder request it can read.
 */
async function savedRequestsVerdict(saved: RelayrPendingSession): Promise<RelayrRequestsVerdict | null> {
  const requests = relayrSignedRequests(saved.publishedEntries, saved.publishedNonces)
  return requests && relayrRequestsVerdict(await relayrRequestStates(relayrChainClient, requests))
}

/** Mark a session for Discard (ruling R114), and the error its action throws until it is discarded. */
async function discardableSession(locks: TabLocks, scope: string, saved: RelayrPendingSession, reason: RelayrDiscardReason, cause?: unknown): Promise<RelayrDiscardError> {
  await fence(locks, saveRelayrPendingSession)(scope, { ...saved, discardable: reason })
  return new RelayrDiscardError(scope, reason, cause, saved.paymentUnmatched === true)
}

/**
 * What ruling R114 lets a saved session do next, whatever Relayr reports of
 * its bundle, paid, reverted or unreadable: the SDK's relayrSessionOutcome,
 * with this app's marks and lines. It returns while a request can still run
 * (`hold`, or `refresh` while none moved) and when the calls are signed
 * again at the nonces they were signed with (`re-sign`, ruling R104). Once
 * every request is dead it throws: Discard after the "may already have run"
 * line when a nonce moved or the session saved none; otherwise the action's
 * recheck decides, Discard after the "changed" line when it refuses, and
 * without a recheck, as in the account view, Discard after the "expired"
 * line (ruling R114 (e)), whose action still signs them again. A recheck the
 * node could not answer decides nothing (ruling R118). Known limit: a reorg
 * that drops an earlier forwarded transaction can leave a finalized nonce
 * below a saved one, and the session holds until the nonce catches up.
 * `cause` is why the session's calls were not proven.
 */
async function savedSessionOutcome(
  locks: TabLocks,
  scope: string,
  saved: RelayrPendingSession,
  verdict: RelayrRequestsVerdict,
  recheck?: () => Promise<void>,
  cause?: unknown,
): Promise<Extract<RelayrSessionOutcome, { kind: 'hold' | 'refresh' | 're-sign' }>> {
  const outcome = await relayrSessionOutcome(verdict, { nonces: saved.publishedNonces, recheck })
  switch (outcome.kind) {
    case 'discard':
      throw await discardableSession(locks, scope, saved, outcome.reason, outcome.reason === 'changed' ? outcome.error : cause)
    case 'unchecked':
      throw new Error('Couldn\'t check the project. Try again.', { cause: outcome.error })
    case 'reorg-hold':
      throw new Error(relayrHeldMessage(0), cause === undefined ? undefined : { cause })
    default:
      return outcome
  }
}

/**
 * Ruling R114 where the action's recheck is not run: once every request a
 * saved session published is dead, savedSessionOutcome ends it. Otherwise the
 * verdict while one can still run, or null when its requests cannot be
 * classified.
 */
async function liveSessionVerdict(
  locks: TabLocks,
  scope: string,
  saved: RelayrPendingSession,
  cause?: unknown,
): Promise<Extract<RelayrRequestsVerdict, { live: true }> | null> {
  const verdict = await savedRequestsVerdict(saved)
  if (verdict?.live === false) await savedSessionOutcome(locks, scope, saved, verdict, undefined, cause)
  return verdict?.live ? verdict : null
}

/**
 * Ruling R114 for a saved session whose calls are not proven to have run,
 * which `error` says: while one of its requests can still run it holds,
 * saying until when. A forwarder execute that reverts leaves its nonce
 * unused, so a paid bundle whose calls reverted holds too. Once every
 * request is dead, savedSessionOutcome ends it.
 */
async function holdUnprovenSession(locks: TabLocks, scope: string, saved: RelayrPendingSession, error: unknown): Promise<never> {
  const live = await liveSessionVerdict(locks, scope, saved, error)
  throw live ? new Error(relayrHeldMessage(live.until), { cause: error }) : error
}

export async function relayrPoll(
  uuid: string,
  expectedCount: number,
  /** Return true when the caller has independently proved every destination onchain. */
  onUpdate?: (records: RelayrTransactionRecord[]) => boolean | void | Promise<boolean | void>,
  intervalMs = 2_500,
  timeoutMs = 5 * 60_000,
): Promise<RelayrTransactionRecord[]> {
  if (!Number.isSafeInteger(expectedCount) || expectedCount < 1) {
    throw new Error('Relayr polling requires the exact destination count.')
  }
  const started = Date.now()
  let lastRecords: RelayrTransactionRecord[] = []
  // A bundle Relayr never had 404s forever. Reporting that as the "still
  // processing, do not submit again" timeout tells the user to wait on
  // something that does not exist.
  let consecutiveNotFound = 0
  for (;;) {
    try {
      const elapsed = Date.now() - started
      const read = await readRelayrBundle(uuid, Math.min(RELAYR_STATUS_REQUEST_TIMEOUT_MS, Math.max(timeoutMs - elapsed, 1)))
      if (read === 'not-found') {
        consecutiveNotFound += 1
        if (consecutiveNotFound >= RELAYR_NOT_FOUND_ATTEMPTS) {
          throw new RelayrExecutionError(
            `Relayr cannot find bundle ${uuid}. Its payment and destination outcomes remain unresolved. Check the original bundle; do not pay again.`,
            'RELAYR_NOT_FOUND',
            uuid,
            lastRecords,
            false,
          )
        }
      } else {
        consecutiveNotFound = 0
      }
      const records = read && read !== 'not-found' ? read.records : null
      if (records) {
        lastRecords = records
        if (await onUpdate?.(records) === true) return records
        if (
          records.length === expectedCount &&
          records.every(record => relayrStateIsSuccess(record.status?.state))
        ) {
          return records
        }
        const progress = relayrProgress(records)
        if (progress.failed) {
          throw new RelayrExecutionError(
            `Could not execute on ${progress.failed} chain${progress.failed === 1 ? '' : 's'}.`,
            'RELAYR_FAILED',
            uuid,
            records,
            false,
          )
        }
      }
    } catch (error) {
      // A lost lock ends the poll: another tab now owns this session.
      if (error instanceof RelayrExecutionError || error instanceof LockLostError) throw error
    }
    if (Date.now() - started > timeoutMs) {
      throw new RelayrExecutionError(
        `Relayr is still processing paid bundle ${uuid}. Do not submit this action again; check the original bundle later.`,
        'RELAYR_TIMEOUT',
        uuid,
        lastRecords,
        true,
      )
    }
    await new Promise(resolve => setTimeout(resolve, intervalMs))
  }
}

function relayrSessionFinished(
  records: RelayrTransactionRecord[],
  expectedCount: number,
): boolean {
  return (
    records.length === expectedCount &&
    records.every(record => relayrStateIsSuccess(record.status?.state))
  )
}

/**
 * Prove the exact signed outer transaction on every destination with the SDK,
 * independent of API labels. A forwarded bundle carries one call per chain,
 * so a saved session with two bindings on one chain is not this app's.
 */
async function verifySavedRelayrDestinations(
  saved: RelayrPendingSession,
  records: RelayrTransactionRecord[],
): Promise<void> {
  const bindings = saved.expectedTransactions
  if (!bindings || bindings.length !== saved.expectedCount ||
      new Set(bindings.map(binding => binding.chain)).size !== saved.expectedCount ||
      !saved.account || !isAddress(saved.account)) {
    throw new Error('This saved Relayr bundle lacks exact destination proof. Keep it pending and verify the original transactions; do not pay again.')
  }
  await verifyRelayrDestinations(chainId => publicClient(chainId as JBChainId), {
    bindings, records, account: saved.account,
  })
}

/** Candidate hashes must identify the quote's exact signed request and account, even for a partial report. */
function forwardedDestinations(session: RelayrPendingSession, records: RelayrTransactionRecord[], proofs: Map<number, Hex>) {
  const bindings = session.expectedTransactions
  const account = session.account
  if (!bindings || bindings.length !== session.expectedCount || !account || !isAddress(account) ||
      new Set(bindings.map(binding => binding.chain)).size !== bindings.length ||
      new Set(bindings.map(binding => binding.txUuid.toLowerCase())).size !== bindings.length ||
      !bindings.every((binding, index) => binding.chain === session.chainIds[index])) return undefined
  return bindings.map(binding => {
    const matches = records.filter(record => typeof record?.tx_uuid === 'string' && record.tx_uuid.toLowerCase() === binding.txUuid.toLowerCase())
    const candidate = matches.length === 1 ? relayrDestinationHash(matches[0]) : null
    let hash: Hex | null = null
    if (candidate && records.filter(record => relayrDestinationHash(record)?.toLowerCase() === candidate.toLowerCase()).length === 1) {
      try {
        hash = relayrDestinationHashes({ bindings: [binding], records: matches, account })[0]
      } catch { /* A contradictory report cannot identify this signed request. */ }
    }
    return { chainId: binding.chain, hash, confirmed: !!hash && proofs.get(binding.chain) === hash }
  })
}

/** Track one forwarded bundle. The final full-bundle verifier rechecks every receipt. */
function forwardedBundleProgress(
  locks: TabLocks, scope: string | undefined, initial: RelayrPendingSession,
  onProgress?: (progress: RelayrProgress) => void,
) {
  let savedRecords = JSON.stringify(initial.records)
  let observedRecords: string | undefined
  let reportedStatus: RelayrPendingSession['paymentStatus']
  let destinations: ReturnType<typeof forwardedDestinations>
  const proofs = new Map<number, Hex>()
  return async (session: RelayrPendingSession, records: RelayrTransactionRecord[], poll = false, receiptConfirmed = false) => {
    const snapshot = JSON.stringify(records)
    if (poll && scope) {
      await assertLocksHeld(locks)
      if (snapshot !== savedRecords) {
        saveRelayrPendingSession(scope, { ...session, records })
        savedRecords = snapshot
      }
    }
    if (!onProgress) return
    const changed = observedRecords !== snapshot
    if (changed) {
      destinations = forwardedDestinations(session, records, proofs)
      observedRecords = snapshot
    }
    const report = () => onProgress({
      phase: 'executing', done: destinations?.filter(item => item.confirmed).length ?? 0,
      total: session.expectedCount, records, bundleUuid: session.bundleUuid, paymentHash: session.paymentHash,
      paymentChainId: session.paymentChainId, paymentStatus: session.paymentStatus, receiptConfirmed,
      signedCount: session.publishedEntries?.length, destinations: destinations?.map(item => ({ ...item })),
    })
    if (changed || session.paymentStatus !== reportedStatus) {
      reportedStatus = session.paymentStatus
      report()
    }
    // A single already-completed call goes straight to the final canonical check.
    const bindings = session.expectedTransactions
    if (!poll || !destinations || !bindings || (destinations.length === 1 && relayrSessionFinished(records, 1))) return
    await Promise.all(destinations.map(async (item, index) => {
      if (!item.hash || item.confirmed) return
      try { await verifyRelayrDestination(publicClient(item.chainId as JBChainId), { entry: bindings[index].entry, hash: item.hash }) }
      catch { return } // Pending RPCs, reverts and mismatches never confirm a row.
      proofs.set(item.chainId, item.hash)
      item.confirmed = true
      report()
    }))
    return destinations.length === records.length && destinations.every(item => item.confirmed)
  }
}

/**
 * Resume a persisted payment attempt using only its original quote and exact
 * receipts. `reverted` is a read of a reverted session's bundle already made.
 * Calls it cannot prove are held or ended by holdUnprovenSession (ruling
 * R114), which marks the session for Discard after the "expired" line once
 * every request expired unused, for its action to sign them again.
 */
async function resumeSavedRelayrSession(
  locks: TabLocks,
  pendingScope: string,
  saved: RelayrPendingSession,
  onProgress?: (progress: RelayrProgress) => void,
  onComplete?: (records: RelayrTransactionRecord[]) => Promise<void>,
  reverted?: Awaited<ReturnType<typeof revertedRelayrQuote>>,
): Promise<{
  quote: RelayrQuote
  paymentHash: Hex | null
  records: RelayrTransactionRecord[]
}> {
  const save = fence(locks, saveRelayrPendingSession)
  if (pendingScope.startsWith('safe-queue:') || saved.expectedEntries || saved.expectedSafeExecutions) {
    throw new Error(
      'Resume this paid Safe bundle from the project Owner/Operator queue so its exact onchain executions can be verified.',
    )
  }
  const observe = forwardedBundleProgress(locks, pendingScope, saved, onProgress)
  await observe(saved, saved.records)
  if (saved.paymentStatus === 'unpaid') {
    await liveSessionVerdict(locks, pendingScope, saved)
    throw new Error('The original signatures are saved and no payment was attempted. Reopen the original action to continue with those exact authorizations.')
  }
  const expectedTransactions = saved.expectedTransactions
  if (!expectedTransactions) {
    throw new Error('This saved Relayr bundle lacks exact destination proof. Keep it pending and verify the original transactions; do not pay again.')
  }
  let fundingConfirmed = false
  if (saved.paymentStatus === 'submitted') {
    const submitted = saved
    // A success confirms the payment; a canonical revert leaves the quote to
    // the retry rule; while the proof is unavailable it stays submitted.
    let reverted = false
    try {
      fundingConfirmed = await proveSavedRelayrPayment(relayrChainClient, submitted.payments, submitted.account, () => { reverted = true })
    } catch (error) {
      if (reverted) await save(pendingScope, { ...submitted, paymentStatus: 'reverted' })
      if (!(error instanceof RelayrProofError) || error instanceof RelayrPaymentRevertedError) throw error
      // The saved hash is another transaction, which no later resume can change.
      // While a request can still run, or its state is unknown, the refusal
      // stands; once every one is dead the session can be discarded (ruling R114).
      await liveSessionVerdict(locks, pendingScope, await save(pendingScope, { ...submitted, paymentUnmatched: true }), error)
      throw error
    }
    if (fundingConfirmed) saved = await save(pendingScope, { ...submitted, paymentStatus: 'confirmed' })
  }
  let records = saved.records
  let verified = false
  if (relayrSessionFinished(records, saved.expectedCount)) {
    try { await verifySavedRelayrDestinations(saved, records); verified = true } catch { /* Refresh stale provider records. */ }
  }
  if (!verified && saved.paymentStatus === 'reverted') {
    // A quote whose payment reverted ran only if another payment funded it,
    // which one read of its bundle shows. Its original action pays it again.
    // Relayr's answer matters only while a request can still run (ruling R114).
    let read: Awaited<ReturnType<typeof revertedRelayrQuote>>
    try {
      read = reverted ?? await revertedRelayrQuote(relayrChainClient, { bundleUuid: saved.bundleUuid, payments: saved.payments ?? [],
        options: saved.paymentOptions ?? [], destinationChainIds: saved.chainIds, account: saved.account ?? '' })
    } catch (error) {
      return holdUnprovenSession(locks, pendingScope, saved, error)
    }
    if (read.records) {
      records = read.records
      saved = await save(pendingScope, { ...saved, records, ...(read.state === 'released' ? { released: true } : {}) })
      await observe(saved, records)
    }
    if (read.state !== 'funded') {
      // Relayr reports nothing funded it; its own requests may still have run outside Relayr.
      await liveSessionVerdict(locks, pendingScope, saved)
      throw new Error(read.state === 'released'
        ? 'This Relayr quote expired after its payment reverted, and nothing ran. Review the action again for a new quote.'
        : 'This Relayr payment reverted onchain. Reopen the original action to pay the same quote again.')
    }
    try {
      await verifySavedRelayrDestinations(saved, records)
    } catch (error) {
      return holdUnprovenSession(locks, pendingScope, saved, error instanceof RelayrProofError ? error
        : new Error('Another payment funded this Relayr quote. Check again once its calls have run; do not pay again.'))
    }
    verified = true
  }
  if (!verified) {
    try {
      records = await relayrPoll(saved.bundleUuid, saved.expectedCount, async next => {
        records = next
        return observe(saved, next, true, fundingConfirmed)
      }, 2_500, 15_000)
    } catch (error) {
      if (error instanceof LockLostError) throw error
      if (error instanceof RelayrExecutionError && error.records.length) records = error.records
      // A provider failure or missing bundle never proves that signed calls cannot execute.
      // Receipts can nevertheless prove completion even if the provider's label is wrong.
    }
    try {
      await verifySavedRelayrDestinations(saved, records)
    } catch (error) {
      return holdUnprovenSession(locks, pendingScope, { ...saved, records }, error)
    }
  }
  await onComplete?.(records)
  clearRelayrPendingSession(pendingScope)
  return { quote: { bundle_uuid: saved.bundleUuid, payment_info: [], transactions: records,
    expectedTransactions }, paymentHash: saved.paymentHash, records }
}

function requireSessionAccount(
  saved: RelayrPendingSession,
  account: Address,
): void {
  if (saved.account?.toLowerCase() !== account.toLowerCase()) {
    throw new Error(
      `Switch back to ${saved.account ?? 'the wallet that submitted this action'} to resume its pending Relayr bundle.`,
    )
  }
}

/**
 * Resume one persisted session by its storage scope — the account view's
 * in-flight cards re-enter the exact saved-bundle path runRelayrCalls uses,
 * without needing the original call set.
 */
export async function resumeRelayrSession({
  scope,
  account,
  onProgress,
  onComplete,
}: {
  scope: string
  account: Address
  onProgress?: (progress: RelayrProgress) => void
  onComplete?: (records: RelayrTransactionRecord[]) => Promise<void>
}): Promise<{
  quote: RelayrQuote
  paymentHash: Hex | null
  records: RelayrTransactionRecord[]
}> {
  if (scope.startsWith('project-batch:') && !onComplete) {
    throw new Error('Resume this bundle from its original project action so completed calls are recorded before its payment journal is cleared.')
  }
  return withRelayrScopeLock(scope, async locks => {
    const saved = loadRelayrPendingSession(scope)
    if (!saved) throw new Error('No pending Relayr bundle is saved for this action.')
    requireSessionAccount(saved, account)
    return resumeSavedRelayrSession(locks, scope, saved, onProgress, onComplete)
  })
}

/**
 * Complete EOA authority path: sign every chain, pay once, then wait until
 * every destination transaction has succeeded.
 */
export async function runRelayrCalls(options: Parameters<typeof executeRelayrCalls>[0]) {
  const pendingScope = options.pendingScope ?? relayrCallsScope(options.calls)
  return withRelayrScopeLock(pendingScope, scopeLocks => withForwarderAuthorizationLock({
    account: options.account, chainIds: options.calls.map(call => call.chainId), owner: `relayr:${pendingScope}`,
    pendingSessions: readRelayrPendingSessionsForAuthorization,
    requestsDead: requests => relayrRequestsDead(relayrChainClient, requests),
    execute: (assertAvailable, locks) => executeRelayrCalls({ ...options, pendingScope }, assertAvailable, [...scopeLocks, ...locks]),
  }))
}

async function executeRelayrCalls({
  calls,
  account,
  paymentChainId,
  preferredPaymentChainId = getAccount(wagmiConfig).chainId,
  pendingScope,
  onProgress,
  reverify,
  onComplete,
  parent,
}: {
  calls: RelayrCall[]
  account: Address
  paymentChainId?: number
  /** Preselected in the funding choice when quoted. Pass the wallet's chain from before the flow switched chains. */
  preferredPaymentChainId?: number
  pendingScope?: string
  onProgress?: (progress: RelayrProgress) => void
  /** Re-prove every mutable project call around signatures and payment. */
  reverify?: () => Promise<void>
  /** Commit application completion before removing the original payment journal. */
  onComplete?: (records: RelayrTransactionRecord[]) => Promise<void>
  /**
   * A parent review that already showed these calls as its Relayr round
   * `round`, with the fee bound on `chainId`: a fresh run asks no review of its own.
   */
  parent?: { plan: ReviewedPlan; round: string; chainId: number }
}, assertAuthorizationAvailable: () => void, locks: TabLocks): Promise<{
  quote: RelayrQuote
  paymentHash: Hex | null
  records: RelayrTransactionRecord[]
}> {
  assertNoViewAs()
  if (!calls.length) throw new Error('Choose at least one chain.')
  const save = fence(locks, saveRelayrPendingSession)

  let saved = pendingScope ? loadRelayrPendingSession(pendingScope) : null
  /** Ruling R114: the requests a saved session published, each at a canonical finalized block on its chain. */
  let verdict: RelayrRequestsVerdict | null = null
  /** The line a new payment's review shows when it replaces a paid bundle whose calls ran and reverted, or whose payment was never matched. */
  let paidBefore: string | undefined
  if (saved && pendingScope) {
    requireSessionAccount(saved, account)
    if (!relayrSessionAwaitsPayment(saved)) {
      try {
        return await resumeSavedRelayrSession(locks, pendingScope, saved, onProgress, onComplete)
      } catch (error) {
        // Every request it published expired unused, whatever Relayr reports: signed again below.
        if (!(error instanceof RelayrDiscardError && error.reason === 'expired')) throw error
        if (error.cause instanceof RelayrDestinationRevertedError) paidBefore = 'The earlier payment can\'t be reused: its bundle ran and reverted.'
        else if (error.paymentUnmatched) paidBefore = RELAYR_PAYMENT_UNMATCHED_NOTE
      }
    }
    // Classified before the action's own recheck, which a request that ran would make refuse.
    verdict = await savedRequestsVerdict(saved)
    if (verdict?.live !== false && saved.paymentStatus === 'reverted' && !saved.released) {
      // While a request can still run, another payment may have funded the
      // quote: what Relayr ran is proven, never paid again.
      let reverted: Awaited<ReturnType<typeof revertedRelayrQuote>>
      try {
        reverted = await revertedRelayrQuote(relayrChainClient, { bundleUuid: saved.bundleUuid, payments: saved.payments ?? [],
          options: saved.paymentOptions ?? [], destinationChainIds: saved.chainIds, account })
      } catch (error) {
        // Its release is unproven while its old request can still run: it holds, saying until when.
        throw verdict?.live ? new Error(relayrHeldMessage(verdict.until), { cause: error }) : error
      }
      if (reverted.state === 'funded') return resumeSavedRelayrSession(locks, pendingScope, saved, onProgress, onComplete, reverted)
      if (reverted.state === 'released') saved = await save(pendingScope, { ...saved, released: true })
    }
  }

  if (isSafeConnection(wagmiConfig) || calls.some(call => !relayrSupportsChain(call.chainId))) {
    throw new Error('Relayed authority actions require an ordinary wallet and supported destinations.')
  }
  // A chain's calls run in the order given, as one entry: they must sit together.
  if (calls.some((call, index) => index > 0 && call.chainId !== calls[index - 1].chainId &&
      calls.findIndex(other => other.chainId === call.chainId) < index)) {
    throw new Error('Relayed calls on one chain must be grouped together.')
  }
  // The forwarder sends a failed batched call's value to no one: a call that carries value keeps its chain to itself.
  if (calls.some(call => (call.value ?? 0n) > 0n && calls.filter(other => other.chainId === call.chainId).length > 1)) {
    throw new Error(RELAYR_BATCH_VALUE_LINE)
  }
  const destinations = calls.map(call => call.chainId)
  const fundingChains = relayrPaymentChains(destinations)
  if (!fundingChains.length) {
    throw new Error('Choose supported destinations from one network family: mainnets or testnets.')
  }
  if (paymentChainId !== undefined && !fundingChains.includes(paymentChainId)) {
    throw new Error('Choose a supported Relayr funding chain in the same network family as these destinations.')
  }
  assertAuthorizationAvailable()
  const entries: RelayrEntry[] = []
  /** The forwarder nonce each request in `entries` was signed with, when known. */
  let nonces: string[] | undefined = []
  /** The requests a session published and signs again with their own nonce and gas (ruling R104). */
  let resigning: { nonce: string; gas: bigint }[] | undefined
  if (saved && pendingScope) {
    const published = callEntries(saved.publishedEntries ?? []) ?? []
    if (published.length !== calls.length) throw new Error('The saved relay publication is incomplete. Keep the original action pending.')
    const requests: NonNullable<ReturnType<typeof relayrForwardRequest>>[] = []
    for (let index = 0; index < calls.length; index++) {
      const request = relayrForwardRequest(published[index])
      if (!request || published[index].chain !== calls[index].chainId ||
          !isAddressEqual(request.from, account) || !isAddressEqual(request.to, calls[index].target) ||
          request.data.toLowerCase() !== calls[index].data.toLowerCase() || request.value !== (calls[index].value ?? 0n)) {
        throw new Error('The original published Relayr calls changed. Keep the original action pending.')
      }
      requests.push(request)
    }
    if (!verdict) throw new Error('The original published Relayr calls changed. Keep the original action pending.')
    const outcome = await savedSessionOutcome(locks, pendingScope, saved, verdict, async () => { await reverify?.() })
    if (outcome.kind === 'hold') throw new Error(relayrHeldMessage(outcome.until))
    if (outcome.kind === 'refresh') {
      // An old request can still run: no new signature and no Discard. Its
      // own requests may be quoted or paid again while every one still
      // verifies, since their nonces let at most one bundle run.
      try {
        await reverify?.()
        await verifyForwardedEntries(chainEntries(published), account, calls)
      } catch (error) {
        throw new Error(relayrHeldMessage(outcome.until), { cause: error })
      }
      entries.push(...published)
      nonces = outcome.nonces ?? undefined
    } else {
      // Every request is dead, so none can run again whatever Relayr reports.
      resigning = outcome.nonces.map((nonce, index) => ({ nonce, gas: requests[index].gas }))
    }
  }
  if (entries.length < calls.length) {
    for (const call of calls) {
      if (!await relayrTargetSupportsForwarder(call)) {
        throw new Error(`The target on chain ${call.chainId} does not trust the canonical forwarder. Send this action directly.`)
      }
    }
  }
  /** A fresh run's one review of every request, with the fee bound when the fee is paid on one of their chains. */
  let plan: ReviewedPlan | undefined
  let planned: { plan: ReviewedPlan; round: string; chainId: number } | undefined
  // Only a parent plan holding every request exactly is spent; otherwise the run reviews its own.
  const inParent = parent && calls.every(call => parent.plan.calls.some(item => item.chainId === call.chainId &&
    item.from !== 'relayr' && isAddressEqual(item.from, account) && isAddressEqual(item.to, call.target) &&
    item.data.toLowerCase() === call.data.toLowerCase() && item.value === (call.value ?? 0n) && item.gas === relayrForwardGas(call)))
  if (!saved && parent && inParent) {
    plan = parent.plan
    planned = parent
  } else if (!saved) {
    // The fee bound is on the wallet's funding chain, when Relayr takes payment there.
    const payOn = paymentChainId ?? preferredPaymentChainId
    const round = payOn !== undefined && fundingChains.includes(payOn) ? pendingScope ?? relayrCallsScope(calls) : undefined
    const { reviewPlan } = await loadReviewEngine()
    plan = await reviewPlan({
      account,
      title: calls.length === 1 ? 'Review relayed transaction' : 'Review relayed transactions',
      description: 'Your signatures authorize submission of these exact destination calls onchain. Relayr runs them once the network fee is paid.',
      calls: calls.map(call => ({
        chainId: call.chainId, from: account, to: call.target, data: call.data, value: call.value ?? 0n,
        gas: relayrForwardGas(call), ...(round ? { relayrRound: round } : {}),
        label: call.label, abi: call.abi, functionName: call.functionName, args: call.args, contractName: call.contractName,
      })),
      ...(round && payOn !== undefined ? { relayrRounds: { [round]: { paymentChainId: payOn } } } : {}),
    }, await loadReviewedSendDeps())
    if (round && payOn !== undefined) planned = { plan, round, chainId: payOn }
  }
  // The ForwardRequest deadlines start at SIGNING, not at payment — stamping
  // the session when the payment lands would report a bundle as still valid
  // for however long the wallet sat on the signatures, and a "not yet expired"
  // resume would then die at the forwarder. Taken before the first signature,
  // so it can only understate the remaining validity.
  const signedAt = saved && entries.length ? saved.createdAt : Date.now()
  for (let index = entries.length; index < calls.length; index++) {
    assertAuthorizationAvailable()
    onProgress?.({
      phase: 'signing',
      current: index + 1,
      total: calls.length,
      chainId: calls[index].chainId,
    })
    await reverify?.()
    const again = resigning?.[index]
    const offset = calls.slice(0, index).filter(call => call.chainId === calls[index].chainId).length
    const signed = again
      ? await signForwardedRequest({ ...calls[index], gas: again.gas }, account, BigInt(again.nonce), undefined, undefined, locks, offset)
      : await signForwardedRequest(calls[index], account, undefined, undefined, plan, locks, offset)
    entries.push(signed.entry)
    nonces?.push(signed.nonce.toString())
    onProgress?.({ phase: 'signed', current: index + 1, total: calls.length, chainId: calls[index].chainId })
    await reverify?.()
  }
  /** What Relayr runs: one entry per chain, a chain's requests in order. */
  const posted = chainEntries(entries)
  // Requests signed again need a new quote; the old one can no longer run.
  const repaying = !resigning && saved?.paymentStatus === 'reverted' && !saved.released ? saved : null
  let session: RelayrPendingSession
  let quote: RelayrQuote
  let payment: RelayrPayment
  if (repaying) {
    // A quote that was paid before is never replaced: it is paid again, with
    // exactly the option it used, and only when the SDK's retry rule clears it.
    if (!repaying.paymentOptions || !repaying.expectedTransactions) {
      throw new Error('This Relayr quote cannot be paid again from its saved record. Keep it pending; do not pay again.')
    }
    session = repaying
    quote = { bundle_uuid: repaying.bundleUuid, payment_info: repaying.paymentOptions,
      transactions: repaying.records, expectedTransactions: repaying.expectedTransactions }
    onProgress?.({ phase: 'choosing' })
    payment = relayrRetryOption(repaying.payments, quote.payment_info)
  } else {
    session = {
      bundleUuid: 'publication-pending', paymentHash: null, paymentChainId: null, paymentStatus: 'unpaid',
      chainIds: posted.map(entry => entry.chain), expectedCount: posted.length, records: [], itemCount: calls.length,
      account, createdAt: signedAt, publishedEntries: posted,
      ...(nonces?.length === entries.length ? { publishedNonces: nonces } : {}),
    }
    // Posting exposes executable signatures, even when the server's response never arrives.
    assertAuthorizationAvailable()
    if (pendingScope) session = await persistRelayrPublication(locks, pendingScope, session)
    onProgress?.({ phase: 'quoting' })
    try { quote = await relayrPostBundle(posted) }
    catch (error) {
      // Relayr may hold the signed requests now: only those same requests are quoted again, never new ones.
      const status = error instanceof Error && /\bRelayr HTTP (\d+)/.exec(error.message)?.[1]
      if (!status) throw error
      throw new Error(`Relayr could not quote this (error ${status}). Nothing was paid. Resume asks again with the same signatures.`, { cause: error })
    }
    // The session keeps every option it authenticated, each of which the
    // release proof checks (ruling R104).
    const quoted = relayrQuotedOptions(quote, destinations)
    session = { ...session, bundleUuid: quote.bundle_uuid, expectedTransactions: quote.expectedTransactions,
      paymentOptions: quoted.map(({ option }) => option) }
    if (pendingScope) session = await persistRelayrPublication(locks, pendingScope, session)
    const options = relayrPaymentOptions(quote, destinations)
    if (!options.length) throw new Error('Relayr returned no supported payment option in the destinations’ network family.')
    onProgress?.({ phase: 'choosing' })
    payment = await chooseRelayrPayment(options, paymentChainId ?? planned?.chainId ?? preferredPaymentChainId)
  }
  session = {
    ...session,
    bundleUuid: quote.bundle_uuid,
    // While the wallet holds a payment it has no hash yet; `payments` keeps every earlier one.
    paymentHash: null,
    paymentChainId: payment.chain,
    paymentStatus: 'sending',
    chainIds: posted.map(entry => entry.chain),
    expectedCount: posted.length,
    records: [],
    itemCount: calls.length,
    account,
    createdAt: signedAt,
    expectedTransactions: quote.expectedTransactions,
  }
  const verifyBeforePayment = async () => {
    assertAuthorizationAvailable()
    await reverify?.()
    await verifyForwardedEntries(posted, account, calls)
  }
  let paymentHash: Hex
  /** The wallet holds the payment and has returned no hash for it. */
  let sending = false
  try {
    ;({ hash: paymentHash } = await relayrPay({
      payment, account, bundleUuid: quote.bundle_uuid, destinationChainIds: destinations,
      sent: session.payments ?? [],
      note: paidBefore,
      ...(planned?.chainId === payment.chain && !repaying ? { planned: { plan: planned.plan, round: planned.round, quote } } : {}),
      reverify: verifyBeforePayment,
      locks,
      onSending: async () => {
        onProgress?.({ phase: 'paying', payment })
        const current = pendingScope ? loadRelayrPendingSession(pendingScope) : null
        if (current && (!relayrSessionAwaitsPayment(current) || current.bundleUuid !== quote.bundle_uuid)) {
          throw new Error('Another payment attempt is saved for this action. Check the original bundle before continuing.')
        }
        if (pendingScope) session = await persistRelayrPublication(locks, pendingScope, session)
        sending = true
      },
      // Nothing was sent after the marker was saved: the quote is unpaid again, or stays on its retry rule.
      onUnsent: async () => {
        if (!sending || !pendingScope) return
        const paid = !!session.payments?.length
        await save(pendingScope, { ...session, paymentStatus: paid ? 'reverted' : 'unpaid', paymentHash: paid ? session.payments!.at(-1)!.hash : null })
      },
      onSent: async payments => {
        sending = false
        const hash = payments[payments.length - 1].hash
        session = { ...session, payments, paymentHash: hash, paymentStatus: 'submitted' }
        if (pendingScope) session = await save(pendingScope, session)
        onProgress?.({ phase: 'payment-submitted', payment, paymentHash: hash, bundleUuid: quote.bundle_uuid })
      },
    }))
  } catch (error) {
    // A payment that reverted onchain; one nothing sent is `onUnsent`'s.
    if (pendingScope && error instanceof RelayrPaymentRevertedError) {
      await save(pendingScope, { ...session, paymentStatus: 'reverted', paymentHash: session.payments?.at(-1)?.hash ?? null })
    }
    throw error
  }
  session = { ...session, paymentHash, paymentStatus: 'confirmed' }
  if (pendingScope) session = await save(pendingScope, session)
  onProgress?.({ phase: 'payment-confirmed', payment, paymentHash, bundleUuid: quote.bundle_uuid })
  let records: RelayrTransactionRecord[] = []
  const observe = forwardedBundleProgress(locks, pendingScope, session, onProgress)
  try {
    records = await relayrPoll(quote.bundle_uuid, posted.length, async next => {
      records = next
      session = { ...session, records: next }
      return observe(session, next, true, true)
    }, 2_500, 5 * 60_000)
  } catch (error) {
    if (error instanceof LockLostError) throw error
    if (error instanceof RelayrExecutionError && error.records.length) records = error.records
  }
  try {
    await verifySavedRelayrDestinations(session, records)
  } catch (error) {
    if (!pendingScope) throw error
    return holdUnprovenSession(locks, pendingScope, session, error)
  }
  await onComplete?.(records)
  if (pendingScope) clearRelayrPendingSession(pendingScope)
  return { quote, paymentHash, records }
}
