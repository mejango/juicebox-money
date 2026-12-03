import { createSimpleProjectStage, DEFAULT_STORE_FLAGS, type LaunchPlan } from '@/lib/launch'
import type { Address } from 'viem'

/** A complete one-stage plan that can be rendered, encoded and restored in wallet-flow tests. */
export function simpleLaunchPlan(chains: number[], owner: Address): LaunchPlan {
  return {
    accounting: { tokens: ['eth'], custom: null }, issuanceBase: 'eth', flavor: 'project',
    projectName: 'Launch', operator: null, ticker: '', stages: [createSimpleProjectStage()],
    afterMode: 'wait', approvalDeadline: 'none', approvalCustomAddress: null,
    allowAnyToken: false, owner, chains, linkChains: true, bridge: 'ccip',
    store: { name: 'Launch', symbol: 'TEST', currency: 'eth', ...DEFAULT_STORE_FLAGS, items: [] },
  }
}
