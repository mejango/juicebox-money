'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import type { Hex } from 'viem'
import type { ReviewedActionState, ReviewedRun } from '@/hooks/useReviewedAction'
import { revertedReceipt } from '@/lib/reviewed-call'
import { SAVED_SEQUENCE_LINE, sequenceCalls } from '@/lib/reviewed-send'

/** A plan's whole run: one reviewed call per step, in order, saved under `scope` so a stopped run resumes. */
export type StepRunAction = ReviewedRun & {
  scope: string
  /**
   * A wallet-boundary read that holds for whatever was saved under `scope`: a saved run drops the
   * plan's own checks, and keeps only this one, when its flow gives it.
   */
  savedBeforeWallet?: (savedCalls: ReviewedRun['calls']) => Promise<void>
}

/** The plan's step of the run's call `step`: a held sequence resumes as saved, so its calls are the plan's last ones. */
function shownOf(current: { steps: readonly unknown[]; action: ReviewedRun | null }, step: number) {
  return Math.max(0, current.steps.length - (current.action?.calls.length ?? current.steps.length) + step)
}

/**
 * Sends a plan's steps as one reviewed action: one review, then each step once
 * the one before it confirmed (core simulates it on that step's block).
 *
 * The run's calls are frozen when it starts: `resume` sends the same calls, so
 * core continues the saved sequence at the step it stopped on and never sends
 * a completed step again. A stopped run belongs to the steps it started with:
 * `stoppedOn` and `resume` answer only for those, so a plan reviewed since can
 * never continue an older one.
 *
 * A step proposed to a Safe, or one whose receipt could not be read, ends the
 * run on Done. When it settles while the engine still shows it, it counts as
 * that step's confirmation: the run finishes after the last step, and
 * otherwise stops at the next step, which `resume` sends for review.
 */
export function useStepRun<Step>({
  tx,
  send,
  action,
  onFinish,
}: {
  tx: ReviewedActionState
  /** The flow's own reviewed send (its hook's `run`), so the send stays in the flow's inventory. */
  send: ReviewedActionState['run']
  /** The run for these steps, or null when there is no plan to send. */
  action: (steps: readonly Step[]) => StepRunAction | null
  /** The last step confirmed, in the transaction `hash`. */
  onFinish: (hash: Hex) => void
}) {
  const [running, setRunning] = useState(false)
  const [index, setIndex] = useState(0)
  /** The steps the run started with, while it is remembered. */
  const [runSteps, setRunSteps] = useState<readonly Step[] | null>(null)
  /** The run ended on a step proposed to a Safe. */
  const [proposed, setProposed] = useState(false)
  // Event handlers and send callbacks read these at once; the state above is
  // what renders.
  const run = useRef({
    steps: [] as readonly Step[],
    action: null as ReviewedRun | null,
    running: false,
    /** Other work holds the run (see `hold`). */
    holding: false,
    /** The last step the wallet took. */
    submitted: null as number | null,
    /** The step the run ended on, proposed or unconfirmed, until it settles. */
    waiting: null as number | null,
    /** The run stopped after a step the wallet took: the effect below picks the step it stopped on, once. */
    stopped: false,
  })

  const halt = useCallback(() => {
    run.current.running = false
    setRunning(false)
  }, [])

  const finish = useCallback(
    (current: typeof run.current, hash: Hex) => {
      setIndex(current.steps.length)
      setProposed(false)
      onFinish(hash)
    },
    [onFinish],
  )

  const go = useCallback(
    async (current: typeof run.current) => {
      const frozen = current.action!
      const shown = (step: number) => shownOf(current, step)
      current.running = true
      current.waiting = null
      current.stopped = false
      setRunning(true)
      setProposed(false)
      tx.reset()
      const result = await send({
        ...frozen,
        onSubmitted: (call, step, hash, sent) => {
          current.submitted = shown(step)
          if (run.current === current) setIndex(current.submitted)
          return frozen.onSubmitted?.(call, step, hash, sent)
        },
      }).catch(error => {
        // A send that threw ends the run as a failed one does.
        if (run.current === current) halt()
        throw error
      })
      // The result names the run's calls by the plan's steps (see `shownOf`).
      // A fresh run asked for a batch goes to a Safe as one proposal; a saved run never asks.
      const batched = !!frozen.batch && frozen.calls.length > 1
      const ended = result && { ...result, shown, batched: batched && result.status === 'proposed' }
      if (run.current !== current) return ended
      halt()
      if (result?.status === 'done') {
        finish(current, result.hashes.at(-1)!)
      } else if (result?.status === 'proposed') {
        // A Safe batch is one proposal of every step: it settles as the last one.
        current.waiting = batched ? current.steps.length - 1 : shown(result.step)
        setIndex(current.waiting)
        setProposed(true)
      } else if (current.submitted !== null) {
        // Stopped after the last step the wallet took: the effect below stays on
        // it when it is the one that reverted or is held, and otherwise moves past
        // it. Never both, so the step shown never jumps ahead and back.
        current.stopped = true
      }
      return ended
    },
    [tx, send, halt, finish],
  )

  // The step core is on, while it is reviewed, simulated, signed or awaited.
  useEffect(() => {
    const current = run.current
    if (current.running && !current.holding && current.action && tx.busy) setIndex(shownOf(current, tx.step))
  }, [tx.busy, tx.step])

  useEffect(() => {
    const current = run.current
    if (running || current.running) return
    const failedOnSubmitted = tx.phase === 'held' || (tx.stopped && !!revertedReceipt(tx.failure))
    if (current.waiting === null && current.submitted !== null && failedOnSubmitted) {
      current.stopped = false
      setIndex(current.submitted)
      if (tx.phase === 'held') current.waiting = current.submitted
      return
    }
    if (current.stopped && current.submitted !== null) {
      current.stopped = false
      setIndex(current.submitted + 1)
      return
    }
    if (current.waiting === null) return
    if (tx.stopped) {
      // The proposal ended without running: the run stays stopped on its step.
      current.waiting = null
      setProposed(false)
      return
    }
    // An earlier step that settles after its run ended (a Safe's execution, a late receipt) settles it too.
    if ((tx.phase !== 'done' && tx.settledStep == null) || !tx.hash) return
    const at = current.waiting
    current.waiting = null
    setProposed(false)
    if (at >= current.steps.length - 1) {
      finish(current, tx.hash)
      return
    }
    // The step after a settled proposal is reviewed again: the run stops at it.
    setIndex(at + 1)
  }, [running, tx.phase, tx.stopped, tx.settledStep, tx.hash, tx.failure, finish])

  /** Start a new run at the first step, or continue a held one as it was saved. */
  const start = useCallback(
    async (steps: readonly Step[]) => {
      const fresh = run.current.running || !steps.length ? null : action(steps)
      if (!fresh) return
      const current: typeof run.current = { steps, action: fresh, running: true, holding: false, submitted: null, waiting: null, stopped: false }
      run.current = current
      setIndex(0)
      setRunSteps(steps)
      setRunning(true)
      const { calls, saved, scope, held } = await sequenceCalls(fresh.scope, fresh.account, fresh.calls.map((call, at) => (at ? { ...call, dependsOnPrior: true } : call)))
        .catch(error => {
          // A run that could not be prepared ends here: the flow shows why, and the next start runs.
          if (run.current === current) halt()
          throw error
        })
      if (run.current !== current) return
      // A saved run continues as it was reviewed: never under this plan's summary or checks.
      const { savedBeforeWallet, ...plan } = fresh
      current.action = saved
        ? { account: fresh.account, scope, calls, description: SAVED_SEQUENCE_LINE, beforeWallet: savedBeforeWallet && (() => savedBeforeWallet(calls)) }
        : { ...plan, calls, scope }
      // The saved step in flight is the one its hold settles: the run waits on it as if sent here.
      if (held !== undefined) current.submitted = shownOf(current, held)
      return go(current)
    },
    [action, go, halt],
  )

  /**
   * Send the run's frozen calls again, so core continues where it stopped. It
   * refuses (false) for any steps but the ones the run started with.
   */
  const resume = useCallback(
    (steps: readonly Step[]): boolean => {
      const current = run.current
      if (current.running || !current.action || steps !== current.steps || index >= steps.length) return false
      void go(current)
      return true
    },
    [go, index],
  )

  /** Run other work, such as one Safe batch proposal, as the run: the flow is busy until it ends. */
  const hold = useCallback(
    async (work: () => Promise<void>) => {
      const current = run.current
      if (current.running) return
      current.running = true
      current.holding = true
      setRunning(true)
      try {
        await work()
      } finally {
        current.holding = false
        if (run.current === current) halt()
      }
    },
    [halt],
  )

  /**
   * Forget the run and reset the engine, whenever the flow drops or replaces
   * its plan: a stopped step and its error go with it.
   */
  const clear = useCallback(() => {
    run.current = { steps: [], action: null, running: false, holding: false, submitted: null, waiting: null, stopped: false }
    setIndex(0)
    setRunSteps(null)
    setProposed(false)
    setRunning(false)
    tx.reset()
  }, [tx])

  /** The run only follows a sent step's hold: the flow can close its confirm, which ends the run there and keeps the hold. */
  const awaitingHold = tx.following

  return {
    running: running && !awaitingHold,
    /** The steps the run started with, until `clear`. */
    steps: runSteps,
    /** The step the run is on, or stopped at. */
    index,
    /** The run ended on a step proposed to a Safe: the confirm ends on Done. */
    proposed,
    /** The run is suspended on a step whose receipt could not be read: the confirm ends on Done and nothing is resent. */
    unconfirmed: (!running || awaitingHold) && tx.phase === 'held',
    /** The run through these exact steps stopped before its last step confirmed, so `resume` continues it. */
    stoppedOn: (steps: readonly Step[] | undefined): boolean =>
      !running &&
      !!steps &&
      steps === runSteps &&
      index < steps.length &&
      (index > 0 || tx.stopped),
    /** `running`, read at once (for a click that lands before the next render). */
    isRunning: () => run.current.running && !awaitingHold,
    start,
    resume,
    hold,
    clear,
  }
}
