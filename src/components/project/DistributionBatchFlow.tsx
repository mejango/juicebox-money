'use client'

import { type JBChainId } from '@bananapus/nana-sdk-core'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'react'
import { formatUnits, isAddressEqual, parseUnits, zeroAddress, type Address } from 'viem'
import { useWallet } from '@/hooks/useWallet'
import { TxProgress, type TxConfirmRow } from '@/components/ui/TxProgress'
import { TxError } from '@/components/ui/TxError'
import { ProjectBatchTransactions, useProjectBatchRun } from './ProjectBatchFeedback'
import { useRelayrDiscard } from '@/components/RelayrDiscard'
import { ProjectBatchStartOver } from '@/components/StartOver'
import { chainName } from '@/lib/urn'
import { requireLinkedPairs } from '@/lib/sucker-group'
import { formatRemainingLimit, formatTokenAmount, truncateAddress } from '@/lib/format'
import { payoutSplitAmounts } from '@/lib/payout-availability'
import { ModalShell } from '@/components/ui/ModalShell'
import { invalidatePreparationQueries, preparationStaleTime } from '@/lib/preparation-query'
import { invalidateProjectDisplayQueries } from '@/lib/project-display-cache'
import { isStickyHook, stickyRecipientLabel } from '@/lib/sticky'
import { CALLER_LABEL, isCallerSplit } from '@/lib/splits-types'
import { distributionCall, distributionProjects, matchingPayoutToken, readPayoutOptions, reviewPayout, reviewReserved, reverifyDistribution, verifyDistributionCompletion, type Distribution, type PayoutOptions } from '@/lib/project-distributions'
import { loadProjectBatch, projectBatchScope, type ProjectBatch, type ProjectBatchCall } from '@/lib/project-batch'

type Draft = { token: string; currency: string; amount: string }
const emptyDraft: Draft = { token: '', currency: '', amount: '' }

/**
 * The rows of a review. Once a reserved distribution is confirmed, its rows
 * show the count its receipt distributed (`distributed`, by chain), which can
 * exceed the reviewed one: reserves accrue until the distribution runs.
 */
function distributionReviewRows(distributions: readonly Distribution[], distributed: Readonly<Record<number, bigint>> = {}): TxConfirmRow[] {
  return distributions.flatMap(item => {
    const amount = item.kind === 'payouts' ? item.quote : distributed[item.chainId] ?? item.pending
    const decimals = item.kind === 'payouts' ? item.context.decimals : 18
    const recipientTotal = item.splits.reduce((sum, split) => sum + split.percent, 0)
    const amounts = item.kind === 'payouts'
      ? payoutSplitAmounts(amount, item.splits).amounts
      : item.splits.map(split => amount * BigInt(split.percent) / 1_000_000_000n)
    const leftover = amount - amounts.reduce((total, value) => total + value, 0n)
    return [
      { label: chainName(item.chainId), value: `Project #${item.projectId}, ${formatTokenAmount(amount, decimals)} ${item.symbol}`, strong: true },
      { label: 'Controller', value: item.controller, mono: true },
      ...(item.kind === 'payouts' ? [
        { label: 'Terminal', value: item.terminal, mono: true },
        { label: 'Accounting token', value: `${item.context.token} (${item.context.decimals} decimals)` },
        { label: 'Payout amount', value: `${formatUnits(item.amount, item.context.decimals)} ${payoutCurrency(item.currency, item.context.currency, item.symbol)}` },
        { label: 'Minimum distributed', value: `${formatTokenAmount(item.min, decimals)} ${item.symbol} before payout fees` },
      ] : []),
      ...item.splits.map((split, index) => ({ label: isStickyHook(split.hook, item.chainId) ? stickyRecipientLabel(split, split.beneficiary) : !isAddressEqual(split.hook, zeroAddress) ? `Hook ${split.hook}` : split.projectId > 0n ? `Project #${split.projectId}` : isCallerSplit(split) ? `${CALLER_LABEL} ${item.authority}` : split.beneficiary,
        value: `${formatTokenAmount(amounts[index], decimals)} ${item.symbol} (${split.percent / 10_000_000}%)${item.kind === 'payouts' ? ' before fees' : ''}` })),
      ...(recipientTotal < 1_000_000_000 || leftover > 0n ? [{ label: `Owner ${item.owner}`, value: `${formatTokenAmount(leftover, decimals)} ${item.symbol} remainder${item.kind === 'payouts' ? ' before fees' : ''}` }] : []),
    ]
  })
}

function payoutCurrency(currency: number, tokenCurrency: number, symbol: string) {
  return currency === tokenCurrency ? symbol : currency === 1 ? 'ETH' : currency === 2 ? 'USD' : `currency #${currency}`
}

export function distributionBatchCalls(distributions: readonly Distribution[]): ProjectBatchCall[] {
  return distributions.map(item => ({ ...distributionCall(item), projectId: item.projectId,
    id: `${item.kind}:${item.chainId}:${item.projectId}:${item.kind === 'payouts' ? item.context.token.toLowerCase() : 'reserved'}`,
    context: item }))
}

export function DistributionBatchFlow({ kind, chainId, projectId, chains, homeToken, onDone }: {
  kind: 'payouts' | 'reserved'; chainId: JBChainId; projectId: number; chains: readonly (readonly [number, number])[]; homeToken?: Address; onDone?: () => void
}) {
  const { address, isConnected, openSignIn } = useWallet()
  // Leaving ends the batch's wait for a Safe to execute a call; the call stays submitted.
  const queryClient = useQueryClient()
  const action = kind === 'payouts' ? 'distribute-payouts' : 'distribute-reserved'
  const scope = projectBatchScope(action, chainId, projectId)
  const projectState = useMemo(() => {
    try { return { projects: distributionProjects(chainId, projectId, chains), error: null } }
    catch (err) { return { projects: [], error: err instanceof Error ? err.message : 'Invalid project deployments.' } }
  }, [chainId, projectId, chains])
  const [open, setOpen] = useState(false)
  const [selected, setSelected] = useState<Set<number>>(() => new Set([chainId]))
  const [drafts, setDrafts] = useState<Record<number, Draft>>({})
  const [review, setReview] = useState<Distribution[] | null>(null)
  const [reviewAccount, setReviewAccount] = useState<Address | null>(null)
  const [batch, setBatch] = useState<ProjectBatch | null>(null)
  const batchRun = useProjectBatchRun()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [status, setStatus] = useState<string | null>(null)
  const [complete, setComplete] = useState(false)
  // What each confirmed reserved distribution sent, by chain.
  const [distributed, setDistributed] = useState<Record<number, bigint>>({})
  // Discard abandons the saved batch, so the distributions are reviewed again from live state (ruling R114 (f)).
  const startOver = () => { setError(null); setBatch(null); setReview(null); setReviewAccount(null); setStatus(null) }
  const discard = useRelayrDiscard(() => setError(null), startOver)
  useEffect(() => {
    const saved = loadProjectBatch(scope)
    setBatch(saved?.status === 'pending' ? saved : null)
    setReview(null)
    setReviewAccount(null)
    setSelected(new Set([chainId]))
    setDrafts({})
    setComplete(false)
    setDistributed({})
    setOpen(saved?.status === 'pending')
  }, [scope, chainId])

  const options = useQuery({
    queryKey: ['distributionOptions', kind, projectState.projects, address, open],
    enabled: open && !!address && !batch && !projectState.error,
    staleTime: query => preparationStaleTime(query, query.state.data?.some(row => !!row.error)),
    retry: 1,
    queryFn: () => Promise.all(projectState.projects.map(async project => {
      try {
        return { project, payout: kind === 'payouts' ? await readPayoutOptions(project) : null, reserved: kind === 'reserved' ? await reviewReserved(project, address!) : null, error: null }
      } catch (err) { return { project, payout: null, reserved: null, error: err instanceof Error ? err.message : 'Could not verify this destination.' } }
    })),
  })

  const draftFor = (id: JBChainId, payout: PayoutOptions): Draft => {
    if (drafts[id]) return drafts[id]
    const token = homeToken ? matchingPayoutToken(homeToken, chainId, id) : null
    const context = token ? payout.contexts.find(item => isAddressEqual(item.token, token)) : undefined
    const limit = context?.limits.find(item => item.remaining > 0n)
    return { token: context?.token ?? '', currency: limit ? String(limit.currency) : '', amount: '' }
  }

  const begin = () => {
    if (!isConnected || !address) { openSignIn(); return }
    const saved = loadProjectBatch(scope)
    if (saved?.status === 'pending') setBatch(saved)
    setOpen(true); setComplete(false); setDistributed({}); setError(null)
  }
  const handleReview = async () => {
    if (!address || busy) return
    setBusy(true); setError(null)
    try {
      const saved = loadProjectBatch(scope)
      if (saved?.status === 'pending') { setBatch(saved); return }
      const chosen = projectState.projects.filter(project => selected.has(project.chainId))
      if (!chosen.length) throw new Error('Choose at least one chain.')
      await requireLinkedPairs([chainId, projectId], chosen.map(project => [project.chainId, project.projectId]))
      const destinations = await Promise.all(chosen.map(async project => {
        if (kind === 'reserved') return reviewReserved(project, address)
        const option = options.data?.find(item => item.project.chainId === project.chainId)?.payout
        if (!option) throw new Error(`${chainName(project.chainId)} could not be verified.`)
        const draft = draftFor(project.chainId, option)
        const context = option.contexts.find(item => item.token.toLowerCase() === draft.token.toLowerCase())
        if (!context || !draft.currency || !draft.amount.trim()) throw new Error(`${chainName(project.chainId)}: choose a token, currency and payout amount.`)
        const entered = draft.amount.trim()
        if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/u.test(entered) || (entered.split('.')[1]?.length ?? 0) > context.decimals) {
          throw new Error(`${chainName(project.chainId)}: enter an amount with at most ${context.decimals} decimal places.`)
        }
        const amount = parseUnits(draft.amount.trim(), context.decimals)
        return reviewPayout(project, context.token, amount, Number(draft.currency), address)
      }))
      setReview(destinations)
      setReviewAccount(address)
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not review the distributions.') }
    finally { setBusy(false) }
  }

  const submit = async () => {
    if (!address || busy || (!review && !batch)) return
    if (!batch && (!reviewAccount || !isAddressEqual(address, reviewAccount))) {
      setReview(null); setError('The connected wallet changed. Review the distributions again.'); return
    }
    setBusy(true); setError(null); discard.capture(null)
    // The batch's last line says why it is still pending, such as a scan still reading.
    const reported = { line: null as string | null }
    const sent: Record<number, bigint> = {}
    const verifiedChains = new Set<number>()
    try {
      const result = await batchRun.run({ scope, action, account: address,
        ...(batch ? { calls: batch.calls, expectedBatchId: batch.id } : { calls: distributionBatchCalls(review!), title: kind === 'payouts' ? 'Distribute payouts' : 'Distribute reserved tokens' }),
        reverify: call => reverifyDistribution(call.context as Distribution, address),
        verifyCompletion: async (call, receipt) => {
          const count = verifyDistributionCompletion(call.context as Distribution, receipt)
          if (count !== null) sent[call.chainId] = count
          invalidatePreparationQueries(queryClient, ['distributionOptions'])
          void invalidateProjectDisplayQueries(queryClient, call.chainId)
          verifiedChains.add(call.chainId)
        },
        onProgress: progress => { reported.line = progress.message; setStatus(progress.message) },
      })
      setBatch(result)
      setDistributed(previous => ({ ...previous, ...sent }))
      if (result.status === 'complete') {
        setComplete(true); setStatus(null)
        void queryClient.invalidateQueries({ queryKey: ['readContract'] })
        invalidatePreparationQueries(queryClient, ['distributionOptions'])
        for (const call of result.calls) {
          if (!verifiedChains.has(call.chainId)) void invalidateProjectDisplayQueries(queryClient, call.chainId)
        }
        onDone?.()
      }
      else setStatus(reported.line ?? 'Some distributions are still pending. Resume this saved review to check them.')
    } catch (err) {
      const saved = loadProjectBatch(scope)
      setBatch(saved?.status === 'pending' ? saved : null)
      if (!saved) { setReview(null); setReviewAccount(null); setStatus(null) }
      setError(err instanceof Error ? err.message : 'Could not complete the distributions.')
      discard.capture(err)
    } finally { setBusy(false) }
  }

  const reviewed = batch?.calls.map(call => call.context as Distribution) ?? review
  const title = kind === 'payouts' ? 'Distribute payouts' : 'Distribute reserved tokens'
  if (projectState.error) return <TxError error={projectState.error} />
  const footer = (
    <div className="flex flex-wrap justify-end gap-2">
      <button type="button" className="btn-secondary min-h-9 px-3 text-sm" disabled={busy} onClick={() => setOpen(false)}>Cancel</button>
      <button type="button" className="btn-primary min-h-9 px-3 text-sm" disabled={busy || options.isLoading} onClick={() => void handleReview()}>
        {busy ? 'Reviewing…' : 'Review selected distributions'}
      </button>
    </div>
  )
  const fields = open && !reviewed && (
    <div className="space-y-4">
      {projectState.projects.map(project => {
        const option = options.data?.find(item => item.project.chainId === project.chainId)
        const payout = option?.payout
        const draft = payout ? draftFor(project.chainId, payout) : emptyDraft
        const context = payout?.contexts.find(item => item.token.toLowerCase() === draft.token.toLowerCase())
        const line = context?.limits.find(item => String(item.currency) === draft.currency)
        const currency = context && line ? payoutCurrency(line.currency, context.currency, context.symbol) : ''
        const available = line?.available
        const chain = chainName(project.chainId)
        const updateDraft = (next: Draft) => setDrafts(previous => ({ ...previous, [project.chainId]: next }))
        return <fieldset key={project.chainId} aria-label={chain} className="min-w-0 space-y-3 rounded-xl border border-smoke-200 p-4">
          <label className="flex items-center gap-2 text-sm font-medium">
            <input type="checkbox" checked={selected.has(project.chainId)} disabled={busy || (!!option?.error && !selected.has(project.chainId))} onChange={() => setSelected(previous => {
              const next = new Set(previous)
              if (next.has(project.chainId)) next.delete(project.chainId)
              else next.add(project.chainId)
              return next
            })} />
            {chain} <span className="font-normal text-smoke-600">Project #{project.projectId}</span>
          </label>
          {!option ? <p className="text-xs text-smoke-600">Reading this destination…</p> : option.error ? <p className="text-xs text-red-700">{option.error}</p> : option.reserved ? <p className="text-sm">{formatTokenAmount(option.reserved.pending)} {option.reserved.symbol} pending</p> : null}
          {selected.has(project.chainId) && payout && (
            <div className="grid gap-4 border-t border-smoke-200 pt-4 sm:grid-cols-2">
              <label className="min-w-0 text-sm font-medium">Accounting token
                <select aria-label={`Accounting token on ${chain}`} className="input-well select-caret mt-1 block min-h-11 w-full px-3 pr-9 text-base" value={draft.token} disabled={busy} onChange={event => {
                  const next = payout.contexts.find(item => item.token === event.target.value)
                  updateDraft({ token: event.target.value, currency: String(next?.limits.find(item => item.remaining > 0n)?.currency ?? ''), amount: '' })
                }}>
                  <option value="">Choose a token</option>
                  {payout.contexts.map(item => {
                    const ambiguous = payout.contexts.some(other => other.token !== item.token && other.symbol.toLowerCase() === item.symbol.toLowerCase())
                    return <option key={item.token} value={item.token} title={item.token}>{ambiguous ? `${item.symbol} (${truncateAddress(item.token)})` : item.symbol}</option>
                  })}
                </select>
              </label>
              <label className="min-w-0 text-sm font-medium">Payout currency
                <select aria-label={`Payout currency on ${chain}`} className="input-well select-caret mt-1 block min-h-11 w-full px-3 pr-9 text-base" value={draft.currency} disabled={busy || !context} onChange={event => updateDraft({ ...draft, currency: event.target.value, amount: '' })}>
                  <option value="">Choose a currency</option>
                  {context?.limits.filter(item => item.amount > 0n).map(item => <option key={item.currency} value={item.currency}>{payoutCurrency(item.currency, context.currency, context.symbol)}</option>)}
                </select>
              </label>
              <div className="min-w-0 sm:col-span-2">
                <div className="flex items-baseline justify-between gap-2">
                  <label htmlFor={`payout-amount-${project.chainId}`} className="text-sm font-medium">Amount{currency && ` (${currency})`}</label>
                  {line && <button type="button" className="text-sm font-medium text-bluebs-700 underline disabled:text-smoke-500" disabled={busy || !available || available.amount === 0n} onClick={() => {
                    if (available && context) updateDraft({ ...draft, amount: formatUnits(available.amount, context.decimals) })
                  }}>Distribute all</button>}
                </div>
                <input id={`payout-amount-${project.chainId}`} aria-label={`Payout amount on ${chain}`} type="text" inputMode="decimal" placeholder="0" className="input-well mt-1 min-h-11 w-full px-3 text-base" value={draft.amount} disabled={busy || !line} onChange={event => updateDraft({ ...draft, amount: event.target.value })} />
              </div>
              {context && line && <dl className="grid gap-3 rounded-lg bg-smoke-50 p-3 text-sm sm:col-span-2 sm:grid-cols-2">
                <div><dt className="text-xs text-smoke-600">Token balance</dt><dd className="break-words font-medium">{formatTokenAmount(context.balance, context.decimals)} {context.symbol}</dd></div>
                <div><dt className="text-xs text-smoke-600">Remaining payout limit</dt><dd className="break-words font-medium">{formatRemainingLimit(line, context.decimals, currency)}</dd></div>
              </dl>}
              {line && !available && <p className="text-xs text-smoke-600 sm:col-span-2">The available amount could not be verified.</p>}
            </div>
          )}
        </fieldset>
      })}
      <TxError error={error} />
    </div>
  )
  return <div className="mt-4 space-y-3">
    <button type="button" className="btn-secondary min-h-[40px] px-4 text-sm" disabled={busy} onClick={begin}>{batch?.status === 'pending' ? 'Resume' : title}</button>
    {fields && (kind === 'payouts'
      ? <ModalShell title={title} subtitle="Choose the chains to distribute on." onClose={() => setOpen(false)} busy={busy} footer={footer}>{fields}</ModalShell>
      : <div className="space-y-4"><p className="text-sm text-smoke-700">Choose the chains to distribute on.</p>{fields}{footer}</div>)}
    {open && reviewed ? <TxProgress {...batchRun.txProgress} open title={complete ? 'Distributions confirmed' : batch?.status === 'pending' ? 'Resume saved distributions' : 'Confirm distributions'} rows={distributionReviewRows(reviewed, complete ? distributed : {})} steps={reviewed.map((item, index) => ({
      title: complete ? chainName(item.chainId) : `${title} on ${chainName(item.chainId)}`,
      ...(batch?.completedIds?.includes(batch.calls[index].id) ? { state: 'complete' as const, status: 'Confirmed' } : {}),
    }))} activeIndex={busy ? 0 : -1} busy={busy} complete={complete} status={batchRun.progress ? undefined : status} error={discard.active ? null : error} onClose={() => { if (busy) return; setOpen(false); discard.reset(); if (!batch || batch.status === 'complete') { setReview(null); setBatch(null) } }} start={batch?.status === 'pending' ? undefined : () => void submit()} next={!complete && !busy ? { label: batch?.status === 'pending' ? 'Resume saved distributions' : 'Try again', onClick: () => void submit(), disabled: discard.active } : null}><ProjectBatchTransactions active={!!batchRun.progress} batch={batch} />
        {discard.element}
        <ProjectBatchStartOver batch={batch} hidden={busy || discard.active} onDone={startOver} /></TxProgress> : null}
  </div>
}
