'use client'

import { useQueryClient } from '@tanstack/react-query'
import type { JBChainId } from '@bananapus/nana-sdk-core'
import { useState } from 'react'
import { isAddressEqual, type Address } from 'viem'
import { ChainPicker } from '@/components/ui/ChainPicker'
import { TxProgress, type TxConfirmRow } from '@/components/ui/TxProgress'
import { TxError } from '@/components/ui/TxError'
import { ProjectBatchTransactions, useProjectBatchRun } from './ProjectBatchFeedback'
import { useRelayrDiscard } from '@/components/RelayrDiscard'
import { ProjectBatchStartOver } from '@/components/StartOver'
import { useWallet } from '@/hooks/useWallet'
import { formatTokenAmount } from '@/lib/format'
import { chainName } from '@/lib/urn'
import { requireLinkedPairs, type ProjectPair } from '@/lib/sucker-group'
import { loadProjectBatch, projectBatchScope, type ProjectBatchCall } from '@/lib/project-batch'
import {
  readAutoIssueCalls, readAutoIssueAllocationCall, readClaimCalls, reverifyAutoIssueCall, reverifyClaimCall,
  type AutoIssueContext, type ClaimContext, type ProjectTokenDestination,
} from '@/lib/project-token-batch'

function reviewedCallsKey(calls: ProjectBatchCall[]): string {
  return JSON.stringify(calls.map(call => ({
    id: call.id, chainId: call.chainId, projectId: call.projectId,
    authority: call.authority.toLowerCase(), target: call.target.toLowerCase(),
    data: call.data.toLowerCase(), value: (call.value ?? 0n).toString(), context: call.context,
  })), (_key, value) => typeof value === 'bigint' ? value.toString() : value)
}

export function ClaimCreditsAcrossChains({ home, chains, holder, nothingToClaim, onDone }: {
  home: ProjectPair
  chains: readonly ProjectTokenDestination[]
  holder: Address
  /** The holder has no credits an ERC-20 can be claimed for: only a saved batch still shows. */
  nothingToClaim?: boolean
  onDone?: () => void
}) {
  return <ProjectTokenBatchFlow action="claim-credits" home={home} chains={chains} holder={holder} idle={nothingToClaim} onDone={onDone} />
}

export function AutoIssueAcrossChains({ home, chains, onDone }: {
  home: ProjectPair
  chains: readonly ProjectTokenDestination[]
  onDone?: () => void
}) {
  return <ProjectTokenBatchFlow action="auto-issuance" home={home} chains={chains} onDone={onDone} />
}

export function AutoIssueAllocation({ home, chainId, projectId, stageId, beneficiary, onDone }: {
  home: ProjectPair
  chainId: JBChainId
  projectId: number
  stageId: string
  beneficiary: Address
  onDone?: () => void
}) {
  return <ProjectTokenBatchFlow action="auto-issuance" home={home} chains={[[chainId, projectId]]}
    allocation={{ stageId, beneficiary }} onDone={onDone} />
}

function ProjectTokenBatchFlow({ action, home, chains, holder, allocation, idle, onDone }: {
  action: 'claim-credits' | 'auto-issuance'
  /** The page's own deployment, which the onchain registry links the others to. */
  home: ProjectPair
  chains: readonly ProjectTokenDestination[]
  holder?: Address
  allocation?: { stageId: string; beneficiary: Address }
  /** Nothing to start: the button shows only for a saved batch. */
  idle?: boolean
  onDone?: () => void
}) {
  const { address, openSignIn } = useWallet()
  // Leaving ends the batch's wait for a Safe to execute a call; the call stays submitted.
  const queryClient = useQueryClient()
  // Saved batches are found by this key, so it stays on the lowest chain ID whatever the list's display order.
  const scopePair = chains.reduce<ProjectTokenDestination | undefined>((low, pair) => (!low || pair[0] < low[0] ? pair : low), undefined)
  const scope = projectBatchScope(action, scopePair?.[0] ?? 0, scopePair?.[1] ?? 0)
  const [initial] = useState(() => {
    try { return { batch: loadProjectBatch(scope), error: null } }
    catch (failure) { return { batch: null, error: failure instanceof Error ? failure.message : 'Could not read the saved batch.' } }
  })
  const [review, setReview] = useState<ProjectBatchCall[] | null>(initial.batch?.calls ?? null)
  const [reviewBatchId, setReviewBatchId] = useState<string | undefined>(initial.batch?.id)
  const [open, setOpen] = useState(!!initial.batch && !allocation)
  const [selected, setSelected] = useState(() => new Set(chains.map(([chainId]) => chainId)))
  const batchRun = useProjectBatchRun()
  const [busy, setBusy] = useState(false)
  const [complete, setComplete] = useState(false)
  const [error, setError] = useState<string | null>(initial.error)
  const [status, setStatus] = useState<string | null>(null)
  // Discard abandons the saved batch, so the chains are reviewed again from live state (ruling R114 (f)).
  const startOver = () => { setError(null); setReview(null); setReviewBatchId(undefined); setStatus(null) }
  const discard = useRelayrDiscard(() => setError(null), startOver)
  const isClaim = action === 'claim-credits'
  const title = isClaim ? 'Claim credits as ERC-20' : allocation ? 'Distribute' : 'Distribute unlocked allocations'
  // Recovery read failures are surfaced by the handlers before any new review or write.
  let savedForDisplay = initial.batch
  try { savedForDisplay = loadProjectBatch(scope) } catch { /* Preserve the recovery warning. */ }

  const requireAccount = (): Address => {
    if (!address) throw new Error('Sign in first.')
    if (holder && !isAddressEqual(holder, address)) throw new Error('Sign in as the token holder to claim these credits.')
    const saved = loadProjectBatch(scope)
    if (saved && !isAddressEqual(saved.account, address)) throw new Error('Connect the wallet that started this saved batch.')
    return address
  }

  const prepare = async () => {
    if (busy) return
    setBusy(true)
    setError(null)
    setStatus('Reading the selected chains…')
    try {
      const account = requireAccount()
      const saved = loadProjectBatch(scope)
      if (saved) { setReview(saved.calls); setReviewBatchId(saved.id); setStatus(null); return }
      const destinations = chains.filter(([chainId]) => selected.has(chainId))
      if (!destinations.length) throw new Error('Select at least one chain.')
      await requireLinkedPairs(home, destinations)
      setReview(isClaim ? await readClaimCalls(destinations, holder!) : allocation
        ? [await readAutoIssueAllocationCall(destinations[0][0] as JBChainId, destinations[0][1], allocation.stageId, allocation.beneficiary, account)]
        : await readAutoIssueCalls(destinations, account))
      setReviewBatchId(undefined)
      setStatus(null)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not prepare the selected chains.')
    } finally { setBusy(false) }
  }

  const submit = async () => {
    if (!review || busy) return
    setBusy(true)
    setError(null)
    discard.capture(null)
    try {
      const account = requireAccount()
      const saved = loadProjectBatch(scope)
      if (saved && (reviewedCallsKey(review) !== reviewedCallsKey(saved.calls) ||
          (reviewBatchId && reviewBatchId !== saved.id))) {
        setReview(saved.calls)
        setReviewBatchId(saved.id)
        setStatus('A saved batch was found with different calls. Review its original amounts and recipients before continuing.')
        return
      }
      // The batch's last line says why it is still pending, such as a scan still reading.
      const reported = { line: null as string | null }
      const result = await batchRun.run({
        scope, action, account, title, calls: review,
        expectedBatchId: saved?.id ?? reviewBatchId,
        reverify: isClaim ? reverifyClaimCall : reverifyAutoIssueCall,
        onProgress: progress => {
          reported.line = progress.message
          setStatus(progress.message)
        },
      })
      setReview(result.calls)
      setReviewBatchId(result.id)
      if (result.status === 'complete') {
        setComplete(true)
        setStatus(isClaim ? 'All selected credits are now ERC-20 tokens in the token holder’s wallet.' : 'Every reviewed allocation has been distributed.')
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ['yourPosition'] }),
          queryClient.invalidateQueries({ queryKey: ['autoIssueAmount'] }),
          queryClient.invalidateQueries({ queryKey: ['autoIssuancesAll'] }),
        ])
        onDone?.()
      } else setStatus(reported.line ?? 'The original batch is saved. Resume it to verify and finish the remaining calls.')
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not finish the original batch.')
      discard.capture(failure)
      try {
        if (!loadProjectBatch(scope)) {
          setReview(null)
          setReviewBatchId(undefined)
          setStatus(null)
        }
      } catch { /* Storage uncertainty keeps the original review bound to its journal. */ }
    } finally { setBusy(false) }
  }

  const confirmation: TxConfirmRow[] = (review ?? []).flatMap(call => {
    const context = call.context as ClaimContext | AutoIssueContext
    return [
      { label: `${chainName(call.chainId)}, Project ${call.projectId}`, value: `${formatTokenAmount(BigInt(context.amount))} ${context.symbol}`, strong: true },
      { label: 'To', value: context.kind === 'claim-credits' ? context.holder : context.beneficiary, mono: true },
      ...(context.kind === 'auto-issuance' ? [{ label: 'Stage', value: context.stageId }] : []),
      { label: 'Token', value: context.token ?? 'Project credits', mono: true },
    ]
  })

  if (!chains.length || (idle && !savedForDisplay && !open)) return null
  return (
    <div className={allocation ? 'text-right' : 'mt-3'}>
      <button type="button" disabled={busy} className={allocation
        ? 'text-xs font-medium text-bluebs-600 hover:text-bluebs-700 disabled:opacity-50'
        : 'btn-secondary min-h-[40px] px-4 text-sm'} onClick={() => {
        if (!address) { openSignIn(); return }
        try {
          const saved = loadProjectBatch(scope)
          if (saved) { setReview(saved.calls); setReviewBatchId(saved.id) }
          setComplete(false)
          setOpen(true)
          if (allocation && !saved) void prepare()
        } catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not read the saved batch.') }
      }}>
        {savedForDisplay ? 'Resume' : title}
      </button>
      {!open ? <TxError error={error} className="mt-2 text-xs text-red-700" /> : null}
      {open ? <TxProgress {...batchRun.txProgress}
        open title={complete ? 'Completed' : review ? `Confirm ${isClaim ? 'claims' : allocation && review.length === 1 ? 'distribution' : 'auto issuance'}` : title}
        rows={confirmation}
        steps={(review ?? []).map(call => ({ key: call.id, title: `${chainName(call.chainId)}, ${call.label}`,
          ...(savedForDisplay?.completedIds?.includes(call.id) ? { state: 'complete' as const, status: 'Confirmed' } : {}) }))}
        activeIndex={busy ? 0 : -1} busy={busy} complete={complete} status={batchRun.progress ? undefined : status} error={discard.active ? null : error}
        onClose={() => {
          if (busy) return
          setOpen(false)
          discard.reset()
          try {
            if (!loadProjectBatch(scope)) { setReview(null); setReviewBatchId(undefined) }
          } catch { /* Keep the original review recoverable. */ }
        }}
        // A saved batch resumes only on its button: opening the page never starts it.
        start={review && !savedForDisplay ? () => void submit() : undefined}
        startKey={review}
        next={!review
          ? { label: allocation ? 'Review allocation' : 'Review selected chains', onClick: () => void prepare(), disabled: discard.active }
          : error || savedForDisplay ? { label: 'Resume', onClick: () => void submit(), disabled: discard.active } : null}
      >
        {!review && !allocation ? <ChainPicker label="Apply on" rows={chains.map(([chainId, projectId]) => ({ chainId, name: `${chainName(chainId)}, Project ${projectId}` }))}
          selected={selected} onChange={setSelected} disabled={busy} /> : null}
        <p className="mt-3 text-sm text-smoke-700">
          {isClaim ? 'Each selected chain contributes its live claimable credits. The tokens stay with the same holder.'
            : allocation && !savedForDisplay ? 'Distributes this stage’s unlocked allocation to its original beneficiary.'
              : 'Includes every unlocked stage and beneficiary allocation on the selected chains. Recipients remain unchanged.'}
        </p>
        <ProjectBatchTransactions active={!!batchRun.progress} batch={complete ? batchRun.finished : savedForDisplay} />
        {discard.element}
        <ProjectBatchStartOver batch={savedForDisplay} hidden={busy || complete || discard.active} onDone={startOver} />
      </TxProgress> : null}
    </div>
  )
}
