import type { ComponentProps, ReactNode } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import type { Address } from 'viem'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Owner actions that show their own error show Discard in its place once their
// saved Relayr session can only be discarded (ruling R114).
const mocks = vi.hoisted(() => ({ run: vi.fn(), discard: vi.fn(), read: vi.fn(), plan: vi.fn() }))

vi.mock('@/providers/Providers', () => ({ wagmiConfig: {}, SUPPORTED_CHAINS: [] }))
vi.mock('@/hooks/useWallet', () => ({
  useWallet: () => ({ address: '0x1111111111111111111111111111111111111111', isConnected: true, openSignIn: vi.fn() }),
}))
vi.mock('@/lib/authority', async original => ({
  ...await original<typeof import('@/lib/authority')>(),
  clientFor: () => ({ readContract: mocks.read }),
  runAuthorityCalls: mocks.run,
  safeOutcomeMessage: (_result: unknown, completed: string) => completed,
}))
vi.mock('@/lib/relayr', async original => ({ ...await original<typeof import('@/lib/relayr')>(), discardRelayrSession: mocks.discard }))
vi.mock('@/lib/connect-chain', async original => ({ ...await original<typeof import('@/lib/connect-chain')>(), planChainConnection: mocks.plan }))
vi.mock('@/components/project/SafeBatchProvider', () => ({ useSafeBatch: () => null }))
vi.mock('@/components/ui/TxProgress', () => ({
  // Its one button is what the dialog does next: its first start, then its retry.
  TxProgress: (props: { error?: ReactNode; children?: ReactNode; next?: { onClick: () => void; disabled?: boolean } | null; start?: () => void; busy?: boolean }) => (
    <div>
      {props.error ? <p>{props.error}</p> : null}
      {props.children}
      <button disabled={props.busy || !!props.next?.disabled || !(props.next ?? props.start)} onClick={props.next?.onClick ?? props.start}>Confirm dialog</button>
    </div>
  ),
}))
vi.mock('@/components/ui/ChainPicker', () => ({ ChainPicker: () => null }))
vi.mock('@/components/ui/PerChainAddressField', () => ({ PerChainAddressField: ({ children }: { children?: ReactNode }) => <div>{children}</div> }))
vi.mock('@/components/create/AddressField', () => ({
  AddressField: ({ value, onChange, ariaLabel }: { value: string; onChange: (value: string) => void; ariaLabel: string }) => (
    <input aria-label={ariaLabel} value={value} onChange={event => onChange(event.target.value)} />
  ),
}))
vi.mock('@/components/create/ui', async original => ({ ...await original<typeof import('@/components/create/ui')>(), CheckRow: () => null }))
vi.mock('@/components/ChainIcon', () => ({ ChainIcon: () => null }))
vi.mock('@/components/ui/AddressLink', () => ({ AddressLink: () => null }))
vi.mock('@/components/ui/AddressLabel', () => ({ AddressLabel: () => null, AddressText: () => null }))

import { BuybackActionForm } from '@/components/project/MultiChainBuybackRouterCard'
import { PermissionEditor, TransferAuthorityFlow } from '@/components/project/AuthorityOverview'
import { ConnectChainEditor, TokenEditor } from '@/components/project/AuthorityEditsCard'
import { RelayrDiscardError } from '@/lib/relayr'

const ALICE = '0x1111111111111111111111111111111111111111' as Address
const OTHER = '0x2222222222222222222222222222222222222222' as Address
const HOOK = '0x3333333333333333333333333333333333333333' as Address
const REGISTRY = '0x4444444444444444444444444444444444444444' as Address
const CONTROLLER = '0x5555555555555555555555555555555555555555' as Address
const TOKEN = '0x6666666666666666666666666666666666666666' as Address
const SCOPE = 'authority:0xabc'
const LINE = 'This action\'s earlier signature may already have run. Check the project, then discard it to review it again.'
const UNMATCHED = 'The saved payment couldn\'t be matched to this action and isn\'t refunded. Discard it to review it again.'
const PROJECTS = [{ chainId: 1 as const, projectId: 42, name: 'Ethereum' }, { chainId: 10 as const, projectId: 91, name: 'Optimism' }]
let renderer: ReactTestRenderer | undefined

const text = (node: ReactTestInstance): string => node.children.map(child => typeof child === 'string' ? child : text(child)).join('')
const button = (label: string) => renderer!.root.findAllByType('button').find(item => text(item) === label)
async function click(label: string) {
  const target = button(label)
  expect(target, label).toBeDefined()
  await act(async () => { await target!.props.onClick() })
}
async function check() {
  await act(async () => { renderer!.root.findByProps({ type: 'checkbox' }).props.onChange({ target: { checked: true } }) })
}
async function render(element: React.ReactElement) {
  await act(async () => { renderer = create(element) })
}

/**
 * The action's review shows the line once and Discard, with its confirm
 * disabled. Discard ends the session and closes the review: these actions
 * have no recheck of their own, so their calls go out again only after a
 * fresh review (ruling R114 (f)).
 */
async function discardsInPlaceOfTheError(line = LINE) {
  expect(text(renderer!.root).split(line)).toHaveLength(2)
  expect(button('Confirm dialog')!.props.disabled).toBe(true)
  await click('Discard')
  expect(mocks.discard).toHaveBeenCalledWith(SCOPE)
  expect(text(renderer!.root)).not.toContain(line)
  expect(button('Confirm dialog')).toBeUndefined()
}

beforeEach(() => {
  mocks.run.mockReset().mockRejectedValue(new RelayrDiscardError(SCOPE, 'ran'))
  mocks.discard.mockReset().mockResolvedValue(undefined)
  mocks.read.mockReset().mockResolvedValue(0n)
})
afterEach(async () => {
  if (renderer) await act(async () => renderer!.unmount())
  renderer = undefined
})

describe('owner actions whose saved Relayr session can only be discarded', () => {
  it('shows Discard in the buyback hook review', async () => {
    const rows: ComponentProps<typeof BuybackActionForm>['rows'] = PROJECTS.map(project => ({
      ...project, indexedAuthority: ALICE, authority: ALICE, buybackRegistry: REGISTRY, routerRegistry: null,
      buybackAvailable: true, routerAvailable: false, hook: null, terminal: null, defaultHook: HOOK, defaultTerminal: null,
      pools: [], poolSummary: '', readError: null,
    }))
    await render(<BuybackActionForm kind="hook" rows={rows} onDone={vi.fn()} />)
    await check()
    await click('Set buyback hook')
    await click('Confirm dialog')
    expect(mocks.run).toHaveBeenCalledOnce()
    await discardsInPlaceOfTheError()
  })

  it('says the saved payment could not be matched, in place of the error, when its session ended that way', async () => {
    mocks.run.mockRejectedValue(new RelayrDiscardError(SCOPE, 'expired', undefined, true))
    const rows: ComponentProps<typeof BuybackActionForm>['rows'] = PROJECTS.map(project => ({
      ...project, indexedAuthority: ALICE, authority: ALICE, buybackRegistry: REGISTRY, routerRegistry: null,
      buybackAvailable: true, routerAvailable: false, hook: null, terminal: null, defaultHook: HOOK, defaultTerminal: null,
      pools: [], poolSummary: '', readError: null,
    }))
    await render(<BuybackActionForm kind="hook" rows={rows} onDone={vi.fn()} />)
    await check()
    await click('Set buyback hook')
    await click('Confirm dialog')
    expect(text(renderer!.root)).not.toContain('expired without running')
    await discardsInPlaceOfTheError(UNMATCHED)
  })

  it('shows Discard in the ownership transfer review', async () => {
    const rows = PROJECTS.map(project => ({ ...project, indexedAuthority: ALICE, authority: ALICE, safe: null, accountType: 'Wallet' as const }))
    await render(<TransferAuthorityFlow rows={rows} authority={ALICE} isRevnet={false} onDone={vi.fn()} />)
    await click('Transfer project ownership')
    await act(async () => { renderer!.root.findByProps({ 'aria-label': 'New project owner' }).props.onChange({ target: { value: OTHER } }) })
    await check()
    await click('Transfer project ownership')
    await click('Confirm dialog')
    expect(mocks.run).toHaveBeenCalledOnce()
    await discardsInPlaceOfTheError()
  })

  it('shows Discard in the operator permissions review', async () => {
    const deployments = PROJECTS.map(({ chainId, projectId }) => ({ chainId, projectId, indexedAuthority: ALICE }))
    const authorityRows = PROJECTS.map(project => ({ ...project, indexedAuthority: ALICE, authority: ALICE, safe: null, accountType: 'Wallet' as const }))
    await render(<PermissionEditor grant={null} presetIds={[24]} deployments={deployments} authorityRows={authorityRows} onCancel={vi.fn()} onDone={vi.fn()} />)
    await act(async () => { renderer!.root.findByProps({ 'aria-label': 'Operator address' }).props.onChange({ target: { value: OTHER } }) })
    await check()
    await click('Add operator')
    await click('Confirm dialog')
    expect(mocks.run).toHaveBeenCalledOnce()
    await discardsInPlaceOfTheError()
  })

  it.each([
    [null, null, 'Deploy ERC-20 token'],
    [TOKEN, TOKEN, 'Edit token metadata'],
    [TOKEN, null, 'Deploy or edit token'],
  ] as const)('labels the editable token state and keeps the full symbol', async (first, second, label) => {
    const rows = PROJECTS.map((project, i) => ({ ...project, indexedAuthority: ALICE, authority: ALICE,
      controller: CONTROLLER, uri: null, token: i === 0 ? first : second, tokenName: null, tokenSymbol: null, error: null }))
    await render(<TokenEditor rows={rows} fallbackName="Project" onCancel={vi.fn()} onDone={vi.fn()} />)
    const fields = renderer!.root.findAllByType('input').filter(input => input.props.type === 'text')
    await act(async () => { fields[1].props.onChange({ target: { value: 'glamsterdamned' } }) })
    expect(fields[1].props.value).toBe('GLAMSTERDAMNED')
    expect(button(label)?.props.disabled).toBe(false)
  })

  it('shows Discard in the token details review', async () => {
    const rows = PROJECTS.map(project => ({ ...project, indexedAuthority: ALICE, authority: ALICE, controller: CONTROLLER,
      uri: null, token: TOKEN, tokenName: 'Old token', tokenSymbol: 'OLD', error: null }))
    await render(<TokenEditor rows={rows} fallbackName="Project" onCancel={vi.fn()} onDone={vi.fn()} />)
    await click('Edit token metadata')
    await click('Confirm dialog')
    expect(mocks.run).toHaveBeenCalledOnce()
    await discardsInPlaceOfTheError()
  })

  it('wallet-action:connect-another-chain reviews a chain connection for the typed project and sends exactly the planned calls', async () => {
    const calls = [{ chainId: 1, authority: ALICE }, { chainId: 8453, authority: ALICE }]
    mocks.plan.mockResolvedValue({ calls, assets: [0] })
    const rows = [{ ...PROJECTS[0], authority: ALICE, error: null }]
    await render(<ConnectChainEditor rows={rows} candidates={[8453, 42161]} onCancel={vi.fn()} />)
    expect(button('Review connection')!.props.disabled).toBe(true)
    await act(async () => { renderer!.root.findByProps({ type: 'text' }).props.onChange({ target: { value: '40x' } }) })
    await click('Review connection')
    expect(mocks.plan.mock.calls[0][0]).toMatchObject({ members: rows, targetChainId: 8453, targetProjectId: 40n, salt: expect.stringMatching(/^0x[0-9a-f]{64}$/) })
    expect(text(renderer!.root)).toContain('Connect only projects with the same rules.')
    await click('Confirm dialog')
    expect(mocks.run.mock.calls[0][0].calls).toBe(calls)
    await discardsInPlaceOfTheError()
  })
})
