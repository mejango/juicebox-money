'use client'

import { useEffect, useState } from 'react'
import { transactionMessage } from '@/lib/transaction-message'
import { formatDateTime } from '@/lib/format'
import { discardRelayrSession, loadRelayrPendingSession, relayrNeverPaid } from '@/lib/relayr'
import { projectBatchStartOver, startOverProjectBatch, type ProjectBatch } from '@/lib/project-batch'

/**
 * Drops a saved action with no payment or wallet send unresolved, so its form
 * opens again. Signatures that were never paid for do not hold it. `state` is `ready`, or when the unpaid quote holding it
 * expires. `drop` decides again under the action's locks.
 */
export function StartOver({ state, drop, onDone, note }: {
  state: 'ready' | { until: number } | null
  drop: () => Promise<void>
  onDone: () => void
  note?: string
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const until = state && state !== 'ready' ? state.until : null
  // A form left open offers the button as soon as its quote expires.
  const [expired, setExpired] = useState<number | null>(null)
  useEffect(() => {
    if (until === null) return
    const timer = setTimeout(() => setExpired(until), Math.max(0, until - Date.now()))
    return () => clearTimeout(timer)
  }, [until])
  if (!state) return null
  if (until !== null && expired !== until) {
    return <p className="text-xs text-smoke-700">You can start over after {formatDateTime(until / 1_000)}, when the quote expires.</p>
  }
  return (
    <div className="space-y-2">
      {note ? <p className="text-xs text-smoke-700">{note}</p> : null}
      <button type="button" className="btn-secondary min-h-[36px] px-4 text-sm" disabled={busy} onClick={async () => {
        setBusy(true)
        setError(null)
        try {
          await drop()
          onDone()
        } catch (dropError) {
          setError(dropError instanceof Error ? dropError.message : 'Could not start over.')
        } finally { setBusy(false) }
      }}>
        Start over
      </button>
      {error ? <p role="alert" className="text-xs text-red-700">{transactionMessage(error)}</p> : null}
    </div>
  )
}

/** Start over for a saved project batch. `hidden` while a run or another exit is showing. */
export function ProjectBatchStartOver({ batch, hidden, onDone }: { batch?: ProjectBatch | null; hidden?: boolean; onDone: () => void }) {
  const state = batch && !hidden ? projectBatchStartOver(batch) : null
  if (!batch || !state) return null
  const done = batch.completedIds.length
  return <StartOver state={state} drop={() => startOverProjectBatch(batch.scope, batch.id)} onDone={onDone}
    note={done ? `${done} of ${batch.calls.length} steps went through and stay as they are.` : undefined} />
}

/** Start over for an action saved only as its Relayr session, while it was never paid for. */
export function RelayrStartOver({ scope, hidden, onDone }: { scope: string; hidden?: boolean; onDone: () => void }) {
  if (hidden) return null
  const session = loadRelayrPendingSession(scope)
  return <StartOver state={session && !session.discardable && relayrNeverPaid(session) ? 'ready' : null} drop={() => discardRelayrSession(scope)} onDone={onDone} />
}
