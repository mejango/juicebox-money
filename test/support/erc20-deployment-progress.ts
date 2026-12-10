import type { Hex } from 'viem'
import type { RelayrProgress } from '@/lib/relayr'

export const deploymentChains = [
  { chainId: 1, name: 'Ethereum' }, { chainId: 8453, name: 'Base' },
  { chainId: 42161, name: 'Arbitrum' }, { chainId: 10, name: 'Optimism' },
] as const
export const deploymentFeeHash: Hex = `0x${'af'.repeat(32)}`
const bundleUuid = 'a0000000-0000-4000-8000-000000000001'

export const submittedDeploymentFee: RelayrProgress = {
  phase: 'payment-submitted', bundleUuid, paymentHash: deploymentFeeHash,
  payment: { chain: 1, amount: '1000', target: '0x2222222222222222222222222222222222222222', calldata: '0x' },
}

/** Reported destinations can have transaction hashes while their receipts are still being checked. */
export function deploymentExecution(proven: readonly number[], reported: readonly number[]): RelayrProgress {
  return {
    phase: 'executing', done: reported.length, total: deploymentChains.length, signedCount: deploymentChains.length,
    records: [], bundleUuid, paymentChainId: 1, paymentHash: deploymentFeeHash, paymentStatus: 'confirmed', receiptConfirmed: true,
    destinations: deploymentChains.map(({ chainId }) => ({
      chainId,
      hash: reported.includes(chainId) ? `0x${chainId.toString(16).padStart(64, '0')}` as Hex : null,
      confirmed: proven.includes(chainId),
    })),
  }
}
