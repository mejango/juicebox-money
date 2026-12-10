'use client'

import { requireHeldSettlement } from '@/lib/write-holds'
import { legacySafeBatchKey } from '@/lib/legacy-intents'

import { getAccount } from '@wagmi/core'
import { getAddress, type Address, type Hex } from 'viem'
import type { JBChainId } from '@bananapus/nana-sdk-core'
import { wagmiConfig } from '@/providers/Providers'
import { clientFor, runAuthorityCalls, type AuthorityCall } from '@/lib/authority'
import { hasSafeService } from '@/lib/safe-service-config'
import { runSafeCalls, type SafeCallResult } from '@/lib/safe'
import {
  encodeMultiSend,
  MULTI_SEND_ABI,
  MULTI_SEND_CALL_ONLY,
  packMultiSend,
  readAuthorityIdentity,
} from '@bananapus/nana-sdk-core/safe'
import { composeBatch, dependsOnPrior, type BatchStep } from '@/lib/safe-batch'
import { safeBatchIntent, simulateCallSequence, waitForTrackedReceipt } from '@bananapus/nana-sdk-core/review'
import {
  proposeSafeBatch,
  safeBatchHold,
  type SequenceCall,
} from '@/lib/safe-batch-connector'
import {
  isSafeConnection,
  requireSafeProposalSuccess,
  waitForSafeExecutionHash,
} from '@/lib/safe-connector'
import {
  buildBuybackHookAuthorityCall,
  buildInitializeBuybackPoolAuthorityCall,
  buildProjectPowerAuthorityCall,
  buildRevnetOperatorAuthorityCall,
  buildRouterTerminalAuthorityCall,
  buildSetBuybackPoolAuthorityCall,
  buildSetBuybackTwapAuthorityCall,
} from '@/lib/transaction-builders'
import { chainName } from '@/lib/urn'
import { assertNoViewAs } from '@/lib/viewAs'

/**
 * How a batch reaches the chain, decided from the authority's identity and
 * the connection: one MultiSend proposal from the Safe app, one operation-1
 * SafeTx signed by an owner, or sequential direct writes from the EOA.
 */
export type SafeBatchRoute =
  | { kind: 'safe-app'; authorityKind: 'safe' }
  | { kind: 'safe-owner'; authorityKind: 'safe' }
  | { kind: 'eoa'; authorityKind: 'eoa' }
  | { kind: 'unavailable'; authorityKind: 'safe' | 'eoa' | 'contract' | 'unknown'; reason: string }

export async function resolveSafeBatchRoute({
  chainId,
  authority,
}: {
  chainId: JBChainId
  authority: Address
}): Promise<SafeBatchRoute> {
  const { address: connected, chainId: connectedChainId } = getAccount(wagmiConfig)
  const identity = await readAuthorityIdentity(clientFor(chainId), authority)
  if (!identity) {
    return {
      kind: 'unavailable',
      authorityKind: 'unknown',
      reason: `Could not verify the authority on ${chainName(chainId)}.`,
    }
  }
  if (identity.kind === 'contract') {
    return {
      kind: 'unavailable',
      authorityKind: 'contract',
      reason: 'The project authority is an unsupported contract. Only an EOA or a canonical Safe is supported.',
    }
  }
  if (!connected) {
    return {
      kind: 'unavailable',
      authorityKind: identity.kind === 'safe' ? 'safe' : 'eoa',
      reason: 'Sign in first.',
    }
  }
  const same = connected.toLowerCase() === authority.toLowerCase()
  if (identity.kind === 'safe') {
    if (isSafeConnection(wagmiConfig) && same) {
      // A Safe app cannot switch chains; the Safe has to be opened on the batch's chain.
      if (connectedChainId !== chainId) {
        return {
          kind: 'unavailable',
          authorityKind: 'safe',
          reason: `Open this Safe on ${chainName(chainId)} in Safe to propose this batch.`,
        }
      }
      return { kind: 'safe-app', authorityKind: 'safe' }
    }
    if (identity.owners.some(owner => owner.toLowerCase() === connected.toLowerCase())) {
      return { kind: 'safe-owner', authorityKind: 'safe' }
    }
    return {
      kind: 'unavailable',
      authorityKind: 'safe',
      reason: `The connected wallet is not a signer of ${authority}. Switch to a signer of this Safe.`,
    }
  }
  if (same) return { kind: 'eoa', authorityKind: 'eoa' }
  return {
    kind: 'unavailable',
    authorityKind: 'eoa',
    reason: `The connected wallet is not the authority on ${chainName(chainId)}. Switch to ${authority}.`,
  }
}

export function batchActionLabel(route: SafeBatchRoute, count: number, chainId?: JBChainId): string {
  if (route.kind === 'eoa') {
    return `Send ${count} transaction${count === 1 ? '' : 's'}`
  }
  if (route.kind === 'unavailable') return 'Submit batch'
  if (route.kind === 'safe-owner' && chainId !== undefined && !hasSafeService(chainId)) {
    return 'Approve batch onchain'
  }
  return 'Propose batch to Safe'
}

export type SafeBatchOutcome =
  | { kind: 'safe-app'; safeTxHash: Hex; executionHash: Hex }
  | { kind: 'safe-owner'; result: SafeCallResult }
  | { kind: 'eoa'; hashes: Hex[] }

function address(step: BatchStep, name: string): Address {
  return getAddress(String(step.values[name]))
}

/**
 * The step rebuilt through the same audited builder its form would have
 * used, then checked against the calldata the tray stored: a stale or edited
 * tray entry cannot send anything its builder would not.
 */
export function authorityCallForStep(
  step: BatchStep,
  authority: Address,
): AuthorityCall {
  const chainId = step.chainId
  const projectId = BigInt(step.projectId)
  const label = step.label
  let call: AuthorityCall
  switch (step.kind) {
    case 'setHookFor':
      call = buildBuybackHookAuthorityCall({
        chainId,
        authority,
        registry: step.to,
        projectId,
        hook: address(step, 'hook'),
        label,
      })
      break
    case 'setPoolFor':
      call = buildSetBuybackPoolAuthorityCall({
        chainId,
        authority,
        registry: step.to,
        projectId,
        fee: Number(step.values.fee),
        tickSpacing: Number(step.values.tickSpacing),
        twapWindow: BigInt(String(step.values.twapWindow)),
        terminalToken: address(step, 'terminalToken'),
        label,
      })
      break
    case 'setTerminalFor':
      call = buildRouterTerminalAuthorityCall({
        chainId,
        authority,
        registry: step.to,
        projectId,
        terminal: address(step, 'terminal'),
        label,
      })
      break
    case 'setTwapWindowOf':
      call = buildSetBuybackTwapAuthorityCall({
        chainId,
        authority,
        hook: step.to,
        projectId,
        terminalToken: address(step, 'terminalToken'),
        twapWindow: BigInt(String(step.values.twapWindow)),
        label,
      })
      break
    case 'initializePoolFor':
      call = buildInitializeBuybackPoolAuthorityCall({
        chainId,
        authority,
        registry: step.to,
        projectId,
        fee: Number(step.values.fee),
        tickSpacing: Number(step.values.tickSpacing),
        twapWindow: BigInt(String(step.values.twapWindow)),
        pairToken: address(step, 'pairToken'),
        sqrtPriceX96: BigInt(String(step.values.sqrtPriceX96)),
        label,
      })
      break
    case 'setOperatorOf':
      call = buildRevnetOperatorAuthorityCall({
        chainId,
        authority,
        revnetId: projectId,
        operator: address(step, 'operator'),
        label,
      })
      break
    case 'setReservedSplitHook':
      call = buildProjectPowerAuthorityCall({
        chainId,
        authority,
        target: step.to,
        abi: step.abi,
        functionName: step.functionName,
        args: step.args,
        contractName: step.contractName,
        gas: 600_000n,
        label,
      })
      break
    case 'power':
      call = buildProjectPowerAuthorityCall({
        chainId,
        authority,
        target: step.to,
        abi: step.abi,
        functionName: step.functionName,
        args: step.args,
        contractName: step.contractName,
        gas: step.values.flag === 'allowAddAccountingContext' ? 300_000n : 500_000n,
        label,
      })
      break
  }
  if (
    call.target.toLowerCase() !== step.to.toLowerCase() ||
    call.data.toLowerCase() !== step.data.toLowerCase()
  ) {
    throw new Error(
      `${step.label} no longer matches its builder. Remove it from the batch and add it again.`,
    )
  }
  return call
}

/** The batch as the connector reviews and simulates it, dependencies marked. */
function sequenceOf(steps: readonly BatchStep[]): SequenceCall[] {
  return steps.map(step => ({
    to: step.to,
    data: step.data,
    value: step.value,
    label: step.label,
    dependsOnPrior: dependsOnPrior(step, steps),
    abi: step.abi,
    functionName: step.functionName,
    args: step.args,
    contractName: step.contractName,
  }))
}

export async function submitSafeBatch({
  chainId,
  authority,
  steps,
  route,
  proposalNonce,
  onProgress,
  onReceiptPending,
  onStep,
  onProposed,
  signal,
}: {
  chainId: JBChainId
  authority: Address
  steps: readonly BatchStep[]
  route: SafeBatchRoute
  /** The Safe nonce to propose at (Safe service route). Default: the next free one. */
  proposalNonce?: number
  /** The flow's: when it aborts, the wait for the Safe to execute the batch ends, and the proposal stays queued. */
  signal: AbortSignal
  onProgress?: (message: string) => void
  onReceiptPending?: (pending: boolean) => void
  /** The step whose wallet prompt is next (EOA route). */
  onStep?: (index: number) => void
  /** The proposal hash, once a Safe route has queued the batch. */
  onProposed?: (safeTxHash: Hex) => Promise<void> | void
}): Promise<SafeBatchOutcome> {
  assertNoViewAs()
  if (route.kind === 'unavailable') throw new Error(route.reason)
  if (steps.some(step => step.chainId !== chainId)) {
    throw new Error('Every step in a batch must target the same chain.')
  }
  const { calls, problems } = composeBatch(steps)
  if (!calls.length) throw new Error('Add at least one step to the batch.')
  if (problems.length) throw new Error(problems[0].message)
  const connected = getAccount(wagmiConfig).address
  if (!connected) throw new Error('Sign in first.')
  const client = clientFor(chainId)

  if (route.kind === 'eoa') {
    const hashes: Hex[] = []
    for (let index = 0; index < steps.length; index++) {
      onStep?.(index)
      const result = await runAuthorityCalls({
        calls: [authorityCallForStep(steps[index], authority)],
        onProgress: progress => {
          onProgress?.(progress.message)
          onReceiptPending?.(!!progress.receiptPending)
        },
        signal,
      })
      hashes.push(...result.directResults)
    }
    return { kind: 'eoa', hashes }
  }

  const sequence = sequenceOf(steps)
  if (route.kind === 'safe-app') {
    onProgress?.('Continue in Safe, then execute the proposal…')
    // These calls carry no restamped fields: the batch is held by its exact calls.
    const batchIntent = safeBatchIntent({ chainId, safe: authority, calls: sequence })
    const legacy = [legacySafeBatchKey({ chainId, safe: authority, calls: sequence })]
    const safeTxHash = await proposeSafeBatch({
      chainId,
      safe: authority,
      calls: sequence,
      title: `Review batch on ${chainName(chainId)}`,
      intent: batchIntent,
      legacy,
    })
    await onProposed?.(safeTxHash)
    // Tracked to its execution, as a single Safe app authority call is.
    const hold = safeBatchHold({ chainId, safe: authority, intent: batchIntent, calls: sequence, legacy })
    let executionHash: Hex
    try {
      executionHash = await waitForSafeExecutionHash(chainId, safeTxHash, { signal })
    } catch (error) {
      // The wait ended without an execution: unless the flow ended it, the hold takes it as unproven.
      if (!signal.aborted) await hold.onUnproven(client as never, safeTxHash).catch(() => null)
      throw error
    }
    onReceiptPending?.(true)
    const receipt = await waitForTrackedReceipt(client, executionHash).finally(() => onReceiptPending?.(false))
    const proof = { calls: sequence, batch: true }
    const failure = 'The batch reverted after Safe execution.'
    try {
      if (receipt.status !== 'success') throw new Error(failure)
      // An extra guard with this batch's own failure line; it decides nothing on success.
      await requireSafeProposalSuccess(
        { client, receipt, safe: authority, proposalHash: safeTxHash, calls: sequence },
        failure,
      )
    } catch (error) {
      // The hold settles a failure at finality, or keeps an unproven one, on its own evidence.
      await hold.onReceipt(receipt, client as never, proof).catch(() => null)
      throw error
    }
    // Success is the hold's settlement of this execution: anything else stays held, or neutral.
    await requireHeldSettlement(hold, client as never, receipt, proof)
    return { kind: 'safe-app', safeTxHash, executionHash }
  }

  onProgress?.(`Simulating ${calls.length} calls from the Safe…`)
  await simulateCallSequence(client, { from: authority, calls: sequence, chainName: chainName(chainId) })

  const code = await client.getCode({ address: MULTI_SEND_CALL_ONLY })
  if (!code || code === '0x') {
    throw new Error(
      `MultiSendCallOnly is not deployed on ${chainName(chainId)}, so a batch cannot be proposed there.`,
    )
  }
  const packed = packMultiSend(calls)
  const [result] = await runSafeCalls({
    signer: connected,
    calls: [
      {
        chainId,
        safe: authority,
        target: MULTI_SEND_CALL_ONLY,
        data: encodeMultiSend(calls),
        value: 0n,
        operation: 1,
        label: `Batch (${calls.length} calls)`,
        abi: MULTI_SEND_ABI,
        functionName: 'multiSend',
        args: [packed],
        contractName: 'MultiSendCallOnly',
        ...(proposalNonce === undefined ? {} : { nonce: proposalNonce }),
        calls: sequence.map(call => ({
          chainId,
          to: call.to,
          data: call.data,
          value: call.value,
          label: call.label,
          abi: call.abi,
          functionName: call.functionName,
          args: call.args,
          contractName: call.contractName,
        })),
      },
    ],
    onProgress,
    onReceiptPending,
    signal,
  })
  await onProposed?.(result.safeTxHash)
  return { kind: 'safe-owner', result }
}
