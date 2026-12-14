'use client'

import { useState } from 'react'
import { decimalOk } from '@/lib/decimal'
import { resolvedAddress } from '@/lib/ens'
import { toLocalDateTimeInput, truncateAddress } from '@/lib/format'
import { chainName } from '@/lib/urn'
import { ChainIcon } from '@/components/ChainIcon'
import { AddressField, ProjectIdField } from './AddressField'
import { AddButton, Piped } from './ui'
import { chainsWithoutLpSplitHook } from '@/lib/launch'
import { DateTimeField } from '@/components/ui/DateTimeField'
import {
  STICKY_MAX_CRITERIA_WEEKS,
  chainsWithoutSticky,
  stickyGroupDraftError,
  type StickyGroupDraft,
} from '@/lib/sticky'
import { StickyTokenStatus } from './StickyTokenStatus'
import { CALLER_LABEL, walletSplitDestination } from '@/lib/splits-types'

/**
 * Shared split-row editor for reserved tokens, routed payouts, and item
 * sale splits. Each row picks a recipient type first (website/ parity):
 * an address (ENS names resolve), a project (which also needs a token
 * beneficiary), or a split hook: the Market maker, Sticky holders (a Sticky
 * token plus a holder group), or a custom hook. On multichain launches every row can override its recipient
 * per chain, in case the same address doesn't represent the entity
 * everywhere. Percentages are out of 100 of the bucket being split; any
 * unallocated remainder goes to the owner.
 */

export type SplitsMode = 'percent' | 'amount'

export type DraftSplit = {
  id: string
  /** Percent (0–100) in 'percent' mode; a currency amount in 'amount' mode. */
  value: string
  /**
   * 'caller' pays whoever sends the distribution: the split is encoded with no
   * beneficiary, project or hook. Payouts and reserved tokens only.
   */
  kind: 'address' | 'project' | 'hook' | 'caller'
  /** The receiving address ('address' kind) — 0x… or an ENS name. */
  recipient: string
  /** The receiving project id ('project' kind). */
  projectId: string
  /**
   * Who receives the paid project's tokens ('project' kind, required), or the
   * Sticky token whose holders are paid (Sticky hook rows).
   */
  beneficiary: string
  /** Per-chain overrides of the identity field (address or project id). */
  perChain: Record<number, string>
  /** Direct recipients set explicitly to the distribution caller on these chains. */
  callerOn?: number[]
  /** Per-chain overrides of the token beneficiary ('project' kind). */
  perChainBeneficiary: Record<number, string>
  /** Per-chain amount overrides ('amount' mode payout rows). */
  perChainAmount: Record<number, string>
  perChainOpen: boolean
  /**
   * 'hook' kind: the current Market maker LP hook, a superseded generation of it
   * (recognized read-only — `hookAddress` is re-encoded verbatim so an existing
   * split is never silently migrated), the chain's Sticky distributor, or a
   * custom hook address.
   */
  hookKind: 'fundmarket' | 'fundmarket-legacy' | 'sticky' | 'custom'
  hookAddress: string
  /** Project payout routing: pay (default) or add to balance. */
  preferAddToBalance: boolean
  /** Lock this split until a date (datetime-local; '' = unlocked). */
  lockedUntil: string
} & StickyGroupDraft

/** A row paying Sticky holders: a hook row whose hook is the Sticky distributor. */
export function isStickyRow(split: Pick<DraftSplit, 'kind' | 'hookKind'>): boolean {
  return split.kind === 'hook' && split.hookKind === 'sticky'
}

export function newDraftSplit(): DraftSplit {
  return {
    id: crypto.randomUUID(),
    value: '',
    kind: 'address',
    recipient: '',
    projectId: '',
    beneficiary: '',
    perChain: {},
    perChainBeneficiary: {},
    perChainAmount: {},
    perChainOpen: false,
    hookKind: 'fundmarket',
    hookAddress: '',
    preferAddToBalance: false,
    lockedUntil: '',
    stickyGroup: 'all',
    stickyMinWeeks: '',
    stickyMaxWeeks: '',
  }
}

/** A resolved wallet a split can name. Onchain, the zero address means "the distribution caller". */
export function walletOk(input: string): boolean {
  const address = resolvedAddress(input)
  return address !== null && !/^0x0{40}$/i.test(address)
}

/** A shop sale has no caller to pay: a tier split with no recipient stays in the project
 *  (JB721TiersHookLib._sendPayoutToSplit), so the caller choice is refused there. */
export function shopSplitOk(split: DraftSplit, chainIds?: readonly number[]): boolean {
  return split.kind !== 'caller' && !split.callerOn?.length && splitOk(split, 'percent', chainIds)
}

function splitValueOk(value: string, mode: SplitsMode): boolean {
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0 || (mode === 'amount' && !decimalOk(value))) return false
  return mode === 'percent' ? n <= 100 : true
}

export function projectIdOk(projectId: string): boolean {
  return (
    /^#?\d{1,10}$/.test(projectId.trim()) &&
    Number(projectId.replace('#', '')) > 0
  )
}

export function splitOk(split: DraftSplit, mode: SplitsMode, chainIds?: readonly number[]): boolean {
  // Check the same fallback/override values the selected chains will encode.
  // Keep inactive overrides saved so selecting that chain restores its draft.
  const effective = (values: Record<number, string>, fallback: string) =>
    chainIds
      ? chainIds.map(id => values[id]?.trim() || fallback)
      : [fallback, ...Object.values(values).filter(v => v.trim() !== '')]
  if (!effective(mode === 'amount' ? split.perChainAmount : {}, split.value)
    .every(value => splitValueOk(value, mode))) return false
  if (split.lockedUntil && Number.isNaN(new Date(split.lockedUntil).getTime()))
    return false
  if (split.kind === 'caller' || split.kind === 'address') {
    const targets = chainIds ?? [undefined, ...Object.keys(split.perChain).map(Number)]
    return targets.every(id => {
      const recipient = walletSplitDestination(split, id)
      return recipient === null || walletOk(recipient)
    })
  }
  const recipients = effective(split.perChain, split.projectId)
  if (split.kind === 'hook') {
    if (split.hookKind === 'sticky') {
      return (
        resolvedAddress(split.beneficiary) !== null &&
        stickyGroupDraftError(split) === null
      )
    }
    if (split.hookKind === 'fundmarket') return true
    if (split.hookKind === 'fundmarket-legacy')
      return walletOk(split.hookAddress)
    return (
      walletOk(split.hookAddress) &&
      // Optional project + beneficiary riders must be valid when set.
      (split.projectId.trim() === '' || projectIdOk(split.projectId)) &&
      (split.beneficiary.trim() === '' ||
        resolvedAddress(split.beneficiary) !== null)
    )
  }
  const beneficiaries = effective(split.perChainBeneficiary, split.beneficiary)
  return (
    recipients.every(projectIdOk) &&
    (split.preferAddToBalance ||
      beneficiaries.every(v => resolvedAddress(v) !== null))
  )
}

export function splitsTotal(splits: DraftSplit[], mode: SplitsMode): number {
  return splits.reduce(
    (sum, s) => sum + (splitValueOk(s.value, mode) ? Number(s.value) : 0),
    0,
  )
}

export function SplitsEditor({
  splits,
  onChange,
  disabled,
  bucketLabel,
  mode = 'percent',
  amountLabel = '',
  remainderNote = 'go to the project owner',
  chainIds,
  addLabel = 'Add a recipient',
  allocatedLabel = 'allocated',
  allowHook = false,
  allowFundMarket = false,
  showRouting = false,
  allowLock = false,
  allowSticky = false,
  stickyBlocked = null,
  allowCaller = false,
  ownerMustSendPayouts = false,
  remainderTo,
  maxPercent = 100,
}: {
  splits: DraftSplit[]
  onChange: (splits: DraftSplit[]) => void
  disabled: boolean
  /** e.g. "reserved tokens" or "payouts" — used in the remainder note. */
  bucketLabel: string
  mode?: SplitsMode
  /** Currency label for 'amount' mode, e.g. "ETH". */
  amountLabel?: string
  /** Where the unallocated remainder goes, e.g. "go to the project owner". */
  remainderNote?: string
  /** Selected launch chains; >1 enables per-chain recipient overrides. */
  chainIds?: number[]
  addLabel?: string
  /** Word after the total percent, e.g. 'allocated' or 'split limit'. */
  allocatedLabel?: string
  /** Offer split-hook recipients. */
  allowHook?: boolean
  /** Offer the Market maker LP hook preset (reserved-token and payout splits; it reverts for shop sales). */
  allowFundMarket?: boolean
  /** Offer Pay vs Add-to-balance routing on project rows (payouts). */
  showRouting?: boolean
  /** Offer per-split locks (fixed-duration stages). */
  allowLock?: boolean
  /** Offer the Sticky hook (payout and reserved-token splits only). */
  allowSticky?: boolean
  /** Why Sticky can't be used here, e.g. no project ERC-20 yet. Hides the
   *  option; a row that is already Sticky shows this instead of its fields. */
  stickyBlocked?: string | null
  /** Offer "Distribution caller": payouts and reserved tokens only. */
  allowCaller?: boolean
  /** Whether the ruleset restricts who can send payouts. */
  ownerMustSendPayouts?: boolean
  /** Who gets the share no row claims (percent mode): shown as a fixed last row. */
  remainderTo?: { name: string; detail: string; lost?: boolean }
  /** Maximum total percentage allowed across all rows in percent mode (default 100). */
  maxPercent?: number
}) {
  const update = (id: string, patch: Partial<DraftSplit>) => {
    onChange(splits.map(s => (s.id === id ? { ...s, ...patch } : s)))
  }
  const total = splitsTotal(splits, mode)
  const multiChain = (chainIds?.length ?? 0) > 1
  // A value the launch reads for a selected chain is always on screen: its panel
  // stays open, on one chain too, until "Same on every chain" clears it.
  const perChainSet = (split: DraftSplit) =>
    (chainIds ?? []).some(
      id =>
        !!split.perChain[id]?.trim() ||
        !!split.perChainBeneficiary[id]?.trim() ||
        (mode === 'amount' && !!split.perChainAmount[id]?.trim()) ||
        !!split.callerOn?.includes(id),
    )
  const cap = Math.max(0, maxPercent)
  const overCap = Math.round((total / 100) * 1e9) > Math.round((cap / 100) * 1e9)
  const remainder = Number((100 - total).toFixed(6))
  // The market hook is not deployed everywhere (OP Sepolia has none). A reserved split
  // pointing at a codeless address reverts split processing, so the preset is withheld
  // rather than encoded and left to fail on chain.
  const lpGapChains = chainsWithoutLpSplitHook(chainIds ?? [])
  const fundMarketOk = lpGapChains.length === 0
  // Sticky is offered only where a split to it can pay out. A row that is already Sticky
  // (a loaded draft, a live split) stays as it is and shows why it can't be used here.
  const stickyGapChains = chainsWithoutSticky(chainIds?.length ? chainIds : [1])
  const stickyReason = !allowSticky
    ? 'Sticky holders can only get payouts and reserved tokens. Pick another recipient.'
    : (stickyBlocked ??
      (stickyGapChains.length > 0
        ? `Sticky is not deployed on ${stickyGapChains.map(chainName).join(', ')}.`
        : null))
  const stickyOffered = stickyReason === null

  return (
    <div>
      {splits.map(split => (
        <div
          key={split.id}
          // Phones drop the box so the fields get the full width; a hairline separates recipients.
          className="mt-2 rounded-lg border border-smoke-200 bg-white p-2.5 max-sm:mt-3 max-sm:rounded-none max-sm:border-0 max-sm:p-0 max-sm:not-first:border-t max-sm:not-first:pt-3"
        >
          <div className="flex items-start gap-2">
            <div className="relative w-20 shrink-0">
              <input
                type="text"
                inputMode="decimal"
                value={split.value}
                onChange={e =>
                  update(split.id, { value: e.target.value.slice(0, 10) })
                }
                disabled={disabled}
                placeholder={mode === 'percent' ? undefined : amountLabel}
                aria-label={
                  mode === 'percent' ? 'Percent' : `Amount (${amountLabel})`
                }
                className={`input-well min-h-[44px] w-full px-3 text-sm tabular-nums disabled:opacity-60 ${
                  mode === 'percent' ? 'pr-7' : ''
                } ${
                  split.value && !splitValueOk(split.value, mode)
                    ? '!border-red-400'
                    : ''
                }`}
              />
              {mode === 'percent' ? (
                <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-sm text-smoke-500">
                  %
                </span>
              ) : null}
            </div>
            <span className="mt-3 shrink-0 text-sm text-smoke-700">to</span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-start justify-between gap-x-2">
                <div className="flex min-w-0 flex-wrap items-start gap-2">
                  <select
                    value={split.kind}
                    onChange={e => {
                      const kind = e.target.value as DraftSplit['kind']
                      update(split.id, {
                        kind,
                        perChain: {},
                        callerOn: undefined,
                        perChainBeneficiary: {},
                        // A new hook row starts on the hook this editor offers first.
                        // A newly chosen Market maker carries no project or recipient.
                        ...(kind === 'hook'
                          ? allowFundMarket && fundMarketOk
                            ? { hookKind: 'fundmarket' as const, projectId: '', beneficiary: '' }
                            : { hookKind: 'custom' as const }
                          : {}),
                        // A Sticky row's beneficiary is a token, never a wallet.
                        ...(isStickyRow(split) ? { beneficiary: '' } : {}),
                      })
                    }}
                    disabled={disabled}
                    aria-label="Recipient type"
                    className={`input-well select-caret min-h-[44px] shrink-0 px-3 pr-8 text-sm disabled:opacity-60 ${split.kind === 'caller' ? '!w-auto' : 'w-28 max-sm:w-[6.75rem]'}`}
                  >
                    <option value="address">Address</option>
                    <option value="project">Project</option>
                    {allowHook || split.kind === 'hook' ? (
                      <option value="hook">Hook</option>
                    ) : null}
                    {allowCaller || split.kind === 'caller' ? (
                      <option value="caller">{CALLER_LABEL}</option>
                    ) : null}
                  </select>
                  {split.kind === 'hook' &&
                  (allowFundMarket || stickyOffered || split.hookKind !== 'custom') ? (
                    <select
                      value={split.hookKind}
                      onChange={e => {
                        const hookKind = e.target.value as DraftSplit['hookKind']
                        update(split.id, {
                          hookKind,
                          // A Sticky row's beneficiary is a token, never a wallet.
                          ...(hookKind === 'sticky' || isStickyRow(split)
                            ? { beneficiary: '' }
                            : {}),
                          // The Market maker shows no project or recipient to carry over.
                          ...(hookKind === 'fundmarket' ? { projectId: '', beneficiary: '' } : {}),
                        })
                      }}
                      disabled={disabled}
                      aria-label="Hook type"
                      className="input-well select-caret min-h-[44px] !w-auto shrink-0 px-3 pr-8 text-sm disabled:opacity-60"
                    >
                      {allowFundMarket || split.hookKind === 'fundmarket' ? (
                        <option value="fundmarket" disabled={!fundMarketOk}>
                          Market maker
                        </option>
                      ) : null}
                      {split.hookKind === 'fundmarket-legacy' ? (
                        <option value="fundmarket-legacy">
                          Market maker (older version)
                        </option>
                      ) : null}
                      {stickyOffered || split.hookKind === 'sticky' ? (
                        <option value="sticky">Sticky</option>
                      ) : null}
                      <option value="custom">Custom</option>
                    </select>
                  ) : null}
                  {split.kind === 'project' ? (
                    <ProjectIdField
                      value={split.projectId}
                      onChange={projectId => update(split.id, { projectId })}
                      disabled={disabled}
                      chainIds={chainIds?.length ? chainIds : [1]}
                      // Narrow on phones so the id stays on the selector's line.
                      className="w-28 max-sm:w-[4.5rem]"
                    />
                  ) : null}
                </div>
                <button
                  onClick={() => onChange(splits.filter(s => s.id !== split.id))}
                  disabled={disabled}
                  aria-label="Remove recipient"
                  className="mt-3 shrink-0 text-xs font-medium text-smoke-700 underline underline-offset-2 hover:text-ink disabled:opacity-60"
                >
                  Remove
                </button>
              </div>

              {split.kind === 'address' ? (
                <div className="mt-2">
                  <AddressField
                    value={split.recipient}
                    onChange={recipient => update(split.id, { recipient })}
                    disabled={disabled}
                    ariaLabel="Recipient address"
                  />
                  {resolvedAddress(split.recipient) && !walletOk(split.recipient) ? (
                    <p role="alert" className="mt-1.5 text-[11px] leading-relaxed text-error-600">
                      {allowCaller
                        ? `The zero address is not a wallet. To pay whoever sends the distribution, choose ${CALLER_LABEL}.`
                        : 'The zero address is not a wallet. Enter the recipient’s address.'}
                    </p>
                  ) : null}
                </div>
              ) : null}

              {split.kind === 'caller' ? (
                allowCaller ? (
                  <p className="mt-2 rounded-lg bg-smoke-75 px-3 py-2 text-[11px] leading-relaxed text-smoke-700">
                    {ownerMustSendPayouts
                      ? 'Goes to whoever sends this distribution.'
                      : 'Goes to whoever sends this distribution permissionlessly'}
                  </p>
                ) : (
                  <p role="alert" className="mt-2 text-[11px] leading-relaxed text-error-600">
                    A shop sale has no distribution caller to pay. Pick another recipient.
                  </p>
                )
              ) : null}

              {split.kind === 'hook' && allowFundMarket && !fundMarketOk ? (
                <p className="mt-2 text-xs text-smoke-700">
                  Market maker isn&rsquo;t on {lpGapChains.map(chainName).join(', ')}.
                </p>
              ) : null}

              {isStickyRow(split) ? (
                stickyReason ? (
                  <p role="alert" className="mt-2 text-[11px] leading-relaxed text-error-600">
                    {stickyReason}
                  </p>
                ) : (
                  <StickyFields
                    split={split}
                    disabled={disabled}
                    chainIds={chainIds?.length ? chainIds : [1]}
                    onChange={patch => update(split.id, patch)}
                  />
                )
              ) : null}

              {split.kind === 'hook' && !isStickyRow(split) ? (
                split.hookKind === 'fundmarket-legacy' && allowFundMarket ? (
                  <p className="mt-2 rounded-lg bg-smoke-75 px-3 py-2 text-[11px] leading-relaxed text-smoke-700">
                    This recipient points at an older version of the market
                    hook ({truncateAddress(split.hookAddress)}). It is kept as
                    is; pick &ldquo;Market maker&rdquo; to move it to the current
                    one.
                  </p>
                ) : split.hookKind === 'fundmarket' && !allowFundMarket ? (
                  <p role="alert" className="mt-2 text-[11px] leading-relaxed text-error-600">
                    The Market maker only takes reserved tokens and payouts. Pick another hook.
                  </p>
                ) : split.hookKind === 'fundmarket' ? (
                  <div className="mt-2">
                    <p className="rounded-lg bg-smoke-75 px-3 py-2 text-[11px] leading-relaxed text-smoke-700">
                      {showRouting
                        ? 'Adds these funds to the project’s market on Uniswap V4. Until that market exists, and for any other token, this share stays in the project.'
                        : 'Makes these tokens available to trade on Uniswap V4. Trading fees route back to your project.'}
                    </p>
                    {split.projectId.trim() || split.beneficiary.trim() ? (
                      // A loaded Market maker row re-encodes the project and recipient it came with.
                      <p className="mt-1.5 text-[11px] leading-relaxed text-smoke-700">
                        Loaded with{' '}
                        {[
                          split.projectId.trim() ? `project #${split.projectId.trim().replace('#', '')}` : '',
                          split.beneficiary.trim() ? `recipient ${split.beneficiary.trim()}` : '',
                        ].filter(Boolean).join(' and ')}
                        , which this split keeps.{' '}
                        <button
                          type="button"
                          onClick={() => update(split.id, { projectId: '', beneficiary: '' })}
                          disabled={disabled}
                          className="font-medium underline underline-offset-2 disabled:opacity-60"
                        >
                          Remove
                        </button>
                      </p>
                    ) : null}
                    {lpGapChains.length > 0 ? (
                      <p className="mt-1.5 text-[11px] leading-relaxed text-error-600">
                        No market hook is deployed on{' '}
                        {lpGapChains.map(chainName).join(', ')} — remove this
                        recipient or deselect{' '}
                        {lpGapChains.length > 1 ? 'those chains' : 'that chain'}.
                      </p>
                    ) : null}
                  </div>
                ) : (
                  <div className="mt-2 space-y-2">
                    <AddressField
                      value={split.hookAddress}
                      onChange={hookAddress => update(split.id, { hookAddress })}
                      disabled={disabled}
                      placeholder="0x… (split hook contract)"
                      ariaLabel="Split hook address"
                    />
                    <div className="flex items-center gap-2">
                      <span className="shrink-0 text-xs text-smoke-700">
                        with project (optional):
                      </span>
                      <ProjectIdField
                        value={split.projectId}
                        onChange={projectId => update(split.id, { projectId })}
                        disabled={disabled}
                        chainIds={chainIds?.length ? chainIds : [1]}
                        className="w-24"
                      />
                    </div>
                    <div className="flex items-center gap-2 max-sm:flex-col max-sm:items-stretch max-sm:gap-1">
                      <span className="shrink-0 text-xs text-smoke-700">
                        and recipient (optional):
                      </span>
                      <AddressField
                        value={split.beneficiary}
                        onChange={beneficiary =>
                          update(split.id, { beneficiary })
                        }
                        disabled={disabled}
                        ariaLabel="Hook beneficiary"
                        className="flex-1"
                        compact
                      />
                    </div>
                  </div>
                )
              ) : null}

              {split.kind === 'project' && showRouting ? (
                <div className="mt-2 flex items-center gap-2">
                  <span className="shrink-0 text-xs text-smoke-700">route as:</span>
                  <select
                    value={split.preferAddToBalance ? 'balance' : 'pay'}
                    onChange={e =>
                      update(split.id, {
                        preferAddToBalance: e.target.value === 'balance',
                      })
                    }
                    disabled={disabled}
                    aria-label="Payout routing"
                    className="input-well select-caret min-h-[40px] w-40 px-3 pr-8 text-xs disabled:opacity-60"
                  >
                    <option value="pay">Pay</option>
                    <option value="balance">Add to balance</option>
                  </select>
                </div>
              ) : null}

              {split.kind === 'project' && !split.preferAddToBalance ? (
                <div className="mt-2 flex items-center gap-2 max-sm:flex-col max-sm:items-stretch max-sm:gap-1">
                  <span className="shrink-0 text-xs text-smoke-700">
                    who gets the project&apos;s tokens:
                  </span>
                  <AddressField
                    value={split.beneficiary}
                    onChange={beneficiary => update(split.id, { beneficiary })}
                    disabled={disabled}
                    ariaLabel="Token beneficiary"
                    className="flex-1"
                    compact
                  />
                </div>
              ) : null}

              {allowLock || split.lockedUntil !== '' ? (
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <label className="flex items-center gap-1.5 text-[11px] font-medium text-smoke-700">
                    <input
                      type="checkbox"
                      checked={split.lockedUntil !== ''}
                      onChange={e =>
                        update(split.id, {
                          lockedUntil: e.target.checked
                            ? toLocalDateTimeInput(
                                Math.floor(Date.now() / 1000) + 30 * 86_400,
                              )
                            : '',
                        })
                      }
                      disabled={disabled}
                      className="h-3.5 w-3.5 accent-ink"
                    />
                    Lock until
                  </label>
                  {split.lockedUntil !== '' ? (
                    <DateTimeField
                      value={split.lockedUntil}
                      onChange={lockedUntil =>
                        update(split.id, { lockedUntil })
                      }
                      disabled={disabled}
                      ariaLabel="Split lock date and time"
                      wrapperClassName="min-w-[15rem] flex-1"
                      inputClassName="input-well min-h-[36px] w-full px-2.5 text-xs disabled:opacity-60"
                    />
                  ) : (
                    <span className="text-[11px] text-smoke-500">
                      — locked splits can&apos;t be removed until the date
                      passes
                    </span>
                  )}
                </div>
              ) : null}

              {(multiChain || perChainSet(split)) && (split.kind !== 'hook' || mode === 'amount') ? (
                <div className="mt-2">
                  <button
                    onClick={() =>
                      update(
                        split.id,
                        split.perChainOpen || perChainSet(split)
                          ? { perChainOpen: false, perChain: {}, perChainBeneficiary: {}, perChainAmount: {}, callerOn: undefined }
                          : { perChainOpen: true },
                      )
                    }
                    disabled={disabled}
                    aria-expanded={split.perChainOpen || perChainSet(split)}
                    className="text-[11px] font-medium text-bluebs-600 hover:text-bluebs-700 disabled:opacity-60"
                  >
                    {split.perChainOpen || perChainSet(split)
                      ? 'Same on every chain'
                      : 'Set per chain'}
                  </button>
                  {split.perChainOpen || perChainSet(split) ? (
                    <div className="mt-2 space-y-2">
                      {chainIds!.map(chainId => (
                        <div key={chainId} className="flex items-start gap-1.5">
                          <span className="mt-2 flex w-7 shrink-0 items-center justify-center">
                            <ChainIcon chainId={chainId} size={24} />
                          </span>
                          {mode === 'amount' ? (
                            <>
                              <input
                                type="text"
                                inputMode="decimal"
                                value={split.perChainAmount[chainId] ?? ''}
                                onChange={e =>
                                  update(split.id, {
                                    perChainAmount: {
                                      ...split.perChainAmount,
                                      [chainId]: e.target.value.slice(0, 10),
                                    },
                                  })
                                }
                                disabled={disabled}
                                placeholder={split.value.trim() || amountLabel}
                                aria-label={`Amount on ${chainName(chainId)}`}
                                className="input-well min-h-[40px] w-16 shrink-0 px-2.5 text-xs tabular-nums disabled:opacity-60 sm:w-24"
                              />
                              <span className="mt-2.5 shrink-0 text-xs text-smoke-700">
                                to
                              </span>
                            </>
                          ) : null}
                          {split.kind === 'hook' ? null : split.kind === 'caller' || split.kind === 'address' ? (
                            <div className="min-w-0 flex-1">
                              {allowCaller && split.kind === 'address' && (
                                <label className="mb-1 flex items-center gap-1 text-xs">
                                  <input type="checkbox" disabled={disabled} checked={!!split.callerOn?.includes(chainId)}
                                    onChange={event => update(split.id, {
                                      callerOn: event.target.checked
                                        ? [...(split.callerOn ?? []), chainId]
                                        : split.callerOn?.filter(id => id !== chainId),
                                    })} />
                                  {CALLER_LABEL}
                                </label>
                              )}
                              {!split.callerOn?.includes(chainId) && (
                                <AddressField
                                  value={split.perChain[chainId] ?? ''}
                                  onChange={v => update(split.id, { perChain: { ...split.perChain, [chainId]: v } })}
                                  disabled={disabled}
                                  placeholder={split.kind === 'caller' ? CALLER_LABEL : split.recipient.trim() || 'default'}
                                  ariaLabel={`Recipient on ${chainName(chainId)}`}
                                  compact
                                />
                              )}
                            </div>
                          ) : (
                            <div className="min-w-0 flex-1">
                              <ProjectIdField
                                value={split.perChain[chainId] ?? ''}
                                onChange={v =>
                                  update(split.id, {
                                    perChain: { ...split.perChain, [chainId]: v },
                                  })
                                }
                                disabled={disabled}
                                chainIds={[chainId]}
                                ariaLabel={`Project ID on ${chainName(chainId)}`}
                                className="w-24"
                              />
                              <AddressField
                                value={split.perChainBeneficiary[chainId] ?? ''}
                                onChange={v =>
                                  update(split.id, {
                                    perChainBeneficiary: {
                                      ...split.perChainBeneficiary,
                                      [chainId]: v,
                                    },
                                  })
                                }
                                disabled={disabled}
                                placeholder={
                                  split.beneficiary.trim() || 'beneficiary'
                                }
                                ariaLabel={`Beneficiary on ${chainName(chainId)}`}
                                className="mt-2"
                                compact
                              />
                            </div>
                          )}
                        </div>
                      ))}
                      <p className="pl-[34px] text-[11px] leading-relaxed text-smoke-500">
                        Empty fields use the default above.
                      </p>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>
        </div>
      ))}

      {remainderTo && mode === 'percent' && remainder > 0 ? (
        <div className="mt-2 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 rounded-lg border border-dashed border-smoke-300 px-2.5 py-2.5 text-sm">
          <span className="w-20 shrink-0 px-3 tabular-nums">{remainder}%</span>
          <span className="shrink-0 text-smoke-700">to</span>
          <span className="shrink-0 font-medium text-ink">{remainderTo.name}</span>
          <span className={`min-w-0 break-all text-xs ${remainderTo.lost ? 'text-error-600' : 'text-smoke-700'}`}>
            {remainderTo.detail}
          </span>
        </div>
      ) : null}

      <div className="mt-2 flex flex-wrap items-baseline justify-between gap-2">
        <AddButton
          onClick={() => onChange([...splits, newDraftSplit()])}
          disabled={disabled || (mode === 'percent' && cap === 0)}
        >
          {addLabel}
        </AddButton>
        {splits.length > 0 ? (
          mode === 'percent' ? (
            <span
              className={`text-xs tabular-nums ${overCap ? 'font-medium text-red-600' : 'text-smoke-700'}`}
            >
              {overCap ? (
                cap < 100
                  ? `${total}% — over the ${cap}% limit`
                  : `${total}% — over 100%`
              ) : total < 100 ? (
                <Piped
                  text={remainderTo
                    ? `${total}% ${allocatedLabel}`
                    : `${total}% ${allocatedLabel} | remaining ${bucketLabel} ${remainderNote}`}
                />
              ) : (
                `100% ${allocatedLabel}`
              )}
            </span>
          ) : (
            <span className="text-xs tabular-nums text-smoke-700">
              {total > 0 ? (
                <Piped
                  text={`${total.toLocaleString('en-US')} ${amountLabel} total | the rest stays in the project`}
                />
              ) : (
                ''
              )}
            </span>
          )
        ) : null}
      </div>
    </div>
  )
}

/** A Sticky row: the Sticky token, then which holders get paid. */
function StickyFields({
  split,
  disabled,
  chainIds,
  onChange,
}: {
  split: DraftSplit
  disabled: boolean
  chainIds: readonly number[]
  onChange: (patch: Partial<DraftSplit>) => void
}) {
  // No maximum unless asked for: an unchecked box means any length of time.
  const [maxOn, setMaxOn] = useState(split.stickyMaxWeeks !== '')
  const weeksInput = (
    field: 'stickyMinWeeks' | 'stickyMaxWeeks',
    label: string,
    placeholder: string,
  ) => (
    <input
      type="text"
      inputMode="numeric"
      value={split[field]}
      onChange={e =>
        onChange({ [field]: e.target.value.replace(/\D/g, '').slice(0, 3) })
      }
      disabled={disabled}
      placeholder={placeholder}
      aria-label={label}
      className="input-well min-h-[40px] w-16 px-2.5 text-xs tabular-nums disabled:opacity-60"
    />
  )
  return (
    <div className="mt-2 space-y-2">
      <AddressField
        value={split.beneficiary}
        onChange={beneficiary => onChange({ beneficiary })}
        disabled={disabled}
        placeholder="0x… (Sticky token)"
        ariaLabel="Sticky token"
      />
      <div className="flex flex-wrap items-center gap-2 text-xs text-smoke-700">
        <select
          value={split.stickyGroup}
          onChange={e =>
            onChange({
              stickyGroup: e.target.value as StickyGroupDraft['stickyGroup'],
            })
          }
          disabled={disabled}
          aria-label="Sticky holders"
          className="input-well select-caret min-h-[40px] px-3 pr-8 text-xs disabled:opacity-60"
        >
          <option value="all">All holders</option>
          <option value="tenure">Holders stuck at least</option>
        </select>
        {split.stickyGroup === 'tenure' ? (
          <>
            {weeksInput('stickyMinWeeks', 'Minimum weeks stuck', '4')}
            <span>weeks</span>
          </>
        ) : null}
      </div>
      {split.stickyGroup === 'tenure' ? (
        <div className="flex min-h-[40px] flex-wrap items-center gap-2 text-xs text-smoke-700">
          <label className="flex items-center gap-1.5 font-medium">
            <input
              type="checkbox"
              checked={maxOn}
              onChange={e => {
                setMaxOn(e.target.checked)
                if (!e.target.checked) onChange({ stickyMaxWeeks: '' })
              }}
              disabled={disabled}
              className="h-3.5 w-3.5 accent-ink"
            />
            {maxOn ? 'up to' : 'Set max time'}
          </label>
          {maxOn ? (
            <>
              {weeksInput('stickyMaxWeeks', 'Maximum weeks stuck', '52')}
              <span>weeks</span>
            </>
          ) : null}
        </div>
      ) : null}
      {split.stickyGroup === 'all' ? (
        <p className="text-[11px] leading-relaxed text-smoke-500">
          Pays every holder by voting power when each round starts.
        </p>
      ) : (
        <p className="text-[11px] leading-relaxed text-smoke-500">
          Counts stake held that long when each round starts, 1 to{' '}
          {STICKY_MAX_CRITERIA_WEEKS} weeks.
        </p>
      )}
      <StickyTokenStatus row={split} chainIds={chainIds} />
    </div>
  )
}
