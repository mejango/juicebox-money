'use client'

import { useRef, useState } from 'react'
import { useUnmountSignal } from '@/hooks/useUnmountSignal'
import { RELAYR_SIGNING_INTRO } from '@/lib/tx-lines'
import { RelayrPaymentProgress } from '@/components/ui/RelayrPaymentProgress'
import { projectBatchFees, runProjectBatch, type ProjectBatch } from '@/lib/project-batch'
import type { RelayrStepProgress } from '@/lib/relayr'
import { explorerTxUrl } from '@/lib/chainDisplay'
import { chainName } from '@/lib/urn'
import { CheckIcon } from '@/components/ui/CheckIcon'

/** One user run owns its live signing and payment events. Saved batches render their own evidence after a wait ends. */
export function useProjectBatchRun() {
  const [progress, setProgress] = useState<RelayrStepProgress>()
  const [receiptPending, setReceiptPending] = useState(false)
  const [relayed, setRelayed] = useState(0)
  const flowSignal = useUnmountSignal()
  const [finished, setFinished] = useState<ProjectBatch>()
  const activeRun = useRef(0)
  const run = async (args: Omit<Parameters<typeof runProjectBatch>[0], 'signal'> & { signal?: AbortSignal }) => {
    const signal = args.signal ? AbortSignal.any([flowSignal(), args.signal]) : flowSignal()
    const generation = ++activeRun.current
    setProgress(undefined)
    setRelayed(0)
    setFinished(undefined)
    setReceiptPending(false)
    try {
      const result = await runProjectBatch({
        ...args, signal,
        onReceiptPending: pending => { if (activeRun.current === generation) setReceiptPending(pending) },
        onRelayrProgress: event => { if (activeRun.current === generation) setProgress(event) },
        onRelayPlanned: count => { if (activeRun.current === generation) setRelayed(count) },
      })
      if (activeRun.current === generation && result.status === 'complete') setFinished(result)
      return result
    } finally {
      if (activeRun.current === generation) {
        setProgress(undefined)
        setRelayed(0)
        setReceiptPending(false)
      }
    }
  }
  const txProgress = { receiptPending, relayrProgress: progress,
    stepsIntro: progress && !progress.callIndexes.length ? 'One network payment covers the relayed actions.'
      : !progress && relayed > 1 ? RELAYR_SIGNING_INTRO : undefined }
  return { run, progress, finished, txProgress }
}

export function ProjectBatchTransactions({ batch, active = false }: { batch?: ProjectBatch | null; active?: boolean }) {
  if (!batch) return null
  const relayed = batch.relayrRounds?.length || batch.relayrPublished?.length || batch.relayrCallIds
  if (!relayed && !batch.submissions) return null
  const executions = batch.calls.flatMap(call => {
    const submission = batch.submissions?.[call.id]
    const hash = batch.relayrExecutions?.[call.id] ?? (submission?.kind === 'direct' ? submission.hash : undefined)
    const url = hash && /^0x[0-9a-f]{64}$/iu.test(hash) && batch.completedIds.includes(call.id) && explorerTxUrl(call.chainId, hash)
    return url ? [{ call, url }] : []
  })
  // Each chain once, with its calls beneath: a chain's relayed calls share one transaction.
  const chains = [...new Set(executions.map(({ call }) => call.chainId))].map(chainId => {
    const calls = executions.filter(({ call }) => call.chainId === chainId)
    const urls = [...new Set(calls.map(({ url }) => url))]
    return { chainId, calls, url: urls.length === 1 ? urls[0] : null }
  })
  const link = (url: string, label: string) => <a href={url} target="_blank" rel="noreferrer" aria-label={label} className="shrink-0 text-xs underline">View transaction</a>
  const fees = (relayed ? projectBatchFees(batch) : []).flatMap(({ round, ...fee }) => {
    const url = explorerTxUrl(fee.paymentChainId, fee.paymentHash)
    const calls = batch.relayrCallIds?.[round] ?? batch.rounds[round]
    const finished = batch.status === 'complete' || calls.every(id => batch.completedIds.includes(id))
    if (active && !finished) return []
    return [finished && url
      ? <li key={`fee-${round}`} className="flex items-baseline justify-between gap-3 text-sm">
          <span className="font-medium text-ink">{fee.paymentStatus === 'reverted' ? 'Reverted network payment' : 'Network payment'} on {chainName(fee.paymentChainId)}</span>
          {link(url, `View network payment on ${chainName(fee.paymentChainId)}`)}
        </li>
      : <li key={`fee-${round}`}><RelayrPaymentProgress {...fee} stopped /></li>]
  })
  if (!fees.length && !chains.length) return null
  return (
    <ol className="space-y-3 rounded-xl border border-smoke-200 bg-white p-3">
      {fees}
      {chains.map(({ chainId, calls, url }) => (
        <li key={chainId} className="text-sm">
          <span className="flex items-baseline justify-between gap-3">
            <span className="font-medium text-ink">{chainName(chainId)}</span>
            {url ? link(url, `View transaction on ${chainName(chainId)}`) : null}
          </span>
          <ol className="mt-1.5 space-y-1.5 border-l border-smoke-200 pl-3">
            {calls.map(({ call, url: callUrl }) => (
              <li key={call.id} className="flex items-start justify-between gap-3 text-smoke-700">
                <span className="flex min-w-0 items-start gap-2">
                  <CheckIcon className="h-5 w-5 shrink-0 text-melon-700" />
                  <span>{call.label?.replace(` on ${chainName(chainId)}`, '') ?? 'Transaction'}</span>
                </span>
                {url ? null : link(callUrl, `View ${call.label ?? 'transaction'} on ${chainName(chainId)}`)}
              </li>
            ))}
          </ol>
        </li>
      ))}
    </ol>
  )
}
