"use client";

import { rulesetHookIdentity, rulesetExtraHook, rulesetShop } from "@/lib/ruleset-data-hook";
import { AddressLink } from "@/components/ui/AddressLink";
import { projectDisplayKey } from '@/lib/project-display-cache'

import {
  accountingContextSymbolsQuery,
  allRulesetsQuery,
  currentRulesetQuery,
  upcomingRulesetQuery,
} from '@/lib/project-display-queries'
import {
  USD_CURRENCY_ID,
  jbFundAccessLimitsAbi,
  jbSplitsAbi,
  type JBChainId,
} from "@bananapus/nana-sdk-core";
import {
  RESERVED_TOKEN_SPLIT_GROUP_ID,
  decode721RulesetMetadata,
  payoutSplitGroupId,
  tokenCurrencyId,
  v6Address,
  type JBRulesetWithMetadata,
} from "@bananapus/nana-sdk-core/v6";
import { getPublicClient } from "@wagmi/core";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useState, type ReactNode } from "react";
import { editReservedSplitsHash, useTabHashAction } from "@/components/project/Tabs";
import { zeroAddress, type Address, type PublicClient } from "viem";
import { SplitRecipient } from "@/components/project/SplitRecipient";
import { usePublicClient } from "wagmi";
import { ChainIcon } from "@/components/ChainIcon";
import { RulesetsTabSkeleton } from "@/components/LoadingSkeletons";
import { Skeleton, SkeletonTable } from "@/components/ui/Skeleton";
import { EditSplitsFlow } from "@/components/project/EditSplitsFlow";
import { QueueRulesetFlow } from "@/components/project/QueueRulesetFlow";
import {
  basisPoints,
  billionthsToPct,
  cashOutTaxValue,
  formatCountdown,
  formatDate,
  formatDateTime,
  formatDuration,
  formatTokenAmount,
  truncateAddress,
} from "@/lib/format";
import type { RawSplit } from "@/lib/splits-types";
import { useProjectTokenSymbol } from "@/hooks/useProjectTokenSymbol";
import { baseCurrencyLabel } from "@/lib/token-symbol";
import { chainName } from "@/lib/urn";
import { DEADLINE_LABELS } from "@/lib/launch";
import { RULESET_LABELS } from "@/lib/ruleset-labels";
import { wagmiConfig } from "@/providers/Providers";
import { ConceptTerm } from "@/components/project/ConceptTerm";
import { PROTOCOL_CONCEPTS } from "@/lib/protocol-concepts";
import Link from "next/link";

/** Fund-access amounts at/above this are stored as "no limit". */
const UNLIMITED_FLOOR = 2n ** 200n;
/** Reserved-split sentinel meaning "burn this portion". */

type AccountingContext = {
  token: `0x${string}`;
  decimals: number;
  currency: number;
  symbol: string;
};

type CurrencyAmount = { amount: bigint; currency: number };

type Entry = {
  data: JBRulesetWithMetadata;
  tag: "Past" | "Current" | "Upcoming";
};

const DEADLINE_CONTRACTS = [
  ["JBDeadline3Hours", DEADLINE_LABELS["3hours"]],
  ["JBDeadline1Day", DEADLINE_LABELS["1day"]],
  ["JBDeadline3Days", DEADLINE_LABELS["3days"]],
  ["JBDeadline7Days", DEADLINE_LABELS["7days"]],
] as const;

/** Human name for a ruleset's approval hook; null when there's none. */
function approvalHookLabel(
  chainId: JBChainId,
  hook: string | undefined,
): string | null {
  if (!hook || hook === zeroAddress) return null;
  for (const [contract, label] of DEADLINE_CONTRACTS) {
    try {
      if (v6Address(contract, chainId).toLowerCase() === hook.toLowerCase()) {
        return label;
      }
    } catch {
      // The deadline contract isn't deployed on this chain.
    }
  }
  return `Approval hook ${truncateAddress(hook)}`;
}

type RuleRow = {
  section: string;
  label: string;
  value: string;
  hint?: string;
  address?: Address;
};

type RulesetSyncField = {
  key: string;
  label: string;
  raw: string;
  value: string;
};

type ChainRulesetSnapshot = {
  chainId: JBChainId;
  projectId: number;
  ruleset: JBRulesetWithMetadata | null;
  error: boolean;
};

/**
 * Configured characteristics used by website/ to decide whether omnichain
 * rulesets are synced. Live timing, cycle number, ruleset id, and live weight
 * are deliberately excluded: omnichain transactions land in different
 * blocks, and an auto-cycling weight can legitimately be at a different live
 * point while the rules themselves remain identical.
 */
function rulesetSyncFields(entry: JBRulesetWithMetadata, chainId: JBChainId): RulesetSyncField[] {
  const { ruleset: r, metadata: m } = entry;
  const dataHook = String(m.dataHook ?? zeroAddress);
  const hookValue =
    dataHook.toLowerCase() === zeroAddress ? "None" : rulesetHookIdentity(chainId, dataHook).name;

  return [
    {
      key: "duration",
      label: RULESET_LABELS.duration,
      raw: String(r.duration),
      value: r.duration > 0 ? formatDuration(r.duration) : RULESET_LABELS.flexible,
    },
    {
      key: "weightCutPercent",
      label: RULESET_LABELS.issuanceCut,
      raw: String(r.weightCutPercent),
      value:
        r.weightCutPercent > 0
          ? `${billionthsToPct(r.weightCutPercent)} each cycle`
          : "None",
    },
    {
      key: "reservedPercent",
      label: RULESET_LABELS.reservedTokens,
      raw: String(m.reservedPercent),
      value: m.reservedPercent > 0 ? basisPoints(m.reservedPercent) : "None",
    },
    {
      key: "cashOutTaxRate",
      label: RULESET_LABELS.cashOutTax,
      raw: String(m.cashOutTaxRate),
      value:
        m.cashOutTaxRate >= 10_000
          ? "Cash outs off"
          : m.cashOutTaxRate > 0
            ? cashOutTaxValue(m.cashOutTaxRate)
            : "None",
    },
    {
      key: "baseCurrency",
      label: "Base currency",
      raw: String(m.baseCurrency),
      value: baseCurrencyLabel(m.baseCurrency, undefined),
    },
    {
      key: "pausePay",
      label: "Payments",
      raw: String(m.pausePay),
      value: m.pausePay ? "Paused" : "Open",
    },
    {
      key: "pauseCreditTransfers",
      label: RULESET_LABELS.creditTransfers,
      raw: String(m.pauseCreditTransfers),
      value: m.pauseCreditTransfers ? "Paused" : "Allowed",
    },
    {
      key: "pause721Transfers",
      label: "Eligible shop item transfers",
      raw: String(
        decode721RulesetMetadata(Number(m.metadata ?? 0)).pauseTransfers,
      ),
      value: decode721RulesetMetadata(Number(m.metadata ?? 0)).pauseTransfers
        ? "Paused"
        : "Allowed",
    },
    {
      key: "allowOwnerMinting",
      label: RULESET_LABELS.ownerMinting,
      raw: String(m.allowOwnerMinting),
      value: m.allowOwnerMinting ? "Allowed" : "Not allowed",
    },
    {
      key: "allowSetTerminals",
      label: RULESET_LABELS.setTerminals,
      raw: String(m.allowSetTerminals),
      value: m.allowSetTerminals ? "Allowed" : "Not allowed",
    },
    {
      key: "allowSetController",
      label: RULESET_LABELS.setController,
      raw: String(m.allowSetController),
      value: m.allowSetController ? "Allowed" : "Not allowed",
    },
    {
      key: "allowTerminalMigration",
      label: RULESET_LABELS.terminalMigration,
      raw: String(m.allowTerminalMigration),
      value: m.allowTerminalMigration ? "Allowed" : "Not allowed",
    },
    {
      key: "holdFees",
      label: "Hold fees",
      raw: String(m.holdFees),
      value: m.holdFees ? "Yes" : "No",
    },
    {
      key: "useDataHookForPay",
      label: "Use data hook for payments",
      raw: String(m.useDataHookForPay),
      value: m.useDataHookForPay ? "Yes" : "No",
    },
    {
      key: "useDataHookForCashOut",
      label: "Use data hook for cash outs",
      raw: String(m.useDataHookForCashOut),
      value: m.useDataHookForCashOut ? "Yes" : "No",
    },
    {
      key: "dataHook",
      label: "Data hook",
      raw: dataHook.toLowerCase(),
      value: hookValue,
    },
  ];
}

function RulesetChainStatus({
  snapshots,
  loading,
}: {
  snapshots: readonly ChainRulesetSnapshot[] | undefined;
  loading: boolean;
}) {
  if (loading) {
    return (
      <Skeleton
        className="mx-auto mt-4 h-3 w-48 rounded"
        role="status"
        aria-label="Checking rules across chains"
      />
    );
  }
  if (!snapshots?.length) return null;

  const verified = snapshots.filter(
    (
      snapshot,
    ): snapshot is ChainRulesetSnapshot & {
      ruleset: JBRulesetWithMetadata;
    } => !!snapshot.ruleset,
  );
  const unavailable = snapshots.filter((snapshot) => !snapshot.ruleset);

  if (verified.length < 2) {
    return unavailable.length ? (
      <p className="mt-4 text-center text-xs text-smoke-500">
        Couldn&apos;t compare the rules on every chain.
      </p>
    ) : null;
  }

  const fieldsByChain = verified.map((snapshot) => ({
    ...snapshot,
    fields: rulesetSyncFields(snapshot.ruleset, snapshot.chainId),
  }));
  const baseline = fieldsByChain[0].fields;
  const differences = baseline.filter((field) =>
    fieldsByChain.some((snapshot) => {
      const candidate = snapshot.fields.find((item) => item.key === field.key);
      return candidate?.raw !== field.raw;
    }),
  );

  if (!differences.length && !unavailable.length) {
    return (
      <div className="mt-4 flex flex-wrap items-center justify-center gap-2 text-sm text-melon-700">
        <span className="flex -space-x-1" aria-hidden>
          {verified.map((snapshot) => (
            <ChainIcon
              key={snapshot.chainId}
              chainId={snapshot.chainId}
              size={18}
              className="ring-2 ring-white"
            />
          ))}
        </span>
        <span className="font-medium">Synced across all chains</span>
      </div>
    );
  }

  if (!differences.length) {
    return (
      <div className="callout callout-warning mt-4 text-sm">
        <p className="font-medium text-ink">Couldn&apos;t verify every chain</p>
        <p className="mt-1 text-xs text-smoke-700">
          The verified chains have matching rules, but{" "}
          {unavailable.map((row) => chainName(row.chainId)).join(", ")} could
          not be checked.
        </p>
      </div>
    );
  }

  return (
    <div className="callout callout-warning mt-4 text-sm">
      <p className="font-medium text-ink">Rules differ by chain</p>
      <p className="mt-1 text-xs text-smoke-700">
        Only the settings below differ. Live timing, cycle number, and current
        issuance weight are not part of this comparison.
      </p>
      <div className="mt-3 divide-y divide-smoke-200 border-y border-smoke-200">
        {differences.map((field) => (
          <div
            key={field.key}
            className="grid gap-2 py-3 sm:grid-cols-[10rem_minmax(0,1fr)]"
          >
            <p className="text-xs font-medium text-smoke-700">{field.label}</p>
            <div className="flex flex-wrap gap-x-5 gap-y-2">
              {fieldsByChain.map((snapshot) => {
                const value = snapshot.fields.find(
                  (item) => item.key === field.key,
                )?.value;
                return (
                  <div
                    key={snapshot.chainId}
                    className="inline-flex items-center gap-1.5"
                  >
                    <ChainIcon chainId={snapshot.chainId} size={16} />
                    <span className="text-xs text-smoke-500">
                      {chainName(snapshot.chainId)}:
                    </span>
                    <span className="text-xs font-medium text-ink">
                      {field.key === "dataHook" && snapshot.ruleset.metadata.dataHook && snapshot.ruleset.metadata.dataHook !== zeroAddress ? (
                        <HookContract name={value ?? "Unrecognized data hook"} address={snapshot.ruleset.metadata.dataHook} chainId={snapshot.chainId} />
                      ) : value ?? "—"}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>
      {unavailable.length ? (
        <p className="mt-2 text-xs text-smoke-700">
          Couldn&apos;t verify{" "}
          {unavailable.map((row) => chainName(row.chainId)).join(", ")}.
        </p>
      ) : null}
    </div>
  );
}

/** Every rule as a label/value row, in mainstream language. */
function ruleRows(
  entry: JBRulesetWithMetadata,
  chainId: JBChainId,
  tokenSymbol: string,
  contexts: readonly AccountingContext[] | undefined,
): RuleRow[] {
  const { ruleset: r, metadata: m } = entry;
  const base = baseCurrencyLabel(m.baseCurrency, contexts);
  return [
    { section: "Cycle", label: "Start", value: formatDateTime(r.start) },
    {
      section: "Cycle",
      label: RULESET_LABELS.duration,
      value: r.duration > 0 ? formatDuration(r.duration) : RULESET_LABELS.flexible,
      hint: r.duration > 0 ? undefined : "Rules last until changed",
    },
    {
      section: "Cycle",
      label: RULESET_LABELS.ruleChangeDeadline,
      value: approvalHookLabel(chainId, r.approvalHook) ?? RULESET_LABELS.noDeadline,
    },
    {
      section: "Token",
      label: RULESET_LABELS.issuance,
      value:
        r.weight > 0n
          ? `${formatTokenAmount(r.weight, 18, 2)} ${tokenSymbol} per ${base}`
          : "No new tokens for payments",
    },
    {
      section: "Token",
      label: RULESET_LABELS.issuanceCut,
      value:
        r.weightCutPercent > 0
          ? `Rate drops ${billionthsToPct(r.weightCutPercent)} each cycle`
          : "None",
    },
    {
      section: "Token",
      label: RULESET_LABELS.reservedTokens,
      value: m.reservedPercent > 0 ? basisPoints(m.reservedPercent) : "None",
      hint:
        m.reservedPercent > 0
          ? "This share of new tokens goes to the recipients below. Payers receive the rest."
          : undefined,
    },
    {
      section: "Token",
      label: RULESET_LABELS.cashOutTax,
      value:
        m.cashOutTaxRate >= 10_000
          ? "Cash outs off"
          : m.cashOutTaxRate > 0
            ? cashOutTaxValue(m.cashOutTaxRate)
            : "None",
    },
    {
      section: "Token",
      label: RULESET_LABELS.creditTransfers,
      value: m.pauseCreditTransfers ? "Paused" : "Allowed",
    },
    {
      section: "Shop",
      label: "Eligible item transfers",
      value: decode721RulesetMetadata(Number(m.metadata ?? 0)).pauseTransfers
        ? "Paused"
        : "Allowed",
      hint: "Only items created with this control enabled are affected. Creating and burning items remain allowed.",
    },
    {
      section: "Token",
      label: RULESET_LABELS.ownerMinting,
      value: m.allowOwnerMinting ? "Allowed" : "Not allowed",
    },
    {
      section: "Other rules",
      label: "Who can send payouts",
      value: m.ownerMustSendPayouts ? "Project owner only" : "Anyone",
    },
    {
      section: "Other rules",
      label: "Hold fees",
      value: m.holdFees ? "Yes" : "No",
    },
    {
      section: "Other rules",
      label: RULESET_LABELS.setTerminals,
      value: m.allowSetTerminals ? "Allowed" : "Not allowed",
    },
    {
      section: "Other rules",
      label: RULESET_LABELS.setController,
      value: m.allowSetController ? "Allowed" : "Not allowed",
    },
    {
      section: "Other rules",
      label: RULESET_LABELS.terminalMigration,
      value: m.allowTerminalMigration ? "Allowed" : "Not allowed",
    },
    {
      section: "Other rules",
      label: RULESET_LABELS.customToken,
      value: m.allowSetCustomToken ? "Allowed" : "Not allowed",
    },
    {
      section: "Other rules",
      label: RULESET_LABELS.addAccountingContext,
      value: m.allowAddAccountingContext ? "Allowed" : "Not allowed",
    },
    {
      section: "Other rules",
      label: RULESET_LABELS.addPriceFeed,
      value: m.allowAddPriceFeed ? "Allowed" : "Not allowed",
    },
    ...dataHookRows(m, chainId),
  ];
}

/**
 * The data hook and what it is used for. A custom data hook can change what a
 * payment mints and what a cash out returns, so a visitor checking the rules
 * sees it beside them, not only in the cross-chain comparison.
 */
export function dataHookRows(m: JBRulesetWithMetadata["metadata"], chainId: JBChainId): RuleRow[] {
  const dataHook = m.dataHook ?? zeroAddress;
  const identity = rulesetHookIdentity(chainId, dataHook);
  const none = dataHook.toLowerCase() === zeroAddress;
  return [
    {
      section: "Other rules",
      label: "Cash outs use total surplus",
      value: m.scopeCashOutsToLocalBalances ? "No, this chain only" : "Yes",
    },
    {
      section: "Other rules",
      label: "Use data hook for payments",
      value: m.useDataHookForPay ? "Yes" : "No",
    },
    {
      section: "Other rules",
      label: "Use data hook for cash outs",
      value: m.useDataHookForCashOut ? "Yes" : "No",
    },
    {
      section: "Other rules",
      label: "Data hook",
      value: identity.name,
      address: none ? undefined : dataHook,
      hint: identity.description,
    },
  ];
}

function HookContract({ name, chainId, address }: { name: string; chainId: JBChainId; address: Address }) {
  return <AddressLink address={address} chainId={chainId} explorer title={address}>
    {name} <span className="whitespace-nowrap text-xs font-normal underline decoration-smoke-300 underline-offset-2">{truncateAddress(address)}</span>
  </AddressLink>;
}

function hookActions(pay: boolean, cashOut: boolean) {
  return pay && cashOut ? "payments and cash outs" : pay ? "payments" : cashOut ? "cash outs" : null;
}

function OmnichainHookDetails({ entry, client, chainId, projectId }: {
  entry: JBRulesetWithMetadata; client?: PublicClient; chainId: JBChainId; projectId: number;
}) {
  const { dataHook, useDataHookForPay: pay, useDataHookForCashOut: cashOut, scopeCashOutsToLocalBalances } = entry.metadata;
  const id = BigInt(entry.ruleset.id);
  const query = useQuery({
    queryKey: [...projectDisplayKey({ chainId, projectId: BigInt(projectId) }, "rulesetHookSettings"), entry.ruleset.id, dataHook],
    enabled: !!client,
    staleTime: 60_000,
    queryFn: async () => {
      const [shop, extra] = await Promise.all([
        rulesetShop(client!, dataHook, BigInt(projectId), id),
        rulesetExtraHook(client!, dataHook, BigInt(projectId), id),
      ]);
      return { shop, extra };
    },
  });
  if (!query.data) return query.isError
    ? <>Hook settings unavailable. <button type="button" className="underline" onClick={() => void query.refetch()}>Try again</button></>
    : <>Reading this ruleset’s hook settings…</>;
  const { shop, extra } = query.data;
  const shopCashOut = shop[0] !== zeroAddress && shop[1];
  const shopActions = shop[0] === zeroAddress ? null : hookActions(pay, cashOut && shopCashOut);
  const extraActions = extra.dataHook === zeroAddress ? null : hookActions(pay && extra.useDataHookForPay, cashOut && !shopCashOut && extra.useDataHookForCashOut);
  return <>
    {shopActions ? <span className="block"><HookContract name="NFT shop" chainId={chainId} address={shop[0]} /> {pay && cashOut && shopCashOut ? "can issue items on payments and redeem them on cash outs." : pay ? "can issue items on payments." : "can redeem items on cash outs."}</span> : null}
    {extraActions ? <span className="block"><HookContract name={rulesetHookIdentity(chainId, extra.dataHook).name} chainId={chainId} address={extra.dataHook} /> handles {extraActions}.</span> : null}
    {cashOut && !shopCashOut && !scopeCashOutsToLocalBalances ? <span className="block">Cash outs include supply and surplus from linked chains.</span> : null}
    {!shopActions && !extraActions ? <span className="block">No additional hooks handle payments or cash outs in this ruleset.</span> : null}
  </>;
}

export function formatLimits(
  limits: readonly CurrencyAmount[],
  ctx: AccountingContext,
): string {
  if (!limits.length) return "None";
  return limits
    .map((limit) => {
      const isTokenKeyed =
        limit.currency === ctx.currency ||
        limit.currency === tokenCurrencyId(ctx.token);
      const symbol =
        limit.currency === 1
          ? "ETH"
          : limit.currency === USD_CURRENCY_ID(6)
            ? "USD"
            : isTokenKeyed
              ? ctx.symbol
              : `currency ${limit.currency}`;
      // Fund-access amounts are stored in the TERMINAL TOKEN's decimals whatever
      // currency denominates them — "Amounts use the same decimal precision as the
      // terminal token (e.g. 18 for ETH, 6 for USDC)" (JBFundAccessLimitGroup.sol).
      // JBTerminalStore.recordPayoutFor compares the request against the limit with
      // no decimal conversion and then converts by PRICE alone, which only works if
      // both are already in the token's decimals. Assuming 18 for a base-currency
      // limit reads 1e12× too small on 6-decimal USDC; it looks right on ETH only
      // because ETH's decimals happen to be 18.
      const dec = ctx.decimals;
      return limit.amount >= UNLIMITED_FLOOR
        ? `Unlimited ${symbol}`
        : `${formatTokenAmount(limit.amount, dec)} ${symbol}`;
    })
    .join(" + ");
}

function StackedRule({
  label,
  value,
  hint,
  note,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  /** What the label MEANS. The payout-limit / surplus-allowance pair is the one people
   *  conflate, and both control real money leaving the treasury. */
  note?: string;
}) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-smoke-500">
        {note ? <ConceptTerm note={note}>{label}</ConceptTerm> : label}
      </dt>
      <dd className="mt-1 text-left font-medium leading-snug text-ink [overflow-wrap:anywhere]">
        {value}
      </dd>
      {hint ? (
        <p className="mt-1 text-xs italic leading-snug text-smoke-400">{hint}</p>
      ) : null}
    </div>
  );
}

function Pip() {
  return (
    <span aria-hidden className="mx-2 text-smoke-300">
      |
    </span>
  );
}

function ArrowButton({
  direction,
  disabled,
  onClick,
}: {
  direction: "prev" | "next";
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      aria-label={direction === "prev" ? "Earlier ruleset" : "Later ruleset"}
      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-smoke-300 text-smoke-700 transition-colors hover:border-smoke-400 hover:text-ink disabled:opacity-40"
    >
      <svg
        viewBox="0 0 24 24"
        className="h-4 w-4"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
      >
        {direction === "prev" ? (
          <path d="m15 6-6 6 6 6" />
        ) : (
          <path d="m9 6 6 6-6 6" />
        )}
      </svg>
    </button>
  );
}

function SplitsList({
  splits,
  chainId,
  /** The 0x…dead sentinel means BURN only in the reserved group. A payout split to that
   *  address is an ordinary (if unwise) payout, and labelling it "Burn" misreports where the
   *  money goes. */
  showBurn = false,
}: {
  splits: readonly RawSplit[];
  chainId: JBChainId;
  showBurn?: boolean;
}) {
  const total = splits.reduce((sum, sp) => sum + sp.percent, 0);
  const leftover = 1e9 - total;

  return (
    <dl className="mt-2 space-y-1.5 text-sm">
      {splits.map((sp, i) => (
        <div key={i} className="flex items-baseline justify-between gap-3">
          <dt className="min-w-0 text-smoke-700">
            <SplitRecipient
              split={sp}
              chainId={chainId}
              showBurn={showBurn}
            />
            {sp.lockedUntil > 0 ? (
              <span className="block text-xs text-smoke-500">
                Locked until {formatDate(sp.lockedUntil)}
              </span>
            ) : null}
          </dt>
          <dd className="font-medium text-ink">
            {billionthsToPct(sp.percent)}
          </dd>
        </div>
      ))}
      {splits.length === 0 || leftover > 0 ? (
        <div className="flex items-baseline justify-between gap-3">
          <dt className="text-smoke-700">Project owner</dt>
          <dd className="font-medium text-ink">
            {splits.length === 0 ? "100%" : billionthsToPct(leftover)}
          </dd>
        </div>
      ) : null}
    </dl>
  );
}

/**
 * Rulesets tab for custom (non-revnet) projects (website/ parity:
 * renderRulesetsFundsSection, read-only). Cycle carousel over past, current,
 * and upcoming rulesets; rules grid; per-token funds access; payout and
 * reserved splits.
 */
export function RulesetsTab({
  chainId,
  projectId,
  chains,
}: {
  chainId: JBChainId;
  projectId: number;
  chains: readonly [number, number][];
}) {
  const queryClient = useQueryClient();
  const publicClient = usePublicClient({ chainId }) as PublicClient | undefined;
  const [selectedRulesetId, setSelectedRulesetId] = useState<number | null>(null);
  // The editor only exists on the current ruleset.
  useTabHashAction(editReservedSplitsHash(false), useCallback(() => setSelectedRulesetId(null), []));

  const projectChains = useMemo(() => {
    const source = chains.length ? chains : [[chainId, projectId]];
    return Array.from(
      new Map(
        source.map(([id, pid]) => [id, [id as JBChainId, pid] as const]),
      ).values(),
    );
  }, [chainId, chains, projectId]);
  const args = { chainId, projectId: BigInt(projectId) };
  const currentQuery = useQuery({
    ...currentRulesetQuery(publicClient!, args),
    enabled: !!publicClient,
  });
  const upcomingQuery = useQuery({
    ...upcomingRulesetQuery(publicClient!, args),
    enabled: !!publicClient,
  });
  const historyQuery = useQuery({
    ...allRulesetsQuery(publicClient!, { ...args, size: 50n }),
    enabled: !!publicClient,
  });
  const { data: contexts } = useQuery({
    ...accountingContextSymbolsQuery(publicClient!, queryClient, args),
    enabled: !!publicClient,
  });
  const { data: projectToken } = useProjectTokenSymbol(chainId, projectId);
  const sym = projectToken?.symbol ?? "tokens";
  const isLoading = currentQuery.isLoading;
  const isError = currentQuery.isError;
  const rulesets = useMemo(() => currentQuery.data ? ({
    current: currentQuery.data,
    upcoming: upcomingQuery.data,
    all: historyQuery.data ?? [],
  }) : undefined, [currentQuery.data, upcomingQuery.data, historyQuery.data]);

  const chainQueries = useQueries({ queries: projectChains.map(([id, pid]) => {
    const client = getPublicClient(wagmiConfig, { chainId: id }) as PublicClient | undefined;
    return { ...currentRulesetQuery(client!, { chainId: id, projectId: BigInt(pid) }), enabled: !!client && projectChains.length > 1 };
  }) });
  const chainRulesets: ChainRulesetSnapshot[] = projectChains.map(([id, pid], index) => ({
    chainId: id,
    projectId: pid,
    ruleset: chainQueries[index].data?.ruleset.id ? chainQueries[index].data! : null,
    error: chainQueries[index].isError,
  }));
  const chainRulesetsLoading = chainQueries.some(query => query.isLoading);

  const entries = useMemo((): Entry[] => {
    if (!rulesets || rulesets.current.ruleset.id === 0) return [];
    const { current, upcoming, all } = rulesets;
    const past = all
      .filter(
        (e) =>
          e.ruleset.id !== current.ruleset.id &&
          e.ruleset.start < current.ruleset.start,
      )
      .sort((a, b) => a.ruleset.start - b.ruleset.start)
      .map((data): Entry => ({ data, tag: "Past" }));
    const out: Entry[] = [...past, { data: current, tag: "Current" }];
    // A zero id means "nothing distinct queued" (the simulated next cycle).
    if (
      upcoming &&
      upcoming.ruleset.id !== 0 &&
      upcoming.ruleset.id !== current.ruleset.id
    ) {
      out.push({ data: upcoming, tag: "Upcoming" });
    }
    return out;
  }, [rulesets]);

  const currentIdx = entries.findIndex((e) => e.tag === "Current");
  const selectedIdx = entries.findIndex(entry => entry.data.ruleset.id === selectedRulesetId);
  const idx = selectedIdx >= 0 ? selectedIdx : currentIdx;
  const selected = idx >= 0 ? entries[idx] : undefined;
  const current = currentIdx >= 0 ? entries[currentIdx] : undefined;
  const upcoming = entries.find((e) => e.tag === "Upcoming");

  const rulesetId = selected?.data.ruleset.id ?? 0;

  const { data: fundsAccess, isError: fundsFailed } = useQuery({
    queryKey: [
      ...projectDisplayKey(args, "rulesetFunds"),
      rulesetId,
      contexts?.map(ctx => [ctx.token, ctx.currency, ctx.decimals]) ?? null,
    ],
    enabled: !!publicClient && !!contexts && rulesetId > 0,
    staleTime: 60_000,
    retry: 1,
    queryFn: async () => {
      const limitsAddr = v6Address("JBFundAccessLimits", chainId);
      const splitsAddr = v6Address("JBSplits", chainId);
      const terminal = v6Address("JBMultiTerminal", chainId);
      const pid = BigInt(projectId);
      const rid = BigInt(rulesetId);
      const perToken = await Promise.all(
        contexts!.map(async (ctx) => {
          const [payoutLimits, surplusAllowances, payoutSplits] =
            await Promise.all([
              publicClient!.readContract({
                address: limitsAddr,
                abi: jbFundAccessLimitsAbi,
                functionName: "payoutLimitsOf",
                args: [pid, rid, terminal, ctx.token],
              }),
              publicClient!.readContract({
                address: limitsAddr,
                abi: jbFundAccessLimitsAbi,
                functionName: "surplusAllowancesOf",
                args: [pid, rid, terminal, ctx.token],
              }),
              publicClient!.readContract({
                address: splitsAddr,
                abi: jbSplitsAbi,
                functionName: "splitsOf",
                args: [pid, rid, payoutSplitGroupId(ctx.token)],
              }),
            ]);
          return { ctx, payoutLimits, surplusAllowances, payoutSplits };
        }),
      );
      const reservedSplits = await publicClient!.readContract({
        address: v6Address("JBSplits", chainId),
        abi: jbSplitsAbi,
        functionName: "splitsOf",
        args: [pid, rid, RESERVED_TOKEN_SPLIT_GROUP_ID],
      });
      return { perToken, reservedSplits };
    },
  });

  if (isLoading) {
    return <RulesetsTabSkeleton />;
  }
  if (isError || !selected || !current) {
    return (
      <div className="card p-6">
        <span className="field-label">Rulesets</span>
        <p className="mt-2 text-sm text-smoke-700">
          {isError
            ? "Couldn’t load this project’s rulesets right now."
            : "No rulesets found onchain."}
        </p>
      </div>
    );
  }

  const { ruleset: r } = selected.data;
  const now = Math.floor(Date.now() / 1000);
  const rows = ruleRows(selected.data, chainId, sym, contexts);

  const deadline = approvalHookLabel(chainId, r.approvalHook);
  const status = deadline ? `${RULESET_LABELS.ruleChangeDeadline}: ${deadline}` : "Unlocked";
  const timing =
    selected.tag === "Current" && r.duration > 0
      ? r.start + r.duration > now
        ? `${formatCountdown(r.start + r.duration - now)} left in this cycle`
        : "Cycle ended"
      : r.duration > 0
        ? `${RULESET_LABELS.duration}: ${formatDuration(r.duration)}`
        : `${RULESET_LABELS.duration}: ${RULESET_LABELS.flexible}`;

  // What changes when the queued ruleset takes effect (start always differs,
  // so it's skipped).
  const currentRows = ruleRows(current.data, chainId, sym, contexts);
  const upcomingChanges = upcoming
    ? ruleRows(upcoming.data, chainId, sym, contexts)
        .map((row, i) => ({ row, from: currentRows[i] }))
        .filter(
          ({ row, from }) => row.label !== "Start" && (row.value !== from.value || row.address?.toLowerCase() !== from.address?.toLowerCase()),
        )
    : [];

  const isCurrent = selected.tag === "Current";

  return (
    <div className="space-y-5">
      <p className="text-sm text-smoke-700">
        A ruleset groups the project&apos;s rules. Each time it runs is a cycle.{' '}
        <Link href="/learn#learn-glossary" className="underline underline-offset-2">
          Glossary
        </Link>
      </p>
      {historyQuery.isLoading || upcomingQuery.isLoading ? <p role="status" className="text-sm text-smoke-500">Loading past and upcoming rules…</p> : null}
      {historyQuery.isError || upcomingQuery.isError ? <p className="text-sm text-smoke-700">Some past or upcoming rules could not be loaded. <button className="underline" onClick={() => { void historyQuery.refetch(); void upcomingQuery.refetch(); }}>Try again</button></p> : null}
      {/* Constant, and not dead: this tab is only mounted for non-revnets (revnets get Terms
          instead), and the flag is the flow's own assertion that it must never offer to queue
          a ruleset for a revnet, whose stages are immutable. */}
      <div className="card relative p-6">
        <QueueRulesetFlow
          chainId={chainId}
          projectId={projectId}
          isRevnet={false}
          chains={projectChains}
        />
        {r.id > 0 ? (
          <p className="mb-1 text-center text-[11px] text-smoke-400">
            ID {r.id}
          </p>
        ) : null}
        <div className="flex items-center justify-center gap-4">
          <ArrowButton
            direction="prev"
            disabled={idx <= 0}
            onClick={() => setSelectedRulesetId(entries[idx - 1].data.ruleset.id)}
          />
          <div className="text-center">
            <h2 className="font-agrandir text-xl font-medium">
              Cycle #{r.cycleNumber}
              <span className="ml-2 text-sm font-normal text-smoke-500">
                {selected.tag}
              </span>
            </h2>
          </div>
          <ArrowButton
            direction="next"
            disabled={idx >= entries.length - 1}
            onClick={() => setSelectedRulesetId(entries[idx + 1].data.ruleset.id)}
          />
        </div>
        <p className="mt-2 text-center text-sm text-smoke-700">
          <span
            className={`inline-flex items-center gap-1.5 font-medium ${
              selected.data.metadata.pausePay ? "text-red-700" : "text-green-700"
            }`}
          >
            <span
              aria-hidden
              className={`h-2 w-2 rounded-full ${
                selected.data.metadata.pausePay ? "bg-red-500" : "bg-green-500"
              }`}
            />
            {selected.data.metadata.pausePay ? "Payments paused" : "Payments open"}
          </span>
          <Pip />
          {status}
          <Pip />
          {timing}
        </p>

        {isCurrent && projectChains.length > 1 ? (
          <RulesetChainStatus
            snapshots={chainRulesets}
            loading={chainRulesetsLoading}
          />
        ) : null}

        {selected.tag === "Current" &&
        upcomingChanges.length > 0 &&
        upcoming ? (
          <div className="callout callout-warning mt-4 text-xs">
            <p className="font-medium">
              Rule changes coming
              {upcoming.data.ruleset.start > now
                ? ` in ${formatCountdown(upcoming.data.ruleset.start - now)} (${formatDateTime(upcoming.data.ruleset.start)})`
                : " when the queued cycle starts"}
              :
            </p>
            <ul className="mt-1.5 space-y-1">
              {upcomingChanges.map(({ row, from }) => (
                <li key={`${row.section}-${row.label}`}>
                  {row.label}: {from.address ? <HookContract name={from.value} chainId={chainId} address={from.address} /> : from.value} → {row.address ? <HookContract name={row.value} chainId={chainId} address={row.address} /> : row.value}
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        <section className="mt-7 border-t border-smoke-200 pt-6">
          <span className="field-label">Cycle</span>
          <dl className="mt-3 grid grid-cols-1 gap-x-7 gap-y-4 text-sm sm:grid-cols-2 lg:grid-cols-3">
            {rows
              .filter((row) => row.section === "Cycle")
              .map((row) => (
                <StackedRule
                  key={row.label}
                  label={row.label}
                  value={row.value}
                  hint={row.hint}
                />
              ))}
          </dl>
        </section>

        <section className="mt-7 border-t border-smoke-200 pt-6">
          <span className="field-label">Token rules</span>
          <dl className="mt-3 grid grid-cols-1 gap-x-7 gap-y-4 text-sm sm:grid-cols-2 lg:grid-cols-3">
            {rows
              .filter(
                (row) =>
                  row.section === "Token" && row.label !== "Reserved tokens",
              )
              .map((row) => (
                <StackedRule
                  key={row.label}
                  label={row.label}
                  value={row.value}
                  hint={row.hint}
                />
              ))}
          </dl>
          <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="rounded-xl border border-smoke-200 bg-smoke-25 p-5">
              <dl className="text-sm">
                {rows
                  .filter(
                    (row) =>
                      row.section === "Token" &&
                      row.label === "Reserved tokens",
                  )
                  .map((row) => (
                    <StackedRule
                      key={row.label}
                      label={row.label}
                      value={row.value}
                      hint={row.hint}
                    />
                  ))}
              </dl>
              {contexts && contexts.length > 0 ? (
                <div className="mt-5 border-t border-smoke-200 pt-5">
                  <span className="text-xs text-smoke-500">Recipients</span>
                  {selected.data.metadata.reservedPercent === 0 ? (
                    <p className="mt-1 text-sm font-medium leading-snug text-ink">
                      None
                    </p>
                  ) : fundsAccess ? (
                    <SplitsList
                      splits={fundsAccess.reservedSplits}
                      chainId={chainId}
                      showBurn
                    />
                  ) : fundsFailed ? (
                    <p className="mt-2 text-sm text-smoke-500">
                      Couldn’t verify reserved recipients.
                    </p>
                  ) : (
                    <SkeletonTable rows={3} columns={2} className="mt-3" />
                  )}
                  {isCurrent && rulesetId > 0 ? (
                    <div className="mt-3 empty:hidden">
                      <EditSplitsFlow
                        chainId={chainId}
                        projectId={projectId}
                        groupId={RESERVED_TOKEN_SPLIT_GROUP_ID}
                        title="reserved recipients"
                        showTrigger={selected.data.metadata.reservedPercent > 0}
                        rulesetId={BigInt(rulesetId)}
                        chains={projectChains}
                        openOnHash={editReservedSplitsHash(false)}
                      />
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>
        </section>

        {contexts && contexts.length > 0 ? (
          <section className="mt-7 border-t border-smoke-200 pt-6">
            <span className="field-label">Funds access</span>
            <div className="mt-3 flex flex-wrap gap-4">
              {contexts.map((ctx) => {
                const fa = fundsAccess?.perToken.find(
                  (t) => t.ctx.token === ctx.token,
                );
                const hasPayouts =
                  fa?.payoutLimits.some((limit) => limit.amount > 0n) ?? false;
                return (
                  <div
                    key={ctx.token}
                    className="min-w-fit flex-1 basis-[calc(50%-0.5rem)] rounded-xl border border-smoke-200 bg-smoke-25 p-5"
                  >
                    <span className="field-label">
                      {ctx.symbol} funds access
                    </span>
                    <dl className="mt-3 grid grid-cols-1 gap-x-7 gap-y-4 whitespace-nowrap text-sm sm:grid-cols-2">
                      <StackedRule
                        label="Payout limit per cycle"
                        note={PROTOCOL_CONCEPTS.payoutLimit}
                        value={
                          fa
                            ? formatLimits(fa.payoutLimits, ctx)
                            : fundsFailed
                              ? "—"
                              : "…"
                        }
                      />
                      <StackedRule
                        label="Extra withdrawal budget"
                        note={PROTOCOL_CONCEPTS.surplusAllowance}
                        value={
                          fa
                            ? formatLimits(fa.surplusAllowances, ctx)
                            : fundsFailed
                              ? "—"
                              : "…"
                        }
                      />
                    </dl>
                    {hasPayouts && fa ? (
                      <div className="mt-5 border-t border-smoke-200 pt-5">
                        <span className="field-label block">
                          {ctx.symbol} payout splits
                        </span>
                        <SplitsList
                          splits={fa.payoutSplits}
                          chainId={chainId}
                        />
                        {isCurrent && rulesetId > 0 ? (
                          <div className="mt-3 empty:hidden">
                            <EditSplitsFlow
                              chainId={chainId}
                              projectId={projectId}
                              groupId={payoutSplitGroupId(ctx.token)}
                              title={`${ctx.symbol} payout splits`}
                              ownerMustSendPayouts={selected.data.metadata.ownerMustSendPayouts}
                              rulesetId={BigInt(rulesetId)}
                            />
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </section>
        ) : null}

        <section className="mt-7 border-t border-smoke-200 pt-6">
          <span className="field-label">Other rules</span>
          <dl className="mt-3 grid grid-cols-1 gap-x-7 gap-y-4 text-sm sm:grid-cols-2 lg:grid-cols-3">
            {rows
              .filter((row) => row.section === "Other rules")
              .map((row) => (
                <StackedRule
                  key={row.label}
                  label={row.label}
                  value={row.address ? <HookContract name={row.value} chainId={chainId} address={row.address} /> : row.value}
                  hint={row.address && rulesetHookIdentity(chainId, row.address).contract === "JBOmnichainDeployer" ? (
                    <OmnichainHookDetails chainId={chainId} projectId={projectId} entry={selected.data} client={publicClient} />
                  ) : row.hint}
                />
              ))}
          </dl>
        </section>
      </div>
    </div>
  );
}
