import { RELAYR_SIGNING_INTRO } from '@/lib/tx-lines'
import { CheckIcon } from './CheckIcon'
import { displayChainName, explorerTxUrl } from '@/lib/chainDisplay'
import type { RelayrStepProgress } from '@/lib/relayr'
import { RelayrPaymentProgress, showsRelayrPayment, type RelayrPaymentState } from './RelayrPaymentProgress'

export type TxStep = {
  /** Stable list key; falls back to the title when it is a plain string. */
  key?: string
  title: React.ReactNode
  detail?: string
  /** Shown beside the title, for progress that arrives per step. */
  status?: React.ReactNode
  /** Overrides sequential progress when results arrive out of order. */
  state?: 'pending' | 'active' | 'complete' | 'failed'
}

/** The step a stopped run died on shows × and a short status; every other step keeps its sequential state. */
export function withFailedStep(steps: readonly TxStep[], index: number, failed: boolean): readonly TxStep[] {
  if (!failed) return steps
  return steps.map((step, at) => (at === index ? { ...step, state: 'failed', status: 'Failed' } : step))
}

/**
 * A suspended run keeps the step whose receipt is unread marked: the steps before it are done, it stays
 * current with a short status, and the ones after it wait. Explicit states keep a finished dialog from
 * ticking it off.
 */
export function withUnconfirmedStep(steps: readonly TxStep[], index: number, unconfirmed: boolean): readonly TxStep[] {
  if (!unconfirmed) return steps
  return steps.map((step, at) =>
    at < index
      ? { ...step, state: 'complete' }
      : at === index
        ? { ...step, state: 'active', status: 'Not confirmed yet' }
        : { ...step, state: 'pending' },
  )
}

/** A signature is a completed authorization. Only the action's verified result confirms execution. */
function relayWalletSteps(steps: readonly TxStep[], { event, callIndexes, chainIds, priorOutcomes }: RelayrStepProgress, stopped: boolean) {
  // Relayr reports one destination per chain entry; a chain's requests share it.
  const entries = chainIds ? [...new Set(chainIds)] : null
  const entryOf = (position: number) => entries && chainIds ? entries.indexOf(chainIds[position]) : position
  const signing = event.phase === 'signing' || event.phase === 'signed'
  const signedCount = signing ? event.current - (event.phase === 'signing' ? 1 : 0)
    : event.phase === 'executing' ? event.signedCount ?? 0 : callIndexes.length
  const requests = steps.map((step, index): TxStep => {
    const position = callIndexes.indexOf(index)
    if (position < 0) {
      const prior = priorOutcomes?.[index]
      if (!prior) return { ...step, state: step.state ?? 'pending' }
      return { ...step, state: prior === 'confirmed' || prior === 'executed' ? 'complete' : 'pending',
        status: prior[0].toUpperCase() + prior.slice(1) }
    }
    const destination = event.phase === 'executing' ? event.destinations?.[entryOf(position)] : null
    if (destination?.hash) {
      const confirmed = 'confirmed' in destination && destination.confirmed === true
      const label = confirmed ? 'Confirmed' : 'Confirming'
      const url = explorerTxUrl(destination.chainId, destination.hash)
      const status = url ? <a href={url} target="_blank" rel="noreferrer" className="underline"
        aria-label={`View ${confirmed ? 'confirmed' : 'reported'} transaction on ${displayChainName(destination.chainId)}`}>{label}</a> : label
      return { ...step, state: confirmed ? 'complete' : 'pending', status }
    }
    if (showsRelayrPayment(event)) return { ...step, state: 'pending', status: 'Pending' }
    if (position < signedCount) return { ...step, state: 'complete', status: 'Signed' }
    if (event.phase === 'signing' && position === event.current - 1) {
      return { ...step, state: stopped ? 'pending' : 'active', status: stopped ? 'Signature not confirmed' : 'Sign in wallet' }
    }
    return { ...step, state: 'pending' }
  })

  const funded: RelayrPaymentState | undefined =
    event.phase === 'executing' ? {
      paymentChainId: event.paymentChainId ?? null, paymentHash: event.paymentHash,
      paymentStatus: event.paymentStatus ?? (event.paymentHash ? 'submitted' : 'unpaid'),
    } : event.phase === 'payment-confirmed' || event.phase === 'payment-submitted' ? {
      paymentChainId: event.payment.chain, paymentHash: event.paymentHash,
      paymentStatus: event.phase === 'payment-confirmed' ? 'confirmed' : 'submitted',
    } : undefined
  const receiptConfirmed = event.phase === 'payment-confirmed' || (event.phase === 'executing' && event.receiptConfirmed === true)
  const chain = event.phase === 'paying' ? event.payment.chain : funded?.paymentChainId
  const payment: TxStep = {
    key: 'relayr-funding',
    title: chain == null ? 'Network payment' : `Network payment on ${displayChainName(chain)}`,
    state: signing ? 'pending' : receiptConfirmed ? 'complete' : funded?.paymentStatus === 'reverted' ? 'failed' : stopped ? 'pending' : 'active',
    status: signing ? undefined : event.phase === 'quoting' ? 'Getting quotes' : event.phase === 'choosing' ? 'Choose a network'
      : event.phase === 'paying' ? (stopped ? 'Payment not confirmed' : 'Confirm in wallet')
      : receiptConfirmed ? 'Paid' : funded?.paymentStatus === 'submitted' ? 'Submitted' : funded?.paymentStatus === 'reverted' ? 'Reverted' : 'Checking payment',
  }
  // Grouped by chain when each request's chain is known: the chain's transaction, then each request in it.
  const groups = entries && chainIds ? entries.map((chainId, entry) => {
    const positions = chainIds.flatMap((id, position) => id === chainId ? [position] : [])
    const destination = event.phase === 'executing' ? event.destinations?.[entry] : null
    const confirmed = !!destination && 'confirmed' in destination && destination.confirmed === true
    const url = destination?.hash ? explorerTxUrl(destination.chainId, destination.hash) : null
    const label = destination?.hash ? (confirmed ? 'Confirmed' : 'Confirming') : null
    return {
      chainId,
      status: label && url ? <a href={url} target="_blank" rel="noreferrer" className="underline"
        aria-label={`View ${confirmed ? 'confirmed' : 'reported'} transaction on ${displayChainName(chainId)}`}>{label}</a>
        : label ?? (showsRelayrPayment(event) ? 'Pending' : undefined),
      requests: positions.map(position => ({ index: callIndexes[position], step: withoutChain(requests[callIndexes[position]], chainId) })),
    }
  }) : null
  return { steps: [...requests, payment], groups, funded, receiptConfirmed }
}

/** "Open items on Base (min 1)" under its Base heading reads "Open items (min 1)". Per-request statuses move to the heading once it has a transaction. */
function withoutChain(step: TxStep, chainId: number): TxStep {
  const title = typeof step.title === 'string' ? step.title.replace(` on ${displayChainName(chainId)}`, '') : step.title
  return { ...step, title }
}

/**
 * The wallet-prompt queue for a multi-transaction flow, shown before the first
 * prompt so a signer knows how many are coming and why. Steps are strictly
 * sequential: everything before `activeIndex` is done, and a flow that has
 * finished passes `steps.length`. Pass -1 while nothing is running yet.
 */
export function TxSteps({
  steps: plannedSteps,
  relayrProgress,
  stopped = false,
  activeIndex,
  intro,
  ariaLabel,
  className = 'mt-3 rounded-xl border border-smoke-200 bg-white p-3',
}: {
  steps: readonly TxStep[]
  relayrProgress?: RelayrStepProgress
  stopped?: boolean
  activeIndex: number
  intro?: string
  ariaLabel?: string
  className?: string
}) {
  const relay = relayrProgress ? relayWalletSteps(plannedSteps, relayrProgress, stopped) : null
  const steps = relay?.steps ?? plannedSteps
  const showIntro = activeIndex < steps.length && !showsRelayrPayment(relayrProgress?.event)
  if (!steps.length) return null
  const grouped = new Set(relay?.groups?.flatMap(group => group.requests.map(request => request.index)) ?? [])
  const row = (step: TxStep, index: number) => <StepRow key={step.key ?? String(step.title)} step={step} index={index} total={steps.length} activeIndex={activeIndex} />
  return (
    <div className={className} aria-label={ariaLabel}>
      {showIntro && <p className="mb-3 text-xs leading-relaxed text-smoke-600">
        {(relayrProgress?.callIndexes.length ? RELAYR_SIGNING_INTRO : intro) ??
          (steps.length === 1
            ? 'Your wallet will ask for one action.'
            : `Your wallet will ask for ${steps.length} actions. This stays open and advances through each one.`)}
      </p>}
      <ol className="space-y-2">
        {steps.map((step, index) => grouped.has(index) ? null : row(step, index)).slice(0, steps.length - (relay ? 1 : 0))}
        {relay?.groups?.map(group => (
          <li key={`chain-${group.chainId}`} className="text-sm">
            <span className="flex items-baseline justify-between gap-3">
              <span className="font-medium text-ink">{displayChainName(group.chainId)}</span>
              {group.status ? <span className="shrink-0 text-xs font-medium text-ink">{group.status}</span> : null}
            </span>
            <ol className="mt-1.5 space-y-1.5 border-l border-smoke-200 pl-3">
              {group.requests.map(({ index, step }) => row(group.status ? { ...step, status: undefined } : step, index))}
            </ol>
          </li>
        ))}
        {relay ? row(steps[steps.length - 1], steps.length - 1) : null}
      </ol>
      {relay?.funded ? <RelayrPaymentProgress {...relay.funded} stopped={stopped} receiptConfirmed={relay.receiptConfirmed} checkingDestinations={relayrProgress?.event.phase === 'executing' && showsRelayrPayment(relayrProgress.event)} /> : null}
    </div>
  )
}

/** One step: its number or check, its title and, beside it, its status. */
function StepRow({ step, index, total, activeIndex }: { step: TxStep; index: number; total: number; activeIndex: number }) {
  const state = step.state ?? (activeIndex > index ? 'complete' : activeIndex === index ? 'active' : 'pending')
  const complete = state === 'complete'
  const active = state === 'active'
  const failed = state === 'failed'
  return (
    <li data-state={state} aria-current={active ? 'step' : undefined} className="flex items-start gap-2 text-sm">
      <span
        aria-hidden="true"
        className={`flex h-6 w-6 shrink-0 items-center justify-center text-xs ${
          failed
            ? 'rounded-full border border-red-600 bg-red-50 text-red-700'
            : complete
              ? 'text-melon-700'
              : active
                ? 'rounded-full border border-bluebs-500 bg-bluebs-25 text-bluebs-700'
                : 'rounded-full border border-smoke-300 text-smoke-500'
        }`}
      >
        {failed ? '×' : complete ? <CheckIcon className="h-5 w-5" /> : index + 1}
      </span>
      <span className="min-w-0 flex-1">
        <span className={step.status ? 'flex items-baseline justify-between gap-3' : undefined}>
          <span className={active ? 'font-medium text-ink' : 'block text-smoke-600'}>
            <span className="sr-only">Step {index + 1} of {total}: </span>
            {step.title}
          </span>
          {step.status ? <span className={`shrink-0 text-xs font-medium ${failed ? 'text-red-700' : 'text-ink'}`}>{step.status}</span> : null}
        </span>
        {step.detail ? <span className="mt-0.5 block text-xs text-smoke-500">{step.detail}</span> : null}
      </span>
    </li>
  )
}
