import { bytes32ToCidV0 } from '@bananapus/nana-sdk-core'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Address, Hex } from 'viem'
import type { ProjectBatch, ProjectBatchCall } from '@/lib/project-batch'
import type { ShopAction, ShopSnapshot, ShopWriteTarget } from '@/lib/shop-batch'

const mocks = vi.hoisted(() => ({ wallet: { address: '0x1111111111111111111111111111111111111111', isConnected: true, openSignIn: vi.fn() }, saved: null as ProjectBatch | null, run: vi.fn(), snapshot: vi.fn(), reverify: vi.fn(), pinItems: vi.fn(), pinImage: vi.fn(), pinJson: vi.fn(), metadata: vi.fn(), tier: vi.fn(), invalidate: vi.fn(), discard: vi.fn() }))
vi.mock('@/hooks/useWallet', () => ({ useWallet: () => mocks.wallet }))
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({ invalidateQueries: mocks.invalidate }) }))
vi.mock('@/lib/authority', () => ({ clientFor: () => ({}) }))
vi.mock('@/lib/project-batch', async original => ({ ...await original<typeof import('@/lib/project-batch')>(), loadProjectBatch: () => mocks.saved, projectBatchScope: (action: string, chain: number, project: number) => `${action}:${chain}:${project}`, runProjectBatch: mocks.run }))
vi.mock('@/lib/store-items', async original => ({ ...await original(), pinStoreItemDrafts: mocks.pinItems }))
vi.mock('@/lib/jbcenter-ipfs', () => ({ JBCENTER_MAX_IMAGE_BYTES: 1_000_000, JBCENTER_MAX_MEDIA_BYTES: 500_000_000, jbCenterIpfs: { pinImage: mocks.pinImage, pinMedia: mocks.pinImage, pinJson: mocks.pinJson } }))
vi.mock('@/lib/shop-batch', async original => ({ ...await original(), pendingShopBatch: () => mocks.saved, readShopSnapshot: mocks.snapshot, reverifyShopCall: mocks.reverify, readOriginalShopMetadata: mocks.metadata, readShopTier: mocks.tier }))
vi.mock('@/components/create/StoreEditor', async original => ({ ...await original(), StoreEditor: () => null }))
vi.mock('@/components/ui/ModalShell', () => ({ ModalShell: ({ children, footer }: { children: React.ReactNode; footer: React.ReactNode }) => <section>{children}{footer}</section> }))
vi.mock('@/components/ui/TxProgress', () => ({ TxProgress: ({ children }: { children?: React.ReactNode }) => <div>{children}</div> }))
vi.mock('@/lib/relayr', async original => ({ ...await original<typeof import('@/lib/relayr')>(), discardRelayrSession: mocks.discard }))
vi.mock('@/components/ui/ChainPillButton', () => ({ ChainPillButton: () => null }))
vi.mock('@/components/ChainIcon', () => ({ ChainIcon: () => null }))

import { AddShopItemsModal } from '@/components/project/AddShopItemsModal'
import { ShopItemModal, type ShopItemMode } from '@/components/project/ShopItemModal'
import { StoreEditor, newDraftItem } from '@/components/create/StoreEditor'
import { TxProgress } from '@/components/ui/TxProgress'
import { buildShopAddCalls, buildShopItemCalls } from '@/lib/shop-batch'
import { RelayrDiscard } from '@/components/RelayrDiscard'
import { RelayrDiscardError } from '@/lib/relayr'

const ACCOUNT = '0x1111111111111111111111111111111111111111' as Address
const HOOK = '0x2222222222222222222222222222222222222222' as Address
const PEER = '0x3333333333333333333333333333333333333333' as Address
const URI = `0x${'a'.repeat(64)}` as Hex
const targets: ShopWriteTarget[] = [
  { chainId: 1, projectId: 101, hook: HOOK, pricing: { currency: 2, decimals: 18, symbol: 'USD' } },
  { chainId: 8453, projectId: 202, hook: PEER, pricing: { currency: 2, decimals: 6, symbol: 'USD' } },
]
function snapshot(target: ShopWriteTarget, action: ShopAction): ShopSnapshot {
  return { target: { ...target, hook: target.hook!, pricing: target.pricing! }, isRevnet: false, action, account: ACCOUNT, owner: ACCOUNT, authority: ACCOUNT, store: HOOK, metadataIdTarget: HOOK, state: JSON.stringify({ maxTierId: '20', flags: { noNewTiersWithVotes: false }, configuration: { price: (BigInt(target.chainId === 1 ? 8 : 16) * 10n ** BigInt(target.pricing!.decimals)).toString(), discountPercent: 17, flags: { cantIncreaseDiscountPercent: false } } }), ...(action === 'shop-add-items' ? { maxTierId: '20' } : { tierId: 7, encodedIpfsUri: URI }) }
}
function journal(action: ShopAction, calls: ProjectBatchCall[]): ProjectBatch {
  return { version: 1, id: 'saved', scope: `${action}:1:101`, action, account: ACCOUNT, title: 'Saved shop update', status: 'pending', calls, completedIds: [calls[0].id], rounds: [calls.map(call => call.id)], submissions: {}, relayrRounds: [0] }
}
beforeEach(() => {
  mocks.saved = null; mocks.wallet.address = ACCOUNT
  mocks.snapshot.mockImplementation(async (target, _account, _revnet, action) => snapshot(target, action))
  mocks.reverify.mockResolvedValue(undefined)
  mocks.tier.mockResolvedValue({ encodedIpfsUri: URI, flags: { cantBeRemoved: false } })
  mocks.metadata.mockResolvedValue({ name: 'Original item', properties: { nested: ['preserve'] }, custom: 123, image: 'ipfs://old' })
  mocks.pinItems.mockImplementation(async (drafts: ReturnType<typeof newDraftItem>[]) => drafts.map(draft => ({ draft, encodedIpfsUri: URI })))
  mocks.pinImage.mockResolvedValue({ uri: 'ipfs://new-media' })
  mocks.pinJson.mockResolvedValue({ cid: bytes32ToCidV0(URI) })
  mocks.run.mockImplementation(async args => {
    const saved = mocks.saved ?? journal(args.action, args.calls)
    // The actual runner proves unfinished calls; confirmed peers skip source checks.
    for (const call of saved.calls.filter(call => !saved.completedIds.includes(call.id))) await args.reverify(call)
    return { ...saved, status: 'complete', completedIds: saved.calls.map(call => call.id) }
  })
})
async function addModal() {
  let renderer!: ReactTestRenderer
  await act(async () => { renderer = create(<AddShopItemsModal targets={targets} activePricing={targets[0].pricing!} existingCategories={[]} isRevnet={false} onClose={() => {}} />) })
  return renderer
}
async function mediaModal() {
  let renderer!: ReactTestRenderer
  await act(async () => { renderer = create(<ShopItemModal mode="media" chainId={1} hook={HOOK} tierId={7} current={{ name: 'Display item' }} targets={targets} isRevnet={false} onClose={() => {}} />) })
  return renderer
}
async function itemModal(mode: ShopItemMode) {
  let renderer!: ReactTestRenderer
  await act(async () => { renderer = create(<ShopItemModal mode={mode} chainId={1} hook={HOOK} tierId={7} current={{ name: 'Original item', description: 'Old words' }} discountPercent={17} targets={targets} isRevnet={false} onClose={() => {}} />) })
  return renderer
}
async function clickReview(renderer: ReactTestRenderer) {
  const button = renderer.root.findAllByType('button').find(button => button.props.className.includes('btn-primary'))!
  await act(async () => { button.props.onClick(); await Promise.resolve() })
}
async function confirm(renderer: ReactTestRenderer) {
  // What the dialog does next: its first start, then its retry.
  await act(async () => { const { next, start } = renderer.root.findByType(TxProgress).props; (next?.onClick ?? start)!(); await Promise.resolve() })
}

describe('shop batch component journeys', () => {
  it('wallet-action:add-shop-tiers reviews and submits per-destination add calls with frozen items and live revalidation', async () => {
    mocks.invalidate.mockRejectedValueOnce(new Error('Cache refresh unavailable'))
    const renderer = await addModal()
    const draft = { ...newDraftItem(), name: 'Reviewed', price: '3.123456', discountPct: '50', supply: '7', perChainSupply: { 8453: '19' } }
    await act(async () => { renderer.root.findByType(StoreEditor).props.onChange([draft]) })
    await clickReview(renderer)
    expect(renderer.root.findByType(TxProgress).props.rows).toContainEqual({
      label: 'Base, Reviewed', value: '1.561728 USD (3.123456 USD less 50%). Expected item #21, quantity: 19',
    })
    draft.price = '999'; draft.perChainSupply[8453] = '88'
    await confirm(renderer)
    const args = mocks.run.mock.calls[0][0]
    expect(args.calls.map((call: ProjectBatchCall) => [call.chainId, call.projectId, call.target])).toEqual([[1, 101, HOOK], [8453, 202, PEER]])
    expect(args.calls[1].context.items[0]).toMatchObject({ name: 'Reviewed', price: '3.123456', supply: '19' })
    expect(mocks.reverify).toHaveBeenCalled()
    expect(renderer.root.findByType(TxProgress).props.complete).toBe(true)
    await act(async () => renderer.unmount())
  })
  it('stops a stale add review before pinning or publishing', async () => {
    const renderer = await addModal()
    await act(async () => renderer.root.findByType(StoreEditor).props.onChange([{ ...newDraftItem(), name: 'Item', price: '1' }]))
    await clickReview(renderer)
    mocks.reverify.mockRejectedValue(new Error('Shop changed'))
    await confirm(renderer)
    expect(mocks.pinItems).not.toHaveBeenCalled(); expect(mocks.run).not.toHaveBeenCalled()
    expect(renderer.root.findByType(TxProgress).props.error).toContain('Shop changed')
    await act(async () => renderer.unmount())
  })
  it('passes a frozen owner Safe to the shared shop runner for an EOA signer', async () => {
    mocks.snapshot.mockImplementation(async (target, _account, _revnet, action) => ({ ...snapshot(target, action), owner: PEER, authority: PEER }))
    const renderer = await addModal()
    await act(async () => renderer.root.findByType(StoreEditor).props.onChange([{ ...newDraftItem(), name: 'Safe item', price: '1' }]))
    await clickReview(renderer); await confirm(renderer)
    const submitted = mocks.run.mock.calls[0][0]
    expect(submitted.account).toBe(ACCOUNT)
    expect(submitted.calls.every((call: ProjectBatchCall) => call.authority === PEER)).toBe(true)
    expect(renderer.root.findByType(TxProgress).props.complete).toBe(true)
    await act(async () => renderer.unmount())
  })
  it('reopens a batch with separate links for each fee and only marks the verified destination', async () => {
    const calls = buildShopAddCalls(targets.map(target => snapshot(target, 'shop-add-items')), ACCOUNT, [{ draft: { ...newDraftItem(), name: 'Original', price: '1' }, encodedIpfsUri: URI }])
    const paid = `0x${'bc'.repeat(32)}` as Hex
    const pending = `0x${'de'.repeat(32)}` as Hex
    mocks.saved = { ...journal('shop-add-items', calls), rounds: calls.map(call => [call.id]), relayrRounds: [0, 1],
      relayrFees: { 0: { paymentChainId: 8453, paymentHash: paid, paymentStatus: 'confirmed' },
        1: { paymentChainId: 1, paymentHash: pending, paymentStatus: 'submitted' } },
      relayrExecutions: { [calls[0].id]: URI } }
    const renderer = await addModal()
    const links = renderer.root.findAllByType('a').map(link => link.props.href)
    expect(links).toEqual(expect.arrayContaining([`https://basescan.org/tx/${paid}`, `https://etherscan.io/tx/${pending}`, `https://etherscan.io/tx/${URI}`]))
    expect(renderer.root.findAllByType('img').filter(img => img.props.src === '/assets/orange-juice-yoyo.webp')).toHaveLength(1)
    expect(renderer.root.findByType(TxProgress).props.steps.map((step: { status?: string }) => step.status)).toEqual(['Confirmed', undefined])
    expect(mocks.run).not.toHaveBeenCalled()
    await act(async () => renderer.unmount())
  })

  it('reopens a partially confirmed add batch without drafts, re-pinning or new calls', async () => {
    const calls = buildShopAddCalls(targets.map(target => snapshot(target, 'shop-add-items')), ACCOUNT, [{ draft: { ...newDraftItem(), name: 'Original', price: '1' }, encodedIpfsUri: URI }])
    mocks.saved = journal('shop-add-items', calls)
    const renderer = await addModal()
    // The saved update opens ready to continue: its review starts with no click.
    expect(renderer.root.findByType(TxProgress).props.preparing).toBe(false)
    expect(renderer.root.findByType(TxProgress).props.start).toBeTypeOf('function')
    await confirm(renderer)
    expect(mocks.run.mock.calls[0][0]).toMatchObject({ scope: mocks.saved.scope, account: ACCOUNT, calls: mocks.saved.calls, expectedBatchId: mocks.saved.id })
    expect(mocks.pinItems).not.toHaveBeenCalled()
    expect(mocks.reverify.mock.calls.map(([call]) => call.id)).toEqual([calls[1].id])
    expect(renderer.root.findByType(TxProgress).props.complete).toBe(true)
    await act(async () => renderer.unmount())
  })
  it('wallet-action:replace-shop-item-media preserves the full original media JSON in a newly reviewed multichain update', async () => {
    const renderer = await mediaModal()
    const file = new File(['image'], 'new.png', { type: 'image/png' })
    await act(async () => renderer.root.findByProps({ type: 'file' }).props.onChange({ target: { files: [file] } }))
    await clickReview(renderer); await confirm(renderer)
    expect(mocks.pinJson).toHaveBeenCalledWith({ name: 'Original item', properties: { nested: ['preserve'] }, custom: 123, image: 'ipfs://new-media', mediaType: 'image/png' })
    const args = mocks.run.mock.calls[0][0]
    expect(args.calls.map((call: ProjectBatchCall) => [call.chainId, call.projectId, call.target])).toEqual([[1, 101, HOOK], [8453, 202, PEER]])
    expect(renderer.root.findByType(TxProgress).props.complete).toBe(true)
    await act(async () => renderer.unmount())
  })
  it('wallet-action:remove-a-shop-item reviews and removes the item on every matching chain with nothing pinned', async () => {
    const renderer = await itemModal('remove')
    await clickReview(renderer); await confirm(renderer)
    const args = mocks.run.mock.calls[0][0]
    expect(args).toMatchObject({ action: 'shop-remove-item', scope: 'shop-remove-item:1:101', title: 'Remove shop item' })
    expect(args.calls.map((call: ProjectBatchCall) => [call.chainId, call.target, call.functionName, call.args])).toEqual([[1, HOOK, 'adjustTiers', [[], [7n]]], [8453, PEER, 'adjustTiers', [[], [7n]]]])
    expect(mocks.snapshot).toHaveBeenCalledWith(targets[0], ACCOUNT, false, 'shop-remove-item', 7)
    expect(mocks.reverify).toHaveBeenCalledWith(expect.anything(), ACCOUNT, true)
    expect(mocks.metadata).not.toHaveBeenCalled(); expect(mocks.pinJson).not.toHaveBeenCalled()
    expect(renderer.root.findByType(TxProgress).props).toMatchObject({ complete: true, title: 'Item removed' })
    await act(async () => renderer.unmount())
  })
  it('leaves a chain where the item is locked out of a removal', async () => {
    mocks.tier.mockImplementation(async (_client, hook) => ({ encodedIpfsUri: URI, flags: { cantBeRemoved: hook === PEER } }))
    const renderer = await itemModal('remove')
    await clickReview(renderer); await confirm(renderer)
    expect(mocks.run.mock.calls[0][0].calls.map((call: ProjectBatchCall) => call.chainId)).toEqual([1])
    await act(async () => renderer.unmount())
  })
  it('wallet-action:set-a-shop-item-discount sends the typed percent as the 200-point value and offers nothing for an unchanged or malformed one', async () => {
    const renderer = await itemModal('discount')
    const input = () => renderer.root.findByProps({ type: 'number' })
    const review = () => renderer.root.findAllByType('button').find(button => button.props.className.includes('btn-primary'))!
    // 17 of 200 is 8.5%: the field opens on it, and review waits for a half percent.
    expect(input().props.value).toBe('8.5')
    for (const bad of ['', '12.3', '101', '-1']) {
      await act(async () => input().props.onChange({ target: { value: bad } }))
      expect(review().props.disabled).toBe(true)
    }
    await act(async () => input().props.onChange({ target: { value: '12.5' } }))
    await clickReview(renderer)
    expect(renderer.root.findByType(TxProgress).props.rows).toContainEqual({ label: 'Discount', value: '12.5% off (Ethereum: 7 USD, Base: 14 USD)' })
    await confirm(renderer)
    const args = mocks.run.mock.calls[0][0]
    expect(args.action).toBe('shop-set-discount')
    expect(args.calls.map((call: ProjectBatchCall) => [call.chainId, call.functionName, call.args])).toEqual([[1, 'setDiscountPercentOf', [7n, 25n]], [8453, 'setDiscountPercentOf', [7n, 25n]]])
    expect(mocks.pinJson).not.toHaveBeenCalled()
    expect(renderer.root.findByType(TxProgress).props.complete).toBe(true)
    await act(async () => renderer.unmount())
  })
  it('wallet-action:edit-shop-item-details pins the original JSON with only the name and description changed', async () => {
    mocks.metadata.mockResolvedValue({ name: 'Original item', description: 'Old words', properties: { nested: ['preserve'] }, custom: 123, image: 'ipfs://old' })
    const renderer = await itemModal('details')
    expect(renderer.root.findByProps({ type: 'text' }).props.value).toBe('Original item')
    // Nothing changed yet: the review refuses before anything is pinned.
    await clickReview(renderer)
    expect(renderer.root.findAllByType(TxProgress)).toHaveLength(0)
    await act(async () => renderer.root.findByProps({ type: 'text' }).props.onChange({ target: { value: 'Renamed item' } }))
    await act(async () => renderer.root.findByType('textarea').props.onChange({ target: { value: 'New words' } }))
    await clickReview(renderer)
    expect(renderer.root.findByType(TxProgress).props.rows).toEqual(expect.arrayContaining([{ label: 'New name', value: 'Renamed item' }, { label: 'New description', value: 'New words' }]))
    await confirm(renderer)
    expect(mocks.pinJson).toHaveBeenCalledWith({ name: 'Renamed item', description: 'New words', properties: { nested: ['preserve'] }, custom: 123, image: 'ipfs://old' })
    expect(mocks.pinImage).not.toHaveBeenCalled()
    const args = mocks.run.mock.calls[0][0]
    expect(args.action).toBe('shop-edit-details')
    expect(args.calls.map((call: ProjectBatchCall) => [call.chainId, call.functionName, call.args])).toEqual([[1, 'setMetadata', ['', '', '', '', HOOK, 7n, URI]], [8453, 'setMetadata', ['', '', '', '', PEER, 7n, URI]]])
    expect(args.calls[0].context).toMatchObject({ summary: 'Renamed item', description: 'New words', items: [{ name: 'Original item' }] })
    expect(renderer.root.findByType(TxProgress).props.complete).toBe(true)
    await act(async () => renderer.unmount())
  })
  it('resumes saved media without the upload file and rejects another connected account', async () => {
    const calls = buildShopItemCalls(targets.map(target => snapshot(target, 'shop-replace-media')), ACCOUNT, { action: 'shop-replace-media', encodedIpfsUri: URI, mediaName: 'saved.png' }, 'Saved item')
    mocks.saved = journal('shop-replace-media', calls)
    const renderer = await mediaModal()
    mocks.wallet.address = PEER
    await act(async () => renderer.update(<ShopItemModal mode="media" chainId={1} hook={HOOK} tierId={7} current={undefined} targets={targets} isRevnet={false} onClose={() => {}} />))
    await confirm(renderer)
    expect(mocks.run).not.toHaveBeenCalled()
    expect(renderer.root.findByType(TxProgress).props.error).toContain('Reconnect')
    mocks.wallet.address = ACCOUNT
    await act(async () => renderer.update(<ShopItemModal mode="media" chainId={1} hook={HOOK} tierId={7} current={undefined} targets={targets} isRevnet={false} onClose={() => {}} />))
    await confirm(renderer)
    expect(mocks.run.mock.calls[0][0]).toMatchObject({ calls: mocks.saved.calls, scope: mocks.saved.scope, expectedBatchId: mocks.saved.id })
    expect(mocks.pinImage).not.toHaveBeenCalled(); expect(mocks.pinJson).not.toHaveBeenCalled()
    expect(renderer.root.findByType(TxProgress).props.complete).toBe(true)
    await act(async () => renderer.unmount())
  })

  it.each(['add', 'media'] as const)('shows the line and Discard in place of the error when a saved %s round can only be discarded', async kind => {
    const calls = kind === 'add'
      ? buildShopAddCalls(targets.map(target => snapshot(target, 'shop-add-items')), ACCOUNT, [{ draft: { ...newDraftItem(), name: 'Original', price: '1' }, encodedIpfsUri: URI }])
      : buildShopItemCalls(targets.map(target => snapshot(target, 'shop-replace-media')), ACCOUNT, { action: 'shop-replace-media', encodedIpfsUri: URI, mediaName: 'saved.png' }, 'Saved item')
    mocks.saved = journal(kind === 'add' ? 'shop-add-items' : 'shop-replace-media', calls)
    mocks.run.mockRejectedValueOnce(new RelayrDiscardError('project-batch:saved:0', 'ran'))
    const renderer = kind === 'add' ? await addModal() : await mediaModal()
    await confirm(renderer)
    const dialog = renderer.root.findByType(TxProgress)
    expect(dialog.props.error).toBeFalsy()
    expect(!dialog.props.next || dialog.props.next.disabled || dialog.props.busy).toBe(true)
    expect(renderer.root.findByType(RelayrDiscard).props).toMatchObject({ scope: 'project-batch:saved:0', reason: 'ran' })
    // Discard abandons the saved batch and closes its review: a fresh one sends again (ruling R114 (f)).
    mocks.discard.mockImplementation(async () => { mocks.saved = null })
    await act(async () => { await renderer.root.findAllByType('button').find(item => item.props.children === 'Discard')!.props.onClick() })
    expect(mocks.discard).toHaveBeenCalledWith('project-batch:saved:0')
    expect(renderer.root.findAllByType(RelayrDiscard)).toHaveLength(0)
    expect(renderer.root.findAllByType(TxProgress)).toHaveLength(0)
    expect(mocks.run).toHaveBeenCalledOnce()
    await act(async () => renderer.unmount())
  })

  it.each(['add', 'media'] as const)('clears an abandoned %s batch before retrying the reviewed inputs', async kind => {
    const renderer = kind === 'add' ? await addModal() : await mediaModal()
    if (kind === 'add') {
      await act(async () => renderer.root.findByType(StoreEditor).props.onChange([{ ...newDraftItem(), name: 'Item', price: '1' }]))
    } else {
      const file = new File(['image'], 'new.png', { type: 'image/png' })
      await act(async () => renderer.root.findByProps({ type: 'file' }).props.onChange({ target: { files: [file] } }))
    }
    await clickReview(renderer)
    mocks.run.mockImplementationOnce(async args => {
      mocks.saved = { ...journal(args.action, args.calls), completedIds: [] }
      args.onProgress({ message: 'Preparing…', completed: 0, total: args.calls.length, round: 1, rounds: 1 })
      mocks.saved = null // The runner abandoned an intent with no exposed request.
      throw new Error('Review canceled before publication.')
    })
    await confirm(renderer)
    expect(renderer.root.findByType(TxProgress).props.complete).toBe(false)
    await confirm(renderer)
    expect(mocks.run.mock.calls[1][0]).toMatchObject({ expectedBatchId: undefined })
    expect(mocks.run.mock.calls[1][0].calls).toEqual(mocks.run.mock.calls[0][0].calls)
    expect(kind === 'add' ? mocks.pinItems : mocks.pinJson).toHaveBeenCalledTimes(1)
    expect(renderer.root.findByType(TxProgress).props.complete).toBe(true)
    await act(async () => renderer.unmount())
  })
})
