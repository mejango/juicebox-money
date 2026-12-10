'use client'

import { isAddressEqual, type Address, type Hex } from 'viem'
import { writeIntentKey, type ReviewedPlan, type SavedAttempt, type WriteHoldClient } from '@bananapus/nana-sdk-core/review'
import { recoverSaved, strictRetirable } from '@/lib/write-holds'
import { fence, type TabLocks } from '@/lib/tab-locks'
import { RelayrPaymentSubmittedError, RelayrQuoteTimeoutError, relayrChainClient, relayrPay, chooseRelayrPayment, relayrPoll, relayrPostBundle, type RelayrProgress } from '@/lib/relayr'
import { proveSavedRelayrPayment, relayrProgress, relayrDeadlinePassed, relayrQuotedOptions, RelayrPaymentRevertedError, relayrPaymentOptions, relayrRetryOption, requireRelayrBundleUnpaid, revertedRelayrQuote, type RelayrEntry, type RelayrPayment, type RelayrQuote, type RelayrSentPayment, type RelayrTransactionRecord } from '@bananapus/nana-sdk-core/review/relayr'

/** A raw Relayr session's phases, in order; `payment-reverted` follows `payment-sending` when its payment canonically reverted. */
const RAW_RELAYR_PHASES = ['reviewed', 'publishing', 'quoted', 'payment-sending', 'payment-reverted', 'executing', 'complete'] as const

export type RawRelayrPhase = typeof RAW_RELAYR_PHASES[number]

/** A saved phase this code reads. */
export function isRawRelayrPhase(value: unknown): value is RawRelayrPhase {
  return (RAW_RELAYR_PHASES as readonly unknown[]).includes(value)
}

export type RawRelayrState = {
  account: Address
  phase: RawRelayrPhase
  quote?: RelayrQuote
  payments?: RelayrSentPayment[]
  paymentHash?: Hex
  paymentChainId?: number
  /** The locally submitted fee whose receipt was authenticated, independent of destination reports. */
  feeReceipt?: { hash: Hex; status: 'confirmed' | 'reverted' }
  records: RelayrTransactionRecord[]
}

/** The funding transaction is separate from any reported or verified destination transaction. */
export function rawRelayrFunding(session: RawRelayrState) {
  const hash = session.paymentHash
  const chain = session.paymentChainId
  if (!hash || !/^0x[0-9a-f]{64}$/iu.test(hash) || !chain || !Number.isSafeInteger(chain) || chain < 1) return null
  const last = session.payments?.at(-1)
  if (last && (last.hash.toLowerCase() !== hash.toLowerCase() || last.chainId !== chain)) return null
  const receipt = session.feeReceipt
  const paymentStatus = session.phase === 'payment-reverted' ? 'reverted' as const :
    receipt?.hash === hash && (receipt.status === 'confirmed' || receipt.status === 'reverted') ? receipt.status : 'submitted' as const
  return { paymentStatus, paymentHash: hash, paymentChainId: chain }
}

/** Unsigned routing calls wait this long for a quote; a 14-call batch took about 154 s. */
const RAW_QUOTE_TIMEOUT_MS = 300_000

/** No quote was obtained for calls that carry no signature: nothing is reserved, so the user may start over. */
export class RawQuoteNotObtainedError extends Error {
  readonly name = 'RawQuoteNotObtainedError'
}

export function assertRawQuoteBindings(quote: RelayrQuote, entries: RelayrEntry[], changedCallMessage = 'The original quote changed a reviewed call.'): void {
  const bindings = quote.expectedTransactions
  if (!bindings || bindings.length !== entries.length || new Set(bindings.map(item => item.txUuid.toLowerCase())).size !== bindings.length) {
    throw new Error('The original quote has no complete transaction bindings. Keep it pending.')
  }
  bindings.forEach((binding, index) => {
    const expected = entries[index]
    if (binding.chain !== expected.chain || binding.entry.chain !== expected.chain ||
        !isAddressEqual(binding.entry.target, expected.target) || binding.entry.data.toLowerCase() !== expected.data.toLowerCase() ||
        BigInt(binding.entry.value) !== 0n || (binding.entry.virtual_nonce ?? 0) !== (expected.virtual_nonce ?? 0)) {
      throw new Error(changedCallMessage)
    }
  })
}

/** A read-only proof that an unfunded raw quote can no longer accept payment. */
export async function isExpiredUnfundedRawQuote(session: RawRelayrState, chains: number[]): Promise<boolean> {
  if (!session.quote || session.phase !== 'quoted' || session.payments?.length || session.paymentHash ||
      session.paymentChainId !== undefined || relayrPaymentOptions(session.quote, chains).length) return false
  const options = relayrQuotedOptions(session.quote, chains)
  if (!options.length) return false
  for (const { option, details } of options) {
    const client = relayrChainClient(option.chain)
    if (!client || !await relayrDeadlinePassed(client, details.deadline)) return false
  }
  await requireRelayrBundleUnpaid(session.quote.bundle_uuid)
  return true
}

/**
 * A quote's funding payment the app can't authenticate (a wallet that returned
 * no hash, or a saved payment its proof can't confirm), as the SDK's
 * saved-attempt recovery reads it: the one check. `stillSaved` is the owner's
 * strict journal re-read before it retires.
 */
function rawFundingAttempt(session: RawRelayrState, stillSaved: () => boolean): SavedAttempt<never> {
  const attempt: SavedAttempt<never> = {
    chainId: session.paymentChainId ?? session.payments?.at(-1)?.chainId ?? 1,
    account: session.account,
    namespaces: [writeIntentKey('relayr-funding', { bundle: session.quote?.bundle_uuid ?? '' })],
    saved: { started: true, ...(session.paymentHash ? { hash: session.paymentHash } : {}) },
    // The app's own proof of this payment already failed: nothing here can show it.
    authenticate: async () => ({ result: 'unknown' }),
    confirmRetirable: strictRetirable(() => attempt, stillSaved),
  }
  return attempt
}

/** Shared raw-call funding lifecycle. Owners durably save every transition before external writes. */
export async function runRawRelayrLifecycle<S extends RawRelayrState>({ session, entries, saveState: save, assertAccount, reverify, preferredPaymentChainId, planned, changedCallMessage, lostQuoteMessage, releasable = false, signal, onQuoted, onProgress, checked, locks }: {
  session: S
  entries: RelayrEntry[]
  saveState: (session: S, beforeWrite?: boolean) => void | Promise<void>
  assertAccount: () => void
  reverify: () => Promise<void>
  changedCallMessage?: string
  lostQuoteMessage?: string
  preferredPaymentChainId?: number
  /**
   * The plan that reviewed these calls as one Relayr round, with its fee bound
   * on `chainId`: the first payment is made there with no prompt within it.
   */
  planned?: { plan: ReviewedPlan; round: string; chainId: number }
  /**
   * Retryable routing calls: the quote may take minutes and be cancelled, and a
   * quote that never arrived is released. Other owners keep the 45 s hold.
   */
  releasable?: boolean
  /** Stops a releasable quote request; once the quote is saved, cancelling does nothing. */
  signal?: AbortSignal
  /** The quote is saved and the next step is the fee payment. */
  onQuoted?: () => void
  onProgress?: (event: RelayrProgress) => void
  /**
   * A funding payment that can't be authenticated gets the SDK's one check
   * (rawFundingAttempt) instead of a dead end; `retired` is the owner's end of
   * the attempt once the user checked it.
   */
  checked?: { stillSaved: () => boolean; retired: () => Promise<never> }
  /** The locks the lifecycle runs under: every save and the payment check them. */
  locks: TabLocks
}): Promise<unknown> {
  const persist = (beforeWrite = false) => fence(locks, save)(session, beforeWrite)
  /** An unauthenticated payment: the SDK's check, or, once the user checked it, the owner's end of the attempt. */
  const check = async (line: string): Promise<never> => {
    if (checked) {
      const client = relayrChainClient(rawFundingAttempt(session, checked.stillSaved).chainId) as unknown as WriteHoldClient
      const recovered = await recoverSaved(rawFundingAttempt(session, checked.stillSaved), client, line)
      if (recovered.status === 'none' && recovered.retired === 'check') await checked.retired()
    }
    throw new Error(line)
  }
      const requestQuote = async () => {
        await reverify()
        assertAccount()
        onProgress?.({ phase: 'quoting' })
        session.phase = 'publishing'
        delete session.quote
        await persist(true)
        try { session.quote = await relayrPostBundle(entries, releasable ? { timeoutMs: RAW_QUOTE_TIMEOUT_MS, signal } : {}) }
        catch (error) {
          if (!releasable) throw error
          // The calls are unsigned, so a quote that never arrived reserves nothing.
          session.phase = 'reviewed'
          try { await persist() } catch { /* a bundle still saved as publishing is released by the same proof */ }
          throw new RawQuoteNotObtainedError(signal?.aborted ? 'Cancelled. Nothing was paid.'
            : error instanceof RelayrQuoteTimeoutError ? 'The fee quote took too long. Nothing was paid. Try again.'
            : error instanceof Error ? error.message : 'The fee quote could not be requested. Nothing was paid.', { cause: error })
        }
        assertRawQuoteBindings(session.quote!, entries, changedCallMessage)
        session.phase = 'quoted'
        await persist()
      }
      if (session.phase === 'reviewed') await requestQuote()
      const chains = [...new Set(entries.map(entry => entry.chain))]
      // Another payment may have funded a quote whose own payment reverted:
      // what Relayr ran is proven below, never paid again.
      let fundedElsewhere = false
      if (session.phase === 'payment-reverted' && session.quote) {
        if (session.paymentHash) session.feeReceipt = { hash: session.paymentHash, status: 'reverted' }
        const reverted = await revertedRelayrQuote(relayrChainClient, { bundleUuid: session.quote.bundle_uuid, payments: session.payments ?? [],
          options: session.quote.payment_info, destinationChainIds: chains, account: session.account })
        if (reverted.records) {
          session.records = reverted.records
          await persist()
        }
        fundedElsewhere = reverted.state === 'funded'
        if (reverted.state === 'released') {
          // Ruling R104: nothing can fund the quote any more, so the same raw
          // calls are quoted again, with a new funding choice.
          delete session.payments
          delete session.paymentHash
          delete session.paymentChainId
          delete session.feeReceipt
          await requestQuote()
        }
      }
      if (await isExpiredUnfundedRawQuote(session, chains)) {
        // Every authenticated payment deadline is past at a canonical finalized
        // block, and Relayr confirms the quote unpaid with every call pending.
        // Only that proof permits quoting these raw calls again.
        await requestQuote()
      }
      const quote = session.quote
      if (!quote) throw new Error(lostQuoteMessage ?? 'The original quote response is unavailable. Keep this attempt pending; requesting another bundle could execute duplicate calls.')
      assertRawQuoteBindings(session.quote!, entries, changedCallMessage)
      // Cancelling after the quote was saved keeps it saved; only the payment is skipped.
      if (releasable && signal?.aborted) throw new Error('Cancelled before the fee payment. Nothing was paid.')
      onQuoted?.()
      let paidNow = false
      if ((session.phase === 'quoted' || session.phase === 'payment-reverted') && !fundedElsewhere) {
        onProgress?.({ phase: 'choosing' })
        let payment: RelayrPayment | undefined
        if (session.phase === 'payment-reverted') {
          // A quote that was paid before is paid again with exactly the option it
          // used, and only when the SDK's retry rule clears it.
          payment = relayrRetryOption(session.payments, quote.payment_info)
        } else {
          const payments = relayrPaymentOptions(quote, chains)
          if (!payments.length) throw new Error('No fee payment option is available in the destinations’ network family.')
          payment = await chooseRelayrPayment(payments, planned?.chainId ?? preferredPaymentChainId)
        }
        const chosen = payment
        /** The wallet holds the payment and has returned no hash for it. */
        let sending = false
        const recheck = async () => {
          assertAccount()
          await reverify()
        }
        try {
          const { hash } = await relayrPay({
            payment: chosen, account: session.account, bundleUuid: quote.bundle_uuid,
            destinationChainIds: chains, sent: session.payments ?? [], reverify: recheck,
            ...(session.phase === 'quoted' && planned?.chainId === chosen.chain ? { planned: { plan: planned.plan, round: planned.round, quote } } : {}),
            locks,
            onSending: async () => {
              session.phase = 'payment-sending'
              session.paymentChainId = chosen.chain
              // The wallet's payment has no hash yet, even when an earlier one reverted.
              delete session.paymentHash
              delete session.feeReceipt
              await persist(true)
              sending = true
              onProgress?.({ phase: 'paying', payment: chosen })
            },
            // Nothing was sent after the marker was saved: the quote is unpaid again, or stays on its retry rule.
            onUnsent: async () => {
              if (!sending) return
              session.phase = session.payments?.length ? 'payment-reverted' : 'quoted'
              await persist()
            },
            onSent: async payments => {
              sending = false
              session.payments = payments
              session.paymentHash = payments[payments.length - 1].hash
              session.phase = 'executing'
              await persist()
              onProgress?.({ phase: 'payment-submitted', payment: chosen, paymentHash: session.paymentHash, bundleUuid: quote.bundle_uuid })
            },
          })
          session.paymentHash = hash
          session.feeReceipt = { hash, status: 'confirmed' }
          session.phase = 'executing'
          await persist()
          paidNow = true
          onProgress?.({ phase: 'payment-confirmed', payment: chosen, paymentHash: hash, bundleUuid: quote.bundle_uuid })
        } catch (error) {
          // A payment that reverted onchain; one nothing sent is `onUnsent`'s.
          if (error instanceof RelayrPaymentRevertedError) {
            session.phase = 'payment-reverted'
            if (session.paymentHash) session.feeReceipt = { hash: session.paymentHash, status: 'reverted' }
            await persist()
          }
          const latest = session.payments?.at(-1)
          if (!(error instanceof RelayrPaymentSubmittedError) || session.phase !== 'executing' ||
              !latest || latest.hash.toLowerCase() !== error.hash.toLowerCase() || latest.chainId !== error.chainId ||
              session.paymentHash?.toLowerCase() !== error.hash.toLowerCase()) throw error
          // Only a durably saved submission continues into read-only reconciliation.
          await persist(true)
        }
      }
      if (session.phase === 'payment-sending') await check('The wallet funding result is uncertain. Keep the saved bundle pending; do not pay again.')
      if (!paidNow && session.phase === 'executing') {
        // A payment that reverted funded nothing: the quote waits on the retry rule.
        // A send with no hash yet stays as it is, since it may still land.
        const confirmed = await proveSavedRelayrPayment(relayrChainClient, session.payments, session.account, () => {
          session.phase = 'payment-reverted'
          if (session.paymentHash) session.feeReceipt = { hash: session.paymentHash, status: 'reverted' }
        }).catch(async (error: unknown) => {
          if (session.phase === 'payment-reverted') {
            await persist()
            throw error
          }
          return check(error instanceof Error ? error.message : 'The fee payment cannot be confirmed yet. Do not pay again.')
        })
        if (!confirmed) await check('The fee payment cannot be confirmed yet. Do not pay again.')
        const latest = session.payments?.at(-1)
        if (latest && session.paymentHash === latest.hash && session.paymentChainId === latest.chainId) {
          session.feeReceipt = { hash: latest.hash, status: 'confirmed' }
          await persist()
        }
      }
      const executing = (records: RelayrTransactionRecord[]) => {
        const counts = relayrProgress(records, entries.length)
        const fee = rawRelayrFunding(session)
        onProgress?.({ phase: 'executing', done: counts.confirmed, total: counts.total, records,
          bundleUuid: quote.bundle_uuid, paymentHash: fee?.paymentHash ?? null,
          paymentChainId: fee?.paymentChainId ?? null, paymentStatus: fee?.paymentStatus,
          receiptConfirmed: fee?.paymentStatus === 'confirmed', signedCount: 0 })
      }
      executing(session.records)
      let pollError: unknown
      try {
        await relayrPoll(quote.bundle_uuid, entries.length, async records => {
          session.records = records
          await persist()
          executing(records)
        }, 2_500, 60_000)
      } catch (error) { pollError = error }
  return pollError
}
