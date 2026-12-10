import { MAX_TOKEN_SYMBOL_LENGTH, normalizeProjectTokenSymbol } from './project-token-symbol'
import { readWalletSplit } from '@/lib/splits-types'
import type { DraftItem } from '@/components/create/StoreEditor'
import type { DraftSplit } from '@/components/create/SplitsEditor'
import type { DraftStage } from '@/components/create/stage-draft'
import type { ApprovalDeadline, TreasuryCurrency } from '@/lib/launch'

/**
 * This form's own draft: the wizard state saved in the browser. Reading it
 * whitelists known fields and caps array sizes. Files are the shared `.jb`
 * format, written and read in `jb-draft.ts`; images travel as pinned URIs.
 */

export const DRAFT_KEY = 'jbm-create-draft'

export type CreateDraft = {
  v: 1 | 2
  flavor: 'simple' | 'project' | 'revnet'
  /** Inactive editable rules survive selecting the fixed Simple preset. */
  savedRules?: Partial<Record<'project' | 'revnet', DraftRules>>
  name: string
  ticker: string
  tagline: string
  description: string
  payNotice: string
  tags: string[]
  /** Pinned when chosen, so a draft carries its images. '' = none. */
  logoUri: string
  coverUri: string
  links: Record<string, string>
  owner: string
  ownerPerChain: Record<number, string>
  /** Omitted by legacy drafts, which retain their existing address behavior. */
  authorityMode?: 'create' | 'existing'
  authoritySigners?: string[]
  authorityThreshold?: number
  /** Attach the any-token router terminal. Revnets always do. */
  allowAnyToken: boolean
  approvalCustom: string
  approvalPerChain: Record<number, string>
  accepts: TreasuryCurrency[]
  customAddress: string
  issuanceBase: 'eth' | 'usd' | null
  /** Link the chains with suckers. Only applies above one chain. */
  linkChains: boolean
  bridge: 'ccip' | 'native' | 'both'
  chains: number[]
  stages: DraftStage[]
  afterMode: 'wait' | 'terminal' | 'cycle'
  approvalDeadline: ApprovalDeadline
  storeCurrency: 'eth' | 'usd' | 'token' | null
  storeConfig: {
    collectionName: string
    collectionSymbol: string
    preventOverspending: boolean
    noNewTiersWithReserves: boolean
    noNewTiersWithVotes: boolean
    noNewTiersWithOwnerMinting: boolean
    issueTokensForSplits: boolean
    itemsRedeem: boolean
    operatorCanAdjustTiers: boolean
    operatorCanUpdateMetadata: boolean
    operatorCanMint: boolean
    operatorCanIncreaseDiscount: boolean
  }
  storeCategories: { id: number; name: string }[]
  items: Omit<DraftItem, 'mediaFile' | 'mediaPreview'>[]
}

export type DraftRules = Pick<
  CreateDraft,
  | 'stages'
  | 'issuanceBase'
  | 'afterMode'
  | 'approvalDeadline'
  | 'approvalCustom'
  | 'approvalPerChain'
>

export function draftFileName(name: string): string {
  const slug =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'project'
  return `${slug}.jb`
}

function sanitizeChainMap(source: unknown): Record<number, string> {
  const target: Record<number, string> = {}
  if (source && typeof source === 'object' && !Array.isArray(source)) {
    for (const [k, v] of Object.entries(source).slice(0, 16)) {
      const id = Number(k)
      if (Number.isInteger(id) && typeof v === 'string')
        target[id] = v.slice(0, 64)
    }
  }
  return target
}

const str = (v: unknown, max: number): string =>
  typeof v === 'string' ? v.slice(0, max) : ''
const bool = (v: unknown): boolean => v === true
const numStr = (v: unknown, max = 20): string =>
  typeof v === 'string' ? v.slice(0, max) : typeof v === 'number' ? String(v) : ''

function sanitizeSplit(raw: unknown, legacyCaller = false): DraftSplit {
  const s = (raw ?? {}) as Record<string, unknown>
  const recipient = str(s.recipient, 64)
  const perChain = sanitizeChainMap(s.perChain)
  const kind = s.kind === 'project' || s.kind === 'hook' || s.kind === 'caller'
    ? s.kind : s.kind === 'sticky' ? 'hook' : 'address'
  // Only pre-v2 core wallet rows used a zero address for the distribution caller.
  // A new draft with an invalid wallet must remain invalid after reload.
  const wallet = legacyCaller && kind === 'address' ? readWalletSplit(recipient, perChain) : null
  const callerOn = Array.isArray(s.callerOn) && kind === 'address'
    ? [...new Set(s.callerOn.filter(id => Number.isSafeInteger(id) && id > 0).slice(0, 16))] : []
  return {
    id: crypto.randomUUID(),
    value: numStr(s.value, 10),
    kind,
    recipient,
    projectId: numStr(s.projectId, 11),
    beneficiary: str(s.beneficiary, 64),
    perChain,
    ...(callerOn.length ? { callerOn } : {}),
    ...wallet,
    perChainBeneficiary: sanitizeChainMap(s.perChainBeneficiary),
    perChainAmount: sanitizeChainMap(s.perChainAmount),
    perChainOpen: false,
    hookKind:
      s.kind === 'sticky' || s.hookKind === 'sticky'
        ? 'sticky'
        : s.hookKind === 'custom'
          ? 'custom'
          : 'fundmarket',
    hookAddress: str(s.hookAddress, 64),
    preferAddToBalance: bool(s.preferAddToBalance),
    lockedUntil: str(s.lockedUntil, 20),
    stickyGroup: s.stickyGroup === 'tenure' ? 'tenure' : 'all',
    stickyMinWeeks: numStr(s.stickyMinWeeks, 3),
    stickyMaxWeeks: numStr(s.stickyMaxWeeks, 3),
  }
}

function sanitizeStage(raw: unknown, legacyCaller: boolean): DraftStage {
  const s = (raw ?? {}) as Record<string, unknown>
  const powers = (s.powers ?? {}) as Record<string, unknown>
  return {
    id: crypto.randomUUID(),
    durationValue: numStr(s.durationValue, 12) || '0',
    customDuration: numStr(s.customDuration, 6),
    customUnit: ['hours', 'days', 'weeks', 'years'].includes(
      s.customUnit as string,
    )
      ? (s.customUnit as DraftStage['customUnit'])
      : 'days',
    scheduleOn: bool(s.scheduleOn),
    schedule: str(s.schedule, 32),
    issuanceRate: numStr(s.issuanceRate, 15),
    cutOn: bool(s.cutOn),
    cutPct: numStr(s.cutPct, 5),
    cutFreqDays: numStr(s.cutFreqDays, 5) || '30',
    daysAfter: numStr(s.daysAfter, 5) || '30',
    startMode: s.startMode === 'date' ? 'date' : 'cycles',
    startCycles: numStr(s.startCycles, 5) || '1',
    startDate: str(s.startDate, 32),
    reservedPct: numStr(s.reservedPct, 5) || '0',
    reservedSplits: (Array.isArray(s.reservedSplits) ? s.reservedSplits : [])
      .slice(0, 100)
      .map(row => sanitizeSplit(row, legacyCaller)),
    payouts: ['none', 'flexible', 'routed'].includes(s.payouts as string)
      ? (s.payouts as DraftStage['payouts'])
      : 'none',
    routedMode: s.routedMode === 'amounts' ? 'amounts' : 'all',
    payoutSplits: (Array.isArray(s.payoutSplits) ? s.payoutSplits : [])
      .slice(0, 100)
      .map(row => sanitizeSplit(row, legacyCaller)),
    routedModeUsdc: s.routedModeUsdc === 'amounts' ? 'amounts' : 'all',
    payoutSplitsUsdc: (Array.isArray(s.payoutSplitsUsdc)
      ? s.payoutSplitsUsdc
      : []
    )
      .slice(0, 100)
      .map(row => sanitizeSplit(row, legacyCaller)),
    holdFees: bool(s.holdFees),
    surplusCapOn: bool(s.surplusCapOn),
    surplusAmount: numStr(s.surplusAmount, 20),
    routedSurplusOn: bool(s.routedSurplusOn),
    cashOuts: bool(s.cashOuts),
    cashOutTax:
      typeof s.cashOutTax === 'number' &&
      Number.isInteger(s.cashOutTax) &&
      s.cashOutTax >= 0 &&
      s.cashOutTax < 10_000
        ? s.cashOutTax
        : 0,
    taxCustomOn: bool(s.taxCustomOn),
    taxCustomPct: numStr(s.taxCustomPct, 5),
    ownerMinting: bool(s.ownerMinting),
    acceptPayments: s.acceptPayments === undefined ? true : bool(s.acceptPayments),
    pauseCreditTransfers: bool(s.pauseCreditTransfers),
    pause721Transfers: bool(s.pause721Transfers),
    metadataExtra:
      typeof s.metadataExtra === 'number' &&
      Number.isInteger(s.metadataExtra) &&
      s.metadataExtra >= 0 &&
      s.metadataExtra <= 0x3fff
        ? s.metadataExtra
        : 0,
    autoIssuances: (Array.isArray(s.autoIssuances) ? s.autoIssuances : [])
      .slice(0, 100)
      .map(raw => {
        const a = (raw ?? {}) as Record<string, unknown>
        return {
          id: crypto.randomUUID(),
          count: numStr(a.count, 15),
          address: str(a.address, 64),
          // The row's mint chain survives import verbatim; a chainId that
          // isn't in the selected chain set falls back to the first
          // selected chain at encode (autoIssuanceMintChain).
          chainId:
            typeof a.chainId === 'number' &&
            Number.isSafeInteger(a.chainId) &&
            a.chainId > 0
              ? a.chainId
              : null,
          perChain: sanitizeChainMap(a.perChain),
        }
      }),
    powers: {
      setTerminals: bool(powers.setTerminals),
      setController: bool(powers.setController),
      terminalMigration: bool(powers.terminalMigration),
      setCustomToken: bool(powers.setCustomToken),
      addAccountingContext: bool(powers.addAccountingContext),
      addPriceFeed: bool(powers.addPriceFeed),
    },
    expanded: false,
    open: {},
  }
}

function sanitizeItem(raw: unknown): Omit<DraftItem, 'mediaFile' | 'mediaPreview'> {
  const s = (raw ?? {}) as Record<string, unknown>
  return {
    id: crypto.randomUUID(),
    name: str(s.name, 100),
    price: numStr(s.price, 20),
    supply: numStr(s.supply, 9),
    description: str(s.description, 1000),
    mediaUri: str(s.mediaUri, 500),
    mediaType: str(s.mediaType, 100),
    // Truncating a discount can turn an invalid input into a different valid price.
    discountPct: numStr(s.discountPct, Infinity),
    reserveN: numStr(s.reserveN, 5),
    reserveBeneficiary: str(s.reserveBeneficiary, 64),
    splits: (Array.isArray(s.splits) ? s.splits : [])
      .slice(0, 100)
      .map(row => sanitizeSplit(row)),
    category:
      Number.isInteger(Number(s.category)) && Number(s.category) >= 0
        ? Number(s.category)
        : 0,
    votingUnits: numStr(s.votingUnits, 10),
    allowOwnerMint: bool(s.allowOwnerMint),
    transfersPausable: bool(s.transfersPausable),
    cantBeRemoved: bool(s.cantBeRemoved),
    allowCredits: s.allowCredits === undefined ? true : bool(s.allowCredits),
    ownerCanEditDiscount:
      s.ownerCanEditDiscount === undefined ? true : bool(s.ownerCanEditDiscount),
    perChainSupply: sanitizeChainMap(s.perChainSupply),
    perChainSupplyOpen: false,
    moreOpen: false,
  }
}

function sanitizeRules(d: Record<string, unknown>, legacyCaller: boolean): DraftRules {
  const stages = (Array.isArray(d.stages) ? d.stages : []).map(stage => sanitizeStage(stage, legacyCaller))
  if (stages.length === 0) throw new Error('No stages found in that file.')
  stages[0].expanded = true
  return {
    stages,
    approvalCustom: str(d.approvalCustom, 64),
    approvalPerChain: sanitizeChainMap(d.approvalPerChain),
    issuanceBase:
      d.issuanceBase === 'eth' ? 'eth' : d.issuanceBase === 'usd' ? 'usd' : null,
    afterMode: ['wait', 'terminal', 'cycle'].includes(d.afterMode as string)
      ? (d.afterMode as CreateDraft['afterMode'])
      : 'wait',
    // 'custom' belongs here: it's a legal ApprovalDeadline the wizard and the
    // project exporter both produce. Dropping it rewrote a configured
    // JBRulesetApprovalHook to a 1-day deadline on every round trip — including
    // the localStorage rehydrate that runs on page load.
    approvalDeadline: [
      'none',
      '3hours',
      '1day',
      '3days',
      '7days',
      'custom',
    ].includes(d.approvalDeadline as string)
      ? (d.approvalDeadline as ApprovalDeadline)
      : '1day',
  }
}

function sanitizeSavedRules(source: unknown, legacyCaller: boolean): CreateDraft['savedRules'] {
  if (!source || typeof source !== 'object' || Array.isArray(source)) return
  const savedRules: NonNullable<CreateDraft['savedRules']> = {}
  for (const flavor of ['project', 'revnet'] as const) {
    const raw = (source as Record<string, unknown>)[flavor]
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
    const rules = raw as Record<string, unknown>
    if (!Array.isArray(rules.stages) || rules.stages.length === 0) continue
    savedRules[flavor] = sanitizeRules({ ...rules, stages: rules.stages.slice(0, 100) }, legacyCaller)
  }
  // An explicit empty map marks a normalized draft with no saved edits.
  return Object.keys(source).length === 0 || Object.keys(savedRules).length > 0
    ? savedRules
    : undefined
}

/** Parse a saved draft into a sanitized one, or throw a friendly error.
 *  Every field is whitelisted; arrays are capped. */
export function parseDraft(text: string): CreateDraft {
  if (text.length > 2_000_000) throw new Error('That file is too large.')
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new Error("That doesn't look like a .jb file.")
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error("That doesn't look like a .jb file.")
  }
  const d = raw as Record<string, unknown>
  if (!Array.isArray(d.stages) || typeof d.name !== 'string') {
    throw new Error('No Juicebox draft found in that file.')
  }
  const links: Record<string, string> = {}
  const rawLinks = (d.links ?? {}) as Record<string, unknown>
  for (const key of [
    'infoUri',
    'twitter',
    'discord',
    'telegram',
    'whatsapp',
    'instagram',
  ]) {
    links[key] = str(rawLinks[key], 300)
  }
  const rules = sanitizeRules(d, d.v === 1)
  const savedRules = sanitizeSavedRules(d.savedRules, d.v === 1)
  const customAddress = str(d.customAddress, 64)
  const flavor = d.flavor === 'simple' ? 'simple' : d.flavor === 'revnet' ? 'revnet' : 'project'
  // A simple project always keeps an owner: a saved "no owner" becomes the launching wallet.
  const ownerless =
    flavor === 'simple' && str(d.owner, 64).trim().toLowerCase() === PERMANENTLY_DISABLED_AUTHORITY
  return {
    v: 2,
    flavor,
    ...(savedRules ? { savedRules } : {}),
    name: str(d.name, 100),
    ticker: normalizeProjectTokenSymbol(d.ticker),
    tagline: str(d.tagline, 100),
    description: str(d.description, 10000),
    payNotice: str(d.payNotice, 1000),
    tags: (Array.isArray(d.tags) ? d.tags : [])
      .filter((t): t is string => typeof t === 'string')
      .map(t => t.slice(0, 30))
      .slice(0, 3),
    logoUri: str(d.logoUri, 500),
    coverUri: str(d.coverUri, 500),
    links,
    owner: ownerless ? '' : str(d.owner, 64),
    ownerPerChain: ownerless ? {} : sanitizeChainMap(d.ownerPerChain),
    authorityMode: d.authorityMode === 'create' ? 'create' : 'existing',
    // Preserve invalid policies as invalid form input. Never truncate a signer
    // set into a different, launchable Safe or silently change its threshold.
    authoritySigners: Array.isArray(d.authoritySigners) &&
      d.authoritySigners.length >= 2 && d.authoritySigners.length <= 20
      ? d.authoritySigners.map(owner => str(owner, 64))
      : ['', '', ''],
    authorityThreshold: d.authorityThreshold === undefined ? 2 :
      typeof d.authorityThreshold === 'number' &&
      Number.isInteger(d.authorityThreshold) && d.authorityThreshold >= 1 &&
      d.authorityThreshold <= 20
      ? d.authorityThreshold
      : 0,
    // Both launch-shape levers default ON when a file omits them: that's the
    // wizard's own default, so a hand-written or truncated .jb lands on the
    // configuration the create flow describes rather than a quieter one.
    // Only a literal `true` reads as on, so any present-but-not-true value
    // turns the lever off rather than inheriting the default.
    allowAnyToken: d.allowAnyToken === undefined ? true : bool(d.allowAnyToken),
    accepts: ((): TreasuryCurrency[] => {
      const accepts = (Array.isArray(d.accepts) ? d.accepts : ['eth'])
        .filter((t): t is TreasuryCurrency => t === 'eth' || t === 'usdc')
        .slice(0, 2)
      return accepts.length ? accepts : ['eth']
    })(),
    customAddress,
    linkChains: d.linkChains === undefined ? true : bool(d.linkChains),
    bridge: d.bridge === 'native' || d.bridge === 'both' ? d.bridge : 'ccip',
    chains: (Array.isArray(d.chains) ? d.chains : [])
      .filter(c => Number.isInteger(c))
      .slice(0, 16) as number[],
    ...rules,
    // 'token' prices shop items in the custom accounting token. Without one
    // the encoder has no token to price against and falls back to ETH at 18
    // decimals — "10 TOKEN" would launch as 10 ETH — so it only survives
    // alongside a custom token.
    storeCurrency:
      d.storeCurrency === 'usd'
        ? 'usd'
        : d.storeCurrency === 'eth'
          ? 'eth'
          : d.storeCurrency === 'token' && customAddress !== ''
            ? 'token'
            : null,
    storeConfig: (() => {
      const c = (d.storeConfig ?? {}) as Record<string, unknown>
      return {
        collectionName: str(c.collectionName, 100),
        collectionSymbol: str(c.collectionSymbol, MAX_TOKEN_SYMBOL_LENGTH),
        preventOverspending: bool(c.preventOverspending),
        noNewTiersWithReserves: bool(c.noNewTiersWithReserves),
        noNewTiersWithVotes: bool(c.noNewTiersWithVotes),
        noNewTiersWithOwnerMinting: bool(c.noNewTiersWithOwnerMinting),
        issueTokensForSplits: bool(c.issueTokensForSplits),
        itemsRedeem: bool(c.itemsRedeem),
        operatorCanAdjustTiers:
          c.operatorCanAdjustTiers === undefined
            ? true
            : bool(c.operatorCanAdjustTiers),
        operatorCanUpdateMetadata:
          c.operatorCanUpdateMetadata === undefined
            ? true
            : bool(c.operatorCanUpdateMetadata),
        operatorCanMint:
          c.operatorCanMint === undefined ? true : bool(c.operatorCanMint),
        operatorCanIncreaseDiscount:
          c.operatorCanIncreaseDiscount === undefined
            ? true
            : bool(c.operatorCanIncreaseDiscount),
      }
    })(),
    storeCategories: (Array.isArray(d.storeCategories) ? d.storeCategories : [])
      .slice(0, 255)
      .flatMap(raw => {
        const c = (raw ?? {}) as Record<string, unknown>
        const id = Number(c.id)
        const name = str(c.name, 40)
        return Number.isInteger(id) && id > 0 && name
          ? [{ id, name }]
          : []
      }),
    items: (Array.isArray(d.items) ? d.items : [])
      .slice(0, 100)
      .map(sanitizeItem),
  }
}

/** The recursive key/type structure of a value — ids and other values are
 *  ignored so sanitizer-regenerated ids don't false-positive. */
function shapeOf(value: unknown): unknown {
  if (Array.isArray(value)) return value.length ? [shapeOf(value[0])] : []
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map(key => [key, shapeOf((value as Record<string, unknown>)[key])]),
    )
  }
  return typeof value
}

/** Dev-only: warn when a built draft doesn't survive its own sanitizer —
 *  i.e. a field was added to the wizard state but not whitelisted in
 *  parseDraft, so it would silently drop from .jb export/import. */
export function warnOnDraftDrift(draft: CreateDraft) {
  if (process.env.NODE_ENV === 'production') return
  try {
    const cycled = parseDraft(JSON.stringify(draft))
    const before = JSON.stringify(shapeOf(draft))
    const after = JSON.stringify(shapeOf(cycled))
    if (before !== after) {
      console.warn(
        '.jb draft drift: a wizard field does not round-trip through parseDraft. Add it to the whitelist.',
        { built: draft, roundTripped: cycled },
      )
    }
  } catch (error) {
    console.warn('.jb draft drift: the built draft fails parseDraft.', error)
  }
}

/** The owner address that means "no one can change this project". */
export const PERMANENTLY_DISABLED_AUTHORITY = '0xdead000000000000000000000000000000000000'

function deriveSymbol(name: string): string {
  const words = name
    .toUpperCase()
    .split(/[^A-Z0-9]+/)
    .filter(Boolean)
  const initials = words.map((w) => w[0]).join('')
  const symbol = (initials.length >= 2 ? initials : (words[0] ?? '')).slice(0, 8)
  return symbol || 'ITEMS'
}

/** The shop collection's name and symbol as launched: what was typed, else taken from the project. */
export function storeIdentity(from: {
  flavor: CreateDraft['flavor']
  name: string
  ticker: string
  storeConfig: Pick<CreateDraft['storeConfig'], 'collectionName' | 'collectionSymbol'>
}): { name: string; symbol: string } {
  return {
    name: from.storeConfig.collectionName.trim() || from.name.trim(),
    symbol:
      from.storeConfig.collectionSymbol.trim() ||
      (from.flavor === 'revnet' ? from.ticker.trim() : '') ||
      deriveSymbol(from.name),
  }
}
