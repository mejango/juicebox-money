'use client'

import { useRef, useState } from 'react'
import { useUnmountSignal } from '@/hooks/useUnmountSignal'
import { RELAYR_SIGNING_INTRO } from '@/components/ui/TxSteps'
import { RelayrPaymentProgress } from '@/components/ui/RelayrPaymentProgress'
import { projectBatchFees, runProjectBatch, type ProjectBatch } from '@/lib/project-batch'
import type { RelayrStepProgress } from '@/lib/relayr'
import { explorerTxUrl } from '@/lib/chainDisplay'
import { chainName } from '@/lib/urn'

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
  return <>
    {(relayed ? projectBatchFees(batch) : []).map(({ round, ...fee }) => {
      const url = explorerTxUrl(fee.paymentChainId, fee.paymentHash)
      const calls = batch.relayrCallIds?.[round] ?? batch.rounds[round]
      const finished = batch.status === 'complete' || calls.every(id => batch.completedIds.includes(id))
      if (active && !finished) return null
      return finished && url
        ? <a key={round} href={url} target="_blank" rel="noreferrer" className="block text-xs underline">{fee.paymentStatus === 'reverted' ? 'Reverted fee transaction' : 'Fee transaction'} on {chainName(fee.paymentChainId)}</a>
        : <RelayrPaymentProgress key={round} {...fee} stopped />
    })}
    {executions.map(({ call, url }) => <a key={call.id} href={url} target="_blank" rel="noreferrer"
      className="block text-xs underline">{call.label} on {chainName(call.chainId)}, view transaction</a>)}
  </>
}
