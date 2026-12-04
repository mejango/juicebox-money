import { getAddress, type Address } from 'viem'
import snapshot from './protocol-rollout.json'

type ContractName = keyof (typeof snapshot.chains)['1']['contracts']
type ChainRecord = {
  alias: string
  contracts: Record<ContractName, string | null>
  history: Record<string, Record<string, string | null>>
}

export function rolloutChain(chainId: number): ChainRecord | undefined {
  return (snapshot.chains as Record<string, ChainRecord>)[chainId]
}

export function rolloutAddress(name: ContractName, chainId: number): Address | null {
  const address = rolloutChain(chainId)?.contracts[name]
  return address ? getAddress(address) : null
}

/** Recorded payment entries, including direct routers retained by older projects. */
export function knownPaymentRouterEntries(chainId: number): Address[] {
  const record = rolloutChain(chainId)
  const addresses = [
    rolloutAddress('JBRouterTerminalRegistry', chainId),
    rolloutAddress('JBRouterTerminalGateway', chainId),
    ...Object.values(record?.history.JBRouterTerminalGateway ?? {}),
    rolloutAddress('JBRouterTerminal', chainId),
    ...Object.values(record?.history.JBRouterTerminal ?? {}),
  ].filter((address): address is string => !!address)
  return [...new Set(addresses.map(address => address.toLowerCase()))].map(address => getAddress(address))
}
