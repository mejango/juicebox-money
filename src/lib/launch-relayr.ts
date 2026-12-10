'use client'

import { fence, type TabLocks } from '@/lib/tab-locks'
import {
  JBCoreContracts,
  erc2771ForwarderAbi,
  jbV6ContractAddress,
  type JBChainId,
} from '@bananapus/nana-sdk-core'
import { getProjectCreationFee } from '@bananapus/nana-sdk-core/v6'
import { buildSafeDeploymentCalls, SAFE_CREATE_ABI } from '@bananapus/nana-sdk-core/safe'
import { launchWalletContext } from '@/lib/launch-review'
import type { ReviewContextRow, ReviewedPlan } from '@bananapus/nana-sdk-core/review'
import { describeSafeInitializer } from '@bananapus/nana-sdk-core/review/decode'
import { getAccount } from '@wagmi/core'
import {
  decodeFunctionData,
  encodeFunctionData,
  formatEther,
  isAddressEqual,
  type Address,
  type Abi,
  type Hex,
  type TransactionReceipt,
} from 'viem'
import { wagmiConfig } from '@/providers/Providers'
import { assertLaunchScheduleFresh, buildLaunchRequest, launchCallForRecovery, launchScheduleDescription, projectIdFromReceipt, resolveStages, type LaunchPlan } from '@/lib/launch'
import { assertRulesetReceiptOrder } from '@/lib/ruleset-receipt'
import { LAUNCH_RUNNING_LINE, loadLaunchSession, saveLaunchSession, withLaunchLock, type LaunchChainStatus, type LaunchSession } from '@/lib/launch-session'
import { gasWithHeadroom, intent, writeIntentKey, type SavedAttempt, type WriteHoldClient } from '@bananapus/nana-sdk-core/review'
import { recoverSaved, strictRetirable } from '@/lib/write-holds'
import {
  buildForwardedTx,
  assertRelayrScheduleWindow,
  readRelayrPendingSessionsForAuthorization,
  relayrChainClient,
  relayrPay,
  relayrPaymentLabel,
  relayrPoll,
  RELAYR_REQUEST_REFRESH_SECONDS,
  relayrHeldMessage,
  relayrPostBundle,
  type RelayrCall,
} from '@/lib/relayr'
import { loadReviewEngine, loadReviewedSendDeps } from '@/lib/preload-review'
import {
  RelayrDestinationRevertedError,
  RelayrPaymentRevertedError,
  RelayrProofError,
  TRUSTED_FORWARDER_ABI,
  advanceRelayrLaunch,
  isRelayrLaunchPhase,
  proveSavedRelayrPayment,
  relayrDeadlinePassed,
  relayrDestinationHash,
  relayrForwardRequest,
  relayrLaunchInFlight,
  relayrLaunchPaying,
  relayrLaunchUnfunded,
  relayrPaymentChains,
  relayrPaymentDetails,
  relayrPaymentOptions,
  relayrProgress,
  relayrRequestStates,
  relayrRequestsDead,
  relayrRequestsVerdict,
  relayrRetryOption,
  relayrSentPaymentsSnapshot,
  relayrSessionOutcome,
  relayrSupportsChains,
  resignedRelayrLaunch,
  revertedRelayrQuote,
  verifyRelayrDestination,
  type RelayrLaunchJournal,
  type RelayrPayment,
  type RelayrSignedLaunch,
  type RelayrSignedRequest,
} from '@bananapus/nana-sdk-core/review/relayr'
import { isSafeConnection } from '@/lib/safe-connector'
import { assertNoViewAs } from '@/lib/viewAs'
import { publicClient } from '@/lib/wallet-core'
import { chainName } from '@/lib/urn'
import { withForwarderAuthorizationLock } from '@/lib/forwarder-authorization'
import { requireFundingChainSelection } from '@/lib/transaction-review'
import { FlowError } from '@/lib/errors'
import {
  bundleLaunchMultisigs,
  checkLaunchMultisigs,
  launchMultisigReview,
  isRelayrLaunchSignerCode,
  unbundleLaunchMultisigs,
  validateLaunchMultisigs,
  verifyCreatedLaunchMultisigs,
  verifyLaunchMultisigSimulation,
} from '@/lib/launch-multisig'

const activeLaunches = new Set<string>()
class LaunchSignaturesNeedRefresh extends Error {}

/** The one line a launch shows once every request it published is dead and one may have run (ruling R114). */
const LAUNCH_MAY_HAVE_RUN = 'This launch\'s earlier signature may already have run. Check the project, then cancel this deployment to start over.'
/** The line a launch shows once every request it published is dead and unused, and the payment it saved is another transaction. */
const LAUNCH_PAYMENT_UNMATCHED = 'The saved payment couldn\'t be matched to this launch and isn\'t refunded. Cancel this deployment to start over.'


/** Exact signatures and quote bindings survive refreshes, including the wallet's no-hash send window. */

/** The Safe creations a launch's Relayr bundle also runs, each with its exact factory call, for the launch's review. */
function launchMultisigRows(chainId: number, plan: LaunchPlan): ReviewContextRow[] {
  const calls = buildSafeDeploymentCalls(plan.multisigs!)
  return calls.map((call, index) => {
    const [singleton, initializer, saltNonce] = decodeFunctionData({ abi: SAFE_CREATE_ABI, data: call.callData }).args
    // The Safe's owners, threshold and modules, decoded from the exact initializer it is created with.
    const setup = (describeSafeInitializer(chainId, initializer) ?? []).flatMap(step => step.rows.map(([name, text]) => `${name} ${text}`))
    return {
      label: `Create ${plan.flavor === 'revnet' ? 'operator' : 'owner'} multisig${calls.length > 1 ? ` ${index + 1}` : ''}`,
      value: call.target,
      mono: true,
      note: 'Safe Proxy Factory createProxyWithNonce, run in the same Relayr bundle as the launch.',
      lines: [...setup, `singleton ${singleton}`, `saltNonce ${saltNonce}`, `value ${call.value}`, `initializer ${initializer}`],
    }
  })
}
export type LaunchRelayrJournal = RelayrLaunchJournal

function launchData(request: ReturnType<typeof buildLaunchRequest>): Hex {
  // ABI decoding canonicalizes bytes, while bytes32 inputs can preserve hex letter case during encoding.
  return encodeFunctionData({ abi: request.abi as Abi, functionName: request.functionName, args: request.args }).toLowerCase() as Hex
}

export function canRelayrLaunch(session: LaunchSession): boolean {
  return session.transport === 'relayr' && session.chains.length > 0 &&
    (session.chains.length > 1 || !!session.plans[session.chains[0]]?.multisigs?.length) &&
    session.chains.length <= 4 && relayrSupportsChains(session.chains)
}

function forwarderFor(chainId: number): Address {
  const address = jbV6ContractAddress[JBCoreContracts.ERC2771Forwarder][chainId as JBChainId]
  if (!address) throw new Error(`No V6 forwarder is configured on ${chainName(chainId)}.`)
  return address
}

function requestOf(signed: RelayrSignedLaunch, plan: LaunchSession['plans'][number]) {
  signed = { ...signed, entry: unbundleLaunchMultisigs(signed.entry, plan) }
  if (!isAddressEqual(signed.entry.target, forwarderFor(signed.chainId)) ||
      signed.entry.chain !== signed.chainId) throw new Error('The saved launch forwarder changed.')
  const request = relayrForwardRequest(signed.entry)
  if (!request) throw new Error('The saved launch is not a forwarder execution.')
  if (request.deadline !== signed.deadline || request.value !== BigInt(signed.entry.value)) {
    throw new Error('The saved launch authorization changed.')
  }
  return request
}

/**
 * One authorization per destination, one reviewed payment on the user's selected chain.
 * The launch journal owns recovery: provider labels never establish creation or permit a new payment.
 */
/**
 * A Relayr launch payment the app can't authenticate (a saved hash its proof
 * refused, or a wallet that returned none), as the SDK's saved-attempt
 * recovery reads it: the one check, whose retirement marks the launch
 * cancellable. The journal's strict re-read is the final say before it retires.
 */
function relayrLaunchPaymentAttempt(salt: Hex, account: Address, paymentChainId: number, hash?: Hex): SavedAttempt<never> {
  const attempt: SavedAttempt<never> = {
    chainId: paymentChainId,
    account,
    namespaces: [writeIntentKey('relayr-launch-payment', { salt: intent.hex(salt) })],
    saved: { started: true, ...(hash ? { hash } : {}) },
    // The app's own proof of this payment already failed: nothing here can show it.
    authenticate: async () => ({ result: 'unknown' }),
    confirmRetirable: strictRetirable(() => attempt, () => {
      const now = loadLaunchSession({ strict: true })
      return !!now && now.salt === salt && !!now.relayr && !now.relayr.abandonable &&
        relayrLaunchInFlight(now.relayr.phase)
    }),
  }
  return attempt
}

export async function runRelayrLaunch({ session, account, onStatus, onProgress }: {
  session: LaunchSession
  account: Address
  /** Under the launch's locks, which it is handed for its own journal write. */
  onStatus: (chainId: number, status: LaunchChainStatus & { error?: string }, locks: TabLocks) => void | Promise<void>
  onProgress: (message: string) => void
}): Promise<void> {
  assertNoViewAs()
  const startChainId = getAccount(wagmiConfig).chainId
  if (!canRelayrLaunch(session) || isSafeConnection(wagmiConfig)) {
    throw new Error('Relayed creation requires an ordinary wallet and supported chains from the same network environment. A single-chain launch must include an inline Safe.')
  }
  if (!session.account || !isAddressEqual(session.account, account)) {
    throw new Error('Connect the wallet that originally signed this launch.')
  }
  if (activeLaunches.has(session.salt)) throw new Error('This launch is already running.')
  activeLaunches.add(session.salt)
  try {
    await withLaunchLock(launchLocks =>
      withForwarderAuthorizationLock({ account, chainIds: session.chains, owner: `launch:${session.salt}`,
        pendingSessions: readRelayrPendingSessionsForAuthorization,
        requestsDead: requests => relayrRequestsDead(relayrChainClient, requests),
        execute: (assertAvailable, locks) => run(assertAvailable, [...launchLocks, ...locks]) }), LAUNCH_RUNNING_LINE)
  } finally {
    activeLaunches.delete(session.salt)
  }

  async function run(assertAuthorizationAvailable: (destinations?: number[]) => void, locks: TabLocks) {
    const save = fence(locks, saveLaunchSession)
    const saved = loadLaunchSession({ strict: true })
    if (saved && saved.salt !== session.salt) throw new Error('Another launch is saved in this browser. Resume it before starting a different launch.')
    const current = saved?.salt === session.salt ? saved : session
    if (!canRelayrLaunch(current)) {
      throw new Error('The saved launch must use supported chains from the same network environment.')
    }
    for (const chainId of current.chains) validateLaunchMultisigs(current.plans[chainId])
    const persist = async () => {
      // Read strictly: an unreadable journal is never overwritten.
      const latest = loadLaunchSession({ strict: true })
      if (latest && latest.salt !== current.salt) throw new Error('Another tab changed the active launch. Stop and recover the original launch before continuing.')
      if (!(await save(current))) {
        throw new Error('Allow browser storage before launching so payment and destination transactions can be recovered safely.')
      }
    }
    const status = async (chainId: number, next: LaunchChainStatus & { error?: string }) => {
      // The React caller merges patches. Explicitly clear fields absent from this full
      // snapshot so a failed attempt's hash cannot attach itself to a newly signed bundle.
      const snapshot = { txHash: undefined, safeProposalHash: undefined, projectId: undefined,
        unverifiedSend: undefined, error: undefined, ...next }
      current.statuses = { ...current.statuses, [chainId]: snapshot }
      await persist()
      await onStatus(chainId, snapshot, locks)
    }
    const requireAccount = () => {
      const connected = getAccount(wagmiConfig).address
      if (!connected || !isAddressEqual(connected, account) || isSafeConnection(wagmiConfig)) {
        throw new Error('Connected account changed. Return to the wallet that started this launch.')
      }
    }
    requireAccount()
    if (!current.account || !isAddressEqual(current.account, account) || current.transport !== 'relayr') {
      throw new Error('The saved launch identity or payment chain changed.')
    }
    let journal = current.relayr
    if (journal && (!Array.isArray(journal.signed) || !Array.isArray(journal.records) ||
        !isAddressEqual(journal.account, account) ||
        journal.signed.length > current.chains.length ||
        new Set(journal.signed.map(item => item.chainId)).size !== journal.signed.length ||
        journal.signed.some(item => !current.chains.includes(item.chainId)) ||
        !isRelayrLaunchPhase(journal.phase) ||
        (journal.payments !== undefined && !relayrSentPaymentsSnapshot(journal.payments)))) {
      throw new Error('The saved Relayr launch is invalid. Keep its original transaction records before continuing.')
    }
    if (journal && relayrLaunchPaying(journal.phase)) {
      if (journal.paymentChainId === undefined || !relayrPaymentChains(current.chains).includes(journal.paymentChainId)) {
        throw new Error('The original Relayr payment requires its saved payment chain in the launch network environment.')
      }
      current.paymentChainId = journal.paymentChainId
    } else {
      // Older unfunded sessions may contain a pre-quote preference. Every new
      // payment requires a fresh, explicit choice among the actual quote offers.
      delete current.paymentChainId
      if (journal) {
        delete journal.paymentChainId
        delete journal.paymentDeadline
      }
    }
    const pinnedRequest = (signed: RelayrSignedLaunch) => {
      const request = requestOf(signed, current.plans[signed.chainId])
      launchCallForRecovery({ chainId: signed.chainId as JBChainId, owner: account,
        projectUri: current.projectUri, plan: current.plans[signed.chainId], salt: current.salt },
      { from: request.from, to: request.to, chainId: signed.chainId, input: request.data, value: request.value })
      return request
    }
    for (const signed of journal?.signed ?? []) pinnedRequest(signed)
    for (const signed of journal?.superseded ?? []) pinnedRequest(signed)
    /** A launch's signed request as the SDK classifies it, signed by the launching wallet. */
    const signedLaunchRequest = ({ chainId, nonce, deadline }: RelayrSignedLaunch): RelayrSignedRequest => ({ chainId, signer: account, nonce, deadline })
    /**
     * Ruling R114: what the launch requests not yet done allow, each at a
     * canonical finalized block on its chain. Null when every chain is done.
     * There is no recheck here, so requests that expired unused read as
     * `expired`.
     */
    const outstandingOutcome = async (signed: RelayrSignedLaunch[]) => {
      const outstanding = signed.filter(item => current.statuses[item.chainId]?.phase !== 'done')
      if (!outstanding.length) return null
      const verdict = relayrRequestsVerdict(await relayrRequestStates(relayrChainClient, outstanding.map(signedLaunchRequest)))
      return relayrSessionOutcome(verdict, { nonces: outstanding.map(item => item.nonce) })
    }
    /** Every request a journal published: the signatures it holds and those it replaced. */
    const publishedRequests = (target: LaunchRelayrJournal) => [...target.signed, ...(target.superseded ?? [])]
    /** Marks the journal for cancelling and ends the run: every request it published is dead, and it is not signed again. */
    const abandon = async (target: LaunchRelayrJournal, line: string, cause?: unknown): Promise<never> => {
      target.abandonable = true
      await persist()
      throw new FlowError(line, cause === undefined ? undefined : { cause })
    }
    const originalPaymentExpired = async (): Promise<boolean> => {
      const client = journal?.paymentChainId === undefined ? undefined : relayrChainClient(journal.paymentChainId)
      // Unknown (the chain couldn't be read) is never expired.
      return !!journal?.paymentDeadline && !!client && (await relayrDeadlinePassed(client, journal.paymentDeadline)) === true
    }

    // Another payment may have funded a quote whose own payment reverted: what
    // Relayr ran is reconciled below, never paid again.
    let fundedElsewhere = false
    /** Why the reverted quote's release is unproven, which matters only while a request can still run (ruling R114). */
    let unreleased: unknown = null
    if (journal?.phase === 'payment-reverted' && journal.quote) {
      try {
        const reverted = await revertedRelayrQuote(relayrChainClient, { bundleUuid: journal.quote.bundle_uuid, payments: journal.payments ?? [],
          options: journal.quote.payment_info, destinationChainIds: journal.signed.map(item => item.chainId), account })
        if (reverted.records) journal.records = reverted.records
        fundedElsewhere = reverted.state === 'funded'
        if (reverted.state === 'released') {
          // Ruling R104: nothing can fund the quote any more, so the same signed
          // calls are quoted again below, with a new funding choice. The old
          // quote goes now: a device clock behind the chain must never offer it.
          advanceRelayrLaunch(journal, { type: 'released' })
          delete current.paymentChainId
        }
        await persist()
      } catch (error) {
        unreleased = error
      }
    }
    /**
     * While a published request can still run (ruling R114), when its last one
     * stops. Until then the launch signs again only at the saved nonces.
     */
    let heldUntil: number | null = null
    if (journal?.published && !fundedElsewhere && relayrLaunchUnfunded(journal.phase)) {
      const outcome = await outstandingOutcome(publishedRequests(journal))
      if (outcome?.kind === 'hold') {
        // A dead request may have run while another can, so nothing is signed again until every one is dead.
        throw new Error(relayrHeldMessage(outcome.until))
      } else if (outcome?.kind === 'refresh') {
        heldUntil = outcome.until
      } else if (outcome?.kind === 'discard' && outcome.reason === 'ran') {
        await abandon(journal, LAUNCH_MAY_HAVE_RUN)
      } else if (outcome?.kind === 'reorg-hold') {
        // A reorg left a finalized nonce below a saved one: it holds until the nonce catches up (ruling R114).
        throw new Error(relayrHeldMessage(0))
      } else if (outcome?.kind === 'discard' && !journal.abandonable) {
        await abandon(journal, 'All outstanding launch authorizations expired unused. You can change the setup or retry this launch; any earlier relay payments are not refunded automatically.')
      }
      // Relayr's answer matters only while a request can still run (ruling R114), which holds until when.
      if (outcome && outcome.kind !== 'refresh') unreleased = null
      if (unreleased && heldUntil !== null) throw new Error(relayrHeldMessage(heldUntil), { cause: unreleased })
    }
    if (unreleased) throw unreleased
    if (journal?.abandonable && relayrLaunchUnfunded(journal.phase) && journal.signed.length) {
      const previous = journal
      journal = { account, phase: 'signing', signed: [], records: [],
        published: true, abandonable: true,
        retryNonces: { ...previous.retryNonces, ...Object.fromEntries(previous.signed.map(item => [item.chainId, item.nonce])) },
        superseded: [...(previous.superseded ?? []), ...previous.signed] }
      current.relayr = journal
      await persist()
    }
    const requireQuoteBindings = () => {
      const bindings = journal?.quote?.expectedTransactions
      if (!bindings?.length || bindings.length !== journal!.signed.length ||
          new Set(bindings.map(item => item.txUuid)).size !== bindings.length ||
          new Set(bindings.map(item => item.chain)).size !== bindings.length) {
        throw new Error('The launch quote does not bind each signed destination exactly once.')
      }
      for (const signed of journal!.signed) {
        const binding = bindings.find(item => item.chain === signed.chainId)
        if (!binding || binding.entry.chain !== signed.chainId ||
            !isAddressEqual(binding.entry.target, signed.entry.target) || binding.entry.data !== signed.entry.data ||
            binding.entry.value !== signed.entry.value) throw new Error('The saved launch quote changed its destination calls.')
      }
      return bindings
    }

    /** A reported hash confirms a project only after its bound call, receipt and project ID verify. */
    const observeDestination = async (signed: RelayrSignedLaunch, bindings: ReturnType<typeof requireQuoteBindings>) => {
      const client = publicClient(signed.chainId as JBChainId)
      const binding = bindings.find(item => item.chain === signed.chainId)
      if (!binding || !isAddressEqual(binding.entry.target, signed.entry.target) ||
          binding.entry.data !== signed.entry.data || binding.entry.value !== signed.entry.value) {
        throw new Error('The saved launch quote does not match its signed destination.')
      }
      // A record's chain/request is provider input. Only the quote's bound UUID identifies its destination.
      const matching = journal!.records.filter(record =>
        String(record.tx_uuid ?? '').toLowerCase() === binding.txUuid.toLowerCase())
      if (matching.length > 1) throw new Error('Relayr returned conflicting destination records.')
      const hash = current.statuses[signed.chainId]?.txHash ??
        (matching[0] ? relayrDestinationHash(matching[0]) : null)
      /** Why the destination is not proven, when a hash names one. */
      let unproven: unknown = null
      if (hash) {
        let receipt: TransactionReceipt | undefined
        try {
          receipt = await verifyRelayrDestination(client, { entry: signed.entry, hash })
        } catch (error) {
          unproven = error
        }
        if (receipt) {
          try {
            await verifyCreatedLaunchMultisigs(client, current.plans[signed.chainId], receipt.blockNumber)
            const projectId = projectIdFromReceipt(receipt, signed.chainId as JBChainId)
            if (!projectId) throw new Error('The launch confirmed but its project ID could not be verified.')
            assertRulesetReceiptOrder(signed.chainId, projectId, resolveStages(current.plans[signed.chainId]).length, receipt)
            await status(signed.chainId, { phase: 'done', txHash: hash, projectId })
          } catch (error) {
            return { kind: 'unreadable', hash, message: error instanceof Error ? error.message : 'Destination confirmation is unavailable.' } as const
          }
          return { kind: 'done' } as const
        }
      }
      return { kind: 'unproven', hash, unproven } as const
    }

    const observeRecords = async (records: LaunchRelayrJournal['records']) => {
      journal!.records = records
      await persist()
      // Polling publishes only proven projects. Retry, cancellation and ambiguous funding
      // stay with reconciliation after polling stops.
      if (journal!.phase !== 'executing' && journal!.phase !== 'submitted') return
      // A terminal snapshot goes straight to reconciliation, which verifies every destination.
      const progress = relayrProgress(records, journal!.signed.length)
      if (!progress.pending || progress.failed) return
      const bindings = requireQuoteBindings()
      for (const signed of journal!.signed) {
        if (current.statuses[signed.chainId]?.phase !== 'done') await observeDestination(signed, bindings)
      }
      return journal!.signed.every(signed => current.statuses[signed.chainId]?.phase === 'done')
    }

    /** Receipts are accepted only for the exact signed outer call on its bound chain. */
    const reconcile = async (): Promise<boolean> => {
      const bindings = requireQuoteBindings()
      const original = journal!
      let allDone = true
      let allRemainingRetryable = true
      let allRemainingExpired = true
      /** An outstanding request can still run, or its outcome is unknown. */
      let held = false
      /** An outstanding request is dead and may have run (ruling R114). */
      let ran = false
      for (const signed of original.signed) {
        const request = pinnedRequest(signed)
        const observed = await observeDestination(signed, bindings)
        if (observed.kind === 'done') continue
        if (observed.kind === 'unreadable') {
          held = true
          allDone = false
          allRemainingRetryable = false
          await status(signed.chainId, { phase: 'uncertain', txHash: observed.hash, error: observed.message })
          continue
        }
        const { hash, unproven } = observed
        // Ruling R114: an unproven destination is classified at a canonical
        // finalized block, whatever Relayr reports. An unavailable RPC cannot
        // prove absence of execution, and a nonce that moved means the
        // authorization may have run. A reverted execute leaves the nonce
        // unused, so its old authorization can only compete with a retry of
        // that SAME nonce, never create an additional project after a success.
        const [state] = await relayrRequestStates(relayrChainClient, [{ chainId: signed.chainId, signer: account, nonce: signed.nonce, deadline: request.deadline }])
        const reverted = unproven instanceof RelayrDestinationRevertedError
        const named = hash ? { txHash: hash } : {}
        allDone = false
        if (!state.live && state.unused) {
          await status(signed.chainId, { phase: 'failed', ...named,
            error: reverted ? 'The destination launch reverted.' : 'The unexecuted launch authorization expired.' })
          continue
        }
        if (!state.live && state.mayHaveRun) {
          ran = true
          allRemainingRetryable = false
          await status(signed.chainId, { phase: 'uncertain', ...named, error: LAUNCH_MAY_HAVE_RUN })
          continue
        }
        held = true
        allRemainingExpired = false
        if (reverted && state.live) {
          await status(signed.chainId, { phase: 'failed', ...named, error: 'The destination launch reverted.' })
          continue
        }
        allRemainingRetryable = false
        await status(signed.chainId, { phase: 'uncertain', ...named,
          error: unproven instanceof Error ? unproven.message : 'Waiting for the original destination transaction.' })
      }
      if (allDone) return true
      // Every outstanding request is dead and one may have run: only cancelling ends the launch.
      if (ran && !held) await abandon(original, LAUNCH_MAY_HAVE_RUN)
      if (allRemainingRetryable) {
        current.relayr = resignedRelayrLaunch({
          account,
          abandonable: allRemainingExpired,
          superseded: [...(original.superseded ?? []), ...original.signed]
            .filter(item => current.statuses[item.chainId]?.phase !== 'done'),
          retryNonces: Object.fromEntries(original.signed.filter(item => current.statuses[item.chainId]?.phase !== 'done')
            .map(item => [item.chainId, item.nonce])),
        })
        delete current.paymentChainId
        await persist()
      }
      return false
    }

    if (journal && (relayrLaunchInFlight(journal.phase) || fundedElsewhere)) {
      // A payment that reverted funded nothing: the quote waits on the retry rule.
      // A send with no hash yet stays as it is, since it may still land.
      if (journal.phase === 'submitted' || journal.phase === 'executing') {
        const resumed = journal
        try {
          let reverted = false
          const confirmed = await proveSavedRelayrPayment(relayrChainClient, resumed.payments, account, () => {
            advanceRelayrLaunch(resumed, { type: 'reverted' })
            reverted = true
          }).catch(async (error: unknown) => {
            if (reverted) await persist()
            throw error
          })
          if (confirmed && resumed.phase === 'submitted') {
            advanceRelayrLaunch(resumed, { type: 'executing' })
            await persist()
          }
        } catch (error) {
          if (!(error instanceof RelayrProofError) || error instanceof RelayrPaymentRevertedError) throw error
          // The saved hash is another transaction, which no later resume can change. Once every request of the
          // launch is dead, the launch can be cancelled (ruling R114); before that, the SDK's one check retires it.
          const outcome = await outstandingOutcome(publishedRequests(resumed))
          if (outcome?.kind === 'discard') await abandon(resumed, outcome.reason === 'ran' ? LAUNCH_MAY_HAVE_RUN : LAUNCH_PAYMENT_UNMATCHED, error)
          const checked = await recoverSaved(relayrLaunchPaymentAttempt(current.salt, account, resumed.paymentChainId!, resumed.paymentHash),
            publicClient(resumed.paymentChainId as JBChainId) as unknown as WriteHoldClient, error instanceof Error ? error.message : undefined)
          if (checked.status === 'none' && checked.retired === 'check') await abandon(resumed, LAUNCH_PAYMENT_UNMATCHED, error)
          throw error
        }
      }
      onProgress('Checking the original payment and destination transactions. No new payment will be requested.')
      try {
        const records = await relayrPoll(journal.quote!.bundle_uuid, journal.signed.length, observeRecords, 2_500, 15_000)
        journal.records = records
        await persist()
      } catch { /* Provider failure labels and timeouts still require independent onchain reconciliation. */ }
      if (await reconcile()) return
      if (current.relayr === journal) {
        throw new Error('This launch is still unresolved. Check the original bundle; do not pay or launch again.')
      }
      // A no-hash funding attempt remains ambiguous even when destination signatures expire.
      // Re-running would risk paying twice. Keep the original funding journal for manual resolution.
      if (journal.phase === 'payment-signing') {
        current.relayr = journal
        current.paymentChainId = journal.paymentChainId
        const outcome = await outstandingOutcome(publishedRequests(journal))
        if (outcome?.kind === 'discard' && outcome.reason === 'expired' && await originalPaymentExpired()) journal.abandonable = true
        await persist()
        if (!journal.abandonable) {
          // A payment the wallet may have sent without its hash: the SDK's one check, whose retirement makes it cancellable.
          const checked = await recoverSaved(relayrLaunchPaymentAttempt(current.salt, account, journal.paymentChainId!),
            publicClient(journal.paymentChainId as JBChainId) as unknown as WriteHoldClient,
            'Your wallet may have sent the Relayr payment without returning its hash. Check its activity before another payment.')
          if (checked.status === 'none' && checked.retired === 'check') await abandon(journal, LAUNCH_MAY_HAVE_RUN)
        }
        throw new Error(journal.abandonable
          ? 'The launch authorizations and payment quote expired. You may abandon this launch, but the earlier payment may have been charged; check your wallet. No refund is implied.'
          : 'Your wallet may have sent the Relayr payment without returning its hash. Check its activity before another payment.')
      }
      journal = current.relayr
    }

    journal ??= resignedRelayrLaunch({ account })
    current.relayr = journal
    await persist()
    const remaining = current.chains.filter(chainId => current.statuses[chainId]?.phase !== 'done')
    if (!remaining.length) return

    const verifySigned = async () => {
      requireAccount()
      assertAuthorizationAvailable(remaining)
      for (const signed of journal!.signed) {
        assertLaunchScheduleFresh(current.plans[signed.chainId], undefined, signed.chainId)
        const request = requestOf(signed, current.plans[signed.chainId])
        if (request.deadline > (current.plans[signed.chainId].scheduleValidUntil ?? Infinity)) {
          throw new Error('The launch authorization outlives its reviewed schedule. Recover the original bundle before continuing.')
        }
        const client = publicClient(signed.chainId as JBChainId)
        await checkLaunchMultisigs(client, current.plans[signed.chainId])
        const creationFee = await getProjectCreationFee(client, signed.chainId as JBChainId)
        const expected = buildLaunchRequest({ chainId: signed.chainId as JBChainId, owner: account,
          projectUri: current.projectUri, plan: current.plans[signed.chainId], salt: current.salt, creationFee })
        const data = launchData(expected)
        if (isAddressEqual(request.from, account) && !isAddressEqual(request.to, expected.address)) {
          // Signed for the launcher this site used before: the same plan, so it is signed again for today's.
          let former = false
          try {
            launchCallForRecovery({ chainId: signed.chainId as JBChainId, owner: account, projectUri: current.projectUri, plan: current.plans[signed.chainId], salt: current.salt },
              { from: request.from, to: request.to, chainId: signed.chainId, input: request.data, value: request.value })
            former = true
          } catch { /* not a launch this site sent: refused below */ }
          if (former) {
            pinnedRequest(signed)
            throw new LaunchSignaturesNeedRefresh(`Launches on ${chainName(signed.chainId)} now go through another contract. Review fresh launch authorizations before payment.`)
          }
        }
        if (!isAddressEqual(request.from, account) || !isAddressEqual(request.to, expected.address)) {
          throw new Error('The saved launch authorization no longer matches the reviewed launch. Check the original bundle before continuing.')
        }
        if (request.value !== expected.value) {
          if (expected.value !== creationFee) throw new Error('The launch value no longer matches its creation fee. Check the original bundle before continuing.')
          // Only the fee may change: the signed payload must still reconstruct at its original value.
          pinnedRequest(signed)
          throw new LaunchSignaturesNeedRefresh(`The creation fee changed on ${chainName(signed.chainId)} from ${formatEther(request.value)} ETH to ${formatEther(creationFee)} ETH. Review fresh launch authorizations before payment.`)
        }
        if (request.data.toLowerCase() !== data) {
          throw new Error('The saved launch authorization no longer matches the reviewed launch. Check the original bundle before continuing.')
        }
        const [trusted, valid, code] = await Promise.all([
          client.readContract({ address: expected.address, abi: TRUSTED_FORWARDER_ABI, functionName: 'isTrustedForwarder', args: [forwarderFor(signed.chainId)] }),
          client.readContract({ address: forwarderFor(signed.chainId), abi: erc2771ForwarderAbi, functionName: 'verify', args: [request] }),
          client.getCode({ address: account }),
        ])
        if (request.deadline < Math.floor(Date.now() / 1000) + RELAYR_REQUEST_REFRESH_SECONDS) {
          throw new LaunchSignaturesNeedRefresh('Launch signatures are about to expire. Review fresh authorizations before payment.')
        }
        if (!trusted || !valid || !isRelayrLaunchSignerCode(code)) {
          throw new Error('The wallet, forwarder, or launch authorization changed. Check the original bundle before continuing.')
        }
        // Simulate the exact signed forwarder execution as well as its authorization.
        // This catches stale launch prerequisites and an insufficient signed gas limit
        // before the user funds Relayr. Only native balance is supplied by the override.
        const simulation = await client.call({ account, to: signed.entry.target, data: signed.entry.data, value: request.value,
          gas: request.gas + request.gas / 63n + 100_000n + BigInt(current.plans[signed.chainId].multisigs?.length ?? 0) * 2_000_000n,
          stateOverride: [{ address: account, balance: request.value + 100n * 10n ** 18n }] })
        await verifyLaunchMultisigSimulation(client, current.plans[signed.chainId], simulation.data)
      }
    }

    /** Each launch still to sign, read and estimated before the one review of them all. */
    const unsigned: { chainId: number; call: RelayrCall; nonce: bigint }[] = []
    for (const chainId of remaining) {
      if (journal.signed.some(item => item.chainId === chainId)) continue
      requireAccount()
      assertAuthorizationAvailable(remaining)
      const client = publicClient(chainId as JBChainId)
      const plan = current.plans[chainId]
      assertLaunchScheduleFresh(plan, undefined, chainId)
      assertRelayrScheduleWindow(plan.scheduleValidUntil)
      await checkLaunchMultisigs(client, plan)
      const creationFee = await getProjectCreationFee(client, chainId as JBChainId)
      const request = buildLaunchRequest({ chainId: chainId as JBChainId, owner: account,
        projectUri: current.projectUri, plan: current.plans[chainId], salt: current.salt, creationFee })
      const forwarder = forwarderFor(chainId)
      const [code, forwarderCode, trusted, nonce] = await Promise.all([
        client.getCode({ address: account }), client.getCode({ address: forwarder }),
        client.readContract({ address: request.address, abi: TRUSTED_FORWARDER_ABI, functionName: 'isTrustedForwarder', args: [forwarder] }),
        client.readContract({ address: forwarder, abi: erc2771ForwarderAbi, functionName: 'nonces', args: [account] }),
      ])
      if (!isRelayrLaunchSignerCode(code)) {
        throw new Error(`This wallet uses unsupported contract code on ${chainName(chainId)}. Use a key-controlled wallet for relayed launches.`)
      }
      if (!forwarderCode || forwarderCode === '0x') {
        throw new Error(`The canonical forwarder is unavailable on ${chainName(chainId)}.`)
      }
      if (!trusted) {
        throw new Error(`The launch contract does not trust the canonical forwarder on ${chainName(chainId)}.`)
      }
      if (journal.retryNonces?.[chainId] !== undefined && nonce !== BigInt(journal.retryNonces[chainId])) {
        throw new Error('An earlier launch authorization may have executed. Check its original destination before signing again.')
      }
      const data = launchData(request)
      // Relayr supplies each destination's creation fee. Override ONLY the ordinary signer's
      // native balance for this launch estimate; no destination ETH balance or token approval
      // is needed. No contract storage/code is overridden, so the real launch rules still execute.
      const estimate = await client.estimateGas({ account, to: request.address, data, value: request.value,
        stateOverride: [{ address: account, balance: creationFee + 100n * 10n ** 18n }] })
      unsigned.push({ chainId, nonce, call: { chainId: chainId as JBChainId, target: request.address,
        deadline: plan.scheduleValidUntil,
        data, value: request.value, gas: gasWithHeadroom(estimate + (plan.multisigs?.length ? 200_000n : 0n)), abi: request.abi,
        functionName: request.functionName, args: request.args, label: `Launch on ${chainName(chainId)}` } })
    }
    /** The one review of every launch still to sign, and the Relayr round its fee bound covers. */
    let planned: { plan: ReviewedPlan; round: string; chainId: number } | undefined
    if (unsigned.length) {
      // The round's fee bound is on the wallet's chain, when Relayr takes payment there.
      const payOn = startChainId !== undefined && relayrPaymentChains(current.chains).includes(startChainId) ? startChainId : undefined
      const multisig = unsigned.filter(item => current.plans[item.chainId].multisigs?.length)
      // A Safe bundled with its launch reaches Relayr as another call than the
      // request signed, so its fee is reviewed apart; so is a launch resumed half signed.
      const round = payOn && !multisig.length && !journal.signed.length ? `launch:${current.salt}` : undefined
      const { reviewPlan } = await loadReviewEngine()
      const plan = await reviewPlan({
        account,
        title: unsigned.length === 1 ? 'Review launch' : 'Review launches',
        description: [...new Set(multisig.map(item => launchMultisigReview(current.plans[item.chainId]))), ...new Set(unsigned.map(item => launchScheduleDescription(current.plans[item.chainId])).filter((line): line is string => !!line))].concat(
          'Your signatures authorize these exact launches onchain. Relayr runs them once the network fee is paid.').join('\n\n'),
        context: [
          ...launchWalletContext(current.plans, unsigned.map(({ chainId, call }) => ({ chainId, fee: call.value ?? 0n })), current.projectUri),
          ...unsigned.flatMap(({ chainId }) => current.plans[chainId].multisigs?.length ? launchMultisigRows(chainId, current.plans[chainId]) : []),
        ],
        calls: unsigned.map(({ call }) => ({ chainId: call.chainId, from: account, to: call.target, data: call.data,
          value: call.value ?? 0n, gas: call.gas, ...(round ? { relayrRound: round } : {}),
          label: call.label, abi: call.abi, functionName: call.functionName, args: call.args })),
        ...(round && payOn ? { relayrRounds: { [round]: { paymentChainId: payOn } } } : {}),
      }, await loadReviewedSendDeps())
      if (payOn && round) planned = { plan, round, chainId: payOn }
      for (const { chainId, call, nonce } of unsigned) {
        requireAccount()
        assertAuthorizationAvailable(remaining)
        onProgress(`Sign the launch authorization for ${chainName(chainId)}.`)
        await status(chainId, { phase: 'signing' })
        const entry = await buildForwardedTx(call, account, nonce, undefined, plan, locks)
        const signedRequest = relayrForwardRequest(entry)
        if (!signedRequest) throw new Error('Invalid launch authorization.')
        journal.signed.push({ chainId, entry: bundleLaunchMultisigs(entry, current.plans[chainId]), nonce: nonce.toString(), deadline: signedRequest.deadline })
        await persist()
        await status(chainId, { phase: 'pending' })
      }
    }
    try {
      await verifySigned()
    } catch (error) {
      // Ruling R114: while a published request can still run, the launch signs
      // again only at the saved nonces, never later ones.
      if (heldUntil !== null && !(error instanceof LaunchSignaturesNeedRefresh)) {
        throw new Error(relayrHeldMessage(heldUntil), { cause: error })
      }
      if (error instanceof LaunchSignaturesNeedRefresh) {
        // No payment has been attempted here. Old and new authorizations retain the SAME
        // per-chain nonce, so the forwarder runs at most one of them per chain (ruling R114).
        const retryNonces = { ...journal.retryNonces }
        for (const signed of journal.signed) {
          const nonce = await publicClient(signed.chainId as JBChainId).readContract({
            address: forwarderFor(signed.chainId), abi: erc2771ForwarderAbi, functionName: 'nonces', args: [account],
          })
          if (nonce !== BigInt(signed.nonce)) throw new Error('An earlier launch authorization may have executed. Check its original bundle.')
          retryNonces[signed.chainId] = signed.nonce
        }
        current.relayr = resignedRelayrLaunch({ account, retryNonces,
          ...(journal.published ? { superseded: [...(journal.superseded ?? []), ...journal.signed] } : {}) })
        await persist()
      }
      throw error
    }
    const requestQuote = async () => {
      assertAuthorizationAvailable(remaining)
      advanceRelayrLaunch(journal!, { type: 'quoting' })
      delete current.paymentChainId
      await persist() // exact signed entries are durable BEFORE publishing them to Relayr
      onProgress('Getting payment options for all selected chains.')
      advanceRelayrLaunch(journal!, { type: 'quoted', quote: await relayrPostBundle(journal!.signed.map(item => item.entry)) })
      await persist()
    }
    const destinations = journal.signed.map(item => item.chainId)
    let payment: RelayrPayment | undefined
    if (journal.phase === 'payment-reverted') {
      // A quote that was paid before is paid again with exactly the option it
      // used, and only when the SDK's retry rule clears it.
      requireQuoteBindings()
      payment = relayrRetryOption(journal.payments, journal.quote?.payment_info)
    } else {
      if (!journal.quote) await requestQuote()
      requireQuoteBindings()
      let payments = relayrPaymentOptions(journal.quote!, destinations)
      if (!payments.length) {
        // An unfunded quote can be refreshed using exactly the same signed calls.
        // Its returned funding options must be explicitly reviewed again.
        await requestQuote()
        requireQuoteBindings()
        payments = relayrPaymentOptions(journal.quote!, destinations)
      }
      if (!payments.length) throw new Error('Relayr returned no usable payment options for this launch. Retry to request a new quote; nothing was paid.')
      const plannedChain = planned && payments.some(option => option.chain === planned!.chainId) ? planned.chainId : undefined
      if (plannedChain === undefined) onProgress('Choose where to pay for the launch.')
      const selectedChainId = plannedChain ?? await requireFundingChainSelection(payments.map(option => ({ chainId: option.chain, label: relayrPaymentLabel(option) })), startChainId)
      payment = payments.find(option => option.chain === selectedChainId)
      if (!payment) throw new Error('The selected funding chain is not available in this quote. No payment was sent.')
    }
    const paymentChainId = payment.chain
    requireAccount()
    requireQuoteBindings()
    // The chooser has no time limit. An expired offer must never reach the
    // wallet; retry refreshes it and asks for another explicit funding choice.
    const details = relayrPaymentDetails(payment, { bundleUuid: journal.quote!.bundle_uuid, destinationChainIds: destinations })
    if (details.chainId !== paymentChainId) {
      throw new Error('The launch funding option changed. Review the quote again.')
    }
    advanceRelayrLaunch(journal, { type: 'chosen', paymentChainId, paymentDeadline: details.deadline.toString() })
    current.paymentChainId = paymentChainId
    await persist()
    onProgress(`Approve one payment on ${chainName(paymentChainId)} to launch on every selected chain.`)
    /** The wallet holds the payment and has returned no hash for it. */
    let sending = false
    try {
      ;({ hash: journal.paymentHash } = await relayrPay({
        payment, account, bundleUuid: journal.quote!.bundle_uuid, destinationChainIds: destinations,
        sent: journal.payments ?? [],
        ...(planned && !journal.payments?.length ? { planned: { plan: planned.plan, round: planned.round, quote: journal.quote! } } : {}),
        reverify: verifySigned,
        locks,
        onSending: async () => {
          advanceRelayrLaunch(journal!, { type: 'sending' })
          await persist() // reload during the wallet prompt cannot silently pay again
          sending = true
          onProgress(`Waiting for your wallet to return the payment transaction on ${chainName(paymentChainId)}.`)
        },
        // Nothing was sent after the marker was saved: the quote is unpaid again, or stays on its retry rule.
        onUnsent: async () => {
          if (!sending) return
          const outcome = journal!.payments?.length ? 'reverted' : 'unpaid'
          if (outcome === 'unpaid') delete current.paymentChainId
          advanceRelayrLaunch(journal!, { type: 'unsent', outcome })
          await persist()
        },
        onSent: async payments => {
          sending = false
          advanceRelayrLaunch(journal!, { type: 'sent', payments })
          await persist()
          onProgress(`Payment submitted on ${chainName(paymentChainId)}. Confirming onchain…`)
        },
        onConfirming: onProgress,
      }))
    } catch (error) {
      // A payment that reverted onchain; one nothing sent is `onUnsent`'s.
      if (error instanceof RelayrPaymentRevertedError && advanceRelayrLaunch(journal, { type: 'unsent', outcome: 'reverted' })) await persist()
      throw error
    }
    advanceRelayrLaunch(journal, { type: 'executing' })
    await persist()
    onProgress('Payment confirmed. Checking each destination launch onchain.')
    try {
      journal.records = await relayrPoll(journal.quote!.bundle_uuid, journal.signed.length, observeRecords)
    } catch { /* Reconcile exact receipts even when the provider calls the bundle failed. */ }
    await persist()
    if (!(await reconcile())) {
      throw new Error('Some destination launches are unfinished. Resume this launch to check them; confirmed projects are kept.')
    }
  }
}
