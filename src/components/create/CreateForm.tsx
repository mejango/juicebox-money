"use client";

import { JB_CHAINS, type JBChainId } from "@bananapus/nana-sdk-core";
import { track } from "@/lib/analytics";
import { relayrLaunchInFlight } from "@bananapus/nana-sdk-core/review/machines";
import type { SafeDeploymentPlan } from "@bananapus/nana-sdk-core/safe";
import {
  getProjectCreationFee,
  RULESET_WEIGHT_INHERIT,
} from "@bananapus/nana-sdk-core/v6";
import { useQuery } from "@tanstack/react-query";
import Image from "next/image";
import dynamic from "next/dynamic";
import { normalizeProjectTokenSymbol, isProjectTokenSymbol, TOKEN_SYMBOL_INSTRUCTIONS } from "@/lib/project-token-symbol";
import { MarkdownField } from "./MarkdownField";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import congratsIllustration from "@/assets/illustrations/congrats.png";
import createIllustration from "@/assets/illustrations/create.png";
import {
  encodeFunctionData,
  parseUnits,
  zeroAddress,
  zeroHash,
  type Abi,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { useConfig } from "wagmi";
import {
  getAccount,
  getPublicClient,
  waitForTransactionReceipt,
} from "wagmi/actions";
import { AddressLabel } from "@/components/ui/AddressLabel";
import { ProjectLink } from "@/components/ProjectLink";
import { useUnmountSignal } from "@/hooks/useUnmountSignal";
import { useWallet } from "@/hooks/useWallet";
import { byChainOrder, explorerTxUrl } from "@/lib/chainDisplay";
import { friendlyError } from "@/lib/errors";
import { captureWalletContext } from "@/lib/wallet-context";
import { revertedReceipt } from "@/lib/reviewed-call";
import {
  isDefiniteWalletRejection,
  type SavedAttempt,
  type WriteHoldHandle,
} from "@bananapus/nana-sdk-core/review";
import {
  isSafeConnection,
  readSafeAppExecution,
  SAFE_PROPOSAL_UNCONFIRMED,
  SAFE_NONCE_GUIDANCE,
  useSafeConnection,
  waitForSafeExecutionHash,
} from "@/lib/safe-connector";
import { exactUnits, formatDateTime, formatTokenAmount, ipfsUrl } from "@/lib/format";
import { pinnedItemMedia } from "@/lib/store-items";
import { cidV0ToBytes32 } from "@bananapus/nana-sdk-core";
import { randomSalt } from "@/lib/manage";
import { resolvedAddress } from "@/lib/ens";
import { draftSplitRecipient } from "@/lib/split-recipient";
import {
  STICKY_RESERVED_NEEDS_ERC20,
  stickyDraftGroupId,
  stickyGroupDraftError,
} from "@/lib/sticky";
import { StickyRecipient } from "@/components/project/StickyRecipient";
import {
  DRAFT_KEY,
  draftFileName,
  parseDraft,
  warnOnDraftDrift,
  type CreateDraft,
  type DraftRules,
  PERMANENTLY_DISABLED_AUTHORITY,
  storeIdentity,
} from "@/lib/draft";
import {
  abandonLaunchSession,
  canAbandonRelayrLaunch,
  relayrLaunchExecutableUntil,
  canAbandonDirectLaunch,
  completeLaunchSession,
  loadLaunchSession,
  recordLaunchChainStatus,
  remainingLaunchChains,
  saveLaunchSession,
  withLaunchLock,
  LAUNCH_RUNNING_LINE,
  type LaunchChainStatus,
  type LaunchSession,
} from "@/lib/launch-session";
import { pollIndexed } from "@/lib/indexed-check";
import { fence, type TabLocks } from "@/lib/tab-locks";
import {
  CASH_OUTS_OFF_REVNET,
  DEFAULT_STORE_FLAGS,
  splitShares,
  FOREVER_SECONDS,
  chainsWithoutLpSplitHook,
  activeChainOverrides,
  launchCallForRecovery,
  buildLaunchRequest,
  prepareLaunchSchedule,
  assertLaunchScheduleFresh,
  launchScheduleDescription,
  resolveStages,
  knownDeadlineSeconds,
  orderedRulesetSchedule,
  deriveStartFrom,
  SCHEDULE_PREPARATION_SECONDS,
  LAUNCH_START_DELAY_SECONDS,
  launchApprovalNotice,
  createSimpleProjectStage,
  launchAcceptsAnyToken,
  nativeBridgeViable,
  projectIdFromReceipt,
  requireFinalizedLaunchFailure,
  routesAllFunds,
  DEADLINE_LABELS,
  type ApprovalDeadline,
  type LaunchPlan,
  type SplitConfig,
  type StageRules,
  type StoreItem,
  type TreasuryCurrency,
} from "@/lib/launch";
import { LaunchTerms } from "./LaunchTerms";
import { erc20Abi } from "viem";
import { isStickyRow, shopSplitOk, splitOk, type DraftSplit } from "./SplitsEditor";
import { AddressField } from "./AddressField";
import { validateAuthorityPolicy } from "@/lib/launch-multisig";
import {
  newDraftStage,
  newSimpleProjectDraftStage,
  stageCashOutTax,
  stageDurationSeconds,
  revnetCutFrequency,
  stageOk,
  itemsCanCashOut,
  stageRoutesEverything,
  stageSummary,
  stageSummaryParts,
  encodedAutoIssuances,
  launchFundsFact,
  scheduledStart,
  scheduledStartOk,
  type DraftStage,
} from "./stage-draft";
import type { ChartStage } from "@/components/project/chartUtils";
import { CheckIcon } from "@/components/ui/CheckIcon";
import {
  AddButton,
  CheckRow,
  Chevron,
  ChipButton,
  OptionRow,
  Piped,
  SubSection,
} from "./ui";
import { MultiChainSelect } from "@/components/ChainSelect";
import { ChainIcon } from "@/components/ChainIcon";
import { RelayrPaymentProgress } from "@/components/ui/RelayrPaymentProgress";
import type { TxStep } from "@/components/ui/TxSteps";
import type { TxConfirmRow } from "@/components/ui/TxProgress";
import { RECEIPT_PENDING_LINE, RELAYR_SIGNING_INTRO } from "@/lib/tx-lines";
import { RULESET_LABELS } from "@/lib/ruleset-labels";
import {
  feedReachabilityBlock,
  probeFeedReachability,
  type FeedReachability,
} from "@/lib/feed-reachability";
import { chainName, toUrn } from "@/lib/urn";
import { OPERATOR_LIMITS, OPERATOR_POWERS } from "@/lib/protocol-concepts";
import {
  SPLIT_SALES_TOKEN_CREDIT_DESCRIPTION,
  SPLIT_SALES_TOKEN_CREDIT_TITLE,
} from "@/lib/shop-copy";
import {
  PRODUCTION_CHAINS,
  SUPPORTED_CHAINS,
  chainsForEnvironment,
  environmentForChainIds,
  type ChainEnvironment,
} from "@/lib/chains";
import { discountUnits, itemOk, type DraftItem } from "./store-draft";
import {
  JBCENTER_MAX_IMAGE_BYTES,
  jbCenterIpfs,
} from "@/lib/jbcenter-ipfs";

const AuthoritySafeEditor = dynamic(
  () => import("./AuthoritySafeEditor").then(module => module.AuthoritySafeEditor),
  { loading: () => <p role="status" className="mt-4 text-sm text-smoke-600">Loading Safe editor…</p> },
);
// Mounts only when open: client-side, with its own empty boundary so a first
// open never falls through to the route skeleton.
const TxProgress = dynamic(
  () => import("@/components/ui/TxProgress").then(module => module.TxProgress),
  { ssr: false },
);
const IssuanceLadder = dynamic(
  () => import("@/components/project/IssuanceLadder").then(module => module.IssuanceLadder),
  { loading: () => <p role="status" className="text-sm text-smoke-600">Loading issuance preview…</p> },
);

// Controlled drafts stay in this form. Both editors share one deferred
// chunk, loaded only when the user opens a rules or shop step.
const StoreEditor = dynamic(
  () => import("./CreateEditors").then(module => module.StoreEditor),
  { loading: () => <p role="status" className="mt-4 text-sm text-smoke-600">Loading shop editor…</p> },
);
const StageRulesEditor = dynamic(
  () => import("./CreateEditors").then(module => module.StageRulesEditor),
  { loading: () => <p role="status" className="mt-4 text-sm text-smoke-600">Loading rules editor…</p> },
);


type SupportedChainId = (typeof SUPPORTED_CHAINS)[number]["id"];

const MAX_LOGO_BYTES = JBCENTER_MAX_IMAGE_BYTES;

/** Markdown image links are long, so the description gets a roomy cap. */
const MAX_DESCRIPTION_LENGTH = 10_000;

/**
 * Logo/cover file-input handler: revoke the old preview, validate, and swap
 * in the new file. `label` names the image kind in the too-big error.
 */
const makeImageHandler =
  (
    preview: string | null,
    setFile: (file: File | null) => void,
    setPreview: (preview: string | null) => void,
    setError: (error: string | null) => void,
    label: string,
  ) =>
  (file: File | null) => {
    setError(null);
    if (preview) URL.revokeObjectURL(preview);
    if (!file) {
      setFile(null);
      setPreview(null);
      return;
    }
    if (!file.type.startsWith("image/")) {
      setError("Please pick an image file.");
      return;
    }
    if (file.size > MAX_LOGO_BYTES) {
      setError(`${label} must be under 25 MB.`);
      return;
    }
    setFile(file);
    setPreview(URL.createObjectURL(file));
  };

/** A chain's saved launch recovery, loaded only when a launch has to be recovered. */
const SavedAttemptRecovery = dynamic(() => import("@/components/ui/SavedAttemptRecovery"), { ssr: false });

type ChainStatus = LaunchChainStatus & {
  error?: string;
  indexed?: boolean;
};

/**
 * A launch the hold settled with success whose project can't be read yet: it stays
 * confirming (only Check again), never a check, a discard or a resend, and retires only
 * once its event names the project.
 */
const LAUNCH_SETTLED_CONFIRMING_LINE = "Your launch went through. Its project is still confirming.";

const TAG_OPTIONS = [
  "AI",
  "Art",
  "Brand",
  "Business",
  "Charity",
  "Climate",
  "Collectibles",
  "Community",
  "Creator",
  "DAO",
  "DeFi",
  "DeSci",
  "Education",
  "Events",
  "Film",
  "Fundraising",
  "Games",
  "Grants",
  "Hackathon",
  "Media",
  "Memes",
  "Music",
  "NFT",
  "Open Source",
  "Podcast",
  "Public Goods",
  "Research",
  "Social",
  "Software",
  "Sports",
  "Tooling",
  "Writing",
];

const STEP_TILES = [
  "bg-peel-300 text-ink",
  "bg-split-400 text-ink",
  "bg-bluebs-400 text-ink",
  "bg-grape-400 text-ink",
  "bg-melon-400 text-ink",
];

/** The wizard's named steps for a flavor; a step's index is its position here. */
function wizardStepsOf(flavor: CreateDraft["flavor"]): string[] {
  return flavor === "simple"
    ? ["Flavor", "Look & Feel", "Shop", "Launch"]
    : ["Flavor", "Look & Feel", flavor === "revnet" ? "Stages" : "Rules", "Shop", "Launch"];
}

function defaultFlavorRules(flavor: CreateDraft["flavor"]): DraftRules {
  return {
    stages: [
      flavor === "simple"
        ? newSimpleProjectDraftStage()
        : newDraftStage(true, flavor),
    ],
    issuanceBase: null,
    afterMode: "wait",
    approvalDeadline: flavor === "simple" ? "none" : "1day",
    approvalCustom: "",
    approvalPerChain: {},
  };
}

/** A step's card. Phones run it edge to edge, its content on the page gutter. */
const STEP_CARD =
  "card mt-6 p-6 sm:p-7 max-sm:-mx-4 max-sm:rounded-none max-sm:border-x-0 max-sm:px-4";

export function CreateForm() {
  const { isConnected, address, openSignIn } = useWallet();
  const config = useConfig();
  const safeConnection = useSafeConnection(config);
  // Leaving the page ends a launch's waits for a Safe to execute what it
  // proposed; the saved launch keeps each proposal for a later visit.
  const pageSignal = useUnmountSignal();

  // Wallet state only exists client-side; render the signed-out shell on the
  // server so hydration always matches.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const connected = mounted && isConnected && !!address;

  // --- 1: Identity + balance + chains ---
  const [name, setName] = useState("");
  const [tagline, setTagline] = useState("");
  const [description, setDescription] = useState("");
  const [descriptionImageError, setDescriptionImageError] = useState<
    string | null
  >(null);
  const [descriptionUploading, setDescriptionUploading] = useState(false);
  const [logoFile, setLogoFile] = useState<File | null>(null);
  const [logoPreview, setLogoPreview] = useState<string | null>(null);
  const [logoError, setLogoError] = useState<string | null>(null);
  const [coverFile, setCoverFile] = useState<File | null>(null);
  const [coverPreview, setCoverPreview] = useState<string | null>(null);
  const [coverError, setCoverError] = useState<string | null>(null);
  /** The pinned logo and cover. A draft carries these, never the files. */
  const [logoUri, setLogoUri] = useState("");
  const [coverUri, setCoverUri] = useState("");
  const chosenImage = useRef<{ logo: File | null; cover: File | null }>({
    logo: null,
    cover: null,
  });
  const [payNotice, setPayNotice] = useState("");
  const [tags, setTags] = useState<string[]>([]);
  const [links, setLinks] = useState({
    infoUri: "",
    twitter: "",
    discord: "",
    telegram: "",
    whatsapp: "",
    instagram: "",
  });
  const setLink = (key: keyof typeof links, value: string) =>
    setLinks((prev) => ({ ...prev, [key]: value.slice(0, 300) }));
  /** Standard accounting tokens (multi-select), or one custom ERC-20. */
  const [accepts, setAccepts] = useState<TreasuryCurrency[]>(["eth"]);
  /** Attach the any-token router terminal so payers can pay in any token,
   *  swap-routed into the accounting token(s). Revnets always attach it —
   *  `launchAcceptsAnyToken` resolves that. */
  const [allowAnyToken, setAllowAnyToken] = useState(true);
  const [customOn, setCustomOn] = useState(false);
  const [customAddress, setCustomAddress] = useState("");
  const [customMeta, setCustomMeta] = useState<{
    decimals: number;
    symbol: string;
  } | null>(null);
  /** Issuance denomination; null = follow accounting. */
  const [issuanceBase, setIssuanceBase] = useState<"eth" | "usd" | null>(null);
  const [bridge, setBridge] = useState<LaunchPlan["bridge"]>("ccip");
  const [bridgeOpen, setBridgeOpen] = useState(false);
  /** Link the selected chains with suckers so the token and balance bridge
   *  between them. Unlinked, each chain gets an independent project that
   *  shares only the configuration. Only meaningful above one chain. */
  const [linkChains, setLinkChains] = useState(true);
  const [ownerPerChain, setOwnerPerChain] = useState<Record<number, string>>(
    {},
  );
  const [ownerPerChainOpen, setOwnerPerChainOpen] = useState(false);
  const [approvalCustom, setApprovalCustom] = useState("");
  const [approvalPerChain, setApprovalPerChain] = useState<
    Record<number, string>
  >({});
  const [customChainError, setCustomChainError] = useState<string | null>(null);
  /** Feed-reachability probe verdict; null while (re)checking. */
  const [feedCheck, setFeedCheck] = useState<FeedReachability | null>(null);
  const [feedRetry, setFeedRetry] = useState(0);
  const [environment, setEnvironment] =
    useState<ChainEnvironment>("production");
  const availableChains = chainsForEnvironment(environment);
  const [selected, setSelected] = useState<number[]>(
    PRODUCTION_CHAINS.map((chain) => chain.id),
  );
  const selectEnvironment = (next: ChainEnvironment) => {
    setEnvironment(next);
    setSelected(chainsForEnvironment(next).map((chain) => chain.id));
    setOwnerPerChain({});
    setApprovalPerChain({});
  };

  // --- 0: Flavor ---
  const [flavor, setFlavor] = useState<CreateDraft["flavor"]>("simple");
  /** Project owner (or revnet operator). The dead address permanently disables
   *  retained authority; an empty enabled field uses the connected wallet. */
  // Empty means the wallet connected at launch: every flavor starts with an owner or operator.
  const [owner, setOwner] = useState("");
  const [authorityMode, setAuthorityMode] = useState<"create" | "existing">("existing");
  const [authoritySigners, setAuthoritySigners] = useState<string[]>(["", "", ""]);
  const [authorityThreshold, setAuthorityThreshold] = useState(2);
  const [ticker, setTicker] = useState("");

  // --- 2: Rules (one entry per queued ruleset/stage) ---
  const [stages, setStages] = useState<DraftStage[]>(() => [
    newSimpleProjectDraftStage(),
  ]);
  const [afterMode, setAfterMode] = useState<"wait" | "terminal" | "cycle">(
    "wait",
  );
  const [approvalDeadline, setApprovalDeadline] =
    useState<ApprovalDeadline>("none");
  const [savedRules, setSavedRules] = useState<NonNullable<CreateDraft["savedRules"]>>({});
  // Pinned at mount so the chart's stage 1 start never drifts past the
  // ladder's own mount-time "now" and reads as "no issuance".
  const chartNow = useMemo(() => Math.floor(Date.now() / 1000), []);
  const addStage = (stageFlavor?: "revnet") => {
    const next = { ...newDraftStage(false, stageFlavor), expanded: true };
    setStages((prev) => [
      ...prev.map((s) => ({ ...s, expanded: false })),
      next,
    ]);
    requestAnimationFrame(() =>
      document
        .getElementById(`stage-${next.id}`)
        ?.scrollIntoView({ behavior: "smooth", block: "start" }),
    );
  };
  const setStage = (id: string, next: DraftStage) =>
    setStages((prev) => prev.map((s) => (s.id === id ? next : s)));
  // Step 1's Basics starts open; everything else starts collapsed.
  const [openSection, setOpenSection] = useState<Record<string, boolean>>({
    basics: true,
  });
  const toggleSection = (key: string) =>
    setOpenSection((prev) => ({ ...prev, [key]: !prev[key] }));

  // --- Wizard step (all sections stay mounted; inactive ones hide) ---
  const [step, setStep] = useState(0);
  const goToStep = (i: number) => {
    setStep(i);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  // --- 3: Store ---
  const [items, setItems] = useState<DraftItem[]>([]);
  const [storeCategories, setStoreCategories] = useState<
    { id: number; name: string }[]
  >([]);
  /** null = follow the accounting context picked in Flavor. */
  const [storeCurrency, setStoreCurrency] = useState<
    "eth" | "usd" | "token" | null
  >(null);
  const [storeConfigOpen, setStoreConfigOpen] = useState(false);
  const [routingOpen, setRoutingOpen] = useState(false);
  const [storeConfig, setStoreConfig] = useState({
    collectionName: "",
    collectionSymbol: "",
    ...DEFAULT_STORE_FLAGS,
  });

  // --- Launch state ---
  const [phase, setPhase] = useState<
    "form" | "pinning" | "launching" | "failed" | "done"
  >("form");
  const [directReceiptPending, setDirectReceiptPending] = useState(false);
  const [statuses, setStatuses] = useState<Record<number, ChainStatus>>({});
  const statusesRef = useRef(statuses);
  statusesRef.current = statuses;
  const [launchError, setLaunchError] = useState<string | null>(null);
  /** The duplicate-projects warning under "Edit anyway" was ticked. */
  const [editAnywayAccepted, setEditAnywayAccepted] = useState(false);
  const [relayrProgress, setRelayrProgress] = useState<string | null>(null);
  /** The chain's launch hold this run's fresh send opened, so its proof reaches it. */
  const launchHoldRef = useRef<WriteHoldHandle | null>(null);
  /** A chain's saved launch the SDK's recovery is showing: held with its exit, or its one check. */
  const [launchRecovery, setLaunchRecovery] = useState<{ chainId: number; attempt: SavedAttempt<unknown>; kind?: "setup" | "relayr" } | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const reviewFormatter = useQuery({
    queryKey: ["launchReviewFormatter"],
    queryFn: () => import("@/lib/launch-review").then(({ launchReview }) => ({ launchReview })),
    enabled: confirmOpen,
    staleTime: Infinity,
    retry: false,
  });
  // Everything pinned + the assembled plan, once per run; retries reuse it
  // (inputs lock while busy). Building the plan up front also keeps its
  // validation throws inside launch()'s try.
  const pinnedRef = useRef<{
    projectUri: string;
    store: LaunchPlan["store"];
    salt: `0x${string}`;
    plans: Record<number, LaunchPlan>;
  } | null>(null);
  // A multichain launch restored from localStorage after a refresh. Its
  // salt/plans MUST be reused verbatim so the remaining chains pair with the
  // already-launched ones instead of minting a duplicate project.
  const restoredSessionRef = useRef<LaunchSession | null>(null);
  /** The session came from storage when the page loaded, not from a launch started on this form. */
  const resumedRef = useRef(false);

  const busy = phase !== "form";
  const customActive = customOn && customMeta !== null;
  const effectiveBase =
    issuanceBase ?? (accepts.includes("eth") ? "eth" : "usd");
  const unitLabel = customActive
    ? customMeta.symbol || "TOKEN"
    : effectiveBase === "eth"
      ? "ETH"
      : "USD";
  // Payout and withdrawal limits use each accounting context's own currency.
  const fundsUnit = customActive
    ? customMeta.symbol || "TOKEN"
    : accepts.includes("eth")
      ? "ETH"
      : "USDC";
  // Pricing shop items in "the token" only means anything while a custom
  // accounting token is configured. A selection left behind after the custom
  // token is switched off has no token to price against, and the encoder falls
  // back to ETH at 18 decimals — "10 TOKEN" would launch as 10 ETH.
  const storeCurrencyValue =
    storeCurrency === "token" && !customOn ? null : storeCurrency;
  const effectiveStoreCurrency =
    storeCurrencyValue ??
    (customOn ? "token" : accepts.includes("eth") ? "eth" : "usd");
  const storeUsd = effectiveStoreCurrency === "usd";
  const tokenLabel =
    flavor === "revnet" && ticker.trim() ? ticker.trim() : "tokens";
  const multiToken = !customOn && accepts.length > 1;
  const accountingDecimals = customActive
    ? customMeta.decimals
    : accepts.includes("eth")
      ? 18
      : 6;
  const storePriceDecimals =
    effectiveStoreCurrency === "token"
      ? (customMeta?.decimals ?? 18)
      : storeUsd
        ? 6
        : 18;
  const storeCurrencyLabel =
    effectiveStoreCurrency === "token"
      ? (customMeta?.symbol ?? "TOKEN")
      : storeUsd
        ? "USD"
        : "ETH";

  // Verify the custom token on EVERY selected chain: it must exist at the
  // same address with matching decimals everywhere (website/ parity).
  useEffect(() => {
    setCustomMeta(null);
    setCustomChainError(null);
    const address = resolvedAddress(customAddress);
    if (!customOn || !address || selected.length === 0) return;
    let stale = false;
    const t = setTimeout(async () => {
      const results = await Promise.all(
        selected.map(async (chainId) => {
          try {
            const client = getPublicClient(config, {
              chainId: chainId as SupportedChainId,
            }) as PublicClient;
            const [decimals, symbol] = await Promise.all([
              client.readContract({
                address,
                abi: erc20Abi,
                functionName: "decimals",
              }),
              client
                .readContract({
                  address,
                  abi: erc20Abi,
                  functionName: "symbol",
                })
                .catch(() => "TOKEN"),
            ]);
            return { chainId, decimals, symbol };
          } catch {
            return { chainId, decimals: null, symbol: null };
          }
        }),
      );
      if (stale) return;
      const missing = results.filter((r) => r.decimals === null);
      if (missing.length > 0) {
        setCustomChainError(
          `No token found on ${missing
            .map((r) => chainName(r.chainId))
            .join(
              ", ",
            )} — it must exist at this address on every selected chain.`,
        );
        return;
      }
      const decimalsSet = new Set(results.map((r) => r.decimals));
      if (decimalsSet.size > 1) {
        setCustomChainError(
          "The token at this address differs between chains (mismatched decimals).",
        );
        return;
      }
      setCustomMeta({
        decimals: results[0].decimals as number,
        symbol: (results[0].symbol as string) || "TOKEN",
      });
    }, 400);
    return () => {
      stale = true;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customOn, customAddress, selected.join(",")]);

  // Fail-closed feed-reachability launch guard: probe JBPrices on EVERY
  // selected chain for every pair the plan's terminal will read at runtime
  // (context↔base for pay, context↔context for cash-outs). Contexts are
  // immutable after launch — a feed-less combination (ETH+USDC today) ships
  // a project whose USDC payments and mixed-balance cash outs revert, and a
  // revnet can never be rescued. Probing on-chain (project 0 = protocol
  // default feeds) means a feed registration unblocks launches with no
  // client release. Custom-token plans price everything in themselves and
  // need no probe.
  useEffect(() => {
    setFeedCheck(null);
    if (customOn || selected.length === 0) return;
    let stale = false;
    const t = setTimeout(async () => {
      const result = await probeFeedReachability({
        accounting: { tokens: accepts, custom: null },
        issuanceBase,
        chains: selected,
        getClient: (chainId) => {
          try {
            return getPublicClient(config, {
              chainId: chainId as SupportedChainId,
            }) as PublicClient;
          } catch {
            return null;
          }
        },
      });
      if (!stale) setFeedCheck(result);
    }, 400);
    return () => {
      stale = true;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customOn, accepts.join(","), issuanceBase, selected.join(","), feedRetry]);

  useEffect(
    () => () => {
      if (logoPreview) URL.revokeObjectURL(logoPreview);
      if (coverPreview) URL.revokeObjectURL(coverPreview);
    },
    [logoPreview, coverPreview],
  );

  /** Pin an image when it is chosen, so an exported draft carries it. A pin
   *  that fails here is made again at launch. */
  const pinOnChoose =
    (
      slot: "logo" | "cover",
      setFile: (file: File | null) => void,
      setUri: (uri: string) => void,
    ) =>
    (file: File | null) => {
      chosenImage.current[slot] = file;
      setFile(file);
      setUri("");
      if (!file) return;
      void jbCenterIpfs.pinImage(file).then(
        ({ uri }) => {
          if (chosenImage.current[slot] === file) setUri(uri);
        },
        () => {},
      );
    };
  const onLogoChange = makeImageHandler(
    logoPreview,
    pinOnChoose("logo", setLogoFile, setLogoUri),
    setLogoPreview,
    setLogoError,
    "Logos",
  );
  const onCoverChange = makeImageHandler(
    coverPreview,
    pinOnChoose("cover", setCoverFile, setCoverUri),
    setCoverPreview,
    setCoverError,
    "Cover images",
  );

  // Live creation fees, read per chain through the app's wagmi clients.
  const { data: fees } = useQuery({
    queryKey: ["creationFees", environment],
    staleTime: 60_000,
    queryFn: async () => {
      const results = await Promise.allSettled(
        availableChains.map((chain) =>
          getProjectCreationFee(
            getPublicClient(config, { chainId: chain.id }) as PublicClient,
            chain.id as JBChainId,
          ),
        ),
      );
      const byChain: Record<number, bigint | null> = {};
      availableChains.forEach((chain, i) => {
        const r = results[i];
        byChain[chain.id] = r.status === "fulfilled" ? r.value : null;
      });
      return byChain;
    },
  });

  const totalFee = useMemo(() => {
    if (!fees) return null;
    let total = 0n;
    for (const id of selected) {
      const fee = fees[id];
      if (fee === null || fee === undefined) return null;
      total += fee;
    }
    return total;
  }, [fees, selected]);

  const creationFeeSummary = totalFee === null
    ? "…"
    : `${formatTokenAmount(totalFee, 18, 6)} ${
        selected.length === 1
          ? JB_CHAINS[selected[0] as JBChainId]?.nativeTokenSymbol ?? "ETH"
          : "ETH"
      }`;

  const nameOk = name.trim().length > 0;
  const isSimpleProject = flavor === "simple";
  const wizardSteps = wizardStepsOf(flavor);
  // The create funnel: each wizard step shown, and a launch that ends failed, once per change.
  const trackedStep = useRef<string | null>(null);
  useEffect(() => {
    const name = wizardSteps[step];
    if (!name || trackedStep.current === name) return;
    trackedStep.current = name;
    track("Create Step", { step: name, flavor });
  }, [step, wizardSteps, flavor]);
  const trackedPhase = useRef(phase);
  useEffect(() => {
    if (phase === "failed" && trackedPhase.current !== "failed") track("Launch Failed", { flavor, chains: selected.length });
    trackedPhase.current = phase;
  }, [phase, flavor, selected.length]);
  const storeStep = wizardSteps.indexOf("Shop");
  const launchStep = wizardSteps.indexOf("Launch");
  const rulesFlavor = flavor === "revnet" ? "revnet" : "project";
  // Items cash out under a stage's cash out rules, in place of tokens: with cash outs off they would redeem for nothing.
  const itemsCashOut = itemsCanCashOut(flavor, stages, multiToken);
  const accountingOk = customOn
    ? resolvedAddress(customAddress) !== null && customMeta !== null
    : accepts.length > 0;
  // Fail closed: only a completed probe with every required feed pair
  // resolved unlocks the launch — while checking (null) it stays blocked.
  const feedsOk = customOn || feedCheck?.status === "ok";
  const feedBlock = customOn
    ? null
    : feedReachabilityBlock(feedCheck, flavor === "revnet");
  const ownerOverrides = activeChainOverrides(ownerPerChain, selected);
  const ownerPerChainShown = ownerPerChainOpen || ownerOverrides.length > 0;
  const authorityEnabled = !(
    owner.trim().toLowerCase() === PERMANENTLY_DISABLED_AUTHORITY &&
    ownerOverrides.every(
      (value) => value.trim().toLowerCase() === PERMANENTLY_DISABLED_AUTHORITY,
    )
  );
  const setAuthorityEnabled = (enabled: boolean) => {
    setOwner(enabled ? "" : PERMANENTLY_DISABLED_AUTHORITY);
    setOwnerPerChain({});
    setOwnerPerChainOpen(false);
  };
  const createsAuthoritySafe = authorityEnabled && authorityMode === "create";
  // The terminal sends payouts no split claims to the owner (JBMultiTerminal _sendPayoutsOf).
  const payoutRemainderTo = !authorityEnabled
    ? { name: "Nobody", detail: "Sent to a dead address, where it's lost.", lost: true }
    : {
        name: "Project owner",
        detail: createsAuthoritySafe
          ? "the new multisig"
          : ownerOverrides.length > 0
            ? "set per chain"
            : owner.trim() ||
              (connected && address ? `${address} (connected wallet)` : "the wallet connected at launch"),
      };
  const ownerOk = !authorityEnabled || (createsAuthoritySafe
    ? validateAuthorityPolicy(authoritySigners, authorityThreshold)
    : (owner.trim() === "" || resolvedAddress(owner) !== null) &&
      ownerOverrides.every((v) => resolvedAddress(v) !== null));
  // A saved run keeps its transport. Relayr can combine Safe deployment and
  // the authenticated launch even when only one chain is selected. The picker
  // holds one environment's chains, each environment one of Relayr's network
  // families (test/data/chains.test.ts), so this page needs no SDK Relayr
  // module, which loads in full for any export; the launch checks the chains.
  const usesRelayr = restoredSessionRef.current
    ? restoredSessionRef.current.transport === "relayr"
    : selected.length > 0 &&
      (selected.length > 1 || createsAuthoritySafe) &&
      !safeConnection;
  const tickerOk =
    flavor !== "revnet" || isProjectTokenSymbol(ticker.trim());
  const lastStage = stages[stages.length - 1];
  const lastDuration = stageDurationSeconds(lastStage);
  // "Afterwards" applies only when the last stage is timed (website/ parity).
  const afterApplies = lastDuration > 0 && lastDuration !== FOREVER_SECONDS;
  // The final long-duration stage has no near-term successor; earlier stages still use notice.
  const deadlineApplies = stages.some(
    stage => stageDurationSeconds(stage) !== FOREVER_SECONDS,
  );
  const approvalOk =
    flavor === "revnet" ||
    isSimpleProject ||
    !deadlineApplies ||
    approvalDeadline !== "custom" ||
    selected.every(chainId =>
      resolvedAddress(approvalPerChain[chainId]?.trim() || approvalCustom) !== null,
    );
  const stagedApprovalOk = flavor !== "project" || approvalDeadline !== "custom" ||
    stages.length + (afterApplies && afterMode !== "cycle" ? 1 : 0) < 2 ||
    selected.every(chainId => knownDeadlineSeconds(
      resolvedAddress(approvalPerChain[chainId]?.trim() || approvalCustom) ?? undefined, chainId,
    ) !== null);
  const noticeSeconds =
    flavor !== "revnet" && !isSimpleProject && deadlineApplies
      ? Math.max(0, ...selected.map(chainId => launchApprovalNotice({
        flavor: "project", approvalDeadline,
        approvalCustomAddress: resolvedAddress(approvalPerChain[chainId]?.trim() || approvalCustom),
      }, chainId) ?? 0))
      : 0;
  /** Seconds from launch to a project's default first start. 0 starts at launch. */
  const projectDefaultStartDelay = (notice = noticeSeconds) => {
    const count = stages.length + Number(afterApplies && afterMode !== "cycle");
    return selected.length > 1 || count > 1
      ? count > 1 && notice ? SCHEDULE_PREPARATION_SECONDS : LAUNCH_START_DELAY_SECONDS
      : 0;
  };
  /** The chart and encoder use the same explicit stage boundaries, including Afterwards. */
  const projectStageStarts = (
    now: number,
    notice = noticeSeconds,
  ): { musts: number[]; starts: number[] } => {
    const first = stages[0];
    const closes = afterApplies && afterMode !== "cycle";
    const count = stages.length + Number(closes);
    const delay = projectDefaultStartDelay(notice);
    const firstMust = scheduledStart(first) ?? (delay ? now + delay : 0);
    if (count < 2) return { musts: [firstMust], starts: [firstMust || now] };
    return orderedRulesetSchedule({
      firstStart: firstMust,
      queuedAt: now,
      stages: [
        ...stages.map(stage => ({
          duration: stageDurationSeconds(stage),
          noticeSeconds: stageDurationSeconds(stage) === FOREVER_SECONDS ? 0 : notice,
          startCycles: stage.startMode === "cycles" ? Number(stage.startCycles) || 1 : 1,
          mustStartAtOrAfter: stage.startMode === "date" && stage.startDate
            ? Math.floor(new Date(stage.startDate).getTime() / 1000) : 0,
        })),
        ...(closes ? [{ duration: afterMode === "terminal" ? FOREVER_SECONDS : 0, noticeSeconds: 0 }] : []),
      ],
    });
  };
  const invalidStage = isSimpleProject
    ? -1
    : stages.findIndex((s, i) => !stageOk(s, i === 0, rulesFlavor, multiToken, selected));
  const stagesOk = invalidStage === -1;
  // A 0-duration non-final stage never advances (website/'s badStageIndex).
  const badStage =
    flavor === "revnet" || isSimpleProject
      ? -1
      : stages.findIndex(
          (s, i) => i < stages.length - 1 && stageDurationSeconds(s) === 0,
        );
  const itemsOk = items.every(item => itemOk(item, selected));
  // Revnets always accept any token — REVDeployer attaches the router terminal
  // itself — so the wizard states it as a fact there instead of offering a
  // switch the encoder would ignore.
  const anyTokenAccepted = launchAcceptsAnyToken(flavor, allowAnyToken);
  // The chain-linking disclosure opens itself whenever the launch is off the
  // defaults, so an imported draft can never hide what it changed behind a
  // collapsed control.
  const linkingOpen = bridgeOpen || bridge !== "ccip" || !linkChains;
  // Bridge infrastructure only exists on a linked launch — an unlinked one
  // deploys no suckers, so its bridge choice can't block anything.
  const bridgeOk =
    !linkChains ||
    bridge !== "native" ||
    selected.length < 2 ||
    nativeBridgeViable(selected, accepts, customOn);
  // A "Market maker" recipient encodes the Uniswap V4 LP split hook, which is not deployed
  // on every chain the create flow offers. A reserved split at a codeless address reverts
  // split processing, so the launch is blocked rather than shipped broken on that chain.
  const missingLpHookChains = chainsWithoutLpSplitHook(selected);
  // The LP hook takes reserved tokens and payouts but reverts for shop sales, so a Market
  // maker row on a shop item, e.g. from an older draft, blocks the launch.
  const isFundMarketRow = (split: DraftSplit) =>
    split.kind === "hook" && split.hookKind === "fundmarket";
  const fundMarketPlacedOk = !items.some((item) => item.splits.some(isFundMarketRow));
  // Sticky rows that this launch encodes. A new project has no ERC-20 at launch, so only a
  // revnet (REVDeployer deploys one) can send reserved tokens to Sticky holders, and shop
  // items can't pay Sticky holders at all (the distributor only takes terminals and the
  // controller). Every token is checked on every selected chain before launch.
  const stageSplits = isSimpleProject
    ? []
    : stages.flatMap((stage, index) => {
        const label = `${flavor === "revnet" ? "Stage" : "Ruleset"} #${index + 1}`;
        const routed = flavor !== "revnet" && stage.payouts === "routed";
        return [
          ...stage.reservedSplits.map((row) => ({ row, label: `${label} reserved` })),
          ...(routed ? stage.payoutSplits.map((row) => ({ row, label: `${label} payouts` })) : []),
          ...(routed && multiToken
            ? stage.payoutSplitsUsdc.map((row) => ({ row, label: `${label} USDC payouts` }))
            : []),
        ];
      });
  // The rows this launch encodes: payout rows of a ruleset that keeps its funds are not.
  const lpHookOk =
    missingLpHookChains.length === 0 ||
    !(stageSplits.some(({ row }) => isFundMarketRow(row)) || !fundMarketPlacedOk);
  const stickySplits = stageSplits.filter(({ row }) => isStickyRow(row));
  const stickySyncBlock =
    flavor !== "revnet" &&
    !isSimpleProject &&
    stages.some((stage) => stage.reservedSplits.some(isStickyRow))
      ? STICKY_RESERVED_NEEDS_ERC20
      : items.some((item) => item.splits.some(isStickyRow))
        ? "Shop items can't pay Sticky holders. Remove the Sticky recipient from the item."
        : null;
  const stickyTargets = stickySplits
    .filter(({ row }) => splitOk(row, "percent", selected) || splitOk(row, "amount", selected))
    .map(({ row }) => ({
      beneficiary: resolvedAddress(row.beneficiary)!,
      projectId: stickyDraftGroupId(row),
    }));
  // The onchain checks load on demand; most launches have no Sticky rows.
  const checkClient = (chainId: number) => {
    const client = getPublicClient(config, {
      chainId: chainId as SupportedChainId,
    }) as PublicClient | undefined;
    if (!client) throw new Error(`Could not connect to ${chainName(chainId)}.`);
    return client;
  };
  const readStickyProblem = async () =>
    (await import("@/lib/sticky-check")).stickySplitsProblem(stickyTargets, selected, checkClient);
  // A hook named by address must have code on every selected chain: a call to a codeless
  // address reverts the sale, payout or reserved-token distribution it is part of.
  const hookAddresses = [
    ...new Set(
      [...stageSplits.map(({ row }) => row), ...items.flatMap((item) => item.splits)]
        .filter((row) => row.kind === "hook" && row.hookKind !== "fundmarket" && !isStickyRow(row))
        .map((row) => resolvedAddress(row.hookAddress)?.toLowerCase())
        .filter((hook): hook is string => !!hook),
    ),
  ].sort();
  const hookCheck = useQuery({
    queryKey: ["createSplitHooks", selected.join(","), hookAddresses.join("|")],
    enabled: hookAddresses.length > 0 && selected.length > 0,
    staleTime: 60_000,
    // Loaded on demand, like the Sticky check: most launches name no hook.
    queryFn: async () =>
      (await import("@/lib/split-hook-check")).splitHookProblem(
        hookAddresses.map((hookAddress) => ({ kind: "hook", hookAddress })),
        selected,
        checkClient,
      ),
  });
  const hookOk = hookAddresses.length === 0 || (hookCheck.isSuccess && hookCheck.data === null);
  const hookBlock = hookCheck.isError
    ? "Could not check the hook recipients. Try again in a moment."
    : (hookCheck.data ?? "Checking hook recipients on every selected chain…");
  const stickyCheck = useQuery({
    queryKey: [
      "createStickySplits",
      selected.join(","),
      stickyTargets.map((t) => `${t.beneficiary.toLowerCase()}:${t.projectId}`).join("|"),
    ],
    enabled: stickyTargets.length > 0 && selected.length > 0 && !stickySyncBlock,
    staleTime: 60_000,
    queryFn: readStickyProblem,
  });
  const stickyBlock =
    stickySyncBlock ??
    (stickyTargets.length === 0
      ? null
      : stickyCheck.isError
        ? "Could not check the Sticky tokens. Try again in a moment."
        : (stickyCheck.data ?? null));
  const stickyOk =
    stickySyncBlock === null &&
    (stickyTargets.length === 0 || (stickyCheck.isSuccess && stickyCheck.data === null));
  // A restored multichain session resumes on its persisted plans; the form
  // (validated when the launch originally started) no longer gates it.
  const canResume = phase === "failed" && restoredSessionRef.current !== null;
  // Eligibility and its explanation share the same checks, so a disabled
  // launch always names the settings that need attention.
  const launchChecks: [ok: boolean, message: string, step: number][] = [
    [nameOk, "Give your project a name.", 1],
    [accountingOk, customChainError ?? "Choose accounting tokens and verify any custom token.", 0],
    [feedsOk, feedBlock ?? "Checking price feeds on every selected chain…", 0],
    [approvalOk, "Verify each chain's approval contract.", 2],
    [ownerOk, createsAuthoritySafe
      ? `Complete the ${flavor === "revnet" ? "operator" : "owner"} multisig with unique signers and a valid approval policy.`
      : `Set the ${flavor === "revnet" ? "operator" : "owner"} on each chain, or leave empty for your wallet.`, 0],
    [tickerOk, TOKEN_SYMBOL_INSTRUCTIONS, 1],
    [bridgeOk, "Native linking needs ETH on Ethereum and one L2. Otherwise use CCIP.", 0],
    [lpHookOk, `Market maker is unavailable on ${missingLpHookChains.map(chainName).join(", ")}. Remove its recipients or change chains.`, 0],
    [fundMarketPlacedOk, "Market maker accepts reserved tokens and payouts only. Remove it from shop recipients.", storeStep],
    [hookOk, hookBlock, items.some(item => item.splits.some(row => row.kind === "hook")) ? storeStep : 2],
    [stickyOk, stickyBlock ?? "Checking Sticky recipients on every selected chain…", items.some(item => item.splits.some(isStickyRow)) ? storeStep : 2],
    [selected.length > 0, "Choose at least one chain.", 0],
    [stagesOk, `Complete ${flavor === "revnet" ? "stage" : "ruleset"} #${invalidStage + 1} settings and recipients.`, 2],
    [badStage === -1, `Ruleset #${badStage + 1} needs a duration to advance.`, 2],
    [isSimpleProject || scheduledStartOk(stages[0], Math.floor(Date.now() / 1000)), `${flavor === "revnet" ? "Stage" : "Ruleset"} #1 needs a start at least an hour from now.`, 2],
    [stagedApprovalOk, "Custom approval contracts need rulesets queued one at a time. Use a standard notice to launch several together.", 2],
    [itemsOk, "Complete or remove unfinished shop items.", storeStep],
  ];
  const launchIssues = launchChecks.filter(([ok]) => !ok);
  const completedSteps = wizardSteps.map(
    (_, i) => i < step && !launchIssues.some(([, , issueStep]) => issueStep === i),
  );
  const canLaunch =
    canResume ||
    (launchIssues.length === 0 && (phase === "form" || phase === "failed"));

  const currentRules = (): DraftRules => ({
    stages,
    issuanceBase,
    afterMode,
    approvalDeadline,
    approvalCustom,
    approvalPerChain,
  });
  const applyRules = useCallback((rules: DraftRules) => {
    setStages(rules.stages);
    setIssuanceBase(rules.issuanceBase);
    setAfterMode(rules.afterMode);
    setApprovalDeadline(rules.approvalDeadline);
    setApprovalCustom(rules.approvalCustom);
    setApprovalPerChain(rules.approvalPerChain);
  }, []);
  const selectFlavor = (next: CreateDraft["flavor"]) => {
    if (busy || next === flavor) return;
    if (flavor !== "simple") {
      setSavedRules(previous => ({ ...previous, [flavor]: currentRules() }));
    }
    applyRules(
      next === "simple"
        ? defaultFlavorRules(next)
        : savedRules[next] ?? defaultFlavorRules(next),
    );
    // Simple always keeps an owner.
    if (next === "simple" && !authorityEnabled) setAuthorityEnabled(true);
    setFlavor(next);
  };

  const toggleChain = (id: number) => {
    if (busy) return;
    setSelected((prev) =>
      prev.includes(id) ? prev.filter((c) => c !== id) : [...prev, id].sort(byChainOrder),
    );
  };

  /**
   * Under the launch lock (`locks`): update the ref synchronously (runChains
   * reads it between renders) and mirror durable progress into the persisted
   * launch session so a refresh can resume instead of re-launching every chain.
   */
  const updateStatus = async (chainId: number, patch: Partial<ChainStatus>, locks: TabLocks) => {
    const next: ChainStatus = {
      ...(statusesRef.current[chainId] ?? { phase: "pending" }),
      ...patch,
    };
    statusesRef.current = { ...statusesRef.current, [chainId]: next };
    setStatuses(statusesRef.current);
    const persisted = await fence(locks, recordLaunchChainStatus)(chainId, {
      phase: next.phase,
      ...(next.txHash ? { txHash: next.txHash } : {}),
      ...(next.safeProposalHash
        ? { safeProposalHash: next.safeProposalHash }
        : {}),
      ...(next.directSafeCall ? { directSafeCall: next.directSafeCall } : {}),
      ...(next.held ? { held: true as const } : {}),
      ...(next.settled ? { settled: true as const } : {}),
      ...(next.projectId !== undefined ? { projectId: next.projectId } : {}),
    }, pinnedRef.current?.salt ?? restoredSessionRef.current?.salt);
    if (!persisted) throw new Error("Launch progress could not be saved. Restore browser storage before continuing.");
  };

  /** Percent-mode rows → SplitConfigs (percent out of 1e9). */
  const toSplitConfigs = (rows: DraftSplit[], chainId: number): SplitConfig[] =>
    rows
      .filter((s) => splitOk(s, "percent", [chainId]))
      .map((row) => ({
        percent: Math.round(Number(row.value) * 1e7),
        ...draftSplitRecipient(row, chainId),
      }));

  /** Reserved-token rows express shares of all newly issued tokens. Their
   * sum becomes the reserved percent; within that bucket the contract splits
   * are normalized to 100%. */
  const buildReservedSplits = (
    rows: DraftSplit[],
    chainId: number,
  ): { percent: number; splits: SplitConfig[] } => {
    const valid = rows.filter((s) => splitOk(s, "percent", [chainId]));
    const total = valid.reduce((sum, row) => sum + Number(row.value), 0);
    if (total <= 0) return { percent: 0, splits: [] };

    const percents = splitShares(valid.map((row) => Number(row.value)));

    return {
      percent: Math.min(100, total),
      splits: valid.map((row, index) => ({
        percent: percents[index],
        ...draftSplitRecipient(row, chainId),
      })),
    };
  };

  /** Routed payouts for one stage: '%' mode splits all funds (unlimited
   *  limit); 'amounts' mode fixes each recipient's amount — the payout
   *  limit is the sum and split percents are the amounts' shares of it
   *  (last row absorbs rounding so the limit is fully allocated). */
  const buildRoutedSplits = (
    rows: DraftSplit[],
    routedMode: "all" | "amounts",
    decimals: number,
    chainId: number,
  ): { splits: SplitConfig[]; limit: bigint | null } => {
    if (routedMode === "all") {
      return { splits: toSplitConfigs(rows, chainId), limit: null };
    }
    const valid = rows.filter((s) => splitOk(s, "amount", [chainId]));
    const values = valid.map((row) =>
      exactUnits(row.perChainAmount[chainId]?.trim() || row.value, decimals),
    );
    const total = values.reduce((a, b) => a + b, 0n);
    // A zero total is "fixed amounts, none set yet" — a payout limit of 0, NOT
    // the unlimited-limit sentinel. `null` here would read downstream as
    // "routes everything", disabling cash outs on a stage whose summary says
    // they're on. JBFundAccessLimits skips zero-amount limits, so this encodes
    // exactly what it says: no payouts, everything stays as surplus.
    if (total === 0n) return { splits: [], limit: 0n };
    const percents = values.map((v) => Number((v * 1_000_000_000n) / total));
    percents[percents.length - 1] =
      1_000_000_000 - percents.slice(0, -1).reduce((a, b) => a + b, 0);
    if (percents.some((p) => p <= 0)) {
      throw new Error(
        "One payout amount is too small relative to the total — even out the amounts.",
      );
    }
    return {
      splits: valid.map((row, i) => ({
        percent: percents[i],
        ...draftSplitRecipient(row, chainId),
      })),
      limit: total,
    };
  };

  /** One draft stage → StageRules (the encoded plan shape). */
  const toStageRules = (
    stage: DraftStage,
    index: number,
    mustStartAtOrAfter: number,
    chainId: number,
  ): StageRules => {
    const routed =
      stage.payouts === "routed"
        ? buildRoutedSplits(
            stage.payoutSplits,
            stage.routedMode,
            accountingDecimals,
            chainId,
          )
        : null;
    const routedUsdc =
      stage.payouts === "routed" && multiToken
        ? buildRoutedSplits(
            stage.payoutSplitsUsdc,
            stage.routedModeUsdc,
            6,
            chainId,
          )
        : null;
    const routedAll = routesAllFunds(
      stage.payouts,
      stageRoutesEverything(stage, multiToken),
    );
    const surplusOn =
      stage.payouts === "flexible" ||
      (stage.payouts === "routed" && !routedAll && stage.routedSurplusOn);
    const reserved = buildReservedSplits(stage.reservedSplits, chainId);
    return {
      duration: stageDurationSeconds(stage),
      // From projectStageStarts: stage 1's scheduled time / multichain pin /
      // 0, later stages 0 (next boundary) or an absolute N-cycles/date start.
      mustStartAtOrAfter,
      // Empty rate on a later stage = keep the previous (cut) rate.
      weight:
        stage.issuanceRate.trim() === "" && index > 0
          ? RULESET_WEIGHT_INHERIT
          : parseUnits(stage.issuanceRate || "0", 18),
      weightCutPercent: Math.round(Number(stage.cutPct || "0") * 1e7),
      reservedPercent: Math.round(reserved.percent * 100),
      reservedSplits: reserved.splits,
      payouts: stage.payouts,
      payoutSplits: routed?.splits ?? [],
      payoutLimitAmount: routed?.limit ?? null,
      payoutSplitsUsdc: routedUsdc?.splits ?? [],
      payoutLimitAmountUsdc: routedUsdc?.limit ?? null,
      surplusAllowanceOn: surplusOn,
      surplusAllowanceAmount:
        surplusOn && stage.surplusCapOn
          ? exactUnits(stage.surplusAmount || "0", accountingDecimals)
          : null,
      holdFees: stage.payouts !== "none" && stage.holdFees,
      cashOutTaxRate:
        stage.cashOuts && !routedAll ? stageCashOutTax(stage) : null,
      allowOwnerMinting: stage.ownerMinting,
      pausePay: !stage.acceptPayments,
      pauseCreditTransfers: stage.pauseCreditTransfers,
      pause721Transfers: stage.pause721Transfers,
      metadataExtra: stage.metadataExtra,
      autoIssuances: [],
      allowSetTerminals: stage.powers.setTerminals,
      allowSetController: stage.powers.setController,
      allowTerminalMigration: stage.powers.terminalMigration,
      allowSetCustomToken: stage.powers.setCustomToken,
      allowAddAccountingContext: stage.powers.addAccountingContext,
      allowAddPriceFeed: stage.powers.addPriceFeed,
      issuanceCutFrequency: 0,
    };
  };

  /** Revnet stages: ABSOLUTE cumulative starts from one shared deployStart,
   *  later stages offset by daysAfter snapped UP to the previous stage's
   *  cut-cycle boundary (website/ parity). */
  const toRevnetStageRules = (
    stage: DraftStage,
    index: number,
    start: number,
    chainId: number,
  ): StageRules => {
    const cutOn = stage.cutOn && Number(stage.cutPct) > 0;
    // Revnet splits: each row is a % of new issuance; splitPercent is their
    // sum and the bucket shares are the rows normalized to exactly 1e9.
    const reserved = buildReservedSplits(stage.reservedSplits, chainId);
    return {
      duration: 0,
      mustStartAtOrAfter: start,
      // Empty rate on a later stage inherits the previous cut-adjusted rate.
      weight:
        stage.issuanceRate.trim() === "" && index > 0
          ? RULESET_WEIGHT_INHERIT
          : parseUnits(stage.issuanceRate || "0", 18),
      weightCutPercent: cutOn ? Math.round(Number(stage.cutPct) * 1e7) : 0,
      reservedPercent: Math.round(reserved.percent * 100),
      reservedSplits: reserved.splits,
      payouts: "none",
      payoutSplits: [],
      payoutLimitAmount: null,
      payoutSplitsUsdc: [],
      payoutLimitAmountUsdc: null,
      surplusAllowanceOn: false,
      surplusAllowanceAmount: null,
      holdFees: false,
      // Revnets can't disable cash outs entirely — 'off' is the maximum
      // allowed 99.99% tax.
      cashOutTaxRate: stage.cashOuts ? stageCashOutTax(stage) : CASH_OUTS_OFF_REVNET,
      allowOwnerMinting: false,
      pausePay: false,
      pauseCreditTransfers: false,
      // Revnet stages are immutable and permanently close the collection-level
      // transfer gate. Each item's immutable transfersPausable flag therefore
      // becomes its final policy: false = transferable, true = non-transferable.
      pause721Transfers: true,
      metadataExtra: stage.metadataExtra,
      // Each row's beneficiary resolves against the ROW's mint chain (where
      // the tokens land), never the config chain — every chain must encode
      // the SAME row list for the cross-chain configuration hash to match.
      autoIssuances: encodedAutoIssuances(stage, selected).map((row) => ({
        chainId: row.chainId,
        count: parseUnits(row.count, 18),
        beneficiary: resolvedAddress(row.beneficiary)!,
      })),
      allowSetTerminals: false,
      allowSetController: false,
      allowTerminalMigration: false,
      allowSetCustomToken: false,
      allowAddAccountingContext: false,
      allowAddPriceFeed: false,
      issuanceCutFrequency: revnetCutFrequency(stage),
    };
  };

  /** A later revnet stage's start: daysAfter rounded UP to a positive
   *  multiple of the previous stage's cut interval. */
  const revnetStageStart = (
    prevStart: number,
    prevStage: DraftStage,
    stage: DraftStage,
  ): number => {
    return deriveStartFrom(prevStart, revnetCutFrequency(prevStage),
      prevStart + Math.round(Math.max(1, Number(stage.daysAfter) || 1) * 86_400));
  };

  /** The draft schedule as chart input (weights display-grade; the plan
   *  encoders stay the source of truth for what gets sent). */
  const chartStages: ChartStage[] = (() => {
    if (isSimpleProject) return [];
    const now = chartNow;
    let starts: number[];
    if (flavor === "revnet") {
      starts = [];
      let start =
        scheduledStart(stages[0]) ?? now;
      stages.forEach((stage, i) => {
        if (i > 0) start = revnetStageStart(start, stages[i - 1], stage);
        starts.push(start);
      });
    } else {
      starts = projectStageStarts(now).starts;
    }
    const drafted = stages.map((stage, i) => {
      const cutOn = flavor !== "revnet" || stage.cutOn;
      let weight = 0n;
      try {
        weight = parseUnits(stage.issuanceRate || "0", 18);
      } catch {}
      return {
        start: starts[i],
        duration:
          flavor === "revnet"
            ? revnetCutFrequency(stage)
            : stageDurationSeconds(stage),
        weight,
        weightCutPercent: cutOn ? Math.round(Number(stage.cutPct || "0") * 1e7) : 0,
        inheritsWeight: stage.issuanceRate.trim() === "" && i > 0,
      };
    });
    // Mirror launch.ts resolveStages: Afterwards appends the final ruleset.
    const last = drafted[drafted.length - 1];
    if (flavor === "revnet" || !afterApplies || afterMode === "cycle")
      return drafted;
    const start = starts[stages.length];
    return [
      ...drafted,
      afterMode === "terminal"
        ? { ...last, start, duration: FOREVER_SECONDS }
        : { start, duration: 0, weight: 0n, weightCutPercent: 0 },
    ];
  })();

  /** Per-chain launch plans (recipients can differ per chain), sharing one
   *  deployStart so multichain first rulesets begin together.
   *
   *  `launchAccount` is the wallet connected when the run was pinned. An empty
   *  owner field means "the launching wallet", and that has to be RESOLVED
   *  here, not left null for send time: a session resumed from a different
   *  wallet would otherwise hand the remaining chains a different owner —
   *  split-brain ownership inside one sucker-linked group. */
  const buildPlans = (
    store: LaunchPlan["store"],
    launchAccount: Address,
    multisig?: SafeDeploymentPlan,
  ): Record<number, LaunchPlan> => {
    // FROZEN deliberately: every chain must encode the SAME start or the cross-chain
    // configuration hash — and the deterministic addresses derived from it — diverge. The
    // cost is that a launch EXECUTED much later (a Safe collecting signatures over days)
    // begins with stage 1 already in the past. Inherent to the hash requirement, so the
    // review step warns Safe users rather than trying to re-derive it at execution time.
    const now = Math.floor(Date.now() / 1000);
    const deployStart = now + LAUNCH_START_DELAY_SECONDS;
    return Object.fromEntries(
      selected.map((chainId) => {
        let planStages: StageRules[];
        if (flavor === "revnet") {
          planStages = [];
          let start =
            scheduledStart(stages[0]) ?? deployStart;
          stages.forEach((stage, i) => {
            if (i > 0) start = revnetStageStart(start, stages[i - 1], stage);
            planStages.push(toRevnetStageRules(stage, i, start, chainId));
          });
        } else if (isSimpleProject) {
          planStages = [createSimpleProjectStage()];
        } else {
          const notice = launchApprovalNotice({ flavor: "project", approvalDeadline,
            approvalCustomAddress: resolvedAddress(approvalPerChain[chainId]?.trim() || approvalCustom),
          }, chainId) ?? 0;
          const { musts: projectMusts } = projectStageStarts(
            now, notice,
          );
          planStages = stages.map((stage, i) =>
            toStageRules(stage, i, projectMusts[i], chainId),
          );
        }
        return [
          chainId,
          prepareLaunchSchedule({
            chains: selected,
            linkChains,
            bridge,
            issuanceBase,
            allowAnyToken: anyTokenAccepted,
            owner:
              (flavor !== "revnet" ? multisig?.address : undefined) ??
              resolvedAddress(ownerPerChain[chainId]?.trim() || owner) ??
              launchAccount,
            approvalCustomAddress:
              !isSimpleProject && approvalDeadline === "custom"
                ? resolvedAddress(
                    approvalPerChain[chainId]?.trim() || approvalCustom,
                  )
                : null,
            accounting: {
              tokens: accepts,
              custom:
                customOn && customMeta && resolvedAddress(customAddress)
                  ? {
                      address: resolvedAddress(customAddress)!,
                      decimals: customMeta.decimals,
                    }
                  : null,
            },
            flavor: flavor === "revnet" ? "revnet" : "project",
            projectName: name.trim(),
            operator:
              (flavor === "revnet" ? multisig?.address : undefined) ??
              resolvedAddress(ownerPerChain[chainId]?.trim() || owner) ??
              launchAccount,
            ...(multisig ? { multisigs: [multisig] } : {}),
            ticker: ticker.trim(),
            stages: planStages,
            afterMode: isSimpleProject ? "wait" : afterMode,
            approvalDeadline: isSimpleProject ? "none" : approvalDeadline,
            store,
          }, chainId, now),
        ];
      }),
    );
  };

  const pinFile = async (file: File): Promise<string> => {
    return (await jbCenterIpfs.pinImage(file)).uri;
  };

  /** Pin images dropped or pasted into the description, then insert markdown
   *  image links at the cursor. */
  const addDescriptionImages = async (
    files: File[],
    target: HTMLTextAreaElement,
  ): Promise<void> => {
    const images = files.filter((file) => file.type.startsWith("image/"));
    if (images.length === 0) return;
    setDescriptionImageError(null);
    if (images.some((file) => file.size > MAX_LOGO_BYTES)) {
      setDescriptionImageError("Images must be under 25 MB.");
      return;
    }
    const start = target.selectionStart ?? description.length;
    const end = target.selectionEnd ?? start;
    setDescriptionUploading(true);
    try {
      const links = await Promise.all(
        images.map(async (file) => {
          const label = file.name.replace(/[[\]()\n]/g, "") || "image";
          return `![${label}](${await pinFile(file)})`;
        }),
      );
      const insert = links.join("\n");
      setDescription((prev) =>
        `${prev.slice(0, start)}${insert}${prev.slice(end)}`.slice(
          0,
          MAX_DESCRIPTION_LENGTH,
        ),
      );
    } catch (err) {
      setDescriptionImageError(
        err instanceof Error ? err.message : "Image upload failed — try again.",
      );
    } finally {
      setDescriptionUploading(false);
    }
  };

  /** One shop item as the launch encodes it, for metadata pinned at `encodedIpfsUri`.
   *  The launch and the review before it read the same item. */
  const toStoreItem = (item: DraftItem, encodedIpfsUri: `0x${string}`): StoreItem => {
    const price = exactUnits(item.price, storePriceDecimals);
    if (price === 0n) {
      throw new Error(
        `The price of "${item.name.trim()}" is too small — it rounds to 0.`,
      );
    }
    // Split-sales rows: user enters % of the sale. splitPercent is the
    // summed share (of 1e9); each split's percent is its relative share of
    // that bucket, with the last row absorbing rounding.
    const splitRows = item.splits.filter((s) => shopSplitOk(s, selected));
    const totalSplitPct = splitRows.reduce((s, r) => s + Number(r.value), 0);
    let splitPercent = 0;
    let splits: SplitConfig[] = [];
    // A split row can name a different recipient per chain (SplitsEditor exposes the
    // overrides for store items too). The item's metadata is pinned once for every chain,
    // but its recipients are NOT chain-independent — resolving them against one chain and
    // reusing that everywhere silently pays chain[0]'s address on all the others.
    const perChainSplits: Record<number, SplitConfig[]> = {};
    if (totalSplitPct > 0) {
      splitPercent = Math.round((totalSplitPct / 100) * 1e9);
      const rel = splitShares(splitRows.map((r) => Number(r.value)));
      const forChain = (chainId: number) =>
        splitRows.map((r, i) => ({
          percent: rel[i],
          ...draftSplitRecipient(r, chainId),
        }));
      splits = forChain(selected[0]);
      for (const chainId of selected) perChainSplits[chainId] = forChain(chainId);
    }
    const reserveOn = item.reserveN.trim() !== "";
    const perChainSupply: Record<number, number | null> = {};
    for (const [cid, v] of Object.entries(item.perChainSupply)) {
      const trimmed = v.trim();
      if (trimmed === "") continue;
      perChainSupply[Number(cid)] =
        trimmed === "unlimited" ? null : Number(trimmed);
    }
    return {
      price,
      supply: item.supply.trim() === "" ? null : Number(item.supply),
      encodedIpfsUri,
      splitPercent,
      splits,
      discountPercent: discountUnits(item.discountPct),
      reserveFrequency: reserveOn ? Number(item.reserveN) : 0,
      reserveBeneficiary: reserveOn
        ? resolvedAddress(item.reserveBeneficiary)
        : null,
      category: item.category,
      votingUnits: 0,
      flags: {
        allowOwnerMint: item.allowOwnerMint,
        transfersPausable: item.transfersPausable,
        cantBeRemoved: item.cantBeRemoved,
        allowCredits: item.allowCredits,
        ownerCanEditDiscount: item.ownerCanEditDiscount,
      },
      perChainSupply,
      perChainSplits,
    };
  };

  // The store collection deploys with every launch (even empty) so the
  // project can stock it later without a ruleset change.
  const toStore = (storeItems: StoreItem[]): LaunchPlan["store"] => ({
    ...storeIdentity({ flavor, name, ticker, storeConfig }),
    currency: effectiveStoreCurrency,
    preventOverspending: storeConfig.preventOverspending,
    noNewTiersWithReserves: storeConfig.noNewTiersWithReserves,
    noNewTiersWithVotes: storeConfig.noNewTiersWithVotes,
    noNewTiersWithOwnerMinting: storeConfig.noNewTiersWithOwnerMinting,
    issueTokensForSplits: storeConfig.issueTokensForSplits,
    itemsRedeem: storeConfig.itemsRedeem && itemsCashOut,
    operatorCanAdjustTiers: storeConfig.operatorCanAdjustTiers,
    operatorCanUpdateMetadata: storeConfig.operatorCanUpdateMetadata,
    operatorCanMint: storeConfig.operatorCanMint,
    operatorCanIncreaseDiscount: storeConfig.operatorCanIncreaseDiscount,
    items: storeItems,
  });

  /** Pin logo, project metadata, and store items. Returns everything the
   *  per-chain launches need. */
  const pinAll = async (): Promise<
    Omit<NonNullable<typeof pinnedRef.current>, "plans">
  > => {
    const projectPin = await jbCenterIpfs.pinJson({
      name: name.trim(),
      projectTagline: tagline.trim() || undefined,
      description: description.trim() || undefined,
      logoUri: logoUri || (logoFile ? await pinFile(logoFile) : undefined),
      coverImageUri: coverUri || (coverFile ? await pinFile(coverFile) : undefined),
      payDisclosure: payNotice.trim() || undefined,
      tags: tags.length > 0 ? tags : undefined,
      infoUri: links.infoUri.trim() || undefined,
      twitter: links.twitter.trim().replace(/^@/, "") || undefined,
      discord: links.discord.trim() || undefined,
      telegram: links.telegram.trim() || undefined,
      whatsapp: links.whatsapp.trim() || undefined,
      instagram: links.instagram.trim().replace(/^@/, "") || undefined,
    });
    const projectUri = projectPin.uri;

    const pinned: StoreItem[] = [];
    for (const item of items.filter(item => itemOk(item, selected))) {
      // Any media type pins as-is; images become `image`, everything else
      // `animation_url` (website/ parity).
      const media = await pinnedItemMedia(item);
      const isImage = media?.type.startsWith("image/");
      const itemPin = await jbCenterIpfs.pinJson({
        name: item.name.trim(),
        description: item.description.trim() || undefined,
        image: isImage ? media?.uri : undefined,
        animation_url: isImage ? undefined : media?.uri,
        mediaType: media?.type || undefined,
        categoryName:
          storeCategories.find((c) => c.id === item.category)?.name ||
          undefined,
      });
      pinned.push(toStoreItem(item, cidV0ToBytes32(itemPin.cid)));
    }
    return { projectUri, store: toStore(pinned), salt: randomSalt() };
  };

  /**
   * One wallet transaction per chain, sequentially. Skips chains already
   * done, so a retry resumes exactly where the run stopped.
   */
  /** The direct launch, chain by chain, under the launch lock its journal writes and sends check. */
  const runDirectChains = async (pinned: NonNullable<typeof pinnedRef.current>) => {
    try {
      if (await withLaunchLock(locks => launchDirectChains(pinned, locks), LAUNCH_RUNNING_LINE)) await finishLaunch();
    } catch (error) {
      // Another tab runs it, or a journal write found the lock lost: this tab stops, its launch saved.
      setLaunchError(friendlyError(error));
      setPhase("failed");
    }
  };

  /** True once every chain ran: the launch can finish. */
  const launchDirectChains = async (pinned: NonNullable<typeof pinnedRef.current>, locks: TabLocks): Promise<boolean | void> => {
    setPhase("launching");
    // This run's own outcome replaces the restored launch's notice.
    setLaunchError(null);
    const signal = pageSignal();
    const { assertRulesetReceiptOrder } = await import("@/lib/ruleset-receipt");
    for (const chainId of selected) {
      const priorStatus = statusesRef.current[chainId];
      launchHoldRef.current = null;
      if (priorStatus?.phase === "done") continue;
      let hash = priorStatus?.txHash ?? priorStatus?.safeProposalHash;
      let proposal = priorStatus?.safeProposalHash;
      let directSafeCall = priorStatus?.directSafeCall;
      let provenReverted = false;
      /** The hold's state, or the check it asks for, is shown: the journal keeps the submission as it is. */
      let heldShown = false;
      /** The hold settled this launch with success: no later read downgrades it. */
      let settledByHold = false;
      let walletInvoked = false;
      const assertWalletContext = captureWalletContext(config, { account: address, chainId });
      const viaSafe = isSafeConnection(config);
      try {
        const client = getPublicClient(config, {
          chainId: chainId as SupportedChainId,
        }) as PublicClient;
        // Recovery runs first (invariant A): a saved launch is recovered by the SDK from what the
        // journal saved alone, before any fee read or rebuild. The SDK decides what it allows.
        const [{ savedAttempts, writeHolds, SavedAttemptShownError }, { launchAttemptOf, launchMayBeOut, launchNamespace }] = await Promise.all([
          import("@/lib/write-holds"), import("@/lib/launch-attempt"),
        ]);
        const launch = { chainId, account: address!, salt: pinned.salt, projectUri: pinned.projectUri };
        if (hash && priorStatus?.settled) {
          // A success saved before: it stays confirming, whatever a read says now (invariant D).
          settledByHold = true;
          proposal = undefined;
          await updateStatus(chainId, { phase: "confirming", error: undefined }, locks);
        } else if (launchMayBeOut(priorStatus)) {
          if (hash) await updateStatus(chainId, { phase: "confirming", error: undefined }, locks);
          // Adopt a saved hash only against exact current or historical bytes from its saved plan.
          // The original transaction supplies its value; recovery never needs a fresh creation-fee read.
          let pinnedCall: { to: Address; data: Hex; value: bigint } | undefined;
          const transaction = hash ? await client.getTransaction({ hash }).catch(() => null) : null;
          if (transaction) {
            if (transaction.hash.toLowerCase() !== hash!.toLowerCase()) throw new Error("The saved transaction hash changed.");
            pinnedCall = launchCallForRecovery({
              chainId: chainId as JBChainId, owner: address!, projectUri: pinned.projectUri,
              plan: pinned.plans[chainId], salt: pinned.salt,
            }, transaction);
          } else if (!pinned.plans[chainId].store?.items.some(item => item.votingUnits > 0)) {
            // With no legacy custom votes, both encodings are identical. Preserve unknown-hash recovery.
            try {
              const request = buildLaunchRequest({ chainId: chainId as JBChainId, owner: address!,
                projectUri: pinned.projectUri, plan: pinned.plans[chainId], salt: pinned.salt, creationFee: 0n });
              pinnedCall = { to: request.address, data: encodeFunctionData(request as Parameters<typeof encodeFunctionData>[0]), value: 0n };
            } catch { /* Keep unread or unbuildable original requests held. */ }
          }
          const attempt = launchAttemptOf({ ...launch, client, status: priorStatus, pinnedCall });
          const outcome = await savedAttempts.recover(attempt, client as never);
          if (outcome.status === "held" || outcome.status === "check" ||
              (outcome.status === "done" && outcome.result === "success" && !outcome.hash)) {
            // Held (its line, its exit when due), or it can't be shown here (the one check).
            heldShown = true;
            setLaunchRecovery({ chainId, attempt });
            throw new Error(outcome.status === "held" ? outcome.state.line : outcome.status === "check" ? outcome.line : LAUNCH_SETTLED_CONFIRMING_LINE);
          }
          if (outcome.status === "done" && outcome.result === "failed") {
            provenReverted = true;
            await updateStatus(chainId, { phase: "failed", txHash: undefined, safeProposalHash: undefined }, locks);
            throw new Error(`Launch failed on ${chainName(chainId)}.`);
          }
          if (outcome.status === "done") {
            // It went through: follow that transaction, never send it again. The success is
            // saved with its hash before any domain read.
            settledByHold = true;
            hash = outcome.hash;
            proposal = undefined;
            await updateStatus(chainId, { phase: "confirming", txHash: hash, safeProposalHash: undefined, unverifiedSend: undefined, settled: true }, locks);
          } else {
            // Retired (the user's exit or check, or a definite rejection): nothing is out. The
            // launch keeps its salt, so a launch that did land makes the retry revert.
            hash = undefined;
            proposal = undefined;
            directSafeCall = undefined;
            await updateStatus(chainId, { phase: "failed", unverifiedSend: undefined, held: undefined, txHash: undefined, safeProposalHash: undefined, directSafeCall: undefined }, locks);
          }
        }
        if (!hash) {
          if (pinned.plans[chainId].multisigs?.length) {
            const { prepareLaunchMultisigs } = await import("@/lib/launch-multisig-direct");
            await prepareLaunchMultisigs({
              chainId,
              salt: pinned.salt,
              plan: pinned.plans[chainId],
              account: address!,
              onProgress: setRelayrProgress,
              onReceiptPending: setDirectReceiptPending,
              onSetup: multisigSetup => updateStatus(chainId, { multisigSetup }, locks),
              locks,
              signal,
            }).catch((error: unknown) => {
              // A saved Safe setup the SDK is showing (held, or its check): the launch waits on it.
              if (error instanceof SavedAttemptShownError) {
                heldShown = true;
                setLaunchRecovery({ chainId, attempt: error.attempt, kind: "setup" });
              }
              throw error;
            });
          }
          // Fees are dynamic and must match msg.value EXACTLY — re-read right
          // before sending, never reuse across chains.
          const creationFee = await getProjectCreationFee(
            client,
            chainId as JBChainId,
          );
          const request = buildLaunchRequest({
            chainId: chainId as JBChainId,
            // The plan's frozen owner wins; this is only consulted for a
            // session pinned before the freeze, which recorded none.
            owner: address!,
            projectUri: pinned.projectUri,
            creationFee,
            plan: pinned.plans[chainId],
            salt: pinned.salt,
          });
          directSafeCall = viaSafe ? { safe: address!, to: request.address, data: encodeFunctionData(request as Parameters<typeof encodeFunctionData>[0]), value: request.value ?? 0n } : undefined;
          const launchCall = { to: request.address, data: encodeFunctionData(request as Parameters<typeof encodeFunctionData>[0]), value: request.value ?? 0n };
          // The fresh send's hold, on its exact call: the same launch key, so it is the one recovery reads.
          launchHoldRef.current = writeHolds.open({
            chainId, account: address!, safe: viaSafe, namespace: launchNamespace(launch), call: launchCall,
          });
          const [{ sendReviewedWrite }, { launchWalletRows }] = await Promise.all([
            import("@/lib/reviewed-send"), import("@/lib/launch-review"),
          ]);
          await sendReviewedWrite({
            account: address!,
            calls: [{
              chainId, ...launchCall,
              // `buildLaunchRequest` is a union of deployer ABIs; the review decodes the call it sends.
              abi: request.abi as Abi, functionName: request.functionName, args: request.args as readonly unknown[],
              label: "Launch project",
              intent: launchNamespace(launch),
            }],
            title: `Review launch on ${chainName(chainId)}`,
            context: launchWalletRows(pinned.plans[chainId], chainId, launchCall.value, pinned.projectUri),
            locks,
            description: [launchScheduleDescription(pinned.plans[chainId]), viaSafe ? SAFE_NONCE_GUIDANCE : null].filter(Boolean).join("\n\n"),
            ...(viaSafe ? { confirmLabel: "Agree & continue to Safe" } : {}),
            assertWriteState: () => {
              assertWalletContext();
              if (isSafeConnection(config) !== viaSafe) throw new Error("Wallet connection changed. Review the launch again.");
            },
            // Under the hold's reservation: another tab resuming this launch is refused before its wallet opens.
            beforeWallet: async () => {
              assertLaunchScheduleFresh(pinned.plans[chainId], undefined, chainId);
              const saved = loadLaunchSession({ strict: true });
              const status = saved?.statuses[chainId];
              if (saved?.salt !== pinned.salt || (saved.account && saved.account.toLowerCase() !== address?.toLowerCase()) ||
                  status?.unverifiedSend || status?.txHash || status?.safeProposalHash ||
                  ["confirming", "uncertain", "done"].includes(status?.phase ?? "")) {
                throw new Error("The saved launch changed. Recover the original launch before continuing.");
              }
              const savedRequest = buildLaunchRequest({ chainId: chainId as JBChainId, owner: address!, projectUri: saved.projectUri, creationFee, plan: saved.plans[chainId], salt: saved.salt });
              if (savedRequest.address.toLowerCase() !== request.address.toLowerCase() || encodeFunctionData(savedRequest as Parameters<typeof encodeFunctionData>[0]).toLowerCase() !== launchCall.data.toLowerCase()) {
                throw new Error("The saved launch changed. Review the original launch before continuing.");
              }
              await updateStatus(chainId, { phase: "signing", directSafeCall, held: true, txHash: undefined, safeProposalHash: undefined }, locks);
              walletInvoked = true;
            },
            onUnsent: async () => {
              walletInvoked = false;
              const saved = loadLaunchSession({ strict: true });
              const status = saved?.statuses[chainId];
              if (saved?.salt === pinned.salt && status?.unverifiedSend && !status.txHash && !status.safeProposalHash) {
                await updateStatus(chainId, { phase: "failed", unverifiedSend: undefined }, locks);
              }
            },
            // Journaled as soon as it is out, while core waits for its receipt.
            onSubmitted: async (_call, _step, submitted) => {
              hash = submitted;
              if (/^0x[0-9a-fA-F]{64}$/u.test(submitted)) {
                if (!viaSafe) setDirectReceiptPending(true);
                await updateStatus(chainId, { phase: "confirming", txHash: submitted, safeProposalHash: viaSafe ? submitted : undefined }, locks);
              }
            },
          }).catch((error: unknown) => {
            // A mined revert is read from its receipt below.
            if (hash && revertedReceipt(error)) return;
            // Another attempt holds this launch (another tab's, or one still out): its state and exit, never a send.
            // By name: the hold's module loads with the launch, not with the form.
            if (error instanceof Error && error.name === "WriteHeldError") {
              heldShown = true;
              setLaunchRecovery({ chainId, attempt: launchAttemptOf({ ...launch, client, status: { phase: "signing", unverifiedSend: true } }) });
            }
            throw error;
          }).finally(() => { if (!viaSafe) setDirectReceiptPending(false); });
          if (!hash) throw new Error("The wallet returned no launch hash. Recover the original wallet request before trying again.");
          if (!/^0x[0-9a-fA-F]{64}$/u.test(hash)) {
            hash = undefined;
            throw new Error("The wallet returned no valid launch hash. Recover the original wallet request before trying again.");
          }
          proposal = viaSafe ? hash : undefined;
          await updateStatus(chainId, { phase: "confirming", txHash: hash, safeProposalHash: proposal }, locks);
          if (proposal) {
            hash = await waitForSafeExecutionHash(chainId, proposal, { signal });
            await updateStatus(chainId, {
              phase: "confirming",
              txHash: hash,
              safeProposalHash: proposal,
            }, locks);
          }
        }
        if (proposal) setDirectReceiptPending(true);
        const receipt = await waitForTransactionReceipt(config, {
          hash: hash!,
          chainId: chainId as SupportedChainId,
        }).finally(() => setDirectReceiptPending(false));
        if (proposal) {
          if (!directSafeCall) throw new Error(SAFE_PROPOSAL_UNCONFIRMED);
          const { safe, ...call } = directSafeCall;
          const { status } = await readSafeAppExecution({
            client, receipt, safe, proposalHash: proposal, calls: [call], batch: false,
          });
          if (status === "failed") {
            await requireFinalizedLaunchFailure(client, receipt, hash!);
            provenReverted = true;
            proposal = undefined;
            await updateStatus(chainId, { phase: "failed", txHash: undefined, safeProposalHash: undefined }, locks);
            throw new Error(`Launch failed inside the Safe on ${chainName(chainId)}.`);
          }
          if (status !== "success") throw new Error(SAFE_PROPOSAL_UNCONFIRMED);
        } else if (receipt.status !== "success" && settledByHold) {
          // A settled success always wins (invariant D): a read that disagrees is retried, never a failure.
          throw new Error(LAUNCH_SETTLED_CONFIRMING_LINE);
        } else if (receipt.status !== "success") {
          const saved = loadLaunchSession({ strict: true });
          if (!saved?.account) throw new Error(SAFE_PROPOSAL_UNCONFIRMED);
          await requireFinalizedLaunchFailure(client, receipt, hash!, {
            account: saved.account, chainId: chainId as JBChainId, projectUri: pinned.projectUri,
            plan: pinned.plans[chainId], salt: pinned.salt,
          });
          provenReverted = true;
          await updateStatus(chainId, {
            phase: "failed",
            txHash: undefined,
            error: `Transaction ${hash} reverted on ${chainName(chainId)}.`,
          }, locks);
          throw new Error(`Transaction failed on ${chainName(chainId)}.`);
        }
        if (pinned.plans[chainId].multisigs?.length) {
          const { verifyCreatedLaunchMultisigs } = await import("@/lib/launch-multisig");
          await verifyCreatedLaunchMultisigs(client, pinned.plans[chainId], receipt.blockNumber);
        }
        // Its proof reaches the hold this run opened, which releases it once verified.
        await launchHoldRef.current?.onReceipt(receipt, client as never, proposal && directSafeCall
          ? { calls: [{ to: directSafeCall.to, data: directSafeCall.data, value: directSafeCall.value }] }
          : undefined).catch(() => null);
        const projectId = projectIdFromReceipt(receipt, chainId as JBChainId);
        if (!projectId) {
          await updateStatus(chainId, {
            phase: "uncertain",
            txHash: hash,
            error: settledByHold
              ? LAUNCH_SETTLED_CONFIRMING_LINE
              : `Transaction ${hash} confirmed, but the project ID could not be read. Do not submit it again.`,
          }, locks);
          setPhase("failed");
          return;
        }
        assertRulesetReceiptOrder(chainId, projectId, resolveStages(pinned.plans[chainId]).length, receipt);
        await updateStatus(chainId, { phase: "done", projectId, safeProposalHash: undefined }, locks);
      } catch (e) {
        if (heldShown) {
          // The hold's state, or its check, is shown: the saved submission stays until its exit.
          setPhase("failed");
          return;
        }
        // A competing tab can save a wallet request while this tab reviews.
        // A rejected preparation must never clear that other request's hold.
        // Read strictly: nothing is written after a read that failed.
        let saved: ReturnType<typeof loadLaunchSession>;
        try {
          saved = loadLaunchSession({ strict: true });
        } catch {
          await recoverUnreadable(pinned, chainId);
          return;
        }
        const live = saved?.statuses[chainId];
        if (saved && saved.salt !== pinned.salt) {
          setLaunchError("The saved launch changed. Recover the original launch before continuing.");
          setPhase("failed");
          return;
        }
        if (!walletInvoked && !hash && saved?.salt === pinned.salt && live &&
            (live.unverifiedSend || live.txHash || live.safeProposalHash || ["confirming", "uncertain", "done"].includes(live.phase))) {
          statusesRef.current = saved.statuses;
          setStatuses(saved.statuses);
          setLaunchError(friendlyError(e));
          setPhase("failed");
          return;
        }
        const unknownSend = (!hash && walletInvoked && !isDefiniteWalletRejection(e)) ||
          priorStatus?.unverifiedSend || priorStatus?.phase === "signing" ||
          (priorStatus?.phase === "uncertain" && !hash);
        try {
          await updateStatus(
            chainId,
            unknownSend
              ? { phase: "signing", unverifiedSend: true, error: friendlyError(e) }
              : hash && !provenReverted
              ? {
                  phase: "uncertain",
                  txHash: hash,
                  safeProposalHash: proposal,
                  error: settledByHold
                    ? LAUNCH_SETTLED_CONFIRMING_LINE
                    : `Transaction ${hash} was submitted, but confirmation is temporarily unavailable. Check it before trying again.`,
                }
              : {
                  phase: "failed",
                  txHash: undefined,
                  safeProposalHash: proposal,
                  unverifiedSend: undefined,
                  error: friendlyError(e),
                },
            locks,
          );
        } catch (storageError) {
          setLaunchError(friendlyError(storageError));
        }
        setPhase("failed");
        return; // Stop here — retry checks a submitted hash before sending.
      } finally {
        setDirectReceiptPending(false);
        setRelayrProgress(null);
      }
    }
    return true;
  };

  const finishLaunch = async () => {
    if (selected.every((id) => statusesRef.current[id]?.phase === "done")) {
      // Nothing left to resume: drop the persisted progress record and the
      // saved draft it was built from.
      const salt = pinnedRef.current?.salt ?? restoredSessionRef.current?.salt;
      await withLaunchLock(() => completeLaunchSession(salt));
      restoredSessionRef.current = null;
      resumedRef.current = false;
      setPhase("done");
      track("Project Launched", { flavor, chains: selected.length });
    }
  };

  /**
   * The journal can't be read: nothing is written, and the SDK's recovery of this chain's
   * launch decides (its check, then, only once storage proved unreadable, the warned exit).
   */
  const recoverUnreadable = async (pinned: NonNullable<typeof pinnedRef.current>, chainId: number) => {
    const [{ launchAttemptOf }, { SAVED_ATTEMPT_UNREADABLE_LINE }] = await Promise.all([
      import("@/lib/launch-attempt"),
      import(/* webpackExports: ["SAVED_ATTEMPT_UNREADABLE_LINE"] */ "@bananapus/nana-sdk-core/review"),
    ]);
    const client = getPublicClient(config, { chainId: chainId as SupportedChainId }) as PublicClient;
    setLaunchError(SAVED_ATTEMPT_UNREADABLE_LINE);
    setLaunchRecovery({ chainId, attempt: launchAttemptOf({
      chainId, account: address!, salt: pinned.salt, projectUri: pinned.projectUri, client, status: statusesRef.current[chainId],
    }) });
    setPhase("failed");
  };

  const runChains = async (pinned: NonNullable<typeof pinnedRef.current>) => {
    let session: ReturnType<typeof loadLaunchSession>;
    try {
      // Read strictly: a launch never runs, or writes, on a stale copy of an unreadable journal.
      session = loadLaunchSession({ strict: true }) ?? restoredSessionRef.current;
    } catch {
      await recoverUnreadable(pinned, selected.find(id => statusesRef.current[id]?.phase !== "done") ?? selected[0]);
      return;
    }
    if (session && session.salt !== pinned.salt) {
      setLaunchError("Another tab has a different launch in progress. Return to that tab to continue.");
      setPhase("failed");
      return;
    }
    if (
      session?.account &&
      getAccount(config).address?.toLowerCase() !== session.account.toLowerCase()
    ) {
      setLaunchError(`Reconnect ${session.account} to continue this launch.`);
      setPhase("failed");
      return;
    }
    if (session?.transport !== "relayr") {
      await runDirectChains(pinned);
      return;
    }
    setPhase("launching");
    setLaunchError(null);
    try {
      if (!address) throw new Error("Connect the wallet that started this launch.");
      const { runRelayrLaunch } = await import("@/lib/launch-relayr");
      await runRelayrLaunch({
        session,
        account: address,
        onStatus: updateStatus,
        onProgress: setRelayrProgress,
      });
      await finishLaunch();
    } catch (error) {
      // A payment the app can't authenticate: the SDK's one check, whose retirement makes the launch cancellable.
      if (error instanceof Error && error.name === "SavedAttemptShownError" && "attempt" in error) {
        const { attempt } = error as Error & { attempt: SavedAttempt<unknown> };
        setLaunchRecovery({ chainId: attempt.chainId, attempt, kind: "relayr" });
      }
      setLaunchError(friendlyError(error));
      setPhase("failed");
    } finally {
      setRelayrProgress(null);
    }
  };

  /** The pinned payload for this run: the in-memory one, or the restored
   *  session's after a refresh — reused verbatim (same salt, same plans),
   *  never rebuilt. */
  const resumablePinned = () => {
    if (pinnedRef.current) return pinnedRef.current;
    const session = restoredSessionRef.current;
    if (!session) return null;
    pinnedRef.current = {
      projectUri: session.projectUri,
      store: session.store,
      salt: session.salt,
      plans: session.plans,
    };
    return pinnedRef.current;
  };

  const launch = async () => {
    if (!connected || !address) {
      openSignIn();
      return;
    }
    if (!canLaunch || !compiled || !("sections" in compiled)) return;
    track("Launch Started", { flavor, chains: selected.length });
    setLaunchError(null);
    try {
      let pinned = resumablePinned();
      if (!pinned) {
        // The distributor never reverts, so an unregistered token would quietly pay group 0.
        // Re-read every Sticky token on every chain right before the launch is pinned.
        if (stickyTargets.length > 0) {
          const problem = await readStickyProblem();
          if (problem) {
            setLaunchError(problem);
            return;
          }
        }
        setPhase("pinning");
        // Initialize the checklist before the first signature request.
        const initial: Record<number, ChainStatus> = Object.fromEntries(
          selected.map((id) => [id, { phase: "pending" as const }]),
        );
        statusesRef.current = initial;
        setStatuses(initial);
        const result = await pinAll();
        let transport: NonNullable<LaunchSession["transport"]> = usesRelayr ? "relayr" : "direct";
        let multisig: SafeDeploymentPlan | undefined;
        if (createsAuthoritySafe) {
          const clients = selected.map(chainId => {
            const client = getPublicClient(config, {
              chainId: chainId as SupportedChainId,
            }) as PublicClient | undefined;
            if (!client) throw new Error(`Could not connect to ${chainName(chainId)}.`);
            return client;
          });
          const { canRelayrCreateFromAccount, resolveLaunchMultisig } = await import("@/lib/launch-multisig");
          // Ordinary connectors can also expose contract wallets or delegated
          // accounts. Decide the transport before freezing a new launch session.
          if (transport === "relayr" && !await canRelayrCreateFromAccount(address, clients)) {
            transport = "direct";
          }
          multisig = await resolveLaunchMultisig({
            owners: authoritySigners,
            threshold: authorityThreshold,
            role: flavor === "revnet" ? "operator" : "owner",
            salt: result.salt,
            clients,
          });
        }
        pinned = { ...result, plans: buildPlans(result.store, address, multisig) };
        pinnedRef.current = pinned;
        // Persist progress up front so a refresh resumes with the SAME salt
        // instead of re-launching everything — single-chain included: a
        // refresh mid-confirm would otherwise re-send and mint a duplicate
        // project.
        const session: LaunchSession = {
          salt: pinned.salt,
          projectUri: pinned.projectUri,
          store: pinned.store,
          plans: pinned.plans,
          chains: selected,
          statuses: initial,
          createdAt: Date.now(),
          account: address,
          transport,
        };
        // The relayed path reserves its journal under the same browser lock
        // used for submission. Never overwrite another tab's active launch.
        if (transport === "direct") {
          const save = async (locks: TabLocks) => {
            if (!(await fence(locks, saveLaunchSession)(session))) {
              throw new Error("Could not save this launch. Resume any existing launch and allow browser storage before starting another.");
            }
          };
          await withLaunchLock(save, "Another tab is processing a launch. Return to that tab to continue.");
        }
        restoredSessionRef.current = session;
      }
      await runChains(pinned);
    } catch (e) {
      setLaunchError(friendlyError(e));
      setPhase(pinnedRef.current ? "failed" : "form");
    }
  };

  const retry = () => {
    const pinned = resumablePinned();
    if (pinned) void runChains(pinned);
  };

  /** Drop the pinned run and reopen the form, as before any launch. */
  const resetLaunch = () => {
    restoredSessionRef.current = null;
    resumedRef.current = false;
    pinnedRef.current = null;
    statusesRef.current = {};
    setStatuses({});
    setLaunchError(null);
    setRelayrProgress(null);
    setPhase("form");
    setConfirmOpen(false);
  };

  /**
   * The SDK retired a chain's saved launch: the user's exit or check. The journal records it
   * (domain data: no hash out on that chain) and the launch runs again with the same salt, so a
   * launch that did land makes the retry revert instead of creating a second project. Over
   * unreadable storage the journal goes and the form reopens.
   */
  const onLaunchRetired = ({ by }: { by: "exit" | "check" | "unreadable" }) => {
    const shown = launchRecovery;
    setLaunchRecovery(null);
    if (!shown) return;
    if (by === "unreadable") {
      abandonLaunchSession(undefined, { retired: true });
      resetLaunch();
      return;
    }
    const pinned = resumablePinned();
    void (async () => {
      // A Relayr payment's retirement is the SDK's: the resumed launch reads it and becomes cancellable.
      if (shown.kind === "relayr") {
        retry();
        return;
      }
      if (shown.kind === "setup") {
        if (!pinned) return;
        const { retireLaunchMultisigSetup } = await import("@/lib/launch-multisig-direct");
        await retireLaunchMultisigSetup(shown.chainId, pinned.salt);
        const session = loadLaunchSession();
        if (session) {
          statusesRef.current = session.statuses;
          setStatuses(session.statuses);
        }
      } else {
        await withLaunchLock(locks => updateStatus(shown.chainId, {
          phase: "failed", unverifiedSend: undefined, held: undefined, txHash: undefined, safeProposalHash: undefined,
          directSafeCall: undefined, error: undefined,
        }, locks), LAUNCH_RUNNING_LINE);
      }
      setLaunchError(null);
      retry();
    })().catch(error => setLaunchError(friendlyError(error)));
  };

  /** A recovered launch settled meanwhile: the resume follows it, never sends it again. Nothing left: the notice goes. */
  const onLaunchFollow = (status: "done" | "none") => {
    setLaunchRecovery(null);
    if (status === "done") retry();
  };

  /**
   * Give up on a failed run and unlock the form. Without this, a
   * deterministically-reverting configuration loops on Retry forever — the
   * failed phase counts as busy, so every input stays disabled and the only
   * exit was hand-clearing localStorage. The pinned session (salt + plans) is
   * dropped for good: a later launch pins fresh and creates a SEPARATE
   * project, so the affordance's copy warns when chains already succeeded.
   */
  /** `anyway`: the user discards a launch that may still execute, past the duplicate-projects warning. */
  const abandonLaunch = async (anyway = false) => {
    const abandon = () => {
      // Read strictly: an unreadable journal is never abandoned on a stale copy.
      const session = loadLaunchSession({ strict: true }) ?? restoredSessionRef.current;
      if (session && session.salt !== pinnedRef.current?.salt &&
          session.salt !== restoredSessionRef.current?.salt) {
        throw new Error("Another tab started a different launch. Return to that tab to continue.");
      }
      if (!anyway && session?.transport === "relayr" && !canAbandonRelayrLaunch(session)) {
        throw new Error("This launch still has published authorizations. Check the original bundle before starting another launch.");
      }
      if (!anyway && session && session.transport !== "relayr" && !canAbandonDirectLaunch(session)) {
        throw new Error("This launch has a wallet request that may still execute. Recover it before starting another launch.");
      }
      if (!abandonLaunchSession(session?.salt, { anyway })) {
        throw new Error("Could not cancel this deployment. Restore browser storage and try again.");
      }
      setEditAnywayAccepted(false);
      resetLaunch();
    };
    try {
      await withLaunchLock(abandon, "Another tab is processing this launch. Return to that tab to continue.");
    } catch (error) {
      // Keep local recovery errors intact, including the word "cancel".
      setLaunchError(error instanceof Error ? error.message : "Could not cancel this deployment. Please try again.");
      setConfirmOpen(true);
    }
  };

  // Poll bendystraw for freshly launched projects until they're indexed.
  const doneUnindexed = Object.entries(statuses)
    .filter(([, s]) => s.phase === "done" && s.projectId && !s.indexed)
    .map(([id]) => Number(id));
  useEffect(() => {
    if (doneUnindexed.length === 0) return;
    const tick = async () => {
      for (const chainId of doneUnindexed) {
        const s = statusesRef.current[chainId];
        if (!s?.projectId || s.indexed) continue;
        try {
          const res = await fetch(
            `/api/project-ready?chainId=${chainId}&projectId=${s.projectId}`,
          );
          const json = (await res.json()) as { found?: boolean };
          if (json.found) await withLaunchLock(locks => updateStatus(chainId, { indexed: true }, locks), LAUNCH_RUNNING_LINE);
        } catch {
          // Transient — the next tick retries.
        }
      }
    };
    return pollIndexed(tick);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doneUnindexed.join(",")]);

  /** The serializable wizard state (.jb file + localStorage draft).
   *  Uploaded files can't serialize and are dropped. */
  const buildDraft = (): CreateDraft => ({
    v: 2,
    flavor,
    savedRules,
    name,
    ticker,
    tagline,
    description,
    payNotice,
    tags,
    logoUri,
    coverUri,
    links,
    owner,
    ownerPerChain,
    authorityMode,
    authoritySigners,
    authorityThreshold,
    allowAnyToken: anyTokenAccepted,
    approvalCustom,
    approvalPerChain,
    accepts,
    customAddress: customOn ? customAddress : "",
    issuanceBase,
    linkChains,
    bridge,
    chains: selected,
    stages,
    afterMode,
    approvalDeadline,
    storeCurrency: storeCurrencyValue,
    storeConfig,
    storeCategories,
    items: items.map(({ mediaFile, mediaPreview, ...rest }) => rest),
  });

  const applyDraft = useCallback((draft: CreateDraft) => {
    setFlavor(draft.flavor);
    setName(draft.name);
    setTicker(draft.ticker);
    setTagline(draft.tagline);
    setDescription(draft.description);
    setPayNotice(draft.payNotice);
    setTags(draft.tags);
    // A draft carries pinned images only; a file chosen before it is dropped.
    chosenImage.current = { logo: null, cover: null };
    setLogoFile(null);
    setLogoPreview(null);
    setLogoUri(draft.logoUri);
    setCoverFile(null);
    setCoverPreview(null);
    setCoverUri(draft.coverUri);
    setLinks({
      infoUri: draft.links.infoUri ?? "",
      twitter: draft.links.twitter ?? "",
      discord: draft.links.discord ?? "",
      telegram: draft.links.telegram ?? "",
      whatsapp: draft.links.whatsapp ?? "",
      instagram: draft.links.instagram ?? "",
    });
    setOwner(draft.owner);
    setOwnerPerChain(draft.ownerPerChain);
    setAuthorityMode(draft.authorityMode ?? "existing");
    setAuthoritySigners(draft.authoritySigners ?? ["", "", ""]);
    setAuthorityThreshold(draft.authorityThreshold ?? 2);
    setAccepts(draft.accepts);
    setAllowAnyToken(draft.allowAnyToken);
    setCustomOn(draft.customAddress !== "");
    setCustomAddress(draft.customAddress);
    setLinkChains(draft.linkChains);
    setBridge(draft.bridge);
    const validChains = draft.chains.filter((id) =>
      SUPPORTED_CHAINS.some((chain) => chain.id === id),
    );
    const nextEnvironment = environmentForChainIds(validChains);
    const nextEnvironmentChains = chainsForEnvironment(nextEnvironment);
    const nextEnvironmentChainIds = new Set<number>(
      nextEnvironmentChains.map((chain) => chain.id),
    );
    const compatibleChains = validChains.filter((id) =>
      nextEnvironmentChainIds.has(id),
    );
    setEnvironment(nextEnvironment);
    setSelected(
      compatibleChains.length > 0
        ? compatibleChains
        : nextEnvironmentChains.map((chain) => chain.id),
    );
    const backups = { ...draft.savedRules };
    // Legacy Simple drafts stored their custom rules in the active fields.
    // Keep those edits once, then activate the actual Simple preset.
    if (draft.flavor === "simple" && draft.savedRules === undefined) {
      backups.project = {
        stages: draft.stages,
        issuanceBase: draft.issuanceBase,
        afterMode: draft.afterMode,
        approvalDeadline: draft.approvalDeadline,
        approvalCustom: draft.approvalCustom,
        approvalPerChain: draft.approvalPerChain,
      };
    }
    setSavedRules(backups);
    applyRules(draft.flavor === "simple" ? defaultFlavorRules("simple") : draft);
    setStoreCurrency(draft.storeCurrency);
    setStoreConfig(draft.storeConfig);
    setStoreCategories(draft.storeCategories);
    setItems(
      draft.items.map((item) => ({
        ...item,
        mediaFile: null,
        mediaPreview: null,
      })),
    );
    setStep(0);
  }, [applyRules]);

  const [importError, setImportError] = useState<string | null>(null);
  const importDraftFile = async (file: File | null) => {
    if (!file) return;
    setImportError(null);
    try {
      // The file mapper loads only when a file is used.
      const { readJbDraftFile } = await import("@/lib/jb-draft");
      applyDraft(readJbDraftFile(await file.text()));
    } catch (e) {
      setImportError(e instanceof Error ? e.message : "Import failed.");
    }
  };

  const exportDraft = async () => {
    setImportError(null);
    if (
      (logoFile && !logoUri) ||
      (coverFile && !coverUri) ||
      items.some((item) => item.mediaFile && !item.mediaUri)
    ) {
      setImportError("An image is still uploading. Export once it finishes.");
      return;
    }
    let text: string;
    try {
      text = (await import("@/lib/jb-draft")).writeJbDraftFile(buildDraft());
    } catch (e) {
      setImportError(e instanceof Error ? e.message : "Export failed.");
      return;
    }
    const blob = new Blob([text], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = draftFileName(name);
    a.click();
    URL.revokeObjectURL(url);
  };

  // Hydrate a saved draft once on mount, then persist (debounced) so a
  // refresh never loses work. Files don't persist.
  const hydratedRef = useRef(false);
  useEffect(() => {
    if (hydratedRef.current) return;
    hydratedRef.current = true;
    let draftFlavor: CreateDraft["flavor"] | null = null;
    try {
      const saved = localStorage.getItem(DRAFT_KEY);
      if (saved) {
        const draft = parseDraft(saved);
        applyDraft(draft);
        draftFlavor = draft.flavor;
      }
    } catch {
      // Corrupt draft — start fresh.
    }
    // An interrupted multichain launch takes over: restore its progress,
    // lock the form (busy), and resume from the first un-launched chain
    // with the SAME salt when the user presses the launch button again.
    const session = loadLaunchSession();
    if (!session) return;
    restoredSessionRef.current = session;
    resumedRef.current = true;
    setEnvironment(environmentForChainIds(session.chains));
    setSelected(session.chains);
    statusesRef.current = session.statuses;
    setStatuses(session.statuses);
    setStep(wizardStepsOf(draftFlavor ?? "simple").indexOf("Launch"));
    if (remainingLaunchChains(session).length === 0) {
      void withLaunchLock(() => completeLaunchSession(session.salt));
      restoredSessionRef.current = null;
      resumedRef.current = false;
      setPhase("done");
    } else {
      setPhase("failed");
      setConfirmOpen(true);
      // A chain restored from `signing` has no transaction hash, but a mobile or
      // WalletConnect wallet may have broadcast AFTER the reload — resuming would re-send
      // and mint a DUPLICATE project there. Nothing on-chain can rule that out from here,
      // so name the chains and tell the user to check before retrying.
      const unverified = Object.entries(session.statuses)
        .filter(([, status]) => status.unverifiedSend)
        .map(([chainId]) => chainName(Number(chainId)));
      setLaunchError(
        session.transport === "relayr"
          ? null
          : unverified.length > 0
            ? `This launch was interrupted while your wallet was signing on ${unverified.join(", ")}. Check your wallet's recent activity there BEFORE pressing Try again — if a launch went through, resuming would create a second project. Chains that already launched are kept.`
            : "This launch was interrupted before every chain finished. Press Try again to resume — chains that already launched are kept, and the rest continue as the same project.",
      );
    }
  }, [applyDraft]);
  useEffect(() => {
    if (!hydratedRef.current || busy) return;
    const t = setTimeout(() => {
      try {
        const draft = buildDraft();
        warnOnDraftDrift(draft);
        localStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
      } catch {
        // Storage full/unavailable — drafts just won't persist.
      }
    }, 500);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    flavor,
    savedRules,
    name,
    ticker,
    tagline,
    description,
    payNotice,
    tags,
    links,
    owner,
    ownerPerChain,
    authorityMode,
    authoritySigners,
    authorityThreshold,
    approvalCustom,
    approvalPerChain,
    accepts,
    customOn,
    customAddress,
    issuanceBase,
    bridge,
    selected,
    stages,
    afterMode,
    approvalDeadline,
    storeCurrency,
    storeConfig,
    storeCategories,
    items,
    busy,
  ]);

  // ---- Summaries (shown on collapsed subsections / review) ----
  const linkCount = Object.values(links).filter((v) => v.trim()).length;
  const linksSummary = linkCount > 0 ? `${linkCount} added` : "None";

  // What abandoning a failed run leaves behind, per chain: projects that
  // provably launched are kept, and a chain whose send could not be verified
  // (uncertain receipt, or interrupted mid-signature) may have launched too.
  const launchedChainNames = selected
    .filter((id) => statuses[id]?.phase === "done")
    .map((id) => chainName(id));
  const maybeLaunchedChainNames = selected
    .filter((id) => {
      if (statuses[id]?.phase === "done") return false;
      return (
        statuses[id]?.phase === "uncertain" ||
        restoredSessionRef.current?.statuses[id]?.unverifiedSend === true
      );
    })
    .map((id) => chainName(id));

  // ---- Confirm dialog: review rows, per-chain launch progress, and the run's
  // progress. Rendered on the success view too so Done reveals it. ----
  const resolvedAuthoritySafe = Object.values(pinnedRef.current?.plans ?? restoredSessionRef.current?.plans ?? {})
    .flatMap(plan => plan.multisigs ?? [])[0];
  const ownerValue = resolvedAuthoritySafe || createsAuthoritySafe ? (
    <span className="inline-flex min-w-0 flex-col items-start gap-1">
      <span>{resolvedAuthoritySafe?.threshold ?? authorityThreshold} of {resolvedAuthoritySafe?.owners.length ?? authoritySigners.length} Safe</span>
      {resolvedAuthoritySafe ? <AddressLabel address={resolvedAuthoritySafe.address} /> : null}
    </span>
  ) : !authorityEnabled ? (
    flavor === "revnet" ? "No operator" : "No owner"
  ) : ownerOverrides.length > 0 ? (
    "Set per chain"
  ) : resolvedAddress(owner.trim()) ? (
    <AddressLabel address={resolvedAddress(owner.trim())!} />
  ) : owner.trim() ? (
    owner.trim()
  ) : address ? (
    <AddressLabel address={address} />
  ) : (
    "Wallet connected at launch"
  );
  const scheduleDescription = Object.values(pinnedRef.current?.plans ?? restoredSessionRef.current?.plans ?? {})
    .map(launchScheduleDescription).find(Boolean);
  // Both reviews read the draft the launch encodes; Simple reads its encoded preset.
  const review = { hasOwner: authorityEnabled, chainIds: selected, fundsUnit };
  const reviewStages = isSimpleProject ? [newSimpleProjectDraftStage()] : stages;
  const authorityRows: TxConfirmRow[] = [
    { label: "Project", value: name.trim() || "Name needed" },
    {
      label: flavor === "revnet" ? "Revnet operator" : "Project owner",
      value: ownerValue,
    },
    {
      label: "Can move funds",
      value: launchFundsFact(reviewStages, rulesFlavor, authorityEnabled, multiToken, storeConfig.itemsRedeem && itemsCashOut),
    },
    {
      label: "Can change rules",
      // Only the owner can queue rulesets (JBController queueRulesetsOf), and a revnet has none.
      value: flavor === "revnet"
        ? "Nobody. Stages are fixed at launch."
        : !authorityEnabled
          ? "Nobody. The rules can't change."
          : !isSimpleProject && !deadlineApplies
            ? "Nobody. These rules last forever."
            : isSimpleProject || approvalDeadline === "none"
              ? "The project owner, taking effect at once"
              : approvalDeadline === "custom"
                ? "The project owner, through a custom approval contract"
                : `The project owner, with a ${DEADLINE_LABELS[approvalDeadline]} deadline`,
    },
  ];
  const stageRows: TxConfirmRow[] = reviewStages.map((stage, i) => ({
    label: isSimpleProject ? "Rules" : `${flavor === "revnet" ? "Stage" : "Ruleset"} #${i + 1}`,
    value: (
      <ul className="list-disc space-y-0.5 pl-5">
        {stageSummaryParts(stage, i, unitLabel, rulesFlavor, multiToken, review).map((part) => (
          <li key={part}>{part}</li>
        ))}
      </ul>
    ),
  }));
  // What each chain encodes, from the compiled plans: the ones this launch froze, else the
  // ones pressing Launch would build from the form as it stands, chain overrides resolved.
  const frozenPlans = pinnedRef.current?.plans ?? restoredSessionRef.current?.plans;
  /** The plans and their review as the launch stands. Throws while the settings cannot be compiled. */
  const compileLaunch = (review: Pick<typeof import("@/lib/launch-review"), "launchReview">) => {
    const launchItems = frozenPlans ? [] : items.filter((item) => itemOk(item, selected));
    const plans = frozenPlans ??
      buildPlans(toStore(launchItems.map((item) => toStoreItem(item, zeroHash))), address ?? zeroAddress);
    const chains = restoredSessionRef.current?.chains ?? selected;
    const pendingSafe = !frozenPlans && createsAuthoritySafe && !resolvedAuthoritySafe
      ? { threshold: authorityThreshold, signers: authoritySigners }
      : undefined;
    const sections = review.launchReview(plans, chains, {
      // Only fresh plans derive names from the draft. Saved tiers carry their pinned metadata digest.
      items: !frozenPlans ? launchItems.map((item) => item.name.trim()) : undefined,
      customSymbol: frozenPlans ? undefined : customMeta?.symbol,
      ownerPending: pendingSafe
        ? `a new ${authorityThreshold} of ${authoritySigners.length} Safe this launch creates, signers ${authoritySigners.join(", ")}`
        : undefined,
    });
    return { sections };
  };
  const compiled = ((): ReturnType<typeof compileLaunch> | { error: string } | null => {
    if (!confirmOpen || !reviewFormatter.data) return null;
    try {
      return compileLaunch(reviewFormatter.data);
    } catch (error) {
      return { error: friendlyError(error) };
    }
  })();
  // Only a launch restored from a saved session: one started here saves its session too, from this form.
  const restoredPlans = resumedRef.current ? restoredSessionRef.current?.plans : undefined;
  const launchRows: TxConfirmRow[] = restoredPlans ? [
    { label: "Project", value: Object.values(restoredPlans)[0]?.projectName },
    // A resumed launch runs its saved terms, which the form behind this dialog may no longer match.
    ...(compiled && "sections" in compiled ? compiled.sections.map((section) => ({
      label: compiled.sections.length === 1 && section.chainIds.length > 1
        ? "Same on every chain"
        : `On ${section.chainIds.map((id) => chainName(id)).join(", ")}`,
      value: <LaunchTerms section={section} />,
    })) : []),
  ] : [
    ...(scheduleDescription ? [{ label: "Schedule", value: scheduleDescription }] : []),
    // The launch step lists the terms. This dialog follows the launch's progress.
    ...authorityRows.slice(0, 1),
    ...(resolvedAuthoritySafe || createsAuthoritySafe ? [{
      label: "Multisig signers",
      value: <span className="flex min-w-0 flex-col gap-1 font-mono text-xs">
        {(resolvedAuthoritySafe?.owners ?? authoritySigners).map((signer, index) => (
          <span className="break-all" key={index}>{signer || "Address needed"}</span>
        ))}
      </span>,
    }] : []),
    {
      label: "Chains",
      value: `${selected.map((id) => chainName(id)).join(", ")}${
        selected.length > 1 && !linkChains ? " (not linked)" : ""
      }`,
    },
    ...(stickySplits.length > 0
      ? [
          {
            label: "Sticky",
            value: (
              <span className="flex min-w-0 flex-col gap-1">
                {stickySplits.map(({ row, label }) => (
                  <span key={row.id}>
                    {label}:{" "}
                    {resolvedAddress(row.beneficiary) && !stickyGroupDraftError(row) ? (
                      <StickyRecipient
                        split={{
                          projectId: stickyDraftGroupId(row),
                          beneficiary: resolvedAddress(row.beneficiary)!,
                        }}
                        chainId={selected[0] as JBChainId}
                      />
                    ) : (
                      "Sticky token needed"
                    )}
                  </span>
                ))}
              </span>
            ),
          },
        ]
      : []),
    {
      label: selected.length > 1 ? "Creation fees" : "Creation fee",
      value: creationFeeSummary,
      strong: true,
    },
  ];
  const activeLaunchSession = loadLaunchSession() ?? restoredSessionRef.current;
  const journal = activeLaunchSession?.relayr;
  const relayrFundingStarted = journal && relayrLaunchInFlight(journal.phase);
  const waitingForLaunch = journal?.phase === "submitted" || journal?.phase === "executing";
  const showSignatures = usesRelayr && !relayrFundingStarted &&
    selected.every(id => !statuses[id] || ["pending", "signing"].includes(statuses[id].phase));
  const launchSteps = selected.map((chainId): TxStep => {
    const s = statuses[chainId];
    if (waitingForLaunch && (!s || s.phase === "pending" || s.phase === "signing")) {
      return {
        key: String(chainId),
        title: `Launch on ${chainName(chainId)}`,
        state: "pending",
        status: journal.phase === "submitted" ? "Awaiting payment confirmation" : "Awaiting launch",
      };
    }
    if (usesRelayr && (!s || s.phase === "pending" || s.phase === "signing")) {
      const signed = journal?.signed?.some(request => request?.chainId === chainId);
      return {
        key: String(chainId),
        title: `Authorize launch on ${chainName(chainId)}`,
        state: signed ? "complete" : s?.phase === "signing" ? "active" : "pending",
        status: signed ? "Signed" : undefined,
      };
    }
    const detail =
      !s || s.phase === "pending"
        ? undefined
        : s.phase === "signing"
          ? usesRelayr
            ? "Sign this chain's launch request…"
            : "Confirm in your wallet…"
          : s.phase === "confirming"
            ? s.safeProposalHash
              ? `Safe proposal ${s.safeProposalHash} — co-sign and execute it in your Safe`
              : RECEIPT_PENDING_LINE
            : s.phase === "uncertain"
              ? "Submitted; confirmation is unavailable. Do not submit again."
              : s.phase === "done"
                ? `Launched — Project #${s.projectId}`
                : "Failed";
    return {
      key: String(chainId),
      title: `Launch on ${chainName(chainId)}`,
      state: usesRelayr && s ? (
        s.phase === "done" ? "complete" : s.phase === "failed" ? "failed" : "active"
      ) : undefined,
      detail,
    };
  });
  const launchNext = selected.findIndex(
    (id) => statuses[id]?.phase !== "done",
  );
  const launchActiveIndex =
    phase === "form" || phase === "pinning"
      ? -1
      : launchNext === -1
        ? selected.length
        : launchNext;
  const stalledChain = selected
    .map((id) => statuses[id])
    .find((s) => s?.phase === "failed" || s?.phase === "uncertain");
  // While a Safe proposal is pending, `txHash` holds the safeTxHash — not a
  // transaction hash — so the explorer link waits for the executing hash.
  const launchTxLinks = selected.flatMap((id) => {
    const s = statuses[id];
    const url =
      s?.txHash && !s.safeProposalHash ? explorerTxUrl(id, s.txHash) : null;
    return url ? [{ chainId: id, txHash: s!.txHash!, url }] : [];
  });
  const launchLocked = phase === "pinning" || phase === "launching";
  const launchExecutableUntil = activeLaunchSession ? relayrLaunchExecutableUntil(activeLaunchSession) : null;
  const mayAbandonLaunch = !activeLaunchSession || (usesRelayr
    ? canAbandonRelayrLaunch(activeLaunchSession)
    : canAbandonDirectLaunch(activeLaunchSession));
  const recoveryAction = usesRelayr
    ? journal?.abandonable ? "Try again" : journal?.published ? "Check again" : "Resume"
    : stalledChain?.phase === "uncertain" ? "Check again" : "Try again";
  const launchCancellation = (
    <>
      {phase === "failed" && !mayAbandonLaunch ? (
        <div className="space-y-2 text-sm text-smoke-700">
          <p>
            {usesRelayr
              ? "Check this saved launch before starting over. If a signed request already went through, starting over could create a duplicate project."
              : "This launch has a wallet request that may still execute. Recover the saved launch to continue; starting over could create duplicate projects."}
          </p>
          {usesRelayr && launchExecutableUntil ? (
            <p>
              Signature deadline: {formatDateTime(launchExecutableUntil)}. Choose Check again to see
              what happened on each chain. The app checks for a payment and any launches before
              offering to start over.
            </p>
          ) : null}
          <details>
            <summary className="cursor-pointer font-medium underline underline-offset-2">Edit anyway</summary>
            <div className="mt-2 space-y-2 rounded-lg border border-smoke-200 bg-white px-3 py-2 leading-relaxed">
              <p>
                The launch you already signed can still go through. If you edit and launch again, you
                could end up with two projects. Any relay payment already made is not refunded.
              </p>
              <label className="flex items-start gap-2">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={editAnywayAccepted}
                  onChange={(event) => setEditAnywayAccepted(event.target.checked)}
                />
                <span>I understand this may create duplicate projects.</span>
              </label>
              <button
                type="button"
                disabled={!editAnywayAccepted}
                onClick={() => void abandonLaunch(true)}
                className="font-medium text-crush-600 underline underline-offset-2 disabled:text-smoke-400 disabled:no-underline"
              >
                Discard this launch and edit
              </button>
            </div>
          </details>
        </div>
      ) : null}
      {phase === "failed" && mayAbandonLaunch ? (
        <div className="rounded-lg border border-smoke-200 bg-white px-3 py-2 text-sm leading-relaxed text-smoke-700">
          {usesRelayr && activeLaunchSession?.relayr?.published ? (
            <p>
              The remaining launch authorizations can no longer execute.
              Any relay payment already made is not refunded by cancelling this deployment.
            </p>
          ) : null}
          <p>
            {launchedChainNames.length > 0
              ? `Cancelling stops this run. The ${
                  launchedChainNames.length === 1 ? "project" : "projects"
                } already launched on ${launchedChainNames.join(", ")} ${
                  launchedChainNames.length === 1 ? "is" : "are"
                } kept, but a new launch afterwards creates a SEPARATE project — it will not be linked to ${
                  launchedChainNames.length === 1 ? "it" : "them"
                }.${
                  maybeLaunchedChainNames.length > 0
                    ? ` A launch on ${maybeLaunchedChainNames.join(", ")} may also still confirm — if it does, launching again would create a duplicate project there.`
                    : ""
                }`
              : maybeLaunchedChainNames.length > 0
                ? `Cancelling stops this run, but a launch on ${maybeLaunchedChainNames.join(", ")} may still confirm. Check your wallet's recent activity there first — if a launch went through, launching again would create a duplicate project.`
                : "Cancel this deployment to edit the fields and start over. Your draft will be kept."}
          </p>
          <button
            type="button"
            onClick={() => void abandonLaunch()}
            className="mt-1 font-medium underline underline-offset-2"
          >
            Cancel deployment
          </button>
        </div>
      ) : null}
    </>
  );
  const launchDialog = confirmOpen ? (
    <TxProgress
      open
      title={phase === "done" ? `${name.trim()} is live` : restoredPlans || phase === "failed" ? "Confirm launch" : "Launch"}
      rows={launchRows}
      steps={launchSteps}
      stepsIntro={
        usesRelayr
          ? showSignatures
            ? journal?.signed?.length
              ? "Your signed requests are saved. The projects launch after payment is confirmed."
              : RELAYR_SIGNING_INTRO
            : "Launch progress on each chain."
          : undefined
      }
      activeIndex={launchActiveIndex}
      status={reviewFormatter.isLoading ? "Loading launch review…" : phase === "pinning" ? "Saving your project details…" : waitingForLaunch ? (
        <RelayrPaymentProgress receiptConfirmed={journal.phase === "executing"} paymentStatus={journal.phase === "executing" ? "confirmed" : "submitted"}
          paymentChainId={journal.paymentChainId ?? null} paymentHash={journal.paymentHash ?? null} stopped={!launchLocked} />
      ) : relayrProgress}
      error={reviewFormatter.isError ? "The launch review could not be loaded." : launchError ?? stalledChain?.error ?? (compiled && "error" in compiled ? `These settings can't be launched yet: ${compiled.error}` : null)}
      receiptPending={phase === "launching" && directReceiptPending}
      busy={launchLocked}
      cancelLabel={phase === "failed" ? "Close" : undefined}
      awaitsReview={!restoredPlans && (phase === "pinning" || phase === "launching")}
      complete={phase === "done"}
      onClose={() => {
        if (launchLocked) return;
        setConfirmOpen(false);
        if (phase === "form") setLaunchError(null);
      }}
      start={phase === "form" && !launchRecovery && compiled && "sections" in compiled ? () => void launch() : undefined}
      next={reviewFormatter.isError
        ? { label: "Reload review", onClick: () => void reviewFormatter.refetch() }
        : phase === "failed" && reviewFormatter.data
          ? { label: recoveryAction, onClick: () => retry() }
          : null}
    >
      {launchRecovery ? (
        <SavedAttemptRecovery key={launchRecovery.chainId} attempt={launchRecovery.attempt} checkNext="Launch again" onRetired={onLaunchRetired} onFollow={onLaunchFollow} />
      ) : null}
      {usesRelayr && phase !== "done" && journal?.phase === "payment-signing" && activeLaunchSession?.relayr?.paymentChainId ? (
        <p className="text-sm text-smoke-700">
          Checking the saved payment on {chainName(activeLaunchSession.relayr.paymentChainId)}.
        </p>
      ) : null}
      {launchTxLinks.length > 0 ? (
        <ul className="space-y-1">
          {launchTxLinks.map(({ chainId, txHash, url }) => (
            <li key={chainId}>
              <a
                href={url}
                target="_blank"
                rel="noreferrer"
                className="block truncate font-mono text-[10px] text-bluebs-600 underline"
              >
                View {txHash} on {chainName(chainId)}
              </a>
            </li>
          ))}
        </ul>
      ) : null}
      {launchCancellation}
    </TxProgress>
  ) : null;

  // ---- Success view ----
  if (phase === "done") {
    return (
      <div className="relative mx-auto max-w-2xl px-4 py-14 sm:px-6 sm:py-20">
        {launchDialog}
        <div className="card p-8 text-center sm:p-10">
          <div className="relative mx-auto w-fit" aria-hidden>
            <Image
              src={congratsIllustration}
              alt=""
              sizes="(min-width: 640px) 160px, 144px"
              className="h-36 w-36 object-contain sm:h-40 sm:w-40"
            />
            <span className="absolute bottom-1 right-1 flex h-10 w-10 items-center justify-center rounded-full border-2 border-white bg-melon-400 shadow-sm">
              <CheckIcon className="h-5 w-5 text-ink" />
            </span>
          </div>
          <h1 className="mt-5 font-agrandir text-3xl font-medium sm:text-4xl">
            {name.trim()} is live!
          </h1>
          <p className="mt-2 text-sm text-smoke-700">
            Your project page is being indexed — it usually takes about a minute
            to show up everywhere.
          </p>

          <ul className="mt-8 space-y-3 text-left">
            {selected.map((chainId) => {
              const s = statuses[chainId];
              if (!s?.projectId) return null;
              const urn = toUrn(chainId, s.projectId);
              return (
                <li
                  key={chainId}
                  className="flex items-center justify-between gap-3 rounded-xl border border-smoke-200 bg-bone px-4 py-3.5"
                >
                  <div className="min-w-0">
                    <p className="flex items-center gap-1.5 font-medium text-ink">
                      <span>Project #{s.projectId} on</span>
                      <ChainIcon chainId={chainId} size={16} />
                      {chainName(chainId)}
                    </p>
                    <p className="text-xs text-smoke-700">
                      {s.indexed ? "Indexed and ready" : "Indexing…"}
                    </p>
                  </div>
                  {s.indexed ? (
                    <ProjectLink
                      href={`/${urn}`}
                      projectHint={{ name: name.trim(), logoUri: null }}
                      className="btn-primary min-h-[40px] shrink-0 px-5 text-xs"
                    >
                      View project
                    </ProjectLink>
                  ) : (
                    <span className="inline-flex min-h-[40px] shrink-0 items-center gap-2 rounded-full border border-smoke-300 px-5 text-sm text-smoke-700">
                      <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-smoke-300 border-t-smoke-700" />
                      {urn}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      </div>
    );
  }

  // ---- Form + progress checklist ----
  return (
    <div
      className="mx-auto max-w-3xl px-4 py-10 sm:px-6 sm:py-14"
      data-create-ready={mounted ? "true" : "false"}
    >
      <div className="relative sm:pr-52">
        <h1 className="font-agrandir-wide text-4xl font-bold leading-tight sm:whitespace-nowrap sm:text-5xl">
          Start a project
        </h1>
        <p className="mt-3 max-w-xl text-base leading-relaxed text-smoke-700 sm:text-lg">
          Give it a name, answer a few questions, and launch.
        </p>
        <Image
          src={createIllustration}
          alt=""
          aria-hidden
          priority
          sizes="192px"
          className="pointer-events-none absolute right-0 top-1/2 hidden h-40 w-48 -translate-y-1/2 select-none object-contain sm:block"
        />
      </div>

      {/* Draft import/export — utilities belong to the wizard they operate on. */}
      <div className="mt-8 flex flex-wrap items-center gap-2">
        <label className="inline-flex min-h-[28px] cursor-pointer items-center gap-1 rounded-full border border-smoke-200 px-3 text-[11px] font-medium text-smoke-500 transition-colors hover:border-smoke-400 hover:text-ink">
          <span aria-hidden>↑</span> Import .jb
          <input
            type="file"
            accept=".jb,application/json"
            disabled={busy}
            className="sr-only"
            onChange={(e) => {
              void importDraftFile(e.target.files?.[0] ?? null);
              e.target.value = "";
            }}
          />
        </label>
        <button
          onClick={() => void exportDraft()}
          disabled={busy}
          className="inline-flex min-h-[28px] items-center gap-1 rounded-full border border-smoke-200 px-3 text-[11px] font-medium text-smoke-500 transition-colors hover:border-smoke-400 hover:text-ink disabled:opacity-60"
        >
          <span aria-hidden>↓</span> Export
        </button>
        <span className="text-[11px] text-smoke-500">
          Your draft saves as you go.
        </span>
        {importError ? (
          <span className="text-[11px] text-red-700">{importError}</span>
        ) : null}
      </div>

      {/* Horizontal stepper */}
      <nav
        aria-label="Create steps"
        className="mt-4 flex min-w-0 items-start gap-1.5 sm:items-center"
      >
        {wizardSteps.map((label, i) => (
          <Fragment key={label}>
            {i > 0 ? (
              <span
                aria-hidden
                className={`mt-[13px] h-0.5 min-w-2 flex-1 rounded-full sm:mt-0 sm:min-w-3 ${
                  completedSteps[i - 1] ? "bg-melon-400" : "bg-smoke-300"
                }`}
              />
            ) : null}
            <button
              onClick={() => !busy && goToStep(i)}
              disabled={busy}
              aria-label={label}
              aria-current={step === i ? "step" : undefined}
              className="flex min-w-0 shrink-0 flex-col items-center gap-1.5 disabled:opacity-60 sm:flex-row sm:gap-2"
            >
              <span
                className={`flex h-7 w-7 items-center justify-center rounded-full font-agrandir text-xs font-medium sm:h-8 sm:w-8 sm:text-sm ${
                  step === i
                    ? STEP_TILES[i]
                    : completedSteps[i]
                      ? "bg-melon-400 text-ink"
                      : "border-2 border-smoke-300 bg-white text-smoke-500"
                }`}
              >
                {completedSteps[i] ? <CheckIcon className="h-3.5 w-3.5" /> : i + 1}
              </span>
              <span
                className={`whitespace-nowrap text-[10px] font-medium leading-tight sm:text-sm ${
                  step === i ? "text-ink" : "text-smoke-500"
                }`}
              >
                {label}
              </span>
            </button>
          </Fragment>
        ))}
      </nav>

      {/* 0 — Flavor: what kind of thing is this? */}
      <section className={step === 0 ? STEP_CARD : "hidden"}>
        <div className="flex items-center gap-3">
          <h2 className="font-agrandir text-xl font-medium">
            What are you launching?
          </h2>
        </div>

        <div className="mt-5">
          <span className="field-label">Flavor</span>
          <select
            aria-label="Project flavor"
            value={flavor}
            onChange={(e) => selectFlavor(e.target.value as CreateDraft["flavor"])}
            disabled={busy}
            className="input-well select-caret mt-2 min-h-[44px] w-full max-w-xs px-3.5 pr-9 text-sm disabled:opacity-60"
          >
            <option value="simple">Simple project</option>
            <option value="project">Custom project</option>
            <option value="revnet">Revnet</option>
          </select>
          <p className="mt-2 text-xs leading-relaxed text-smoke-700">
            {flavor === "simple"
              ? "Start taking in funds, change rules when you want."
              : flavor === "revnet"
                ? "Tokens backed by a balance sheet with no admin."
                : "Specify exactly what rules you want and how rules can evolve."}
          </p>
        </div>

        <div className="mt-6">
          <span className="field-label">Chains</span>
          <p className="mt-1 text-xs leading-relaxed text-smoke-700">
            Your {flavor === "revnet" ? "revnet" : "project"} lives on every
            chain you pick
            {selected.length > 1 ? (
              <>
                ,{" "}
                <button
                  onClick={() => !busy && setBridgeOpen((o) => !o)}
                  disabled={busy}
                  aria-expanded={linkingOpen}
                  className="font-medium text-ink underline underline-offset-2 hover:text-smoke-700 disabled:opacity-60"
                >
                  {linkChains ? "linked" : "unlinked"}
                </button>{" "}
                {linkChains
                  ? `so your token${
                      customOn ? "" : " and balance"
                    } can move between them`
                  : "so each chain launches its own project and nothing moves between them"}
              </>
            ) : null}
            . The {flavor === "revnet" ? "revnet operator" : "project owner"}{" "}
            can add more chains later.
          </p>
          <label className="mt-2.5 block w-fit">
            <span className="sr-only">Deployment environment</span>
            <select
              aria-label="Deployment environment"
              value={environment}
              onChange={(e) =>
                selectEnvironment(e.target.value as ChainEnvironment)
              }
              disabled={busy}
              className="input-well select-caret min-h-9 !w-auto py-1.5 pl-3 pr-8 text-xs disabled:opacity-60"
            >
              <option value="production">For real</option>
              <option value="testnet">Testing</option>
            </select>
          </label>
          <MultiChainSelect
            options={availableChains.map((chain) => chain.id)}
            values={selected}
            onToggle={toggleChain}
            disabled={busy}
            className="mt-2.5"
          />
          {selected.length === 0 ? (
            <p className="mt-3 text-sm text-red-700">
              Pick at least one chain.
            </p>
          ) : null}
          {selected.length > 1 ? (
            <div>
              {linkingOpen ? (
                <div className="mt-3">
                  <CheckRow
                    checked={linkChains}
                    onToggle={() => !busy && setLinkChains((on) => !on)}
                    disabled={busy}
                    title="Link these chains"
                    blurb="Deploys suckers so the token and balance bridge between every selected chain. Unlinked, each chain gets a separate project that only shares this configuration."
                  />
                  {linkChains ? (
                    <div className="mt-3">
                      <div className="flex items-center gap-3">
                        <span className="whitespace-nowrap text-sm text-smoke-700">
                          Connect chains via
                        </span>
                        <select
                          value={bridge}
                          onChange={(e) =>
                            !busy &&
                            setBridge(e.target.value as LaunchPlan["bridge"])
                          }
                          disabled={busy}
                          aria-label="Bridge infrastructure"
                          className="select-caret input-well min-h-[44px] !w-auto pl-3.5 pr-8 text-sm disabled:opacity-60"
                        >
                          <option value="ccip">CCIP</option>
                          <option value="native">Native bridges</option>
                          <option value="both">Native and CCIP</option>
                        </select>
                      </div>
                      {bridge !== "ccip" ? (
                        <p className="mt-1.5 text-xs leading-relaxed text-smoke-700">
                          {bridge === "native"
                            ? "Ethereum’s own rollup bridges — strongest guarantees. Ethereum + one L2 only, ETH only, and moves back to Ethereum take ~7 days."
                            : "Both bridges on every pair of chains — whatever the native bridges can’t carry rides CCIP."}
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              ) : null}
              {!bridgeOk ? (
                <p className="mt-1.5 text-sm text-red-700">
                  Native bridges only connect Ethereum with one L2 and only
                  carry ETH — pick exactly Ethereum plus one L2 with ETH
                  accounting, or choose CCIP or Native and CCIP.
                </p>
              ) : null}
            </div>
          ) : null}
        </div>

        <div className="mt-6">
          <span className="field-label">Accounting</span>
          <p className="mt-1 text-xs leading-relaxed text-smoke-700">
            The token(s) that make up your{" "}
            {flavor === "revnet" ? "revnet" : "project"}&apos;s balance.{" "}
            Accounting tokens cannot be removed later.
          </p>
          <div className="mt-2.5 grid gap-1 sm:grid-cols-3">
            {(
              [
                ["eth", "ETH"],
                ["usdc", "USDC"],
              ] as const
            ).map(([value, label]) => {
              const active = !customOn && accepts.includes(value);
              return (
                <CheckRow
                  key={value}
                  checked={active}
                  onToggle={() => {
                    if (busy) return;
                    setCustomOn(false);
                    setAccepts((prev) =>
                      prev.includes(value)
                        ? prev.length > 1
                          ? prev.filter((v) => v !== value)
                          : prev
                        : [...prev, value],
                    );
                  }}
                  disabled={busy}
                  title={label}
                  blurb={
                    value === "eth" ? "Native currency" : "Stable accounting"
                  }
                />
              );
            })}
            <CheckRow
              checked={customOn}
              onToggle={() => !busy && setCustomOn((on) => !on)}
              disabled={busy}
              title="Custom token"
              blurb="Any ERC-20"
            />
          </div>
          {customOn ? (
            <div className="mt-3">
              <AddressField
                value={customAddress}
                onChange={setCustomAddress}
                disabled={busy}
                placeholder="0x… (ERC-20 token address)"
                ariaLabel="Custom accounting token"
              />
              {customMeta ? (
                <p className="mt-1.5 text-xs text-smoke-700">
                  {customMeta.symbol} | {customMeta.decimals} decimals |
                  verified on {selected.map((id) => chainName(id)).join(", ")}
                </p>
              ) : customChainError ? (
                <p className="mt-1.5 text-xs text-red-700">
                  {customChainError}
                </p>
              ) : resolvedAddress(customAddress) ? (
                <p className="mt-1.5 text-xs text-smoke-500">
                  Checking the token on every selected chain…
                </p>
              ) : null}
              <p className="mt-2 text-xs leading-relaxed text-smoke-700">
                Must be deployed at the same address on every selected chain.
                Token rates, payouts, and shop prices use this token as their unit.
                The project owner can add a price source later to use ETH or USD.
              </p>
            </div>
          ) : feedBlock ? (
            <div className="mt-3 text-xs leading-relaxed text-red-700">
              <p>{feedBlock}</p>
              {feedCheck?.status === "unavailable" ? (
                <button
                  type="button"
                  onClick={() => setFeedRetry((n) => n + 1)}
                  className="mt-1 font-medium underline underline-offset-2"
                >
                  Try again
                </button>
              ) : null}
            </div>
          ) : feedCheck === null && selected.length > 0 ? (
            <p className="mt-3 text-xs text-smoke-500">
              Checking price feeds on every selected chain…
            </p>
          ) : null}
          {flavor === "revnet" ? null : (
            <div className="mt-6 border-t border-smoke-200 pt-5">
              <button
                type="button"
                onClick={() => setRoutingOpen((o) => !o)}
                aria-expanded={routingOpen}
                className="text-sm font-medium text-bluebs-600 hover:text-bluebs-700"
              >
                Payment routing {routingOpen ? "▾" : "▸"}
              </button>
              {routingOpen ? (
                <div className="mt-2">
                  <CheckRow
                    checked={allowAnyToken}
                    onToggle={() => !busy && setAllowAnyToken((on) => !on)}
                    disabled={busy}
                    title="Accept any token"
                    blurb="Convert any token paid into your chosen accounting token."
                  />
                </div>
              ) : null}
            </div>
          )}
        </div>

        <div className="mt-6 border-t border-smoke-200 pt-5">
          {isSimpleProject ? null : <CheckRow
            checked={authorityEnabled}
            onToggle={() => !busy && setAuthorityEnabled(!authorityEnabled)}
            disabled={busy}
            title={
              flavor === "revnet"
                ? "Enable limited operator controls"
                : "Allow changes"
            }
            blurb={
              flavor === "revnet" ? (
                <>
                  One address gets exactly these powers over the revnet once
                  it&apos;s live:
                  {/* The whole list, not a summary of it: every line is a permission the
                      contracts actually grant, so a reader can check what they are agreeing
                      to. Spans rather than a `<ul>` — this row is a button, which takes only
                      phrasing content. */}
                  {OPERATOR_POWERS.map(power => (
                    <span key={power} className="mt-1 flex gap-2">
                      <span aria-hidden="true">&bull;</span>
                      <span>{power}</span>
                    </span>
                  ))}
                  <span className="mt-2 block">{OPERATOR_LIMITS}</span>
                </>
              ) : (
                "One address owns the project, and can change its rules and withdraw funds. Off means nobody can, ever."
              )
            }
          />}
          {authorityEnabled ? (
            <div className="mt-4 pl-1">
              <span className="field-label">
                {flavor === "revnet" ? "Revnet operator" : "Project owner"}
              </span>
              <p className="mb-3 mt-2 text-xs leading-relaxed text-smoke-700">
                {authorityMode === "create"
                  ? "Create a multisig so its signers approve decisions together. "
                  : "Use your wallet or an existing multisig. "}
                <button
                  type="button"
                  onClick={() => setAuthorityMode(mode => mode === "create" ? "existing" : "create")}
                  disabled={busy}
                  className="font-medium text-bluebs-600 hover:text-bluebs-700 disabled:opacity-60"
                >
                  {authorityMode === "create"
                    ? flavor === "revnet" ? "Already have an operator in mind?" : "Already have an owner in mind?"
                    : "Create a multisig"}
                </button>
              </p>
              {authorityMode === "create" ? (
                <AuthoritySafeEditor
                  role={flavor === "revnet" ? "operator" : "owner"}
                  owners={authoritySigners}
                  threshold={authorityThreshold}
                  onOwnersChange={setAuthoritySigners}
                  onThresholdChange={setAuthorityThreshold}
                  disabled={busy}
                />
              ) : (
                <>
              <p className="mt-1 text-xs leading-relaxed text-smoke-700">
                Leave empty to use your connected wallet.
              </p>
              <AddressField
                value={owner}
                onChange={setOwner}
                disabled={busy}
                ariaLabel={
                  flavor === "revnet" ? "Revnet operator" : "Project owner"
                }
                className="mt-2"
              />
              <p className="mt-1.5 text-xs text-smoke-700">
                Currently set to{" "}
                <span className="font-medium text-ink">
                  {ownerOverrides.length > 0
                    ? "the per-chain addresses below"
                    : owner.trim()
                      ? owner.trim()
                      : connected && address
                        ? `${address} (connected wallet)`
                        : "the wallet connected at launch"}
                </span>
                .
              </p>
              {selected.length > 1 || ownerOverrides.length > 0 ? (
                <div className="mt-2">
                  <button
                    onClick={() => {
                      // Set overrides stay on screen until this clears them.
                      if (ownerPerChainShown) setOwnerPerChain({});
                      setOwnerPerChainOpen(!ownerPerChainShown);
                    }}
                    disabled={busy}
                    aria-expanded={ownerPerChainShown}
                    className="text-[11px] font-medium text-bluebs-600 hover:text-bluebs-700 disabled:opacity-60"
                  >
                    {ownerPerChainShown
                      ? "Same on every chain"
                      : `Set per chain — if the ${flavor === "revnet" ? "revnet operator" : "project owner"} differs by chain`}
                  </button>
                  {ownerPerChainShown ? (
                    <div className="mt-2 space-y-2">
                      {selected.map((chainId) => (
                        <div key={chainId} className="flex items-start gap-2">
                          <span className="mt-1.5 flex w-9 shrink-0 items-center justify-center">
                            <ChainIcon chainId={chainId} size={28} />
                          </span>
                          <AddressField
                            value={ownerPerChain[chainId] ?? ""}
                            onChange={(v) =>
                              setOwnerPerChain((prev) => ({
                                ...prev,
                                [chainId]: v,
                              }))
                            }
                            disabled={busy}
                            placeholder={owner.trim() || "default"}
                            ariaLabel={`${flavor === "revnet" ? "Revnet operator" : "Project owner"} on ${chainName(chainId)}`}
                            className="flex-1"
                            compact
                          />
                        </div>
                      ))}
                      <p className="text-[11px] leading-relaxed text-smoke-500">
                        Empty fields use the default above.
                      </p>
                    </div>
                  ) : null}
                </div>
              ) : null}
                </>
              )}
            </div>
          ) : (
            <p className="mt-3 pl-1 text-xs leading-relaxed text-smoke-600">
              {flavor === "revnet"
                ? "No operator address will retain these limited controls."
                : "No owner address will retain project-level control."}
            </p>
          )}
        </div>
      </section>

      {/* 1 — Identity + balance + chains */}
      <section className={step === 1 ? STEP_CARD : "hidden"}>
        <div className="flex items-center gap-3">
          <h2 className="font-agrandir text-xl font-medium">
            How should it appear?
          </h2>
        </div>

        <div className="mt-5">
          <SubSection
            label="Basics"
            summary={name.trim() || "—"}
            open={!!openSection.basics}
            onToggle={() => toggleSection("basics")}
          >
            <label className="block">
              <span className="field-label">
                Project name <span className="text-peel-500">*</span>
              </span>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value.slice(0, 100))}
                disabled={busy}
                placeholder="My juicy project"
                className="input-well mt-1.5 min-h-[52px] px-4 text-lg font-medium placeholder:font-normal disabled:opacity-60"
              />
            </label>

            {flavor === "revnet" ? (
              <div className="mt-4">
                <span className="field-label">
                  Token ticker
                  <span className="text-peel-500"> *</span>
                </span>
                <div className="mt-1.5 flex items-center gap-3">
                  <input
                    type="text"
                    value={ticker}
                    onChange={(e) =>
                      setTicker(normalizeProjectTokenSymbol(e.target.value))
                    }
                    disabled={busy}
                    placeholder="TOKEN"
                    className="input-well min-h-[48px] w-40 px-4 text-sm disabled:opacity-60"
                  />
                  <p className="text-xs leading-relaxed text-smoke-700">
                    Names your revnet&apos;s token — supporters hold $
                    {ticker || "TOKEN"}.
                  </p>
                </div>
              </div>
            ) : null}

            <label className="mt-4 block">
              <span className="flex items-baseline justify-between">
                <span className="field-label">Tagline</span>
                <span className="text-xs text-smoke-500">
                  {tagline.length}/100
                </span>
              </span>
              <input
                type="text"
                value={tagline}
                onChange={(e) => setTagline(e.target.value.slice(0, 100))}
                disabled={busy}
                placeholder="One line about your project (optional)"
                className="input-well mt-1.5 min-h-[48px] px-4 text-sm disabled:opacity-60"
              />
            </label>

            <div className="mt-4">
              <label htmlFor="create-description" className="field-label">
                Description
              </label>
              <MarkdownField
                id="create-description"
                value={description}
                onChange={(next) =>
                  setDescription(next.slice(0, MAX_DESCRIPTION_LENGTH))
                }
                onImages={(files, target) => void addDescriptionImages(files, target)}
                disabled={busy}
                placeholder="Tell supporters what you're building and why it matters (optional)"
              />
              <span className="mt-1 block text-xs text-smoke-700">
                {descriptionUploading
                  ? "Uploading image…"
                  : "Markdown supported. Drop or paste images to embed them."}
              </span>
              {descriptionImageError ? (
                <span className="mt-1 block text-xs text-red-700">
                  {descriptionImageError}
                </span>
              ) : null}
            </div>

            <div className="mt-4">
              <span className="field-label">Logo</span>
              <div className="mt-1.5 flex items-center gap-4">
                {logoPreview || ipfsUrl(logoUri) ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={logoPreview ?? ipfsUrl(logoUri)!}
                    alt="Logo preview"
                    className="h-20 w-20 rounded-lg border border-smoke-200 object-cover"
                  />
                ) : (
                  <span className="flex h-20 w-20 items-center justify-center rounded-lg border border-dashed border-smoke-300 text-2xl">
                    🧃
                  </span>
                )}
                <div>
                  <label className="btn-secondary min-h-[40px] cursor-pointer px-4 text-xs">
                    {logoFile || logoUri ? "Change image" : "Upload image"}
                    <input
                      type="file"
                      accept="image/*"
                      disabled={busy}
                      className="sr-only"
                      onChange={(e) =>
                        onLogoChange(e.target.files?.[0] ?? null)
                      }
                    />
                  </label>
                  {logoFile || logoUri ? (
                    <button
                      onClick={() => onLogoChange(null)}
                      disabled={busy}
                      className="ml-3 text-xs font-medium text-smoke-700 underline underline-offset-2 hover:text-ink"
                    >
                      Remove
                    </button>
                  ) : null}
                  <p className="mt-1.5 text-xs text-smoke-700">
                    Square works best. Up to 25 MB. Optional.
                  </p>
                  {logoError ? (
                    <p className="mt-1 text-xs text-red-700">{logoError}</p>
                  ) : null}
                </div>
              </div>
            </div>
          </SubSection>

          <SubSection
            label="Cover image"
            summary={coverFile || coverUri ? "Added" : "None"}
            open={!!openSection.cover}
            onToggle={() => toggleSection("cover")}
          >
            <p className="mb-3 text-xs text-smoke-700">
              Banner across your project page. 2208 × 352 px works best. Optional.
            </p>
            {coverPreview || ipfsUrl(coverUri) ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={coverPreview ?? ipfsUrl(coverUri)!}
                alt="Cover preview"
                className="h-24 w-full rounded-lg border border-smoke-200 object-cover"
              />
            ) : null}
            <div className="mt-2 flex items-center gap-3">
              <label className="btn-secondary min-h-[40px] cursor-pointer px-4 text-xs">
                {coverFile || coverUri ? "Change image" : "Upload image"}
                <input
                  type="file"
                  accept="image/*"
                  disabled={busy}
                  className="sr-only"
                  onChange={(e) => onCoverChange(e.target.files?.[0] ?? null)}
                />
              </label>
              {coverFile || coverUri ? (
                <button
                  onClick={() => onCoverChange(null)}
                  disabled={busy}
                  className="text-xs font-medium text-smoke-700 underline underline-offset-2 hover:text-ink"
                >
                  Remove
                </button>
              ) : null}
            </div>
            {coverError ? (
              <p className="mt-1 text-xs text-red-700">{coverError}</p>
            ) : null}
          </SubSection>

          <SubSection
            label="Links"
            summary={linksSummary}
            open={!!openSection.links}
            onToggle={() => toggleSection("links")}
          >
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {(
                [
                  ["infoUri", "Website", "https://…"],
                  ["twitter", "X handle", "@handle"],
                  ["discord", "Discord", "https://discord.gg/…"],
                  ["telegram", "Telegram", "https://t.me/…"],
                  ["whatsapp", "WhatsApp", "https://wa.me/…"],
                  ["instagram", "Instagram", "@handle"],
                ] as const
              ).map(([key, label, placeholder]) => (
                <label key={key} className="block">
                  <span className="text-xs text-smoke-700">{label}</span>
                  <input
                    type="text"
                    value={links[key]}
                    onChange={(e) => setLink(key, e.target.value)}
                    disabled={busy}
                    placeholder={placeholder}
                    className="input-well mt-1 min-h-[44px] px-3.5 text-sm disabled:opacity-60"
                  />
                </label>
              ))}
            </div>
          </SubSection>

          <SubSection
            label="Tags"
            summary={tags.length > 0 ? tags.join(", ") : "None"}
            open={!!openSection.tags}
            onToggle={() => toggleSection("tags")}
          >
            <p className="text-xs leading-relaxed text-smoke-700">
              Pick up to 3 so supporters can find you.
            </p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {TAG_OPTIONS.map((tag) => {
                const active = tags.includes(tag);
                return (
                  <ChipButton
                    key={tag}
                    active={active}
                    onClick={() =>
                      setTags((prev) =>
                        prev.includes(tag)
                          ? prev.filter((t) => t !== tag)
                          : prev.length < 3
                            ? [...prev, tag]
                            : prev,
                      )
                    }
                    disabled={busy || (!active && tags.length >= 3)}
                  >
                    {tag}
                  </ChipButton>
                );
              })}
            </div>
          </SubSection>

          <SubSection
            label="Payment notice"
            summary={payNotice.trim() ? "Added" : "None"}
            open={!!openSection.notice}
            onToggle={() => toggleSection("notice")}
          >
            <p className="text-xs leading-relaxed text-smoke-700">
              Shown to supporters as they check out — a disclaimer, shipping
              note, or anything they should know before paying.
            </p>
            <textarea
              value={payNotice}
              onChange={(e) => setPayNotice(e.target.value.slice(0, 1000))}
              disabled={busy}
              rows={2}
              placeholder="Optional"
              className="input-well mt-2 resize-y px-4 py-3 text-sm leading-relaxed disabled:opacity-60"
            />
          </SubSection>
        </div>
      </section>

      {/* 2 — Rules: one card per queued ruleset (stage) */}
      <section
        className={
          !isSimpleProject && step === 2 ? STEP_CARD : "hidden"
        }
      >
        <div className="flex items-center gap-3">
          <h2 className="font-agrandir text-xl font-medium">
            How should it work?
          </h2>
        </div>
        <p className="mt-3 text-sm leading-relaxed text-smoke-700">
          {flavor === "revnet"
            ? "Each stage sets the rules for a period of time. Revnet stages are fixed at launch. Token returns still depend on payments and available funds."
            : "Projects are made up of rulesets that can evolve over time."}
        </p>

        <div className="mt-5">
          {stages.map((stage, i) => (
            <div
              key={stage.id}
              id={`stage-${stage.id}`}
              // A fresh stage's id is random, so the server's and the browser's differ until the draft loads.
              suppressHydrationWarning
              className="mt-4 scroll-mt-28 rounded-xl border border-smoke-300 bg-bone first:mt-0 max-sm:-mx-4 max-sm:rounded-none max-sm:border-x-0 max-sm:border-bluebs-600 max-sm:bg-white max-sm:not-first:-mt-px"
            >
              <div className="flex items-center justify-between gap-3 px-4 py-3.5">
                <button
                  onClick={() =>
                    setStages((prev) =>
                      prev.map((s) =>
                        s.id === stage.id
                          ? { ...s, expanded: !s.expanded }
                          : { ...s, expanded: false },
                      ),
                    )
                  }
                  disabled={busy}
                  aria-expanded={stage.expanded}
                  className="min-w-0 flex-1 text-left"
                >
                  <span className="block font-agrandir text-sm font-medium text-ink">
                    {flavor === "revnet" ? "Stage" : "Ruleset"} #{i + 1}
                  </span>
                  <span className="mt-0.5 block text-xs leading-relaxed text-smoke-700">
                    <Piped
                      text={stageSummary(
                        stage,
                        i,
                        unitLabel,
                        rulesFlavor,
                        multiToken,
                      )}
                    />
                  </span>
                </button>
                {i > 0 ? (
                  <button
                    onClick={() =>
                      setStages((prev) => prev.filter((s) => s.id !== stage.id))
                    }
                    disabled={busy}
                    aria-label={`Remove ${flavor === "revnet" ? "stage" : "ruleset"} ${i + 1}`}
                    className="shrink-0 text-xs font-medium text-smoke-700 underline underline-offset-2 hover:text-ink disabled:opacity-60"
                  >
                    Remove
                  </button>
                ) : null}
                <Chevron open={stage.expanded} />
              </div>
              {!isSimpleProject && step === 2 && stage.expanded ? (
                <div className="nested-sections px-4 pb-4 max-sm:pb-0">
                  <StageRulesEditor
                    stage={stage}
                    onChange={(next) => setStage(stage.id, next)}
                    isFirst={i === 0}
                    isLast={i === stages.length - 1}
                    index={i}
                    prevDuration={
                      i > 0 ? stageDurationSeconds(stages[i - 1]) : 0
                    }
                    unitLabel={unitLabel}
                    fundsUnit={fundsUnit}
                    unitChoice={
                      !customOn
                        ? { value: effectiveBase, onChange: setIssuanceBase }
                        : undefined
                    }
                    disabled={busy}
                    chainIds={selected}
                    flavor={rulesFlavor}
                    tokenLabel={tokenLabel}
                    multiToken={multiToken}
                    defaultStartDelay={
                      flavor === "revnet" ? LAUNCH_START_DELAY_SECONDS : projectDefaultStartDelay()
                    }
                    payoutRemainderTo={payoutRemainderTo}
                  />
                </div>
              ) : null}
            </div>
          ))}

          {badStage !== -1 ? (
            <p className="mt-3 text-sm text-red-700">
              Ruleset #{badStage + 1} needs a duration so Ruleset #
              {badStage + 2} knows when to start.
            </p>
          ) : null}

          <div className="mt-4">
            <AddButton
              onClick={() => (flavor === "revnet" ? addStage("revnet") : addStage())}
              disabled={busy}
            >
              {flavor === "revnet" ? "Add a stage" : "Add a ruleset"}
            </AddButton>
          </div>

          {flavor !== "revnet" && afterApplies ? (
            <div className="mt-5 border-t border-smoke-200 pt-4">
              <span className="field-label">
                Afterwards — when Ruleset #{stages.length} ends
              </span>
              <div className="mt-2 flex flex-wrap items-center gap-2.5">
                <select
                  value={afterMode}
                  onChange={(e) => setAfterMode(e.target.value as typeof afterMode)}
                  disabled={busy}
                  className="input-well select-caret min-h-[44px] w-full max-w-xs px-3.5 pr-9 text-sm disabled:opacity-60"
                >
                  <option value="wait">Wait</option>
                  <option value="terminal">Terminate</option>
                  <option value="cycle">Cycle</option>
                </select>
              </div>
              <p className="mt-2 text-xs leading-relaxed text-smoke-700">
                {afterMode === "wait"
                  ? authorityEnabled
                    ? "Payments and issuance pause until the owner queues more rules."
                    : "Payments and issuance stop for good."
                  : afterMode === "terminal"
                    ? "These terms are locked in forever."
                    : "The ruleset repeats each time it ends."}
              </p>
            </div>
          ) : null}

          {chartStages.some((s) => s.weight > 0n || s.inheritsWeight) ? (
            <div className="mt-5 border-t border-smoke-200 pt-4">
              <p className="text-xs leading-relaxed text-smoke-700">
                Preview {tokenLabel === "tokens" ? "token" : tokenLabel}{" "}
                issuance price over time with the above rules:
              </p>
              <div className="mt-3 rounded-xl border border-smoke-200 bg-white p-4 max-sm:-mx-4 max-sm:rounded-none max-sm:border-x-0">
                <IssuanceLadder
                  stages={chartStages}
                  symbol={tokenLabel}
                  baseSymbol={unitLabel}
                  stageLabel={flavor === "revnet" ? "Stage" : "Ruleset"}
                  stageLabels={chartStages.map((_, i) =>
                    i < stages.length
                      ? undefined
                      : afterMode === "terminal"
                        ? "Locked in"
                        : "Idle",
                  )}
                  viewHeight={80}
                  defaultYears={91 / 365}
                />
              </div>
            </div>
          ) : null}

          {flavor !== "revnet" && deadlineApplies ? (
            <div className="mt-5 border-t border-smoke-200 pt-4">
              <span className="field-label">{RULESET_LABELS.ruleChangeDeadline}</span>
              <p className="mt-1 text-xs leading-relaxed text-smoke-700">
                The condition a queued ruleset change must satisfy before it takes
                effect, giving supporters time to review changes.
              </p>
              <select
                value={approvalDeadline}
                onChange={(e) =>
                  setApprovalDeadline(e.target.value as ApprovalDeadline)
                }
                disabled={busy}
                className="input-well select-caret mt-2 min-h-[44px] !w-auto px-3.5 pr-9 text-sm disabled:opacity-60"
              >
                {Object.entries(DEADLINE_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
                <option value="none">{RULESET_LABELS.noDeadline}</option>
                <option value="custom">Custom contract…</option>
              </select>
              {approvalDeadline === "custom" ? (
                <div className="mt-3">
                  <p className="mb-2 text-xs leading-relaxed text-smoke-700">
                    A JBRulesetApprovalHook contract that approves or rejects
                    queued changes. It must be deployed on every selected chain.
                    The chart does not predict custom approval conditions.
                  </p>
                  <AddressField
                    value={approvalCustom}
                    onChange={setApprovalCustom}
                    disabled={busy}
                    placeholder="0x… approval hook"
                    ariaLabel="Custom approval hook"
                  />
                  {selected.length > 1 || activeChainOverrides(approvalPerChain, selected).length > 0 ? (
                    <div className="mt-2 space-y-2">
                      <p className="text-[11px] text-smoke-500">
                        Different address on some chains? Set per chain (empty =
                        the address above):
                      </p>
                      {selected.map((chainId) => (
                        <div key={chainId} className="flex items-start gap-2">
                          <span className="mt-3 flex w-28 shrink-0 items-center gap-1.5 text-xs text-smoke-700">
                            <ChainIcon chainId={chainId} size={14} />
                            {chainName(chainId)}
                          </span>
                          <AddressField
                            value={approvalPerChain[chainId] ?? ""}
                            onChange={(v) =>
                              setApprovalPerChain((prev) => ({
                                ...prev,
                                [chainId]: v,
                              }))
                            }
                            disabled={busy}
                            placeholder="default"
                            ariaLabel={`Approval hook on ${chainName(chainId)}`}
                            className="flex-1"
                            compact
                          />
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
              ) : approvalDeadline !== "none" ? (
                <p className="mt-2 text-xs leading-relaxed text-smoke-700">
                  Queued changes take effect{" "}
                  {
                    DEADLINE_LABELS[
                      approvalDeadline as keyof typeof DEADLINE_LABELS
                    ]
                  }{" "}
                  after they&apos;re proposed.
                </p>
              ) : null}
              {approvalDeadline === "none" ? (
                <p className="mt-2 text-xs leading-relaxed text-peel-600">
                  No deadline lets the owner make last-second edits before a
                  ruleset takes effect, which supporters may see as risky.
                </p>
              ) : null}
            </div>
          ) : null}
        </div>
      </section>

      {/* 3 — Store */}
      <section
        className={step === storeStep ? STEP_CARD : "hidden"}
      >
        <div className="flex items-center gap-3">
          <h2 className="font-agrandir text-xl font-medium">Stock your shop</h2>
        </div>
        <p className="mt-3 text-sm leading-relaxed text-smoke-700">
          Sell things from your project. The{" "}
          {flavor === "revnet" ? "revnet operator" : "project owner"} can also
          stock the shop later.
        </p>
        <div className="mt-4">
          <span className="field-label">Pricing currency</span>
          <p className="mt-1 text-xs leading-relaxed text-smoke-700">
            The currency your shop items are priced in.
          </p>
          <div
            role="radiogroup"
            aria-label="Pricing currency"
            className="mt-2.5 grid max-w-lg grid-cols-2 gap-1 sm:grid-cols-3"
          >
            {(
              [
                ...(customOn
                  ? ([
                      [
                        "token",
                        (customMeta?.symbol ?? "TOKEN"),
                        "Project token",
                      ],
                    ] as const)
                  : []),
                ["eth", "ETH", "Ether"],
                ["usd", "USD", "US dollars"],
              ] as const
            ).map(([value, label, description]) => {
              const active = effectiveStoreCurrency === value;
              return (
                <OptionRow
                  key={value}
                  checked={active}
                  onSelect={() => !busy && setStoreCurrency(value)}
                  disabled={busy}
                  title={label}
                  blurb={description}
                />
              );
            })}
          </div>
        </div>
        {customOn && effectiveStoreCurrency !== "token" ? (
          <p className="mt-2 text-xs leading-relaxed text-peel-600">
            Pricing in ETH or USD with a custom accounting token needs a price
            feed added after launch.
          </p>
        ) : null}

        {step === storeStep ? <StoreEditor
          items={items}
          onChange={setItems}
          currencyLabel={storeCurrencyLabel}
          priceDecimals={storePriceDecimals}
          disabled={busy}
          categories={storeCategories}
          onAddCategory={(name) => {
            const id =
              storeCategories.reduce((max, c) => Math.max(max, c.id), 0) + 1;
            setStoreCategories((prev) => [
              ...prev,
              { id, name: name.slice(0, 40) },
            ]);
            return id;
          }}
          chainIds={selected}
          isRevnet={flavor === "revnet"}
          inDialog
        /> : null}

        <div className="mt-5">
          <button
            onClick={() => setStoreConfigOpen((o) => !o)}
            aria-expanded={storeConfigOpen}
            className="text-sm font-medium text-bluebs-600 hover:text-bluebs-700"
          >
            Shop config {storeConfigOpen ? "▾" : "▸"}
          </button>
          {storeConfigOpen ? (
            <div className="mt-3 space-y-4 rounded-xl border border-smoke-200 bg-white p-4 max-sm:-mx-4 max-sm:rounded-none max-sm:border-x-0">
              <p className="text-xs leading-relaxed text-smoke-700">
                The collection&apos;s name and symbol can be changed later, by the{" "}
                {flavor === "revnet" ? "revnet operator" : "project owner"}
                {flavor === "revnet"
                  ? " as long as it keeps “Update item metadata”"
                  : ""}
                . Everything else here is fixed once this collection is deployed.
              </p>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="block">
                  <span className="text-xs text-smoke-700">
                    Collection name
                  </span>
                  <input
                    type="text"
                    value={storeConfig.collectionName}
                    onChange={(e) =>
                      setStoreConfig((c) => ({
                        ...c,
                        collectionName: e.target.value.slice(0, 100),
                      }))
                    }
                    disabled={busy}
                    placeholder={name.trim() || "Collection name"}
                    className="input-well mt-1 min-h-[44px] px-3.5 text-sm disabled:opacity-60"
                  />
                </label>
                <label className="block">
                  <span className="text-xs text-smoke-700">
                    Collection symbol
                  </span>
                  <input
                    type="text"
                    value={storeConfig.collectionSymbol}
                    onChange={(e) =>
                      setStoreConfig((c) => ({
                        ...c,
                        collectionSymbol: normalizeProjectTokenSymbol(e.target.value),
                      }))
                    }
                    disabled={busy}
                    placeholder={
                      storeIdentity({
                        flavor,
                        name,
                        ticker,
                        storeConfig: { collectionName: "", collectionSymbol: "" },
                      }).symbol
                    }
                    className="input-well mt-1 min-h-[44px] px-3.5 text-sm disabled:opacity-60"
                  />
                </label>
              </div>
              <div className="space-y-2">
                {(
                  [
                    [
                      "preventOverspending",
                      "Require exact payment",
                      "Buyers must pay exactly the item price, they can't contribute extra to the project's balance.",
                    ],
                    [
                      "noNewTiersWithReserves",
                      "Lock reserved items after launch",
                      "New items added later can never have reserved inventory.",
                    ],
                    [
                      "noNewTiersWithVotes",
                      "Lock voting items after launch",
                      "New items added later can never carry voting power.",
                    ],
                    [
                      "noNewTiersWithOwnerMinting",
                      `Lock ${flavor === "revnet" ? "operator" : "owner"} taking copies after launch`,
                      `New items added later can never let the ${flavor === "revnet" ? "operator" : "owner"} take copies for free.`,
                    ],
                    [
                      "issueTokensForSplits",
                      SPLIT_SALES_TOKEN_CREDIT_TITLE,
                      SPLIT_SALES_TOKEN_CREDIT_DESCRIPTION,
                    ],
                  ] as const
                ).filter(([key]) => flavor !== "revnet" || key !== "issueTokensForSplits").map(([key, title, blurb]) => (
                  <CheckRow
                    key={key}
                    checked={storeConfig[key]}
                    onToggle={() =>
                      setStoreConfig((c) => ({ ...c, [key]: !c[key] }))
                    }
                    disabled={busy}
                    title={title}
                    blurb={blurb}
                  />
                ))}
                {flavor === "revnet" ? null : !itemsCashOut ? (
                  <p className="rounded-lg bg-smoke-75 px-3.5 py-2.5 text-xs leading-relaxed text-smoke-700">
                    Items can cash out where the rules allow cash outs. Turn
                    cash outs on in the rules to offer this.
                  </p>
                ) : (
                  <CheckRow
                    checked={storeConfig.itemsRedeem}
                    onToggle={() =>
                      setStoreConfig((c) => ({
                        ...c,
                        itemsRedeem: !c.itemsRedeem,
                      }))
                    }
                    disabled={busy}
                    title="Holders cash out items, not tokens"
                    blurb="Holders can give up their items for a share of funds not set aside for payouts, under the cash out rules. Tokens can no longer be cashed out."
                  />
                )}
              </div>
              {flavor === "revnet" ? (
                <div className="space-y-2 border-t border-smoke-200 pt-4">
                  <span className="field-label">
                    What the revnet operator can do after launch
                  </span>
                  {(
                    [
                      ["operatorCanAdjustTiers", "Add & remove items"],
                      ["operatorCanUpdateMetadata", "Update item metadata"],
                      ["operatorCanMint", "Mint items for free"],
                      ["operatorCanIncreaseDiscount", "Increase discounts"],
                    ] as const
                  ).map(([key, title]) => (
                    <CheckRow
                      key={key}
                      checked={storeConfig[key]}
                      onToggle={() =>
                        setStoreConfig((c) => ({ ...c, [key]: !c[key] }))
                      }
                      disabled={busy}
                      title={title}
                      blurb=""
                    />
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      </section>

      {/* 4 — Launch */}
      <section
        className={step === launchStep ? STEP_CARD : "hidden"}
      >
        <div className="flex items-center gap-3">
          <h2 className="font-agrandir text-xl font-medium">Ready to launch?</h2>
        </div>

        <dl aria-label="Launch summary" className="launch-summary mt-5 text-sm">
          {authorityRows.map((row) => (
            <div key={String(row.label)}>
              <dt className="text-smoke-700">{row.label}</dt>
              <dd>{row.value}</dd>
            </div>
          ))}
          <div>
            <dt className="text-smoke-700">Launching</dt>
            <dd>
              {flavor === "simple"
                ? "Simple project"
                : flavor === "revnet"
                  ? `Revnet${ticker.trim() ? ` — ${ticker.trim()}` : ""}`
                  : "Project"}
            </dd>
          </div>
          <div>
            <dt className="text-smoke-700">Accounting</dt>
            <dd>
              {customOn
                ? (customMeta?.symbol ?? "TOKEN")
                : accepts
                    .map((t) => (t === "eth" ? "ETH" : "USDC"))
                    .join(" + ")}{" "}
              on {selected.map((id) => chainName(id)).join(", ") || "—"}
            </dd>
          </div>
          {/* Both levers default to on and every other line here reads as if
              they are, so call them out only when this launch turns one off. */}
          {anyTokenAccepted ? null : (
            <div>
              <dt className="text-smoke-700">Payments</dt>
              <dd>
                Accounting tokens only — no any-token swaps
              </dd>
            </div>
          )}
          {selected.length > 1 && !linkChains ? (
            <div>
              <dt className="text-smoke-700">Chains</dt>
              <dd>
                Not linked — {selected.length} independent projects
              </dd>
            </div>
          ) : null}
          {stageRows.map((row) => (
            <div key={String(row.label)}>
              <dt className="text-smoke-700">{row.label}</dt>
              <dd>{row.value}</dd>
            </div>
          ))}
          {!isSimpleProject && flavor !== "revnet" && afterApplies ? (
            <div>
              <dt className="text-smoke-700">Afterwards</dt>
              <dd>
                {afterMode === "wait"
                  ? authorityEnabled ? "Wait for new rules" : "Payments and issuance stop"
                  : afterMode === "terminal"
                    ? "Terminate — locked forever"
                    : "Cycle — repeats"}
              </dd>
            </div>
          ) : null}
          {items.length > 0 ? (
            <div>
              <dt className="text-smoke-700">Shop</dt>
              <dd>
                {items.length} item{items.length === 1 ? "" : "s"}
              </dd>
            </div>
          ) : null}
          <div>
            <dt className="text-smoke-700">Creation fees</dt>
            <dd>
              <details>
                <summary className="tabular-nums">
                  {creationFeeSummary}
                </summary>
                <dl className="mt-2 space-y-2 text-xs">
                  {selected.map((chainId) => (
                    <div key={chainId}>
                      <dt className="text-smoke-700">{chainName(chainId)}</dt>
                      <dd className="tabular-nums">
                        {fees?.[chainId] !== undefined && fees?.[chainId] !== null
                          ? `${formatTokenAmount(fees[chainId]!, 18, 6)} ${JB_CHAINS[chainId as JBChainId]?.nativeTokenSymbol ?? "ETH"}`
                          : "…"}
                      </dd>
                    </div>
                  ))}
                </dl>
              </details>
            </dd>
          </div>
        </dl>

        <div className="mt-5 rounded-xl border border-smoke-200 px-4 py-3">
          <p className="text-sm font-medium">By launching, you accept these risks</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm text-smoke-700">
            <li>Juicebox is experimental onchain software.</li>
            <li>Your project is controlled by its rules and its owner, not by Juicebox.</li>
            <li>A launch can&apos;t be undone.</li>
          </ul>
        </div>

        {!canResume && launchIssues.length > 0 && (phase === "form" || phase === "failed") ? (
          <div role="status" aria-label="Launch requirements" className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-sm leading-relaxed text-amber-900">
            <ul className="space-y-2">
              {launchIssues.map(([, message, targetStep]) => (
                <li key={message}>
                  <p>{message}</p>
                  {targetStep !== launchStep ? (
                    <button
                      type="button"
                      onClick={() => goToStep(targetStep)}
                      disabled={busy}
                      className="font-medium underline underline-offset-2 disabled:opacity-60"
                    >
                      Edit {wizardSteps[targetStep]}
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
            {!feedsOk && feedCheck?.status === "unavailable" ? (
              <button
                type="button"
                onClick={() => setFeedRetry((n) => n + 1)}
                className="mt-1 font-medium underline underline-offset-2"
              >
                Retry price feeds
              </button>
            ) : null}
          </div>
        ) : null}

        <button
          onClick={() => {
            if (!connected || !address) {
              openSignIn();
              return;
            }
            if (canLaunch) setConfirmOpen(true);
          }}
          disabled={connected && !canLaunch}
          className="btn-primary mt-3 min-h-[56px] max-w-full px-6 text-base"
        >
          {phase === "pinning"
            ? "Saving your project details…"
            : phase === "launching"
              ? "Launching…"
              : phase === "failed"
                ? usesRelayr ? "Review saved launch" : "Try again"
                : !connected
                  ? "Sign in to launch"
                  : selected.length > 1
                    ? `Launch on ${selected.length} chains`
                    : "Launch project"}
        </button>
        {phase === "failed" ? <div className="mt-3">{launchCancellation}</div> : null}
      </section>

      {/* Back / Next wizard footer */}
      <div className="mt-6 flex items-center justify-between">
        <button
          onClick={() => goToStep(step - 1)}
          disabled={busy}
          className={`btn-secondary min-h-[44px] px-6 text-sm ${
            step === 0 ? "invisible" : ""
          }`}
        >
          ← Back
        </button>
        {step < wizardSteps.length - 1 ? (
          <button
            onClick={() => goToStep(step + 1)}
            disabled={busy}
            className="btn-primary min-h-[44px] px-6 text-sm"
          >
            Next →
          </button>
        ) : null}
      </div>

      {launchDialog}
    </div>
  );
}
