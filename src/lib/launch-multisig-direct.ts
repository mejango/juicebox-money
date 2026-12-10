'use client'

import { fence, type TabLocks } from '@/lib/tab-locks'
import type { JBChainId } from '@bananapus/nana-sdk-core'
import {
  CREATE_BATCH_ABI,
  SAFE_CREATE_ABI,
  buildSafeDeploymentTx,
  verifySafeDeployments,
} from '@bananapus/nana-sdk-core/safe'
import { waitForTransactionReceipt } from '@wagmi/core'
import {
  decodeFunctionResult,
  encodeFunctionData,
  isAddressEqual,
  type Address,
  type Hex,
} from 'viem'
import { wagmiConfig } from '@/providers/Providers'
import type { LaunchPlan } from '@/lib/launch'
import { checkLaunchMultisigs, launchMultisigReview, verifyCreatedLaunchMultisigs } from '@/lib/launch-multisig'
import { loadLaunchSession, saveLaunchSession, withLaunchLock, type LaunchChainStatus, type LaunchSession } from '@/lib/launch-session'
import { reviewedCall, revertedReceipt } from '@/lib/reviewed-call'
import { sendReviewedWrite } from '@/lib/reviewed-send'
import {
  simulateStateChangingTransaction,
  writeIntentKey,
  intent,
  type SavedAttempt,
  type WriteHoldClient,
} from '@bananapus/nana-sdk-core/review'
import { isSafeConnection, readSafeAppExecution, SAFE_NONCE_GUIDANCE, SAFE_PROPOSAL_UNCONFIRMED, waitForSafeExecutionHash } from '@/lib/safe-connector'
import { publicClient } from '@/lib/wallet-core'
import { captureWalletContext } from '@/lib/wallet-context'
import { recoverSaved, requireHeldSettlement, SavedAttemptShownError, strictRetirable, writeHolds } from '@/lib/write-holds'

type Setup = NonNullable<LaunchChainStatus['multisigSetup']>
type PrepareOptions = {
  chainId: number
  salt: Hex
  plan: LaunchPlan
  account: Address
  onProgress: (message: string) => void
  onReceiptPending?: (pending: boolean) => void
  onSetup?: (setup: Setup) => void | Promise<void>
  /** The launch lock the caller runs this under: every journal write and the send check it. */
  locks: TabLocks
  /**
   * The page's: when it aborts, the wait for a Safe to execute the setup ends,
   * the setup stays confirming with its proposal, and the launch lock is let
   * go.
   */
  signal: AbortSignal
}

function fingerprint(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => {
    if (typeof item === 'bigint') return `${item}#bigint`
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      return Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)))
    }
    return item
  })
}



/** A launch's Safe setup on one chain: held by its launch (salt) and sender. No SDK builder covers it. */
function setupNamespace(chainId: number, account: Address, salt: Hex): string {
  return writeIntentKey('launch-safe-setup', { chainId, account: intent.address(account), salt: intent.hex(salt) })
}

/**
 * A chain's saved Safe setup as the SDK's saved-attempt recovery reads it: only
 * what the journal saved. Its domain check is the setup's own receipt creating
 * every planned Safe; the journal's strict re-read is the final say before a
 * check or exit retires it.
 */
export function setupAttemptOf(chainId: number, salt: Hex, account: Address, plan: LaunchPlan, setup: Setup): SavedAttempt<true> {
  const client = publicClient(chainId as JBChainId)
  const request = buildSafeDeploymentTx(chainId, plan.multisigs!)
  const attempt: SavedAttempt<true> = {
    chainId,
    account,
    safe: !!setup.safe,
    namespaces: [setupNamespace(chainId, account, salt)],
    // The exact setup call: a saved hash the hold doesn't know (the last release held none) is adopted against it.
    call: { to: request.address, data: encodeFunctionData(request), value: request.value ?? 0n },
    saved: {
      started: true,
      ...(setup.safeProposalHash ? { safeTxHash: setup.safeProposalHash } : setup.txHash ? { hash: setup.txHash } : {}),
    },
    async authenticate(hash) {
      if (!hash) return { result: 'unknown' }
      const receipt = await client.getTransactionReceipt({ hash }).catch(() => null)
      if (!receipt) return { result: 'unknown' }
      if (receipt.status !== 'success') return { result: 'not-this', reason: 'Safe creation reverted.' }
      return await verifySafeDeployments(client, plan.multisigs!).then(() => ({ result: 'proven' as const, value: true as const }), () => ({ result: 'unknown' as const }))
    },
    confirmRetirable: strictRetirable(() => attempt, () => {
      const session = loadLaunchSession({ strict: true })
      const now = session?.salt === salt ? session.statuses[chainId]?.multisigSetup : undefined
      return !!now && now.phase !== 'done'
    }),
  }
  return attempt
}

function requireSession(chainId: number, salt: Hex): LaunchSession {
  const session = loadLaunchSession({ strict: true })
  if (!session || session.salt !== salt || !session.chains.includes(chainId) || session.transport === 'relayr') {
    throw new Error('The saved launch changed. Recover the original launch before creating its Safe.')
  }
  return session
}

/** Keep Safe creation separate from the launch so direct calls retain their original sender. */
export async function prepareLaunchMultisigs(options: PrepareOptions): Promise<void> {
  if (!options.plan.multisigs?.length) return
  const assertWalletContext = captureWalletContext(wagmiConfig, { account: options.account, chainId: options.chainId })
  const safe = isSafeConnection(wagmiConfig)
  const { chainId, salt, account, onProgress, onSetup, locks } = options
  const save = fence(locks, saveLaunchSession)
  const plan = structuredClone(options.plan)
  const expectedPlan = fingerprint(plan)
  let revertedProjectHash: Hex | undefined
  const read = (checkReverted = false) => {
    const session = requireSession(chainId, salt)
    if (!session.account || !isAddressEqual(session.account, account) || fingerprint(session.plans[chainId]) !== expectedPlan) {
      throw new Error('The saved Safe or launch account changed. Recover the original launch before continuing.')
    }
    const status = session.statuses[chainId]
    const retryReverted = status?.phase === 'failed' && status.txHash &&
      (checkReverted || status.txHash === revertedProjectHash)
    if ((status?.txHash && !retryReverted) || status?.safeProposalHash || status?.phase === 'done' || status?.unverifiedSend) {
      throw new Error('A project launch may already have been submitted. Recover it before creating its Safe.')
    }
    return session
  }
  const persist = async (setup: Setup) => {
    const session = read()
    session.statuses[chainId] = { ...session.statuses[chainId], multisigSetup: setup }
    if (!(await save(session))) {
      throw new Error('Safe setup progress could not be saved. Restore browser storage before continuing.')
    }
    await onSetup?.(setup)
  }
  const client = publicClient(chainId as JBChainId)
  // Recovery runs first (invariant A): a saved setup submission is recovered by the SDK from
  // what the journal saved alone, before any read or preparation.
  let recovered: Hex | undefined
  const saved = read(true).statuses[chainId]?.multisigSetup
  if (saved?.phase === 'confirming' && saved.settled && saved.txHash) {
    // A success saved before: it stays confirming, whatever a read says now (invariant D).
    recovered = saved.txHash
  } else if (saved?.phase === 'signing' || saved?.phase === 'confirming') {
    const attempt = setupAttemptOf(chainId, salt, account, plan, saved)
    const outcome = await recoverSaved(attempt, client as unknown as WriteHoldClient)
    if (outcome.status === 'done' && outcome.result === 'success') {
      if (!outcome.hash) throw new SavedAttemptShownError(attempt as SavedAttempt<unknown>, 'Safe creation went through. It is still confirming.')
      recovered = outcome.hash
      await persist({ phase: 'confirming', txHash: recovered, settled: true, ...(saved.safe ? { safe: true as const } : {}) })
    } else {
      // A proven revert, or retired (the user's exit or check, a definite rejection): nothing is out.
      await persist({ phase: 'failed' })
    }
  }
  const priorLaunch = read(true).statuses[chainId]
  if (priorLaunch?.phase === 'failed' && priorLaunch.txHash) {
    const receipt = await waitForTransactionReceipt(wagmiConfig, { chainId: chainId as JBChainId, hash: priorLaunch.txHash })
    if (receipt.status !== 'reverted') {
      throw new Error('The previous project launch did not revert. Recover it before trying again.')
    }
    revertedProjectHash = priorLaunch.txHash
  }
  const prior = read().statuses[chainId]?.multisigSetup
  await checkLaunchMultisigs(client, plan)

  let hash = recovered
  let proposal: Hex | undefined
  if (!hash) {
    if (await verifySafeDeployments(client, plan.multisigs!, { allowMissing: true })) {
      await persist({ phase: 'done' })
      return
    }
    if (prior?.phase === 'done') {
      throw new Error('The previously created Safe could not be verified. Check the original setup transaction before continuing.')
    }
    const request = buildSafeDeploymentTx(chainId, plan.multisigs!)
    // The simulation must create exactly the planned Safes, or show each already deployed.
    const simulateSetup = async () => {
      const data = encodeFunctionData(request)
      const result = await simulateStateChangingTransaction(client, { from: account, to: request.address, data, value: request.value })
      const calls = decodeFunctionResult({ abi: CREATE_BATCH_ABI, functionName: 'aggregate3Value', data: result })
      if (calls.length !== plan.multisigs!.length) throw new Error('Safe setup simulation returned an unexpected result.')
      for (const [index, call] of calls.entries()) {
        if (call.success) {
          if (call.returnData.length !== 66) throw new Error('Safe setup simulation returned an invalid address.')
          const created = decodeFunctionResult({ abi: SAFE_CREATE_ABI, functionName: 'createProxyWithNonce', data: call.returnData })
          if (!isAddressEqual(created, plan.multisigs![index].address)) throw new Error('Safe setup simulation returned a different Safe address.')
        } else {
          await verifySafeDeployments(client, [plan.multisigs![index]])
        }
      }
    }
    onProgress('Review Safe creation')
    // Core's write hold holds it from just before the wallet opens until it settles.
    await sendReviewedWrite({
      account,
      calls: [{
        ...reviewedCall({ ...request, chainId, label: `Create ${plan.flavor === 'revnet' ? 'Operator' : 'Owner'} Safe` }),
        contractName: 'Multicall3',
        intent: setupNamespace(chainId, account, salt),
      }],
      title: 'Review Safe creation',
      locks,
      follow: { onConfirming: () => onProgress('Confirming Safe creation') },
      description: [launchMultisigReview(plan), safe ? SAFE_NONCE_GUIDANCE : null].filter(Boolean).join('\n\n'),
      ...(safe ? { confirmLabel: 'Agree & continue to Safe' } : {}),
      reverify: async () => { read(); await checkLaunchMultisigs(client, plan); await simulateSetup() },
      assertWriteState: () => {
        assertWalletContext()
        if (isSafeConnection(wagmiConfig) !== safe) throw new Error('Wallet connection changed. Review Safe creation again.')
      },
      beforeWallet: async () => {
        read()
        await persist({ phase: 'signing', ...(safe ? { safe: true as const } : {}) })
      },
      onUnsent: () => persist({ phase: 'failed' }),
      // Journaled as soon as it is out, while core waits for its receipt.
      onSubmitted: async (_call, _step, submitted) => {
        hash = submitted
        if (/^0x[0-9a-fA-F]{64}$/u.test(submitted)) {
          if (!safe) options.onReceiptPending?.(true)
          await persist({ phase: 'confirming', txHash: submitted, ...(safe ? { safe: true as const, safeProposalHash: submitted } : {}) })
        }
      },
    }).catch((error: unknown) => {
      // A mined revert is read from its receipt below; anything else stays as the hold left it.
      if (!(hash && revertedReceipt(error))) throw error
    }).finally(() => {
      if (!safe && hash) options.onReceiptPending?.(false)
    })
    if (!hash) throw new Error('The wallet returned no Safe setup hash. Check your wallet before trying again.')
    if (!/^0x[0-9a-fA-F]{64}$/u.test(hash)) {
      throw new Error('The wallet returned no valid Safe setup hash. Check your wallet before trying again.')
    }
    proposal = safe ? hash : undefined
  }
  if (proposal) {
    onProgress('Waiting for Safe owners to approve creation')
    hash = await waitForSafeExecutionHash(chainId, proposal, { signal: options.signal })
    await persist({ phase: 'confirming', txHash: hash, safe: true, safeProposalHash: proposal })
  }
  onProgress('Confirming Safe creation')
  if (proposal) options.onReceiptPending?.(true)
  const receipt = await waitForTransactionReceipt(wagmiConfig, { chainId: chainId as JBChainId, hash: hash! })
    .finally(() => { if (proposal) options.onReceiptPending?.(false) })
  if (proposal) {
    const request = buildSafeDeploymentTx(chainId, plan.multisigs!)
    const { status } = await readSafeAppExecution({
      client, receipt, safe: account, proposalHash: proposal,
      calls: [{ to: request.address, data: encodeFunctionData(request), value: request.value }],
      batch: false,
    })
    if (status === 'failed') {
      await persist({ phase: 'failed', txHash: hash })
      throw new Error('Safe creation failed inside the Safe. Review the setup before trying again.')
    }
    if (status !== 'success') throw new Error(SAFE_PROPOSAL_UNCONFIRMED)
  } else if (receipt.status !== 'success' && recovered) {
    // A settled success always wins: a read that disagrees is asked again, never a failure.
    throw new Error('Safe creation went through. It is still confirming.')
  } else if (receipt.status !== 'success') {
    await persist({ phase: 'failed', txHash: hash })
    throw new Error('Safe creation reverted. Review the setup before trying again.')
  }
  // A settled success whose Safes can't be verified yet stays confirming (verifyCreatedLaunchMultisigs throws, nothing is written).
  await verifyCreatedLaunchMultisigs(client, plan, receipt.blockNumber)
  // Its proof reaches the hold, which settles it.
  const setupCall = buildSafeDeploymentTx(chainId, plan.multisigs!)
  await requireHeldSettlement(writeHolds.open({
    chainId, account, safe: !!proposal, namespace: setupNamespace(chainId, account, salt),
    call: { to: setupCall.address, data: encodeFunctionData(setupCall), value: setupCall.value ?? 0n },
  }), client as unknown as WriteHoldClient, receipt, proposal ? { calls: [{ to: setupCall.address, data: encodeFunctionData(setupCall), value: setupCall.value ?? 0n }] } : undefined).catch(() => null)
  await persist({ phase: 'done', txHash: hash })
}

/**
 * The SDK retired a chain's saved Safe setup (the user's exit or check): the
 * journal records that nothing is out, so the launch prepares its setup again.
 */
export async function retireLaunchMultisigSetup(chainId: number, salt: Hex): Promise<void> {
  return withLaunchLock(async locks => {
    const session = requireSession(chainId, salt)
    const status = session.statuses[chainId]
    const setup = status?.multisigSetup
    if (setup?.phase !== 'signing' && setup?.phase !== 'confirming') return
    status.multisigSetup = { phase: 'failed' }
    if (!(await fence(locks, saveLaunchSession)(session))) throw new Error('Safe recovery could not be saved. Restore browser storage before continuing.')
  }, 'Another tab is updating this launch. Continue there or close it first.')
}
