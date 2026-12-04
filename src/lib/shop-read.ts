import {
  JBCoreContracts,
  JBOmnichainDeployerContracts,
  NATIVE_TOKEN,
  bytes32ToCidV0,
  jb721TiersHookStoreAbi,
  jbV6ContractAddress,
  jbOmnichainDeployerAbi,
  type JBChainId,
} from '@bananapus/nana-sdk-core'
import {
  BASE_CURRENCY_ETH,
  BASE_CURRENCY_USD,
  buildPayTx,
  decode721RulesetMetadata,
  effectiveTierPrice,
  getAccountingContexts,
  getAllRulesets,
  getCurrentRuleset,
  getProjectNftInventory,
  prepareUserPay,
  resolvePaymentTerminal,
} from '@bananapus/nana-sdk-core/v6'
import { zeroAddress, type Address, type PublicClient } from 'viem'
import type { Shop, ShopTier, TierMedia, ShopMediaResult } from '@/hooks/useShop721'
import { readActiveNftHook, sameCollection } from '@/lib/nft-checkout-authority'
import { contractReverted } from '@/lib/errors'
import { appIpfsUrl } from '@/lib/format'
import { readAllActiveTiers, readTierPage } from '@/lib/shop-tiers'
import {
  parseTierMetadataJson,
  pickTierMetadata,
  tierMediaAssetUrl,
  tierMediaImageUrl,
} from '@/lib/tier-metadata'
import { shopPriceReader } from '@/lib/shop-pricing'
import { MAX_SUGGESTED_ITEMS, publicShopStock, shopPaymentAmount } from '@/lib/shop-cart-total'
import { tokenSymbol } from '@/lib/token-symbol'
import { fetchMetadataJson } from '@/lib/metadata-json'

/** The project's 721 shop reads, loaded on demand by the useShop721 hooks and the Shop tab. */

const ZERO_BYTES32 = `0x${'0'.repeat(64)}`


async function resolveLegacyTierUris(
  client: PublicClient,
  store: Address,
  hook: Address,
  tiers: Awaited<ReturnType<typeof readTierPage>>,
) {
  const legacy = tiers.filter(
    tier => tier.encodedIpfsUri.toLowerCase() === ZERO_BYTES32,
  )
  const resolved = new Map<number, string>()
  for (let offset = 0; offset < legacy.length; offset += 10) {
    const batch = await Promise.all(
      legacy.slice(offset, offset + 10).map(async tier => {
        const row = (
          await client.readContract({
            address: store,
            abi: jb721TiersHookStoreAbi,
            functionName: 'tiersOf',
            args: [hook, [], true, BigInt(tier.id), 1n],
          })
        )[0]
        return [tier.id, row?.resolvedUri ?? ''] as const
      }),
    )
    for (const entry of batch) resolved.set(...entry)
  }
  return resolved
}


/**
 * Resolve the project's shop: hook, store, pricing context, and tiers.
 * Returns null when the project authoritatively has no 721 shop; throws on
 * RPC failure so the UI shows an error instead of a false "no store".
 */
export async function readShop(
  client: PublicClient,
  chainId: JBChainId,
  projectId: number,
  isRevnet: boolean,
  nativeSymbol: string,
): Promise<Shop | null> {
  const [identity, current, allRulesets] = await Promise.all([
    getProjectNftInventory(client, {
      chainId,
      projectId: BigInt(projectId),
      isRevnet,
      tierLimit: 100,
    }),
    getCurrentRuleset(client, {
      chainId,
      projectId: BigInt(projectId),
    }).catch(() => null),
    // Only a revnet's schedule is settled: its stages are queued at deployFor and no
    // revnet actor holds QUEUE_RULESETS. A plain project can still queue a ruleset that
    // changes the answer, so there it stays a statement about the current stage.
    isRevnet
      ? getAllRulesets(client, {
          chainId,
          projectId: BigInt(projectId),
          size: 50n,
        }).catch(() => null)
      : Promise.resolve(null),
  ])
  if (!identity) return null
  const resolved = identity
  if (resolved.protocol === 'defifa') {
    const tiers = [...resolved.tiers]
    const seen = new Set(tiers.map(tier => tier.id))
    const cursors = new Set<bigint>()
    let cursor = resolved.nextStartingId
    while (cursor !== null) {
      if (cursors.has(cursor) || cursors.size >= 100) {
        throw new Error('The Defifa inventory returned an invalid inventory cursor.')
      }
      cursors.add(cursor)
      const page = await getProjectNftInventory(client, {
        chainId, projectId: BigInt(projectId), isRevnet,
        blockNumber: resolved.blockNumber, startingId: cursor, tierLimit: 100,
      })
      if (!page || page.protocol !== 'defifa' || page.hook !== resolved.hook) {
        throw new Error('The Defifa inventory changed while loading.')
      }
      for (const tier of page.tiers) {
        if (seen.has(tier.id)) throw new Error('The Defifa inventory repeated a tier while loading.')
        seen.add(tier.id)
        tiers.push(tier)
      }
      cursor = page.nextStartingId
    }
    return {
      protocol: 'defifa', capabilities: resolved.capabilities,
      store: resolved.store, inventoryBlockNumber: resolved.blockNumber,
      hook: resolved.hook, phase: resolved.phase,
      cashOutEnabled: false, transfersPaused: null,
      transferPauseByStage: null, configFlags: null,
      pricing: {
        currency: resolved.pricing.currency, decimals: resolved.pricing.decimals,
        symbol: await tokenSymbol(client, resolved.pricing.token, { chainId }),
      },
      tiers: tiers.map(tier => ({
        id: tier.id, name: tier.name, currentSupply: tier.currentSupply,
        price: tier.price, remaining: tier.remainingSupply, initial: tier.initialSupply,
        category: tier.category, discountPercent: tier.discountPercent,
        reserveFrequency: tier.reserveFrequency, votingUnits: tier.votingUnits,
        splitPercent: 0, encodedIpfsUri: tier.encodedIpfsUri,
        resolvedUri: '',
      })),
    }
  }
  const rawTiers = await readAllActiveTiers(
    client,
    resolved.store,
    resolved.hook,
  )
  const resolvedUriById = await resolveLegacyTierUris(
    client,
    resolved.store,
    resolved.hook,
    rawTiers,
  )

  const idTarget = resolved.metadataIdTarget
  if (!idTarget || idTarget === zeroAddress) {
    throw new Error('The shop metadata target is invalid.')
  }

  const { currency, decimals } = resolved.pricing

  let cashOutEnabled = false
  if (!isRevnet && current) {
    const dataHook = current.metadata.dataHook
    const omni = jbV6ContractAddress[
      JBOmnichainDeployerContracts.JBOmnichainDeployer
    ]?.[chainId] as Address | undefined
    if (
      omni &&
      dataHook &&
      dataHook.toLowerCase() === omni.toLowerCase()
    ) {
      // The ruleset flag only says to consult the omnichain deployer. Its
      // per-ruleset 721 config authoritatively decides whether cash outs are
      // forwarded to this collection.
      const configured = await client
        .readContract({
          address: omni,
          abi: jbOmnichainDeployerAbi,
          functionName: 'tiered721HookOf',
          args: [BigInt(projectId), BigInt(current.ruleset.id)],
        })
        .catch(() => null)
      cashOutEnabled = !!(
        configured &&
        configured[0].toLowerCase() === resolved.hook.toLowerCase() &&
        configured[1]
      )
    } else {
      // A direct custom-project data hook uses the ruleset flag itself.
      cashOutEnabled = !!(
        dataHook &&
        dataHook.toLowerCase() === resolved.hook.toLowerCase() &&
        current.metadata.useDataHookForCashOut
      )
    }
  }

  let symbol: string
  if (currency === BASE_CURRENCY_ETH) {
    symbol = nativeSymbol
  } else if (currency === BASE_CURRENCY_USD) {
    symbol = 'USD'
  } else {
    // Token-keyed currency (uint32(uint160(token))): match the project's
    // accounting contexts to find the token, then read its symbol.
    symbol = `currency #${currency}`
    const contexts = await getAccountingContexts(client, {
      chainId,
      projectId: BigInt(projectId),
    }).catch(() => [])
    const match = contexts.find(ctx => ctx.currency === currency)
    if (match) {
      symbol = await tokenSymbol(client, match.token, { chainId })
    }
  }

  // Tier and collection-wide flags come from the store directly —
  // getProject721Shop's tier shape doesn't carry them. These are display-only,
  // so failed reads leave their corresponding detail sections unavailable.
  const configFlags = await client
    .readContract({
        address: resolved.store,
        abi: jb721TiersHookStoreAbi,
        functionName: 'flagsOf',
        args: [resolved.hook],
      })
      .then(flags => ({ ...flags }))
    .catch(() => null)

  // Display-only. A failed read asks each tier instead, where a failure stays retryable.
  const hasTokenUriResolver = await client
    .readContract({
      address: resolved.store,
      abi: jb721TiersHookStoreAbi,
      functionName: 'tokenUriResolverOf',
      args: [resolved.hook],
    })
    .then(resolver => resolver !== zeroAddress)
    .catch(() => true)

  // Only a reserve tier close to selling out can need its minted-reserve counter for a suggested cart.
  const needsReserveCount = rawTiers.filter(tier => tier.reserveFrequency > 0 && tier.initialSupply > tier.remainingSupply &&
    publicShopStock(tier.initialSupply, tier.remainingSupply, tier.reserveFrequency) < Math.min(tier.remainingSupply, MAX_SUGGESTED_ITEMS))
  const counts = needsReserveCount.length ? await client.multicall({
    contracts: needsReserveCount.map(tier => ({
      address: resolved.store, abi: jb721TiersHookStoreAbi, functionName: 'numberOfReservesMintedFor' as const,
      args: [resolved.hook, BigInt(tier.id)] as const,
    })),
  }).catch(() => []) : []
  const reserveCounts = new Map(needsReserveCount.map((tier, index) => [tier.id, Number(counts[index]?.result ?? 0n)]))

  const tiers: ShopTier[] = rawTiers.map(tier => ({
    id: tier.id,
    price: tier.price,
    remaining: tier.remainingSupply,
    reservesMinted: reserveCounts.get(tier.id),
    initial: tier.initialSupply,
    category: tier.category,
    discountPercent: tier.discountPercent,
    reserveFrequency: tier.reserveFrequency,
    votingUnits: tier.votingUnits,
    splitPercent: Number(tier.splitPercent),
    encodedIpfsUri: tier.encodedIpfsUri,
    resolvedUri: resolvedUriById.get(tier.id) ?? '',
    flags: { ...tier.flags },
  }))

  return {
    protocol: resolved.protocol,
    capabilities: resolved.capabilities,
    hook: resolved.hook,
    store: resolved.store,
    hasTokenUriResolver,
    idTarget,
    cashOutEnabled,
    transfersPaused: current
      ? decode721RulesetMetadata(Number(current.metadata.metadata ?? 0))
          .pauseTransfers
      : null,
    transferPauseByStage: allRulesets?.length
      ? [...allRulesets]
          // Oldest first, numbered the way the Rulesets tab numbers stages.
          .sort((left, right) => left.ruleset.start - right.ruleset.start)
          .map((entry, index) => ({
            stage: index + 1,
            paused: decode721RulesetMetadata(Number(entry.metadata.metadata ?? 0))
              .pauseTransfers,
          }))
      : null,
    pricing: { currency, decimals, symbol },
    tiers,
    configFlags,
  }
}

export type SelectedNft = { id: number; quantity: number; uri: string }

/** Suggest a linked chain only for an identifiable copy of this cart and a purchase the payer
 * could make there. A shared image, tier number or token symbol is insufficient. When direct
 * same-currency payment cannot be simulated, the ordinary chain selector still lets them browse. */
export async function sellsEveryItem(
  client: PublicClient,
  deployment: { chainId: JBChainId; projectId: number; isRevnet: boolean },
  collection: Address,
  items: readonly SelectedNft[],
  account: Address,
): Promise<boolean> {
  if (!items.length || items.some(item => !item.uri || item.uri.toLowerCase() === ZERO_BYTES32)) return false
  const { chainId } = deployment
  const projectId = BigInt(deployment.projectId)
  const [active, shop] = await Promise.all([
    readActiveNftHook(client, deployment),
    getProjectNftInventory(client, { ...deployment, projectId, tierLimit: 1 }),
  ])
  if (!sameCollection(active, collection) || shop?.protocol !== 'jb721' || !sameCollection(shop.hook, collection)) return false
  const tiers = await Promise.all(items.map(item => readTierPage(client, shop.store, shop.hook, BigInt(item.id), false, { size: 1n })))
  let subtotal = 0n
  const tierIds: bigint[] = []
  for (const [index, item] of items.entries()) {
    const tier = tiers[index][0]
    if (!tier || tier.id !== item.id || tier.encodedIpfsUri.toLowerCase() !== item.uri.toLowerCase() || tier.remainingSupply < item.quantity) return false
    subtotal += effectiveTierPrice(tier.price, tier.discountPercent) * BigInt(item.quantity)
    for (let copy = 0; copy < item.quantity; copy++) tierIds.push(BigInt(item.id))
  }
  const contexts = await getAccountingContexts(client, { chainId, projectId })
  const context = contexts.find(ctx => ctx.currency === shop.pricing.currency ||
    (shop.pricing.currency === BASE_CURRENCY_ETH && ctx.token.toLowerCase() === NATIVE_TOKEN.toLowerCase()))
  if (!context) return false
  const { address: terminal } = await resolvePaymentTerminal(client, { chainId, projectId, token: context.token })
  if (terminal.toLowerCase() !== jbV6ContractAddress[JBCoreContracts.JBMultiTerminal][chainId]?.toLowerCase()) return false
  const priceFor = shopPriceReader(client, shop.hook, projectId, shop.pricing.currency)
  const pricePerUnit = await priceFor(context)
  if (pricePerUnit === 0n) return false
  const amount = shopPaymentAmount(subtotal, pricePerUnit, shop.pricing.decimals)
  const args = { chainId, projectId, terminal, token: context.token, amount, beneficiary: account }
  const prepared = await prepareUserPay(client, { ...args, tiers: { metadataIdTarget: shop.metadataIdTarget, tierIdsToMint: tierIds } })
  const request = buildPayTx({ ...args, metadata: prepared.metadata, minReturnedTokens: prepared.minReturnedTokens })
  // Reverts also cover reserved supply, paused payments, wallet balance/allowance and token behavior.
  await client.simulateContract({ ...request, account })
  return true
}

/** Valid absent/empty metadata is {}, while transport and parse failures remain retryable. */
export async function resolveTierMedia(
  tier: ShopTier,
  readResolvedUri?: () => Promise<string>,
): Promise<TierMedia> {
  const pick = (json: Record<string, unknown>): TierMedia => {
    const meta = pickTierMetadata(json)
    return {
      name: tier.name ?? meta.name,
      description: meta.description,
      image: tierMediaImageUrl(meta.image),
      animationUrl: tierMediaAssetUrl(meta.animationUrl),
      mediaType: meta.mediaType,
      categoryName: meta.categoryName,
    }
  }

  if (tier.name !== undefined && !tier.resolvedUri) return { name: tier.name }
  const resolved = tier.resolvedUri
    ? parseTierMetadataJson(tier.resolvedUri)
    : null
  if (resolved) return pick(resolved)

  // A digest can address bare artwork with no name, so the shop's resolver answers first. Only a
  // revert means it has nothing for this tier; a failed read stays retryable.
  if (readResolvedUri) {
    const uri = await readResolvedUri().catch((error: unknown) => {
      if (contractReverted(error)) return ''
      throw error
    })
    const read = uri ? parseTierMetadataJson(uri) : null
    if (read && Object.keys(read).length > 0) return pick(read)
  }

  const cid = bytes32ToCidV0(tier.encodedIpfsUri)
  const url = cid ? appIpfsUrl(`ipfs://${cid}`) : null
  if (!url) return {}
  const json = await fetchMetadataJson(url, { signal: AbortSignal.timeout(8_000) })
  if (!json || typeof json !== 'object' || Array.isArray(json)) {
    throw new Error('The item metadata is not a JSON object.')
  }
  return pick(json as Record<string, unknown>)
}

/** Cosmetic native resolver read: one exact tier, independent of action preparation. */
async function resolveNativeTierMedia(client: PublicClient, shop: Shop, tier: ShopTier): Promise<TierMedia> {
  if (shop.protocol !== 'defifa' || !shop.store) return { name: tier.name }
  const rows = await readTierPage(client, shop.store, shop.hook, BigInt(tier.id), true, { size: 1n, blockNumber: shop.inventoryBlockNumber })
  const row = rows[0]
  if (rows.length !== 1 || Number(row.id) !== tier.id) throw new Error('Item artwork could not be verified. Try again.')
  return resolveTierMedia({ ...tier, resolvedUri: row.resolvedUri })
}

async function loadShopMedia(
  tiers: ShopTier[],
  resolve: (tier: ShopTier) => Promise<TierMedia>,
  previous: Record<number, TierMedia> = {},
  concurrency = tiers.length || 1,
): Promise<ShopMediaResult> {
  const media: Record<number, TierMedia> = {}
  const failedTierIds: number[] = []
  for (let offset = 0; offset < tiers.length; offset += concurrency) {
    await Promise.all(tiers.slice(offset, offset + concurrency).map(async tier => {
      if (Object.hasOwn(previous, tier.id)) { media[tier.id] = previous[tier.id]; return }
      try { media[tier.id] = await resolve(tier) }
      catch { failedTierIds.push(tier.id) }
    }))
  }
  return { media, failedTierIds: failedTierIds.sort((a, b) => a - b) }
}

/** With a resolver source, ten tiers at a time: one call asking for many resolved URIs can revert. */
export function resolveShopMedia(
  tiers: ShopTier[],
  previous?: Record<number, TierMedia>,
  resolver?: { client: PublicClient; store: Address; hook: Address },
) {
  if (!resolver) return loadShopMedia(tiers, tier => resolveTierMedia(tier), previous)
  const { client, store, hook } = resolver
  return loadShopMedia(tiers, tier => resolveTierMedia(tier, async () => {
    const [row] = await readTierPage(client, store, hook, BigInt(tier.id), true, { size: 1n })
    return row?.id === tier.id ? row.resolvedUri : ''
  }), previous, 10)
}

/** The query owner admits a small preview page; at most two URI reads run together. */
export function resolveNativeShopMedia(client: PublicClient | undefined, shop: Shop, tiers: ShopTier[], previous?: Record<number, TierMedia>) {
  return loadShopMedia(tiers, tier => {
    if (tier.resolvedUri) return resolveTierMedia(tier)
    if (!client || !shop.store) throw new Error('Item artwork could not be loaded. Try again.')
    return resolveNativeTierMedia(client, shop, tier)
  }, previous, 2)
}
