'use client'

import { invalidateProjectRoute } from '@/providers/ProjectRouteContext'

import { useQuery } from '@tanstack/react-query'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { Address } from 'viem'
import type { AuthorityDeployment } from '@/components/project/AuthorityOverview'
import { ModalShell } from '@/components/ui/ModalShell'
import { PaymentProcessingArtwork } from './PaymentProcessingArtwork'
import { TxProgress } from '@/components/ui/TxProgress'
import { ErrorNote } from '@/components/ui/TxError'
import { useRelayrDiscard } from '@/components/RelayrDiscard'
import { useUnmountSignal } from '@/hooks/useUnmountSignal'
import { useWallet } from '@/hooks/useWallet'
import {
  clientFor,
  hasUnexecutedSafeCall,
  readAuthorityOf,
  runAuthorityCalls,
  safeOutcomeMessage,
} from '@/lib/authority'
import {
  PROJECT_HANDLES_CHAIN_ID,
  PROJECT_HANDLE_RESOLVER_WRITE_GAS,
  PROJECT_HANDLE_TEXT_KEY,
  PROJECT_HANDLE_WRITE_GAS,
  buildSetEnsProjectRecordCall,
  buildSetProjectHandleCall,
  continueProjectHandleSetup,
  normalizeProjectHandle,
  projectHandleRecord,
  projectHandleSetupPhase,
  readBoundedProjectHandle,
  readBoundedProjectHandleParts,
  readDirectEnsProjectRecord,
} from '@/lib/project-handles'
import { navigateToProjectHandle } from '@/lib/project-handle-route'
import { chainName } from '@/lib/urn'
import { simulateStateChangingTransaction } from '@bananapus/nana-sdk-core/review'
import { revnetOperatorFromPermissionHistory } from '@/lib/project-fallback'
import { deploySafeSameAddress, SAFE_SERVICE } from '@/lib/safe'
import {
  isDeployableSafeAuthority,
  validateSafeCreationForCurrentPolicy,
} from '@bananapus/nana-sdk-core/safe'
import { safeQueueUrl } from '@/lib/safe-service-config'
import {
  readCrossChainHandleAuthority,
  readSafeCreation,
  UnprovenSafeError,
  unprovenSafeLine,
} from '@/lib/cross-chain-authority'

type ProjectHandleState = {
  authority: Address | null
  claimedHandle: string | null
  verifiedHandle: string | null
  textRecord: string | null
}

type ScopedProjectHandleDraft = {
  key: string
  ensName: string
}

class EnsRecordCompletedExternally extends Error {}
class HandleClaimCompletedExternally extends Error {}

const DEFAULT_SITE_ORIGIN = (
  process.env.NEXT_PUBLIC_SITE_URL ?? 'http://localhost:3001'
).replace(/\/+$/u, '')
const NO_DIRECT_RESOLVER = 'The Juicebox handle contract uses the ENSv1 registry. It has no resolver for this name. Names that resolve only through ENSv2 or a parent name cannot be used as project handles yet.'
const UNREADABLE_ENS_RECORD = 'Could not verify the ENS record on Ethereum.'
const PROJECT_HANDLE_DRAFT_PREFIX = 'jbm-project-handle-draft-v1'

function projectHandleDraftKey(
  chainId: number,
  projectId: number,
  authority: Address,
): string {
  return `${PROJECT_HANDLE_DRAFT_PREFIX}:${chainId}:${projectId}:${authority.toLowerCase()}`
}

function loadProjectHandleDraft(key: string | null): string | null {
  if (!key || typeof window === 'undefined') return null
  try {
    const stored = window.localStorage?.getItem(key)
    if (!stored) return null
    const normalized = normalizeProjectHandle(stored)
    return normalized?.ensName === stored ? stored : null
  } catch {
    return null
  }
}

function saveProjectHandleDraft(key: string | null, value: string): void {
  if (!key || typeof window === 'undefined') return
  const normalized = normalizeProjectHandle(value)
  if (!normalized) return
  try {
    window.localStorage?.setItem(key, normalized.ensName)
  } catch {
    // Storage may be unavailable; component state still preserves this visit.
  }
}

function clearProjectHandleDraft(
  key: string | null,
  expectedEnsName: string,
): void {
  if (!key || typeof window === 'undefined') return
  try {
    // Do not let a late completion erase a newer handle the user explicitly
    // selected for this project/authority scope.
    if (window.localStorage?.getItem(key) !== expectedEnsName) return
    window.localStorage.removeItem(key)
  } catch {
    // A failed removal is harmless: live verification wins on the next open.
  }
}

function errorMessage(reason: unknown): string {
  return reason instanceof Error ? reason.message : 'Something went wrong.'
}

function dedupeAddresses(addresses: readonly Address[]): Address[] {
  const seen = new Set<string>()
  return addresses.filter(address => {
    const key = address.toLowerCase()
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/**
 * Whether the project's authority on `deployment`'s chain may publish its
 * Ethereum handle, or null on Ethereum, where it always may.
 */
async function readHandleAuthority(
  deployment: AuthorityDeployment,
  authority: Address,
) {
  if (deployment.chainId === PROJECT_HANDLES_CHAIN_ID) return null
  return readCrossChainHandleAuthority({
    sourceChainId: deployment.chainId,
    sourceClient: clientFor(deployment.chainId),
    mainnetClient: clientFor(PROJECT_HANDLES_CHAIN_ID),
    authority,
    service: SAFE_SERVICE,
  })
}

async function readProjectHandleState(
  deployment: AuthorityDeployment,
  revnetOperatorCandidates: readonly Address[],
): Promise<ProjectHandleState> {
  const authority = await readAuthorityOf(clientFor(deployment.chainId), deployment, {
    detectRevnet: true,
    indexedCandidates: revnetOperatorCandidates,
    strict: true,
  })
  if (!authority) {
    return {
      authority: null,
      claimedHandle: null,
      verifiedHandle: null,
      textRecord: null,
    }
  }

  const registry = clientFor(PROJECT_HANDLES_CHAIN_ID)
  const [parts, verified] = await Promise.all([
    readBoundedProjectHandleParts(registry, {
      chainId: deployment.chainId,
      projectId: deployment.projectId,
      setter: authority,
    }),
    readBoundedProjectHandle(registry, {
      chainId: deployment.chainId,
      projectId: deployment.projectId,
      setter: authority,
    }),
  ])
  const claimed = parts
    ? normalizeProjectHandle([...parts].reverse().join('.'))
    : null
  const verifiedHandle = verified
  const textRecord = claimed
    ? (await readDirectEnsProjectRecord(registry, claimed.ensName)).textRecord
    : null
  return {
    authority,
    claimedHandle: claimed?.handle ?? null,
    verifiedHandle,
    textRecord,
  }
}

async function readProjectHandleStateWithPermissionHistory(
  deployment: AuthorityDeployment,
  revnetOperatorCandidates: readonly Address[],
): Promise<ProjectHandleState> {
  const fast = await readProjectHandleState(
    deployment,
    revnetOperatorCandidates,
  )
  if (fast.authority) return fast
  const permissionOperator = await revnetOperatorFromPermissionHistory({
    chainId: deployment.chainId,
    projectId: deployment.projectId,
  })
  return permissionOperator
    ? readProjectHandleState(
        deployment,
        dedupeAddresses([...revnetOperatorCandidates, permissionOperator]),
      )
    : fast
}

/**
 * Owner/Operator handle editor. A user-chosen ENS record names exactly this
 * viewed chain/project tuple; sibling deployments are never silently batched.
 */
export function ProjectHandleCard({
  deployment,
  isRevnet,
  revnetOperatorCandidates = [],
}: {
  deployment: AuthorityDeployment
  isRevnet: boolean
  revnetOperatorCandidates?: readonly Address[]
}) {
  const { address, openSignIn } = useWallet()
  // Leaving the card ends a Safe app proposal's wait for its execution.
  const flowSignal = useUnmountSignal()
  const liveOperatorCandidates = useMemo(
    () =>
      dedupeAddresses([
        ...revnetOperatorCandidates,
        ...(address ? [address] : []),
      ]),
    [address, revnetOperatorCandidates],
  )
  const stateQuery = useQuery({
    queryKey: [
      'projectHandle',
      deployment.chainId,
      deployment.projectId,
      deployment.indexedAuthority,
      liveOperatorCandidates.join(','),
      isRevnet,
    ],
    staleTime: 30_000,
    retry: 1,
    queryFn: () =>
      readProjectHandleStateWithPermissionHistory(
        deployment,
        liveOperatorCandidates,
      ),
  })
  const [editing, setEditing] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [input, setInput] = useState('')
  const [memoryDraft, setMemoryDraft] =
    useState<ScopedProjectHandleDraft | null>(null)
  const openedDraftKey = useRef<string | null>(null)
  const [busy, setBusy] = useState<'ens' | 'claim' | 'safe' | null>(null)
  const [sequenceRunning, setSequenceRunning] = useState(false)
  const [receiptPending, setReceiptPending] = useState(false)
  const [progress, setProgress] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const discard = useRelayrDiscard(() => setError(null))
  const [pendingSafe, setPendingSafe] = useState<Address | null>(null)
  const siteOrigin = DEFAULT_SITE_ORIGIN
  const normalized = useMemo(() => normalizeProjectHandle(input), [input])
  const draftKey = useMemo(() => {
    const authority = stateQuery.data?.authority
    return authority
      ? projectHandleDraftKey(
          deployment.chainId,
          deployment.projectId,
          authority,
        )
      : null
  }, [
    deployment.chainId,
    deployment.projectId,
    stateQuery.data?.authority,
  ])
  const expectedRecord = projectHandleRecord(
    deployment.chainId,
    deployment.projectId,
  )

  const previewQuery = useQuery({
    queryKey: ['projectHandlePreview', normalized?.ensName, expectedRecord],
    enabled: editing && !!normalized,
    staleTime: 15_000,
    retry: 1,
    queryFn: async () => {
      const client = clientFor(PROJECT_HANDLES_CHAIN_ID)
      return readDirectEnsProjectRecord(client, normalized!.ensName)
    },
  })
  const safeDeploymentQuery = useQuery({
    queryKey: [
      'projectHandleSafeDeployment',
      deployment.chainId,
      stateQuery.data?.authority,
    ],
    // Also read for a handle already published, which links only once its
    // authority is trusted on Ethereum.
    enabled:
      (editing || !!stateQuery.data?.verifiedHandle) &&
      deployment.chainId !== PROJECT_HANDLES_CHAIN_ID &&
      !!stateQuery.data?.authority,
    staleTime: 15_000,
    retry: 1,
    queryFn: async () => {
      const authority = await readHandleAuthority(
        deployment,
        stateQuery.data!.authority!,
      )
      if (!authority || authority.status === 'unknown') {
        throw new Error('Could not verify the cross-chain authority policy.')
      }
      return authority
    },
  })

  useEffect(() => {
    if (!editing) {
      openedDraftKey.current = null
      return
    }
    if (openedDraftKey.current === draftKey) return
    openedDraftKey.current = draftKey
    const resumable =
      memoryDraft?.key === draftKey
        ? memoryDraft.ensName
        : loadProjectHandleDraft(draftKey)
    if (draftKey && resumable) {
      setMemoryDraft({ key: draftKey, ensName: resumable })
    }
    setInput(
      resumable ??
        (stateQuery.data?.claimedHandle
          ? `${stateQuery.data.claimedHandle}.eth`
          : ''),
    )
  }, [draftKey, editing, memoryDraft, stateQuery.data?.claimedHandle])

  useEffect(() => {
    const stored =
      memoryDraft?.key === draftKey
        ? memoryDraft.ensName
        : loadProjectHandleDraft(draftKey)
    const storedHandle = stored ? normalizeProjectHandle(stored)?.handle : null
    const crossChainPolicyVerified =
      deployment.chainId === PROJECT_HANDLES_CHAIN_ID ||
      safeDeploymentQuery.data?.allowed === true
    if (
      stored &&
      storedHandle &&
      storedHandle === stateQuery.data?.verifiedHandle &&
      crossChainPolicyVerified
    ) {
      setMemoryDraft(current =>
        current?.key === draftKey && current.ensName === stored
          ? null
          : current,
      )
      clearProjectHandleDraft(draftKey, stored)
    }
  }, [
    deployment.chainId,
    draftKey,
    memoryDraft,
    safeDeploymentQuery.data?.allowed,
    stateQuery.data?.verifiedHandle,
  ])

  const openEditor = () => {
    setError(null)
    setProgress(null)
    setConfirming(false)
    const resumable =
      memoryDraft?.key === draftKey
        ? memoryDraft.ensName
        : loadProjectHandleDraft(draftKey)
    if (draftKey && resumable && memoryDraft?.key !== draftKey) {
      setMemoryDraft({ key: draftKey, ensName: resumable })
    }
    openedDraftKey.current = draftKey
    setInput(
      resumable ??
        (stateQuery.data?.claimedHandle
          ? `${stateQuery.data.claimedHandle}.eth`
          : ''),
    )
    setEditing(true)
  }

  const setEnsRecord = async (): Promise<boolean> => {
    if (!normalized) {
      setError('Enter a valid ENS name ending in .eth.')
      return false
    }
    if (!address) {
      openSignIn()
      return false
    }
    setBusy('ens')
    setError(null)
    discard.capture(null)
    setProgress('Checking the ENS resolver…')
    try {
      const client = clientFor(PROJECT_HANDLES_CHAIN_ID)
      const currentState = await readDirectEnsProjectRecord(
        client,
        normalized.ensName,
      )
      const resolver = currentState.resolver
      if (!resolver) {
        throw new Error(NO_DIRECT_RESOLVER)
      }
      const current = currentState.textRecord
      if (current === null) throw new Error(UNREADABLE_ENS_RECORD)
      if (current === expectedRecord) {
        setPendingSafe(null)
        setProgress('ENS record already matches this project.')
        await previewQuery.refetch()
        return true
      }

      const request = buildSetEnsProjectRecordCall({
        resolver,
        ensName: normalized.ensName,
        chainId: deployment.chainId,
        projectId: deployment.projectId,
      })
      // Registry/NameWrapper ownership is the Safe-aware default, but custom
      // resolvers can authorize delegates. Let the connected account prove
      // that exact permission with a setText simulation before falling back
      // to the nominal ENS controller.
      let writeAuthority = currentState.controller
      try {
        await simulateStateChangingTransaction(client, {
          from: address,
          to: request.target,
          data: request.data,
          gas: PROJECT_HANDLE_RESOLVER_WRITE_GAS,
        })
        writeAuthority = address
      } catch {
        // Not a direct resolver delegate; use the ENS controller path below.
      }
      if (!writeAuthority) {
        throw new Error(
          `Neither the connected account nor a readable owner can update ${normalized.ensName}. Use the ENS manager to review resolver permissions.`,
        )
      }
      const reverifyEnsAuthority = async () => {
        const latest = await readDirectEnsProjectRecord(
          client,
          normalized.ensName,
        )
        if (latest.textRecord === expectedRecord) {
          throw new EnsRecordCompletedExternally()
        }
        if (
          !latest.resolver ||
          latest.resolver.toLowerCase() !== request.target.toLowerCase()
        ) {
          throw new Error(
            'The ENS resolver changed. Review the record update again.',
          )
        }
        if (latest.textRecord === null) throw new Error(UNREADABLE_ENS_RECORD)
        await simulateStateChangingTransaction(client, {
          from: writeAuthority,
          to: request.target,
          data: request.data,
          gas: PROJECT_HANDLE_RESOLVER_WRITE_GAS,
        })
      }
      const result = await runAuthorityCalls({
        signal: flowSignal(),
        calls: [
          {
            chainId: PROJECT_HANDLES_CHAIN_ID,
            authority: writeAuthority,
            target: request.target,
            data: request.data,
            gas: PROJECT_HANDLE_RESOLVER_WRITE_GAS,
            abi: request.abi,
            functionName: request.functionName,
            args: request.args,
            contractName: 'ENS resolver',
            label: `Set ${PROJECT_HANDLE_TEXT_KEY} record`,
            reverifyAuthority: reverifyEnsAuthority,
          },
        ],
        onProgress: update => {
          setProgress(update.message)
          setReceiptPending(!!update.receiptPending)
        },
      })
      if (hasUnexecutedSafeCall(result)) {
        setPendingSafe(writeAuthority)
        setProgress(
          safeOutcomeMessage(result, 'ENS record updated.', {
            instruction:
              'Complete it in Safe, then return here and use Resume handle setup.',
          }),
        )
        await previewQuery.refetch()
        return false
      }
      const confirmed = await readDirectEnsProjectRecord(
        client,
        normalized.ensName,
      )
      if (confirmed.textRecord !== expectedRecord) {
        throw new Error(
          `The transaction completed, but the exact resolver still does not return ${PROJECT_HANDLE_TEXT_KEY}=${expectedRecord}.`,
        )
      }
      setPendingSafe(null)
      invalidateProjectRoute()
      setProgress('ENS record updated and verified onchain.')
      await previewQuery.refetch()
      return true
    } catch (reason) {
      if (reason instanceof EnsRecordCompletedExternally) {
        setPendingSafe(null)
        setProgress('ENS record was completed externally and is verified onchain.')
        await previewQuery.refetch()
        return true
      }
      setError(errorMessage(reason))
      discard.capture(reason)
      return false
    } finally {
      setReceiptPending(false)
      setBusy(null)
    }
  }

  const publishHandle = async (): Promise<boolean> => {
    if (!normalized) {
      setError('Enter a valid ENS name ending in .eth.')
      return false
    }
    if (!address) {
      openSignIn()
      return false
    }
    setBusy('claim')
    setError(null)
    discard.capture(null)
    setProgress('Rechecking the ENS record and project authority…')
    try {
      const [live, textRecord] = await Promise.all([
        readProjectHandleStateWithPermissionHistory(
          deployment,
          liveOperatorCandidates,
        ),
        readDirectEnsProjectRecord(
          clientFor(PROJECT_HANDLES_CHAIN_ID),
          normalized.ensName,
        ).then(record => record.textRecord),
      ])
      if (textRecord !== expectedRecord) {
        throw new Error(
          `Set ${PROJECT_HANDLE_TEXT_KEY} to ${expectedRecord} on ${normalized.ensName} first.`,
        )
      }
      if (!live.authority) {
        throw new Error(
          `Could not verify the current ${isRevnet ? 'operator' : 'owner'}.`,
        )
      }

      if (live.verifiedHandle === normalized.handle) {
        const handleAuthority = await readHandleAuthority(
          deployment,
          live.authority,
        )
        if (handleAuthority?.status === 'unproven-creation') {
          throw new UnprovenSafeError(PROJECT_HANDLES_CHAIN_ID)
        }
        if (
          deployment.chainId !== PROJECT_HANDLES_CHAIN_ID &&
          !handleAuthority?.allowed
        ) {
          throw new Error(
            'The handle claim exists, but source-chain and Ethereum control of the authority no longer match.',
          )
        }
        setPendingSafe(null)
        setMemoryDraft(current =>
          current?.key === draftKey &&
          current.ensName === normalized.ensName
            ? null
            : current,
        )
        clearProjectHandleDraft(draftKey, normalized.ensName)
        setProgress(`@${normalized.handle} is already verified onchain.`)
        await Promise.all([stateQuery.refetch(), previewQuery.refetch()])
        return true
      }

      const request = buildSetProjectHandleCall({
        chainId: deployment.chainId,
        projectId: deployment.projectId,
        parts: normalized.parts,
      })
      const reverifyProjectHandleAuthority = async () => {
        const [current, currentRecord] = await Promise.all([
          readProjectHandleStateWithPermissionHistory(
            deployment,
            liveOperatorCandidates,
          ),
          readDirectEnsProjectRecord(
            clientFor(PROJECT_HANDLES_CHAIN_ID),
            normalized.ensName,
          ).then(record => record.textRecord),
        ])
        if (
          !current.authority ||
          current.authority.toLowerCase() !== live.authority!.toLowerCase()
        ) {
          throw new Error(
            `The current ${isRevnet ? 'operator' : 'owner'} changed. Review the handle claim again.`,
          )
        }
        if (currentRecord !== expectedRecord) {
          throw new Error(
            `The ENS ${PROJECT_HANDLE_TEXT_KEY} record changed. Review the handle claim again.`,
          )
        }
        if (current.verifiedHandle === normalized.handle) {
          const handleAuthority = await readHandleAuthority(
            deployment,
            current.authority,
          )
          if (handleAuthority?.status === 'unproven-creation') {
            throw new UnprovenSafeError(PROJECT_HANDLES_CHAIN_ID)
          }
          if (
            deployment.chainId !== PROJECT_HANDLES_CHAIN_ID &&
            !handleAuthority?.allowed
          ) {
            throw new Error(
              'The handle claim completed, but source-chain and Ethereum control of the authority no longer match.',
            )
          }
          throw new HandleClaimCompletedExternally()
        }
      }
      const result = await runAuthorityCalls({
        signal: flowSignal(),
        calls: [
          {
            chainId: PROJECT_HANDLES_CHAIN_ID,
            detectionChainId: deployment.chainId,
            authority: live.authority,
            target: request.target,
            data: request.data,
            gas: PROJECT_HANDLE_WRITE_GAS,
            abi: request.abi,
            functionName: request.functionName,
            args: request.args,
            contractName: 'JBProjectHandles',
            label: `Publish @${normalized.handle}`,
            reverifyAuthority: reverifyProjectHandleAuthority,
          },
        ],
        onProgress: update => {
          setProgress(update.message)
          setReceiptPending(!!update.receiptPending)
        },
      })
      if (hasUnexecutedSafeCall(result)) {
        setPendingSafe(live.authority)
        setProgress(
          safeOutcomeMessage(result, `@${normalized.handle} is now verified.`, {
            instruction:
              'Complete it in Safe, then return here and use Resume handle setup.',
          }),
        )
        await Promise.all([stateQuery.refetch(), previewQuery.refetch()])
        return false
      }
      setPendingSafe(null)
      const confirmed = await readProjectHandleStateWithPermissionHistory(
        deployment,
        liveOperatorCandidates,
      )
      if (confirmed.verifiedHandle !== normalized.handle) {
        throw new Error(
          `The transaction completed, but the current project authority's exact canonical handle is not @${normalized.handle}.`,
        )
      }
      if (confirmed.authority) {
        const handleAuthority = await readHandleAuthority(
          deployment,
          confirmed.authority,
        )
        if (handleAuthority?.status === 'unproven-creation') {
          throw new UnprovenSafeError(PROJECT_HANDLES_CHAIN_ID)
        }
        if (
          deployment.chainId !== PROJECT_HANDLES_CHAIN_ID &&
          !handleAuthority?.allowed
        ) {
          throw new Error(
            'The handle was published, but source-chain and Ethereum control of the authority no longer match.',
          )
        }
      }
      setMemoryDraft(current =>
        current?.key === draftKey && current.ensName === normalized.ensName
          ? null
          : current,
      )
      clearProjectHandleDraft(draftKey, normalized.ensName)
      invalidateProjectRoute()
      setProgress(`@${normalized.handle} is now verified onchain.`)
      await Promise.all([stateQuery.refetch(), previewQuery.refetch()])
      return true
    } catch (reason) {
      if (reason instanceof HandleClaimCompletedExternally) {
        setPendingSafe(null)
        setMemoryDraft(current =>
          current?.key === draftKey &&
          current.ensName === normalized.ensName
            ? null
            : current,
        )
        clearProjectHandleDraft(draftKey, normalized.ensName)
        setProgress(`@${normalized.handle} was completed externally and is verified onchain.`)
        await Promise.all([stateQuery.refetch(), previewQuery.refetch()])
        return true
      }
      setError(errorMessage(reason))
      discard.capture(reason)
      return false
    } finally {
      setReceiptPending(false)
      setBusy(null)
    }
  }

  const openConfirm = () => {
    if (!normalized) {
      setError('Enter a valid ENS name ending in .eth.')
      return
    }
    if (!address) {
      openSignIn()
      return
    }
    setError(null)
    setProgress(null)
    setConfirming(true)
  }

  const saveHandle = async () => {
    if (sequenceRunning || busy) return
    // Re-read and complete the ENS half even when the preview is stale. Only a
    // confirmed exact record advances to the independently authorized project
    // claim. A queued Safe step returns false, so the same button can resume
    // after execution without submitting the second write prematurely.
    setSequenceRunning(true)
    try {
      await continueProjectHandleSetup({
        ensureEnsRecord: setEnsRecord,
        ensureAuthorityClaim: publishHandle,
      })
    } finally {
      setSequenceRunning(false)
    }
  }

  const deployMainnetSafe = async () => {
    if (!address) {
      openSignIn()
      return
    }
    const authority = stateQuery.data?.authority
    if (!authority) {
      setError('Could not verify the current project authority.')
      return
    }
    setBusy('safe')
    setError(null)
    setProgress('Rechecking the project Safe…')
    try {
      const before = await readHandleAuthority(deployment, authority)
      if (!before?.source || before.source.kind !== 'safe') {
        throw new Error(
          'The current project authority is no longer readable as a Safe.',
        )
      }
      if (!isDeployableSafeAuthority(before.source)) {
        throw new Error(
          'This Safe cannot be replayed automatically: its owners must be EOAs and its guard and module list must be empty.',
        )
      }
      if (
        !before.source.owners.some(
          owner => owner.toLowerCase() === address.toLowerCase(),
        )
      ) {
        throw new Error(`Switch to a signer of the project Safe ${authority}.`)
      }
      if (before.status === 'valid-safe') {
        setProgress('The same-address Safe is already deployed on Ethereum.')
        await safeDeploymentQuery.refetch()
        return
      }
      if (before.status === 'unproven-creation') {
        throw new UnprovenSafeError(PROJECT_HANDLES_CHAIN_ID)
      }
      if (before.mainnet?.kind !== 'eoa') {
        throw new Error(
          'The same address on Ethereum is already a different contract and cannot be deployed as this project Safe.',
        )
      }
      setProgress('Reading the Safe’s canonical creation…')
      const creation = await readSafeCreation(
        deployment.chainId,
        authority,
        SAFE_SERVICE,
      )
      if (!creation) {
        throw new Error('Could not read the Safe’s canonical creation config.')
      }
      if (!validateSafeCreationForCurrentPolicy(creation, before.source).valid) {
        throw new Error(
          'This Safe’s original initializer no longer matches its current owners, threshold, fallback handler, or supported implementation. Deploy and align the Ethereum Safe in Safe before publishing.',
        )
      }
      setProgress('Deploying the same Safe address on Ethereum…')
      await deploySafeSameAddress(
        PROJECT_HANDLES_CHAIN_ID,
        creation,
        authority,
        {
          onReceiptPending: setReceiptPending,
          sourceChainId: deployment.chainId,
          reverifyAuthority: async () => {
            const current = await readProjectHandleStateWithPermissionHistory(
              deployment,
              liveOperatorCandidates,
            )
            if (
              !current.authority ||
              current.authority.toLowerCase() !== authority.toLowerCase()
            ) {
              throw new Error(
                'The project owner/operator changed. Review the Safe deployment again.',
              )
            }
          },
          signal: flowSignal(),
        },
      )
      const confirmed = await readHandleAuthority(deployment, authority)
      if (confirmed?.status === 'unproven-creation') {
        throw new UnprovenSafeError(PROJECT_HANDLES_CHAIN_ID)
      }
      if (!confirmed?.allowed) {
        throw new Error(
          'The Safe was deployed, but its current Ethereum owners, threshold, or modules do not match the project-chain Safe. Align the policies before publishing.',
        )
      }
      setProgress('Same-address Safe deployed and verified on Ethereum.')
      await safeDeploymentQuery.refetch()
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setReceiptPending(false)
      setBusy(null)
    }
  }

  const current = stateQuery.data
  const displayedHandle = editing
    ? normalized?.handle
    : (current?.verifiedHandle ?? current?.claimedHandle)
  const displayedProjectUrl = `${siteOrigin}/@${displayedHandle ?? '<handle>'}`
  const preview = previewQuery.data
  const previewUnavailable = previewQuery.isError || (!!preview?.resolver && preview.textRecord === null)
  const textMatches = !previewUnavailable && preview?.textRecord === expectedRecord
  const setupPhase = normalized
    ? projectHandleSetupPhase({
        expectedRecord,
        textRecord: previewQuery.data?.textRecord,
        requestedHandle: normalized.handle,
        verifiedHandle: current?.verifiedHandle,
      })
    : null
  const alreadyVerified = setupPhase === 'verified'
  const handleAuthority = safeDeploymentQuery.data
  // A published handle resolves only while its authority is trusted on Ethereum.
  const handleTrust =
    deployment.chainId === PROJECT_HANDLES_CHAIN_ID || handleAuthority?.allowed
      ? 'trusted'
      : handleAuthority || safeDeploymentQuery.isError
        ? 'refused'
        : 'checking'
  const needsMainnetSafe = handleAuthority?.status === 'missing-mainnet-safe'
  const unprovenSafe = handleAuthority?.status === 'unproven-creation'
  const safePolicyMismatch =
    handleAuthority?.source?.kind === 'safe' &&
    handleAuthority.mainnet?.kind === 'safe' &&
    !handleAuthority.allowed &&
    !unprovenSafe
  const delegatedSafeCollision =
    handleAuthority?.source?.kind === 'safe' &&
    handleAuthority.mainnet?.kind === 'delegated-eoa'
  const unsupportedCrossChainAuthority =
    !!handleAuthority &&
    !handleAuthority.allowed &&
    !needsMainnetSafe &&
    !unprovenSafe &&
    !safePolicyMismatch &&
    !delegatedSafeCollision
  const crossChainAuthorityBlocked =
    deployment.chainId !== PROJECT_HANDLES_CHAIN_ID &&
    (safeDeploymentQuery.isLoading ||
      safeDeploymentQuery.isError ||
      !handleAuthority?.allowed)
  const pendingSafeUrl = pendingSafe
    ? safeQueueUrl(PROJECT_HANDLES_CHAIN_ID, pendingSafe)
    : null
  const dialogLocked = sequenceRunning || !!busy
  const setupDisabled =
    dialogLocked ||
    !normalized ||
    previewUnavailable ||
    !preview?.resolver ||
    alreadyVerified ||
    (setupPhase === 'authority-claim' && crossChainAuthorityBlocked)
  const setupStepIndex =
    busy === 'ens'
      ? 0
      : busy === 'claim'
        ? 1
        : setupPhase === 'verified'
          ? 2
          : setupPhase === 'authority-claim'
            ? 1
            : setupPhase === 'ens-record'
              ? 0
              : -1

  return (
    <section className="card p-5">
      <span className="field-label">Project handle</span>
      <p className="mt-2 text-sm leading-relaxed text-smoke-700">
        You&rsquo;ll be able to find your project at{' '}
        <span className="break-all font-medium">{displayedProjectUrl}</span>
      </p>

      {stateQuery.isLoading ? (
        <p className="mt-4 text-sm text-smoke-500">Loading project handle…</p>
      ) : stateQuery.isError ? (
        <ErrorNote message="Could not read the project handle registry." />
      ) : (
        <div className="mt-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs text-smoke-500">Current</p>
              {current?.verifiedHandle && handleTrust === 'checking' ? (
                <p className="mt-1 text-sm text-ink">@{current.verifiedHandle}</p>
              ) : current?.verifiedHandle && handleTrust === 'refused' ? (
                <p className="mt-1 text-sm text-amber-700">
                  @{current.verifiedHandle} (not verified)
                </p>
              ) : current?.verifiedHandle ? (
                <a
                  href={`/@${encodeURIComponent(current.verifiedHandle)}`}
                  onClick={event => {
                    event.preventDefault()
                    navigateToProjectHandle(
                      `/@${encodeURIComponent(current.verifiedHandle!)}`,
                    )
                  }}
                  className="mt-1 block truncate text-sm font-medium text-bluebs-600 hover:underline"
                >
                  @{current.verifiedHandle}
                </a>
              ) : current?.claimedHandle ? (
                <p className="mt-1 text-sm text-amber-700">
                  @{current.claimedHandle} (not verified)
                </p>
              ) : (
                <p className="mt-1 text-sm text-smoke-500">Not set</p>
              )}
            </div>
            {!editing ? (
              <button
                type="button"
                onClick={openEditor}
                className="btn-secondary min-h-[36px] px-3 text-xs"
              >
                {current?.claimedHandle ? 'Edit handle' : 'Set handle'}
              </button>
            ) : null}
          </div>

          {current?.claimedHandle && !current.verifiedHandle ? (
            <p className="mt-2 text-xs text-smoke-500">
              ENS currently returns{' '}
              <span className="font-mono">{current.textRecord ?? 'no record'}</span>;
              this project requires <span className="font-mono">{expectedRecord}</span>.
            </p>
          ) : null}

          {editing ? (
            <ModalShell
              title="Set project handle"
              subtitle={
                <>
                  You&rsquo;ll be able to find your project at{' '}
                  <span className="break-all font-medium">
                    {displayedProjectUrl}
                  </span>
                </>
              }
              onClose={() => setEditing(false)}
              busy={dialogLocked}
              maxWidth="max-w-lg"
              footer={
                alreadyVerified ? (
                  <div className="flex justify-end">
                    <button
                      type="button"
                      disabled={dialogLocked}
                      onClick={() => setEditing(false)}
                      className="btn-primary min-h-[44px] px-5 text-sm disabled:opacity-50"
                    >
                      Done
                    </button>
                  </div>
                ) : (
                  <div className="flex flex-wrap justify-end gap-2">
                    <button
                      type="button"
                      disabled={dialogLocked}
                      onClick={() => setEditing(false)}
                      className="btn-secondary min-h-[44px] px-5 text-sm disabled:opacity-50"
                    >
                      {pendingSafeUrl ? 'Close' : 'Cancel'}
                    </button>
                    <button
                      type="button"
                      disabled={setupDisabled}
                      onClick={openConfirm}
                      className="btn-primary min-h-[44px] px-5 text-sm disabled:opacity-50"
                    >
                      {busy === 'ens'
                        ? 'Step 1 of 2 — updating ENS…'
                        : busy === 'claim'
                          ? 'Step 2 of 2 — publishing handle…'
                          : !address
                            ? 'Sign in to set up handle'
                            : setupPhase === 'authority-claim'
                              ? 'Resume: publish handle'
                              : 'Set verified handle'}
                    </button>
                  </div>
                )
              }
            >
              <div className="space-y-4">
              <label className="block">
                <span className="field-label">ENS name</span>
                <input
                  value={input}
                  disabled={dialogLocked}
                  onChange={event => {
                    const nextInput = event.target.value
                    setInput(nextInput)
                    const nextNormalized = normalizeProjectHandle(nextInput)
                    if (draftKey && nextNormalized) {
                      setMemoryDraft({
                        key: draftKey,
                        ensName: nextNormalized.ensName,
                      })
                    }
                    saveProjectHandleDraft(draftKey, nextInput)
                    setError(null)
                    setProgress(null)
                    setPendingSafe(null)
                  }}
                  placeholder="banny.eth"
                  autoComplete="off"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  className="input-well mt-2 min-h-[44px] w-full px-3 text-sm disabled:opacity-60"
                />
              </label>
              {input && !normalized ? (
                <p className="mt-2 text-xs text-red-700">
                  Enter a valid ENS name ending in .eth.
                </p>
              ) : normalized ? (
                <div className="mt-3 space-y-1 text-xs text-smoke-700">
                  <p>
                    ENS record: <span className="font-mono">{PROJECT_HANDLE_TEXT_KEY}</span>{' '}
                    = <span className="font-mono">{expectedRecord}</span>
                  </p>
                  {previewUnavailable ? (
                    <p className="text-amber-700">
                      {UNREADABLE_ENS_RECORD}{' '}
                      <button type="button" className="text-bluebs-600 underline" disabled={previewQuery.isFetching} onClick={() => void previewQuery.refetch()}>
                        {previewQuery.isFetching ? 'Checking…' : 'Try again'}
                      </button>
                    </p>
                  ) : !preview ? (
                    <p>Checking the ENS record…</p>
                  ) : !preview.resolver ? (
                    <p className="text-amber-700">{NO_DIRECT_RESOLVER}</p>
                  ) : (
                    <p>
                      Current value:{' '}
                      <span className={textMatches ? 'text-melon-700' : 'text-amber-700'}>
                        {preview.textRecord || 'Not set'}
                      </span>
                    </p>
                  )}
                  <p>
                    <a
                      href={`https://app.ens.domains/${encodeURIComponent(normalized.ensName)}`}
                      target="_blank"
                      rel="noreferrer"
                      className="text-bluebs-600 hover:underline"
                    >
                      Open {normalized.ensName} in ENS manager ↗
                    </a>
                  </p>
                </div>
              ) : null}

              {needsMainnetSafe ? (
                <div className="callout callout-warning mt-3 text-xs leading-relaxed">
                  <p>
                    This project’s Safe is not deployed at the same address on
                    Ethereum. Deploy it there before publishing the handle.
                  </p>
                  <button
                    type="button"
                    disabled={dialogLocked}
                    onClick={() => void deployMainnetSafe()}
                    className="btn-secondary mt-2 min-h-[36px] px-3 text-xs disabled:opacity-50"
                  >
                    {!address
                      ? 'Sign in to deploy Safe'
                      : busy === 'safe'
                        ? 'Deploying Safe…'
                        : 'Deploy same Safe on Ethereum'}
                  </button>
                </div>
              ) : null}

              {unprovenSafe ? (
                <div className="callout callout-warning mt-3 text-xs leading-relaxed">
                  {unprovenSafeLine(PROJECT_HANDLES_CHAIN_ID)}
                </div>
              ) : null}

              {safePolicyMismatch ? (
                <div className="callout callout-warning mt-3 text-xs leading-relaxed">
                  The Safe on the project’s chain and the one on Ethereum must
                  have the same owners and threshold, and no modules. Align
                  them in Safe before publishing this handle.
                </div>
              ) : null}

              {delegatedSafeCollision ? (
                <div className="callout callout-warning mt-3 text-xs leading-relaxed">
                  On Ethereum, this project’s Safe address is already used by
                  a delegated wallet (EIP-7702), so the same Safe cannot be
                  deployed there.
                </div>
              ) : null}

              {unsupportedCrossChainAuthority ? (
                <div className="callout callout-warning mt-3 text-xs leading-relaxed">
                  A handle for a project on another chain needs the same wallet
                  on both chains, or matching Safes with no modules. This
                  project’s {isRevnet ? 'operator' : 'owner'} does not qualify.
                </div>
              ) : null}

              {receiptPending && !confirming ? <PaymentProcessingArtwork /> : null}
              {progress && !confirming ? (
                <p className="text-sm text-bluebs-700">{progress}</p>
              ) : null}
              {pendingSafeUrl && !confirming ? (
                <a
                  href={pendingSafeUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-block text-sm text-bluebs-600 hover:underline"
                >
                  Open pending handle setup in Safe ↗
                </a>
              ) : null}
              <ErrorNote message={confirming ? '' : (error ?? '')} />
              </div>
            </ModalShell>
          ) : null}

          {editing && confirming && normalized ? (
            <TxProgress
              open
              title={alreadyVerified ? 'Handle verified' : 'Confirm handle'}
              rows={[
                { label: 'Handle', value: `@${normalized.handle}`, strong: true },
                { label: 'ENS name', value: normalized.ensName },
                {
                  label: 'Project',
                  value: `${chainName(deployment.chainId)} #${deployment.projectId}`,
                },
                {
                  label: 'ENS record',
                  value: `${PROJECT_HANDLE_TEXT_KEY} = ${expectedRecord}`,
                  mono: true,
                },
                { label: 'On', value: chainName(PROJECT_HANDLES_CHAIN_ID) },
              ]}
              steps={[
                {
                  key: 'ens-record',
                  title: (
                    <>
                      Set the ENS{' '}
                      <span className="font-mono">{PROJECT_HANDLE_TEXT_KEY}</span>{' '}
                      text record to{' '}
                      <span className="font-mono">{expectedRecord}</span>
                    </>
                  ),
                },
                {
                  key: 'authority-claim',
                  title: 'Publish the handle on Ethereum',
                },
              ]}
              stepsIntro="Two onchain steps publish this handle. A finished step is skipped when you resume."
              activeIndex={setupStepIndex}
              receiptPending={receiptPending}
              status={progress}
              error={discard.active ? null : error}
              busy={dialogLocked}
              complete={alreadyVerified}
              cancelLabel={pendingSafeUrl ? 'Close' : 'Cancel'}
              onClose={() => {
                if (dialogLocked) return
                setConfirming(false)
                discard.reset()
                if (alreadyVerified) setEditing(false)
              }}
              start={() => void saveHandle()}
              next={!dialogLocked && !alreadyVerified ? { label: error ? 'Try again' : 'Review again', onClick: () => void saveHandle(), disabled: setupDisabled || discard.active } : null}
            >
              {discard.element}
              {pendingSafeUrl ? (
                <a
                  href={pendingSafeUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-block text-sm text-bluebs-600 hover:underline"
                >
                  Open pending handle setup in Safe ↗
                </a>
              ) : null}
            </TxProgress>
          ) : null}
        </div>
      )}
    </section>
  )
}
