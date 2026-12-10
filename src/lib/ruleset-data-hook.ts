import { jbOmnichainDeployerAbi, type JBChainId } from '@bananapus/nana-sdk-core'
import { isV6Deployment } from '@bananapus/nana-sdk-core/v6'
import { zeroAddress, type Address, type PublicClient } from 'viem'

const hooks = [
  ['JBOmnichainDeployer', 'Juicebox omnichain deployer', 'Coordinates the rules for linked chains and forwards calls to the hooks configured for this ruleset.'],
  ['REVOwner', 'Revnet owner', 'Applies the revnet’s rules to payments and cash outs.'],
  ['JBBuybackHookRegistry', 'Buyback hook registry', 'Selects the buyback hook configured for this project.'],
  ['JBBuybackHook', 'Buyback hook', 'Can trade through a liquidity pool when it gives a better rate than the project.'],
] as const

export function rulesetHookIdentity(chainId: JBChainId, address: string) {
  if (address.toLowerCase() === zeroAddress) return { name: 'None' }
  const match = hooks.find(([contract]) => isV6Deployment(address, contract, chainId))
  return match ? { contract: match[0], name: match[1], description: match[2] } : { name: 'Unrecognized data hook' }
}

/** These mappings belong to a specific project and ruleset, even when two stages use the same deployer. */
export function rulesetShop(client: PublicClient, deployer: Address, projectId: bigint, rulesetId: bigint) {
  return client.readContract({ address: deployer, abi: jbOmnichainDeployerAbi, functionName: 'tiered721HookOf', args: [projectId, rulesetId] })
}

export function rulesetExtraHook(client: PublicClient, deployer: Address, projectId: bigint, rulesetId: bigint) {
  return client.readContract({ address: deployer, abi: jbOmnichainDeployerAbi, functionName: 'extraDataHookOf', args: [projectId, rulesetId] })
}
