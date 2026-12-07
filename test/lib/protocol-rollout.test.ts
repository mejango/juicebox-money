import { describe, expect, it } from 'vitest'
import { type Address } from 'viem'
import { rolloutAddress, rolloutChain, rolloutContractName, rolloutTargets } from '@/lib/protocol-rollout'

const CHAIN = 11155111
const MAINNETS = [1, 10, 8453, 42161] as const
const gateway = rolloutAddress('JBRouterTerminalGateway', CHAIN)!
const previous = rolloutChain(CHAIN)!.history.JBRouterTerminal.previous as Address

describe('executed per-chain rollout', () => {
  it.each(MAINNETS)('exposes the recorded hook and gateway on mainnet chain %i while retaining earlier generations', chainId => {
    const hook = rolloutAddress('JBBuybackHook', chainId)
    const currentGateway = rolloutAddress('JBRouterTerminalGateway', chainId)
    const currentRouter = rolloutAddress('JBRouterTerminal', chainId)
    const history = rolloutChain(chainId)!.history
    expect(hook).not.toBeNull()
    expect(currentGateway).not.toBeNull()
    expect(currentRouter).not.toBeNull()
    expect(hook!.toLowerCase()).not.toBe(history.JBBuybackHook.previous)
    expect(currentRouter!.toLowerCase()).not.toBe(history.JBRouterTerminal.previous)
    expect(rolloutTargets(chainId)).toEqual({ hook, terminal: currentGateway })
    expect(rolloutContractName(chainId, currentGateway!)).toBe('JBRouterTerminalGateway (current)')
    expect(rolloutContractName(chainId, history.JBRouterTerminal.previous as Address)).toBe('JBRouterTerminal (previous)')
    expect(rolloutContractName(chainId, history.JBBuybackHook.v1 as Address)).toBe('JBBuybackHook (v1)')
  })

  it('recognizes previous and v1 targets after the canonical deployment changes', () => {
    expect(rolloutContractName(CHAIN, previous)).toBe('JBRouterTerminal (previous)')
    expect(rolloutContractName(CHAIN, rolloutChain(CHAIN)!.history.JBBuybackHook.v1 as Address)).toBe('JBBuybackHook (v1)')
    expect(rolloutContractName(CHAIN, gateway)).toBe('JBRouterTerminalGateway (current)')
  })
})
