'use client'

import { PaymentProcessingArtwork } from './PaymentProcessingArtwork'
import { SavedAttemptFromError } from '@/components/ui/SavedAttemptFromError'
import { transactionMessage } from '@/lib/transaction-message'
import type { JBChainId } from '@bananapus/nana-sdk-core'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { isAddress, zeroAddress, type Address, type PublicClient } from 'viem'
import { usePublicClient } from 'wagmi'
import { ChainIcon } from '@/components/ChainIcon'
import { ChainPillButton } from '@/components/ui/ChainPillButton'
import { AddressField } from '@/components/create/AddressField'
import { ChipButton } from '@/components/create/ui'
import { AddressLink } from '@/components/ui/AddressLink'
import { ModalShell } from '@/components/ui/ModalShell'
import { TxProgress, type TxConfirmRow } from '@/components/ui/TxProgress'
import { TxError } from '@/components/ui/TxError'
import { useUnmountSignal } from '@/hooks/useUnmountSignal'
import { useWallet } from '@/hooks/useWallet'
import { resolvedAddress } from '@/lib/ens'
import { draftFileName, type CreateDraft } from '@/lib/draft'
import { truncateAddress } from '@/lib/format'
import { getProjectPayers, type BsProjectPayer } from '@/lib/bendystraw'
import {
  buildProjectDraftExport,
  type ExportProjectProfile,
} from '@/lib/project-draft-export'
import { useCopy } from '@/hooks/useCopy'
import { RELAYR_SIGNING_INTRO } from '@/lib/tx-lines'
import { chainName } from '@/lib/urn'
import { requireLinkedPairs } from '@/lib/sucker-group'
import { useProjectTokenSymbol } from '@/hooks/useProjectTokenSymbol'
import { explorerAddressUrl, explorerTxUrl } from '@/lib/chainDisplay'
import { TxSteps } from '@/components/ui/TxSteps'
import { RelayrPaymentProgress } from '@/components/ui/RelayrPaymentProgress'
import { rawRelayrFunding } from '@/lib/raw-relayr-lifecycle'
import type { RelayrProgress } from '@/lib/relayr'
import { StartOver } from '@/components/StartOver'
import { buildPayerDeploymentReview, canStartOverPayerDeployment, finishPayerDeployment, loadPayerDeployment, payerDeploymentScope, runPayerDeployments, startOverPayerDeployment, type PayerDeploymentSession } from '@/lib/payer-relayr'

/**
 * Extras tab: export a verified create-flow draft, plus the payer-address
 * deployer (tx #32, JBProjectPayerDeployer.deployProjectPayer).
 */

type ExtrasTabProps = {
  chainId: JBChainId
  projectId: number
  isRevnet: boolean
  profile: ExportProjectProfile
  /** Per-chain deployments: [chainId, projectId] — sibling ids can differ. */
  chains: [number, number][]
  /** Per-chain project owner or revnet operator. */
  authorities: [number, string | null | undefined][]
  deploymentCheck?: ReactNode
}

export function ExtrasTab(props: ExtrasTabProps) {
  return (
    <div className="space-y-5">
      <ProjectDraftExportCard {...props} />
      <PayerAddressCard
        chainId={props.chainId}
        projectId={props.projectId}
        chains={props.chains}
      />
      {props.deploymentCheck ? (
        <div className="card p-5">
          <h2 className="font-agrandir text-lg font-medium">Deployment</h2>
          <p className="mt-2 text-sm leading-relaxed text-smoke-700">
            Check this project&apos;s deployment and data availability.
          </p>
          {props.deploymentCheck}
        </div>
      ) : null}
    </div>
  )
}

function ProjectDraftExportCard({
  chainId,
  projectId,
  isRevnet,
  profile,
  chains,
  authorities,
}: ExtrasTabProps) {
  const client = usePublicClient({ chainId }) as PublicClient | undefined
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<{
    kind: 'idle' | 'success' | 'error'
    text: string
  }>({ kind: 'idle', text: '' })
  /** A reconstructed draft whose warnings wait for a second, explicit confirmation. */
  const [pending, setPending] = useState<{ warnings: string[]; draft: CreateDraft } | null>(null)

  const save = async (draft: CreateDraft) => {
    let text: string
    try {
      text = (await import('@/lib/jb-draft')).writeJbDraftFile(draft)
    } catch (e) {
      setStatus({ kind: 'error', text: e instanceof Error ? e.message : 'Export failed.' })
      return
    }
    const url = URL.createObjectURL(
      new Blob([text], {
        type: 'application/json',
      }),
    )
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = draftFileName(profile.name)
    anchor.click()
    URL.revokeObjectURL(url)
    setStatus({
      kind: 'success',
      text: 'Exported .jb. Import it from Start a project to review and edit.',
    })
  }

  const download = async () => {
    if (!client || busy) return
    setBusy(true)
    setStatus({ kind: 'idle', text: 'Verifying live rules, funds, and splits…' })
    try {
      const authorityByChain = Object.fromEntries(
        authorities.flatMap(([id, authority]) =>
          authority ? [[id, authority]] : [],
        ),
      )
      const result = await buildProjectDraftExport({
        client,
        chainId,
        projectId,
        isRevnet,
        profile,
        chains: chains.map(([id]) => id),
        authorityByChain,
      })
      if (result.warnings.length) {
        setPending({ warnings: result.warnings, draft: result.draft })
        setStatus({ kind: 'idle', text: '' })
        return
      }
      await save(result.draft)
    } catch (error) {
      setStatus({
        kind: 'error',
        text:
          error instanceof Error
            ? error.message
            : 'Could not safely reconstruct this project.',
      })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="card p-5">
      <h2 className="font-agrandir text-lg font-medium">Export deployment</h2>
      <p className="mt-2 text-sm leading-relaxed text-smoke-700">
        Download this project&apos;s setup as a .jb file. Import it from Start
        a project to review, edit and deploy it again.
      </p>
      {status.text ? (
        <p
          className={`mt-3 text-sm ${
            status.kind === 'error'
              ? 'text-red-700'
              : status.kind === 'success'
                ? 'text-green-700'
                : 'text-smoke-700'
          }`}
        >
          {status.text}
        </p>
      ) : null}
      {pending ? (
        <div className="mt-4">
          <div className="callout callout-warning space-y-2">
            {pending.warnings.map(warning => <p key={warning}>{warning}</p>)}
          </div>
          <p className="mt-3 text-sm font-medium text-ink">Export this editable .jb anyway?</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => { void save(pending.draft); setPending(null) }}
              className="btn-secondary min-h-[40px] px-4 text-sm"
            >
              Export anyway
            </button>
            <button
              type="button"
              onClick={() => { setPending(null); setStatus({ kind: 'idle', text: 'Cancelled' }) }}
              className="btn-secondary min-h-[40px] px-4 text-sm"
            >
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => void download()}
          disabled={busy || !client}
          className="btn-secondary mt-4 min-h-[40px] px-4 text-sm disabled:opacity-50"
        >
          {busy ? 'Verifying…' : 'Export .jb'}
        </button>
      )}
    </div>
  )
}

/** Permissionless payer deployments share frozen settings across explicitly selected project chains. */
function PayerAddressCard({ chainId, projectId, chains }: {
  chainId: JBChainId
  projectId: number
  chains: [number, number][]
}) {
  const { isConnected, address, openSignIn } = useWallet()
  // Leaving ends a wait for a Safe to execute a deployment; it stays submitted.
  const flowSignal = useUnmountSignal()
  const { data: ownToken } = useProjectTokenSymbol(chainId, projectId)
  const beneficiaryLabel = `${ownToken?.symbol || 'Token'} beneficiary`
  const projects = useMemo(() => [
    [chainId, projectId] as [number, number],
    ...chains.filter(([id]) => id !== chainId),
  ], [chains, chainId, projectId])
  const scope = payerDeploymentScope(projects)
  const [selectedChains, setSelectedChains] = useState<number[]>([chainId])
  const [addToBalance, setAddToBalance] = useState(false)
  const [beneficiary, setBeneficiary] = useState('')
  const [memo, setMemo] = useState('')
  const [memoOpen, setMemoOpen] = useState(false)
  const [editable, setEditable] = useState(false)
  const [adminInput, setAdminInput] = useState('')
  const [flowError, setFlowError] = useState<string | null>(null)
  /** A saved payer send the SDK's recovery is showing: its held line and exit, or its one check. */
  const [savedShown, setSavedShown] = useState<unknown>(null)
  const [review, setReview] = useState<PayerDeploymentSession | null>(null)
  const [session, setSession] = useState<PayerDeploymentSession | null>(null)
  const [relay, setRelay] = useState<{ id: string; event: RelayrProgress }>()
  const [dialogOpen, setDialogOpen] = useState(false)
  const [busy, setBusy] = useState(false)

  const { data: payerRows = [], isLoading: payersLoading, isError: payersError,
    isFetching: payersFetching, refetch: refetchPayers } = useQuery({
    queryKey: ['projectPayers', ...projects.flat()],
    queryFn: ({ signal }) => getProjectPayers(projects, { signal }), enabled: projects.length > 0, staleTime: 30_000, retry: 1,
  })

  useEffect(() => {
    setReview(null)
    setSelectedChains([chainId])
    try { setSession(loadPayerDeployment(scope)) }
    catch (error) { setFlowError(error instanceof Error ? error.message : 'The saved payer deployment could not be read.') }
  }, [scope, chainId])

  const invalidate = () => { setReview(null); setFlowError(null) }
  const handleReview = async () => {
    if (busy || session) return
    if (!isConnected || !address) { openSignIn(); return }
    setFlowError(null)
    const beneficiaryAddress = beneficiary.trim() ? resolvedAddress(beneficiary.trim()) : zeroAddress
    if (!beneficiaryAddress) {
      setFlowError('Enter a valid beneficiary address or ENS name, or leave it empty.')
      return
    }
    const owner = editable ? (adminInput.trim() ? resolvedAddress(adminInput.trim()) : address) : zeroAddress
    if (!owner) { setFlowError('Enter a valid admin address or ENS name.'); return }
    setBusy(true)
    try {
      await requireLinkedPairs([chainId, projectId], projects.filter(([id]) => selectedChains.includes(id)))
      setReview(buildPayerDeploymentReview({ projects, selectedChainIds: selectedChains, account: address,
        beneficiary: beneficiaryAddress, owner, memo: memo.trim(), addToBalance }))
    } catch (error) { setFlowError(error instanceof Error ? error.message : 'Could not review the payer addresses.') }
    finally { setBusy(false) }
  }
  const run = async (frozen: PayerDeploymentSession) => {
    if (busy) return
    if (!address || address.toLowerCase() !== frozen.account.toLowerCase()) {
      setReview(null)
      setFlowError('Your connected account changed — review the deploy again.')
      return
    }
    setBusy(true)
    setFlowError(null)
    setRelay(undefined)
    try {
      // The review dialog stays open through signing and payment; the saved view takes over once the run ends.
      const result = await runPayerDeployments(frozen, setSession, flowSignal(), event => setRelay({ id: frozen.id, event }))
      setSession(result)
      setReview(null)
      await refetchPayers()
    } catch (error) {
      setSavedShown(error)
      setFlowError(error instanceof Error ? error.message : 'The payer deployments remain unresolved.')
      try { const saved = loadPayerDeployment(scope); setSession(saved); if (saved) setReview(null) } catch { /* Keep the last in-memory recovery view. */ }
    } finally { setBusy(false) }
  }
  const resetAll = async () => {
    try {
      if (session) await finishPayerDeployment(session.scope, session.id)
      setSession(null)
      setReview(null)
      setFlowError(null)
    } catch (error) { setFlowError(error instanceof Error ? error.message : 'Resolve the existing deployments first.') }
  }
  const complete = session?.phase === 'complete'
  const funding = session?.transport === 'relayr' ? rawRelayrFunding(session) : null
  const directOutcome = busy && session?.transport !== 'relayr'
    ? session?.outcomes.find(outcome => outcome.state !== 'verified') : undefined
  const liveRelay = busy && session?.id === relay?.id ? relay?.event : undefined

  return (
    <div className="card p-5">
      <h2 className="font-agrandir text-lg font-medium">Payer address</h2>
      <p className="mt-2 text-sm leading-relaxed text-smoke-700">
        Get a dedicated address that pays this project whenever someone sends ETH to it — no app needed.
        Sending other tokens to it directly doesn&apos;t work. Anyone can create any number of payer addresses.
      </p>
      <button type="button" onClick={() => setDialogOpen(true)} className="btn-secondary mt-4 min-h-[40px] px-4 text-sm">
        {session && !complete ? 'Resume payer deployment' : 'Create payer address'}
      </button>
      {session && !complete ? <p className="mt-3 text-sm text-smoke-700">A saved deployment is {session.phase.replaceAll('-', ' ')}. Resume it to check the original addresses.</p> : null}
      {!dialogOpen && flowError ? <TxError error={flowError} className="mt-3 text-sm text-red-700" /> : null}
      {!dialogOpen ? <SavedAttemptFromError error={savedShown} onDone={() => { setSavedShown(null); setFlowError(null) }} /> : null}
      {dialogOpen ? (
        <ModalShell title="Create payer address" subtitle="Choose the project chains that need a payer address." onClose={() => setDialogOpen(false)} busy={busy}>
          <div>
            {session ? (
              <>
                <p className="text-sm text-smoke-700">Saved payer settings: {session.calls[0].addToBalance ? 'Add to balance' : 'Pay'}.
                  {' '}Admin: {session.calls[0].owner === zeroAddress ? 'None (immutable)' : session.calls[0].owner}.
                  {' '}Beneficiary: {session.calls[0].beneficiary === zeroAddress ? 'Whoever sends the ETH' : session.calls[0].beneficiary}.</p>
                {liveRelay && !complete ? <TxSteps steps={[]} activeIndex={-1}
                  relayrProgress={{ event: liveRelay, callIndexes: [] }} intro="One network payment covers these payer deployments." /> :
                  funding && !complete ? <RelayrPaymentProgress {...funding} stopped={!busy} receiptConfirmed={funding.paymentStatus === 'confirmed'} /> : null}
                {complete && funding && explorerTxUrl(funding.paymentChainId, funding.paymentHash) ? <a
                  href={explorerTxUrl(funding.paymentChainId, funding.paymentHash)!} target="_blank" rel="noreferrer"
                  className="mt-2 block text-xs underline">{funding.paymentStatus === 'reverted' ? 'Reverted fee transaction' : 'Fee transaction'} on {chainName(funding.paymentChainId)}</a> : null}
                {session.outcomes.map((outcome, index) => (
                  <div key={outcome.chainId} className="mt-4 rounded-xl border border-smoke-200 p-3">
                    {outcome === directOutcome && outcome.state === 'submitted' && outcome.hash && outcome.hash !== outcome.safeProposalHash ? <PaymentProcessingArtwork /> : null}
                    <p className="text-sm font-medium">{chainName(outcome.chainId)}, project #{session.calls[index].projectId}, {outcome.state}</p>
                    {outcome.state === 'verified' && outcome.payer ? (
                      <PayerDeployedPanel payer={outcome.payer} chainId={outcome.chainId}
                        txUrl={outcome.hash ? explorerTxUrl(outcome.chainId, outcome.hash) : null}
                        onReset={complete ? resetAll : undefined} />
                    ) : outcome.hash && explorerTxUrl(outcome.chainId, outcome.hash) ? (
                      <a href={explorerTxUrl(outcome.chainId, outcome.hash)!} target="_blank" rel="noreferrer" className="mt-2 inline-flex text-xs underline">View original transaction</a>
                    ) : <p className="mt-1 text-xs text-smoke-700">{outcome.safeProposalHash ? `Safe proposal ${outcome.safeProposalHash}` : outcome.state === 'sending' ? 'The wallet may have submitted this deployment. Its hash is unavailable.' : 'This address has not been verified yet.'}</p>}
                    {outcome.error ? <p className="mt-1 text-xs text-red-700">{transactionMessage(outcome.error)}</p> : null}
                  </div>
                ))}
                {session.quote ? <details className="mt-3 text-xs text-smoke-700">
                  <summary className="cursor-pointer underline">Deployment details</summary>
                  <span className="break-all">Bundle {session.quote.bundle_uuid}</span>
                </details> : null}
                {!complete ? <button type="button" disabled={busy} onClick={() => void run(session)} className="btn-primary mt-4 min-h-[44px] px-5 text-sm">
                  {busy ? 'Checking deployments…' : session.phase === 'quoted' || session.phase === 'reviewed' ? 'Resume' : 'Check deployment status'}
                </button> : null}
                {!busy && canStartOverPayerDeployment(session) ? <div className="mt-3"><StartOver state="ready" drop={() => startOverPayerDeployment(session.id)}
                  onDone={() => { setSession(null); setReview(null); setFlowError(null); setSavedShown(null) }} /></div> : null}
              </>
            ) : (
              <>
                <span className="field-label">Behavior</span>
                <div role="group" aria-label="Behavior" className="mt-1.5 flex flex-wrap gap-2">
                  <ChipButton active={!addToBalance} onClick={() => { setAddToBalance(false); invalidate() }} disabled={busy}>Pay</ChipButton>
                  <ChipButton active={addToBalance} onClick={() => { setAddToBalance(true); invalidate() }} disabled={busy}>Add to balance</ChipButton>
                </div>
                <p className="mt-1.5 text-xs text-smoke-700">{addToBalance ? 'Adds funds to the project without minting any tokens.' : 'Pays the project and mints its tokens to the beneficiary.'}</p>
                {!addToBalance ? <div className="mt-4"><span className="field-label">{beneficiaryLabel}</span>
                  <AddressField value={beneficiary} onChange={value => { setBeneficiary(value); invalidate() }} disabled={busy}
                    placeholder="0x… or name.eth (optional)" ariaLabel={beneficiaryLabel} className="mt-1.5" compact />
                  <p className="mt-1.5 text-xs text-smoke-700">Leave empty and whoever sends the ETH gets the tokens.</p>
                </div> : null}
                <label className="mt-4 flex items-center gap-2.5 text-sm text-ink">
                  <input type="checkbox" checked={memoOpen} disabled={busy} onChange={e => { setMemoOpen(e.target.checked); if (!e.target.checked) setMemo(''); invalidate() }} />
                  Attach a memo to every payment
                </label>
                {memoOpen ? <input type="text" value={memo} onChange={e => { setMemo(e.target.value.slice(0, 256)); invalidate() }} disabled={busy}
                  placeholder="Memo" aria-label="Memo" className="input-well mt-2 min-h-[40px] w-full px-3 text-sm" /> : null}
                <label className="mt-4 flex items-start gap-2.5 text-sm text-ink">
                  <input type="checkbox" checked={editable} disabled={busy} onChange={e => { setEditable(e.target.checked); invalidate() }} className="mt-0.5" />
                  <span>Let me edit this later<span className="mt-0.5 block text-xs leading-relaxed text-smoke-700">
                    {editable ? 'The admin can later change the destination project, behavior, beneficiary, and memo. It never receives the payments.' : 'Off by default: the settings above are permanent once deployed.'}
                  </span></span>
                </label>
                {editable ? <div className="mt-3"><span className="field-label">Address admin</span>
                  <AddressField value={adminInput} onChange={value => { setAdminInput(value); invalidate() }} disabled={busy} placeholder="0x… or name.eth" ariaLabel="Address admin" className="mt-1.5" compact />
                  <p className="mt-1.5 text-xs text-smoke-700">Leave empty to use your connected wallet.</p>
                </div> : null}
                <fieldset className="mt-4"><legend className="field-label">Deploy on</legend>
                  <div className="mt-2 flex flex-wrap gap-2">{projects.map(([id, pid]) => {
                    const selected = selectedChains.includes(id)
                    return <ChainPillButton key={id} chainId={id as JBChainId} selected={selected} disabled={busy}
                      ariaLabel={`Deploy on ${chainName(id)} project #${pid}`}
                      onClick={() => { setSelectedChains(current => selected ? current.filter(value => value !== id) : [...current, id]); invalidate() }}>
                      {chainName(id)}, project #{pid}
                    </ChainPillButton>
                  })}</div>
                </fieldset>
                <p className="mt-2 text-xs text-smoke-700">Each selected chain gets its own payer address.</p>
                <button onClick={() => void handleReview()} disabled={busy} className="btn-primary mt-4 min-h-[44px] px-5 text-sm">{busy && !review ? 'Checking…' : isConnected ? 'Deploy payer address' : 'Sign in to continue'}</button>
              </>
            )}
            <TxError error={flowError} className="mt-2 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-700" />
            <SavedAttemptFromError error={savedShown} onDone={() => { setSavedShown(null); setFlowError(null) }} />
          </div>
        </ModalShell>
      ) : null}
      {review ? <TxProgress open title="Confirm deploy" rows={payerReviewRows(review)}
        steps={review.calls.map(call => ({ key: String(call.chainId), title: `Deploy on ${chainName(call.chainId)}` }))}
        relayrProgress={busy && relay?.id === review.id ? { event: relay.event, callIndexes: review.calls.map((_, index) => index) } : undefined}
        stepsIntro={review.transport === 'relayr' && review.calls.length > 1 ? RELAYR_SIGNING_INTRO : undefined}
        activeIndex={busy ? (session?.id === review.id ? session.outcomes.filter(outcome => outcome.state === 'verified').length : 0) : -1} busy={busy} complete={false}
        error={flowError} onClose={() => { if (!busy) setReview(null) }}
        start={() => void run(review)}
        next={!!flowError && !busy ? { label: 'Try again', onClick: () => void run(review) } : null}>
        <p className="text-xs text-smoke-700">{review.calls[0].owner === zeroAddress ? 'These settings can never be changed.' : `${truncateAddress(review.calls[0].owner)} can change these settings later.`}</p>
      </TxProgress> : null}
      <PayerAddressList rows={payerRows} isLoading={payersLoading} isError={payersError} isFetching={payersFetching} />
    </div>
  )
}

function payerReviewRows(review: PayerDeploymentSession): TxConfirmRow[] {
  const settings = review.calls[0]
  const rows: TxConfirmRow[] = [
    { label: 'Behavior', value: settings.addToBalance ? 'Add to balance' : 'Pay', strong: true },
    ...review.calls.map(call => ({ label: chainName(call.chainId), value: `Project #${call.projectId}` })),
    { label: 'Execution', value: review.transport === 'relayr' ? 'One payment; choose where to pay next' : 'Confirm each chain in sequence' },
  ]
  if (!settings.addToBalance) rows.push({ label: 'Tokens go to', value: settings.beneficiary === zeroAddress ? 'Whoever sends the ETH' : settings.beneficiary })
  if (settings.memo) rows.push({ label: 'Memo', value: settings.memo })
  rows.push({ label: 'Admin', value: settings.owner === zeroAddress ? 'None' : settings.owner })
  return rows
}

function payerUsd(value: string): string {
  try {
    const raw = BigInt(value.split('.')[0])
    const cents = (raw + 5_000_000_000_000_000n) / 10_000_000_000_000_000n
    const dollars = cents / 100n
    const remainder = (cents % 100n).toString().padStart(2, '0')
    return `$${dollars.toLocaleString('en-US')}.${remainder}`
  } catch {
    return '$0.00'
  }
}

function payerCounts(row: BsProjectPayer): string {
  const parts: string[] = []
  if (row.paymentsCount) parts.push(`${row.paymentsCount} pay`)
  if (row.addToBalanceCount) {
    parts.push(`${row.addToBalanceCount} balance`)
  }
  return parts.length ? parts.join(' | ') : 'No payments yet'
}

function PayerAddressList({
  rows,
  isLoading,
  isError,
  isFetching,
}: {
  rows: BsProjectPayer[]
  isLoading: boolean
  isError: boolean
  isFetching: boolean
}) {
  return (
    <section className="mt-6 border-t border-smoke-200 pt-5">
      <h3 className="text-sm font-semibold text-ink">
        Deployed payer addresses
      </h3>
      <p className="mt-1 text-xs leading-relaxed text-smoke-700">
        Reuse an existing address or review how much each one has facilitated.
      </p>
      {isFetching && !isLoading ? (
        <p className="mt-2 text-xs text-smoke-700" role="status">
          Refreshing indexed payer addresses…
        </p>
      ) : null}
      {isLoading ? (
        <p className="mt-4 text-sm text-smoke-700">Loading payer addresses…</p>
      ) : isError ? (
        <p className="mt-4 text-sm text-smoke-700">
          Could not load payer addresses from Bendystraw.
        </p>
      ) : rows.length === 0 ? (
        <p className="mt-4 text-sm text-smoke-700">
          No deployed payer addresses indexed yet.
        </p>
      ) : (
        <div className="mt-4 divide-y divide-smoke-200 border-y border-smoke-200">
          {rows.map(row => (
            <div
              key={`${row.chainId}-${row.address}`}
              className="grid gap-3 py-3 text-sm sm:grid-cols-[8rem_1fr_10rem_8rem] sm:items-start"
            >
              <div className="flex items-center gap-2">
                <ChainIcon chainId={row.chainId} size={16} />
                <span>{chainName(row.chainId)}</span>
              </div>
              <div className="min-w-0 font-mono text-xs">
                {isAddress(row.address) ? (
                  <AddressLink
                    explorer
                address={row.address}
                    chainId={row.chainId}
                    className="text-ink"
                  />
                ) : (
                  <span className="break-all">{row.address}</span>
                )}
              </div>
              <div>
                <p>{row.defaultAddToBalance ? 'Add to balance' : 'Pay'}</p>
                <p className="mt-0.5 text-xs text-smoke-700">
                  {payerCounts(row)}
                </p>
              </div>
              <div className="sm:text-right">
                <p>{payerUsd(row.totalFacilitatedUsd)}</p>
                <p className="mt-0.5 text-xs text-smoke-700">Facilitated</p>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  )
}

/** Success panel: the deployed payer address, ready to copy and share. */
function PayerDeployedPanel({
  payer,
  chainId,
  txUrl,
  onReset,
}: {
  payer: Address | null
  chainId: JBChainId
  txUrl: string | null
  onReset?: () => void
}) {
  const { state: copyState, copy } = useCopy()

  return (
    <div className="mt-3">
      <p className="text-sm font-medium text-ink">
        Payer address deployed. Anyone who sends ETH to it pays this project.
      </p>
      {payer ? (
        <div className="mt-3">
          <span className="field-label">Send ETH to</span>
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            <code className="break-all rounded-lg border border-smoke-200 px-3 py-2 font-mono text-xs text-ink">
              {payer}
            </code>
            <button
              type="button"
              onClick={() => copy(payer)}
              className="btn-secondary px-2.5 py-1 text-[11px]"
            >
              {copyState === 'copied' ? 'Copied' : copyState === 'failed' ? "Couldn't copy" : 'Copy'}
            </button>
          </div>
        </div>
      ) : (
        <p className="mt-2 text-sm text-smoke-700">
          The new address will show on the transaction&apos;s explorer page.
        </p>
      )}
      <div className="mt-3 flex gap-3 text-sm font-semibold">
        {payer && explorerAddressUrl(chainId, payer) ? (
          <a
            href={explorerAddressUrl(chainId, payer)!}
            target="_blank"
            rel="noopener noreferrer"
            className="text-bluebs-600 underline underline-offset-2 hover:text-bluebs-700"
          >
            View on explorer
          </a>
        ) : null}
        {txUrl ? (
          <a
            href={txUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="text-bluebs-600 underline underline-offset-2 hover:text-bluebs-700"
          >
            View transaction
          </a>
        ) : null}
        {onReset ? <button onClick={onReset} className="text-smoke-700 hover:text-ink">
          Deploy another
        </button> : null}
      </div>
    </div>
  )
}
