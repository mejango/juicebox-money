import { JB_CHAINS, NATIVE_TOKEN, type JBChainId } from '@bananapus/nana-sdk-core'
import { BASE_CURRENCY_ETH, BASE_CURRENCY_USD, effectiveTierPrice } from '@bananapus/nana-sdk-core/v6'
import type { ReviewContextRow } from '@bananapus/nana-sdk-core/review'
import { formatUnits, type Address } from 'viem'
import { PERMANENTLY_DISABLED_AUTHORITY } from '@/lib/draft'
import { cashOutTaxValue, formatDateTime } from '@/lib/format'
import {
  autoIssuanceMintChain,
  CASH_OUTS_OFF,
  DEADLINE_LABELS,
  FOREVER_SECONDS,
  launchAccounting,
  launchAcceptsAnyToken,
  launchScheduleDescription,
  lpSplitHookOn,
  payoutLimitFor,
  payoutSplitsFor,
  projectStageCashOutTaxRate,
  resolveStages,
  surplusAllowanceFor,
  type LaunchPlan,
  type SplitConfig,
  type StageRules,
} from '@/lib/launch'
import { CALLER_LABEL, isCallerSplit } from '@/lib/splits-types'
import { isStickyHook, stickyRecipientLabel } from '@/lib/sticky'
import { isCanonicalUsdc } from '@/lib/token-symbol'
import { chainName } from '@/lib/urn'

/**
 * The launch as each chain encodes it, read from the compiled per-chain plan the encoder
 * takes (`buildLaunchRequest`), never from the form. Chain overrides, an imported draft and
 * the "Afterwards" stage all arrive here already resolved, so what is listed is what is signed.
 * Amounts are exact, addresses whole.
 */

type LaunchReviewGroup ={ title: string; lines: string[] }
export type LaunchReviewSection = { chainIds: number[]; groups: LaunchReviewGroup[] }

export type LaunchReviewNames = {
  /** Names for `plan.store.items`, in that order. */
  items?: readonly string[]
  /** The custom accounting token's symbol. */
  customSymbol?: string
  /** The owner is a Safe this launch creates, whose address is not set until it starts. */
  ownerPending?: string
}

const SPLITS_TOTAL = 1_000_000_000
const ZERO = /^0x0{40}$/i

/** A fraction out of 10^`exponent` as an exact percent: no rounding, so 12.5% never reads as 13%. */
function pct(value: number | bigint, exponent: number): string {
  return `${formatUnits(BigInt(value) * 100n, exponent)}%`
}

function seconds(value: number): string {
  if (value % 86_400 === 0) return `${value / 86_400} day${value === 86_400 ? '' : 's'}`
  if (value % 3_600 === 0) return `${value / 3_600} hour${value === 3_600 ? '' : 's'}`
  return `${value} seconds`
}

/** Where one split sends its share on `chainId`. `shop` splits have no caller to pay. */
function splitDestination(split: SplitConfig, chainId: number, shop = false): string {
  const lock = split.lockedUntil > 0 ? `, locked until ${formatDateTime(split.lockedUntil)}` : ''
  if (isStickyHook(split.hook, chainId)) {
    return `${stickyRecipientLabel(split, split.beneficiary)}${lock}`
  }
  if (!ZERO.test(split.hook)) {
    const riders = [
      ...(split.projectId > 0n ? [`project #${split.projectId}`] : []),
      ...(ZERO.test(split.beneficiary) ? [] : [`recipient ${split.beneficiary}`]),
    ]
    const market = lpSplitHookOn(chainId)?.toLowerCase() === split.hook.toLowerCase()
    return `${market ? 'Market maker hook' : 'Hook'} ${split.hook}${riders.length ? ` with ${riders.join(' and ')}` : ''}${lock}`
  }
  if (split.projectId > 0n) {
    const how = split.preferAddToBalance
      ? 'added to its balance, no tokens issued'
      : `paid, its tokens to ${ZERO.test(split.beneficiary) ? (shop ? 'nobody named' : 'the distribution caller') : split.beneficiary}`
    return `Project #${split.projectId} (${how})${lock}`
  }
  if (isCallerSplit(split)) return `${shop ? 'No recipient, stays with the project' : CALLER_LABEL}${lock}`
  return `${split.beneficiary}${lock}`
}

function tokenOf(token: Address, chainId: number, names: LaunchReviewNames) {
  if (token.toLowerCase() === NATIVE_TOKEN.toLowerCase()) return { symbol: 'ETH', label: 'ETH' }
  // The chain's own USDC, by address: its address differs by chain, its name does not.
  if (isCanonicalUsdc(token, chainId)) return { symbol: 'USDC', label: 'USDC' }
  const symbol = names.customSymbol || 'tokens'
  return { symbol, label: `${symbol} ${token}` }
}

function splitLines(
  splits: readonly SplitConfig[],
  chainId: number,
  share: (percent: number) => string,
  remainder: string | null,
  shop = false,
): string[] {
  const allocated = splits.reduce((sum, split) => sum + split.percent, 0)
  return [
    ...splits.map(split => `${share(split.percent)} to ${splitDestination(split, chainId, shop)}`),
    ...(remainder && allocated < SPLITS_TOTAL ? [`${share(SPLITS_TOTAL - allocated)} to ${remainder}`] : []),
  ]
}

function stageLines(
  plan: LaunchPlan,
  stage: StageRules,
  index: number,
  chainId: JBChainId,
  names: LaunchReviewNames,
  owner: string,
): string[] {
  const revnet = plan.flavor === 'revnet'
  const { contexts, baseCurrency } = launchAccounting(plan.accounting, plan.issuanceBase, chainId)
  const base =
    baseCurrency === BASE_CURRENCY_ETH ? 'ETH' : baseCurrency === BASE_CURRENCY_USD ? 'USD' : names.customSymbol || 'token'
  const hasOwner = plan.owner?.toLowerCase() !== PERMANENTLY_DISABLED_AUTHORITY
  const lines: string[] = []

  lines.push(
    stage.mustStartAtOrAfter > 0
      ? `Starts at or after ${formatDateTime(stage.mustStartAtOrAfter)}`
      : index === 0
        ? 'Starts when the launch is mined'
        : 'Starts when the previous one ends',
  )
  if (!revnet) {
    lines.push(
      stage.duration === 0
        ? 'No set length: lasts until the next one starts'
        : stage.duration === FOREVER_SECONDS
          ? 'Lasts forever'
          : `Lasts ${seconds(stage.duration)}, then repeats or moves on`,
    )
  }

  const cut =
    stage.weightCutPercent > 0
      ? `, cut ${pct(stage.weightCutPercent, 9)} every ${revnet ? seconds(stage.issuanceCutFrequency) : 'cycle'}`
      : ''
  lines.push(
    stage.weight === 1n && index > 0
      ? `Issuance carries over from the previous one${cut}`
      : stage.weight === 0n
        ? 'No tokens issued for payments'
        : `Issues ${formatUnits(stage.weight, 18)} tokens per ${base}${cut}`,
  )
  if (!revnet && stage.pausePay) lines.push('Payments paused')
  if (stage.metadataExtra) lines.push(`Additional ruleset metadata: 0x${stage.metadataExtra.toString(16)}`)

  if (stage.reservedPercent > 0) {
    // A revnet's bucket is always fully allocated: the encoder gives the operator what is left.
    // A project with no reserved splits sends the whole share to its owner.
    lines.push(`${pct(stage.reservedPercent, 4)} of issued tokens reserved:`)
    lines.push(
      ...splitLines(
        stage.reservedSplits,
        chainId,
        percent => `${pct(BigInt(stage.reservedPercent) * BigInt(percent), 13)} of issuance`,
        revnet ? `the operator ${owner}` : `the project owner ${owner}`,
      ).map(line => `  ${line}`),
    )
  } else {
    lines.push('No tokens reserved')
  }

  if (!revnet) {
    if (stage.payouts === 'none') {
      lines.push('No payouts and no owner withdrawals')
    } else {
      for (const ctx of contexts) {
        const token = tokenOf(ctx.token, chainId, names)
        if (stage.payouts === 'routed') {
          const limit = payoutLimitFor(plan, stage, ctx.token, chainId)
          const splits = payoutSplitsFor(plan, stage, ctx.token, chainId)
          if (limit === null) {
            lines.push(`${token.label} payouts: all funds, with no limit, by share:`)
            lines.push(...splitLines(splits, chainId, percent => pct(percent, 9), `the project owner ${owner}`).map(line => `  ${line}`))
          } else if (limit === 0n) {
            lines.push(`${token.label} payouts: none (limit 0)`)
          } else {
            lines.push(`${token.label} payouts: up to ${formatUnits(limit, ctx.decimals)} ${token.symbol} each cycle:`)
            lines.push(
              ...splitLines(
                splits,
                chainId,
                percent => `${formatUnits((limit * BigInt(percent)) / BigInt(SPLITS_TOTAL), ctx.decimals)} ${token.symbol} (${pct(percent, 9)})`,
                `the project owner ${owner}`,
              ).map(line => `  ${line}`),
            )
          }
        }
        if (stage.surplusAllowanceOn && hasOwner) {
          const allowance = surplusAllowanceFor(plan, stage, ctx.decimals)
          lines.push(
            allowance === null
              ? `Owner can withdraw any amount of ${token.symbol}`
              : `Owner can withdraw up to ${formatUnits(allowance, ctx.decimals)} ${token.symbol} each cycle`,
          )
        }
      }
      if (stage.holdFees) lines.push('Payout and withdrawal fees are held in the project')
    }
  }

  const tax = revnet ? (stage.cashOutTaxRate ?? 0) : projectStageCashOutTaxRate(plan, stage, contexts, chainId)
  lines.push(tax >= CASH_OUTS_OFF ? 'Cash outs off' : `Cash out tax ${cashOutTaxValue(tax)}`)
  if (!revnet && plan.store.itemsRedeem) lines.push('Shop items cash out in place of tokens')

  if (revnet) {
    for (const row of stage.autoIssuances) {
      lines.push(
        `Mints ${formatUnits(row.count, 18)} tokens to ${row.beneficiary} on ${chainName(autoIssuanceMintChain(plan.chains, row.chainId))}`,
      )
    }
    return lines
  }

  const powers = [
    ...(stage.allowSetTerminals ? ['payment contracts'] : []),
    ...(stage.allowSetController ? ['the contract that manages rules'] : []),
    ...(stage.allowTerminalMigration ? ['where funds are held'] : []),
    ...(stage.allowSetCustomToken ? ['the token'] : []),
    ...(stage.allowAddAccountingContext ? ['accepted tokens'] : []),
    // The encoder grants this to every custom-token project, whatever the stage says.
    ...(stage.allowAddPriceFeed || plan.accounting.custom !== null ? ['price sources'] : []),
  ]
  if (hasOwner && stage.allowOwnerMinting) lines.push('Owner can create tokens without payment')
  if (hasOwner && powers.length > 0) lines.push(`Owner can change ${powers.join(', ')}`)
  if (stage.pauseCreditTransfers) lines.push('Unclaimed token transfers paused')
  if (stage.pause721Transfers) lines.push('Transfers paused for shop items that allow pausing')
  lines.push(
    !hasOwner ? 'Nobody can change the rules' : stage.duration === FOREVER_SECONDS || plan.approvalDeadline === 'none'
      ? 'New rules need no notice'
      : plan.approvalDeadline === 'custom'
        ? `New rules need approval from the contract ${plan.approvalCustomAddress ?? 'not set'}`
        : `New rules need ${DEADLINE_LABELS[plan.approvalDeadline]} notice`,
  )
  return lines
}

function shopGroups(plan: LaunchPlan, chainId: JBChainId, names: LaunchReviewNames): LaunchReviewGroup[] {
  const { store } = plan
  const decimals = store.currency === 'usd' ? 6 : store.currency === 'token' ? (plan.accounting.custom?.decimals ?? 18) : 18
  const unit = store.currency === 'usd' ? 'USD' : store.currency === 'token' ? names.customSymbol || 'tokens' : 'ETH'
  const revnet = plan.flavor === 'revnet'
  const hasAuthority = (revnet ? plan.operator : plan.owner)?.toLowerCase() !== PERMANENTLY_DISABLED_AUTHORITY
  const operator = [
    ...(store.operatorCanAdjustTiers ? ['add and remove items'] : []),
    ...(store.operatorCanUpdateMetadata ? ['edit item details'] : []),
    ...(store.operatorCanMint ? ['mint items'] : []),
    ...(store.operatorCanIncreaseDiscount ? ['raise discounts'] : []),
  ]
  const locks = [
    ...(store.noNewTiersWithReserves ? ['reserved items'] : []),
    ...(store.noNewTiersWithVotes ? ['voting items'] : []),
    ...(store.noNewTiersWithOwnerMinting ? ['owner-minted items'] : []),
  ]
  const shop: LaunchReviewGroup = {
    title: 'Shop',
    lines: [
      `Collection ${store.name} (${store.symbol}), priced in ${unit}`,
      store.items.length === 0 ? 'No items at launch' : `${store.items.length} item${store.items.length === 1 ? '' : 's'} at launch`,
      ...(store.preventOverspending ? ['Payments above an item price are refused'] : []),
      ...(store.issueTokensForSplits && !revnet ? ['Tokens are issued for the part of a sale that is split'] : []),
      ...(locks.length > 0 ? [`Never added later: ${locks.join(', ')}`] : []),
      ...(revnet && hasAuthority ? [operator.length > 0 ? `Operator can ${operator.join(', ')}` : 'Operator cannot change the shop'] : []),
    ],
  }
  // The encoder sorts items by category; names follow the items they were given for.
  const items = store.items
    .map((item, index) => ({ item, name: names.items?.[index] || `Item ${index + 1}` }))
    .sort((a, b) => a.item.category - b.item.category)
    .map(({ item, name }): LaunchReviewGroup => {
      const supply = chainId in item.perChainSupply ? item.perChainSupply[chainId] : item.supply
      const price = effectiveTierPrice(item.price, item.discountPercent)
      const splits = item.perChainSplits?.[chainId] ?? item.splits
      return {
        title: `Item: ${name}`,
        lines: [
          item.discountPercent > 0
            ? // The hook counts a discount in half percents, out of 200.
              `${price === 0n ? 'Free' : `Sells for ${formatUnits(price, decimals)} ${unit}`}: ${formatUnits(item.price, decimals)} ${unit} less ${formatUnits(BigInt(item.discountPercent) * 5n, 1)}%`
            : `Sells for ${formatUnits(price, decimals)} ${unit}`,
          ...(BigInt(item.encodedIpfsUri) ? [`Item metadata digest ${item.encodedIpfsUri}`] : []),
          supply === null ? 'Unlimited quantity' : `Quantity ${supply}`,
          ...(item.reserveFrequency > 0
            ? [`1 more reserved for ${item.reserveBeneficiary ?? 'nobody'} with every ${item.reserveFrequency} sold`]
            : []),
          ...(item.splitPercent > 0
            ? [
                `${pct(item.splitPercent, 9)} of each sale is split, the rest goes to the project:`,
                ...splitLines(
                  splits,
                  chainId,
                  percent => `${pct(BigInt(item.splitPercent) * BigInt(percent), 18)} of the sale`,
                  null,
                  true,
                ).map(line => `  ${line}`),
              ]
            : ['Each sale goes to the project']),
          ...(item.category > 0 ? [`Category ${item.category}`] : []),
          item.flags.allowCredits ? 'Shop credit accepted' : 'Shop credit refused',
          ...(hasAuthority ? [item.flags.ownerCanEditDiscount && (!revnet || store.operatorCanIncreaseDiscount)
            ? `The ${revnet ? 'operator' : 'owner'} can increase the discount` : 'The discount cannot be increased'] : []),
          ...(hasAuthority && item.flags.allowOwnerMint && (!revnet || store.operatorCanMint) ? [`The ${revnet ? 'operator' : 'owner'} can mint it without payment`] : []),
          ...(item.flags.cantBeRemoved ? ['Can never be removed from the shop'] : []),
          revnet
            ? item.flags.transfersPausable ? 'Cannot be transferred' : 'Transferable'
            : item.flags.transfersPausable ? 'Transfers can be paused by the rules' : 'Transfers can never be paused',
        ],
      }
    })
  if (items.length < 2) return [shop, ...items]
  // What every item shares is said once, so each item lists only what sets it apart.
  // A line travels with the indented lines under it.
  const blocksOf = (lines: string[]) =>
    lines.reduce<string[][]>((blocks, line) => {
      if (line.startsWith('  ') && blocks.length) blocks[blocks.length - 1].push(line)
      else blocks.push([line])
      return blocks
    }, [])
  const keyed = items.map(group => blocksOf(group.lines).map(block => ({ key: block.join('\n'), block })))
  const shared = keyed[0].filter(({ key }) => keyed.every(blocks => blocks.some(other => other.key === key)))
  const sharedKeys = new Set(shared.map(({ key }) => key))
  if (shared.length === 0) return [shop, ...items]
  return [
    shop,
    { title: `All ${items.length} items`, lines: shared.flatMap(({ block }) => block) },
    ...items.map((group, index) => ({
      title: group.title,
      lines: keyed[index].some(({ key }) => !sharedKeys.has(key))
        ? keyed[index].filter(({ key }) => !sharedKeys.has(key)).flatMap(({ block }) => block)
        : [`Only the terms all ${items.length} items share`],
    })),
  ]
}

/** Everything one chain's launch encodes, as titled groups of lines. */
export function chainLaunchReview(plan: LaunchPlan, chainId: number, names: LaunchReviewNames = {}): LaunchReviewGroup[] {
  const id = chainId as JBChainId
  const revnet = plan.flavor === 'revnet'
  const authority = revnet ? plan.operator : plan.owner
  const owner =
    names.ownerPending ??
    (!authority || ZERO.test(authority)
      ? 'the wallet that launches'
      : authority.toLowerCase() === PERMANENTLY_DISABLED_AUTHORITY
        ? `nobody (the dead address ${authority})`
        : authority)
  const { contexts } = launchAccounting(plan.accounting, plan.issuanceBase, id)
  const linked = plan.linkChains && plan.chains.length > 1
  const stages = resolveStages(plan)
  return [
    {
      title: revnet ? 'Operator' : 'Owner',
      lines: [
        owner,
        ...(plan.multisigs ?? []).map(safe => `Safe ${safe.address}: ${safe.threshold} of ${safe.owners.length} signers, ${safe.owners.join(', ')}`),
      ],
    },
    {
      title: 'Accepts',
      lines: [
        ...contexts.map(ctx => tokenOf(ctx.token, chainId, names).label),
        launchAcceptsAnyToken(plan.flavor, plan.allowAnyToken) ? 'Other tokens are swapped into these' : 'No other tokens',
        linked
          ? `Linked across ${plan.chains.map(chainName).join(', ')}. ${plan.accounting.custom ? 'Only project tokens bridge' : 'Bridged assets: project tokens and ' + plan.accounting.tokens.map(token => token.toUpperCase()).join(', ')}. ${plan.bridge === 'both' ? 'CCIP links every pair. Native bridges are used on eligible Ethereum–L2 routes for ETH.' : plan.bridge === 'native' ? 'Native Ethereum–L2 bridge' : 'CCIP bridges'}`
          : 'Not linked to another chain',
      ],
    },
    ...stages.map((stage, index) => ({
      title: `${revnet ? 'Stage' : 'Ruleset'} #${index + 1}${!revnet && index >= plan.stages.length ? ' (afterwards)' : ''}`,
      lines: stageLines(plan, stage, index, id, names, owner),
    })),
    ...shopGroups(plan, id, names),
  ]
}

/** The review of every selected chain. Chains that encode the same thing share one section. */
export function launchReview(
  plans: Record<number, LaunchPlan>,
  chainIds: readonly number[],
  names: LaunchReviewNames = {},
): LaunchReviewSection[] {
  const sections: (LaunchReviewSection & { key: string })[] = []
  for (const chainId of chainIds) {
    const plan = plans[chainId]
    if (!plan) throw new Error(`The launch settings for ${chainName(chainId)} are missing.`)
    const groups = chainLaunchReview(plan, chainId, names)
    const key = JSON.stringify(groups)
    const same = sections.find(section => section.key === key)
    if (same) same.chainIds.push(chainId)
    else sections.push({ chainIds: [chainId], groups, key })
  }
  return sections.map(({ chainIds: ids, groups }) => ({ chainIds: ids, groups }))
}

/** The compiled plans the encoder takes, per chain, as text. Amounts are whole numbers in the token's smallest unit. */
export function launchRawJson(
  plans: Record<number, LaunchPlan>,
  chainIds: readonly number[],
  /** What the plans cannot say yet, such as a Safe this launch creates first. Listed ahead of the chains. */
  pending: Record<string, unknown> = {},
): string {
  return JSON.stringify(
    { ...pending, ...Object.fromEntries(chainIds.map(chainId => [chainName(chainId), plans[chainId]])) },
    (_key, value) => (typeof value === 'bigint' ? value.toString() : value),
    2,
  )
}

/** A prompt for the user's own AI: this launch's summary beside the exact settings it is built from. */
export function launchAuditPrompt(sections: readonly LaunchReviewSection[], rawJson: string): string {
  const summary = sections.flatMap(section => [
    `On ${section.chainIds.map(chainName).join(', ')}:`,
    ...section.groups.flatMap(group => [`${group.title}`, ...group.lines.map(line => `  - ${line.trim()}`)]),
    '',
  ])
  return [
    'Audit this Juicebox V6 project launch on my behalf before I sign it. A launch cannot be undone, so be skeptical, precise and concrete.',
    '',
    'Below are (1) the plain-language summary the site shows me and (2) the exact launch settings each chain\'s transaction is built from. Amounts in the settings are whole numbers in the token\'s smallest unit, percents are out of the protocol\'s own totals, and times are unix seconds. A start time I did not schedule is set again when the launch starts, so expect it to move by minutes.',
    '',
    'Do this, in order:',
    '1. Check every line of the summary against the settings. Name anything the summary states that the settings do not, and anything in the settings the summary leaves out.',
    '2. Who controls the project on each chain, and what they can do alone: change rules and with how much notice, mint tokens, withdraw funds, change terminals, controller, token, accepted tokens or price sources.',
    '3. Where money goes: payout limits and every recipient address, where the unclaimed share goes, reserved tokens and their recipients, fees, shop sale splits, hooks.',
    '4. What payers get and whether they can get out: issuance, cuts, cash out tax, and whether paying out all funds leaves nothing to cash out.',
    '5. Whether the chains match, and whether a difference between them looks intended.',
    '6. Red flags: unknown or mistyped addresses, a recipient that is not who I expect, powers I did not mean to grant, anything that could lock or lose funds.',
    '',
    'Finish with a short plain-English verdict: what this launch does, the single biggest risk, and questions I should answer before signing. The transaction itself gets a second review at signing, with its calldata.',
    '',
    '=== Summary shown by the site ===',
    ...summary,
    '=== Exact launch settings, per chain ===',
    rawJson,
  ].join('\n')
}

/** A review row whose value and lines read as one bulleted list; a line indented by two spaces nests. */
export type BulletedReviewRow = ReviewContextRow & { bullets?: boolean }

/**
 * The final wallet review reads the saved plans that built these exact calls.
 * Chains that encode the same terms share one set of rows.
 */
export function launchWalletContext(
  plans: Record<number, LaunchPlan>,
  launches: readonly { chainId: number; fee: bigint }[],
  projectUri: string,
): BulletedReviewRow[] {
  const chainIds = launches.map(launch => launch.chainId)
  const first = plans[chainIds[0]]
  const schedule = launchScheduleDescription(first)
  const sections = launchReview(plans, chainIds)
  return [
    {
      label: `Launch on ${chainIds.map(chainName).join(', ')}`,
      value: first.projectName,
      bullets: true,
      lines: [
        ...(first.ticker ? [`Token symbol ${first.ticker}`] : []),
        `Project details ${projectUri}`,
        ...launches.map(({ chainId, fee }) =>
          `Creation fee ${formatUnits(fee, 18)} ${JB_CHAINS[chainId as JBChainId].nativeTokenSymbol}${launches.length > 1 ? ` on ${chainName(chainId)}` : ''}`),
        ...(schedule ? [schedule] : []),
        ...(sections.length === 1 && chainIds.length > 1 ? ['Every chain launches with the same terms, listed once below'] : []),
      ],
    },
    ...sections.flatMap(section =>
      section.groups.map(group => ({
        label: sections.length > 1 ? `${group.title} on ${section.chainIds.map(chainName).join(', ')}` : group.title,
        value: group.lines[0],
        lines: group.lines.slice(1),
        bullets: true,
      })),
    ),
  ]
}

export function launchWalletRows(plan: LaunchPlan, chainId: number, fee: bigint, projectUri: string): BulletedReviewRow[] {
  return launchWalletContext({ [chainId]: plan }, [{ chainId, fee }], projectUri)
}
