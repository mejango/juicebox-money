import { describe, expect, it } from 'vitest'
import { splitHookProblem } from '@/lib/split-hook-check'

const HOOK = '0x1111111111111111111111111111111111111111'
const row = { kind: 'hook', hookKind: 'custom', hookAddress: HOOK }
const clients = (code: Record<number, string | undefined>) => (chainId: number) => ({
  getCode: async () => code[chainId] as `0x${string}` | undefined,
})

describe('split hook code check', () => {
  it('passes when the hook has code on every chain', async () => {
    expect(await splitHookProblem([row], [1, 8453], clients({ 1: '0x60', 8453: '0x60' }))).toBeNull()
  })
  it('names each chain where the hook has no code', async () => {
    const problem = await splitHookProblem([row], [1, 8453, 10], clients({ 1: '0x60', 8453: '0x', 10: undefined }))
    expect(problem).toMatch(/0x1111…1111 on Base, 0x1111…1111 on (Optimism|OP)/u)
    expect(problem).not.toMatch(/Ethereum/u)
  })
  it('leaves wallets, projects, Market maker and Sticky rows alone', async () => {
    const never = () => ({ getCode: async () => { throw new Error('read') } })
    expect(await splitHookProblem([
      { kind: 'address', hookAddress: '' },
      { kind: 'project', hookAddress: HOOK },
      { kind: 'hook', hookKind: 'fundmarket', hookAddress: '' },
      { kind: 'hook', hookKind: 'sticky', hookAddress: '' },
    ], [1], never)).toBeNull()
  })
  it('throws when a chain cannot be read, so the caller can refuse', async () => {
    await expect(splitHookProblem([row], [1], () => ({ getCode: async () => { throw new Error('rpc') } }))).rejects.toThrow('rpc')
  })
})
