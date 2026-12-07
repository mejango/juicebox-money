import { isAddressEqual, type Address } from 'viem'
import { rolloutAddress, rolloutChain } from './rollout-addresses'

export { rolloutAddress, rolloutChain } from './rollout-addresses'

export function rolloutTargets(chainId: number): { hook: Address; terminal: Address } | null {
  const hook = rolloutAddress('JBBuybackHook', chainId)
  const terminal = rolloutAddress('JBRouterTerminalGateway', chainId)
  return hook && terminal ? { hook, terminal } : null
}

/** Retired deployments remain recognizable even while a project still selects them. */
export function rolloutContractName(chainId: number, address: Address): string | null {
  const chain = rolloutChain(chainId)
  if (!chain) return null
  for (const [name, generations] of Object.entries(chain.history)) {
    for (const [generation, deployed] of Object.entries(generations)) {
      if (deployed && isAddressEqual(deployed as Address, address)) return `${name} (${generation})`
    }
  }
  for (const [name, deployed] of Object.entries(chain.contracts)) {
    if (deployed && isAddressEqual(deployed as Address, address)) return `${name} (current)`
  }
  return null
}
