'use client'

import { MarkdownField } from '@/components/create/MarkdownField'
import { refreshProjectDisplay } from '@/app/actions/project-display'

import {
  JBCoreContracts,
  jbV6ContractAddress,
  jbControllerAbi,
  jbDirectoryAbi,
  jbProjectsAbi,
  type JBChainId,
} from '@bananapus/nana-sdk-core'
import { getAccount } from '@wagmi/core'
import { normalizeProjectTokenSymbol, isProjectTokenSymbol, TOKEN_SYMBOL_INSTRUCTIONS } from '@/lib/project-token-symbol'
import { getTokenAddress, hasPermissions, JBPermissionIdsV6 } from '@bananapus/nana-sdk-core/v6'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import {
  bytesToHex,
  encodeFunctionData,
  erc20Abi,
  isAddress,
  isAddressEqual,
  zeroAddress,
  type Address,
  type Hex,
} from 'viem'
import { ChainIcon } from '@/components/ChainIcon'
import { ActionRowsSkeleton } from '@/components/LoadingSkeletons'
import { AddressLabel } from '@/components/ui/AddressLabel'
import type { AuthorityDeployment } from '@/components/project/AuthorityOverview'
import { editReservedSplitsHash, pushProjectTabHash } from '@/components/project/Tabs'
import { ChainPicker } from '@/components/ui/ChainPicker'
import { TxProgress, type TxConfirmRow } from '@/components/ui/TxProgress'
import { ErrorNote } from '@/components/ui/TxError'
import {
  clientFor,
  readAuthorityOf,
  runAuthorityCalls,
  safeOutcomeMessage,
  hasUnexecutedSafeCall,
  type AuthorityCall,
} from '@/lib/authority'
import { projectLogoUrl } from '@/lib/format'
import {
  TOKEN_SAME_ADDRESS_NOTE,
  legacyTokenSalt,
  omnichainTokenSalt,
  predictTokenAddress,
} from '@/lib/manage'
import {
  customPropertiesText,
  customMetadataProperties,
  fetchProjectMetadataJson,
  mergeProjectMetadata,
  parseCustomProperties,
  preservedMetadataKeys,
  type EditedMetadataKey,
} from '@/lib/project-metadata'
import { fence, type TabLocks } from '@/lib/tab-locks'
import { loadRelayrPendingSession, relayrCallsScope } from '@/lib/relayr'
import { RelayrDiscard } from '@/components/RelayrDiscard'
import { RelayrStartOver } from '@/components/StartOver'
import { useAuthorityFeedback } from '@/hooks/useAuthorityFeedback'
import { SavedAuthorityProgress, destinationSteps } from './SavedAuthorityProgress'
import { useAuthorityRun } from '@/hooks/useAuthorityRun'
import { connectAssetNames, connectChainCandidates, planChainConnection } from '@/lib/connect-chain'
import { destinationJournal } from '@/lib/destination-journal'
import { useUnmountSignal } from '@/hooks/useUnmountSignal'
import { wagmiConfig } from '@/providers/Providers'
import { readAuthorityIdentity } from '@bananapus/nana-sdk-core/safe'
import {
  buildDeployTokenAuthorityCall,
  buildTokenMetadataAuthorityCall,
} from '@/lib/transaction-builders'
import { chainName } from '@/lib/urn'
import {
  JBCENTER_MAX_IMAGE_BYTES,
  jbCenterIpfs,
} from '@/lib/jbcenter-ipfs'

const MAX_LOGO_BYTES = JBCENTER_MAX_IMAGE_BYTES

export type AuthorityEditProfile = {
  name: string
  tagline: string
  description: string
  logoUri: string | null
  infoUri?: string
  twitter?: string
  discord?: string
  telegram?: string
  whatsapp?: string
  instagram?: string
  coverImageUri?: string
  payDisclosure?: string
}

type EditChainState = AuthorityDeployment & {
  name: string
  authority: Address | null
  controller: Address | null
  uri: string | null
  token: Address | null
  tokenName: string | null
  tokenSymbol: string | null
  error: string | null
}

const TOKEN_IMPLEMENTATION_ABI = [
  {
    type: 'function',
    name: 'TOKEN',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ name: '', type: 'address' }],
  },
] as const

async function readEditState(
  deployment: AuthorityDeployment,
  isRevnet: boolean,
): Promise<EditChainState> {
  const client = clientFor(deployment.chainId)
  const authority = await readAuthorityOf(client, deployment, {
    indexedOnly: isRevnet,
  })

  const controller = (await client
    .readContract({
      address: jbV6ContractAddress[JBCoreContracts.JBDirectory][
        deployment.chainId
      ],
      abi: jbDirectoryAbi,
      functionName: 'controllerOf',
      args: [BigInt(deployment.projectId)],
    })
    .catch(() => null)) as Address | null

  const [uri, token] = await Promise.all([
    controller && controller !== zeroAddress
      ? client
          .readContract({
            address: controller,
            abi: jbControllerAbi,
            functionName: 'uriOf',
            args: [BigInt(deployment.projectId)],
          })
          .catch(() => null)
      : null,
    getTokenAddress(client, {
      chainId: deployment.chainId,
      projectId: BigInt(deployment.projectId),
    }).catch(() => null),
  ])

  const [tokenName, tokenSymbol] = token
    ? await Promise.all([
        client
          .readContract({ address: token, abi: erc20Abi, functionName: 'name' })
          .catch(() => null),
        client
          .readContract({ address: token, abi: erc20Abi, functionName: 'symbol' })
          .catch(() => null),
      ])
    : [null, null]

  return {
    ...deployment,
    name: chainName(deployment.chainId),
    authority,
    controller: controller && controller !== zeroAddress ? controller : null,
    uri: typeof uri === 'string' && uri ? uri : null,
    token,
    tokenName: typeof tokenName === 'string' ? tokenName : null,
    tokenSymbol: typeof tokenSymbol === 'string' ? tokenSymbol : null,
    error:
      !authority || !controller || controller === zeroAddress
        ? 'Could not resolve this chain’s controller and authority.'
        : null,
  }
}

function valuesDiffer(values: (string | null)[]): boolean {
  if (values.length < 2) return false
  return new Set(values.map(value => value?.toLowerCase() ?? 'unset')).size > 1
}

function tokenAction(rows: readonly Pick<EditChainState, 'token' | 'error'>[]) {
  const editable = rows.filter(row => !row.error)
  if (!editable.length) return 'Manage token'
  if (editable.every(row => !row.token)) return 'Deploy ERC-20 token'
  if (editable.every(row => row.token)) return 'Edit token metadata'
  return 'Deploy or edit token'
}

/** The Edits-card outcome copy: executed counts shown, plural instruction. */
function outcomeMessage(
  result: Awaited<ReturnType<typeof runAuthorityCalls>>,
  completed: string,
): string {
  return safeOutcomeMessage(result, completed, {
    showExecuted: true,
    instruction: 'Complete queued actions in Pending multisig transactions.',
  })
}

export function AuthorityEditsCard({
  suckerGroupId,
  deployments,
  isRevnet,
  profile,
}: {
  deployments: AuthorityDeployment[]
  suckerGroupId?: string | null
  isRevnet: boolean
  profile: AuthorityEditProfile
}) {
  const query = useQuery({
    queryKey: [
      'authorityEditState',
      isRevnet,
      deployments
        .map(row => `${row.chainId}:${row.projectId}:${row.indexedAuthority ?? ''}`)
        .join(','),
    ],
    staleTime: 30_000,
    retry: 1,
    queryFn: () =>
      Promise.all(deployments.map(row => readEditState(row, isRevnet))),
  })
  const rows = query.data ?? []
  const [open, setOpen] = useState<'metadata' | 'token' | 'connect' | null>(null)
  const connectable = isRevnet ? [] : connectChainCandidates(rows.map(row => row.chainId))
  const uriDiffers = valuesDiffer(rows.map(row => row.uri))
  const tokenLabel = tokenAction(rows)
  const tokenDiffers = valuesDiffer(
    rows.map(row =>
      row.token
        ? `${row.token}:${row.tokenName ?? ''}:${row.tokenSymbol ?? ''}`
        : null,
    ),
  )

  return (
    <section className="card p-5">
      <span className="field-label">Edits</span>
      <p className="mt-2 text-sm leading-relaxed text-smoke-700">
        Everyday owner/operator changes. Check which chains will change
        before you confirm.
      </p>

      {query.isLoading ? (
        <ActionRowsSkeleton rows={2} label="Loading editable project state" />
      ) : query.isError ? (
        <p className="mt-4 text-sm text-red-700">
          Could not load the editable project state.
        </p>
      ) : (
        <div className="mt-4 divide-y divide-smoke-100">
          <EditRow
            title="Set project metadata"
            description="Update the project’s name, logo, description, links, and public profile."
            differs={uriDiffers}
            actionLabel="Edit project"
            open={open === 'metadata'}
            onToggle={() => setOpen(current => (current === 'metadata' ? null : 'metadata'))}
          >
            <PerChainMetadataState rows={rows} differs={uriDiffers} />
            {open === 'metadata' ? (
              <MetadataEditor
                rows={rows}
                isRevnet={isRevnet}
                initial={profile}
                suckerGroupId={suckerGroupId}
                onCancel={() => setOpen(null)}
                onDone={() => query.refetch()}
              />
            ) : null}
          </EditRow>

          <EditRow
            title={tokenLabel}
            description="Set the token’s name and symbol, deploying the ERC-20 on chains that still use credits."
            differs={tokenDiffers}
            actionLabel={tokenLabel}
            open={open === 'token'}
            onToggle={() => setOpen(current => (current === 'token' ? null : 'token'))}
          >
            <PerChainTokenState rows={rows} differs={tokenDiffers} />
            {open === 'token' ? (
              <TokenEditor
                rows={rows}
                fallbackName={profile.name}
                onCancel={() => setOpen(null)}
                onDone={() => query.refetch()}
              />
            ) : null}
          </EditRow>

          <EditRow
            title="Set splits"
            description={
              // A revnet has no payouts, and its issuance share is its split.
              isRevnet
                ? 'Edit split recipients.'
                : 'Edit reserved-token recipients. Payout splits are edited per accounting token from the Rulesets tab.'
            }
            differs={false}
            actionLabel={isRevnet ? 'Edit splits' : 'Edit reserved splits'}
            open={false}
            onToggle={() => pushProjectTabHash(editReservedSplitsHash(isRevnet))}
          >
            {null}
          </EditRow>

          {connectable.length ? (
            <EditRow
              title="Connect another chain"
              description="Link this project to one you own on another chain, so its tokens can move between them."
              differs={false}
              actionLabel="Connect a chain"
              open={open === 'connect'}
              onToggle={() => setOpen(current => (current === 'connect' ? null : 'connect'))}
            >
              {open === 'connect' ? (
                <ConnectChainEditor
                  rows={rows}
                  candidates={connectable}
                  onCancel={() => setOpen(null)}
                />
              ) : null}
            </EditRow>
          ) : null}
        </div>
      )}
    </section>
  )
}

function EditRow({
  title,
  description,
  differs,
  actionLabel,
  open,
  onToggle,
  children,
}: {
  title: string
  description: string
  differs: boolean
  actionLabel: string
  open: boolean
  onToggle: () => void
  children: React.ReactNode
}) {
  return (
    <div className="py-4 first:pt-0 last:pb-0">
      <div>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm font-medium text-ink">{title}</p>
            {differs ? (
              <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-700">
                Differs by chain
              </span>
            ) : null}
          </div>
          <p className="mt-1 text-xs leading-relaxed text-smoke-700">
            {description}
          </p>
        </div>
        <button
          type="button"
          onClick={onToggle}
          className="btn-secondary mt-3 min-h-[36px] px-3 text-xs"
        >
          {open ? 'Close' : actionLabel}
        </button>
      </div>
      {children}
    </div>
  )
}

/** "(same on all N chains)" suffix, MultiChainBuybackRouterCard style. */
function SameOnAllChains({ count }: { count: number }) {
  return (
    <span className="text-smoke-500">
      (same on all {count} chain{count === 1 ? '' : 's'})
    </span>
  )
}

function PerChainMetadataState({
  rows,
  differs,
}: {
  rows: EditChainState[]
  differs: boolean
}) {
  if (!differs && rows.length > 0) {
    const uri = rows[0].uri
    return (
      <p className="mt-3 text-xs text-smoke-700" title={uri ?? 'Not set'}>
        <span className="text-smoke-500">Current:</span>{' '}
        <span className={uri ? 'text-ink' : 'text-smoke-500'}>
          {uri ? truncateUri(uri) : 'Not set'}
        </span>{' '}
        <SameOnAllChains count={rows.length} />
      </p>
    )
  }
  return (
    <div className="mt-3 flex flex-wrap gap-x-4 gap-y-2">
      {rows.map(row => (
        <span
          key={row.chainId}
          className="inline-flex min-w-0 items-center gap-1.5 text-xs text-smoke-500"
          title={row.uri ?? 'Not set'}
        >
          <ChainIcon chainId={row.chainId} size={16} standalone />
          {row.uri ? truncateUri(row.uri) : 'Not set'}
        </span>
      ))}
    </div>
  )
}

function PerChainTokenState({
  rows,
  differs,
}: {
  rows: EditChainState[]
  differs: boolean
}) {
  if (!differs && rows.length > 0) {
    const row = rows[0]
    return (
      <p className="mt-3 text-xs text-smoke-700">
        <span className="text-smoke-500">Current:</span>{' '}
        {row.token ? (
          <span className="text-ink" title={row.token}>
            {row.tokenName ?? 'Token'} | {row.tokenSymbol ?? '—'} |{' '}
            <AddressLabel address={row.token} />
          </span>
        ) : (
          <span className="text-smoke-500">
            Credits only | ERC-20 not deployed
          </span>
        )}{' '}
        <SameOnAllChains count={rows.length} />
      </p>
    )
  }
  return (
    <div className="mt-3 divide-y divide-smoke-100 sm:grid sm:grid-cols-2 sm:gap-2 sm:divide-y-0">
      {rows.map(row => (
        <div
          key={row.chainId}
          className="flex min-w-0 items-center gap-2 py-2 sm:rounded-lg sm:border sm:border-smoke-200 sm:px-3"
        >
          <ChainIcon chainId={row.chainId} size={18} />
          <div className="min-w-0 text-xs">
            <p className="font-medium text-smoke-700">{row.name}</p>
            {row.token ? (
              <p className="truncate text-smoke-500" title={row.token}>
                {row.tokenName ?? 'Token'} | {row.tokenSymbol ?? '—'} |{' '}
                <AddressLabel address={row.token} />
              </p>
            ) : (
              <p className="text-smoke-500">Credits only | ERC-20 not deployed</p>
            )}
          </div>
        </div>
      ))}
    </div>
  )
}

function truncateUri(uri: string): string {
  if (uri.length <= 30) return uri
  return `${uri.slice(0, 14)}…${uri.slice(-10)}`
}

/** A review-row value: blank reads as unset, long text is clipped. */
function reviewValue(value: string): string {
  const trimmed = value.trim()
  if (!trimmed) return '—'
  return trimmed.length > 48 ? `${trimmed.slice(0, 45)}…` : trimmed
}

/** The shared ChainPicker fed by this card's per-chain read state: only the chains that can be edited. */
function EditChainPicker({
  rows,
  selected,
  onChange,
  disabled,
}: {
  rows: EditChainState[]
  selected: Set<number>
  onChange: (next: Set<number>) => void
  disabled: boolean
}) {
  const unread = rows.filter(row => row.error)
  return (
    <>
      <ChainPicker
        label="Apply on"
        rows={rows
          .filter(row => !row.error)
          .map(row => ({ chainId: row.chainId, name: row.name }))}
        selected={selected}
        onChange={onChange}
        disabled={disabled}
      />
      {unread.length > 0 ? (
        <p className="mt-2 text-xs text-smoke-700">
          Couldn&rsquo;t read {unread.map(row => row.name).join(', ')}. Reload to edit there.
        </p>
      ) : null}
    </>
  )
}

type MetadataDestination = {
  chainId: JBChainId
  projectId: number
  indexedAuthority: Address | null
  owner: Address
  authority: Address
  controller: Address
  uri: string
  nextUri: string
}

export type MetadataReview = {
  account: Address
  isRevnet: boolean
  scope: string
  destinations: MetadataDestination[]
  rows: TxConfirmRow[]
}

const metadataReviewKey = (row: { chainId: number; projectId: number }) =>
  `jb-metadata-review-v1:${row.chainId}:${row.projectId}`

const withMetadataReviewLocks = <T,>(rows: readonly { chainId: number; projectId: number }[], execute: (locks: TabLocks) => Promise<T>): Promise<T> =>
  metadataReviews.lock(rows, 'This metadata update is already open in another tab.', execute)

async function readMetadataBaseline(deployment: AuthorityDeployment, isRevnet: boolean, account: Address) {
  const client = clientFor(deployment.chainId)
  const [owner, controller] = await Promise.all([
    client.readContract({ address: jbV6ContractAddress[JBCoreContracts.JBProjects][deployment.chainId],
      abi: jbProjectsAbi, functionName: 'ownerOf', args: [BigInt(deployment.projectId)] }),
    client.readContract({
      address: jbV6ContractAddress[JBCoreContracts.JBDirectory][deployment.chainId],
      abi: jbDirectoryAbi, functionName: 'controllerOf', args: [BigInt(deployment.projectId)],
    }),
  ])
  if (!isAddress(owner) || !isAddress(controller) || isAddressEqual(controller, zeroAddress)) {
    throw new Error(`${chainName(deployment.chainId)}: could not verify the live controller and authority.`)
  }
  const permitted = (operator: Address) => hasPermissions(client, {
    chainId: deployment.chainId, account: owner, operator,
    projectId: BigInt(deployment.projectId), permissionIds: [JBPermissionIdsV6.SET_PROJECT_URI],
    includeRoot: true, includeWildcardProjectId: true,
  })
  const candidates = [owner]
  const indexed = await readAuthorityOf(client, deployment, { indexedOnly: isRevnet, detectRevnet: !isRevnet, strict: true })
  if (indexed && !isAddressEqual(indexed, owner)) candidates.push(indexed)
  let authority: Address | null = null
  for (const candidate of candidates) {
    const identity = isAddressEqual(account, candidate) ? null : await readAuthorityIdentity(client, candidate)
    const canSign = isAddressEqual(account, candidate) ||
      (identity?.kind === 'safe' && identity.owners.some(signer => isAddressEqual(signer, account)))
    if (canSign && (isAddressEqual(candidate, owner) || await permitted(candidate))) {
      authority = candidate
      break
    }
  }
  if (!authority && await permitted(account)) authority = account
  if (!authority) throw new Error(`${chainName(deployment.chainId)}: this wallet cannot set the project metadata URI.`)
  const uri = await client.readContract({ address: controller, abi: jbControllerAbi,
    functionName: 'uriOf', args: [BigInt(deployment.projectId)] })
  if (typeof uri !== 'string') throw new Error('Could not read the current project metadata URI.')
  return { owner, authority, controller, uri }
}

export function metadataReviewCalls(review: MetadataReview, requireSaved = true): AuthorityCall[] {
  return review.destinations.map(destination => ({
    chainId: destination.chainId,
    authority: destination.authority,
    target: destination.controller,
    data: encodeFunctionData({ abi: jbControllerAbi, functionName: 'setUriOf',
      args: [BigInt(destination.projectId), destination.nextUri] }),
    abi: jbControllerAbi,
    functionName: 'setUriOf',
    args: [BigInt(destination.projectId), destination.nextUri],
    contractName: 'JBController',
    gas: 250_000n,
    label: `Set project ${destination.projectId} metadata`,
    reverifyAuthority: async () => {
      const connected = getAccount(wagmiConfig).address
      if (!connected || !isAddressEqual(connected, review.account)) throw new Error('Connect the wallet that reviewed this metadata update.')
      if (requireSaved && typeof window !== 'undefined') {
        const saved = readMetadataReview([destination])
        if (!saved || saved.scope !== review.scope || !isAddressEqual(saved.account, review.account)) {
          throw new Error('The original metadata review changed in another tab. Reopen the saved review before continuing.')
        }
      }
      const live = await readMetadataBaseline(destination, review.isRevnet, review.account)
      if (!isAddressEqual(live.owner, destination.owner) || !isAddressEqual(live.authority, destination.authority) ||
          !isAddressEqual(live.controller, destination.controller) || live.uri !== destination.uri) {
        throw new Error(`${chainName(destination.chainId)}: the controller, authority, or metadata URI changed after review. The original metadata update was not sent.`)
      }
    },
  }))
}

const metadataReviews = destinationJournal<MetadataReview, { chainId: number; projectId: number }>({
  keyOf: metadataReviewKey,
  destinationsOf: review => review.destinations,
  // An invalid local review cannot authorize a transaction.
  valid: (review, key) => !(!isAddress(review.account) || !Array.isArray(review.destinations) || !review.destinations.length ||
          review.destinations.length > 16 || typeof review.isRevnet !== 'boolean' || !Array.isArray(review.rows) ||
          review.rows.some(item => !item || typeof item.label !== 'string' || typeof item.value !== 'string') ||
          !review.destinations.some(item => metadataReviewKey(item) === key) ||
          review.destinations.some(item => !Number.isSafeInteger(item.chainId) || item.chainId < 1 ||
            !Number.isSafeInteger(item.projectId) || item.projectId < 1 || !isAddress(item.owner) || !isAddress(item.authority) ||
            !isAddress(item.controller) || typeof item.uri !== 'string' || typeof item.nextUri !== 'string') ||
          review.scope !== relayrCallsScope(metadataReviewCalls(review))),
  conflicts: (previous, review) => previous.scope !== review.scope || !isAddressEqual(previous.account, review.account)
    ? 'Finish or close the original metadata review before reviewing another update for this project.'
    : null,
  bigints: false,
  storageLine: 'Allow browser storage before submitting this metadata update.',
})

export function readMetadataReview(rows: readonly { chainId: number; projectId: number }[]): MetadataReview | null {
  if (typeof window === 'undefined') return null
  for (const row of rows) {
    const review = metadataReviews.read(metadataReviewKey(row))
    if (review) return review
  }
  return null
}

/** Saved under its destinations' `locks`, which it checks first. */
async function saveMetadataReview(review: MetadataReview, locks: TabLocks): Promise<void> {
  if (typeof window === 'undefined') return
  await fence(locks, metadataReviews.save)(review)
}

async function clearMetadataReview(review: MetadataReview): Promise<void> {
  return withMetadataReviewLocks(review.destinations, async () => {
    if (loadRelayrPendingSession(review.scope)) {
      throw new Error('The original metadata authorizations are already published. Resume that saved update before changing it.')
    }
    removeMetadataReview(review)
  })
}

function removeMetadataReview(review: MetadataReview): void {
  if (typeof window === 'undefined') return
  metadataReviews.clear(review)
}

/** Stable JSON identity makes equivalent per-chain metadata share a single pin. */
function metadataJsonKey(value: unknown): string {
  return JSON.stringify(value, (_key, item) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]]))
      : item)
}

export function MetadataEditor({
  suckerGroupId,
  rows,
  isRevnet = false,
  initial,
  onCancel,
  onDone,
}: {
  rows: EditChainState[]
  suckerGroupId?: string | null
  isRevnet?: boolean
  initial: AuthorityEditProfile
  onCancel: () => void
  onDone: () => void
}) {
  // Leaving the editor ends a Safe app proposal's wait for its execution.
  const flowSignal = useUnmountSignal()
  const [selected, setSelected] = useState<Set<number>>(
    // Metadata-only delegates need not be the indexed full revnet operator.
    // The live setter-specific permission check runs while building the review.
    () => new Set(rows.filter(row => !!row.controller).map(row => row.chainId)),
  )
  const [name, setName] = useState(initial.name)
  const [tagline, setTagline] = useState(initial.tagline)
  const [description, setDescription] = useState(initial.description)
  const [infoUri, setInfoUri] = useState(initial.infoUri ?? '')
  const [twitter, setTwitter] = useState(initial.twitter ?? '')
  const [discord, setDiscord] = useState(initial.discord ?? '')
  const [telegram, setTelegram] = useState(initial.telegram ?? '')
  const [whatsapp, setWhatsapp] = useState(initial.whatsapp ?? '')
  const [instagram, setInstagram] = useState(initial.instagram ?? '')
  const [payNotice, setPayNotice] = useState(initial.payDisclosure ?? '')
  const [logoFile, setLogoFile] = useState<File | null>(null)
  const [logoPreview, setLogoPreview] = useState<string | null>(null)
  // Compare the Advanced box with its own prefill so edits affect the same
  // custom keys everywhere while preserving unrelated per-chain properties.
  const [customText, setCustomText] = useState('')
  const [customBaseline, setCustomBaseline] = useState<Record<string, unknown>>({})
  const [customTouched, setCustomTouched] = useState(false)
  const [frozen, setFrozen] = useState<MetadataReview | null>(() => readMetadataReview(rows))
  const [reviewed, setReviewed] = useState(!!frozen)
  // A review restored on opening the page waits for its button; one the payer asked for starts at once.
  const [autoStart, setAutoStart] = useState(!frozen)
  const [done, setDone] = useState(false)
  const [busy, setBusy] = useState(false)
  const feedback = useAuthorityFeedback()
  const { message: status, setStatus } = feedback
  const [error, setError] = useState<string | null>(null)

  // This first-chain read only prefills the optional custom-property replacement.
  // Each destination's live URI is read separately when building the review.
  const metadataSource = rows.find(row => row.uri)
  const metadataUri = metadataSource?.uri ?? null
  const currentMetadata = useQuery({
    queryKey: ['authorityEditCurrentUriJson', metadataUri],
    enabled: !!metadataUri && !frozen,
    staleTime: 60_000,
    retry: 1,
    queryFn: () => fetchProjectMetadataJson(metadataUri!),
  })
  const otherKeys = preservedMetadataKeys(currentMetadata.data ?? null)
  const customLoading = !!metadataUri && currentMetadata.isLoading
  // A blank box after a failed read would read as "no custom properties" —
  // say so instead, and keep it locked (the save fails closed anyway).
  const customUnreadable = !!metadataUri && currentMetadata.isError
  const parsedCustom = parseCustomProperties(customText)

  // Prefill from the live JSON, and stop as soon as the user owns the box.
  useEffect(() => {
    if (customTouched) return
    setCustomText(customPropertiesText(currentMetadata.data ?? null))
    setCustomBaseline(customMetadataProperties(currentMetadata.data ?? null))
  }, [currentMetadata.data, customTouched])

  useEffect(
    () => () => {
      if (logoPreview) URL.revokeObjectURL(logoPreview)
    },
    [logoPreview],
  )

  const locked = !!frozen && !!loadRelayrPendingSession(frozen.scope)
  // Every earlier signature is dead: only Discard ends the session. The saved
  // review stays as the draft, and confirming it again signs afresh.
  const discardSession = frozen ? loadRelayrPendingSession(frozen.scope) : undefined
  const discardable = discardSession?.discardable
  const discarded = () => {
    setDone(false)
    setStatus(null)
    setError(null)
  }

  const invalidate = async () => {
    if (locked) return
    if (frozen) {
      try { await clearMetadataReview(frozen) }
      catch (invalidateError) {
        setError(invalidateError instanceof Error ? invalidateError.message : 'This metadata review is active in another tab.')
        return
      }
    }
    setFrozen(null)
    setReviewed(false)
    setError(null)
  }

  const chooseLogo = (file: File | null) => {
    if (logoPreview) URL.revokeObjectURL(logoPreview)
    setLogoPreview(null)
    setLogoFile(null)
    invalidate()
    if (!file) return
    if (!file.type.startsWith('image/')) {
      setError('Choose an image file for the logo.')
      return
    }
    if (file.size > MAX_LOGO_BYTES) {
      setError('Logos must be under 25 MB.')
      return
    }
    setLogoFile(file)
    setLogoPreview(URL.createObjectURL(file))
  }

  const chosen = rows.filter(row => selected.has(row.chainId))

  const review = async () => {
    if (busy) return
    setError(null)
    setStatus(null)
    setAutoStart(true)
    if (frozen) { setReviewed(true); return }
    if (!name.trim()) { setError('Give the project a name.'); return }
    if (!chosen.length) { setError('Choose at least one chain.'); return }
    const custom = parseCustomProperties(customText)
    if (!custom.ok) { setError(custom.error); return }
    const account = getAccount(wagmiConfig).address
    if (!account) { setError('Sign in first.'); return }
    setBusy(true)
    try {
      const pending = readMetadataReview(rows)
      if (pending && loadRelayrPendingSession(pending.scope)) {
        setFrozen(pending)
        setReviewed(true)
        return
      }
      const fields: [EditedMetadataKey, string, string, string][] = [
        ['name', 'Name', initial.name, name],
        ['projectTagline', 'Tagline', initial.tagline, tagline],
        ['description', 'Description', initial.description, description],
        ['payDisclosure', 'Payment notice', initial.payDisclosure ?? '', payNotice],
        ['infoUri', 'Website', initial.infoUri ?? '', infoUri],
        ['twitter', 'X / Twitter', initial.twitter ?? '', twitter],
        ['discord', 'Discord', initial.discord ?? '', discord],
        ['telegram', 'Telegram', initial.telegram ?? '', telegram],
        ['whatsapp', 'WhatsApp', initial.whatsapp ?? '', whatsapp],
        ['instagram', 'Instagram', initial.instagram ?? '', instagram],
      ]
      const changed = fields.filter(([, , before, after]) => before.trim() !== after.trim())
      const customKeys = customTouched ? [...new Set([
        ...Object.keys(customBaseline), ...Object.keys(custom.properties),
      ])].filter(key => !(key in customBaseline) || !(key in custom.properties) ||
        metadataJsonKey(customBaseline[key]) !== metadataJsonKey(custom.properties[key])) : []
      const edits: Partial<Record<EditedMetadataKey, string>> = Object.fromEntries(
        changed.map(([key, , , after]) => [key, after.trim()]),
      )
      if (logoFile) {
        setStatus('Uploading the logo…')
        edits.logoUri = (await jbCenterIpfs.pinImage(logoFile)).uri
      }
      const metadata = new Map<string, Promise<Record<string, unknown>>>()
      const pins = new Map<string, Promise<string>>()
      const destinations: MetadataDestination[] = []
      const confirmationRows: TxConfirmRow[] = []
      for (const row of chosen) {
        setStatus(`Reading the current profile on ${row.name}…`)
        const baseline = await readMetadataBaseline(row, isRevnet, account)
        if (destinations.length && !isAddressEqual(destinations[0].authority, baseline.authority)) {
          throw new Error('Choose chains controlled by the same owner/operator for one metadata update. Submit other authorities separately.')
        }
        let existing: Record<string, unknown> = {}
        if (baseline.uri) {
          if (!metadata.has(baseline.uri)) metadata.set(baseline.uri, fetchProjectMetadataJson(baseline.uri))
          existing = await metadata.get(baseline.uri)!
        }
        const nextCustom = customMetadataProperties(existing)
        for (const key of customKeys) {
          if (key in custom.properties) nextCustom[key] = custom.properties[key]
          else delete nextCustom[key]
        }
        const next = mergeProjectMetadata(existing, edits, customTouched ? nextCustom : undefined)
        const key = metadataJsonKey(next)
        if (!pins.has(key)) {
          setStatus(`Pinning the profile for ${row.name}…`)
          pins.set(key, jbCenterIpfs.pinJson(next).then(pin => pin.uri))
        }
        const nextUri = await pins.get(key)!
        destinations.push({ chainId: row.chainId, projectId: row.projectId,
          indexedAuthority: row.indexedAuthority, ...baseline, nextUri })
        confirmationRows.push({ label: row.name, value: `Project ${row.projectId}, ${baseline.controller}` })
        for (const [field, label, , after] of changed) {
          const before = typeof existing[field] === 'string' ? existing[field] as string : ''
          confirmationRows.push({ label: `${row.name}, ${label}`, value: `${reviewValue(before)} → ${reviewValue(after)}` })
        }
        if (logoFile) confirmationRows.push({ label: `${row.name}, Logo`, value: existing.logoUri ? 'Replaced' : 'Added' })
        for (const key of customKeys) confirmationRows.push({
          label: `${row.name}, Custom property ${key}`,
          value: key in custom.properties ? 'Set to the reviewed value' : 'Removed',
        })
        if (!changed.length && !logoFile && !customKeys.length) {
          confirmationRows.push({ label: `${row.name}, Fields`, value: 'Unchanged — this chain’s profile is re-pinned as is' })
        }
      }
      const nextReview: MetadataReview = { account, isRevnet, scope: '', destinations, rows: confirmationRows }
      nextReview.scope = relayrCallsScope(metadataReviewCalls(nextReview))
      // Every destination is rechecked after potentially slow metadata fetches and pins.
      for (const call of metadataReviewCalls(nextReview, false)) await call.reverifyAuthority?.()
      await withMetadataReviewLocks(nextReview.destinations, locks => saveMetadataReview(nextReview, locks))
      setFrozen(nextReview)
      setReviewed(true)
    } catch (reviewError) {
      setError(reviewError instanceof Error ? reviewError.message : 'Could not review project metadata.')
    } finally { setBusy(false) }
  }

  const closeReview = async () => {
    if (frozen && !loadRelayrPendingSession(frozen.scope)) {
      try { await clearMetadataReview(frozen) }
      catch (closeError) {
        setError(closeError instanceof Error ? closeError.message : 'This metadata review is active in another tab.')
        return
      }
      setFrozen(null)
    }
    setReviewed(false)
    setDone(false)
    setError(null)
  }

  const submit = async () => {
    if (!reviewed || !frozen || busy) return
    setBusy(true)
    setError(null)
    try {
      await withMetadataReviewLocks(frozen.destinations, async locks => {
        const account = getAccount(wagmiConfig).address
        if (!account || !isAddressEqual(account, frozen.account)) throw new Error('Connect the wallet that reviewed this metadata update.')
        // A paid bundle is proven before any recheck, and signed again only by its own calls (ruling R114).
        await saveMetadataReview(frozen, locks)
        const calls = metadataReviewCalls(frozen)
        const result = await runAuthorityCalls({ calls, onProgress: feedback.onProgress, signal: flowSignal(), locks })
        feedback.finish(result, outcomeMessage(result, `Project metadata updated on ${calls.length} chain${calls.length === 1 ? '' : 's'}.`))
        removeMetadataReview(frozen)
        setDone(true)
        // Display refresh failure cannot change the completed transaction outcome.
        await Promise.all(frozen.destinations.map(destination =>
          refreshProjectDisplay(destination.chainId, destination.projectId, suckerGroupId),
        )).catch(() => undefined)
        onDone()
      })
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : 'Could not update project metadata.')
    } finally { setBusy(false) }
  }

  const preview = logoPreview ?? projectLogoUrl(initial.logoUri)

  return (
    <div className="mt-4 rounded-xl border border-smoke-200 p-4 max-sm:rounded-none max-sm:border-x-0 max-sm:border-b-0 max-sm:px-0 max-sm:pb-0">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm font-medium text-ink">Edit project metadata</p>
        <button
          type="button"
          onClick={onCancel}
          disabled={busy}
          className="text-xs text-smoke-700 hover:text-ink"
        >
          Cancel
        </button>
      </div>

      <div className="mt-4">
        <EditChainPicker
          rows={rows.map(row => ({ ...row, error: row.controller ? null : row.error }))}
          selected={selected}
          onChange={next => {
            setSelected(next)
            invalidate()
          }}
          disabled={busy || locked}
        />
        <p className="mt-2 text-xs leading-relaxed text-smoke-500">
          Only the fields you change are saved, on every selected chain.
        </p>
      </div>

      <div className="mt-4 grid gap-4">
        <TextField
          label="Name"
          value={name}
          onChange={value => {
            setName(value.slice(0, 100))
            invalidate()
          }}
          disabled={busy || locked}
          required
        />
        <TextField
          label="Tagline"
          value={tagline}
          onChange={value => {
            setTagline(value.slice(0, 100))
            invalidate()
          }}
          disabled={busy || locked}
          placeholder="One line about the project"
        />
        <div>
          <label htmlFor="edit-description" className="field-label">Description</label>
          <MarkdownField
            id="edit-description"
            value={description}
            onChange={value => {
              setDescription(value.slice(0, 10000))
              invalidate()
            }}
            disabled={busy || locked}
            placeholder=""
          />
        </div>
        <label className="block">
          <span className="field-label">Payment notice</span>
          <textarea
            value={payNotice}
            onChange={event => {
              setPayNotice(event.target.value.slice(0, 1000))
              invalidate()
            }}
            disabled={busy || locked}
            rows={2}
            placeholder="Shown to payers before they pay"
            className="input-well mt-1.5 w-full resize-y px-3 py-2.5 text-sm leading-relaxed disabled:opacity-60"
          />
        </label>
      </div>

      <div className="mt-4">
        <span className="field-label">Logo</span>
        <div className="mt-2 flex items-center gap-3">
          {preview ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={preview}
              alt="Logo preview"
              className="h-14 w-14 rounded-lg border border-smoke-200 object-cover"
            />
          ) : (
            <span className="flex h-14 w-14 items-center justify-center rounded-lg border border-dashed border-smoke-300 text-lg">
              🧃
            </span>
          )}
          <label className="btn-secondary min-h-[36px] cursor-pointer px-3 text-xs">
            {preview ? 'Change logo' : 'Upload logo'}
            <input
              type="file"
              accept="image/*"
              disabled={busy || locked}
              className="sr-only"
              onChange={event => chooseLogo(event.target.files?.[0] ?? null)}
            />
          </label>
        </div>
      </div>

      <details className="mt-4 border-t border-smoke-200 pt-3">
        <summary className="cursor-pointer text-sm font-medium text-ink">
          Links
        </summary>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          {[
            ['Website', infoUri, setInfoUri],
            ['X / Twitter', twitter, setTwitter],
            ['Discord', discord, setDiscord],
            ['Telegram', telegram, setTelegram],
            ['WhatsApp', whatsapp, setWhatsapp],
            ['Instagram', instagram, setInstagram],
          ].map(([label, value, setter]) => (
            <TextField
              key={label as string}
              label={label as string}
              value={value as string}
              onChange={next => {
                ;(setter as (value: string) => void)(next.slice(0, 300))
                invalidate()
              }}
              disabled={busy || locked}
              placeholder="https://… or handle"
            />
          ))}
        </div>
      </details>

      <details className="mt-3 border-t border-smoke-200 pt-3">
        <summary className="cursor-pointer text-sm font-medium text-ink">
          Custom properties (JSON)
        </summary>
        <p className="mt-2 text-xs leading-relaxed text-smoke-500">
          {metadataSource ? `Prefilled from ${metadataSource.name}. ` : ''}
          Keys you add, change, or remove are updated on every selected chain.
          Unchanged keys and other chains&apos; extra custom properties are kept.
        </p>
        <textarea
          aria-label="Custom properties (JSON)"
          value={customText}
          onChange={event => {
            setCustomText(event.target.value)
            setCustomTouched(true)
            invalidate()
          }}
          disabled={busy || locked || customLoading || customUnreadable}
          rows={6}
          spellCheck={false}
          placeholder={
            customLoading || customUnreadable ? '' : '{\n  "leagueID": 42\n}'
          }
          className="input-well mt-2 w-full resize-y px-3 py-2.5 font-mono text-xs leading-relaxed disabled:opacity-60"
        />
        {customLoading ? (
          <p className="mt-2 text-xs text-smoke-500">
            Loading this project&apos;s current custom properties…
          </p>
        ) : customUnreadable ? (
          <p className="mt-2 text-xs text-red-700">
            This project&apos;s current metadata could not be read, so its
            custom properties are unknown. A save retries the read and fails
            if it still can&apos;t load.
          </p>
        ) : null}
        {!parsedCustom.ok ? (
          <p className="mt-2 text-xs text-red-700">{parsedCustom.error}</p>
        ) : parsedCustom.collisions.length > 0 ? (
          <p className="mt-2 text-xs text-smoke-500">
            The form above owns {parsedCustom.collisions.join(', ')}, so{' '}
            {parsedCustom.collisions.length === 1 ? 'it is' : 'they are'}{' '}
            ignored here.
          </p>
        ) : null}
        {otherKeys.length > 0 ? (
          <p className="mt-2 text-xs text-smoke-500">
            Also kept as-is: {otherKeys.join(', ')}
          </p>
        ) : null}
      </details>

      <div className="mt-4 flex justify-end">
        <button
          type="button"
          onClick={() => void review()}
          disabled={busy || (!frozen && (!name.trim() || !selected.size))}
          className="btn-primary min-h-[44px] px-4 text-sm sm:min-h-9"
        >
          {locked ? 'Resume original metadata update' : 'Save project details'}
        </button>
      </div>
      {status && !reviewed ? (
        <p className="mt-2 text-xs text-smoke-700">{status}</p>
      ) : null}
      {error && !reviewed ? <ErrorNote message={error} /> : null}

      {reviewed ? (
        <TxProgress
          open
          title={done ? feedback.queued ? 'Proposed to Safe' : 'Project metadata updated' : 'Confirm project metadata'}
          rows={frozen?.rows ?? []}
          steps={destinationSteps(frozen?.destinations ?? [], 'Set project metadata')}
          receiptPending={busy && feedback.receiptPending}
          relayrProgress={feedback.relayrProgress}
          stepsIntro={feedback.stepsIntro}
          activeIndex={feedback.index ?? -1}
          status={status}
          error={discardable ? null : error}
          busy={busy}
          complete={done}
          start={autoStart ? () => void submit() : undefined}
          next={!busy && !done ? { label: error ? 'Try again' : autoStart ? 'Review again' : 'Resume', onClick: () => void submit() } : null}
          onClose={closeReview}
        >
          {!done && !feedback.relayrProgress ? <SavedAuthorityProgress session={discardSession} stopped={!busy} /> : null}
          {/* Its retry stays beside Discard: the recheck refuses calls that ran, and a paid bundle that ran completes. */}
          {discardable && frozen ? <RelayrDiscard scope={frozen.scope} reason={discardable} paymentUnmatched={discardSession?.paymentUnmatched} onDiscarded={discarded} /> : null}
          {frozen && !done ? <RelayrStartOver scope={frozen.scope} hidden={busy} onDone={() => void closeReview()} /> : null}
        </TxProgress>
      ) : null}
    </div>
  )
}

const TOKEN_SAME_ADDRESS_EVERY_CHAIN =
  'The token gets the same address on every chain you sign from this account.'

type TokenSaltRow = {
  chainId?: number
  projectId?: number
  name?: string
  authority?: Address | null
  controller?: Address | null
  tokenImplementation?: Address | null
  token: Address | null
  tokenName: string | null
  tokenSymbol: string | null
}

/**
 * The one CREATE2 salt every `deployERC20For` in a review shares, so all the
 * chains of a project land the token on the SAME address (the ecosystem's
 * omnichain ERC-20 convention). It anchors on the metadata of a token the
 * project already holds on some chain when there is one, so extending onto a
 * new chain reproduces the original address even after a rename. A token first
 * deployed with Juicescan's older salt keeps that salt when it is the one that
 * reproduces the address.
 *
 * `sameAddress` is null when there is no existing token to match or the match
 * could not be checked, and false when this account cannot reproduce it.
 */
export function tokenDeployPlan(
  rows: readonly TokenSaltRow[],
  name: string,
  symbol: string,
  chosen?: ReadonlySet<number>,
): { salt: Hex; anchor: TokenSaltRow | null; sameAddress: boolean | null } {
  const anchor =
    rows.find(row => row.token && row.tokenName && row.tokenSymbol) ?? null
  const shared = omnichainTokenSalt(
    anchor?.tokenName ?? name,
    anchor?.tokenSymbol ?? symbol,
  )
  if (!anchor?.token) return { salt: shared, anchor: null, sameAddress: null }
  const existing = anchor.token.toLowerCase()
  const lands = (salt: Hex, row: TokenSaltRow) =>
    predictTokenAddress({
      sender: row.authority!,
      controller: row.controller!,
      tokens: jbV6ContractAddress[JBCoreContracts.JBTokens][row.chainId as JBChainId],
      implementation: row.tokenImplementation!,
      salt,
    }).toLowerCase() === existing
  const missing = rows.filter(
    row => !row.token && (!chosen || chosen.has(row.chainId!)),
  )
  if (
    !missing.length ||
    missing.some(
      row =>
        !row.chainId || !row.authority || !row.controller || !row.tokenImplementation,
    )
  ) {
    return { salt: shared, anchor, sameAddress: null }
  }
  const candidates = [
    shared,
    ...rows
      .filter(row => row.projectId !== undefined)
      .map(row => legacyTokenSalt(BigInt(row.projectId!), anchor.tokenSymbol!)),
  ]
  const salt = candidates.find(candidate =>
    missing.every(row => lands(candidate, row)),
  )
  return { salt: salt ?? shared, anchor, sameAddress: Boolean(salt) }
}

export function TokenEditor({
  rows,
  fallbackName,
  onCancel,
  onDone,
}: {
  rows: EditChainState[]
  fallbackName: string
  onCancel: () => void
  onDone: () => void
}) {
  const commonName =
    rows.find(row => row.tokenName)?.tokenName ?? fallbackName
  const commonSymbol = rows.find(row => row.tokenSymbol)?.tokenSymbol ?? ''
  const [selected, setSelected] = useState<Set<number>>(
    () => new Set(rows.filter(row => !row.error).map(row => row.chainId)),
  )
  const [name, setName] = useState(commonName)
  const [symbol, setSymbol] = useState(commonSymbol)
  const chosen = rows.filter(row => selected.has(row.chainId))
  const action = tokenAction(chosen)
  const [error, setError] = useState<string | null>(null)
  // The token calls have no recheck of their own: after Discard they go out only after a fresh review (ruling R114 (f)).
  const tokenRun = useAuthorityRun<{
    calls: AuthorityCall[]
    addressNote: string
    rows: TxConfirmRow[]
    subject: string
    completed: string
  }>()
  const review = tokenRun.plan
  const { busy, state } = tokenRun

  const invalidate = () => {
    tokenRun.close()
    setError(null)
  }

  const buildReview = async () => {
    setError(null)
    if (!chosen.length) {
      setError('Choose at least one chain.')
      return
    }
    if (!name.trim()) {
      setError('Give the token a name.')
      return
    }
    if (!isProjectTokenSymbol(symbol)) {
      setError(TOKEN_SYMBOL_INSTRUCTIONS)
      return
    }
    try {
      const deploys = chosen.some(row => !row.token)
      // Extending an existing token: each new chain's implementation decides the address it would get.
      const extending = deploys && rows.some(row => row.token)
      const planRows = extending
        ? await Promise.all(
            rows.map(async row =>
              row.token || !selected.has(row.chainId)
                ? row
                : {
                    ...row,
                    tokenImplementation: await clientFor(row.chainId)
                      .readContract({
                        address: jbV6ContractAddress[JBCoreContracts.JBTokens][row.chainId],
                        abi: TOKEN_IMPLEMENTATION_ABI,
                        functionName: 'TOKEN',
                      })
                      .catch(() => {
                        throw new Error(
                          `Could not check the token's address on ${row.name}. Try again.`,
                        )
                      }),
                  },
            ),
          )
        : rows
      const { salt, anchor, sameAddress } = tokenDeployPlan(
        planRows,
        name,
        symbol,
        selected,
      )
      const edits = chosen.some(row => row.token)
      const fieldRows = (label: string, field: 'tokenName' | 'tokenSymbol', after: string) => {
        const values = chosen.map(row => {
          const before = row.token && row[field]
          return before?.trim() && before !== after ? `${before} → ${after}` : after
        })
        return values.every(value => value === values[0])
          ? [{ label, value: values[0] }]
          : chosen.map((row, index) => ({ label: `${row.name}, ${label}`, value: values[index] }))
      }
      tokenRun.review({
        subject: !deploys ? 'token metadata' : edits ? 'ERC-20 deployment and metadata update' : 'ERC-20 deployment',
        completed: !deploys ? 'Token metadata updated' : edits ? 'ERC-20 deployed and metadata updated' : 'ERC-20 deployed',
        rows: [
          ...fieldRows('Name', 'tokenName', name.trim()),
          ...fieldRows('Symbol', 'tokenSymbol', symbol),
          { label: 'On', value: chosen.map(row => row.name).join(', ') },
        ],
        addressNote: !deploys
          ? ''
          : !anchor
            ? ` ${TOKEN_SAME_ADDRESS_EVERY_CHAIN} ${TOKEN_SAME_ADDRESS_NOTE}`
            : sameAddress
              ? ` The token gets the same address as on ${anchor.name}.`
              : sameAddress === false
                ? ` The token's address will differ from ${anchor.name}: this account did not deploy it there with a salt.`
                : ` ${TOKEN_SAME_ADDRESS_EVERY_CHAIN}`,
        calls: chosen.map(row => {
          if (!row.authority || !row.controller) {
            throw new Error(`${row.name}: owner/operator or controller is unknown.`)
          }
          if (row.token) {
            return buildTokenMetadataAuthorityCall({
              chainId: row.chainId,
              authority: row.authority,
              controller: row.controller,
              projectId: BigInt(row.projectId),
              name: name.trim(),
              symbol,
            })
          }
          return buildDeployTokenAuthorityCall({
            chainId: row.chainId,
            authority: row.authority,
            controller: row.controller,
            projectId: BigInt(row.projectId),
            name: name.trim(),
            symbol,
            salt,
          })
        }),
      })
    } catch (reviewError) {
      setError(
        reviewError instanceof Error
          ? reviewError.message
          : 'Could not review token metadata.',
      )
    }
  }

  const submit = () => void tokenRun.run({
    outcome: (result, reviewed) => outcomeMessage(
      result,
      `${reviewed.completed} on ${reviewed.calls.length} chain${reviewed.calls.length === 1 ? '' : 's'}.`,
    ),
    failure: 'Could not complete the token action.',
    onSuccess: () => onDone(),
  })

  return (
    <div className="mt-4 rounded-xl border border-smoke-200 p-4 max-sm:rounded-none max-sm:border-x-0 max-sm:border-b-0 max-sm:px-0 max-sm:pb-0">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm font-medium text-ink">{action}</p>
        <button
          type="button"
          onClick={onCancel}
          disabled={busy}
          className="text-xs text-smoke-700 hover:text-ink"
        >
          Cancel
        </button>
      </div>

      <div className="mt-4">
        <EditChainPicker
          rows={rows}
          selected={selected}
          onChange={next => {
            setSelected(next)
            invalidate()
          }}
          disabled={busy}
        />
      </div>

      <div className="mt-4 grid gap-3 sm:grid-cols-[1fr_9rem]">
        <TextField
          label="Token name"
          value={name}
          onChange={value => {
            setName(value.slice(0, 100))
            invalidate()
          }}
          disabled={busy}
          required
        />
        <TextField
          label="Symbol"
          value={symbol}
          onChange={value => {
            setSymbol(normalizeProjectTokenSymbol(value))
            invalidate()
          }}
          disabled={busy}
          required
        />
      </div>

      <div className="mt-4 flex justify-end">
        <button
          type="button"
          onClick={() => void buildReview()}
          disabled={busy || !name.trim() || !isProjectTokenSymbol(symbol) || !selected.size}
          className="btn-primary min-h-[44px] px-4 text-sm sm:min-h-9"
        >
          {action}
        </button>
      </div>
      {error && !review ? <ErrorNote message={error} /> : null}

      {review ? (
        <TxProgress
          open
          title={state.status === 'done'
            ? hasUnexecutedSafeCall(state.result) ? 'Proposed to Safe' : review.completed
            : `Confirm ${review.subject}`}
          rows={review.rows}
          steps={review.calls.map(call => ({
            key: String(call.chainId),
            title: `${
              call.functionName === 'deployERC20For'
                ? 'Deploy the ERC-20'
                : 'Rename the token'
            } on ${chainName(call.chainId)}`,
          }))}
          {...tokenRun.progress(submit)}
          start={submit}
          onClose={invalidate}
        >
          {tokenRun.discard.element}
          <p className="text-xs leading-relaxed text-smoke-700">
            Existing balances are unchanged.
            {review.addressNote}
          </p>
        </TxProgress>
      ) : null}
    </div>
  )
}

/** Deploys the suckers that link this project with one the same account owns on another chain. */
export function ConnectChainEditor({
  rows,
  candidates,
  onCancel,
}: {
  rows: Pick<EditChainState, 'chainId' | 'projectId' | 'name' | 'authority' | 'error'>[]
  candidates: JBChainId[]
  onCancel: () => void
}) {
  const [chainId, setChainId] = useState<JBChainId>(candidates[0])
  const [projectId, setProjectId] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [checking, setChecking] = useState(false)
  // The salt is part of the reviewed calls: after Discard a fresh review makes a new one.
  const connectRun = useAuthorityRun<{ calls: AuthorityCall[]; assets: string; target: string }>()
  const review = connectRun.plan
  const { busy, done } = connectRun
  const invalidate = () => {
    connectRun.close()
    setError(null)
  }

  const buildReview = async () => {
    setError(null)
    setChecking(true)
    try {
      const { calls, assets } = await planChainConnection({
        members: rows,
        targetChainId: chainId,
        targetProjectId: BigInt(projectId),
        salt: bytesToHex(crypto.getRandomValues(new Uint8Array(32))),
        clientFor,
      })
      connectRun.review({ calls, assets: connectAssetNames(assets), target: `${chainName(chainId)} #${projectId}` })
    } catch (reviewError) {
      setError(reviewError instanceof Error ? reviewError.message : 'Could not review the connection.')
    } finally {
      setChecking(false)
    }
  }

  const submit = () => void connectRun.run({
    outcome: (result, reviewed) => outcomeMessage(result, `Connected on ${reviewed.calls.length} chains.`),
    failure: 'Could not connect the chains.',
  })

  return (
    <div className="mt-4 rounded-xl border border-smoke-200 p-4 max-sm:rounded-none max-sm:border-x-0 max-sm:border-b-0 max-sm:px-0 max-sm:pb-0">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm font-medium text-ink">Connect a chain</p>
        <button type="button" onClick={onCancel} disabled={busy} className="text-xs text-smoke-700 hover:text-ink">
          Cancel
        </button>
      </div>
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <label className="block">
          <span className="field-label">Chain</span>
          <select
            value={chainId}
            onChange={event => { setChainId(Number(event.target.value) as JBChainId); invalidate() }}
            disabled={busy}
            className="input-well select-caret mt-1.5 min-h-[42px] w-full px-3 pr-9 text-sm disabled:opacity-60"
          >
            {candidates.map(id => <option key={id} value={id}>{chainName(id)}</option>)}
          </select>
        </label>
        <TextField
          label={`Project ID on ${chainName(chainId)}`}
          value={projectId}
          onChange={value => { setProjectId(value.replace(/\D/g, '').slice(0, 12)); invalidate() }}
          disabled={busy}
          required
        />
      </div>
      <div className="mt-4 flex justify-end">
        <button
          type="button"
          onClick={() => void buildReview()}
          disabled={busy || checking || !projectId || BigInt(projectId) === 0n}
          className="btn-primary min-h-[44px] px-4 text-sm sm:min-h-9"
        >
          {checking ? 'Checking…' : 'Review connection'}
        </button>
      </div>
      {error && !review ? <ErrorNote message={error} /> : null}

      {review ? (
        <TxProgress
          open
          title={done ? 'Chains connected' : 'Confirm connection'}
          rows={[
            { label: 'Connect', value: [...rows.map(row => `${row.name} #${row.projectId}`), review.target].join(', ') },
            { label: 'Tokens that can move', value: `Project tokens, ${review.assets}` },
          ]}
          steps={review.calls.map(call => ({ key: String(call.chainId), title: `Connect on ${chainName(call.chainId)}` }))}
          {...connectRun.progress(submit)}
          start={submit}
          onClose={invalidate}
        >
          {connectRun.discard.element}
          <p className="text-xs leading-relaxed text-smoke-700">
            Tokens can then move between these projects and be cashed out on either one. Connect only projects with the same rules.
          </p>
        </TxProgress>
      ) : null}
    </div>
  )
}

function TextField({
  label,
  value,
  onChange,
  disabled,
  placeholder,
  required,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  disabled: boolean
  placeholder?: string
  required?: boolean
}) {
  return (
    <label className="block">
      <span className="field-label">
        {label}
        {required ? <span className="ml-1 text-peel-500">*</span> : null}
      </span>
      <input
        type="text"
        value={value}
        onChange={event => onChange(event.target.value)}
        disabled={disabled}
        placeholder={placeholder}
        className="input-well mt-1.5 min-h-[42px] w-full px-3 text-sm disabled:opacity-60"
      />
    </label>
  )
}
