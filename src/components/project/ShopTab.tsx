'use client'

import { ReadFailed } from '@/components/ui/ReadFailed'
import { SplitRecipient } from './SplitRecipient'
import { useKeptQuery } from '@/hooks/useKeptQuery'

import {
  JB_CHAINS,
  JBCoreContracts,
  jb721TiersHookAbi,
  jb721TiersHookStoreAbi,
  jbV6ContractAddress,
  jbSplitsAbi,
  SPLITS_TOTAL_PERCENT,
  type JBChainId,
} from '@bananapus/nana-sdk-core'
import {
  DISCOUNT_DENOMINATOR,
  getProjectNftInventory,
  nftTierVotingUnitsMode,
  nftTierUseVotingUnitsFromReceipt,
} from '@bananapus/nana-sdk-core/v6'
import { useQuery, type UseQueryResult } from '@tanstack/react-query'
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { zeroAddress, type Address, type PublicClient } from 'viem'
import { hasPermissions, JBPermissionIdsV6 } from '@bananapus/nana-sdk-core/v6'
import { usePublicClient, useReadContract, useReadContracts } from 'wagmi'
import { getPublicClient } from 'wagmi/actions'
import { ChainIcon } from '@/components/ChainIcon'
import { AddressLink } from '@/components/ui/AddressLink'
import { AddShopManagerModal, type AuthorityDeployment } from '@/components/project/AuthorityOverview'
import {
  CustomerCardSkeleton,
  FormFieldsSkeleton,
  ShopTabSkeleton,
} from '@/components/LoadingSkeletons'
import { Skeleton, SkeletonTable } from '@/components/ui/Skeleton'
import { shopCategories, shopCategoryChips } from '@/lib/shop-tiers'
import { describeTransferSchedule } from '@/lib/transfer-schedule'
import {
  AddShopItemsModal,
  type ShopWriteTarget,
} from '@/components/project/AddShopItemsModal'
import {
  RedeemShopItemsModal,
  type RedeemableShopTarget,
} from '@/components/project/RedeemShopItemsModal'
import { MintShopItemModal } from '@/components/project/MintShopItemModal'
import { ShopItemModal, type ShopItemMode } from '@/components/project/ShopItemModal'
import { readAuthorityIdentity } from '@bananapus/nana-sdk-core/safe'
import { replaceProjectTabHash, SubTabs, openShopItemHere as openItem } from '@/components/project/Tabs'
import { useShopCart } from '@/components/project/ShopCartProvider'
import {
  ModalCloseButton,
  ModalDialog,
  ModalShell,
} from '@/components/ui/ModalShell'
import { CommunityShopSection } from './CommunityShopSection'
import { COMMUNITY_CATEGORY, communityItemAuthor, communityItemContribution, communityItemPaidCopies, splitCommunityTiers } from '@/lib/community-items'
import { formatShopAmount, shopPriceLabel } from '@/lib/shop-cart-total'
import { QuantityStepper } from '@/components/ui/QuantityStepper'
import { useWallet } from '@/hooks/useWallet'
import { useViewedAccount } from '@/hooks/useViewedAccount'
import type {
  BsOwnedShopItem,
  BsShopPurchase,
  BsShopRows,
} from '@/lib/bendystraw'
import { formatTokenAmount } from '@/lib/format'
import { TIER_UNLIMITED_SUPPLY } from '@/lib/tier-metadata'
import { ShopMediaStatus } from '@/components/project/ShopMediaStatus'
import { NftCheckoutImage } from '@/components/project/NftCheckoutImage'
import { Stat } from '@/components/project/ProjectStats'
import { ShopItemShare } from './ShopItemShare'
import { LinkIcon } from '@/components/LinkIcon'
import { parseShopItem, shopItemHref } from '@/lib/shop-item-link'
import { chainName } from '@/lib/urn'
import { useLinkedDeployments } from '@/lib/sucker-group'
import { wagmiConfig } from '@/providers/Providers'
import { PERSIST } from '@/lib/query-persist'
import { SPLIT_SALES_TOKEN_CREDIT_TITLE } from '@/lib/shop-copy'
import {
  useShop721,
  useShop721Media,
  type Shop,
  type ShopConfigFlags,
  type ShopTier,
  type ShopTierFlags,
  type TierMedia,
} from '@/hooks/useShop721'
import { readShop } from '@/lib/shop-read'
import { useActiveNftHook } from '@/hooks/useActiveNftHook'
import { nftPurchaseStatus, sameCollection } from '@/lib/nft-checkout-authority'
import { DefifaInventory } from '@/components/project/DefifaInventory'
import dynamic from 'next/dynamic'

/**
 * Shop tab (website/ parity: renderShopSection) — the project's 721 tiers,
 * plus the owner/operator flow for adding new items. A shared cart connects
 * this inventory to the Pay card's checkout.
 *
 * Hook/store/metadata/pricing/tier resolution comes from the shared SDK's
 * getProject721Shop helper, so Pay and Shop use the same revnet, custom, and
 * omnichain rules. RPC failures surface as errors, never as "no shop".
 */

// The loading line is the chunk's own boundary (see LazyProjectTabs).
const DefifaOwnedNfts = dynamic(() => import('./DefifaOwnedNfts').then(module => module.DefifaOwnedNfts), {
  loading: () => <p role="status" className="text-sm text-smoke-600">Loading your NFTs…</p>,
})

const SHOP_CONFIG_ROWS: [keyof ShopConfigFlags, string][] = [
  ['preventOverspending', 'Require exact payment'],
  ['noNewTiersWithReserves', 'Lock reserved items after launch'],
  ['noNewTiersWithVotes', 'Lock voting items after launch'],
  ['noNewTiersWithOwnerMinting', 'Lock owner taking copies after launch'],
  ['issueTokensForSplits', SPLIT_SALES_TOKEN_CREDIT_TITLE],
]

/**
 * Shopper-facing copy for each stored tier flag (revnet-app parity).
 *
 * Parameterized on `isRevnet` because this tab renders for non-revnet projects too, where the
 * free-mint gate is the project OWNER plus MINT_721 and there is no revnet operator at all —
 * the same distinction MintShopItemModal already draws.
 */
const flagDescriptions = (
  isRevnet: boolean,
  pausedEveryStage = false,
): [keyof ShopTierFlags, string, string][] => [
  [
    'allowOwnerMint',
    `${isRevnet ? 'Revnet operator' : 'Project owner'} can mint`,
    `The ${isRevnet ? 'revnet operator' : 'project owner'}, or an address with the MINT_721 permission, can mint this item for free, without a payment.`,
  ],
  // Revnets launched here pause transfers in every stage, so the flag is the item's fixed policy.
  pausedEveryStage
    ? [
        'transfersPausable',
        'Non-transferable',
        'Every stage of this revnet pauses transfers, so this item can never move between wallets. Minting and burning remain available.',
      ]
    : [
        'transfersPausable',
        'Ruleset-controlled transfers',
        'The active ruleset can pause transfers of this item. Minting and burning remain available.',
      ],
  [
    'cantBeRemoved',
    'Cannot be removed',
    'This item can never be removed from the shop.',
  ],
  [
    'cantIncreaseDiscountPercent',
    'Discount capped',
    "This item's discount can only be lowered, never increased.",
  ],
  [
    'cantBuyWithCredits',
    'No credit buys',
    "Buyers can't use shop credits to mint this item — only a fresh payment.",
  ],
]

function subscribeItemUrl(update: () => void) {
  window.addEventListener('hashchange', update)
  window.addEventListener('popstate', update)
  return () => {
    window.removeEventListener('hashchange', update)
    window.removeEventListener('popstate', update)
  }
}

/** A linked item shows over whichever tab the visitor is on. */
function currentItemSearch() {
  return window.location.search
}

/** Closing leaves the visitor on the tab they opened the item from. */
function closeItem() {
  const url = new URL(window.location.href)
  url.searchParams.delete('item')
  url.searchParams.delete('collection')
  replaceProjectTabHash(`${url.pathname}${url.search}${url.hash}`)
}

/** Over the page, not in this tab's panel: an item opens from other tabs, where the panel is hidden. */
function OverPage({ children }: { children: ReactNode }) {
  return createPortal(children, document.body)
}

export function ShopTab({
  chainId,
  projectId,
  isRevnet,
  chains: listed,
  deployments,
}: {
  chainId: JBChainId
  projectId: number
  isRevnet: boolean
  /** Every deployment and its indexed owner, for the Add manager pop-over. */
  deployments: AuthorityDeployment[]
  /** [chain id, project id] for every linked deployment. Required: the old
   *  single-deployment default silently degraded every cross-chain view to one chain, with
   *  nothing to distinguish that from a genuinely single-chain project. */
  chains: [number, number][]
}) {
  // Edits and redemptions reach another chain's collection only once the onchain registry links its project.
  const { deployments: chains, line: pairLine } = useLinkedDeployments([chainId, projectId], listed)
  const publicClient = usePublicClient({ chainId }) as PublicClient | undefined
  const { address } = useViewedAccount()
  const { count: cartCount, collection: cartCollection } = useShopCart()
  const [category, setCategory] = useState<number | null>(null)
  const [addItemsOpen, setAddItemsOpen] = useState(false)
  const [addManagerOpen, setAddManagerOpen] = useState(false)
  const itemSearch = useSyncExternalStore(subscribeItemUrl, currentItemSearch, () => '')
  const linked = parseShopItem(new URLSearchParams(itemSearch))
  const [mintTierId, setMintTierId] = useState<number | null>(null)
  const [itemEdit, setItemEdit] = useState<{ tierId: number; mode: ShopItemMode } | null>(null)

  const { data: shop, isLoading, isError, isFetching, refetch } = useShop721(chainId, projectId, isRevnet)
  // The inventory shows a collection whether or not payments reach it: items are added only while
  // the chain's active pay hook is this collection. A native market sells through its own checkout.
  const authority = useActiveNftHook(chainId, projectId, isRevnet, !!shop && shop.protocol !== 'defifa')

  // Collection name/symbol — the 721 hook is itself the collection contract.
  const { data: collectionMeta } = useReadContracts({
    contracts: [
      {
        abi: jb721TiersHookAbi,
        address: shop?.hook,
        functionName: 'name',
        chainId,
      },
      {
        abi: jb721TiersHookAbi,
        address: shop?.hook,
        functionName: 'symbol',
        chainId,
      },
    ],
    query: { enabled: !!shop && shop.protocol !== 'defifa', staleTime: 5 * 60_000 },
  })

  // Leftover pay credits the connected wallet can spend in the Pay box.
  const { data: credits } = useReadContract({
    abi: jb721TiersHookAbi,
    address: shop?.hook,
    functionName: 'payCreditsOf',
    args: address ? [address] : undefined,
    chainId,
    query: { enabled: !!shop && shop.protocol !== 'defifa' && !!address, staleTime: 30_000 },
  })

  const media = useShop721Media(chainId, shop)
  const mediaById = media.data

  // Items the community added sit apart from the shop's own, in their own section.
  const shopRows = useMemo(() => splitCommunityTiers(shop?.tiers ?? []), [shop])
  const categories = useMemo(
    () => shopCategories(shopRows.own, mediaById),
    [shopRows, mediaById],
  )
  const categoryChips = useMemo(
    () => shopCategoryChips(shopRows.own, mediaById, media.hasFailures),
    [shopRows, mediaById, media.hasFailures],
  )
  // A chip can leave as metadata arrives; its filter must not strand the grid on hidden items.
  const activeCategory = categoryChips.some(chip => chip.id === category) ? category : null

  const visibleTiers = useMemo(() => {
    return activeCategory === null
      ? shopRows.own
      : shopRows.own.filter(tier => tier.category === activeCategory)
  }, [shopRows, activeCategory])
  const detailTier = linked && shop?.hook.toLowerCase() === linked.collection
    ? shop.tiers.find(tier => tier.id === linked.tierId)
    : undefined
  // An item this shop does not hold has nothing to draw over the page: the shop's own tab says so.
  const itemMissing = !!linked && !isLoading && !detailTier
  useEffect(() => {
    // In place of the entry the item was opened on, so Back does not return to a link that shows nothing.
    if (itemMissing && !window.location.hash.startsWith('#shop')) replaceProjectTabHash(`${window.location.search}#shop`)
  }, [itemMissing])
  const mintTier =
    mintTierId == null
      ? null
      : shop?.tiers.find(tier => tier.id === mintTierId) ?? null

  // Which item actions the viewer may take here: all of them for the hook's
  // owner or a signer of its Safe, otherwise one per permission held. Only
  // the owner can grant powers, so only the owner adds managers.
  const { data: access = NO_ACCESS, isSuccess: accessKnown } = useQuery({
    queryKey: ['shop721ItemModes', chainId, shop?.hook, address],
    enabled: !!publicClient && !!shop && shop.protocol !== 'defifa' && !!address,
    staleTime: 60_000,
    queryFn: async (): Promise<ShopAccess> => {
      if (!publicClient || !shop || shop.protocol === 'defifa' || !address) return NO_ACCESS
      const owner = await publicClient.readContract({
        address: shop.hook,
        abi: jb721TiersHookAbi,
        functionName: 'owner',
      })
      const all: ShopItemMode[] = ['details', 'media', 'discount', 'remove']
      if (owner.toLowerCase() === address.toLowerCase()) return { modes: all, owner: true }
      const identity = await readAuthorityIdentity(publicClient, owner)
      if (identity?.kind === 'safe' && identity.owners.some(signer => signer.toLowerCase() === address.toLowerCase())) return { modes: all, owner: true }
      const held = await Promise.all(
        ([JBPermissionIdsV6.SET_721_METADATA, JBPermissionIdsV6.SET_721_DISCOUNT_PERCENT, JBPermissionIdsV6.ADJUST_721_TIERS] as const).map(permissionId =>
          hasPermissions(publicClient, { chainId, operator: address, account: owner, projectId: BigInt(projectId), permissionIds: [permissionId] }),
        ),
      )
      return { modes: all.filter(mode => held[mode === 'discount' ? 1 : mode === 'remove' ? 2 : 0]), owner: false }
    },
  })
  const itemModes = access.modes
  // Adding items takes the same ADJUST_721_TIERS power as removing them.
  const canAddItems = itemModes.includes('remove')

  // Resolve each linked collection only when the operator opens the editor.
  // Per-chain failures stay local so one flaky RPC does not hide the chains
  // that are ready to receive items.
  const {
    data: writeTargets,
    isLoading: writeTargetsLoading,
  } = useKeptQuery({
    queryKey: ['shop721WriteTargets', chainId, projectId, chains, isRevnet],
    meta: PERSIST,
    enabled: (addItemsOpen || itemEdit != null) && !!shop && shop.protocol !== 'defifa',
    staleTime: 30_000,
    retry: false,
    queryFn: async (): Promise<ShopWriteTarget[]> =>
      (
        await resolveLinkedShops(
          chains,
          { chainId, projectId, shop: shop! },
          isRevnet,
        )
      ).map(resolved => ({
        chainId: resolved.chainId,
        projectId: resolved.projectId,
        hook: resolved.shop?.protocol === 'defifa' ? null : resolved.shop?.hook ?? null,
        pricing: resolved.shop?.pricing ?? null,
        error:
          resolved.failure === 'unreadable'
            ? 'Could not read this shop'
            : resolved.failure === 'no-shop'
              ? 'No shop on this chain'
              : undefined,
      })),
  })

  if (isLoading) return <ShopTabSkeleton />

  // A failed refresh keeps the inventory it already has. Checkout reads its own prices.
  if (!shop || (isError && shop.protocol === 'defifa')) {
    return (
      <div className="card p-5">
        <span className="field-label">Shop</span>
        <div className="mt-2">
          {isError ? (
            <ReadFailed retry={refetch} fetching={isFetching}>Couldn&apos;t load the shop.</ReadFailed>
          ) : (
            <p className="text-sm leading-relaxed text-smoke-700">
              No store yet.{isRevnet ? ' The operator can add items for supporters to buy.' : ''}
            </p>
          )}
        </div>
      </div>
    )
  }

  const missingItem = linked && !detailTier && !isError
    ? <p role="status" className="card p-4 text-sm text-smoke-700">This item is no longer available in this shop.</p>
    : null

  if (shop.protocol === 'defifa') {
    return (
      <div className="space-y-4">
        {missingItem}
        <DefifaInventory shop={shop} chainId={chainId} projectId={projectId} onOpen={openItem} />
        {detailTier ? (
          <OverPage><ShopItemShare chainId={chainId} projectId={projectId} hook={shop.hook} tierId={detailTier.id}
            name={detailTier.name ?? `Tier #${detailTier.id}`} price={shopPriceLabel(detailTier, shop.pricing)} onClose={closeItem} /></OverPage>
        ) : null}
        <DefifaOwnedNfts chainId={chainId} projectId={projectId} shop={shop} />
      </div>
    )
  }

  const purchaseStatus = nftPurchaseStatus(authority, shop.hook)
  const cartHere = cartCount > 0 && sameCollection(cartCollection, shop.hook)
  // One collection per cart, and only the one payments mint from now.
  const canAdd = purchaseStatus === 'active' && (cartCount === 0 || cartHere)

  const collectionName = String(collectionMeta?.[0]?.result ?? '').trim()
  const collectionSymbol = String(collectionMeta?.[1]?.result ?? '').trim()

  const addItemsButton = (
    <button
      type="button"
      onClick={() => setAddItemsOpen(true)}
      className="text-sm font-medium text-bluebs-600 underline decoration-bluebs-300 underline-offset-4 hover:text-bluebs-700"
    >
      + Add items
    </button>
  )

  // A revnet operator can't grant shop powers, so managers exist only on owner-run projects.
  const addManagerLink = isRevnet || !access.owner ? null : (
    <button
      type="button"
      onClick={() => setAddManagerOpen(true)}
      title="Let another account add, mint, or reprice items"
      className="text-sm font-medium text-bluebs-600 underline decoration-bluebs-300 underline-offset-4 hover:text-bluebs-700"
    >
      + Add manager
    </button>
  )

  const inventory = (
    <div className="space-y-5">
      {isError ? <ReadFailed retry={refetch} fetching={isFetching}>Couldn&apos;t refresh the shop.</ReadFailed> : null}
      <ShopMediaStatus failed={media.hasFailures} fetching={media.isFetching} retry={media.refetch} />
      {shop.tiers.length === 0 ? null : purchaseStatus === 'unreadable' ? (
        <ReadFailed retry={authority.refetch} fetching={authority.isFetching}>{`Couldn't check whether NFT purchases are available on ${chainName(chainId)}.`}</ReadFailed>
      ) : purchaseStatus === 'inactive' ? (
        <p role="status" className="callout callout-info text-sm">
          NFT purchases are unavailable on {chainName(chainId)}.
        </p>
      ) : purchaseStatus === 'active' && cartCount > 0 && !cartHere ? (
        <p role="status" className="callout callout-info text-sm">
          The items in your cart are no longer sold on {chainName(chainId)}.
        </p>
      ) : null}
      <div className="flex flex-wrap justify-end gap-x-5 gap-y-2">
        {shopRows.own.length > 0 || shopRows.community.length > 0 ? addItemsButton : null}
        {addManagerLink}
      </div>
      {addManagerOpen ? (
        <AddShopManagerModal home={[chainId, projectId]} deployments={deployments} onClose={() => setAddManagerOpen(false)} />
      ) : null}

      {!!address && shop.tiers.length > 0 && (credits ?? 0n) > 0n ? (
        <p className="rounded-lg bg-bluebs-25 px-3.5 py-2.5 text-sm text-bluebs-700">
          You have <span className="font-medium">{formatShopAmount(credits!, shop.pricing)}</span> of shop
          credits, applied automatically to the next item you buy.
        </p>
      ) : null}

      {shopRows.own.length === 0 ? (
        shopRows.community.length === 0 ? (
          <div className="card p-5">
            <div>
              <p className="text-sm leading-relaxed text-smoke-700">
                No items in the shop yet.
              </p>
              <div className="mt-2">{addItemsButton}</div>
            </div>
          </div>
        ) : null
      ) : (
        <>
          {categoryChips.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {[{ id: null as number | null, name: 'All' }, ...categoryChips].map(
                cat => (
                  <button
                    key={cat.id ?? 'all'}
                    type="button"
                    onClick={() => setCategory(cat.id)}
                    aria-pressed={activeCategory === cat.id}
                    className={`min-h-[40px] rounded-lg border px-3.5 text-xs font-medium transition-colors focus-visible:outline-none ${
                      activeCategory === cat.id
                        ? 'border-bluebs-500 bg-bluebs-25 text-bluebs-700 shadow-[0_1px_4px_rgba(39,79,245,0.12)]'
                        : 'border-grey-300 bg-white text-grey-700 hover:border-bluebs-300 hover:text-bluebs-600'
                    }`}
                  >
                    {cat.name}
                  </button>
                ),
              )}
            </div>
          ) : null}

          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
            {visibleTiers.map(tier => (
              <TierCard
                key={tier.id}
                tier={tier}
                media={mediaById?.[tier.id]}
                collection={shop.hook}
                canAdd={canAdd}
                pricing={shop.pricing}
                transfersPaused={
                  shop.transfersPaused && !!tier.flags?.transfersPausable
                }
                href={shopItemHref(chainId, projectId, shop.hook, tier.id)}
              />
            ))}
          </div>
        </>
      )}

      <CommunityShopSection
        chainId={chainId}
        projectId={projectId}
        isRevnet={isRevnet}
        canPost={purchaseStatus === 'active'}
        chains={chains}
        shop={{ hook: shop.hook, pricing: shop.pricing, preventOverspending: !!shop.configFlags?.preventOverspending }}
        tiers={shopRows.community}
        viewer={address}
        renderTier={(tier, index) => (
          <TierCard
            key={tier.id}
            tier={tier}
            media={mediaById?.[tier.id]}
            collection={shop.hook}
            canAdd={canAdd}
            pricing={shop.pricing}
            transfersPaused={shop.transfersPaused && !!tier.flags?.transfersPausable}
            communityRank={index + 1}
            href={shopItemHref(chainId, projectId, shop.hook, tier.id)}
          />
        )}
      />

      <div className="card p-5">
        <span className="field-label">Collection</span>
        <dl className="mt-2 space-y-1.5 text-sm">
          <div className="flex items-baseline justify-between gap-3">
            <dt className="text-smoke-700">Name</dt>
            <dd className="font-medium text-ink">
              {collectionName || 'Not yet named'}
              {collectionSymbol ? (
                <span className="ml-1.5 font-normal text-smoke-700">
                  ({collectionSymbol})
                </span>
              ) : null}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-3">
            <dt className="text-smoke-700">Address</dt>
            <dd>
              <AddressLink
                explorer
                address={shop.hook}
                chainId={chainId}
                className="text-ink"
              />
            </dd>
          </div>
          <div className="flex items-baseline justify-between gap-3">
            <dt className="text-smoke-700">Currency</dt>
            <dd className="font-medium text-ink">{shop.pricing.symbol}</dd>
          </div>
        </dl>
      </div>

      <ShopConfigDetails flags={shop.configFlags} />

      {addItemsOpen && writeTargetsLoading ? (
        <ShopEditorLoading onClose={() => setAddItemsOpen(false)} />
      ) : null}
      {addItemsOpen && !writeTargetsLoading && writeTargets ? (
        <AddShopItemsModal
          targets={writeTargets}
          activePricing={shop.pricing}
          existingCategories={categories}
          isRevnet={isRevnet}
          permitted={accessKnown ? canAddItems : undefined}
          onClose={() => setAddItemsOpen(false)}
        />
      ) : null}

      {detailTier ? (
        <OverPage>
        <TierDetailModal
          isRevnet={isRevnet}
          chainId={chainId}
          projectId={projectId}
          hook={shop.hook}
          canAdd={canAdd}
          issueTokensForSplits={shop.configFlags?.issueTokensForSplits ?? false}
          chains={chains}
          tier={detailTier}
          communityRank={detailTier.category === COMMUNITY_CATEGORY ? shopRows.community.findIndex(tier => tier.id === detailTier.id) + 1 || undefined : undefined}
          media={mediaById?.[detailTier.id]}
          pricing={shop.pricing}
          transfersPaused={
            detailTier.flags?.transfersPausable
              ? shop.transfersPaused
              : false
          }
          transferPauseByStage={
            detailTier.flags?.transfersPausable ? shop.transferPauseByStage : null
          }
          onMint={
            detailTier.flags?.allowOwnerMint && detailTier.remaining > 0
              ? () => {
                  closeItem()
                  setMintTierId(detailTier.id)
                }
              : undefined
          }
          itemModes={itemModes.filter(mode => mode !== 'remove' || !detailTier.flags?.cantBeRemoved || chains.length > 1)}
          onEdit={mode => {
            closeItem()
            setItemEdit({ tierId: detailTier.id, mode })
          }}
          onClose={closeItem}
        />
        </OverPage>
      ) : null}

      {itemEdit && shop ? (
        <OverPage>
        <ShopItemModal
          mode={itemEdit.mode}
          chainId={chainId}
          hook={shop.hook}
          tierId={itemEdit.tierId}
          current={mediaById?.[itemEdit.tierId]}
          discountPercent={shop.tiers.find(tier => tier.id === itemEdit.tierId)?.discountPercent}
          targets={writeTargets ?? null}
          isRevnet={isRevnet}
          onClose={() => setItemEdit(null)}
        />
        </OverPage>
      ) : null}

      {mintTier ? (
        <OverPage>
        <MintShopItemModal
          chainId={chainId}
          projectId={projectId}
          hook={shop.hook}
          tierId={mintTier.id}
          itemName={mediaById?.[mintTier.id]?.name ?? `Item #${mintTier.id}`}
          remaining={mintTier.remaining}
          isRevnet={isRevnet}
          onClose={() => setMintTierId(null)}
        />
        </OverPage>
      ) : null}
    </div>
  )

  return (
    <>
    {missingItem}
    {pairLine ? <p role="alert" className="mb-3 text-xs text-red-700">{pairLine}</p> : null}
    <SubTabs
      hashParent="shop"
      tabs={[
        { label: 'Inventory', content: inventory },
        {
          label: 'Customers',
          content: (
            <ShopCustomers
              chainId={chainId}
              projectId={projectId}
              isRevnet={isRevnet}
              chains={chains}
              primaryShop={shop}
              mediaById={mediaById}
            />
          ),
        },
      ]}
    />
    </>
  )
}

function ShopConfigDetails({
  flags,
}: {
  flags: ShopConfigFlags | null
}) {
  return (
    <details className="card group p-5">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 text-sm font-medium text-ink">
        <span>Shop config</span>
        <span
          aria-hidden="true"
          className="inline-block text-smoke-500 transition-transform group-open:rotate-90"
        >
          ▸
        </span>
      </summary>
      {flags ? (
        <dl className="mt-4 space-y-2 border-t border-smoke-200 pt-4 text-sm">
          {SHOP_CONFIG_ROWS.map(([key, label]) => (
            <div
              key={key}
              className="flex items-baseline justify-between gap-4"
            >
              <dt className="text-smoke-700">{label}</dt>
              <dd className="font-medium text-ink">
                {flags[key] ? 'On' : 'Off'}
              </dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="mt-4 border-t border-smoke-200 pt-4 text-sm text-smoke-700">
          Couldn&apos;t read the current shop config.
        </p>
      )}
    </details>
  )
}

type LinkedShop = {
  chainId: JBChainId
  projectId: number
  shop: Shop
}

type ResolvedLinkedShop = {
  chainId: JBChainId
  projectId: number
  shop: Shop | null
  failure?: 'no-shop' | 'unreadable'
}

/**
 * Resolve the shop on every linked deployment, reusing the already-loaded
 * primary shop for the current chain. Per-chain failures stay local — one
 * flaky RPC never hides the chains that resolved.
 */
async function resolveLinkedShops(
  chains: [number, number][],
  primary: { chainId: JBChainId; projectId: number; shop: Shop },
  isRevnet: boolean,
): Promise<ResolvedLinkedShop[]> {
  return Promise.all(
    chains.map(async ([targetChainId, targetProjectId]) => {
      const targetId = targetChainId as JBChainId
      try {
        if (
          targetId === primary.chainId &&
          targetProjectId === primary.projectId
        ) {
          return {
            chainId: targetId,
            projectId: targetProjectId,
            shop: primary.shop,
          }
        }
        const client = getPublicClient(wagmiConfig, {
          chainId: targetId,
        }) as PublicClient | undefined
        if (!client) throw new Error('RPC unavailable')
        const targetChain = JB_CHAINS[targetId]
        const shop = await readShop(
          client,
          targetId,
          targetProjectId,
          isRevnet,
          targetChain?.nativeTokenSymbol ?? 'ETH',
        )
        return {
          chainId: targetId,
          projectId: targetProjectId,
          shop,
          failure: shop ? undefined : ('no-shop' as const),
        }
      } catch {
        return {
          chainId: targetId,
          projectId: targetProjectId,
          shop: null,
          failure: 'unreadable' as const,
        }
      }
    }),
  )
}

function projectsParam(chains: [number, number][]): string {
  return chains.map(([cid, pid]) => `${cid}:${pid}`).join(',')
}

async function fetchShopRows<T>(
  projects: string,
  owner?: Address,
): Promise<BsShopRows<T>> {
  const params = new URLSearchParams({ projects })
  if (owner) params.set('owner', owner)
  const response = await fetch(`/api/shop-customers?${params.toString()}`, {
    cache: 'no-store',
  })
  if (!response.ok) throw new Error('Could not load shop activity.')
  return response.json() as Promise<BsShopRows<T>>
}

function ShopCustomers({
  chainId,
  projectId,
  isRevnet,
  chains,
  primaryShop,
  mediaById,
}: {
  chainId: JBChainId
  projectId: number
  isRevnet: boolean
  chains: [number, number][]
  primaryShop: Shop
  mediaById: Record<number, TierMedia> | undefined
}) {
  const { openSignIn } = useWallet()
  const { address } = useViewedAccount()
  const [mounted, setMounted] = useState(false)
  const [redeemTargets, setRedeemTargets] = useState<
    RedeemableShopTarget[] | null
  >(null)
  useEffect(() => setMounted(true), [])
  const connected = mounted && !!address

  const projectKey = useMemo(() => projectsParam(chains), [chains])
  const names = useMemo(
    () =>
      Object.fromEntries(
        primaryShop.tiers.map(tier => [
          tier.id,
          mediaById?.[tier.id]?.name ?? `Item #${tier.id}`,
        ]),
      ) as Record<number, string>,
    [mediaById, primaryShop.tiers],
  )
  const images = useMemo(
    () => Object.fromEntries(primaryShop.tiers.map(tier => [tier.id, mediaById?.[tier.id]?.image ?? null])) as Record<number, string | null>,
    [mediaById, primaryShop.tiers],
  )

  const purchases = useKeptQuery({
    queryKey: ['shop-purchases', projectKey],
    meta: PERSIST,
    staleTime: 15_000,
    retry: 1,
    queryFn: () => fetchShopRows<BsShopPurchase>(projectKey),
  })
  const owned = useQuery({
    queryKey: ['shop-owned-items', projectKey, address],
    enabled: connected,
    staleTime: 15_000,
    retry: 1,
    queryFn: () => fetchShopRows<BsOwnedShopItem>(projectKey, address!),
  })

  // Resolve each chain's CURRENT shop and cash-out setting. Historical items
  // still appear in You, but only items from an active cash-out-enabled hook
  // can be offered to the terminal for redemption.
  const linkedShops = useQuery({
    queryKey: [
      'shop-linked-collections',
      projectKey,
      isRevnet,
      primaryShop.hook,
    ],
    enabled: connected && (owned.data?.items.length ?? 0) > 0,
    staleTime: 30_000,
    retry: false,
    queryFn: async (): Promise<LinkedShop[]> =>
      (
        await resolveLinkedShops(
          chains,
          { chainId, projectId, shop: primaryShop },
          isRevnet,
        )
      ).flatMap(resolved =>
        resolved.shop
          ? [
              {
                chainId: resolved.chainId,
                projectId: resolved.projectId,
                shop: resolved.shop,
              },
            ]
          : [],
      ),
  })

  const redeemCandidatesKey = useMemo(() => {
    if (!address || !owned.data || !linkedShops.data) return ''
    return linkedShops.data
      .filter(linked => linked.shop.cashOutEnabled)
      .flatMap(linked =>
        owned.data.items
          .filter(
            item =>
              item.chainId === linked.chainId &&
              item.projectId === linked.projectId &&
              item.hook.toLowerCase() === linked.shop.hook.toLowerCase(),
          )
          .map(item => `${linked.chainId}:${linked.shop.hook}:${item.tokenId}`),
      )
      .sort()
      .join('|')
  }, [address, linkedShops.data, owned.data])

  // Verify current ownership in multicalls before showing the redeem action.
  // RedeemShopItemsModal repeats this immediately before every quote/send.
  const redeemable = useQuery({
    queryKey: ['shop-redeemable-items', address, redeemCandidatesKey],
    enabled: connected && redeemCandidatesKey.length > 0,
    staleTime: 15_000,
    retry: false,
    queryFn: async (): Promise<RedeemableShopTarget[]> => {
      if (!address || !owned.data || !linkedShops.data) return []
      const targets: RedeemableShopTarget[] = []
      for (const linked of linkedShops.data) {
        if (linked.shop.protocol === 'defifa' || !linked.shop.idTarget || !linked.shop.cashOutEnabled) continue
        const candidates = owned.data.items.filter(
          item =>
            item.chainId === linked.chainId &&
            item.projectId === linked.projectId &&
            item.hook.toLowerCase() === linked.shop.hook.toLowerCase(),
        )
        if (!candidates.length) continue
        const client = getPublicClient(wagmiConfig, {
          chainId: linked.chainId,
        }) as PublicClient | undefined
        if (!client) continue
        const owners = await client.multicall({
          allowFailure: true,
          contracts: candidates.map(item => ({
            address: linked.shop.hook,
            abi: jb721TiersHookAbi,
            functionName: 'ownerOf' as const,
            args: [BigInt(item.tokenId)] as const,
          })),
        })
        const ownedItems = candidates
          .filter(
            (_, index) =>
              owners[index]?.status === 'success' &&
              String(owners[index]?.result).toLowerCase() ===
                address.toLowerCase(),
          )
          .map(item => ({ tokenId: item.tokenId, tierId: item.tierId }))
        const items = [
          ...new Map(
            ownedItems.map(item => [item.tokenId, item] as const),
          ).values(),
        ]
        if (items.length) {
          targets.push({
            chainId: linked.chainId,
            projectId: linked.projectId,
            hook: linked.shop.hook,
            idTarget: linked.shop.idTarget,
            isRevnet,
            items,
          })
        }
      }
      return targets
    },
  })

  return (
    <div className="space-y-5">
      <div className="card p-5">
        <span className="field-label">You</span>
        {!connected ? (
          <div className="mt-2">
            <p className="text-sm leading-relaxed text-smoke-700">
              Sign in to see the items you own.
            </p>
            <button
              type="button"
              onClick={openSignIn}
              className="btn-primary mt-3 min-h-[40px] px-4 text-sm"
            >
              Sign in
            </button>
          </div>
        ) : owned.isLoading ? (
          <SkeletonTable rows={4} columns={2} className="mt-4" />
        ) : owned.isError ||
          (owned.data?.items.length === 0 &&
            owned.data.failedChains.length === chains.length) ? (
          <p className="mt-2 text-sm text-smoke-700">
            Couldn&apos;t load your items right now.
          </p>
        ) : owned.data && owned.data.items.length > 0 ? (
          <>
            <OwnedItems items={owned.data.items} total={owned.data.totalCount || owned.data.items.length} capped={owned.data.capped} names={names} images={images} />
            {redeemable.data?.length ? (
              <button
                type="button"
                onClick={() => setRedeemTargets(redeemable.data)}
                className="mt-4 text-sm font-medium text-bluebs-600 underline decoration-bluebs-300 underline-offset-4 hover:text-bluebs-700"
              >
                Redeem items for surplus →
              </button>
            ) : null}
            <PartialShopNotice failedChains={owned.data.failedChains} />
          </>
        ) : (
          <>
            <p className="mt-2 text-sm leading-relaxed text-smoke-700">
              You don&apos;t own any items from this shop yet.
            </p>
            {/* "You own nothing" is the wrong statement to make to someone
                whose only holdings are on the chain that failed. */}
            <PartialShopNotice
              failedChains={owned.data?.failedChains ?? []}
            />
          </>
        )}
      </div>

      <CustomerAllCard
        query={purchases}
        names={names}
        images={images}
        chainCount={chains.length}
        fallbackChainId={chainId}
      />

      {redeemTargets ? (
        <RedeemShopItemsModal
          targets={redeemTargets}
          names={names}
          namesChainId={chainId}
          chainLocalTierIds={primaryShop.tiers.filter(tier => tier.category === COMMUNITY_CATEGORY).map(tier => tier.id)}
          onClose={() => setRedeemTargets(null)}
        />
      ) : null}
    </div>
  )
}

function CustomerAllCard({
  query,
  names,
  images,
  chainCount,
  fallbackChainId,
}: {
  query: UseQueryResult<BsShopRows<BsShopPurchase>, Error>
  names: Record<number, string>
  images: Record<number, string | null>
  chainCount: number
  fallbackChainId: JBChainId
}) {
  if (query.isLoading) {
    return <CustomerCardSkeleton rows={6} />
  }
  if (
    query.isError ||
    (query.data?.items.length === 0 &&
      query.data.failedChains.length === chainCount)
  ) {
    return (
      <div className="card p-5">
        <span className="field-label">All</span>
        <p className="mt-2 text-sm text-smoke-700">
          Couldn&apos;t load customers right now.
        </p>
      </div>
    )
  }
  const data = query.data
  if (!data || data.items.length === 0) {
    return (
      <div className="card p-5">
        <span className="field-label">All</span>
        <p className="mt-2 text-sm text-smoke-700">
          No items have been bought yet.
        </p>
        {/* An absolute "nothing was bought" claim can't be made while some
            chain's purchases are unknown. */}
        <PartialShopNotice failedChains={data?.failedChains ?? []} />
      </div>
    )
  }

  const customers = new Set(data.items.map(purchase => purchase.beneficiary.toLowerCase())).size
  const total = data.totalCount || data.items.length
  const items = soldItems(data.items, names)

  return (
    <div className="card p-5 sm:p-6">
      <span className="field-label">All</span>
      <div className="mt-2 flex items-center gap-x-4">
        <Stat value={customers.toLocaleString('en-US')} label={customers === 1 ? 'customer' : 'customers'} />
        <Stat value={total.toLocaleString('en-US')} label={total === 1 ? 'item sold' : 'items sold'} className="border-l border-smoke-200 pl-4" />
      </div>
      {data.capped ? (
        <p className="mt-2 text-xs text-smoke-500">Counted from the latest {data.items.length} sales.</p>
      ) : null}
      <ul className="mt-5 divide-y divide-smoke-100">
        {items.map(item => (
          <SoldItem key={item.tierId} item={item} image={images[item.tierId]} fallbackChainId={fallbackChainId} />
        ))}
      </ul>
      <PartialShopNotice failedChains={data.failedChains} />
    </div>
  )
}

/** An item's art, square, with its count as a badge when more than one. */
function ItemThumb({ image, name, count, className }: { image: string | null | undefined; name: string; count?: number; className: string }) {
  return (
    <span className={`relative block shrink-0 ${className}`}>
      <span aria-hidden className="flex h-full w-full items-center justify-center overflow-hidden rounded-xl border border-smoke-200 bg-white">
        <NftCheckoutImage image={image} name={name} imageAlt="" className="h-full w-full object-contain" fallback={null} />
      </span>
      {count && count > 1 ? (
        <span className="absolute -right-1.5 -top-1.5 rounded-full bg-ink px-1.5 py-0.5 text-[11px] font-medium leading-none text-white">
          ×{count}
        </span>
      ) : null}
    </span>
  )
}

function OwnedItems({ items, total, capped, names, images }: {
  items: BsOwnedShopItem[]
  total: number
  capped: boolean
  names: Record<number, string>
  images: Record<number, string | null>
}) {
  const kinds = tallyItems(items, names)
  return (
    <>
      <p className="mt-1 text-sm text-smoke-600">
        {total.toLocaleString('en-US')} {total === 1 ? 'item' : 'items'}
        {kinds.length > 1 ? `, ${kinds.length} kinds` : ''}
        {capped ? ` (showing latest ${items.length})` : ''}
      </p>
      <ul className="mt-4 grid grid-cols-3 gap-x-4 gap-y-5 sm:grid-cols-4 lg:grid-cols-5">
        {kinds.map(item => (
          <li key={item.tierId} className="min-w-0">
            <ItemThumb image={images[item.tierId]} name={item.label} count={item.count} className="aspect-square w-full" />
            <p className="mt-2 line-clamp-2 text-xs font-medium leading-snug text-ink">{item.label}</p>
          </li>
        ))}
      </ul>
    </>
  )
}

type SoldItemRow = {
  tierId: number
  label: string
  sold: number
  /** Buyers, most bought first: one address per buyer with how many they bought. */
  buyers: { address: string; chainId: number; count: number }[]
}

/** Sales grouped by item, best sellers first, each with its buyers. */
export function soldItems(purchases: BsShopPurchase[], names: Record<number, string>): SoldItemRow[] {
  const byItem = new Map<number, Map<string, { address: string; chainId: number; count: number }>>()
  for (const purchase of purchases) {
    let buyers = byItem.get(purchase.tierId)
    if (!buyers) byItem.set(purchase.tierId, (buyers = new Map()))
    const key = purchase.beneficiary.toLowerCase()
    const buyer = buyers.get(key)
    if (buyer) buyer.count += 1
    else buyers.set(key, { address: purchase.beneficiary, chainId: purchase.chainId, count: 1 })
  }
  return [...byItem.entries()]
    .map(([tierId, buyers]) => {
      const list = [...buyers.values()].sort((a, b) => b.count - a.count)
      return { tierId, label: itemLabel(names, tierId), sold: list.reduce((sum, buyer) => sum + buyer.count, 0), buyers: list }
    })
    .sort((a, b) => b.sold - a.sold || a.tierId - b.tierId)
}

const BUYERS_SHOWN = 12

function SoldItem({ item, image, fallbackChainId }: { item: SoldItemRow; image: string | null | undefined; fallbackChainId: JBChainId }) {
  const [all, setAll] = useState(false)
  const shown = all ? item.buyers : item.buyers.slice(0, BUYERS_SHOWN)
  return (
    <li className="flex gap-4 py-5 first:pt-0 last:pb-0">
      <ItemThumb image={image} name={item.label} className="size-16 sm:size-20" />
      <div className="min-w-0 flex-1">
        <p className="font-medium text-ink">{item.label}</p>
        <p className="mt-0.5 text-xs text-smoke-500">
          {item.sold.toLocaleString('en-US')} sold
          <span aria-hidden className="mx-2.5 text-smoke-300">|</span>
          {item.buyers.length.toLocaleString('en-US')} {item.buyers.length === 1 ? 'customer' : 'customers'}
        </p>
        <ul className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1.5 text-sm">
          {shown.map(buyer => (
            <li key={buyer.address.toLowerCase()} className="flex items-baseline gap-1">
              <ExplorerAddress address={buyer.address} chainId={buyer.chainId || fallbackChainId} />
              {buyer.count > 1 ? <span className="text-xs text-smoke-500">×{buyer.count}</span> : null}
            </li>
          ))}
          {!all && item.buyers.length > BUYERS_SHOWN ? (
            <li>
              <button type="button" onClick={() => setAll(true)} className="text-sm text-smoke-600 underline underline-offset-2 hover:text-ink">
                +{item.buyers.length - BUYERS_SHOWN} more
              </button>
            </li>
          ) : null}
        </ul>
      </div>
    </li>
  )
}

function PartialShopNotice({ failedChains }: { failedChains: number[] }) {
  if (!failedChains.length) return null
  return (
    <p className="mt-3 text-xs leading-relaxed text-peel-600">
      Couldn&apos;t load {failedChains.map(chainName).join(', ')} — what&apos;s shown
      here leaves that chain out.
    </p>
  )
}

function ExplorerAddress({
  address,
  chainId,
}: {
  address: string
  chainId: number
}) {
  return (
    <AddressLink
      address={address}
      chainId={chainId}
      className="shrink-0 font-medium text-ink"
    />
  )
}

function itemLabel(names: Record<number, string>, tierId: number): string {
  return names[tierId] ?? `Item #${tierId}`
}

function tallyItems<T extends { tierId: number }>(
  rows: T[],
  names: Record<number, string>,
): { tierId: number; count: number; label: string }[] {
  const counts = new Map<number, number>()
  for (const row of rows) {
    counts.set(row.tierId, (counts.get(row.tierId) ?? 0) + 1)
  }
  return [...counts.entries()]
    .map(([tierId, count]) => ({
      tierId,
      count,
      label: itemLabel(names, tierId),
    }))
    .sort((a, b) => b.count - a.count || a.tierId - b.tierId)
}

function ShopEditorLoading({ onClose }: { onClose: () => void }) {
  return (
    <ModalShell title="Add items for sale" onClose={onClose} maxWidth="max-w-lg">
      <FormFieldsSkeleton rows={4} label="Loading shop item editor" />
    </ModalShell>
  )
}

type StoreMediaKind = 'image' | 'video' | 'audio' | 'document' | 'unknown'

function storeMediaKind(mediaType: string | undefined, url: string): StoreMediaKind {
  const mime = mediaType?.toLowerCase() ?? ''
  if (mime.startsWith('image/')) return 'image'
  if (mime.startsWith('video/')) return 'video'
  if (mime.startsWith('audio/')) return 'audio'
  if (mime === 'application/pdf' || mime.startsWith('text/')) return 'document'

  const path = (url.split(/[?#]/, 1)[0] ?? '').toLowerCase()
  if (/\.(png|jpe?g|gif|webp|avif|svg)$/.test(path)) return 'image'
  if (/\.(mp4|webm|mov|m4v|ogv)$/.test(path)) return 'video'
  if (/\.(mp3|wav|ogg|m4a|aac|flac)$/.test(path)) return 'audio'
  if (/\.(pdf|txt|md)$/.test(path)) return 'document'
  return 'unknown'
}

function resolvedStoreMedia(media: TierMedia | undefined) {
  if (!media) return null
  const source = media.animationUrl || media.image || ''
  if (!source) return null
  const kind = storeMediaKind(media.mediaType, source)
  return {
    source,
    poster: media.animationUrl && media.image ? media.image : undefined,
    // An extension-less gateway URL from the image field IS an image
    // (website parity) — never a "Media file" placeholder.
    kind: kind === 'unknown' && !media.animationUrl ? 'image' : kind,
  }
}

function LazyStoreVideo({
  src,
  poster,
  alt,
  detail,
  onError,
}: {
  src: string
  poster?: string
  alt: string
  detail: boolean
  onError: () => void
}) {
  const ref = useRef<HTMLVideoElement>(null)
  const [nearViewport, setNearViewport] = useState(detail)
  const [visible, setVisible] = useState(detail)

  useEffect(() => {
    if (detail) return
    const node = ref.current
    if (!node || !('IntersectionObserver' in window)) {
      setNearViewport(true)
      return
    }
    const loader = new IntersectionObserver(
      entries => {
        if (entries.some(entry => entry.isIntersecting)) setNearViewport(true)
      },
      { rootMargin: '240px 0px' },
    )
    const player = new IntersectionObserver(
      entries => setVisible(entries.some(entry => entry.intersectionRatio >= 0.35)),
      { threshold: [0, 0.35] },
    )
    loader.observe(node)
    player.observe(node)
    return () => {
      loader.disconnect()
      player.disconnect()
    }
  }, [detail])

  useEffect(() => {
    if (detail) return
    const node = ref.current
    if (!node) return
    const reducedMotion = window.matchMedia(
      '(prefers-reduced-motion: reduce)',
    ).matches
    if (visible && nearViewport && !reducedMotion) {
      void node.play().catch(() => undefined)
    } else {
      node.pause()
    }
  }, [detail, nearViewport, visible])

  return (
    <video
      ref={ref}
      src={detail || nearViewport ? src : undefined}
      poster={poster}
      aria-label={alt}
      controls={detail}
      muted={!detail}
      loop={!detail}
      playsInline
      preload={detail ? 'metadata' : 'none'}
      onError={onError}
      className={
        detail
          ? 'max-h-[34rem] w-full rounded-lg object-contain'
          : 'h-full w-full object-contain'
      }
    />
  )
}

function StoreMediaPreview({
  media,
  alt,
  detail = false,
}: {
  media: TierMedia | undefined
  alt: string
  detail?: boolean
}) {
  const resolved = resolvedStoreMedia(media)
  const [failedSource, setFailedSource] = useState<string | null>(null)

  if (!resolved) {
    return (
      media ? (
        <div className="flex h-full w-full items-center justify-center text-xs text-smoke-500">
          No media
        </div>
      ) : (
        <Skeleton className="h-full min-h-32 w-full" role="status" aria-label="Loading item media" />
      )
    )
  }

  if (failedSource === resolved.source) {
    return (
      <div className="flex h-full w-full items-center justify-center">
        <div className="relative z-10 px-2 text-center">
          <ReadFailed retry={() => setFailedSource(null)}>Couldn’t load media.</ReadFailed>
        </div>
      </div>
    )
  }

  if (resolved.kind === 'image') {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={resolved.source}
        alt={alt}
        loading={detail ? 'eager' : 'lazy'}
        decoding="async"
        onError={() => setFailedSource(resolved.source)}
        className={
          detail
            ? 'max-h-[34rem] w-full rounded-lg object-contain'
            : 'h-full w-full object-contain'
        }
      />
    )
  }

  if (resolved.kind === 'video') {
    return (
      <LazyStoreVideo
        src={resolved.source}
        poster={resolved.poster}
        alt={alt}
        detail={detail}
        onError={() => setFailedSource(resolved.source)}
      />
    )
  }

  if (resolved.kind === 'audio' && detail) {
    return (
      <audio
        src={resolved.source}
        controls
        preload="none"
        aria-label={alt}
        className="w-full"
        onError={() => setFailedSource(resolved.source)}
      />
    )
  }

  return (
    <div className="flex h-full w-full flex-col items-center justify-center gap-2 text-sm text-smoke-600">
      <span aria-hidden="true" className="text-3xl">
        {resolved.kind === 'audio' ? '♪' : '↗'}
      </span>
      {detail && /^https:\/\//i.test(resolved.source) ? (
        <a
          href={resolved.source}
          target="_blank"
          rel="noopener noreferrer"
          className="text-bluebs-700 underline underline-offset-4"
        >
          Open media
        </a>
      ) : (
        <span>{resolved.kind === 'audio' ? 'Audio' : 'Media file'}</span>
      )}
    </div>
  )
}

/**
 * The cart-facing view of a tier both the card and the detail modal derive:
 * supply/discount state, the registered cart item, and its live quantity.
 */
function useTierCartItem(tier: ShopTier, media: TierMedia | undefined, collection: Address, canAdd: boolean) {
  const { quantityOf, setQuantity, registerItem, collection: cartCollection } = useShopCart()
  // A tier ID chosen in another collection is not this item.
  const quantity = sameCollection(cartCollection, collection) ? quantityOf(tier.id) : 0
  const unlimited = tier.initial >= TIER_UNLIMITED_SUPPLY
  const soldOut = !unlimited && tier.remaining <= 0
  const cap = unlimited ? 99 : tier.remaining
  const discounted = tier.discountPercent > 0
  const item = useMemo(
    () => ({
      tierId: tier.id,
      name: media?.name ?? `Item #${tier.id}`,
      image: media?.image,
    }),
    [tier.id, media?.name, media?.image],
  )

  useEffect(() => registerItem(item, collection), [item, collection, registerItem])

  return {
    quantity,
    /** Add one, only while this collection is the one payments mint from. */
    add: () => {
      if (canAdd && !soldOut && quantity < cap) setQuantity(tier.id, quantity + 1, item, collection)
    },
    remove: () => {
      if (quantity > 0) setQuantity(tier.id, quantity - 1, item, collection)
    },
    addDisabled: !canAdd || soldOut || quantity >= cap,
    unlimited,
    soldOut,
    discounted,
    item,
  }
}

function TierCard({
  tier,
  media,
  collection,
  canAdd,
  pricing,
  transfersPaused,
  communityRank,
  href,
}: {
  tier: ShopTier
  media: TierMedia | undefined
  /** The collection this item belongs to. */
  collection: Address
  /** Payments mint from this collection now, and the cart holds no other's items. */
  canAdd: boolean
  pricing: Shop['pricing']
  transfersPaused: boolean | null
  communityRank?: number
  href: string
}) {
  const {
    quantity,
    add,
    remove,
    addDisabled,
    unlimited,
    soldOut,
    discounted,
    item,
  } = useTierCartItem(tier, media, collection, canAdd)
  const raised = communityRank != null ? communityItemContribution(tier) : 0n

  return (
    <div
      data-tier-id={tier.id}
      className={`card flex h-full flex-col overflow-hidden transition ${
        quantity > 0 ? '!border-bluebs-500' : ''
      } ${soldOut ? 'opacity-60' : ''}`}
    >
      <div className="relative aspect-square w-full bg-white">
        <a
          href={href}
          onClick={openItem}
          aria-label={`View details for ${item.name}`}
          className="absolute inset-0 z-[1] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-bluebs-500"
        />
        <StoreMediaPreview media={media} alt={item.name} />
        {discounted ? (
          <span className="absolute left-2 top-2 rounded-full bg-ink px-2 py-0.5 text-[11px] font-medium text-bone">
            {discountLabel(tier.discountPercent)}
          </span>
        ) : null}
        {soldOut ? (
          <span className="absolute right-2 top-2 rounded-full bg-white/90 px-2 py-0.5 text-[11px] font-medium text-ink">
            Sold out
          </span>
        ) : null}
        {transfersPaused ? (
          <span className="absolute bottom-2 left-2 rounded-full bg-peel-100 px-2 py-0.5 text-[11px] font-medium text-peel-700">
            Transfers paused
          </span>
        ) : null}
        {quantity > 0 ? (
          <span className="absolute bottom-2 right-2 flex h-7 min-w-7 items-center justify-center rounded-full bg-bluebs-600 px-2 text-xs font-medium text-white shadow-sm">
            {quantity}
          </span>
        ) : null}
      </div>

      <div className="flex-1 bg-split-25 p-3.5">
        {communityRank != null ? (
          <div className="mb-1 flex items-baseline justify-between gap-2 text-[11px] font-medium tabular-nums text-smoke-600">
            <span>#{communityRank}</span>
            {raised > 0n ? <span className="truncate">{formatShopAmount(raised, pricing)} generated</span> : null}
          </div>
        ) : null}
        <a
          href={href}
          onClick={openItem}
          className="block w-full truncate text-left text-sm font-medium text-ink hover:underline"
        >
          {item.name}
        </a>

        {media?.description ? (
          <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-smoke-600">
            {plainText(media.description)}
          </p>
        ) : null}

        <p className="mt-1 text-sm text-ink">
          <span className="font-medium">
            {shopPriceLabel(tier, pricing)}
          </span>
          {discounted ? (
            <span className="ml-1.5 text-xs text-smoke-500 line-through">
              {formatTokenAmount(tier.price, pricing.decimals)}
            </span>
          ) : null}
        </p>

        <div className="mt-2 flex items-center justify-between gap-2">
          <p className="text-xs text-smoke-700">
            {soldOut
              ? 'None left'
              : unlimited
                ? 'Unlimited'
                : `${tier.remaining.toLocaleString('en-US')} left`}
          </p>
          <QuantityStepper
            quantity={quantity}
            itemName={item.name}
            onRemove={remove}
            onAdd={add}
            disabledRemove={quantity <= 0}
            disabledAdd={addDisabled}
          />
        </div>

        {tier.reserveFrequency > 0 ? (
          <p className="mt-1 text-[11px] text-smoke-500">
            1 of every {tier.reserveFrequency} reserved
          </p>
        ) : null}
      </div>
    </div>
  )
}

function TierDetailModal({
  isRevnet,
  chainId,
  projectId,
  hook,
  canAdd,
  issueTokensForSplits,
  chains,
  tier,
  communityRank,
  media,
  pricing,
  transfersPaused,
  transferPauseByStage,
  onMint,
  itemModes,
  onEdit,
  onClose,
}: {
  isRevnet: boolean
  /** The chain the page (and this modal's stepper inventory) is on. */
  chainId: JBChainId
  projectId: number
  hook: Address
  /** Payments mint from this collection now, and the cart holds no other's items. */
  canAdd: boolean
  issueTokensForSplits: boolean
  chains: [number, number][]
  tier: ShopTier
  communityRank?: number
  media: TierMedia | undefined
  pricing: Shop['pricing']
  transfersPaused: boolean | null
  transferPauseByStage: Shop['transferPauseByStage']
  onMint?: () => void
  itemModes: ShopItemMode[]
  onEdit: (mode: ShopItemMode) => void
  onClose: () => void
}) {
  const {
    quantity,
    add,
    remove,
    addDisabled,
    soldOut,
    discounted,
    item,
  } = useTierCartItem(tier, media, hook, canAdd)
  const client = usePublicClient({ chainId })
  const votingConfig = useQuery({
    queryKey: ['shopTierVotingConfig', chainId, hook.toLowerCase(), tier.id],
    enabled: !!client && nftTierVotingUnitsMode(tier) === 'unknown',
    queryFn: async ({ signal }) => {
      const { getShopTierCreationTx } = await import('@/lib/bendystraw')
      const hash = await getShopTierCreationTx(chainId, hook, tier.id, signal)
      if (!hash || !client || signal.aborted) return null
      const receipt = await client.getTransactionReceipt({ hash })
      return nftTierUseVotingUnitsFromReceipt(receipt.logs, hook, tier.id) ?? null
    },
    staleTime: query => typeof query.state.data === 'boolean' ? Infinity : 30_000,
    retry: false,
  })
  const votingMode = nftTierVotingUnitsMode(tier, votingConfig.data ?? undefined)
  const pausedEveryStage =
    isRevnet &&
    !!transferPauseByStage?.length &&
    transferPauseByStage.every(entry => entry.paused)
  const setFlags = tier.flags
    ? flagDescriptions(isRevnet, pausedEveryStage).filter(([flag]) => tier.flags![flag])
    : []

  const [sharing, setSharing] = useState(false)
  const isCommunity = tier.category === COMMUNITY_CATEGORY
  const communityRaised = isCommunity ? communityItemContribution(tier) : 0n
  // Shown once known: an author that cannot be read leaves the row out.
  const author = useQuery({
    queryKey: ['communityItemAuthor', chainId, hook.toLowerCase(), tier.id],
    enabled: !!client && isCommunity,
    queryFn: async ({ signal }) => {
      const { getShopTierCreationTx } = await import('@/lib/bendystraw')
      const hash = await getShopTierCreationTx(chainId, hook, tier.id, signal)
      if (!hash || !client || signal.aborted) return null
      return communityItemAuthor((await client.getTransactionReceipt({ hash })).logs, hook) ?? null
    },
    staleTime: Infinity,
    retry: false,
  }).data
  const communitySold = isCommunity ? communityItemPaidCopies(tier) : 0

  const supply = useKeptQuery({
    queryKey: ['shopTierSupply', chains, isRevnet, tier.id],
    enabled: !isCommunity,
    meta: PERSIST,
    staleTime: 30_000,
    retry: 1,
    queryFn: async () =>
      Promise.all(
        chains.map(async ([targetChainId, targetProjectId]) => {
          const targetId = targetChainId as JBChainId
          const client = getPublicClient(wagmiConfig, {
            chainId: targetId,
          }) as PublicClient | undefined
          if (!client) {
            return { chainId: targetId, state: 'unavailable' as const }
          }
          try {
            const targetShop = await getProjectNftInventory(client, {
              chainId: targetId,
              projectId: BigInt(targetProjectId),
              isRevnet,
              tierLimit: 1,
            })
            const targetTier = targetShop
              ? (
                  await client.readContract({
                    address: targetShop.store,
                    abi: jb721TiersHookStoreAbi,
                    functionName: 'tiersOf',
                    args: [
                      targetShop.hook,
                      [],
                      false,
                      BigInt(tier.id),
                      1n,
                    ],
                  })
                )[0]
              : undefined
            const matchingTier =
              targetTier && Number(targetTier.id) === tier.id
                ? targetTier
                : undefined
            if (!matchingTier) {
              return { chainId: targetId, state: 'missing' as const }
            }
            return {
              chainId: targetId,
              state: 'ready' as const,
              remaining: matchingTier.remainingSupply,
              initial: matchingTier.initialSupply,
            }
          } catch {
            return { chainId: targetId, state: 'unavailable' as const }
          }
        }),
      ),
  })

  if (sharing) return <ShopItemShare chainId={chainId} projectId={projectId} hook={hook} tierId={tier.id}
    name={item.name} price={shopPriceLabel(tier, pricing)} onClose={() => setSharing(false)} />

  return (
    <ModalDialog
      onClose={onClose}
      labelledBy="shop-item-detail-title"
      className="items-start justify-center px-3 py-8 sm:items-center"
    >
      <div className="card relative w-full max-w-4xl overflow-hidden shadow-[0_24px_72px_rgba(19,17,25,0.28)]">
        <ModalCloseButton
          onClick={onClose}
          aria-label="Close item details"
          className="absolute right-3 top-3 z-10 bg-white/90 text-smoke-700 shadow-sm hover:bg-white"
        />

        <div className="grid md:grid-cols-2">
          <div className="flex min-h-64 items-center justify-center bg-white p-5 md:p-6">
            <StoreMediaPreview media={media} alt={item.name} detail />
          </div>

          <div className="bg-split-25 p-5 sm:p-8">
            {isCommunity ? (
              <p className="mb-1.5 pr-10 text-xs font-medium tabular-nums text-smoke-600">
                {communityRank != null ? `#${communityRank} in Community items` : 'Community items'}
              </p>
            ) : null}
            <h2
              id="shop-item-detail-title"
              className="pr-10 font-agrandir text-2xl font-medium text-ink"
            >
              {item.name}
            </h2>
            {isCommunity && communityRaised > 0n ? (
              <div className="mt-3 rounded-lg border border-smoke-200 bg-white px-3.5 py-2.5">
                <p className="text-[11px] font-medium uppercase tracking-wide text-smoke-600">
                  {isRevnet ? 'Generated for revnet' : 'Generated for campaign'}
                </p>
                <p className="mt-0.5 font-agrandir text-lg font-medium tabular-nums text-ink">
                  {/* Every paid copy contributes the same net amount. */}
                  {formatShopAmount(communityRaised / BigInt(Math.max(communitySold, 1)), pricing)}
                  <span className="ml-2 font-sans text-xs font-normal text-smoke-600">from each sale</span>
                </p>
              </div>
            ) : null}
            {media?.description ? (
              <p className="mt-2 text-sm leading-relaxed text-smoke-700">
                {plainText(media.description)}
              </p>
            ) : null}

            <div className="mt-4 flex flex-wrap items-center gap-2">
              <span className="font-agrandir text-xl font-medium text-ink">
                {shopPriceLabel(tier, pricing)}
              </span>
              {discounted ? (
                <>
                  <span className="text-sm text-smoke-500 line-through">
                    {formatShopAmount(tier.price, pricing)}
                  </span>
                  <span className="rounded-full bg-ink px-2 py-0.5 text-[11px] font-medium text-bone">
                    {discountLabel(tier.discountPercent)}
                  </span>
                </>
              ) : null}
            </div>

            <div className="mt-4 flex items-center gap-2">
              <button
                type="button"
                onClick={remove}
                disabled={quantity <= 0}
                aria-label={`Remove one ${item.name}`}
                className="btn-secondary flex h-10 w-10 items-center justify-center !px-0 disabled:opacity-40"
              >
                −
              </button>
              <span className="min-w-8 text-center font-medium tabular-nums text-ink">
                {quantity}
              </span>
              <button
                type="button"
                onClick={add}
                disabled={addDisabled}
                aria-label={`Add one ${item.name}`}
                className="btn-primary flex h-10 min-w-10 items-center justify-center !px-3 disabled:opacity-40"
              >
                +
              </button>
              {soldOut ? <span className="ml-1 text-xs text-smoke-500">Sold out</span> : null}
              <button type="button" onClick={() => setSharing(true)} aria-label="Share" title="Share" className="ml-auto inline-flex min-h-11 min-w-11 items-center justify-center text-bluebs-600 hover:text-bluebs-700"><LinkIcon size={20} /></button>
            </div>

            <div className="mt-6 border-t border-smoke-200 pt-4">
              <p className="field-label">{isCommunity ? 'Supply' : 'Supply by chain'}</p>
              <div className="mt-2 space-y-2">
                {isCommunity ? (
                  <div className="flex items-center justify-between gap-3 text-xs">
                    <span className="inline-flex items-center gap-1.5 text-smoke-700">
                      <ChainIcon chainId={chainId} size={17} />
                      {chainName(chainId)}
                    </span>
                    <span className="tabular-nums text-ink">
                      {tier.initial >= TIER_UNLIMITED_SUPPLY
                        ? 'Unlimited'
                        : `${tier.remaining.toLocaleString('en-US')} / ${tier.initial.toLocaleString('en-US')} left`}
                    </span>
                  </div>
                ) : supply.isLoading ? (
                  <SkeletonTable rows={Math.max(chains.length, 2)} columns={2} />
                ) : (
                  supply.data?.map(row => (
                    <div
                      key={row.chainId}
                      className="flex items-center justify-between gap-3 text-xs"
                    >
                      <span className="inline-flex items-center gap-1.5 text-smoke-700">
                        <ChainIcon chainId={row.chainId} size={17} />
                        {chainName(row.chainId)}
                      </span>
                      <span className="tabular-nums text-ink">
                        {row.state === 'missing'
                          ? 'Not on this chain'
                          : row.state === 'unavailable'
                            ? 'Unavailable'
                            : row.initial >= TIER_UNLIMITED_SUPPLY
                              ? 'Unlimited'
                              : `${row.remaining.toLocaleString('en-US')} / ${row.initial.toLocaleString('en-US')} left`}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>

            <h3 className="field-label mt-5 border-t border-smoke-200 pt-4">Info</h3>
            <dl className="mt-2 space-y-2 text-xs">
              <DetailFact label="Item ID" value={`#${tier.id}`} />
              {author ? (
                <div className="flex items-start justify-between gap-4">
                  <dt className="text-smoke-500">Author</dt>
                  <dd className="min-w-0 text-right"><ExplorerAddress address={author} chainId={chainId} /></dd>
                </div>
              ) : null}
              <DetailFact
                label="Transfers"
                value={
                  // An item without the pausable flag ignores every ruleset pause. Otherwise a revnet's
                  // stages are fixed at launch, so state the whole schedule rather than whichever
                  // stage happens to be running.
                  !tier.flags?.transfersPausable
                    ? 'Always allowed'
                    : (describeTransferSchedule(transferPauseByStage) ??
                      (transfersPaused == null
                        ? 'Current ruleset unavailable'
                        : transfersPaused
                          ? 'Paused now'
                          : 'Allowed now; ruleset-pausable'))
                }
              />
              <DetailFact
                label="Category"
                value={media?.categoryName ?? String(tier.category)}
              />
              {discounted ? (
                <DetailFact
                  label="Current discount"
                  value={discountLabel(tier.discountPercent)}
                />
              ) : null}
              {tier.reserveFrequency > 0 ? (
                <DetailFact
                  label="Reserve mint"
                  value={`1 per ${tier.reserveFrequency} sold`}
                />
              ) : null}
              <DetailFact
                label="Voting units"
                value={votingMode === 'price' ? 'Same as price' : tier.votingUnits.toLocaleString('en-US')}
              />
            </dl>

            {tier.splitPercent > 0 ? (
              <TierSaleRouting
                chainId={chainId}
                projectId={projectId}
                hook={hook}
                tier={tier}
                issueTokensForSplits={issueTokensForSplits}
              />
            ) : null}

            {setFlags.length > 0 ? (
              <div className="mt-5 border-t border-smoke-200 pt-4">
                <p className="field-label">Flags</p>
                <div className="mt-2 space-y-2">
                  {setFlags.map(([flag, label, description]) => (
                    <div key={flag}>
                      <p className="text-xs font-medium text-ink">{label}</p>
                      <p className="text-xs text-smoke-500">{description}</p>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            {onMint || itemModes.length > 0 ? (
              <section className="mt-5 border-t border-smoke-200 pt-4">
                <h3 className="field-label">{isRevnet ? 'Operator actions' : 'Owner actions'}</h3>
                <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2">
                  {onMint ? (
                    <button
                      type="button"
                      onClick={onMint}
                      className="text-sm font-medium text-bluebs-600 underline decoration-bluebs-300 underline-offset-4 hover:text-bluebs-700"
                    >
                      Mint to a beneficiary without payment →
                    </button>
                  ) : null}
                  {itemModes.map(mode => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => onEdit(mode)}
                      className="text-xs font-medium text-smoke-600 underline decoration-smoke-300 underline-offset-4 hover:text-ink"
                    >
                      {ITEM_MODE_LABELS[mode]}
                    </button>
                  ))}
                </div>
              </section>
            ) : null}
          </div>
        </div>
      </div>
    </ModalDialog>
  )
}

/**
 * Each split recipient's cut of a whole tier sale, in hundredths of a percent,
 * and what is left for the project: everything outside the tier's split share
 * plus whatever the split group leaves unclaimed (JB721TiersHookLib routes
 * that leftover to the project's balance).
 */
export function tierSaleShares<T extends { percent: number | bigint }>(
  splitPercent: number,
  splits: readonly T[],
) {
  const total = BigInt(SPLITS_TOTAL_PERCENT)
  const share = BigInt(splitPercent)
  const rows = splits.map(split => ({
    split,
    bps: (share * BigInt(split.percent)) / ((total * total) / 10_000n),
  }))
  const treasuryBps = 10_000n - rows.reduce((sum, row) => sum + row.bps, 0n)
  return { rows, treasuryBps }
}

function formatBps(bps: bigint) {
  return `${(Number(bps) / 100).toLocaleString('en-US', { maximumFractionDigits: 2 })}%`
}

/**
 * Where each sale of this tier goes. The tier's split share is paid out to
 * its split group (`groupId = hook | tierId << 160`, ruleset 0); whatever the
 * group leaves unclaimed, and everything outside the share, lands in the
 * project's balance.
 */
function TierSaleRouting({
  chainId,
  projectId,
  hook,
  tier,
  issueTokensForSplits,
}: {
  chainId: JBChainId
  projectId: number
  hook: Address
  tier: ShopTier
  issueTokensForSplits: boolean
}) {
  const splits = useReadContract({
    chainId,
    address: jbV6ContractAddress[JBCoreContracts.JBSplits][chainId] as Address,
    abi: jbSplitsAbi,
    functionName: 'splitsOf',
    args: [BigInt(projectId), 0n, BigInt(hook) | (BigInt(tier.id) << 160n)],
    query: { staleTime: 60_000 },
  })
  const { rows, treasuryBps } = tierSaleShares(tier.splitPercent, splits.data ?? [])

  return (
    <div className="mt-5 border-t border-smoke-200 pt-4">
      <p className="field-label">Where each sale goes</p>
      {splits.isPending ? (
        <Skeleton className="mt-2 h-8 w-full" />
      ) : splits.isError ? (
        <p className="mt-2 text-xs text-smoke-500">
          {formatBps(BigInt(tier.splitPercent) / 100_000n)} of each sale is split with
          recipients that could not be read; the rest goes to the project.
        </p>
      ) : (
        <dl className="mt-2 space-y-1.5 text-xs">
          {rows.map(({ split, bps }, index) => {
            const toHook = split.hook.toLowerCase() !== zeroAddress
            return (
              <div key={index} className="flex items-start justify-between gap-4">
                <dt className="min-w-0 text-ink">
                  {!toHook && split.projectId === 0n && BigInt(split.beneficiary) === 0n ? (
                    // A sale split with no recipient pays nobody: the hook leaves it in the project.
                    'No recipient, stays with the project'
                  ) : (
                    <SplitRecipient split={split} chainId={chainId} />
                  )}
                </dt>
                <dd className="tabular-nums text-ink">{formatBps(bps)}</dd>
              </div>
            )
          })}
          <div className="flex items-start justify-between gap-4">
            <dt className="text-smoke-500">This project</dt>
            <dd className="tabular-nums text-ink">{formatBps(treasuryBps)}</dd>
          </div>
        </dl>
      )}
      {!issueTokensForSplits ? (
        <p className="mt-2 text-xs text-smoke-500">
          Tokens are issued on the {formatBps(10_000n - BigInt(tier.splitPercent) / 100_000n)}{' '}
          the project keeps, not the full price.
        </p>
      ) : null}
    </div>
  )
}

function DetailFact({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <dt className="text-smoke-500">{label}</dt>
      <dd className="text-right text-ink">{value}</dd>
    </div>
  )
}

/** Strip markup/entities from resolver descriptions. Client-only: it's only
 *  reached once tier media resolves in the browser, so DOMParser is safe. */
function plainText(value: string): string {
  return (
    new DOMParser().parseFromString(
      value.replace(/<br\s*\/?>/gi, '\n'),
      'text/html',
    ).body.textContent ?? ''
  ).trim()
}

type ShopAccess = { modes: ShopItemMode[]; owner: boolean }
const NO_ACCESS: ShopAccess = { modes: [], owner: false }
const ITEM_MODE_LABELS: Record<ShopItemMode, string> = { details: 'Edit details', media: 'Replace media', discount: 'Set discount', remove: 'Remove item' }

/** Shopper-facing "X% off" — the stored value is out of the SDK's denominator. */
function discountLabel(discountPercent: number): string {
  const pct = (discountPercent * 100) / Number(DISCOUNT_DENOMINATOR)
  return `${Number.isInteger(pct) ? pct : pct.toFixed(1)}% off`
}
