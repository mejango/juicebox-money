"use client";

import { useAuthorityFeedback } from '@/hooks/useAuthorityFeedback'
import { showsRelayrPayment } from '@/components/ui/RelayrPaymentProgress'
import { PaymentProcessingArtwork } from './PaymentProcessingArtwork'
import { SavedAuthorityProgress, destinationSteps } from './SavedAuthorityProgress'
import { rulesetExtraHook, rulesetShop } from "@/lib/ruleset-data-hook";
import { missingFeedsLabel, probeFeedPairs } from "@/lib/feed-reachability";
import { DurationSelect } from "@/components/create/DurationSelect";
import { durationFields, durationFieldsSeconds, type DurationFields } from "@/components/create/stage-draft";
import { destinationJournal } from "@/lib/destination-journal";
import {
  JBCoreContracts,
  JBOmnichainDeployerContracts,
  JBRouterTerminalContracts,
  SPLITS_TOTAL_PERCENT,
  USDC_ADDRESSES,
  NATIVE_TOKEN,
  jbV6ContractAddress,
  jbControllerAbi,
  jbDirectoryAbi,
  jbFundAccessLimitsAbi,
  jbProjectsAbi,
  jbSplitsAbi,
  type JBChainId,
} from "@bananapus/nana-sdk-core";
import {
  JBPermissionIdsV6,
  RESERVED_TOKEN_SPLIT_GROUP_ID,
  build721RulesetMetadata,
  decode721RulesetMetadata,
  getAccountingContexts,
  getCurrentRuleset,
  getUpcomingRuleset,
  hasPermissions,
  payoutSplitGroupId,
  requiredFeedPairs,
  v6Address,
  type JBAccountingContext,
  type JBRulesetConfig,
} from "@bananapus/nana-sdk-core/v6";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState, type ReactNode } from "react";
import {
  formatUnits,
  parseEther,
  parseUnits,
  zeroAddress,
  type Address,
  type PublicClient,
} from "viem";
import { usePublicClient, useReadContract } from "wagmi";
import { ModalShell } from "@/components/ui/ModalShell";
import { TxProgress, type TxConfirmRow } from "@/components/ui/TxProgress";
import { TxError } from "@/components/ui/TxError";
import { ChainPillButton } from "@/components/ui/ChainPillButton";
import { RelayrDiscard } from "@/components/RelayrDiscard";
import { RelayrStartOver } from "@/components/StartOver";
import { FormCardSkeleton } from "@/components/LoadingSkeletons";
import { useUnmountSignal } from "@/hooks/useUnmountSignal";
import { useWallet } from "@/hooks/useWallet";
import { useViewedAccount } from "@/hooks/useViewedAccount";
import { clientFor, runAuthorityCalls, safeOutcomeMessage, type AuthorityCall, type AuthorityProgress, type AuthorityResult } from "@/lib/authority";
import { FlowError } from "@/lib/errors";
import { readAuthorityIdentity } from "@bananapus/nana-sdk-core/safe";
import { fence, type TabLocks } from "@/lib/tab-locks";
import { assertLocksHeld, keepOutcome } from "@bananapus/nana-sdk-core/review/locks";
import { loadRelayrPendingSession, relayrCallsScope, RELAYR_REQUEST_REFRESH_SECONDS } from "@/lib/relayr";
import { relayrDestinationHash, relayrRecordChain, relayrSupportsChain, relayrSupportsChains } from "@bananapus/nana-sdk-core/review/relayr";
import {
  billionthsToPct,
  cashOutTaxValue,
  formatDateTime,
  formatDuration,
  toLocalDateTimeInput,
} from "@/lib/format";
import { explorerTxUrl } from "@/lib/chainDisplay";
import { AddButton, OptionRow, TaxValueInput } from "@/components/create/ui";
import { safeAccountQueryOptions } from "@/lib/safe-account-query";
import { invalidateConfirmedPreparation, invalidateProjectPreparation } from "@/lib/preparation-query";
import type { RawSplit } from "@/lib/splits-types";
import { tokenSymbol } from "@/lib/token-symbol";
import { buildQueueRulesetsAuthorityCall, omnichainCarriedRulesetId, type OmnichainExtraHook } from "@/lib/transaction-builders";
import { assertRulesetReceiptOrder } from "@/lib/ruleset-receipt";
import { RULESET_LABELS } from "@/lib/ruleset-labels";
import { chainName } from "@/lib/urn";
import { requireLinkedPairs } from "@/lib/sucker-group";
import {
  approvalStatusLabel,
  planRulesetQueue,
  type QueueAction,
  type QueueActionOption,
  type RulesetQueuePlan,
} from "@/lib/ruleset-queue";
import { ConceptTerm } from "@/components/project/ConceptTerm";
import { PROTOCOL_CONCEPTS } from "@/lib/protocol-concepts";
import { DateTimeField } from "@/components/ui/DateTimeField";
import {
  FOREVER_SECONDS,
  deadlineSecondsForHook,
  deriveQueuedStartFrom,
  DEADLINE_LABELS,
  deadlineForHook,
  deadlineHookAddress,
  knownDeadlineSeconds,
  type ApprovalDeadline,
  orderedRulesetSchedule,
  SCHEDULE_PREPARATION_SECONDS,
  LAUNCH_START_DELAY_SECONDS,
  type FeedPair,
} from "@/lib/launch";

/** Payout amounts at/above this are treated as "no limit" (unlimited). */
const UNLIMITED_FLOOR = 2n ** 200n;
/** The value queued for an unlimited payout limit (uint224 max). */
const UNLIMITED_PAYOUT = 2n ** 224n - 1n;
/** ETH base currency id. */
const BASE_ETH = 1;
const BASE_USD = 2;
const QUEUE_PREPARATION_KEYS = ["queueRulesetPrefill", "queueRulesetDestinations"];
/** uint16 max — the ceiling for reservedPercent / cashOutTaxRate. */
const PERCENT_OUT_OF_10000_MAX = 10_000;

type CurrencyAmount = { amount: bigint; currency: number };

/** One accounting token with its live payout limit / surplus allowance. */
type TokenAccess = {
  ctx: JBAccountingContext;
  symbol: string;
  payoutLimits: readonly CurrencyAmount[];
  surplusAllowances: readonly CurrencyAmount[];
};

/** How the owner wants each token's payout limit set going forward. */
type LimitDraft = {
  token: Address;
  symbol: string;
  /** Payout limits in additional currencies that this one-value-per-token editor can't model. */
  unrepresentableLimits?: readonly CurrencyAmount[];
  decimals: number;
  /** The currency the limit is denominated in (carried from current). */
  currency: number;
  mode: "unlimited" | "limited" | "none";
  /** Human-readable amount (in `decimals`) when mode === 'limited'. */
  amount: string;
  /** Surplus allowances carried forward untouched. */
  surplusAllowances: readonly CurrencyAmount[];
};

/** The editable rule fields, all as strings/bools for form binding. */
type EditorState = {
  /** Duration in seconds; 0 = flexible. */
  duration: number;
  /** Tokens issued per base unit, in human 18-dec terms. */
  weight: string;
  /** Issuance cut per cycle, as a 0-100 percent string. */
  weightCutPct: string;
  /** Reserved share, as a 0-100 percent string. */
  reservedPct: string;
  /** Cash-out tax, as a 0-100 percent string. */
  cashOutTaxPct: string;
  /** What issuance is priced in: 1 ETH, 2 USD, or a token's own currency. */
  baseCurrency: number;
  /** The notice a later rule change must give; "custom" keeps the chain's own contract. */
  notice: ApprovalDeadline;
  pausePay: boolean;
  pauseCreditTransfers: boolean;
  pause721Transfers: boolean;
  holdFees: boolean;
  ownerMustSendPayouts: boolean;
  allowOwnerMinting: boolean;
  allowSetTerminals: boolean;
  allowSetController: boolean;
  allowTerminalMigration: boolean;
  allowSetCustomToken: boolean;
  allowAddAccountingContext: boolean;
  allowAddPriceFeed: boolean;
  limits: LimitDraft[];
};

/** A ruleset queued after the previous one: starts after N of its cycles, or
 *  on a date (snapped up to the previous ruleset's cycle boundary). */
type Follower = {
  id: string;
  rules: EditorState;
  startMode: "cycles" | "date";
  startCycles: string;
  startDate: string;
};
type AfterMode = "wait" | "terminal" | "cycle";

function followerStartOk(f: Follower): boolean {
  if (f.startMode === "date") {
    return !!f.startDate && !Number.isNaN(new Date(f.startDate).getTime());
  }
  const n = Number(f.startCycles);
  return Number.isInteger(n) && n >= 1;
}

/** Pin a batch to explicit parent-derived starts so a pending follower cannot
 *  be replaced by the next entry. Singleton edits retain their queue position. */
export function queueStageStarts({
  parent,
  firstMust,
  stages,
  now,
  latestRulesetId = 0,
  validUntil,
}: {
  parent: { start: number; duration: number; noticeSeconds?: number | null } | null;
  firstMust: number;
  stages: {
    duration: number;
    noticeSeconds?: number | null;
    startMode?: "cycles" | "date";
    startCycles?: string;
    startDate?: string;
  }[];
  now: number;
  latestRulesetId?: number;
  validUntil?: number;
}): { musts: number[]; starts: number[]; validUntil?: number } {
  if (stages.length > 1) {
    if (!parent) throw new Error("The queued ruleset's parent could not be verified. Queue one ruleset at a time.");
    if (validUntil !== undefined && (now >= validUntil || latestRulesetId + 1 > validUntil)) {
      throw new Error("This ruleset schedule has expired. Review a later queue position.");
    }
    const timing = orderedRulesetSchedule({
      parent,
      firstStart: firstMust,
      latestRulesetId,
      queuedAt: now,
      stages: stages.map(stage => ({
        duration: stage.duration,
        noticeSeconds: stage.noticeSeconds,
        ...(stage.startMode === "date"
          ? { mustStartAtOrAfter: stage.startDate ? Math.floor(new Date(stage.startDate).getTime() / 1000) : 0 }
          : { startCycles: Number(stage.startCycles) || 1 }),
      })),
    });
    return validUntil === undefined ? timing : { ...timing, validUntil: Math.min(validUntil, timing.validUntil ?? Infinity) };
  }
  const queuedAt = Math.max(now, latestRulesetId + 1);
  const musts = [firstMust];
  const starts = [
    parent
      ? deriveQueuedStartFrom(parent.start, parent.duration, firstMust || now, queuedAt, parent.noticeSeconds ?? 0)
      : firstMust || now,
  ];
  for (let i = 1; i < stages.length; i++) {
    const prevStart = starts[i - 1];
    const prevDuration = stages[i - 1].duration;
    const st = stages[i];
    let must = 0;
    if (st.startMode === "date") {
      must = st.startDate
        ? Math.floor(new Date(st.startDate).getTime() / 1000)
        : 0;
    } else if (st.startMode === "cycles") {
      const n = Number(st.startCycles) || 1;
      if (n > 1) must = prevStart + n * prevDuration;
    }
    musts.push(must);
    starts.push(deriveQueuedStartFrom(prevStart, prevDuration, must || now, queuedAt + i, stages[i - 1].noticeSeconds ?? 0));
  }
  return { musts, starts };
}

/** The "Afterwards" choice for a timed last ruleset, as an extra stage. */
export function expandAfterwards(
  stages: EditorState[],
  afterMode: AfterMode,
): EditorState[] {
  const last = stages[stages.length - 1];
  const timed = last.duration > 0 && last.duration !== FOREVER_SECONDS;
  if (!timed || afterMode === "cycle") return stages;
  if (afterMode === "terminal") {
    return [...stages, { ...last, duration: FOREVER_SECONDS }];
  }
  return [
    ...stages,
    {
      ...last,
      duration: 0,
      weight: "0",
      pausePay: true,
      limits: last.limits.map((l) => ({ ...l, mode: "none" as const })),
    },
  ];
}

function isWeightValid(weight: string): boolean {
  const n = Number(weight);
  if (weight.trim() === "" || !Number.isFinite(n) || n < 0) return false;
  try {
    if (parseEther(weight.trim()) === 1n) return false;
  } catch {
    return false;
  }
  return true;
}

/** basis-points-of-10000 → a trimmed 0-100 percent string. */
function bpToPct(bp: number): string {
  return String(Number((bp / 100).toFixed(2)));
}
/** 0-100 percent string → 1e9-scaled integer, clamped. */
function pctTo1e9(pct: string): number {
  const n = Number(pct);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(SPLITS_TOTAL_PERCENT, Math.round((n / 100) * 1e9));
}
/** 0-100 percent string → basis-points-of-10000 integer, clamped. 0 (or a
 *  blank field) is a valid share — queuing 0% reserved turns reserving off. */
export function pctToBp(pct: string): number {
  const n = Number(pct);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(PERCENT_OUT_OF_10000_MAX, Math.round(n * 100));
}

/** A cash out tax the field can queue: 100 is cash outs off (JBConstants.MAX_CASH_OUT_TAX_RATE). */
function taxPctOk(pct: string): boolean {
  const n = Number(pct);
  return Number.isFinite(n) && n >= 0 && n <= 100;
}

/**
 * What a fund-access limit is DENOMINATED in. The base currencies (JBCurrencyIds:
 * ETH = 1, USD = 2) name a unit of account, not a token; any other id is the
 * accounting context's own `uint32(tokenAddress)`, which the token's symbol names.
 * Falling through on USD labels a USD-denominated limit with the accounting token
 * ("100 ETH" for a $100 limit) on a config that becomes immutable once queued.
 */
export function currencyLabel(currency: number, symbol: string): string {
  if (currency === BASE_ETH) return "ETH";
  if (currency === BASE_USD) return "USD";
  return symbol;
}

/**
 * Who can queue rules, and through whom. Returns the AUTHORITY the queue call
 * routes through (the account `runAuthorityCalls` simulates and sends as):
 * the owner itself when the connected wallet IS the owner or signs for the
 * owning Safe (the Safe path proposes the exact call through that Safe), the
 * wallet when it holds QUEUE_RULESETS from the owner, and null for everyone
 * else — including while the owner/Safe/permission reads are still pending,
 * so the editor stays hidden rather than flashing for non-editors.
 */
export function queueRulesetAuthority({
  address,
  owner,
  safeSigners,
  hasQueuePermission,
}: {
  address: Address | undefined;
  owner: Address | undefined;
  /** The owning Safe's signers; undefined/empty when the owner is not a Safe. */
  safeSigners: readonly Address[] | undefined;
  hasQueuePermission: boolean | undefined;
}): Address | null {
  if (!address || !owner) return null;
  if (owner.toLowerCase() === address.toLowerCase()) return owner;
  if (
    safeSigners?.some(
      (signer) => signer.toLowerCase() === address.toLowerCase(),
    )
  ) {
    return owner;
  }
  if (hasQueuePermission === true) return address;
  return null;
}

/**
 * Queue new rules for a CUSTOM project (website/ parity: the owner's
 * ruleset editor). Renders nothing for revnets (their stages are fixed) and
 * nothing unless the connected wallet can queue — as the on-chain owner, as
 * a signer of the owning Safe, or as a QUEUE_RULESETS operator — and the
 * project's controller is one jbm can drive.
 *
 * The current, next queued, and queue-tail rulesets are read live with their
 * approval status. The owner chooses whether to replace a still-replaceable
 * queued configuration or append after its final tail; metadata, fund access,
 * and splits are prefilled from that exact source. Each selected chain keeps
 * its own untouched configuration while reviewed edits carry across stages.
 * Per-chain changes and starts are shown before sending
 * `queueRulesetsOf` to the resolved controller through the simulation-first
 * Safe/Relayr authority router (runAuthorityCalls, like EditSplitsFlow).
 */
export function QueueRulesetFlow({
  chainId,
  projectId,
  isRevnet,
  chains = [],
}: {
  chainId: JBChainId;
  projectId: number;
  isRevnet: boolean;
  chains?: readonly (readonly [number, number])[];
}) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const publicClient = usePublicClient({ chainId }) as PublicClient | undefined;
  const { address } = useViewedAccount();

  const { data: owner } = useReadContract({
    abi: jbProjectsAbi,
    address: jbV6ContractAddress[JBCoreContracts.JBProjects][chainId],
    functionName: "ownerOf",
    args: [BigInt(projectId)],
    chainId,
    query: { enabled: !isRevnet, staleTime: 60_000 },
  });

  const isOwner =
    !!address && !!owner && owner.toLowerCase() === address.toLowerCase();

  // The owner may be a Safe: any of its signers can queue THROUGH the Safe
  // (runAuthorityCalls proposes the exact call there, like EditSplitsFlow).
  const ownerAccount = useQuery({
    ...safeAccountQueryOptions(chainId, (owner as Address | undefined) ?? zeroAddress),
    enabled: !isRevnet && !!owner && !!address && !isOwner,
    select: account => account.safe,
  });
  const ownerSafe = ownerAccount.isError ? null : ownerAccount.data;
  const isOwnerSafeSigner =
    !!address &&
    !!ownerSafe?.owners.some(
      (signer) => signer.toLowerCase() === address.toLowerCase(),
    );

  // Or the wallet holds QUEUE_RULESETS granted from the owner — the same
  // permission JBController's queueRulesetsOf checks onchain.
  const { data: canOperate } = useQuery({
    queryKey: ["queueRulesetPerm", chainId, projectId, address, owner],
    enabled:
      !isRevnet &&
      !!address &&
      !!owner &&
      !isOwner &&
      !isOwnerSafeSigner &&
      !!publicClient,
    staleTime: 60_000,
    queryFn: () =>
      hasPermissions(publicClient!, {
        chainId,
        operator: address!,
        account: owner!,
        projectId: BigInt(projectId),
        permissionIds: [JBPermissionIdsV6.QUEUE_RULESETS],
      }),
  });

  const authority = queueRulesetAuthority({
    address: address as Address | undefined,
    owner: owner as Address | undefined,
    safeSigners: ownerSafe?.owners,
    hasQueuePermission: canOperate,
  });
  const canEdit = authority !== null;

  const { data: controller } = useReadContract({
    abi: jbDirectoryAbi,
    address: jbV6ContractAddress[JBCoreContracts.JBDirectory][chainId],
    functionName: "controllerOf",
    args: [BigInt(projectId)],
    chainId,
    query: { enabled: canEdit, staleTime: 60_000 },
  });

  const canonicalController = jbV6ContractAddress[
    JBCoreContracts.JBController
  ][chainId] as Address | undefined;
  const knownController =
    !!controller &&
    !!canonicalController &&
    controller.toLowerCase() === canonicalController.toLowerCase();

  // Load everything the editor prefills from, once we know the wallet can
  // queue for the project (avoid the reads for everyone else).
  const { data, isLoading, isError, error } = useQuery({
    queryKey: ["queueRulesetPrefill", chainId, projectId, controller],
    enabled: !isRevnet && canEdit && !!publicClient && knownController,
    staleTime: 30_000,
    retry: 1,
    queryFn: () => readQueuePrefill(publicClient!, chainId, projectId, controller as Address),
  });

  const recoveryKey = queueRecoveryKey(chainId, projectId);
  const { data: pendingScope, refetch: refreshRecovery } = useQuery({
    queryKey: ["queueRulesetRecovery", chainId, projectId, open],
    enabled: !isRevnet && !!address,
    // Local journal rechecks have no network cost and must not reuse a leased result.
    staleTime: 0,
    queryFn: () => readQueueJournal(recoveryKey),
  });
  const [recovered, setRecovered] = useState(false);

  if (isRevnet || (!pendingScope && (!canEdit || controller === undefined))) return null;

  let body: ReactNode;
  if (pendingScope) {
    body = <QueueRecovery journal={pendingScope} onComplete={result => {
      invalidateConfirmedPreparation(queryClient, result, pendingScope.review.destinations.map(item => item.chainId), QUEUE_PREPARATION_KEYS);
      setRecovered(true);
      void refreshRecovery();
    }} onDiscard={() => void refreshRecovery()}
      onError={() => invalidateProjectPreparation(queryClient, pendingScope.review.destinations.map(item => item.chainId), QUEUE_PREPARATION_KEYS)} />;
  } else if (recovered) {
    body = <p className="text-sm text-smoke-700">The saved ruleset update is confirmed on every destination. Reload the project to see the new queue.</p>;
  } else if (!knownController) {
    body = (
      <p className="text-sm leading-relaxed text-smoke-700">
        This project queues rules through a wrapper jbm doesn&apos;t drive
        yet, so rules can&apos;t be edited here. Use the tool that deployed
        it.
      </p>
    );
  } else if (isLoading) {
    body = <FormCardSkeleton label="Loading ruleset editor" />;
  } else if (isError || !data) {
    body = (
      <p className="text-sm text-smoke-700">
        {error instanceof FlowError ? error.message : "Couldn't load this project's current rules right now."}
      </p>
    );
  } else {
    body = (
      <RulesetEditor
        chainId={chainId}
        projectId={projectId}
        data={data}
        chains={chains}
        onPending={() => void refreshRecovery()}
        onDone={() => setOpen(false)}
      />
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="absolute right-5 top-5 text-sm font-medium text-bluebs-600 underline decoration-bluebs-300 underline-offset-4 hover:text-bluebs-700"
      >
        {pendingScope ? "Resume rules update" : "Edit rules"}
      </button>
      {open ? (
        <ModalShell title="Edit rules" onClose={() => setOpen(false)}>
          {body}
        </ModalShell>
      ) : null}
    </>
  );
}

type RulesetEntry = Awaited<ReturnType<typeof getCurrentRuleset>>;

/** One fully verified ruleset configuration the editor can carry forward. */
type PrefillSource = {
  action: QueueAction;
  option: QueueActionOption;
  entry: RulesetEntry;
  rulesetId: bigint;
  terminal: Address;
  access: TokenAccess[];
  reservedSplits: readonly RawSplit[];
  payoutSplits: { token: Address; splits: readonly RawSplit[] }[];
  /** Set when this ruleset runs through JBOmnichainDeployer: the project's own data hook stored beside it. */
  omnichain?: OmnichainExtraHook;
  /** False when the deployer would carry another ruleset's shop into the queue than this source's. */
  shopCarries?: boolean;
};

/** The live queue and every safe source the owner may choose between. */
type PrefillData = {
  current: RulesetEntry;
  upcoming: RulesetEntry | null;
  latest: RulesetEntry;
  latestApprovalStatus: number;
  plan: RulesetQueuePlan;
  sources: Partial<Record<QueueAction, PrefillSource>>;
};

/**
 * This editor carries forward JBMultiTerminal's fund access limits only. The
 * router registry beside it stays safe: queueRulesetsOf never touches the
 * directory's terminals, and the registry only forwards payments, so limits
 * under it could never be used. Any other terminal could hold limits this
 * editor would drop.
 */
export function assertQueueableTerminals(terminals: readonly Address[], chainId: JBChainId): void {
  const safe = [v6Address("JBMultiTerminal", chainId), jbV6ContractAddress[JBRouterTerminalContracts.JBRouterTerminalRegistry][chainId]].map(address => address?.toLowerCase());
  if (terminals.some(address => !safe.includes(address.toLowerCase()))) {
    throw new FlowError(`${chainName(chainId)} uses a custom terminal. Use its own ruleset editor to preserve all fund access limits.`);
  }
}

async function readQueuePrefill(publicClient: PublicClient, chainId: JBChainId, projectId: number, controller: Address): Promise<PrefillData> {
      const pid = BigInt(projectId);
      const limitsAddr = v6Address("JBFundAccessLimits", chainId);
      const splitsAddr = v6Address("JBSplits", chainId);
      const terminal = v6Address("JBMultiTerminal", chainId);

      const terminals = await publicClient.readContract({ address: v6Address("JBDirectory", chainId), abi: jbDirectoryAbi, functionName: "terminalsOf", args: [pid] });
      assertQueueableTerminals(terminals, chainId);

      const [current, upcomingRead, latestRead, contexts] = await Promise.all([
        getCurrentRuleset(publicClient, { chainId, projectId: pid }),
        getUpcomingRuleset(publicClient, { chainId, projectId: pid }),
        publicClient.readContract({
          address: controller as Address,
          abi: jbControllerAbi,
          functionName: "latestQueuedRulesetOf",
          args: [pid],
        }),
        getAccountingContexts(publicClient, { chainId, projectId: pid }),
      ]);
      const latest = { ruleset: latestRead[0], metadata: latestRead[1] };
      const latestApprovalStatus = Number(latestRead[2]);
      const upcoming =
        upcomingRead &&
        BigInt(upcomingRead.ruleset.id) !== 0n &&
        BigInt(upcomingRead.ruleset.id) !== BigInt(current.ruleset.id)
          ? upcomingRead
          : null;

      const plan = planRulesetQueue({
        current: current.ruleset,
        upcoming: upcoming?.ruleset ?? null,
        latest: latest.ruleset,
        latestApprovalStatus,
      });

      const entryFor = (option: QueueActionOption) => {
        const id = BigInt(option.source.id);
        if (id === BigInt(current.ruleset.id)) return current;
        if (upcoming && id === BigInt(upcoming.ruleset.id)) return upcoming;
        if (id === BigInt(latest.ruleset.id)) return latest;
        throw new Error("The queued ruleset source could not be resolved.");
      };

      const readSource = async (option: QueueActionOption): Promise<PrefillSource> => {
        const entry = entryFor(option);
        const rid = BigInt(entry.ruleset.id);
        const access: TokenAccess[] = await Promise.all(
          contexts.map(async (ctx) => {
            const [payoutLimits, surplusAllowances, symbol] = await Promise.all([
              publicClient.readContract({
                address: limitsAddr,
                abi: jbFundAccessLimitsAbi,
                functionName: "payoutLimitsOf",
                args: [pid, rid, terminal, ctx.token],
              }) as Promise<readonly CurrencyAmount[]>,
              publicClient.readContract({
                address: limitsAddr,
                abi: jbFundAccessLimitsAbi,
                functionName: "surplusAllowancesOf",
                args: [pid, rid, terminal, ctx.token],
              }) as Promise<readonly CurrencyAmount[]>,
              tokenSymbol(publicClient, ctx.token, { chainId }),
            ]);
            return { ctx, symbol, payoutLimits, surplusAllowances };
          }),
        );
        const reservedSplits = (await publicClient.readContract({
          address: splitsAddr,
          abi: jbSplitsAbi,
          functionName: "splitsOf",
          args: [pid, rid, RESERVED_TOKEN_SPLIT_GROUP_ID],
        })) as readonly RawSplit[];
        const payoutSplits = await Promise.all(
          contexts.map(
            (ctx) =>
              publicClient.readContract({
                address: splitsAddr,
                abi: jbSplitsAbi,
                functionName: "splitsOf",
                args: [pid, rid, payoutSplitGroupId(ctx.token)],
              }) as Promise<readonly RawSplit[]>,
          ),
        );
        const omnichainDeployer = jbV6ContractAddress[JBOmnichainDeployerContracts.JBOmnichainDeployer][chainId] as Address | undefined;
        const omnichain = omnichainDeployer && String(entry.metadata.dataHook).toLowerCase() === omnichainDeployer.toLowerCase()
          ? await rulesetExtraHook(publicClient, omnichainDeployer, pid, rid)
          : undefined;
        // The deployer picks the shop it carries forward itself. Refuse a source whose shop it would not carry.
        let shopCarries: boolean | undefined;
        if (omnichain && omnichainDeployer) {
          const shopOf = (rulesetId: bigint) => rulesetShop(publicClient, omnichainDeployer, pid, rulesetId);
          const latestId = BigInt(latest.ruleset.id);
          const [mine, latestShop] = await Promise.all([shopOf(rid), latestId === 0n ? null : shopOf(latestId)]);
          const carriedId = omnichainCarriedRulesetId({
            currentId: BigInt(current.ruleset.id), latestId, latestStatus: latestApprovalStatus,
            latestHasShop: !!latestShop && latestShop[0] !== zeroAddress,
          });
          const carried = carriedId === rid ? mine : await shopOf(carriedId);
          shopCarries = carried[0].toLowerCase() === mine[0].toLowerCase() && carried[1] === mine[1];
        }
        return {
          action: option.action,
          option,
          entry,
          rulesetId: rid,
          terminal,
          access,
          ...(omnichain ? { omnichain: { dataHook: omnichain.dataHook, useDataHookForPay: omnichain.useDataHookForPay, useDataHookForCashOut: omnichain.useDataHookForCashOut }, shopCarries } : {}),
          reservedSplits,
          payoutSplits: contexts.map((ctx, i) => ({
            token: ctx.token as Address,
            splits: payoutSplits[i],
          })),
        };
      };

      const sourceEntries = await Promise.all(plan.options.map(readSource));
      return {
        current,
        upcoming,
        latest,
        latestApprovalStatus,
        plan,
        sources: Object.fromEntries(
          sourceEntries.map((source) => [source.action, source]),
        ) as Partial<Record<QueueAction, PrefillSource>>,
      };
}

function rulesFromSource(source: PrefillSource, chainId: number): EditorState {
  const { ruleset: r, metadata: m } = source.entry;
  const { access } = source;
  return {
      duration: r.duration,
      weight: formatUnits(r.weight, 18),
      weightCutPct: billionthsToPct(r.weightCutPercent, 7),
      reservedPct: bpToPct(m.reservedPercent),
      cashOutTaxPct: bpToPct(m.cashOutTaxRate),
      baseCurrency: m.baseCurrency,
      notice: deadlineForHook(r.approvalHook as Address, chainId),
      pausePay: m.pausePay,
      pauseCreditTransfers: m.pauseCreditTransfers,
      pause721Transfers: decode721RulesetMetadata(
        Number(m.metadata ?? 0),
      ).pauseTransfers,
      holdFees: m.holdFees,
      ownerMustSendPayouts: m.ownerMustSendPayouts,
      allowOwnerMinting: m.allowOwnerMinting,
      allowSetTerminals: m.allowSetTerminals,
      allowSetController: m.allowSetController,
      allowTerminalMigration: m.allowTerminalMigration,
      allowSetCustomToken: m.allowSetCustomToken,
      allowAddAccountingContext: m.allowAddAccountingContext,
      allowAddPriceFeed: m.allowAddPriceFeed,
      limits: access.map((a) => limitDraftFrom(a)),
    };
}

function queueRecoveryKey(chainId: number, projectId: number): string {
  return `jbm:queue-rulesets:${chainId}:${projectId}`;
}

type QueueRecoveryJournal = { scope: string; review: Reviewed; action: QueueAction; result?: AuthorityResult };

const queueJournals = destinationJournal<QueueRecoveryJournal, Pick<QueueDestination, "chainId" | "projectId">>({
  keyOf: destination => queueRecoveryKey(destination.chainId, destination.projectId),
  destinationsOf: journal => journal.review.destinations,
  valid: journal => !!journal.review?.destinations?.length && journal.scope === relayrCallsScope(reviewedQueueCalls(journal.review, journal.action)),
  conflicts: (existing, journal, destination) => existing.scope !== journal.scope && (existing.result || loadRelayrPendingSession(existing.scope))
    ? `Resume the pending ruleset update on ${chainName(destination.chainId)} first.`
    : null,
  storageLine: "Allow browser storage before queueing rules on multiple chains.",
});

export const readQueueJournal = queueJournals.read;

function pendingQueueScope(key: string): QueueRecoveryJournal | null {
  const journal = readQueueJournal(key);
  return journal && (journal.result || loadRelayrPendingSession(journal.scope)) ? journal : null;
}

export const saveQueueJournal = queueJournals.save;

/** Overlapping chain selections share a lock before publishing recovery aliases. */
const withQueueDestinationLocks = <T,>(destinations: readonly Pick<QueueDestination, "chainId" | "projectId">[], run: (locks: TabLocks) => Promise<T>): Promise<T> =>
  queueJournals.lock(destinations, "A ruleset update for this project is already running in another tab.", run);

const clearQueueJournal = queueJournals.clear;

/** Save a sent update's hashes; a lost lock keeps them for when its locks are back (keepOutcome) and stops here. */
const keepQueueResult = async (locks: TabLocks, write: () => Promise<unknown>) => {
  if (!(await keepOutcome(locks, write))) await assertLocksHeld(locks);
};

/**
 * Send reviewed rules under their destinations' locks. Rules for several
 * chains are saved before any signature can be published, so they can be
 * resumed, and cleared once they complete or when they published nothing.
 * `signal` is the flow's: when it aborts, a Safe app proposal's wait for its
 * execution ends.
 */
export async function submitQueueReview(review: Reviewed, action: QueueAction, onProgress: (progress: AuthorityProgress) => void, signal: AbortSignal): Promise<AuthorityResult> {
  const calls = reviewedQueueCalls(review, action);
  const journal = { scope: relayrCallsScope(calls), review, action };
  return withQueueDestinationLocks(review.destinations, async locks => {
    const save = fence(locks, saveQueueJournal);
    for (const destination of review.destinations) {
      if (pendingQueueScope(queueRecoveryKey(destination.chainId, destination.projectId))) throw new Error(`Resume the pending ruleset update on ${chainName(destination.chainId)} first.`);
    }
    // Freeze every destination before any signature can be published.
    const staged = review.destinations.some(destination => destination.configs.length > 1);
    if (calls.length > 1 || staged) await save(journal);
    let submitted = false;
    try {
      const result = await runAuthorityCalls({ calls, onProgress, signal, locks });
      submitted = true;
      if (staged) {
        // Keep execution hashes while verifying ancestry so a failed read
        // resumes verification instead of exposing another queue submission.
        await keepQueueResult(locks, () => save({ ...journal, result }));
        await verifyQueuedStageOrder(review, result);
      }
      clearQueueJournal(journal);
      return result;
    } catch (error) {
      // A submission that published nothing leaves no saved review: the editor still holds it.
      if (!submitted && !loadRelayrPendingSession(journal.scope)) clearQueueJournal(journal);
      throw error;
    }
  });
}

/** Verify confirmed executions only; a queued Safe proposal has not executed. */
export async function verifyQueuedStageOrder(review: Reviewed, result: AuthorityResult): Promise<void> {
  for (const destination of review.destinations.filter(item => item.configs.length > 1)) {
    const hashes = new Set([
      ...(result.directResultDetails?.filter(item => item.chainId === destination.chainId).map(item => item.hash)
        ?? (review.destinations.length === 1 ? result.directResults : [])),
      ...result.relayrResults.flatMap(group => group.records.flatMap(record => {
        const hash = relayrDestinationHash(record);
        return relayrRecordChain(record) === destination.chainId && hash ? [hash] : [];
      })),
      ...result.safeResults.flatMap(item => item.chainId === destination.chainId && item.transactionHash ? [item.transactionHash] : []),
    ]);
    if (!hashes.size) {
      if (result.safeResults.some(item => item.chainId === destination.chainId && item.status !== "executed")) continue;
      throw new Error("The queued stage execution could not be verified. Check the saved update before trying again.");
    }
    for (const hash of hashes) {
      const receipt = await clientFor(destination.chainId).getTransactionReceipt({ hash });
      const firstParent = destination.expectedFirstParentId ?? BigInt(destination.source.action === "replace"
        ? destination.source.entry.ruleset.basedOnId : destination.source.entry.ruleset.id);
      assertRulesetReceiptOrder(destination.chainId, destination.projectId, destination.configs.length, receipt, firstParent);
    }
  }
}

/**
 * A saved ruleset update: its pending bundle, or the saved review alone once
 * the bundle is gone (Discard ends only the session). That review is the
 * editor's draft: reviewed again it signs afresh, and the recheck refuses it
 * if the queue changed.
 */
export function QueueRecovery({ journal, onComplete, onDiscard, onError }: { journal: QueueRecoveryJournal; onComplete: (result: AuthorityResult) => void; onDiscard: () => void; onError?: () => void }) {
  const { address } = useWallet();
  // Leaving ends a Safe app proposal's wait for its execution.
  const flowSignal = useUnmountSignal();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const feedback = useAuthorityFeedback();
  const status = feedback.message;
  const [, setDiscards] = useState(0);
  const session = journal.result ? null : loadRelayrPendingSession(journal.scope);
  const resume = async () => {
    if (!address) return;
    setBusy(true); setError(null); feedback.setStatus(null);
    try {
      if (address.toLowerCase() !== journal.review.account.toLowerCase()) throw new Error("Connect the wallet that reviewed this ruleset update.");
      const result = await withQueueDestinationLocks(journal.review.destinations, async locks => {
        for (const destination of journal.review.destinations) {
          const alias = readQueueJournal(queueRecoveryKey(destination.chainId, destination.projectId));
          if (alias?.scope !== journal.scope || alias.review.account.toLowerCase() !== journal.review.account.toLowerCase()) throw new Error("The saved ruleset review changed. Reopen its original action.");
        }
        // A paid bundle is proven before any recheck, and signed again only by its own calls (ruling R114).
        const result = journal.result ?? await runAuthorityCalls({ calls: reviewedQueueCalls(journal.review, journal.action), onProgress: feedback.onProgress, signal: flowSignal(), locks });
        if (journal.review.destinations.some(destination => destination.configs.length > 1)) {
          await keepQueueResult(locks, () => fence(locks, saveQueueJournal)({ ...journal, result }));
          await verifyQueuedStageOrder(journal.review, result);
        }
        clearQueueJournal(journal);
        return result;
      });
      onComplete(result);
    } catch (err) { onError?.(); setError(err instanceof Error ? err.message : "Could not resume the ruleset update."); }
    finally { setBusy(false); }
  };
  const discarded = () => { setDiscards(count => count + 1); setError(null); feedback.setStatus(null); onDiscard(); };
  const showStatus = !busy || !showsRelayrPayment(feedback.relayrProgress?.event)
  const progress = <SavedAuthorityProgress session={session} progress={feedback.relayrProgress} stopped={!busy} steps={destinationSteps(journal.review.destinations, 'Queue new rules')} />;
  if (!journal.result && session?.discardable) {
    // Resuming stays beside Discard: a paid bundle that ran completes, and the recheck refuses calls that ran.
    return <div className="space-y-3">
      <RelayrDiscard scope={journal.scope} reason={session.discardable} paymentUnmatched={session.paymentUnmatched} onDiscarded={discarded} />
      {busy && feedback.receiptPending ? <PaymentProcessingArtwork /> : null}
      {showStatus && status ? <p className="text-sm text-smoke-700">{status}</p> : null}
      {progress}
      <TxError error={error} />
      <button className="btn-primary min-h-[44px] px-5 text-sm" disabled={busy || !address} onClick={resume}>
        {busy ? "Checking saved update…" : "Resume"}
      </button>
    </div>;
  }
  return <div className="space-y-3">
    {busy && feedback.receiptPending ? <PaymentProcessingArtwork /> : null}
    {showStatus && <p className="text-sm text-smoke-700">{status ?? (session ? "A ruleset update is awaiting confirmation. Resume its saved bundle before queueing more rules." : "A ruleset update is saved.")}</p>}
    {progress}
    <TxError error={error} />
    <div className="flex flex-wrap gap-2">
      <button className="btn-primary min-h-[44px] px-5 text-sm" disabled={busy || !address} onClick={resume}>
        {busy ? "Checking saved update…" : journal.result ? "Verify queued rules" : session ? "Resume" : "Review again"}
      </button>
      {session || journal.result ? null : <button className="btn-secondary min-h-[44px] px-5 text-sm" disabled={busy}
        onClick={() => { clearQueueJournal(journal); onDiscard(); }}>Edit rules</button>}
    </div>
    <RelayrStartOver scope={journal.scope} hidden={busy || !!journal.result} onDone={() => { clearQueueJournal(journal); discarded(); }} />
  </div>;
}


type QueueDestination = {
  chainId: JBChainId;
  projectId: number;
  controller: Address;
  authority: Address;
  data: PrefillData;
};

type ReviewedDestination = QueueDestination & {
  source: PrefillSource;
  configs: JBRulesetConfig[];
  starts: number[];
  /** Latest inclusion time preserving the reviewed stage sequence. */
  validUntil?: number;
  /** The reviewed parent of the first queued configuration. */
  expectedFirstParentId?: bigint;
  changes: TxConfirmRow[];
};

async function readQueueDestination(chainId: JBChainId, projectId: number, account: Address): Promise<QueueDestination> {
  const client = clientFor(chainId);
  const [owner, controller] = await Promise.all([
    client.readContract({ address: v6Address("JBProjects", chainId), abi: jbProjectsAbi, functionName: "ownerOf", args: [BigInt(projectId)] }),
    client.readContract({ address: v6Address("JBDirectory", chainId), abi: jbDirectoryAbi, functionName: "controllerOf", args: [BigInt(projectId)] }),
  ]);
  if (controller.toLowerCase() !== v6Address("JBController", chainId).toLowerCase()) {
    throw new Error("This chain uses a controller this editor cannot drive.");
  }
  let authority: Address | null = null;
  if (owner.toLowerCase() === account.toLowerCase()) authority = owner;
  else {
    const identity = await readAuthorityIdentity(client, owner);
    if (identity?.kind === "safe" && identity.owners.some(signer => signer.toLowerCase() === account.toLowerCase())) authority = owner;
    else if (await hasPermissions(client, { chainId, operator: account, account: owner, projectId: BigInt(projectId), permissionIds: [JBPermissionIdsV6.QUEUE_RULESETS] })) authority = account;
  }
  if (!authority) throw new Error("This wallet cannot queue rules on this chain.");
  return { chainId, projectId, controller, authority, data: await readQueuePrefill(client, chainId, projectId, controller) };
}

function limitChanged(a: LimitDraft, b: LimitDraft): boolean {
  return a.mode !== b.mode || a.amount !== b.amount || a.currency !== b.currency;
}

/** Carry only reviewed changes to a peer, preserving every untouched chain-specific field. */
export function rulesForQueueDestination(baseline: EditorState, stage: EditorState, peer: EditorState, sourceChain: JBChainId, destinationChain: JBChainId): EditorState {
  if (sourceChain === destinationChain) return stage;
  const result = { ...peer, limits: peer.limits.map(limit => ({ ...limit })) };
  for (const field of Object.keys(baseline) as (keyof EditorState)[]) {
    if (field !== "limits" && stage[field] !== baseline[field]) {
      Object.assign(result, { [field]: stage[field] });
    }
  }
  baseline.limits.forEach((original, index) => {
    if (!limitChanged(original, stage.limits[index])) return;
    const originalToken = original.token.toLowerCase();
    const peerToken = originalToken === NATIVE_TOKEN.toLowerCase()
      ? NATIVE_TOKEN
      : originalToken === USDC_ADDRESSES[sourceChain]?.toLowerCase()
        ? USDC_ADDRESSES[destinationChain]
        : undefined;
    if (!peerToken) throw new Error(`Edit ${original.symbol} payout limits separately on each chain; its token mapping cannot be verified.`);
    const peerIndex = result.limits.findIndex(limit => limit.token.toLowerCase() === peerToken.toLowerCase());
    if (peerIndex < 0) throw new Error(`${chainName(destinationChain)} does not accept ${original.symbol}. Edit its payout limits separately.`);
    const target = result.limits[peerIndex];
    if (target.unrepresentableLimits?.length) throw new Error(`${chainName(destinationChain)} has multiple payout currencies for ${original.symbol}. Edit its limits separately.`);
    const next = stage.limits[index];
    if (next.currency !== BASE_ETH && next.currency !== BASE_USD && next.currency !== Number(BigInt(original.token) & 0xffffffffn)) {
      throw new Error(`Edit ${original.symbol} limits in currency ${next.currency} separately; its cross-chain unit cannot be verified.`);
    }
    // Base currency IDs name ETH/USD; a token-denominated currency must use
    // this destination's token address rather than the route chain's uint32.
    const currency = next.currency === BASE_ETH || next.currency === BASE_USD
      ? next.currency
      : Number(BigInt(peerToken) & 0xffffffffn);
    result.limits[peerIndex] = { ...target, mode: next.mode, amount: next.amount, currency };
  });
  return result;
}

export function queueDestinationStages(baseline: EditorState, stages: EditorState[], peer: EditorState, sourceChain: JBChainId, destinationChain: JBChainId, afterMode: AfterMode): EditorState[] {
  let previous = peer;
  const explicit = stages.map((stage, index) => {
    const mapped = rulesForQueueDestination(index === 0 ? baseline : stages[index - 1], stage, previous, sourceChain, destinationChain);
    previous = mapped;
    return mapped;
  });
  const mapped = expandAfterwards(explicit, afterMode);
  if (mapped.some((stage, index) => index < mapped.length - 1 && (stage.duration === 0 || stage.duration === FOREVER_SECONDS))) {
    throw new Error(`${chainName(destinationChain)} has a non-final ruleset with no end. Set its cycle length before adding a following ruleset.`);
  }
  return mapped;
}

/** A reviewed, ready-to-send queue: the exact config is frozen so what the
 *  owner confirms is what's sent. */
type Reviewed = {
  configs: JBRulesetConfig[];
  destinations: ReviewedDestination[];
  account: Address;
  /** Whether the new config removes all payout limits. */
  clearsPayouts: boolean;
};

export function buildQueueDestinationConfig(
    rules: EditorState,
    stageMustStart: number,
    configSource: PrefillSource,
    chainId: JBChainId,
  ): JBRulesetConfig {
    const { terminal, reservedSplits, payoutSplits } = configSource;
    const { ruleset: r, metadata: m } = configSource.entry;
    const fundAccessLimitGroups = rules.limits
      .map((l) => {
        const original = configSource.access.find(access => access.ctx.token.toLowerCase() === l.token.toLowerCase());
        return {
        terminal,
        token: l.token,
        payoutLimits: original && !limitChanged(limitDraftFrom(original), l)
          ? original.payoutLimits.map(limit => ({ ...limit }))
          : l.mode === "none"
            ? []
            : [
                {
                  amount:
                    l.mode === "unlimited"
                      ? UNLIMITED_PAYOUT
                      : parseUnits(l.amount.trim() || "0", l.decimals),
                  currency: l.currency,
                },
                ...(l.unrepresentableLimits ?? []),
              ],
        surplusAllowances: l.surplusAllowances.map((s) => ({
          amount: s.amount,
          currency: s.currency,
        })),
      }})
      // Drop groups that grant nothing — an empty fundAccessLimitGroups means
      // ZERO payouts, which the diff surfaces loudly.
      .filter(
        (g) => g.payoutLimits.length > 0 || g.surplusAllowances.length > 0,
      );

    const splitGroups = [
      ...(reservedSplits.length > 0
        ? [{ groupId: RESERVED_TOKEN_SPLIT_GROUP_ID, splits: reservedSplits }]
        : []),
      ...payoutSplits
        .filter((p) => p.splits.length > 0)
        .map((p) => ({
          groupId: payoutSplitGroupId(p.token),
          splits: p.splits,
        })),
    ];

    return {
      mustStartAtOrAfter: stageMustStart,
      duration: rules.duration,
      weight: parseUnits(rules.weight.trim() || "0", 18),
      weightCutPercent: pctTo1e9(rules.weightCutPct),
      // A contract this form does not know stays as it is on this chain.
      approvalHook: deadlineHookAddress(rules.notice, chainId, r.approvalHook as Address),
      metadata: {
        ...m,
        baseCurrency: rules.baseCurrency,
        reservedPercent: pctToBp(rules.reservedPct),
        cashOutTaxRate: pctToBp(rules.cashOutTaxPct),
        pausePay: rules.pausePay,
        pauseCreditTransfers: rules.pauseCreditTransfers,
        metadata: build721RulesetMetadata({
          metadata: Number(m.metadata ?? 0),
          pauseTransfers: rules.pause721Transfers,
        }),
        holdFees: rules.holdFees,
        ownerMustSendPayouts: rules.ownerMustSendPayouts,
        allowOwnerMinting: rules.allowOwnerMinting,
        allowSetTerminals: rules.allowSetTerminals,
        allowSetController: rules.allowSetController,
        allowTerminalMigration: rules.allowTerminalMigration,
        allowSetCustomToken: rules.allowSetCustomToken,
        allowAddAccountingContext: rules.allowAddAccountingContext,
        allowAddPriceFeed: rules.allowAddPriceFeed,
      },
      splitGroups,
      fundAccessLimitGroups,
    } as JBRulesetConfig;
  }

export function reviewedQueueCalls(review: Reviewed, action: QueueAction): AuthorityCall[] {
  return review.destinations.map(destination => ({
        ...buildQueueRulesetsAuthorityCall({
          chainId: destination.chainId, authority: destination.authority, controller: destination.controller, omnichain: destination.source.omnichain,
          projectId: BigInt(destination.projectId), rulesetConfigurations: destination.configs, memo: "", label: "Queue new rules",
        }),
        ...(destination.validUntil !== undefined ? { deadline: destination.validUntil } : {}),
        onSending: async () => assertQueueScheduleFresh(destination),
        reverifyAuthority: async () => {
          assertQueueScheduleFresh(destination);
          const live = await readQueueDestination(destination.chainId, destination.projectId, review.account);
          const liveSource = live.data.sources[action];
          if (live.authority.toLowerCase() !== destination.authority.toLowerCase() || live.controller.toLowerCase() !== destination.controller.toLowerCase() || queueSourceFingerprint(liveSource) !== queueSourceFingerprint(destination.source)) {
            throw new Error(`The authority, queue, or rules changed on ${chainName(destination.chainId)}. Reload and review before sending.`);
          }
          if (review.destinations.length > 1) {
            if (!relayrSupportsChains(review.destinations.map(item => item.chainId))) throw new Error("Choose supported chains from the same network family: all mainnets or all testnets.");
            const identity = await readAuthorityIdentity(clientFor(destination.chainId), live.authority);
            if (live.authority.toLowerCase() !== review.account.toLowerCase() || (identity?.kind !== "eoa" && identity?.kind !== "delegated-eoa")) throw new Error("Queue rules separately for Safe accounts and different authorities.");
          }
          const now = Math.floor(Date.now() / 1000);
          if (destination.source.option.requiresStartDate && destination.configs[0].mustStartAtOrAfter < Math.max(now + 60, Number(liveSource!.entry.ruleset.start) + 1)) {
            throw new Error("The chosen start is no longer safely in the future. Choose a later time and review again.");
          }
          assertQueueScheduleFresh(destination);
        },
      }));
}

function assertQueueScheduleFresh(destination: Pick<ReviewedDestination, "validUntil" | "configs" | "starts">): void {
  if (destination.configs.length > 1 && destination.configs.some((config, index) =>
    !config.mustStartAtOrAfter || config.mustStartAtOrAfter !== destination.starts[index],
  )) {
    throw new Error("This saved ruleset update needs a fixed stage schedule. Review the rules again before sending.");
  }
  assertQueueExecutionWindow(destination.validUntil, false);
}

/** Cross-chain signing needs Relayr's minimum lifetime; other routes need a live schedule. */
export function assertQueueExecutionWindow(validUntil: number | undefined, relayr: boolean, now = Math.floor(Date.now() / 1000)): void {
  if (validUntil !== undefined && now >= validUntil) {
    throw new Error("This ruleset schedule has expired. Review the rules again before sending.");
  }
  if (relayr && validUntil !== undefined && validUntil <= now + RELAYR_REQUEST_REFRESH_SECONDS) {
    throw new Error("This ruleset schedule expires too soon for cross-chain signing. Review a later queue position.");
  }
}

function RulesetEditor(props: {
  chainId: JBChainId;
  projectId: number;
  data: PrefillData;
  chains: readonly (readonly [number, number])[];
  onPending: () => void;
  onDone: () => void;
}) {
  const [action, setAction] = useState<QueueAction>(
    props.data.plan.defaultAction,
  );
  const source = props.data.sources[action];
  if (!source) {
    return (
      <div>
        <p className="text-sm leading-relaxed text-smoke-700">
          The queued ruleset&apos;s approval hook does not currently permit a
          safe replacement or a following configuration. Try again after its
          approval status changes.
        </p>
      </div>
    );
  }

  return (
    <RulesetEditorForm
      key={`${action}:${source.rulesetId}`}
      {...props}
      action={action}
      source={source}
      onActionChange={setAction}
    />
  );
}

function RulesetEditorForm({
  chainId,
  projectId,
  data,
  action,
  source,
  onActionChange,
  chains,
  onPending,
  onDone,
}: {
  chainId: JBChainId;
  projectId: number;
  data: PrefillData;
  action: QueueAction;
  source: PrefillSource;
  onActionChange: (action: QueueAction) => void;
  chains: readonly (readonly [number, number])[];
  onPending: () => void;
  onDone: () => void;
}) {
  const { isConnected, address, openSignIn } = useWallet();
  const queryClient = useQueryClient();
  // Leaving ends a Safe app proposal's wait for its execution.
  const flowSignal = useUnmountSignal();

  const { access } = source;

  const baseline = useMemo(() => rulesFromSource(source, chainId), [source, chainId]);

  const projectChains = useMemo(() => Array.from(new Map([[chainId, projectId] as const, ...chains].map(([id, pid]) => [id, [id as JBChainId, pid] as const])).values()), [chainId, projectId, chains]);
  const [selectedChains, setSelectedChains] = useState<Set<number>>(() => new Set([chainId]));
  const destinationsQuery = useQuery({
    queryKey: ["queueRulesetDestinations", projectChains.map(([id, pid]) => `${id}:${pid}`).join("|"), address],
    enabled: !!address && projectChains.length > 1,
    staleTime: 30_000,
    queryFn: () => Promise.all(projectChains.map(async ([id, pid]) => {
      try {
        const destination = await readQueueDestination(id, pid, address!);
        const identity = await readAuthorityIdentity(clientFor(id), destination.authority);
        const relayable = relayrSupportsChain(id) && destination.authority.toLowerCase() === address!.toLowerCase() && (identity?.kind === "eoa" || identity?.kind === "delegated-eoa");
        return { chainId: id, destination, relayable, error: null };
      } catch (err) {
        return { chainId: id, destination: null, relayable: false, error: err instanceof Error ? err.message : "Could not verify this chain." };
      }
    })),
  });
  const primaryRelayable = destinationsQuery.data?.find(item => item.chainId === chainId)?.relayable ?? false;

  const [state, setState] = useState<EditorState>(baseline);
  const [review, setReview] = useState<Reviewed | null>(null);
  const [flowError, setFlowError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const feedback = useAuthorityFeedback();
  const { message: status, setStatus } = feedback;
  const [success, setSuccess] = useState(false);
  const [txHash, setTxHash] = useState<`0x${string}` | null>(null);
  const [scheduledStart, setScheduledStart] = useState("");

  const [followers, setFollowers] = useState<Follower[]>([]);
  const [afterMode, setAfterMode] = useState<AfterMode>("cycle");

  const patch = (p: Partial<EditorState>) => {
    setState((s) => ({ ...s, ...p }));
    setReview(null);
    setFlowError(null);
  };
  const patchFollower = (id: string, p: Partial<Follower>) => {
    setFollowers((fs) => fs.map((f) => (f.id === id ? { ...f, ...p } : f)));
    setReview(null);
    setFlowError(null);
  };
  const addFollower = () => {
    setFollowers((fs) => {
      const prev = fs.length ? fs[fs.length - 1].rules : state;
      return [
        ...fs,
        {
          id: crypto.randomUUID(),
          rules: { ...prev, limits: prev.limits.map((l) => ({ ...l })) },
          startMode: "cycles",
          startCycles: "1",
          startDate: "",
        },
      ];
    });
    setReview(null);
    setFlowError(null);
  };
  const removeFollower = (id: string) => {
    setFollowers((fs) => fs.filter((f) => f.id !== id));
    setReview(null);
    setFlowError(null);
  };
  const setLimit = (i: number, patch: Partial<LimitDraft>) => {
    setState((s) => ({
      ...s,
      limits: s.limits.map((l, j) => (j === i ? { ...l, ...patch } : l)),
    }));
    setReview(null);
    setFlowError(null);
  };

  const txUrl = txHash ? explorerTxUrl(chainId, txHash) : null;

  // Which rows changed (old → new), for the confirm diff.
  const changes = useMemo(() => diffRows(baseline, state), [baseline, state]);
  // A weight of exactly 1 wei collides with the JBRulesets inherit sentinel: raw `1` means
  // "inherit the previous ruleset's decayed weight" (JBRulesets.sol:822-823), not "one
  // attowei of issuance". Typing 0.000000000000000001 would therefore queue a completely
  // different — and immutable — encoding from the one shown.
  const weightValid = isWeightValid(state.weight);
  const limitsOk = (rules: EditorState) =>
    rules.limits.every((l) => l.mode !== "limited" || Number(l.amount) > 0) &&
    taxPctOk(rules.cashOutTaxPct);
  const limitsValid = limitsOk(state);
  const stagesRules = [state, ...followers.map((f) => f.rules)];
  const followersValid = followers.every(
    (f) => isWeightValid(f.rules.weight) && limitsOk(f.rules) && followerStartOk(f),
  );
  // A non-final ruleset with no cycle length never ends, so the next one would
  // start at the same instant and clobber it.
  const nonFinalOpenEnded = stagesRules.some(
    (rules, i) => i < stagesRules.length - 1 && rules.duration === 0,
  );
  const durationsValid = stagesRules.every((rules) => Number.isInteger(rules.duration));
  const lastRules = stagesRules[stagesRules.length - 1];
  const lastTimed =
    lastRules.duration > 0 && lastRules.duration !== FOREVER_SECONDS;
  const limitBlock = multiCurrencyLimitBlock(state.limits);
  const minimumScheduledStart = Math.max(
    Math.floor(Date.now() / 1000) + 60,
    Number(source.entry.ruleset.start) + 1,
  );
  const scheduledStartSeconds = scheduledStart
    ? Math.floor(new Date(scheduledStart).getTime() / 1000)
    : 0;
  const startValid =
    !source.option.requiresStartDate ||
    (Number.isFinite(scheduledStartSeconds) &&
      scheduledStartSeconds >= minimumScheduledStart);

  const mustStartAtOrAfter = source.option.requiresStartDate
    ? scheduledStartSeconds
    : (source.option.mustStartAtOrAfter ?? 0);

  const handleReview = async () => {
    if (!isConnected || !address) { openSignIn(); return; }
    if (!weightValid || !limitsValid || !startValid || !durationsValid || busy) return;
    if (!followersValid || nonFinalOpenEnded) return;
    if (limitBlock) { setFlowError(limitBlock); return; }
    if (changes.length === 0 && followers.length === 0) {
      setFlowError("Nothing changed — edit a rule to queue an update."); return;
    }
    setBusy(true); setFlowError(null);
    try {
      for (const [id, pid] of projectChains.filter(([id]) => selectedChains.has(id))) {
        if (pendingQueueScope(queueRecoveryKey(id, pid))) {
          onPending(); throw new Error(`Resume the pending ruleset update on ${chainName(id)} first.`);
        }
      }
      const multi = selectedChains.size > 1;
      if (multi && !relayrSupportsChains(projectChains.filter(([id]) => selectedChains.has(id)).map(([id]) => id))) throw new Error("Choose supported chains from the same network family: all mainnets or all testnets.");
      await requireLinkedPairs([chainId, projectId], projectChains.filter(([id]) => selectedChains.has(id)));
      const live = await Promise.all(projectChains.filter(([id]) => selectedChains.has(id)).map(([id, pid]) => readQueueDestination(id, pid, address)));
      const route = live.find(destination => destination.chainId === chainId)!;
      if (!route || queueSourceFingerprint(route.data.sources[action]) !== queueSourceFingerprint(source)) {
        throw new Error("The ruleset queue or its settings changed. Reload the editor and review the live rules again.");
      }
      if (multi) {
        for (const destination of live) {
          const identity = await readAuthorityIdentity(clientFor(destination.chainId), destination.authority);
          if (!relayrSupportsChain(destination.chainId) || destination.authority.toLowerCase() !== address.toLowerCase() || (identity?.kind !== "eoa" && identity?.kind !== "delegated-eoa")) {
            throw new Error("Queue rules separately for Safe accounts and different authorities.");
          }
        }
      }
      const now = Math.floor(Date.now() / 1000);
      const selectedSources = live.map(destination => {
        const peerSource = destination.data.sources[action];
        if (!peerSource) throw new Error(`${chainName(destination.chainId)} cannot use this queue position. Edit its queue separately.`);
        if (peerSource.shopCarries === false) throw new Error(`${chainName(destination.chainId)}: new rules would start with a different shop than the rules you copied. Copy the latest approved rules, or wait for approval.`);
        return { destination, source: peerSource };
      });
      if (action === "replace" && selectedSources.some(item => item.source.option.mustStartAtOrAfter !== source.option.mustStartAtOrAfter)) {
        throw new Error("The queued changes start at different times. Replace them separately on each chain, or choose a following ruleset.");
      }
      // Automatic starts leave time to sign/pay. A chosen date or replacement
      // cycle remains the user's bound; a short relay window must be refused.
      const commonMust = multi && action !== "replace" && !source.option.requiresStartDate ? Math.max(
        now + LAUNCH_START_DELAY_SECONDS,
        ...selectedSources.map(({ destination, source: peer }) => {
          const notice = deadlineSecondsForHook(peer.entry.ruleset.approvalHook as Address, destination.chainId);
          return Math.max(peer.option.mustStartAtOrAfter ?? 0, now + notice + (notice ? SCHEDULE_PREPARATION_SECONDS : LAUNCH_START_DELAY_SECONDS));
        }),
      ) : mustStartAtOrAfter;
      const destinations: ReviewedDestination[] = selectedSources.map(({ destination, source: peer }) => {
        if (peer.option.requiresStartDate && (!commonMust || commonMust < Math.max(now + 60, Number(peer.entry.ruleset.start) + 1))) {
          throw new Error(`Choose a future start after the queued rules on ${chainName(destination.chainId)}.`);
        }
        const peerStages = queueDestinationStages(baseline, stagesRules, rulesFromSource(peer, destination.chainId), chainId, destination.chainId, afterMode);
        const peerParent = action === "replace"
          ? BigInt(peer.entry.ruleset.basedOnId) === BigInt(destination.data.current.ruleset.id) ? destination.data.current.ruleset : null
          : peer.entry.ruleset;
        if (multi && !peerParent) throw new Error(`The replaced ruleset's parent could not be verified on ${chainName(destination.chainId)}. Edit this chain separately.`);
        const parentNotice = peerParent ? knownDeadlineSeconds(peerParent.approvalHook as Address, destination.chainId) : null;
        // Keep preparation inside the selected replacement window and retain
        // that boundary for final checks and signed requests.
        const replacementUntil = peerStages.length > 1 && action === "replace"
          ? Number(peer.entry.ruleset.start) - (destination.data.latestApprovalStatus === 3 ? parentNotice ?? 0 : 0) - 1
          : undefined;
        const timing = queueStageStarts({
          parent: peerParent ? { start: Number(peerParent.start), duration: Number(peerParent.duration), noticeSeconds: parentNotice } : null,
          latestRulesetId: Number(destination.data.latest.ruleset.id),
          firstMust: commonMust,
          stages: peerStages.map((rules, i) => ({ duration: rules.duration, noticeSeconds: knownDeadlineSeconds(deadlineHookAddress(rules.notice, destination.chainId, peer.entry.ruleset.approvalHook as Address), destination.chainId), ...(i >= 1 && i <= followers.length ? followers[i - 1] : {}) })),
          now,
          validUntil: replacementUntil,
        });
        if (replacementUntil !== undefined && timing.starts[0] !== Number(peer.entry.ruleset.start)) {
          throw new Error(`The replacement cycle changed on ${chainName(destination.chainId)}. Review a later queue position.`);
        }
        const validUntil = timing.validUntil;
        assertQueueExecutionWindow(validUntil, multi, now);
        return { ...destination, source: peer, configs: peerStages.map((rules, i) => buildQueueDestinationConfig(rules, timing.musts[i], peer, destination.chainId)), starts: timing.starts,
          ...(validUntil !== undefined ? { validUntil } : {}),
          ...(peerStages.length > 1 && peerParent ? { expectedFirstParentId: BigInt(peerParent.id) } : {}),
          changes: peerStages.flatMap((rules, index) => diffRows(index === 0 ? rulesFromSource(peer, destination.chainId) : peerStages[index - 1], rules).map(change => ({ label: `${chainName(destination.chainId)} #${index + 1}: ${change.label}`, value: `${change.from} → ${change.to}` }))),
        };
      });
      // A new issuance currency needs a price from every accepted token on every chain.
      const feeds = await probeFeedPairs(destinations.map(destination => ({
        chainId: destination.chainId,
        projectId: BigInt(destination.projectId),
        pairs: newBaseFeedPairs(destination.source.access, destination.source.entry.metadata.baseCurrency, destination.configs.map(config => config.metadata.baseCurrency)),
      })), id => clientFor(id as JBChainId));
      if (feeds.status === "unavailable") throw new Error(`Couldn't verify price feeds right now. ${feeds.reason} Nothing was sent.`);
      if (feeds.status === "missing") throw new Error(`No onchain price feed links ${missingFeedsLabel(feeds.missing)}, so payments and cash outs would revert under these rules.`);
      const configs = destinations.find(destination => destination.chainId === chainId)!.configs;
      const clearsPayouts = access.some(item => hasPayoutLimit(item.payoutLimits)) && configs[0].fundAccessLimitGroups.every(group => group.payoutLimits.length === 0);
      setReview({ configs, destinations, account: address, clearsPayouts });
    } catch (err) { setFlowError(err instanceof Error ? err.message : "Could not review the rules."); }
    finally { setBusy(false); }
  };

  const handleConfirm = async () => {
    if (!review || busy) return;
    if (address?.toLowerCase() !== review.account.toLowerCase()) {
      setReview(null); setFlowError("Your connected account changed — review the changes again."); return;
    }
    setBusy(true); setFlowError(null); setStatus("Rechecking every selected queue…");
    const recoveryKey = queueRecoveryKey(chainId, projectId);
    try {
      if (pendingQueueScope(recoveryKey)) { onPending(); return; }
      const result = await submitQueueReview(review, action, feedback.onProgress, flowSignal());
      invalidateConfirmedPreparation(queryClient, result, review.destinations.map(item => item.chainId), QUEUE_PREPARATION_KEYS);
      setTxHash(result.directResults[0] ?? null);
      feedback.finish(result, safeOutcomeMessage(result, queueSuccessCopy(action, review.configs[0].mustStartAtOrAfter)));
      setSuccess(true);
    } catch (err) {
      invalidateProjectPreparation(queryClient, review.destinations.map(item => item.chainId), QUEUE_PREPARATION_KEYS);
      setFlowError(err instanceof Error ? err.message : "Could not queue the rules.");
      if (pendingQueueScope(recoveryKey)) onPending();
    } finally { setBusy(false); }
  };

  const reviewRows: TxConfirmRow[] = review
    ? [
        action === "replace"
          ? {
              label: "Replaces",
              value: `The queued change targeting ${formatRulesetDate(mustStartAtOrAfter)}`,
            }
          : action === "after"
            ? {
                label: "Starts",
                value: `No earlier than ${formatRulesetDate(mustStartAtOrAfter)}`,
              }
            : { label: "Based on", value: "The current rules" },
        ...(changes.length === 0
          ? [{ label: "Ruleset #1", value: "Unchanged" }]
          : changes.map((c) => ({
              label: c.label,
              value: `${c.from} → ${c.to}`,
            }))),
        ...followers.flatMap((f, i) => {
          const prev = i === 0 ? state : followers[i - 1].rules;
          const diff = diffRows(prev, f.rules);
          return [
            {
              label: `Ruleset #${i + 2} starts`,
              value:
                f.startMode === "date"
                  ? `${formatRulesetDate(Math.floor(new Date(f.startDate).getTime() / 1000))}, snapped to Ruleset #${i + 1}'s cycle`
                  : `After ${Number(f.startCycles) || 1} cycle${Number(f.startCycles) === 1 ? "" : "s"} of Ruleset #${i + 1}`,
            },
            ...(diff.length === 0
              ? [
                  {
                    label: `Ruleset #${i + 2} rules`,
                    value: `Same as Ruleset #${i + 1}`,
                  },
                ]
              : diff.map((c) => ({
                  label: `Ruleset #${i + 2}: ${c.label}`,
                  value: `${c.from} → ${c.to}`,
                }))),
          ];
        }),
        ...(lastTimed && afterMode !== "cycle"
          ? [
              {
                label: "Afterwards",
                value:
                  afterMode === "wait"
                    ? "Wait — payments and issuance pause until new rules are queued"
                    : "Terminate — the last terms lock in forever",
              },
            ]
          : []),
        ...review.destinations.flatMap(destination => [
          { label: chainName(destination.chainId), value: `Project #${destination.projectId}; issuance per ${currencyLabel(destination.configs[0].metadata.baseCurrency, "base currency " + destination.configs[0].metadata.baseCurrency)}` },
          ...(review.destinations.length > 1 ? destination.changes : []),
          ...destination.starts.map((start, index) => ({ label: `${chainName(destination.chainId)} ruleset #${index + 1}`, value: `Starts around ${formatRulesetDate(start)}` })),
          ...(destination.validUntil !== undefined ? [{ label: `${chainName(destination.chainId)} execute before`, value: `${formatRulesetDate(destination.validUntil)}. Rebuild if unexecuted after this time; a Safe executed elsewhere can still execute late.` }] : []),
        ]),
      ]
    : [];

  return (
    <div>
      <p className="text-xs text-smoke-700">
        Anything you don&apos;t change carries forward, including payout
        recipients and the rule-change notice.
      </p>

      {projectChains.length > 1 ? <fieldset className="mt-4 space-y-2">
        <legend className="field-label">Queue on</legend>
        <div className="flex flex-wrap gap-2">{projectChains.map(([id]) => {
          const row = destinationsQuery.data?.find(item => item.chainId === id);
          const eligible = id === chainId || (primaryRelayable && relayrSupportsChains([chainId, id]) && row?.relayable && !!row.destination?.data.sources[action]);
          const selected = selectedChains.has(id);
          return <ChainPillButton key={id} chainId={id} selected={selected} ariaLabel={`${selected ? "Remove" : "Add"} ${chainName(id)}`}
            title={id === chainId ? undefined : !row ? "Checking…" : row.error ?? (!eligible ? "Edit this chain separately" : undefined)}
            disabled={busy || review !== null || id === chainId || !eligible} onClick={() => {
              setSelectedChains(previous => { const next = new Set(previous); if (next.has(id)) next.delete(id); else next.add(id); return next; });
              setReview(null); setFlowError(null);
            }}>{chainName(id)}</ChainPillButton>;
        })}</div>
        {projectChains.map(([id]) => {
          const row = id === chainId ? undefined : destinationsQuery.data?.find(item => item.chainId === id);
          const note = row?.error ?? (row && !(primaryRelayable && relayrSupportsChains([chainId, id]) && row.relayable && !!row.destination?.data.sources[action]) ? "Edit this chain separately." : null);
          return note ? <p key={id} className="text-xs text-smoke-700">{chainName(id)}: {note}</p> : null;
        })}
        <p className="text-xs text-smoke-600">Changed rules apply to the selected chains. Choose all mainnets or all testnets; each chain keeps its other settings, recipients, and rule-change notice. Safe accounts are queued separately.</p>
      </fieldset> : null}

      <QueueActionPicker
        data={data}
        action={action}
        disabled={busy || review !== null}
        onChange={onActionChange}
      />

      {source.option.requiresStartDate ? (
        <div className="mt-4">
          <span className="field-label">Start following rules</span>
          <DateTimeField
            value={scheduledStart}
            min={toLocalDateTimeInput(minimumScheduledStart)}
            disabled={busy || review !== null}
            onChange={(value) => {
              setScheduledStart(value);
              setReview(null);
              setFlowError(null);
            }}
            ariaLabel="Following rules start date and time"
            wrapperClassName="mt-1.5"
            inputClassName="input-well min-h-[40px] w-full px-3 text-sm"
          />
          <span className="mt-1 block text-xs text-smoke-600">
            The queued ruleset has no automatic end, so pick when these rules
            may replace it.
          </span>
          {!startValid && scheduledStart ? (
            <span className="mt-1 block text-xs font-medium text-red-700">
              Choose a future time after the queued ruleset starts.
            </span>
          ) : null}
        </div>
      ) : null}

      <RulesFields
        customNotice={baseline.notice === "custom"}
        rules={state}
        onChange={patch}
        onLimit={setLimit}
        disabled={busy}
        weightValid={weightValid}
      />

      {followers.map((f, i) => {
        const index = i + 1;
        const prev = index === 1 ? state : followers[i - 1].rules;
        const prevTimed = prev.duration > 0 && prev.duration !== FOREVER_SECONDS;
        return (
          <div
            key={f.id}
            className="mt-5 rounded-lg border border-smoke-200 bg-white p-4 max-sm:-mx-5 max-sm:rounded-none max-sm:border-x-0 max-sm:px-5"
          >
            <div className="flex items-center justify-between gap-3">
              <span className="text-sm font-medium text-ink">
                Ruleset #{index + 1}
              </span>
              <button
                type="button"
                onClick={() => removeFollower(f.id)}
                disabled={busy}
                className="shrink-0 text-xs font-medium text-smoke-700 underline underline-offset-2 hover:text-ink disabled:opacity-60"
              >
                Remove
              </button>
            </div>
            <div className="mt-3">
              <span className="field-label">Starts</span>
              <div className="mt-1.5 flex flex-wrap items-center gap-2.5">
                <select
                  value={f.startMode}
                  disabled={busy}
                  onChange={(e) =>
                    patchFollower(f.id, {
                      startMode: e.target.value as Follower["startMode"],
                    })
                  }
                  className="input-well select-caret min-h-[40px] w-36 px-3 pr-9 text-sm"
                >
                  <option value="cycles">After</option>
                  <option value="date">On a date</option>
                </select>
                {f.startMode === "cycles" ? (
                  <>
                    <input
                      type="text"
                      inputMode="numeric"
                      value={f.startCycles}
                      disabled={busy}
                      onChange={(e) =>
                        patchFollower(f.id, {
                          startCycles: e.target.value.slice(0, 5),
                        })
                      }
                      className={`input-well min-h-[40px] w-20 px-3 text-sm tabular-nums ${
                        followerStartOk(f) ? "" : "!border-red-400"
                      }`}
                    />
                    <span className="text-sm text-smoke-700">
                      cycle{Number(f.startCycles) === 1 ? "" : "s"} of Ruleset #
                      {index}
                    </span>
                  </>
                ) : (
                  <DateTimeField
                    value={f.startDate}
                    disabled={busy}
                    onChange={(startDate) => patchFollower(f.id, { startDate })}
                    ariaLabel={`Ruleset #${index + 1} start date and time`}
                    inputClassName="input-well min-h-[40px] px-3 text-sm"
                  />
                )}
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-smoke-700">
                {!prevTimed
                  ? `Ruleset #${index} needs a cycle length so Ruleset #${index + 1} knows when to start.`
                  : f.startMode === "cycles"
                    ? `Ruleset #${index} repeats that many times, then these rules take over.`
                    : `Rule changes land on cycle boundaries, so the start snaps to Ruleset #${index}'s first cycle ending at or after this date.`}
              </p>
            </div>
            <div className="mt-4">
              <RulesFields
                customNotice={baseline.notice === "custom"}
                rules={f.rules}
                onChange={(p) =>
                  patchFollower(f.id, { rules: { ...f.rules, ...p } })
                }
                onLimit={(li, lp) =>
                  patchFollower(f.id, {
                    rules: {
                      ...f.rules,
                      limits: f.rules.limits.map((l, j) =>
                        j === li ? { ...l, ...lp } : l,
                      ),
                    },
                  })
                }
                disabled={busy}
                weightValid={isWeightValid(f.rules.weight)}
              />
            </div>
          </div>
        );
      })}

      <div className="mt-4">
        <AddButton onClick={addFollower} disabled={busy}>
          Add a following ruleset
        </AddButton>
      </div>

      {lastTimed ? (
        <div className="mt-5 border-t border-smoke-200 pt-4">
          <span className="field-label">
            Afterwards — when Ruleset #{stagesRules.length} ends
          </span>
          <select
            value={afterMode}
            disabled={busy}
            onChange={(e) => {
              setAfterMode(e.target.value as AfterMode);
              setReview(null);
              setFlowError(null);
            }}
            className="input-well select-caret mt-1.5 min-h-[40px] !w-auto max-w-full px-3 pr-9 text-sm"
          >
            <option value="cycle">Cycle</option>
            <option value="wait">Wait</option>
            <option value="terminal">Terminate</option>
          </select>
          <p className="mt-1.5 text-xs leading-relaxed text-smoke-700">
            {afterMode === "wait"
              ? "Payments and issuance pause until the project owner queues more rules."
              : afterMode === "terminal"
                ? "These terms are locked in forever — they can never be changed again."
                : "The ruleset restarts each time it ends. Any issuance cut applies each cycle, and the project owner can still queue changes."}
          </p>
        </div>
      ) : null}

      <p className="mt-4 text-xs leading-relaxed text-smoke-700">
        Notice periods can delay starts to a later cycle boundary. Reviewed
        starts are estimates based on queueing now; custom approval hooks may
        impose additional conditions.
      </p>

      {limitBlock ? (
        <p className="mt-4 rounded-lg bg-amber-50 px-3 py-2 text-xs leading-relaxed text-amber-900">
          {limitBlock}
        </p>
      ) : null}

      <div className="mt-4 flex justify-end">
      <button
        onClick={() => void handleReview()}
        disabled={
          busy ||
          (isConnected &&
            (!weightValid ||
              !limitsValid ||
              !startValid ||
              !followersValid ||
              !durationsValid ||
              nonFinalOpenEnded ||
              !!limitBlock))
        }
        className="btn-primary min-h-[44px] px-5 text-sm"
      >
        {!isConnected ? "Sign in to continue" : "Queue new rules"}
      </button>
      </div>

      {review ? null : (
        <TxError
          error={flowError}
          className="mt-2 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-700"
        />
      )}

      {review ? (
        <TxProgress
          open
          title={success ? feedback.queued ? "Proposed to Safe" : "Rules queued" : "Confirm new rules"}
          rows={reviewRows}
          steps={destinationSteps(review.destinations, "Queue new rules")}
          receiptPending={busy && feedback.receiptPending}
          relayrProgress={feedback.relayrProgress}
          stepsIntro={feedback.stepsIntro}
          activeIndex={feedback.index ?? -1}
          status={status}
          error={flowError}
          busy={busy}
          complete={success}
          receiptUrl={txUrl}
          start={() => void handleConfirm()}
          next={flowError ? { label: 'Try again', onClick: () => void handleConfirm() } : null}
          onClose={() => {
            if (busy) return;
            if (success) { onDone(); return; }
            setReview(null);
            setFlowError(null);
          }}
        >
          {review.clearsPayouts ? (
            <p className="text-sm font-medium text-red-700">
              Payout limit removed — nothing can be paid out until you set a
              new limit.
            </p>
          ) : null}
        </TxProgress>
      ) : null}
    </div>
  );
}


/** The editable rule fields for one ruleset — Ruleset #1 and every follow-on ruleset render the same set. */
/** The shared duration control over the editor's seconds. An incomplete
 *  custom length reads as NaN, which the review refuses. */
function CycleLength({ seconds, onChange, disabled }: { seconds: number; onChange: (seconds: number) => void; disabled: boolean }) {
  const shown = (value: number): DurationFields =>
    durationFields(value) ?? { durationValue: "custom", customDuration: String(Math.round(value / 360) / 10), customUnit: "hours" };
  const [draft, setDraft] = useState(() => ({ seconds, fields: shown(seconds) }));
  // Another source's rules replaced the length under the control.
  if (Number.isInteger(seconds) && seconds !== draft.seconds) setDraft({ seconds, fields: shown(seconds) });
  return (
    <DurationSelect
      fields={draft.fields}
      zeroLabel={RULESET_LABELS.flexible}
      forever={false}
      disabled={disabled}
      onChange={(patch) => {
        const fields = { ...draft.fields, ...patch };
        const next = durationFieldsSeconds(fields) ?? Number.NaN;
        setDraft({ seconds: next, fields });
        onChange(next);
      }}
    />
  );
}

function RulesFields({
  rules,
  onChange,
  onLimit,
  disabled,
  weightValid,
  customNotice,
}: {
  /** The source rules name a notice contract this form does not know. */
  customNotice: boolean;
  rules: EditorState;
  onChange: (patch: Partial<EditorState>) => void;
  onLimit: (i: number, patch: Partial<LimitDraft>) => void;
  disabled: boolean;
  weightValid: boolean;
}) {
  const set = <K extends keyof EditorState>(key: K, value: EditorState[K]) =>
    onChange({ [key]: value } as Partial<EditorState>);
  return (
    <div className="mt-4 space-y-5">
      <section>
        <span className="field-label">{RULESET_LABELS.duration}</span>
        <CycleLength seconds={rules.duration} onChange={(seconds) => set("duration", seconds)} disabled={disabled} />
      </section>

      <section>
        <label className="block">
          <span className="field-label">{RULESET_LABELS.ruleChangeDeadline}</span>
          <p className="mt-1 text-xs text-smoke-700">
            How far ahead a later rule change must be queued once these rules begin.
          </p>
          <select
            value={rules.notice}
            disabled={disabled}
            onChange={(e) => set("notice", e.target.value as ApprovalDeadline)}
            className="input-well select-caret mt-1.5 min-h-[40px] !w-auto max-w-full px-3 pr-9 text-sm"
          >
            {(["3hours", "1day", "3days", "7days", "none"] as const).map((value) => (
              <option key={value} value={value}>
                {noticeLabel(value)}
              </option>
            ))}
            {customNotice ? <option value="custom">Custom contract (current)</option> : null}
          </select>
        </label>
      </section>

      {rules.baseCurrency === BASE_ETH || rules.baseCurrency === BASE_USD ? (
        <section>
          <label className="block">
            <span className="field-label">Issuance priced in</span>
            <select
              value={rules.baseCurrency}
              disabled={disabled}
              onChange={(e) => set("baseCurrency", Number(e.target.value))}
              className="input-well select-caret mt-1.5 min-h-[40px] !w-auto max-w-full px-3 pr-9 text-sm"
            >
              <option value={BASE_ETH}>ETH</option>
              <option value={BASE_USD}>USD</option>
            </select>
          </label>
        </section>
      ) : null}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <NumField
          label={RULESET_LABELS.issuance}
          value={rules.weight}
          onChange={(v) => set("weight", v)}
          disabled={disabled}
          invalid={!weightValid}
        />
        <PctField
          label={RULESET_LABELS.issuanceCut}
          note={PROTOCOL_CONCEPTS.issuanceCut}
          value={rules.weightCutPct}
          onChange={(v) => set("weightCutPct", v)}
          disabled={disabled}
        />
        <PctField
          label={RULESET_LABELS.reservedTokens}
          note={PROTOCOL_CONCEPTS.reservedShare}
          value={rules.reservedPct}
          onChange={(v) => set("reservedPct", v)}
          disabled={disabled}
        />
        <label className="block">
          <span className="field-label">
            <ConceptTerm note={PROTOCOL_CONCEPTS.cashOutTax}>{RULESET_LABELS.cashOutTax}</ConceptTerm>
          </span>
          <TaxValueInput
            pct={rules.cashOutTaxPct}
            onPct={(v) => set("cashOutTaxPct", v)}
            disabled={disabled}
            className={`input-well mt-1.5 min-h-[40px] w-full px-3 text-sm tabular-nums outline-none disabled:opacity-60 ${
              taxPctOk(rules.cashOutTaxPct) ? "" : "!border-red-400"
            }`}
          />
        </label>
      </div>

      <section>
        <span className="field-label">Payout limits</span>
        <p className="mt-1 text-xs text-smoke-700">
          The most that can leave the project each cycle. Remove it and
          nothing can be paid out.
        </p>
        <div className="mt-2 space-y-3">
          {rules.limits.map((l, i) => (
            <LimitRow
              key={l.token}
              limit={l}
              disabled={disabled}
              onChange={(patch) => onLimit(i, patch)}
            />
          ))}
          {rules.limits.length === 0 ? (
            <p className="text-xs text-smoke-500">
              No accounting tokens configured on this chain.
            </p>
          ) : null}
        </div>
      </section>

      <section>
        <span className="field-label">Other rules</span>
        <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
          <Toggle
            label="Pause payments"
            checked={rules.pausePay}
            onChange={(v) => set("pausePay", v)}
            disabled={disabled}
          />
          <Toggle
            label="Only project owner can send payouts"
            checked={rules.ownerMustSendPayouts}
            onChange={(v) => set("ownerMustSendPayouts", v)}
            disabled={disabled}
          />
          <Toggle
            label="Hold fees"
            checked={rules.holdFees}
            onChange={(v) => set("holdFees", v)}
            disabled={disabled}
          />
          <Toggle
            label="Pause credit transfers"
            checked={rules.pauseCreditTransfers}
            onChange={(v) => set("pauseCreditTransfers", v)}
            disabled={disabled}
          />
          <Toggle
            label="Pause shop item transfers"
            checked={rules.pause721Transfers}
            onChange={(v) => set("pause721Transfers", v)}
            disabled={disabled}
          />
          <Toggle
            label={RULESET_LABELS.ownerMinting}
            checked={rules.allowOwnerMinting}
            onChange={(v) => set("allowOwnerMinting", v)}
            disabled={disabled}
          />
          <Toggle
            label={RULESET_LABELS.setTerminals}
            checked={rules.allowSetTerminals}
            onChange={(v) => set("allowSetTerminals", v)}
            disabled={disabled}
          />
          <Toggle
            label={RULESET_LABELS.setController}
            checked={rules.allowSetController}
            onChange={(v) => set("allowSetController", v)}
            disabled={disabled}
          />
          <Toggle
            label={RULESET_LABELS.terminalMigration}
            checked={rules.allowTerminalMigration}
            onChange={(v) => set("allowTerminalMigration", v)}
            disabled={disabled}
          />
          <Toggle
            label={RULESET_LABELS.customToken}
            checked={rules.allowSetCustomToken}
            onChange={(v) => set("allowSetCustomToken", v)}
            disabled={disabled}
          />
          <Toggle
            label={RULESET_LABELS.addAccountingContext}
            checked={rules.allowAddAccountingContext}
            onChange={(v) => set("allowAddAccountingContext", v)}
            disabled={disabled}
          />
          <Toggle
            label={RULESET_LABELS.addPriceFeed}
            checked={rules.allowAddPriceFeed}
            onChange={(v) => set("allowAddPriceFeed", v)}
            disabled={disabled}
          />
        </div>
      </section>
    </div>
  );
}

// -------------------------------------------------------------- helpers --

function QueueActionPicker({
  data,
  action,
  disabled,
  onChange,
}: {
  data: PrefillData;
  action: QueueAction;
  disabled: boolean;
  onChange: (action: QueueAction) => void;
}) {
  return (
    <section className="mt-4">
      <span className="field-label">Queue position</span>
      <div
        className="mt-2 space-y-2"
        role={data.plan.options.length > 1 ? "radiogroup" : undefined}
        aria-label={data.plan.options.length > 1 ? "Queue position" : undefined}
      >
        {data.plan.options.map((option) => {
          const selected = option.action === action;
          const cycle = Number(option.source.cycleNumber);
          const status =
            option.action === "replace"
              ? data.latestApprovalStatus
              : option.action === "after"
                ? data.latestApprovalStatus
                : null;
          const label =
            option.action === "current"
              ? `Base new rules on current Cycle #${cycle}`
              : option.action === "replace"
                ? `Replace queued Cycle #${cycle}`
                : `Queue after Cycle #${cycle}`;
          let description: string;
          if (option.action === "current") {
            description =
              "Copies the current rules. The approval hook and cycle schedule set when the change can take effect.";
          } else if (option.action === "replace") {
            // "its scheduled cycle" overstates the guarantee: a long-DURATION approval hook
            // can push the replacement past that cycle to a later multiple, so the start the
            // user reads here can differ from the actual one by whole cycles.
            description = `${approvalStatusLabel(status)}. Copies this queued change and targets the next cycle its approval window allows.`;
            if (data.plan.hasMultipleQueuedRulesets) {
              description +=
                " Earlier queued changes stay in place.";
            }
          } else if (option.requiresStartDate) {
            description = `${approvalStatusLabel(status)}. This ruleset has no automatic end, so choose when the following rules may start.`;
          } else {
            description = `${approvalStatusLabel(status)}. Copies the last queued change and starts no earlier than ${formatRulesetDate(option.mustStartAtOrAfter ?? 0)}.`;
          }

          return data.plan.options.length > 1 ? (
            <OptionRow
              key={option.action}
              checked={selected}
              onSelect={() => {
                if (!selected) onChange(option.action);
              }}
              disabled={disabled}
              title={label}
              blurb={description}
            />
          ) : (
            <div key={option.action} className="text-sm">
              <span className="block font-medium text-ink">{label}</span>
              <span className="mt-0.5 block text-xs leading-relaxed text-smoke-700">
                {description}
              </span>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function formatRulesetDate(seconds: number): string {
  if (!seconds) return "the next eligible cycle";
  return formatDateTime(seconds);
}

export function queueSourceFingerprint(source: PrefillSource | undefined): string {
  return JSON.stringify(source, (_key, value) => typeof value === "bigint" ? value.toString() : value);
}

function queueSuccessCopy(action: QueueAction, start: number): string {
  if (action === "replace") {
    return `Queued rules replaced for the cycle scheduled around ${formatRulesetDate(start)}. Their parent ruleset's approval hook still decides whether they take effect.`;
  }
  if (action === "after") {
    return `Following rules queued no earlier than ${formatRulesetDate(start)}.`;
  }
  return "New rules queued. Their parent ruleset's approval hook and cycle schedule determine when they take effect.";
}

function hasPayoutLimit(limits: readonly CurrencyAmount[]): boolean {
  return limits.some((l) => l.amount > 0n);
}

function limitDraftFrom(a: TokenAccess): LimitDraft {
  const first = a.payoutLimits[0];
  // `JBFundAccessLimitGroup.payoutLimits` is an ARRAY: a token can carry limits in several
  // currencies at once, and they are additive within their reset windows. This editor models
  // one value per token, so anything past the first cannot be represented — and the queued
  // ruleset is immutable, so silently emitting only the first would permanently delete the
  // rest. Recorded here and blocked at the gate rather than dropped.
  const unrepresentable = a.payoutLimits.slice(1).filter((l) => l.amount > 0n);
  const currency = first?.currency ?? a.ctx.currency;
  let mode: LimitDraft["mode"] = "none";
  let amount = "";
  if (first && first.amount > 0n) {
    if (first.amount >= UNLIMITED_FLOOR) {
      mode = "unlimited";
    } else {
      mode = "limited";
      // JBCurrencyAmount always uses the accounting token's decimals.
      amount = formatUnits(first.amount, a.ctx.decimals);
    }
  }
  return {
    token: a.ctx.token as Address,
    symbol: a.symbol,
    decimals: a.ctx.decimals,
    currency,
    mode,
    amount,
    surplusAllowances: a.surplusAllowances,
    unrepresentableLimits: unrepresentable,
  };
}

/**
 * Why this ruleset cannot be queued from here, or null when it can.
 *
 * Fails CLOSED: the alternative is queueing an immutable ruleset that drops payout limits the
 * owner never chose to remove.
 */
export function multiCurrencyLimitBlock(
  limits: readonly Pick<LimitDraft, "symbol" | "unrepresentableLimits">[],
): string | null {
  const affected = limits.filter((l) => (l.unrepresentableLimits?.length ?? 0) > 0);
  if (!affected.length) return null;
  const names = affected.map((l) => l.symbol).join(", ");
  return `${names} ${affected.length === 1 ? "has" : "have"} payout limits in more than one currency, which this editor can't preserve. Queueing here would drop them — use a tool that edits fund-access limits directly.`;
}

/** The price pairs a ruleset's new issuance currency adds for the accepted tokens. */
export function newBaseFeedPairs(access: readonly { ctx: JBAccountingContext; symbol: string }[], current: number, bases: readonly number[]): FeedPair[] {
  const contexts = access.map(item => item.ctx);
  const key = (pair: { pricingCurrency: number; unitCurrency: number }) => `${pair.pricingCurrency}:${pair.unitCurrency}`;
  const known = new Set(requiredFeedPairs(contexts, current).map(key));
  const label = (currency: number) => access.find(item => item.ctx.currency === currency)?.symbol ?? currencyLabel(currency, `currency ${currency}`);
  const added = new Map<string, FeedPair>();
  for (const base of new Set(bases)) {
    for (const pair of requiredFeedPairs(contexts, base)) {
      if (!known.has(key(pair))) added.set(key(pair), { ...pair, aLabel: label(pair.pricingCurrency), bLabel: label(pair.unitCurrency) });
    }
  }
  return [...added.values()];
}

function noticeLabel(notice: ApprovalDeadline): string {
  return notice === "none" ? RULESET_LABELS.noDeadline : notice === "custom" ? "Custom contract" : DEADLINE_LABELS[notice];
}

type Change = { label: string; from: string; to: string };

/** Describe one editor state as label → human value, for diffing. */
function describe(s: EditorState): { label: string; value: string }[] {
  const rows: { label: string; value: string }[] = [
    {
      label: RULESET_LABELS.duration,
      value: Number.isInteger(s.duration)
        ? formatDuration(s.duration, { exact: true, zeroLabel: RULESET_LABELS.flexible })
        : "Incomplete",
    },
    { label: RULESET_LABELS.ruleChangeDeadline, value: noticeLabel(s.notice) },
    { label: "Issuance priced in", value: currencyLabel(s.baseCurrency, `currency ${s.baseCurrency}`) },
    {
      label: RULESET_LABELS.issuance,
      value: `${Number(s.weight)} tokens per unit`,
    },
    { label: RULESET_LABELS.issuanceCut, value: `${Number(s.weightCutPct)}%` },
    { label: RULESET_LABELS.reservedTokens, value: `${Number(s.reservedPct)}%` },
    { label: RULESET_LABELS.cashOutTax, value: cashOutTaxValue(pctToBp(s.cashOutTaxPct)) },
    { label: "Payments", value: s.pausePay ? "Paused" : "Open" },
    {
      label: "Payouts",
      value: s.ownerMustSendPayouts ? "Project owner only" : "Anyone",
    },
    { label: "Hold fees", value: s.holdFees ? "Yes" : "No" },
    {
      label: RULESET_LABELS.creditTransfers,
      value: s.pauseCreditTransfers ? "Paused" : "Allowed",
    },
    {
      label: "Eligible shop item transfers",
      value: s.pause721Transfers ? "Paused" : "Allowed",
    },
    {
      label: RULESET_LABELS.ownerMinting,
      value: s.allowOwnerMinting ? "On" : "Off",
    },
    { label: RULESET_LABELS.setTerminals, value: s.allowSetTerminals ? "On" : "Off" },
    { label: RULESET_LABELS.setController, value: s.allowSetController ? "On" : "Off" },
    {
      label: RULESET_LABELS.terminalMigration,
      value: s.allowTerminalMigration ? "On" : "Off",
    },
    { label: RULESET_LABELS.customToken, value: s.allowSetCustomToken ? "On" : "Off" },
    {
      label: RULESET_LABELS.addAccountingContext,
      value: s.allowAddAccountingContext ? "On" : "Off",
    },
    { label: RULESET_LABELS.addPriceFeed, value: s.allowAddPriceFeed ? "On" : "Off" },
  ];
  for (const l of s.limits) {
    const unit = currencyLabel(l.currency, l.symbol);
    rows.push({
      label: `Payout limit (${l.symbol})`,
      value:
        l.mode === "none"
          ? "None"
          : l.mode === "unlimited"
            ? `Unlimited ${unit}`
            : `${Number(l.amount)} ${unit}`,
    });
  }
  return rows;
}

/** The changed rows between two editor states. */
function diffRows(baseline: EditorState, next: EditorState): Change[] {
  const a = describe(baseline);
  const b = describe(next);
  const out: Change[] = [];
  for (let i = 0; i < a.length; i++) {
    if (a[i].value !== b[i].value) {
      out.push({ label: a[i].label, from: a[i].value, to: b[i].value });
    }
  }
  return out;
}

function NumField({
  label,
  value,
  onChange,
  disabled,
  invalid,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  disabled: boolean;
  invalid?: boolean;
}) {
  return (
    <label className="block">
      <span className="field-label">{label}</span>
      <input
        type="text"
        inputMode="decimal"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        disabled={disabled}
        className={`input-well mt-1.5 min-h-[40px] w-full px-3 text-sm tabular-nums disabled:opacity-60 ${
          invalid ? "!border-red-400" : ""
        }`}
      />
    </label>
  );
}

function PctField({
  label,
  value,
  onChange,
  disabled,
  note,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  disabled: boolean;
  /** What the field MEANS. These write an IMMUTABLE ruleset, so this is the highest-stakes
   *  place in the app to leave a term unexplained. */
  note?: string;
}) {
  return (
    <label className="block">
      <span className="field-label">
        {note ? <ConceptTerm note={note}>{label}</ConceptTerm> : label}
      </span>
      <div className="input-well mt-1.5 flex items-center px-3">
        <input
          type="text"
          inputMode="decimal"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          disabled={disabled}
          className="min-h-[40px] w-full bg-transparent text-sm tabular-nums outline-none disabled:opacity-60"
        />
        <span className="ml-2 shrink-0 text-sm text-smoke-700">%</span>
      </div>
    </label>
  );
}

function Toggle({
  label,
  checked,
  onChange,
  disabled,
}: {
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled: boolean;
}) {
  return (
    <label className="flex items-start gap-2 text-sm text-smoke-900">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        disabled={disabled}
      />
      {label}
    </label>
  );
}

function LimitRow({
  limit,
  disabled,
  onChange,
}: {
  limit: LimitDraft;
  disabled: boolean;
  onChange: (patch: Partial<LimitDraft>) => void;
}) {
  const unit = currencyLabel(limit.currency, limit.symbol);
  return (
    <div>
      <div className="flex items-center justify-between gap-3">
        <span className="text-sm font-medium text-ink">{limit.symbol}</span>
        <select
          value={limit.mode}
          disabled={disabled}
          onChange={(e) =>
            onChange({ mode: e.target.value as LimitDraft["mode"] })
          }
          className="input-well select-caret min-h-[36px] !w-auto px-2.5 pr-9 text-xs"
        >
          <option value="none">No payouts</option>
          <option value="limited">Limited</option>
          <option value="unlimited">Unlimited</option>
        </select>
      </div>
      {limit.mode === "limited" ? (
        <div className="input-well mt-2 flex items-center px-3">
          <input
            type="text"
            inputMode="decimal"
            value={limit.amount}
            onChange={(e) => onChange({ amount: e.target.value })}
            disabled={disabled}
            placeholder="0"
            aria-label={`Payout limit in ${unit}`}
            className="min-h-[40px] w-full bg-transparent text-sm tabular-nums outline-none disabled:opacity-60"
          />
          <span className="ml-2 shrink-0 text-sm text-smoke-700">{unit}</span>
        </div>
      ) : null}
    </div>
  );
}
