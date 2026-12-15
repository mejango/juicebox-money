'use client'

import { useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import type { ReviewContextRow } from '@bananapus/nana-sdk-core/review'
import { useStartOnce } from '@bananapus/nana-sdk-core/review/react'
import { createPortal } from 'react-dom'
import {
  ModalCloseButton,
  ModalDialog,
  useEnclosingModalCard,
  useHoldEnclosingModal,
} from '@/components/ui/ModalShell'
import { TxSteps, type TxStep } from '@/components/ui/TxSteps'
import { showsRelayrPayment } from '@/components/ui/RelayrPaymentProgress'
import { PaymentProcessingArtwork } from '@/components/project/PaymentProcessingArtwork'
import { RECEIPT_PENDING_LINE } from '@/lib/tx-lines'
import { LoadingText } from '@/components/ui/LoadingText'
import { ReviewOpenContext } from '@/components/ui/reviewOpen'
import type { RelayrStepProgress } from '@/lib/relayr'
import { transactionMessage } from '@/lib/transaction-message'

export type TxConfirmRow = {
  label: ReactNode
  value: ReactNode
  /** Render the value in a monospace face (addresses, hashes). */
  mono?: boolean
  /** Emphasize the value (the amount that leaves the wallet). */
  strong?: boolean
}

/** What the action offers besides starting: try again, recheck, resume, or a choice made before its review. It never confirms a send; the review does. */
export type TxProgressNext = { label: string; onClick: () => void; disabled?: boolean }

/** The rows a review shows as the site's own summary: those whose label and value are text. */
export function contextRows(rows: readonly TxConfirmRow[]): ReviewContextRow[] {
  return rows.flatMap(row => {
    const text = (node: ReactNode) => typeof node === 'string' || typeof node === 'number' || typeof node === 'bigint' ? String(node) : null
    const label = text(row.label)
    const value = text(row.value)
    return label === null || value === null ? [] : [{ label, value, ...(row.strong ? { strong: true } : {}), ...(row.mono ? { mono: true } : {}) }]
  })
}

/**
 * An action's progress: its frozen plan (label/value rows), the wallet-prompt
 * queue, status and error. The review is the action's one confirmation, so
 * this starts the action (`start`) once its plan is ready and offers only
 * other choices (`next`). Closing is refused while `busy`; once `complete` the
 * footer collapses to Done.
 */
export function TxProgress({
  open,
  onClose,
  title,
  rows,
  children,
  steps,
  activeIndex,
  stepsIntro,
  relayrProgress,
  hideSteps = false,
  receiptPending = false,
  receiptUrl,
  start,
  startKey,
  next,
  cancelLabel = 'Cancel',
  onCancel,
  busy = false,
  complete = false,
  preparing = false,
  awaitsReview = false,
  status: suppliedStatus,
  error,
}: {
  open: boolean
  onClose: () => void
  title: ReactNode
  rows?: readonly TxConfirmRow[]
  /** Extra body content under the rows (warnings, notes, custom grids). */
  children?: ReactNode
  steps: readonly TxStep[]
  activeIndex: number
  stepsIntro?: string
  relayrProgress?: RelayrStepProgress
  /** The final wallet action has been submitted; only its confirmation is outstanding. */
  hideSteps?: boolean
  /** A submitted onchain transaction is actively being confirmed. */
  receiptPending?: boolean
  /** Where to view the submitted transaction while it confirms. */
  receiptUrl?: string | null
  /** Starts the action once it is open and prepared; its review is the one confirmation. */
  start?: () => void
  /** A multi-step action's current step: a new key starts that step's review once it is ready. */
  startKey?: unknown
  next?: TxProgressNext | null
  cancelLabel?: string
  /** Stops the work in progress without cost; the Cancel button stays live while busy. */
  onCancel?: () => void
  busy?: boolean
  complete?: boolean
  /** Rows and steps are still being read; `status` says what is happening. */
  preparing?: boolean
  /** The action is under way and its review has not been answered yet, though `start` is no longer offered. */
  awaitsReview?: boolean
  status?: ReactNode
  error?: ReactNode
}) {
  const confirming = receiptPending && !relayrProgress && !complete && !error
  const status = suppliedStatus ?? (confirming
    ? receiptUrl
      ? <>{RECEIPT_PENDING_LINE} <a href={receiptUrl} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">View transaction</a></>
      : RECEIPT_PENDING_LINE
    : null)
  const titleId = useId()
  // Inside a ModalShell already, the confirm replaces that card's content in
  // place: one scrim, one card, and closing brings the form back.
  const host = useEnclosingModalCard()
  // Hosted, the confirm has no dialog of its own: while busy it keeps the
  // enclosing shell open, or Escape there would drop a send in flight.
  useHoldEnclosingModal(open && busy)
  useStartOnce(open, preparing, start, startKey, !!complete)
  // The review comes first: an action that starts itself shows only that it is being prepared until its
  // review has been answered, so the payer reads one summary (the review's) and then the progress.
  const reviewOpen = useContext(ReviewOpenContext)
  const sawReview = useRef(false)
  const [reviewed, setReviewed] = useState(false)
  useEffect(() => {
    if (!open) {
      sawReview.current = false
      setReviewed(false)
    } else if (reviewOpen) sawReview.current = true
    else if (sawReview.current) setReviewed(true)
  }, [open, reviewOpen])
  const awaitingReview = !confirming && reviewOpen !== null && (!!start || awaitsReview) && !reviewed && !relayrProgress && !complete && !error && !next
  useEffect(() => {
    if (!host || !open) return
    const hidden = Array.from(host.children).filter(
      (child): child is HTMLElement =>
        child instanceof HTMLElement &&
        !child.hasAttribute('data-tx-confirm') &&
        !child.hidden,
    )
    hidden.forEach(child => (child.hidden = true))
    return () => hidden.forEach(child => (child.hidden = false))
  }, [host, open])
  if (!open) return null
  // An in-flight line ("…") left over once a run stopped on an error is stale: the error says where it stands.
  const showStatus = status && !(error && !busy && typeof status === 'string' && status.endsWith('…')) && !(busy && !hideSteps && showsRelayrPayment(relayrProgress?.event))
  const section = (
    <section
      data-tx-confirm
      className={
        // Hosted in a shell card capped to the viewport: the body scrolls between a fixed header and footer.
        host
          ? 'flex min-h-0 w-full flex-col bg-bone'
          : `w-full max-w-lg overflow-hidden rounded-2xl border border-smoke-300 bg-bone shadow-2xl ${awaitingReview ? '' : 'sm:my-auto'}`
      }
    >
        <header className="flex shrink-0 items-start justify-between gap-4 border-b border-smoke-200 bg-bone px-5 py-4">
          <div className="min-w-0">
            <h2
              id={titleId}
              aria-live="polite"
              className="font-agrandir text-xl font-medium text-ink"
            >
              {title}
            </h2>
          </div>
          <ModalCloseButton
            onClick={onClose}
            disabled={busy}
            aria-label="Close"
            className="-mr-2 -mt-2 transition-transform hover:scale-110 hover:bg-transparent disabled:opacity-40"
          />
        </header>
        <div className="min-h-0 space-y-4 overflow-y-auto px-5 py-5">
          {preparing || awaitingReview ? (
            <p className="py-2 text-sm text-bluebs-700" role="status">
              {typeof status === 'string' ? <LoadingText text={transactionMessage(status)} active /> : status ?? <LoadingText text="Preparing your review…" />}
            </p>
          ) : (
            <>
              {rows && rows.length > 0 ? (
                <div className="grid text-sm">
                  {rows.map((row, index) => (
                    <TxConfirmRowItem key={index} row={row} />
                  ))}
                </div>
              ) : null}
              {children}
              {!hideSteps ? <TxSteps
                steps={steps}
                relayrProgress={complete ? undefined : relayrProgress}
                stopped={!busy}
                activeIndex={complete ? steps.length : activeIndex}
                intro={stepsIntro}
                className="rounded-xl border border-smoke-200 bg-white p-3"
              /> : null}
              {confirming ? <PaymentProcessingArtwork /> : null}
              {complete && receiptUrl ? <a href={receiptUrl} target="_blank" rel="noopener noreferrer" className="block text-sm font-semibold text-bluebs-600 underline underline-offset-2 hover:text-bluebs-700">View transaction</a> : null}
              {showStatus ? <div role={typeof status === 'string' ? 'status' : undefined} className={`text-sm ${complete ? 'text-smoke-700' : 'text-bluebs-700'}${hideSteps || confirming ? ' text-center' : ''}`}>{typeof status === 'string' ? <StatusLines text={transactionMessage(status)} active={!complete && (busy || confirming)} /> : status}</div> : null}
            </>
          )}
          {error ? <p role="alert" className="wrap-anywhere text-sm text-red-700">{typeof error === 'string' ? <LinkedText text={transactionMessage(error)} /> : error}</p> : null}
        </div>
        {complete || next || !busy || onCancel ? (
          <footer className="flex shrink-0 justify-end gap-2 border-t border-smoke-200 bg-bone px-5 py-4">
            {complete ? (
              <button
                type="button"
                className="btn-primary min-h-[44px] px-5 text-sm"
                onClick={onClose}
              >
                Done
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="btn-secondary min-h-[44px] px-5 text-sm"
                  disabled={busy && !onCancel}
                  onClick={busy ? onCancel : onClose}
                >
                  {cancelLabel}
                </button>
                {next ? (
                  <button
                    type="button"
                    className="btn-primary min-h-[44px] px-5 text-sm"
                    disabled={busy || preparing || !!next.disabled}
                    onClick={next.onClick}
                  >
                    {next.label}
                  </button>
                ) : null}
              </>
            )}
          </footer>
        ) : null}
    </section>
  )
  if (host) return createPortal(section, host)
  return (
    <ModalDialog
      onClose={onClose}
      dismissible={!busy}
      labelledBy={titleId}
      className="items-start justify-center px-3 py-6"
    >
      {section}
    </ModalDialog>
  )
}

/** An explorer address inside a message becomes a link, so the line can say where to look. */
function LinkedText({ text }: { text: string }) {
  return (
    <>
      {text.split(/(https:\/\/[^\s]+?)(?=[.,;]?(?:\s|$))/).map((part, index) =>
        index % 2 ? (
          <a key={index} href={part} target="_blank" rel="noopener noreferrer" className="underline">
            {part}
          </a>
        ) : (
          part
        ),
      )}
    </>
  )
}

function TxConfirmRowItem({ row }: { row: TxConfirmRow }) {
  return (
    <>
      <span className="whitespace-nowrap text-xs text-smoke-500 not-first:mt-3">{row.label}</span>
      <span
        className={`min-w-0 text-left text-ink ${
          row.mono ? 'break-all font-mono text-xs' : 'break-words'
        } ${row.strong ? 'font-medium' : ''}`}
      >
        {row.value}
      </span>
    </>
  )
}

/** "Submitted. Waiting for onchain confirmation…": what happened on its own line, what is happening below it. */
function StatusLines({ text, active }: { text: string; active: boolean }) {
  const split = text.endsWith(`. ${RECEIPT_PENDING_LINE}`) ? [text.slice(0, -RECEIPT_PENDING_LINE.length - 1), RECEIPT_PENDING_LINE] : null
  if (!split) return <LoadingText text={text} active={active} />
  return <>
    <span className="block">{split[0]}</span>
    <span className="mt-1 block"><LoadingText text={split[1]} active={active} /></span>
  </>
}
