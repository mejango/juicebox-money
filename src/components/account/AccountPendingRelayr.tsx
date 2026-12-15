'use client'

import { transactionMessage } from '@/lib/transaction-message'
import { useCallback, useEffect, useState } from 'react'
import { ChainIcon } from '@/components/ChainIcon'
import { RelayrDiscard } from '@/components/RelayrDiscard'
import { RelayrPaymentProgress } from '@/components/ui/RelayrPaymentProgress'
import { useWallet } from '@/hooks/useWallet'
import {
  relayrDestinationHash,
  relayrPaidQuoteOpen,
  relayrProgress,
  relayrRecordChain,
  relayrStateIsFailed,
  relayrStateIsSuccess,
  type RelayrTransactionRecord,
} from '@bananapus/nana-sdk-core/review/relayr'
import {
  RelayrDiscardError,
  fetchRelayrBundlesByAccount,
  relayrQuoteReleased,
  relayrSessionExpired,
  relayrSessionExpiresAt,
  resumeRelayrSession,
  type RelayrPendingSession,
} from '@/lib/relayr'
import { chainName } from '@/lib/urn'
import { formatDate } from '@/lib/format'
import { explorerTxUrl } from '@/lib/chainDisplay'

type LegState = 'confirmed' | 'failed' | 'pending'

function legStateOf(record: RelayrTransactionRecord | undefined): LegState {
  if (relayrStateIsSuccess(record?.status?.state)) return 'confirmed'
  if (relayrStateIsFailed(record?.status?.state)) return 'failed'
  return 'pending'
}

function requiresProjectSafeProof(
  scope: string,
  session: RelayrPendingSession,
): boolean {
  return (
    scope.startsWith('safe-queue:') ||
    scope.startsWith('project-batch:') ||
    !!session.expectedEntries ||
    !!session.expectedSafeExecutions
  )
}

/** Pair each selected chain with its (first unclaimed) bundle record. */
export function sessionLegs(
  session: RelayrPendingSession,
): { chainId: number; record: RelayrTransactionRecord | undefined }[] {
  const unclaimed = [...session.records]
  return session.chainIds.map(chainId => {
    const index = unclaimed.findIndex(
      record => relayrRecordChain(record) === chainId,
    )
    const record = index === -1 ? undefined : unclaimed.splice(index, 1)[0]
    return { chainId, record }
  })
}

const LEG_STYLE: Record<LegState, string> = {
  confirmed: 'border-bluebs-500 text-bluebs-600',
  failed: 'border-crush-500 text-crush-600',
  pending: 'border-smoke-300 text-smoke-600',
}

/**
 * The account's saved cross-chain bundles that are still (or last known to
 * be) in flight, with per-chain leg states and a resume path. Only rendered
 * for the connected wallet's own account — the sessions live in this
 * device's localStorage.
 */
export function AccountPendingRelayr({ address }: { address: string }) {
  const { address: connected } = useWallet()
  const isSelf =
    !!connected && connected.toLowerCase() === address.toLowerCase()
  const [bundles, setBundles] = useState<
    { scope: string; session: RelayrPendingSession }[]
  >([])
  const [busyScope, setBusyScope] = useState<string | null>(null)
  const [notices, setNotices] = useState<Record<string, string>>({})

  const refresh = useCallback(async () => {
    const saved = isSelf ? await fetchRelayrBundlesByAccount(address) : []
    setBundles(saved.filter(({ session }) =>
      session.safeLifecycle?.state !== 'complete' && session.safeLifecycle?.state !== 'released',
    ))
  }, [address, isSelf])

  useEffect(() => {
    void refresh()
  }, [refresh])

  if (!isSelf || bundles.length === 0) return null

  const resume = async (scope: string) => {
    if (!connected) return
    setBusyScope(scope)
    setNotices(previous => ({ ...previous, [scope]: 'Resuming…' }))
    try {
      await resumeRelayrSession({ scope, account: connected })
      setNotices(previous => ({
        ...previous,
        [scope]: 'Completed on every chain.',
      }))
    } catch (error) {
      // A session that can only be discarded shows its own line, once, in place of the error that says the same.
      setNotices(previous => ({
        ...previous,
        [scope]:
          error instanceof RelayrDiscardError ? '' :
          error instanceof Error ? error.message : 'Could not resume.',
      }))
    } finally {
      setBusyScope(null)
      void refresh()
    }
  }

  return (
    <div className="mb-4 space-y-3">
      {bundles.map(({ scope, session }) => {
        const projectSafeProof = requiresProjectSafeProof(scope, session)
        // A check classifies the session (ruling R114): a paid bundle that ran
        // completes, and one whose requests are all dead can be discarded.
        const check = projectSafeProof ? null : (
          <button
            onClick={() => resume(scope)}
            disabled={busyScope !== null}
            className="btn-secondary min-h-[36px] px-4 text-sm"
          >
            {busyScope === scope ? 'Checking…' : 'Check original bundle'}
          </button>
        )
        const notice = notices[scope] ? (
          <p className="mt-2 text-xs text-smoke-600">{transactionMessage(notices[scope])}</p>
        ) : null
        if (session.discardable) {
          return (
            <div key={scope} className="card space-y-2 p-4">
              <RelayrDiscard scope={scope} reason={session.discardable} paymentUnmatched={session.paymentUnmatched} onDiscarded={refresh} />
              {check}
              {notice}
            </div>
          )
        }
        if (relayrQuoteReleased(session)) {
          return (
            <div key={scope} className="card space-y-2 p-4">
              <p className="text-sm text-smoke-700">
                This unpaid quote expired. Nothing was paid; review the action again for a new quote.
              </p>
              {check}
              {notice}
            </div>
          )
        }
        const progress = relayrProgress(session.records, session.expectedCount)
        return (
          <div key={scope} className="card border-bluebs-500/40 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-sm font-medium text-ink">
                Cross-chain action in flight
                <span className="ml-2 text-xs font-normal text-smoke-500">
                  {formatDate(Math.floor(session.createdAt / 1000))},{' '}
                  {`${progress.confirmed}/${progress.total} reported; onchain proof pending`}
                </span>
              </div>
              {projectSafeProof ? (
                <span className="text-xs text-smoke-600">
                  {scope.startsWith('project-batch:')
                    ? 'Resume this bundle from the original project action to verify and save every completed call.'
                    : <>Verify this bundle from the relevant project&apos;s Owner/Operator tab.</>}
                </span>
              ) : check}
            </div>
            {session.paymentStatus === 'reverted' ? (
              <p className="mt-2 text-xs text-smoke-600">
                {relayrPaidQuoteOpen(session.payments)
                  ? 'The payment reverted onchain. Pay again from the original action.'
                  : projectSafeProof
                    ? 'The payment reverted and its quote expired. Resume it from the original project action to release it.'
                    : 'The payment reverted and its quote expired. Check the original bundle to release it.'}
              </p>
            ) : null}
            {relayrSessionExpired(session) && !projectSafeProof ? (
              <p className="mt-2 text-xs text-smoke-600">
                Authorization deadline passed{' '}
                {formatDate(Math.floor(relayrSessionExpiresAt(session) / 1000))}.
                Check the original receipts to establish what executed.
              </p>
            ) : null}
            <div className="mt-3 flex flex-wrap gap-2">
              {sessionLegs(session).map(({ chainId, record }, index) => {
                const reportedState = legStateOf(record)
                const state =
                  reportedState === 'confirmed'
                    ? 'pending'
                    : reportedState
                const hash = record ? relayrDestinationHash(record) : null
                const txUrl = hash ? explorerTxUrl(chainId, hash) : null
                const leg = (
                  <span
                    className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs ${LEG_STYLE[state]}`}
                  >
                    <ChainIcon chainId={chainId} size={14} />
                    {chainName(chainId)}:{' '}
                    {reportedState === 'confirmed'
                      ? 'Reported; verification pending'
                      : state}
                  </span>
                )
                return txUrl ? (
                  <a
                    key={`${chainId}-${index}`}
                    href={txUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="transition-opacity hover:opacity-70"
                  >
                    {leg}
                  </a>
                ) : (
                  <span key={`${chainId}-${index}`}>{leg}</span>
                )
              })}
            </div>
            {session.paymentHash && !session.paymentUnmatched ? <RelayrPaymentProgress
              paymentHash={session.paymentHash}
              paymentChainId={session.paymentChainId}
              paymentStatus={session.paymentStatus}
              stopped={busyScope !== scope}
            /> : null}
            {notice}
          </div>
        )
      })}
    </div>
  )
}
