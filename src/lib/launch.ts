import { reservedSupplyOk } from "@/lib/shop-reserves"
import {
  JBUniswapV4LPSplitHookContracts,
  MappableAsset,
  NATIVE_TOKEN,
  USDC_ADDRESSES,
  jb721TiersHookProjectDeployerAbi,
  jbV6ContractAddress,
  parseSuckerDeployerConfig,
  type JBChainId,
  type JBSuckerBridge,
} from '@bananapus/nana-sdk-core'
import {
  BASE_CURRENCY_ETH,
  BASE_CURRENCY_USD,
  buildAccountingContext,
  build721RulesetMetadata,
  buildDeployRevnetTx,
  buildOmnichainLaunchProjectTx,
  buildRevnetStageConfig,
  buildRevnet721Config,
  buildRulesetConfiguration,
  buildRulesetMetadata,
  buildTerminalConfigurations,
  projectIdFromLaunchLogs,
  requiredFeedPairs as sdkRequiredFeedPairs,
  resolve721PricingContext,
  TIER_UNLIMITED_SUPPLY,
  tokenCurrencyId,
  v6Address,
  type JBAccountingContext,
  type JBFeedPair,
} from '@bananapus/nana-sdk-core/v6'
import { encodeFunctionData, zeroAddress, zeroHash, type Address, type Hex, type PublicClient, type TransactionReceipt } from 'viem'
import type { SafeDeploymentPlan } from '@bananapus/nana-sdk-core/safe'
import { chainName } from '@/lib/urn'

/** 10,000 tokens per ETH/USD paid (18-decimal fixed point). */
const DEFAULT_WEIGHT = 10n ** 22n

/**
 * cashOutTaxRate sentinel: 100% tax = cash outs disabled. Standard projects only.
 *
 * A REVNET cannot use this value — `REVDeployer` reverts with
 * `REVDeployer_CashOutsCantBeTurnedOffCompletely` on anything >= MAX_CASH_OUT_TAX_RATE — so
 * the revnet path encodes {@link CASH_OUTS_OFF_REVNET} instead. Both live here because
 * having a third copy in CreateForm is how the export came to decode 9,999 as "on at 99.99%".
 */
export const CASH_OUTS_OFF = 10_000

/** The closest a revnet can get to disabling cash outs, since 10,000 reverts at deploy. */
export const CASH_OUTS_OFF_REVNET = 9_999

/** JBFundAccessLimitGroup "unlimited" payout amount sentinel. */
const UNLIMITED_PAYOUT = 2n ** 224n - 1n

/**
 * Whether a stage routes EVERY accepted token's funds out entirely, leaving no
 * surplus anywhere — the one payout configuration where cash outs are formally
 * disabled.
 *
 * A token whose routed payouts have no limit ("route all funds by percentage")
 * retains no surplus, but a project accepting ETH and USDC can route one and
 * cap the other: the capped token keeps a surplus, so cash outs stay ON. Only
 * an every-token sweep turns them off.
 *
 * ONE predicate for the whole flow — the encoder below, the create-flow plan
 * builder, and the stage editor's summary all call this, so what the review
 * screen says and what the immutable ruleset encodes cannot disagree.
 */
export function routesAllFunds(
  payouts: StageRules['payouts'],
  /** Per accepted token: does that token route everything (no payout limit)? */
  perTokenRoutesEverything: readonly boolean[],
): boolean {
  return (
    payouts === 'routed' &&
    perTokenRoutesEverything.length > 0 &&
    perTokenRoutesEverything.every(Boolean)
  )
}

/**
 * `REVDeployer.deploySuckersFor` reads bit 2 of the CURRENT stage's app
 * metadata and reverts without it (REVDeployer.sol:646-650). Stages are
 * immutable, so a stage that ships without this bit can never be extended to
 * another chain — launch-time suckers are exempt, which is why the gap only
 * surfaces later.
 */
const REV_METADATA_ALLOW_SUCKER_DEPLOYMENT = 1 << 2

export type TreasuryCurrency = 'eth' | 'usdc'

/** One store item, already pinned: encodedIpfsUri is the bytes32 digest of
 *  the item's CIDv0 metadata. Price is in the store
 *  currency's base units (18-dec for ETH prices, 6-dec for USD prices). */
export type StoreItem = {
  price: bigint
  /** null = unlimited inventory. */
  supply: number | null
  encodedIpfsUri: `0x${string}`
  /** Share of each sale routed to `splits`, out of 1e9. 0 = none. */
  splitPercent: number
  /** Relative shares of the split bucket (sum to 1e9). */
  splits: SplitConfig[]
  /** Initial discount out of 200 (0.5% steps — uint8 cap). */
  discountPercent: number
  /** Reserve 1 of every N mints for the beneficiary. 0 = off. */
  reserveFrequency: number
  reserveBeneficiary: Address | null
  /** Tier category (0 = default). Tiers sort by category at encode. */
  category: number
  /** Custom voting power per item (0 = none). */
  votingUnits: number
  flags: {
    allowOwnerMint: boolean
    transfersPausable: boolean
    cantBeRemoved: boolean
    /** Inverted encodings: credits allowed / owner can edit discounts. */
    allowCredits: boolean
    ownerCanEditDiscount: boolean
  }
  /** Per-chain supply overrides (null value = unlimited on that chain). */
  perChainSupply: Record<number, number | null>
  /**
   * Per-chain split recipients, when the editor's per-chain overrides are used.
   *
   * The item metadata is pinned ONCE for every chain, but a split row may name a different
   * recipient (or project id) on each — so the recipients cannot be baked in alongside the
   * pin. Absent for callers that already resolved `splits` for the chain they are building
   * (the live Shop editor does exactly that), which is why the lookup falls back to `splits`.
   */
  perChainSplits?: Record<number, SplitConfig[]>
}

/**
 * The standard Uniswap V4 LP split hook instance ("Market maker"), from the SDK's
 * generated deployment table: an initialized clone (10% of LP fees to project 1).
 * `JBUniswapV4LPSplitHook` is the uninitialized implementation, which anyone can
 * initialize, so a split must never name it. The same address on every chain that
 * has one, but NOT every chain has one, which is the whole reason the lookup below
 * exists: a reserved split whose `hook` has no code makes split processing revert,
 * so the option has to be withheld per chain. Optimism Sepolia (11155420) has none.
 */
const LP_SPLIT_HOOK_ADDRESSES = jbV6ContractAddress[
  JBUniswapV4LPSplitHookContracts.JBP6FeeLPSplitHook
] as Partial<Record<JBChainId, Address>>

export const LP_SPLIT_HOOK = LP_SPLIT_HOOK_ADDRESSES[1] as Address

/**
 * Superseded LP-split-hook generations, newest first. Splits written by earlier releases
 * still point at these; the editor must RECOGNIZE them so the row reads as a market split
 * instead of an opaque custom hook, but it must never encode one into a new split.
 */
export const LEGACY_LP_SPLIT_HOOKS: readonly Address[] = [
  // `JBP6FeeLPSplitHook` instances, newest first: 1.5.0 on the retired V4 hook, then 1.x
  '0xaadf5369dd199794074b3f701ad2fe9bdbaf733d',
  '0xe9493bc776699714a89aa982cf828d843f040d2a',
  // Implementations earlier releases encoded, newest first
  '0xfcdbabd7b8de07c6e4ca7d79790e235848edc251',
  '0xaf2d8a027955871cd2f3c4d2f32338e574e69bc0',
  '0x2f23b09975eb9305670b01e94c11e702792f25a3',
].filter(hook => hook !== LP_SPLIT_HOOK.toLowerCase()) as Address[]

/** The market-split hook to encode on `chainId`, or null when it has no deployment. */
export function lpSplitHookOn(chainId: number): Address | null {
  return LP_SPLIT_HOOK_ADDRESSES[chainId as JBChainId] ?? null
}

/** Which generation `hook` belongs to, or null when it is an unrelated contract. */
export function lpSplitHookGeneration(
  hook: string,
): 'current' | 'legacy' | null {
  const address = hook.toLowerCase()
  if (address === LP_SPLIT_HOOK.toLowerCase()) return 'current'
  return LEGACY_LP_SPLIT_HOOKS.some(h => h.toLowerCase() === address)
    ? 'legacy'
    : null
}

/** The selected chains that cannot carry a market split. */
export function chainsWithoutLpSplitHook(
  chainIds: readonly number[],
): number[] {
  return chainIds.filter(id => !lpSplitHookOn(id))
}

/**
 * The market-split hook for `chainId`, throwing rather than encoding a codeless address.
 * The UI blocks this combination up front; this is the encoder's fail-closed backstop.
 */
export function requireLpSplitHook(chainId: number): Address {
  const hook = lpSplitHookOn(chainId)
  if (!hook) {
    throw new Error(
      `${chainName(chainId)} has no market split hook deployed — remove the "Market maker" recipient or deselect that chain.`,
    )
  }
  return hook
}

/** One split recipient: an address, a project (its tokens go to
 *  `beneficiary`), or a split hook. Percent is out of 1e9. */
export type SplitConfig = {
  percent: number
  projectId: bigint
  beneficiary: Address
  /** Project payouts only: add to balance instead of paying (no tokens). */
  preferAddToBalance: boolean
  /** Unix seconds this split can't be changed before. 0 = unlocked. */
  lockedUntil: number
  /** A split hook contract, or address(0). */
  hook: Address
}

/** Duration sentinel for a final stage that lasts forever (uint32 max). */
export const FOREVER_SECONDS = 4_294_967_295

/** The approval condition queued ruleset edits must clear (shared across
 *  every stage, matching website/). 'none' = no condition (address(0)). */
export type ApprovalDeadline =
  | 'none'
  | '3hours'
  | '1day'
  | '3days'
  | '7days'
  | 'custom'

/** Seconds each deadline hook demands between queueing and start.
 *  JBRulesets enforces this predecessor-hook delay before snapping the next
 *  stage to an eligible cycle boundary. */
const DEADLINE_SECONDS: Record<
  Exclude<ApprovalDeadline, 'none' | 'custom'>,
  number
> = {
  '3hours': 3 * 3600,
  '1day': 86_400,
  '3days': 3 * 86_400,
  '7days': 7 * 86_400,
}

/** What each fixed notice is called. */
export const DEADLINE_LABELS: Record<keyof typeof DEADLINE_SECONDS, string> = {
  '3hours': '3 hours',
  '1day': '1 day',
  '3days': '3 days',
  '7days': '7 days',
}

/** The approval hook a notice choice names on `chainId`: the zero address for
 *  none, the given contract for custom, else that chain's deadline contract. */
export function deadlineHookAddress(deadline: ApprovalDeadline, chainId: JBChainId, custom?: Address | null): Address {
  if (deadline === 'none') return zeroAddress
  if (deadline === 'custom') return custom ?? zeroAddress
  return v6Address(DEADLINE_CONTRACT[deadline], chainId)
}

/** The notice choice a ruleset's approval hook is on `chainId`. */
export function deadlineForHook(hook: Address | undefined, chainId: number): ApprovalDeadline {
  if (!hook || hook === zeroAddress) return 'none'
  for (const key of Object.keys(DEADLINE_SECONDS) as (keyof typeof DEADLINE_SECONDS)[]) {
    const addr = v6Address(DEADLINE_CONTRACT[key], chainId as JBChainId)
    if (addr && addr.toLowerCase() === hook.toLowerCase()) return key
  }
  return 'custom'
}

/** JBRulesets.deriveStartFrom: the start a ruleset queued on `base` gets —
 *  the first cycle boundary of the base at or after `mustStartAtOrAfter`. */
export function deriveStartFrom(
  baseStart: number,
  baseDuration: number,
  mustStartAtOrAfter: number,
): number {
  if (baseDuration === 0) return mustStartAtOrAfter
  const nextImmediate = baseStart + baseDuration
  if (nextImmediate >= mustStartAtOrAfter) return nextImmediate
  let start =
    mustStartAtOrAfter - ((mustStartAtOrAfter - nextImmediate) % baseDuration)
  while (mustStartAtOrAfter > start) start += baseDuration
  return start
}

/** JBRulesets._configureIntrinsicPropertiesFor first enforces the predecessor's
 *  notice from the new ruleset's queue ID, then snaps to its cycle boundary.
 *  `queuedAt` includes the incremented ID for stages queued in one transaction. */
export function deriveQueuedStartFrom(
  baseStart: number,
  baseDuration: number,
  mustStartAtOrAfter: number,
  queuedAt: number,
  noticeSeconds: number,
): number {
  return deriveStartFrom(
    baseStart,
    baseDuration,
    Math.max(baseStart, mustStartAtOrAfter, noticeSeconds > 0 ? queuedAt + noticeSeconds : 0),
  )
}

/** Seconds a deployed JBDeadline hook demands, by its address on `chainId`; 0 for no hook or a custom one. */
export function deadlineSecondsForHook(hook: Address | undefined, chainId: number): number {
  return knownDeadlineSeconds(hook, chainId) ?? 0
}

/** A known approval delay, or null when a custom hook's policy cannot be predicted. */
export function knownDeadlineSeconds(hook: Address | undefined, chainId: number): number | null {
  const deadline = deadlineForHook(hook, chainId)
  return deadline === 'none' ? 0 : deadline === 'custom' ? null : DEADLINE_SECONDS[deadline]
}

/** Time to prepare a staged launch before its automatic first start. */
export const SCHEDULE_PREPARATION_SECONDS = 3600
/** No-hook schedules need no notice-expiry padding. */
export const LAUNCH_START_DELAY_SECONDS = 600

/** A known delay for the chosen policy; custom contracts remain unknown until explicitly supported. */
export function launchApprovalNotice(plan: Pick<LaunchPlan, 'flavor' | 'approvalDeadline' | 'approvalCustomAddress'>, chainId: number): number | null {
  return plan.flavor === 'revnet' || plan.approvalDeadline === 'none' ? 0
    : plan.approvalDeadline === 'custom'
      ? plan.approvalCustomAddress ? knownDeadlineSeconds(plan.approvalCustomAddress, chainId) : null
      : DEADLINE_SECONDS[plan.approvalDeadline]
}

/** A reviewed absolute schedule. Each follower must select the preceding stage as its base. */
export function orderedRulesetSchedule({
  firstStart, stages, queuedAt, latestRulesetId = 0, parent,
}: {
  firstStart: number
  stages: readonly {
    duration: number
    noticeSeconds?: number | null
    mustStartAtOrAfter?: number
    startCycles?: number
  }[]
  queuedAt: number
  latestRulesetId?: number
  parent?: { start: number; duration: number; noticeSeconds?: number | null }
}): { musts: number[]; starts: number[]; validUntil?: number } {
  if (!stages.length) throw new Error('Add a ruleset before preparing its schedule.')
  if ((!parent && firstStart <= 0) || !Number.isSafeInteger(firstStart)) {
    throw new Error('A staged launch needs a fixed start. Prepare the launch again.')
  }
  if (parent?.noticeSeconds === null || stages.slice(0, -1).some(stage => stage.noticeSeconds === null)) {
    throw new Error('This custom approval contract cannot safely queue several rulesets together. Queue one ruleset at a time.')
  }
  const firstId = Math.max(queuedAt, latestRulesetId + 1)
  const first = parent
    ? deriveQueuedStartFrom(parent.start, parent.duration, firstStart || firstId, firstId, parent.noticeSeconds ?? 0)
    : firstStart
  const starts = [first]
  let validUntil = parent?.noticeSeconds ? first - parent.noticeSeconds : undefined
  for (let i = 1; i < stages.length; i++) {
    const previous = stages[i - 1]
    const previousStart = starts[i - 1]
    const requested = stages[i].mustStartAtOrAfter ?? 0
    const floor = Math.max(requested, previousStart + previous.duration * Math.max(1, stages[i].startCycles ?? 1))
    const notice = previous.noticeSeconds ?? 0
    const start = deriveQueuedStartFrom(previousStart, previous.duration, floor, firstId + i, notice)
    starts.push(start)
    if (notice) validUntil = Math.min(validUntil ?? Infinity, start - notice - i)
  }
  return { musts: [...starts], starts, ...(validUntil === undefined ? {} : { validUntil }) }
}

const DEADLINE_CONTRACT: Record<
  Exclude<ApprovalDeadline, 'none' | 'custom'>,
  'JBDeadline3Hours' | 'JBDeadline1Day' | 'JBDeadline3Days' | 'JBDeadline7Days'
> = {
  '3hours': 'JBDeadline3Hours',
  '1day': 'JBDeadline1Day',
  '3days': 'JBDeadline3Days',
  '7days': 'JBDeadline7Days',
}

/** One stage = one queued JBRulesetConfig. */
export type StageRules = {
  /** Seconds. 0 = flexible/open-ended (last stage only — a 0-duration
   *  non-final stage never advances). FOREVER_SECONDS = lasts forever. */
  duration: number
  /** Unix seconds the stage must start at or after; 0 = deploy block, which
   *  on a later stage snaps to the previous stage's next cycle boundary
   *  (JBRulesets.deriveStartFrom). An absolute value lets a later stage wait
   *  N cycles or a date; the contract still snaps it UP to a boundary. */
  mustStartAtOrAfter: number
  /** Tokens issued per ETH/USD paid — 18-dec FP. On stage 2+, the raw sentinel `1n` means
   *  inherit the previous stage's (cut) rate — "A weight of 1 is a special case that
   *  represents inheriting the cut weight of the previous ruleset" (JBRulesets.sol:822-823).
   *  `0n` is GENUINE ZERO ISSUANCE, permanently, and revnet stages are immutable. */
  weight: bigint
  /** Issuance cut applied each cycle, out of 1e9. */
  weightCutPercent: number
  /** Share of newly issued tokens kept back from payers, out of 10000. */
  reservedPercent: number
  /** Where reserved tokens go. Any unallocated remainder → the owner. */
  reservedSplits: SplitConfig[]
  /** 'none': funds only leave via cash outs (if enabled).
   *  'flexible': unlimited surplus allowance — the owner can withdraw any
   *  amount from surplus, anytime; cash outs share the same surplus.
   *  'routed': payout limit + splits — anyone can trigger payouts that
   *  route funds to the recipients. */
  payouts: 'none' | 'flexible' | 'routed'
  /** Recipients for 'routed' payouts. Unallocated remainder → the owner. */
  payoutSplits: SplitConfig[]
  /** For 'routed': null routes ALL funds by percentage (unlimited payout
   *  limit ⇒ no surplus, cash outs off). A fixed amount (in the accounting
   *  token's units) caps total payouts — the rest stays as surplus. */
  payoutLimitAmount: bigint | null
  /** Multi-token (ETH+USDC) routed payouts: USDC gets its own splits and
   *  limit; the primary fields cover ETH (or the single token). */
  payoutSplitsUsdc: SplitConfig[]
  payoutLimitAmountUsdc: bigint | null
  /** Owner surplus access: on for 'flexible'; optional alongside
   *  fixed-amount routed payouts. */
  surplusAllowanceOn: boolean
  /** Cap on owner surplus withdrawals, parsed at the primary accounting
   *  token's decimals. Applied to EACH accounting context as that amount in
   *  the context's own currency (re-denominated at encode). null =
   *  unlimited. */
  surplusAllowanceAmount: bigint | null
  /** Hold payout/allowance fees in the project instead of processing them,
   *  so they can be unlocked if the funds come back. */
  holdFees: boolean
  /** Cash-out tax out of 10000, or null = cash outs disabled. */
  cashOutTaxRate: number | null
  allowOwnerMinting: boolean
  /** Pause payments (and with them, token issuance) for this stage. */
  pausePay: boolean
  /** Freeze internal credit transfers (claimed ERC-20s stay transferable). */
  pauseCreditTransfers: boolean
  /** Pause transfers of 721 tiers which opted into ruleset-controlled pauses. */
  pause721Transfers: boolean
  /** App-specific uint14 metadata; unrelated integration bits are preserved. */
  metadataExtra: number
  /** Owner superpowers — all default off; supporters can see them. */
  allowSetTerminals: boolean
  allowSetController: boolean
  allowTerminalMigration: boolean
  allowSetCustomToken: boolean
  allowAddAccountingContext: boolean
  allowAddPriceFeed: boolean
  /** Revnet only: seconds between issuance cuts (0 = no cuts). */
  issuanceCutFrequency: number
  /** Revnet only: tokens minted to beneficiaries when the stage starts.
   *  Each entry mints ONCE per launch, on its chosen chain (unset/unselected
   *  falls back to the first selected chain). EVERY chain's config encodes
   *  the FULL list byte-identically — REVDeployer folds all rows into the
   *  cross-chain configuration hash and mints only rows whose chainId
   *  matches the local chain. */
  autoIssuances: { count: bigint; beneficiary: Address; chainId?: number | null }[]
}

/** What the treasury holds: standard tokens (ETH and/or USDC), or one
 *  custom ERC-20 (exclusive — priced in itself, no feeds needed). */
export type AccountingConfig = {
  tokens: TreasuryCurrency[]
  custom: { address: Address; decimals: number } | null
}

export type LaunchPlan = {
  /** Prepared absolute starts, including the Afterwards stage, retained through recovery. */
  stageStarts?: number[]
  /** Latest inclusion time that preserves known notice-hook timing. */
  scheduleValidUntil?: number
  /** Exact inline Safe deployment for this chain, frozen with the launch authority. */
  multisigs?: SafeDeploymentPlan[]
  accounting: AccountingConfig
  /** Issuance denomination when accounting is standard tokens: null =
   *  follow accounting (ETH when present, else USD). Custom-token
   *  accounting always prices in the token itself. */
  issuanceBase: 'eth' | 'usd' | null
  /** 'project' launches via the 721 project deployer with owner-changeable
   *  rules; 'revnet' deploys fixed-forever stages via REVDeployer. */
  flavor: 'project' | 'revnet'
  /** The project name. Revnets also use it as the ERC-20 name — REVDeployer
   *  folds it into the cross-chain config hash and the token's deploy salt.
   *  The 721 collection name is `store.name`. */
  projectName: string
  /** Revnet only: the operator address and the token ticker. */
  operator: Address | null
  ticker: string
  /** The queued stages, in order. At least one. */
  stages: StageRules[]
  /** What happens after the last timed stage (website/'s "Afterwards"):
   *  'wait' appends a standby stage (payments paused, no issuance),
   *  'terminal' appends a forever clone of the last stage,
   *  'cycle' lets the last ruleset repeat as-is. Ignored when the last
   *  stage is open-ended (duration 0) or forever. */
  afterMode: 'wait' | 'terminal' | 'cycle'
  approvalDeadline: ApprovalDeadline
  /** Resolved custom approval-hook address for THIS chain ('custom'). */
  approvalCustomAddress: Address | null
  /** Include the any-token swap-router terminal (project flavor). */
  allowAnyToken: boolean
  /** Owner (project) for this chain; null = connected wallet at send. */
  owner: Address | null
  /** Every chain this launch targets (sucker config needs the full set). */
  chains: number[]
  /** Link the chains with suckers so tokens/treasury bridge. */
  linkChains: boolean
  /** Bridge infrastructure for the suckers: 'ccip' connects any pair and
   *  carries any mapped asset; 'native' is Ethereum↔L2 rollup bridges (ETH
   *  only — the SDK throws on other pairs/assets); 'both' deploys one of
   *  each per pair, falling back to CCIP alone where native can't serve. */
  bridge: JBSuckerBridge
  /** The 721 store collection. Always deployed — even with zero items — so
   *  every project can stock its store later without a ruleset change. */
  store: {
    name: string
    symbol: string
    /** Tier pricing currency — 'token' = the custom accounting token. */
    currency: 'eth' | 'usd' | 'token'
    /** Collection flags (website/'s store config). */
    preventOverspending: boolean
    noNewTiersWithReserves: boolean
    noNewTiersWithVotes: boolean
    noNewTiersWithOwnerMinting: boolean
    issueTokensForSplits: boolean
    /** Let items cash out for surplus (mutually exclusive with token cash
     *  outs — the UI enforces it). */
    itemsRedeem: boolean
    /** Revnet only: what the operator may do to the store after launch. */
    operatorCanAdjustTiers: boolean
    operatorCanUpdateMetadata: boolean
    operatorCanMint: boolean
    operatorCanIncreaseDiscount: boolean
    items: StoreItem[]
  }
}

const DEFAULT_STAGE: StageRules = {
  duration: 0,
  mustStartAtOrAfter: 0,
  weight: DEFAULT_WEIGHT,
  weightCutPercent: 0,
  reservedPercent: 0,
  reservedSplits: [],
  payouts: 'none',
  payoutSplits: [],
  payoutLimitAmount: null,
  payoutSplitsUsdc: [],
  payoutLimitAmountUsdc: null,
  surplusAllowanceOn: false,
  surplusAllowanceAmount: null,
  holdFees: false,
  cashOutTaxRate: null,
  allowOwnerMinting: false,
  pausePay: false,
  pauseCreditTransfers: false,
  pause721Transfers: false,
  metadataExtra: 0,
  autoIssuances: [],
  allowSetTerminals: false,
  allowSetController: false,
  allowTerminalMigration: false,
  allowSetCustomToken: false,
  allowAddAccountingContext: false,
  allowAddPriceFeed: false,
  issuanceCutFrequency: 0,
}

/**
 * Rules used by the create flow's "Simple project" flavor. The first
 * ruleset stays open-ended and leaves every owner-managed project control
 * available, so the owner can launch now and express durable preferences in
 * a later ruleset.
 */
export function createSimpleProjectStage(): StageRules {
  return {
    ...DEFAULT_STAGE,
    payouts: 'flexible',
    surplusAllowanceOn: true,
    allowOwnerMinting: true,
    allowSetTerminals: true,
    allowSetController: true,
    allowTerminalMigration: true,
    allowSetCustomToken: true,
    allowAddAccountingContext: true,
    allowAddPriceFeed: true,
  }
}

export const DEFAULT_STORE_FLAGS = {
  preventOverspending: false,
  noNewTiersWithReserves: false,
  noNewTiersWithVotes: false,
  noNewTiersWithOwnerMinting: false,
  issueTokensForSplits: false,
  itemsRedeem: false,
  operatorCanAdjustTiers: true,
  operatorCanUpdateMetadata: true,
  operatorCanMint: true,
  operatorCanIncreaseDiscount: true,
}

/**
 * Expand the "Afterwards" choice into the final queued stage, exactly like
 * website/'s resolveStages: only applies when the last stage is timed.
 */
export function resolveStages(plan: LaunchPlan): StageRules[] {
  if (plan.stageStarts) {
    const stages = resolveStages({ ...plan, stageStarts: undefined })
    if (stages.length !== plan.stageStarts.length) throw new Error('The prepared ruleset schedule changed. Prepare the launch again.')
    return stages.map((stage, index) => ({ ...stage, mustStartAtOrAfter: plan.stageStarts![index] }))
  }
  const last = plan.stages[plan.stages.length - 1]
  const lastTimed = last.duration > 0 && last.duration !== FOREVER_SECONDS
  if (!lastTimed || plan.afterMode === 'cycle') return plan.stages
  if (plan.afterMode === 'terminal') {
    return [...plan.stages, { ...last, duration: FOREVER_SECONDS }]
  }
  // 'wait': standby — payments (and issuance) pause, cash outs preserved.
  return [
    ...plan.stages,
    {
      ...DEFAULT_STAGE,
      weight: 0n,
      pausePay: true,
      cashOutTaxRate: last.cashOutTaxRate,
    },
  ]
}

/** Freeze a staged launch before review so later signatures and retries encode the same sequence. */
export function prepareLaunchSchedule(plan: LaunchPlan, chainId: number, now: number): LaunchPlan {
  if (plan.stageStarts) return plan
  const stages = resolveStages(plan)
  if (stages.length < 2) return plan
  const notice = launchApprovalNotice(plan, chainId)
  const schedule = orderedRulesetSchedule({
    firstStart: stages[0].mustStartAtOrAfter || now + (notice ? SCHEDULE_PREPARATION_SECONDS : LAUNCH_START_DELAY_SECONDS),
    queuedAt: now,
    stages: launchScheduleStages(plan, chainId),
  })
  return { ...plan, stageStarts: schedule.starts, scheduleValidUntil: schedule.validUntil }
}

function launchScheduleStages(plan: LaunchPlan, chainId: number) {
  const notice = launchApprovalNotice(plan, chainId)
  return resolveStages(plan).map(stage => ({
    duration: plan.flavor === 'revnet' ? stage.issuanceCutFrequency : stage.duration,
    noticeSeconds: stage.duration === FOREVER_SECONDS ? 0 : notice,
    mustStartAtOrAfter: stage.mustStartAtOrAfter,
  }))
}

/** Expiration is enforced by Relayr; direct/Safe callers must re-review before invoking a wallet. */
export function assertLaunchScheduleFresh(plan: LaunchPlan, now = Math.floor(Date.now() / 1000), chainId = plan.chains[0]): void {
  if (resolveStages(plan).length < 2) return
  if (!plan.stageStarts || (plan.scheduleValidUntil !== undefined && now >= plan.scheduleValidUntil)) {
    throw new Error('This staged launch needs a fresh schedule. Cancel this deployment and review it again; your draft will be kept.')
  }
  const checked = orderedRulesetSchedule({ firstStart: plan.stageStarts[0], queuedAt: now,
    stages: launchScheduleStages(plan, chainId) })
  if (checked.starts.some((start, index) => start !== plan.stageStarts![index]) || checked.validUntil !== plan.scheduleValidUntil) {
    throw new Error('The saved ruleset schedule changed. Recover the original launch before signing another request.')
  }
}

/** Prepared dates stay fixed when a wallet or Safe executes later. */
export function launchScheduleDescription(plan: LaunchPlan): string | undefined {
  if (!plan.stageStarts || plan.stageStarts.length < 2) return undefined
  const date = (timestamp: number) => new Date(timestamp * 1000).toISOString().replace('T', ' ').replace('.000Z', ' UTC')
  const first = `Rules begin ${date(plan.stageStarts[0])}.`
  return plan.scheduleValidUntil === undefined
    ? `${first} Executing later does not shift these dates.`
    : `${first} Execute before ${date(plan.scheduleValidUntil)} to preserve this schedule. Rebuild if unexecuted after that time; Safe proposals do not expire automatically.`
}

/**
 * Relative shares of a split bucket, summing to EXACTLY 1e9.
 *
 * The last row absorbs the rounding remainder, which is what makes the total exact —
 * `JBSplits` reverts on a group over 1e9. This lived in three places with two different
 * rounding modes (floor vs round) and a `<= 0` guard in only one of them, so the copies
 * without it could emit a zero-or-negative final split, which also reverts.
 */
export function splitShares(values: readonly number[]): number[] {
  const total = values.reduce((sum, value) => sum + value, 0)
  if (!(total > 0)) return values.map(() => 0)

  const shares = values.map(value => Math.floor((value / total) * 1e9))
  const assigned = shares.slice(0, -1).reduce((sum, share) => sum + share, 0)
  shares[shares.length - 1] = 1e9 - assigned
  // ANY zero share is unencodable, not just the last: flooring sends a sufficiently tiny row
  // to 0 while the last row still absorbs a positive remainder. A 0% split reverts on-chain,
  // so surface it here where the percentages can still be edited.
  if (shares.some(share => share <= 0)) {
    throw new Error(
      'These split percentages cannot be represented — one share is too small to encode.',
    )
  }
  return shares
}

/** Reserved-token splits live in group 1; payout splits in group
 *  uint256(token). Split percents are out of 1e9. */
const RESERVED_SPLIT_GROUP = 1n

function toJbSplits(splits: SplitConfig[]) {
  return splits.map(split => ({
    percent: split.percent,
    projectId: split.projectId,
    beneficiary: split.beneficiary,
    preferAddToBalance: split.preferAddToBalance,
    lockedUntil: split.lockedUntil,
    hook: split.hook,
  }))
}

function treasuryToken(
  currency: TreasuryCurrency,
  chainId: JBChainId,
): Address {
  return currency === 'usdc' ? USDC_ADDRESSES[chainId] : NATIVE_TOKEN
}

/**
 * The accounting contexts and ruleset base currency a plan encodes on
 * `chainId`. ONE derivation, shared by {@link buildLaunchRequest} (which
 * encodes them) and {@link requiredFeedPairs} (which proves the price feeds
 * they imply exist) — a second copy is how the guard could drift from the
 * launch it guards.
 *
 * Custom tokens are exclusive and price everything in themselves (their
 * token-keyed currency id); otherwise ETH and/or USDC contexts, with the base
 * currency following ETH when present.
 */
export function launchAccounting(
  accounting: AccountingConfig,
  issuanceBase: LaunchPlan['issuanceBase'],
  chainId: JBChainId,
): { contexts: JBAccountingContext[]; baseCurrency: number } {
  const contexts = accounting.custom
    ? [
        buildAccountingContext(
          accounting.custom.address,
          accounting.custom.decimals,
        ),
      ]
    : accounting.tokens.map(t =>
        buildAccountingContext(treasuryToken(t, chainId), t === 'usdc' ? 6 : 18),
      )
  const baseCurrency = accounting.custom
    ? tokenCurrencyId(accounting.custom.address)
    : (issuanceBase ?? (accounting.tokens.includes('eth') ? 'eth' : 'usd')) ===
        'eth'
      ? BASE_CURRENCY_ETH
      : BASE_CURRENCY_USD
  return { contexts, baseCurrency }
}

/** One JBPrices pair a launched project's terminal will read at runtime,
 *  carrying the human denomination names the launch-guard copy needs.
 *  Order is irrelevant — JBPrices resolves direct and inverse feeds. */
export type FeedPair = JBFeedPair & {
  aLabel: string
  bLabel: string
}

/**
 * Every JBPrices pair the launched project's terminal must be able to resolve
 * (SDK `requiredFeedPairs`, fed the exact contexts and base currency
 * {@link buildLaunchRequest} encodes), labelled for the block copy.
 *
 * Custom-token plans yield nothing: their single context's currency IS the base
 * currency, and the terminal short-circuits equal currencies.
 */
export function requiredFeedPairs(
  accounting: AccountingConfig,
  issuanceBase: LaunchPlan['issuanceBase'],
  chainId: JBChainId,
): FeedPair[] {
  const { contexts, baseCurrency } = launchAccounting(
    accounting,
    issuanceBase,
    chainId,
  )
  const labels = new Map<number, string>([
    [BASE_CURRENCY_ETH, 'ETH'],
    [BASE_CURRENCY_USD, 'USD'],
    [tokenCurrencyId(NATIVE_TOKEN), 'ETH'],
    [tokenCurrencyId(USDC_ADDRESSES[chainId]), 'USDC'],
  ])
  const label = (currency: number) =>
    labels.get(currency) ?? `currency ${currency}`
  return sdkRequiredFeedPairs(contexts, baseCurrency).map(pair => ({
    ...pair,
    aLabel: label(pair.pricingCurrency),
    bLabel: label(pair.unitCurrency),
  }))
}

/** The ONE chain an auto-issuance row mints on: the row's stored choice
 *  while it's still a selected chain, else the first selected chain. Must
 *  be config-chain independent — every chain encodes the SAME row list and
 *  REVDeployer mints only rows whose chainId matches the local chain. */
export function autoIssuanceMintChain(
  chains: number[],
  chainId?: number | null,
): number {
  return chainId != null && chains.includes(chainId) ? chainId : chains[0]
}

/** The decimals stage amounts are parsed with in the create form (its
 *  primary accounting token): the custom token's, else 18 when ETH is
 *  accepted, else USDC's 6. */
function planAmountDecimals(accounting: AccountingConfig): number {
  if (accounting.custom) return accounting.custom.decimals
  return accounting.tokens.includes('eth') ? 18 : 6
}

/** Re-denominate a fixed-point amount from `from` decimals to `to` decimals
 *  (flooring when precision shrinks). */
function scaleDecimals(amount: bigint, from: number, to: number): bigint {
  if (to === from) return amount
  return to > from
    ? amount * 10n ** BigInt(to - from)
    : amount / 10n ** BigInt(from - to)
}

/**
 * Assemble the launch request for one chain. Pure — no wallet, no network —
 * so it's directly testable via `simulateContract`.
 *
 * Every launch goes through `JBOmnichainDeployer.launchProjectFor` (even with
 * zero store items and on a single chain) so the store hook exists from day 1
 * and the project can connect a chain later.
 *
 * Multi-chain launches are independent per-chain transactions. When
 * `plan.linkChains` is set and more than one chain is selected, the launch
 * ALSO deploys suckers — the plan is the same on every chain, so the rulesets
 * come out byte-identical either way.
 */
type LaunchRequestArgs = {
  chainId: JBChainId
  /** The sending wallet. Only used for sessions pinned before `plan.owner`
   *  became concrete — see `owner` below. */
  owner: Address
  projectUri: string
  creationFee: bigint
  plan: LaunchPlan
  /** Unique per launch run (the hook's create2 salt). */
  salt: `0x${string}`
}

export function buildLaunchRequest(args: LaunchRequestArgs) {
  return compileLaunchRequest(args, false)
}

/** Reconstruct previously signed bytes only; never use this to authorize a new launch. */
export function buildHistoricalLaunchRequest(args: LaunchRequestArgs) {
  return compileLaunchRequest(args, true)
}

/** Bind recovery to exact current or historical bytes under the same saved plan. Never authorizes a new call. */
export function launchCallForRecovery(
  args: Omit<LaunchRequestArgs, 'creationFee'>,
  transaction: { from: Address; to: Address | null; chainId?: number; input: Hex; value: bigint },
): { to: Address; data: Hex; value: bigint } {
  const original = { ...args, creationFee: transaction.value }
  // Every encoding this site has sent for the plan: today's, the earlier store shape, and the launcher
  // that single-chain and unlinked launches used before they moved to JBOmnichainDeployer.
  const sent = ([[false, false], [true, false], [false, true], [true, true]] as const).flatMap(([historicalStore, formerLauncher]) => {
    try { return [compileLaunchRequest(original, historicalStore, formerLauncher)] } catch { return [] }
  })
  const match = transaction.chainId === args.chainId && transaction.from.toLowerCase() === args.owner.toLowerCase()
    ? sent.find(request => transaction.to?.toLowerCase() === request.address.toLowerCase() &&
        transaction.input.toLowerCase() === encodeFunctionData(request as Parameters<typeof encodeFunctionData>[0]).toLowerCase())
    : undefined
  if (!match) throw new Error('Launch differs from saved plan; keep recovery data.')
  return { to: match.address, data: transaction.input, value: transaction.value }
}

function compileLaunchRequest(args: LaunchRequestArgs, historicalStore: boolean, formerLauncher = false) {
  const { chainId, plan } = args
  const { accounting } = plan
  // The plan is the authority: its owner was frozen when the run was pinned.
  // A multichain launch is sucker-linked, so resolving "the connected wallet"
  // per chain at SEND time would hand a run resumed from a different wallet
  // split-brain ownership across the group. `args.owner` is the fallback for
  // sessions persisted before the freeze, which recorded no owner at all.
  const owner = plan.owner ?? args.owner
  const { contexts, baseCurrency } = launchAccounting(
    accounting,
    plan.issuanceBase,
    chainId,
  )

  if (plan.flavor === 'revnet') {
    // Fixed-forever stages via REVDeployer (website/ parity). Stage starts
    // are ABSOLUTE and strictly increasing — the caller bakes them into
    // mustStartAtOrAfter. Reserved% / reservedSplits map to the stage's
    // splitPercent / splits; the split bucket must total exactly 1e9, so
    // any unallocated remainder goes to the operator.
    const operator = plan.operator ?? owner
    const stageConfigurations = resolveStages(plan).map(stage => {
      const splits = [...toJbSplits(stage.reservedSplits)]
      const allocated = splits.reduce((sum, split) => sum + split.percent, 0)
      if (stage.reservedPercent > 0 && allocated < 1_000_000_000) {
        splits.push({
          percent: 1_000_000_000 - allocated,
          projectId: 0n,
          beneficiary: operator,
          preferAddToBalance: false,
          lockedUntil: 0,
          hook: zeroAddress,
        })
      }
      return buildRevnetStageConfig({
        startsAtOrAfter: stage.mustStartAtOrAfter,
        // The SAME full row list on every chain, each row pinned to ITS
        // mint chain — REVDeployer hashes all rows into the cross-chain
        // configuration and mints only rows matching the local chain, so
        // the encoding must be independent of the config chain.
        autoIssuances: stage.autoIssuances.map(a => ({
          chainId: autoIssuanceMintChain(plan.chains, a.chainId),
          count: a.count,
          beneficiary: a.beneficiary,
        })),
        // The raw sentinel 1n on later stages = inherit the previous (cut) rate
        // (JBRulesets.sol:822-823); 0n is genuine, permanent zero issuance. REVDeployer
        // passes this weight straight through, and revnet stages are immutable — a caller
        // that follows the old comment ships zero-issuance stages that can never be fixed.
        initialIssuance: stage.weight,
        splitPercent: stage.reservedPercent,
        splits: stage.reservedPercent > 0 ? splits : [],
        issuanceCutFrequency: stage.issuanceCutFrequency,
        issuanceCutPercent: stage.weightCutPercent,
        cashOutTaxRate: stage.cashOutTaxRate ?? 0,
        extraMetadata:
          build721RulesetMetadata({
            metadata: stage.metadataExtra,
            // A revnet cannot change this in a later stage. Keep the global
            // gate closed forever and let each tier's immutable flag choose
            // transferable (false) or non-transferable (true).
            pauseTransfers: true,
          }) | REV_METADATA_ALLOW_SUCKER_DEPLOYMENT,
      })
    })

    const shop = build721HookConfig(plan.store, args.projectUri, accounting, chainId, historicalStore)
    return buildDeployRevnetTx({
      chainId,
      config: {
        description: {
          name: plan.projectName,
          ticker: plan.ticker,
          uri: args.projectUri,
          salt: args.salt,
        },
        baseCurrency,
        operator,
        scopeCashOutsToLocalBalances: false,
        stageConfigurations,
      },
      accountingContexts: contexts,
      suckerConfig: suckerConfigFor(plan, chainId, args.salt),
      creationFee: args.creationFee,
      // Empty stores still have pricing and operator permissions. Passing the
      // explicit config preserves those choices when tiers are added later.
      tiered721Config: buildRevnet721Config({
        ...shop,
        pricing: shop.tiersConfig,
        tiers: shop.tiersConfig.tiers,
        salt: args.salt,
        operatorPermissions: {
          canAdjustTiers: plan.store.operatorCanAdjustTiers,
          canUpdateMetadata: plan.store.operatorCanUpdateMetadata,
          canMint: plan.store.operatorCanMint,
          canIncreaseDiscountPercent: plan.store.operatorCanIncreaseDiscount,
        },
      }),
    })
  }

  const stages = resolveStages(plan)

  // Each stage's hook protects its successor, including a final Terminate
  // stage. A later long-duration stage must not erase earlier notice periods.
  const approvalHook = deadlineHookAddress(plan.approvalDeadline, chainId, plan.approvalCustomAddress)

  const rulesetConfigurations = stages.map((stage) =>
    buildRulesetConfiguration({
      // 0 on a later stage = the previous stage's next cycle boundary; an
      // absolute value waits N cycles or a date (the contract snaps it up).
      mustStartAtOrAfter: stage.mustStartAtOrAfter,
      duration: stage.duration,
      weight: stage.weight,
      weightCutPercent: stage.weightCutPercent,
      approvalHook: stage.duration === FOREVER_SECONDS ? zeroAddress : approvalHook,
      metadata: buildRulesetMetadata({
        baseCurrency,
        reservedPercent: stage.reservedPercent,
        cashOutTaxRate: projectStageCashOutTaxRate(plan, stage, contexts, chainId),
        allowOwnerMinting: stage.allowOwnerMinting,
        holdFees: stage.holdFees,
        pausePay: stage.pausePay,
        pauseCreditTransfers: stage.pauseCreditTransfers,
        metadata: build721RulesetMetadata({
          metadata: stage.metadataExtra,
          pauseTransfers: stage.pause721Transfers,
        }),
        allowSetTerminals: stage.allowSetTerminals,
        allowSetController: stage.allowSetController,
        allowTerminalMigration: stage.allowTerminalMigration,
        allowSetCustomToken: stage.allowSetCustomToken,
        allowAddAccountingContext: stage.allowAddAccountingContext,
        // Custom-token projects price in the token itself; adding a feed
        // later is how the owner unlocks ETH/USD pricing — keep it allowed.
        allowAddPriceFeed: stage.allowAddPriceFeed || accounting.custom !== null,
        useDataHookForCashOut: plan.store.itemsRedeem,
      }),
      splitGroups: [
        ...(stage.reservedPercent > 0 && stage.reservedSplits.length > 0
          ? [
              {
                groupId: RESERVED_SPLIT_GROUP,
                splits: toJbSplits(stage.reservedSplits),
              },
            ]
          : []),
        ...(stage.payouts === 'routed'
          ? contexts.flatMap(ctx => {
              const splits = payoutSplitsFor(plan, stage, ctx.token, chainId)
              return splits.length > 0
                ? [{ groupId: BigInt(ctx.token), splits: toJbSplits(splits) }]
                : []
            })
          : []),
      ],
      // One fund-access group per accounting context (website/ parity).
      fundAccessLimitGroups:
        stage.payouts === 'none'
          ? []
          : contexts.map(ctx => ({
              terminal: v6Address('JBMultiTerminal', chainId),
              token: ctx.token,
              payoutLimits:
                stage.payouts === 'routed'
                  ? [
                      {
                        amount:
                          payoutLimitFor(plan, stage, ctx.token, chainId) ??
                          UNLIMITED_PAYOUT,
                        currency: ctx.currency,
                      },
                    ]
                  : [],
              surplusAllowances: stage.surplusAllowanceOn
                ? [
                    {
                      amount: surplusAllowanceFor(plan, stage, ctx.decimals) ?? UNLIMITED_PAYOUT,
                      currency: ctx.currency,
                    },
                  ]
                : [],
            })),
    }),
  )

  // The router-registry terminal makes the project accept ANY token via
  // swap routing; without it, payers must pay in the accounting token(s).
  const terminalConfigurations = plan.allowAnyToken
    ? buildTerminalConfigurations({ chainId, accountingContexts: contexts })
    : [
        {
          terminal: v6Address('JBMultiTerminal', chainId),
          accountingContextsToAccept: contexts,
        },
      ]

  // Every launch goes through the omnichain deployer, with the same 721-hook
  // config. Its ruleset tuple takes FULL metadata; the deployer injects the
  // 721 hook as the pay data hook itself. A linked multichain launch also
  // deploys the suckers (the shared salt pairs them). A single-chain or
  // unlinked launch deploys none, and stays able to connect a chain later:
  // a sucker can mint bridged tokens only through this deployer's data hook.
  const linked = plan.linkChains && plan.chains.length > 1
  // Recovery only: the bytes a single-chain or unlinked launch carried before this.
  if (formerLauncher && !linked) {
    return {
      chainId,
      address: v6Address('JB721TiersHookProjectDeployer', chainId),
      abi: jb721TiersHookProjectDeployerAbi,
      functionName: 'launchProjectFor' as const,
      args: [
        owner,
        build721HookConfig(plan.store, args.projectUri, accounting, chainId, historicalStore),
        { projectUri: args.projectUri, rulesetConfigurations, terminalConfigurations, memo: '' },
        v6Address('JBController', chainId),
        args.salt,
      ],
      value: args.creationFee,
    } as const
  }
  return buildOmnichainLaunchProjectTx({
    chainId,
    chainIds: linked ? (plan.chains as JBChainId[]) : [chainId],
    owner,
    projectUri: args.projectUri,
    deploy721Config: {
      deployTiersHookConfig: build721HookConfig(plan.store, args.projectUri, accounting, chainId, historicalStore),
      useDataHookForCashOut: plan.store.itemsRedeem,
      salt: args.salt,
    },
    rulesetConfigurations,
    terminalConfigurations,
    assets: bridgeAssetsFor(plan),
    bridge: plan.bridge,
    // The deployer deploys suckers only for a nonzero sucker salt.
    salt: linked ? args.salt : zeroHash,
    creationFee: args.creationFee,
  })
}

/**
 * Whether a launch attaches the any-token router-terminal registry — the
 * terminal that lets payers pay in ANY token, swap-routed into the accounting
 * token(s).
 *
 * Revnets always attach it: REVDeployer builds its own terminal list and
 * includes `JBRouterTerminalRegistry` on every chain where that registry is
 * deployed, so `allowAnyToken` only decides the project flavors. Resolving it
 * in one place keeps the wizard's copy, the draft it saves and the calldata it
 * encodes on the same answer.
 */
export function launchAcceptsAnyToken(
  flavor: 'simple' | 'project' | 'revnet',
  allowAnyToken: boolean,
): boolean {
  return flavor === 'revnet' || allowAnyToken
}

/** Whether 'native' bridging can serve this selection. Native bridges only
 *  connect Ethereum with an L2 (so every pair must include the L1 — i.e.
 *  exactly two chains, one of them Ethereum) and only carry ETH (USDC
 *  mappings silently drop; custom/USDC-only accounting throws in the SDK).
 *  'both' needs no check — it falls back to CCIP per pair and per asset. */
export function nativeBridgeViable(
  chains: number[],
  tokens: string[],
  customToken: boolean,
): boolean {
  const l1s = [1, 11155111]
  return (
    chains.length === 2 &&
    chains.some(id => l1s.includes(id)) &&
    !customToken &&
    tokens.length === 1 &&
    tokens[0] === 'eth'
  )
}

/**
 * The per-chain address overrides actually in play for a launch: the non-empty
 * entries belonging to the SELECTED chains, trimmed.
 *
 * Deselecting a chain keeps its override in the draft (re-selecting restores
 * it) and the encode reads only the selected chains — so a leftover entry must
 * never gate validation or a summary either. Validating every entry ever typed
 * let a half-typed address on a deselected chain dead-end the launch button
 * with no rendered field and no error to explain it.
 */
export function activeChainOverrides(
  byChain: Record<number, string>,
  chains: number[],
): string[] {
  return chains.map(chainId => byChain[chainId]?.trim() ?? '').filter(Boolean)
}

/** Custom-token accounting bridges project tokens without terminal assets. */
function bridgeAssetsFor(plan: LaunchPlan) {
  return plan.accounting.custom
    ? []
    : [
        ...(plan.accounting.tokens.includes('eth')
          ? [MappableAsset.NATIVE]
          : []),
        ...(plan.accounting.tokens.includes('usdc')
          ? [MappableAsset.USDC]
          : []),
      ]
}

/** Sucker deployment config for one chain, sharing ONE salt so peers pair.
 * Unlinked or single-chain launches pass empty configurations. */
function suckerConfigFor(
  plan: LaunchPlan,
  chainId: JBChainId,
  salt: `0x${string}`,
) {
  if (!plan.linkChains || plan.chains.length < 2) {
    return { deployerConfigurations: [], salt }
  }
  const config = parseSuckerDeployerConfig(
    chainId,
    plan.chains as JBChainId[],
    bridgeAssetsFor(plan),
    { version: 6, bridge: plan.bridge },
  )
  return {
    // version 6 always yields the peer'd shape; the SDK type is a v5|v6
    // union so narrow it here.
    deployerConfigurations: config.deployerConfigurations as readonly {
      deployer: Address
      peer: `0x${string}`
      mappings: readonly {
        localToken: Address
        minGas: number
        remoteToken: `0x${string}`
      }[]
    }[],
    salt,
  }
}

/** Whether this context uses the stage's USDC-specific payout config
 *  (only when BOTH standard tokens are accepted). */
function usesUsdcConfig(
  plan: LaunchPlan,
  token: Address,
  chainId: JBChainId,
): boolean {
  return (
    plan.accounting.custom === null &&
    plan.accounting.tokens.length > 1 &&
    token.toLowerCase() === USDC_ADDRESSES[chainId].toLowerCase()
  )
}

/**
 * The cash out tax a project stage encodes. Routing EVERY accepted token's funds
 * (unlimited payout limit on each) leaves no surplus for cash outs, so they stay
 * formally disabled in that mode. One token capped at fixed amounts, or flexible
 * (surplus allowance), leaves surplus intact. Read by the encoder and the launch review.
 */
export function projectStageCashOutTaxRate(
  plan: LaunchPlan,
  stage: StageRules,
  contexts: readonly { token: Address }[],
  chainId: JBChainId,
): number {
  return routesAllFunds(
    stage.payouts,
    contexts.map(ctx => payoutLimitFor(plan, stage, ctx.token, chainId) === null),
  )
    ? CASH_OUTS_OFF
    : (stage.cashOutTaxRate ?? CASH_OUTS_OFF)
}

/**
 * The owner's surplus allowance in an accounting context of `decimals`, or null for
 * unlimited. The single amount means "this much in each context's own currency": it is
 * re-denominated from the form's parse decimals into the context's.
 */
export function surplusAllowanceFor(
  plan: LaunchPlan,
  stage: StageRules,
  decimals: number,
): bigint | null {
  return stage.surplusAllowanceAmount === null
    ? null
    : scaleDecimals(stage.surplusAllowanceAmount, planAmountDecimals(plan.accounting), decimals)
}

export function payoutSplitsFor(
  plan: LaunchPlan,
  stage: StageRules,
  token: Address,
  chainId: JBChainId,
): SplitConfig[] {
  return usesUsdcConfig(plan, token, chainId)
    ? stage.payoutSplitsUsdc
    : stage.payoutSplits
}

export function payoutLimitFor(
  plan: LaunchPlan,
  stage: StageRules,
  token: Address,
  chainId: JBChainId,
): bigint | null {
  return usesUsdcConfig(plan, token, chainId)
    ? stage.payoutLimitAmountUsdc
    : stage.payoutLimitAmount
}

/**
 * Encode already-pinned store items for JB721TiersHook.adjustTiers.
 *
 * This is deliberately shared by project launch and the live Shop editor so
 * stocking an existing collection cannot drift from the tier encoding used
 * when that collection was deployed.
 */
export function build721TierConfigs(
  items: StoreItem[],
  chainId: JBChainId,
  /** The shop locks new voting items: paid items are added with no voting power. */
  noVotes = false,
) {
  return tierConfigs(items, chainId, false, noVotes)
}

function tierConfigs(items: StoreItem[], chainId: JBChainId, historicalStore: boolean, noVotes = false) {
  // Tiers must be sorted by category ascending; per-chain supply overrides
  // pick this chain's number (null = unlimited here).
  return [...items]
    .sort((a, b) => a.category - b.category)
    .map(item => {
      const supply =
        chainId in item.perChainSupply
          ? item.perChainSupply[chainId]
          : item.supply
      if (!historicalStore && !reservedSupplyOk(supply, item.reserveFrequency)) {
        throw new Error("Reserved inventory needs at least 2 items on every selected chain.")
      }
      return {
        price: item.price,
        initialSupply: supply ?? TIER_UNLIMITED_SUPPLY,
        votingUnits: historicalStore ? item.votingUnits : 0,
        reserveFrequency: item.reserveFrequency,
        reserveBeneficiary: item.reserveBeneficiary ?? zeroAddress,
        encodedIpfsUri: item.encodedIpfsUri,
        category: item.category,
        discountPercent: item.discountPercent,
        flags: {
          allowOwnerMint: item.flags.allowOwnerMint,
          // Each item keeps its own beneficiary: as a default, the last item's
          // would take every item's reserves.
          useReserveBeneficiaryAsDefault: false,
          transfersPausable: item.flags.transfersPausable,
          // An item's price is its voting power unless it carries explicit units. Zero explicit
          // units is how a paid item joins a shop that locks new voting items.
          useVotingUnits: (historicalStore && item.votingUnits > 0) || (noVotes && item.price > 0n),
          cantBeRemoved: item.flags.cantBeRemoved,
          cantIncreaseDiscountPercent: !item.flags.ownerCanEditDiscount,
          cantBuyWithCredits: !item.flags.allowCredits,
        },
        splitPercent: item.splitPercent,
        // Per-chain recipients when the create flow supplied them; otherwise `splits`, which
        // the caller already resolved for this chain.
        splits: toJbSplits(item.perChainSplits?.[chainId] ?? item.splits),
      }
    })
}

/** The tiered-721 hook config shared by both deploy flavors. */
function build721HookConfig(
  store: LaunchPlan['store'],
  projectUri: string,
  accounting: AccountingConfig,
  chainId: JBChainId,
  historicalStore = false,
) {
  // Tier pricing: a standard currency, or the custom accounting token
  // itself (token-keyed id, its own decimals — no feed needed).
  //
  // Refuse the combination the fallback would silently mis-encode: 'token'
  // without a custom accounting token has nothing to price against, and
  // dropping through to ETH/18 turns "10 TOKEN" into 10 ETH.
  if (store.currency === 'token' && !accounting.custom) {
    throw new Error(
      'Shop items are priced in the project token, but no custom accounting token is configured. Pick ETH or USD pricing.',
    )
  }
  const pricing = resolve721PricingContext(
    store.currency === 'token' && accounting.custom
      ? {
          currency: tokenCurrencyId(accounting.custom.address),
          decimals: accounting.custom.decimals,
        }
      : store.currency === 'usd'
        ? { currency: BASE_CURRENCY_USD }
        : { currency: BASE_CURRENCY_ETH },
  )
  const tiers = tierConfigs(store.items, chainId, historicalStore)
  return {
    name: store.name,
    symbol: store.symbol,
    baseUri: 'ipfs://',
    tokenUriResolver: zeroAddress,
    contractUri: projectUri,
    tiersConfig: {
      tiers,
      currency: pricing.currency,
      decimals: pricing.decimals,
    },
    flags: {
      noNewTiersWithReserves: store.noNewTiersWithReserves,
      noNewTiersWithVotes: store.noNewTiersWithVotes,
      noNewTiersWithOwnerMinting: store.noNewTiersWithOwnerMinting,
      preventOverspending: store.preventOverspending,
      issueTokensForSplits: store.issueTokensForSplits,
    },
  }
}

/**
 * Pull the new project id from the canonical controller's LaunchProject log.
 */
export function projectIdFromReceipt(
  receipt: TransactionReceipt,
  chainId: JBChainId,
): number | null {
  const projectId = projectIdFromLaunchLogs(receipt.logs, { chainId })
  if (projectId === null || projectId > BigInt(Number.MAX_SAFE_INTEGER)) {
    return null
  }
  return Number(projectId)
}


/** Release a failed non-idempotent launch only after its receipt is finalized
 * and canonical. Without Safe inner-failure proof, authenticate the original
 * direct wallet call too: old journals may have discarded a Safe proposal hash. */
export async function requireFinalizedLaunchFailure(
  client: Pick<PublicClient, 'getTransaction' | 'getBlock'>,
  receipt: Pick<TransactionReceipt, 'status' | 'transactionHash' | 'blockNumber' | 'blockHash'>,
  hash: Hex,
  direct?: Omit<Parameters<typeof buildLaunchRequest>[0], 'creationFee' | 'owner'> & { account: Address },
): Promise<void> {
  const held = 'The original launch failure is not yet verified and finalized. Keep its saved request and check again.'
  if (receipt.transactionHash.toLowerCase() !== hash.toLowerCase()) throw new Error(held)
  if (direct) {
    const tx = await client.getTransaction({ hash })
    try { launchCallForRecovery({ ...direct, owner: direct.account }, tx) }
    catch { throw new Error(held) }
    if (receipt.status !== 'reverted' || tx.hash.toLowerCase() !== hash.toLowerCase() ||
        tx.chainId !== direct.chainId || tx.blockHash !== receipt.blockHash ||
        tx.from.toLowerCase() !== direct.account.toLowerCase()) {
      throw new Error(held)
    }
  }
  // Load the existing finalized-block proof only when a failed launch needs a retry.
  const { atCanonicalFinalizedBlock } = await import('@bananapus/nana-sdk-core/review/relayr')
  const proof = await atCanonicalFinalizedBlock(client, async finalized => {
    if (finalized < receipt.blockNumber) return false
    const block = await client.getBlock({ blockNumber: receipt.blockNumber })
    return Boolean(block.hash && block.hash.toLowerCase() === receipt.blockHash.toLowerCase())
  })
  if (!proof?.value) throw new Error(held)
}
