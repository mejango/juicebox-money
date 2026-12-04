import { jbDirectoryAbi, jbRouterTerminalRegistryAbi } from '@bananapus/nana-sdk-core'
import { isAddressEqual, zeroAddress, type Address, type PublicClient } from 'viem'
import { rolloutAddress, rolloutChain } from './rollout-addresses'
import { routerGatewayAbi } from './router-gateway-abi'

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

export type RouterPath = { registry: Address; terminal: Address; gateway: Address | null; router: Address | null }

/** Resolve the project's actual selection; rollout defaults do not migrate projects. */
export async function readRouterPath(client: PublicClient, chainId: number, projectId: bigint): Promise<RouterPath | null> {
  const registry = rolloutAddress('JBRouterTerminalRegistry', chainId)
  const directory = rolloutAddress('JBDirectory', chainId)
  if (!registry || !directory) return null
  const attached = await client.readContract({ address: directory, abi: jbDirectoryAbi, functionName: 'isTerminalOf', args: [projectId, registry] })
  if (!attached) return null
  const terminal = await client.readContract({ address: registry, abi: jbRouterTerminalRegistryAbi, functionName: 'terminalOf', args: [projectId] })
  if (isAddressEqual(terminal, zeroAddress)) return null
  // A retired gateway still fronts its own router until the project moves off it.
  const gateway = rolloutContractName(chainId, terminal)?.startsWith('JBRouterTerminalGateway (') ? terminal : null
  // A failed gateway read is unknown; never show its address as the underlying router.
  const knownRouter = [rolloutAddress('JBRouterTerminal', chainId), ...Object.values(rolloutChain(chainId)?.history.JBRouterTerminal ?? {})]
    .some(address => address && isAddressEqual(address as Address, terminal))
  const router = gateway
    ? await client.readContract({ address: gateway, abi: routerGatewayAbi, functionName: 'ROUTER' }).catch(() => null)
    : knownRouter ? terminal : null
  return { registry, terminal, gateway, router }
}
