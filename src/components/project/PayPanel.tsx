"use client";

import { paySurfaceQuery, type PayContext } from '@/lib/pay-surface'

import type { TxConfirmRow } from "@/components/ui/TxProgress";
import {
  JBCoreContracts,
  NATIVE_TOKEN,
  jbV6ContractAddress,
  jb721TiersHookAbi,
  jbPricesAbi,
  type JBChainId,
} from "@bananapus/nana-sdk-core";
import {
  BASE_CURRENCY_ETH,
  BASE_CURRENCY_USD,
  buildPayTx,
  decodePayFailure,
  PAY_DEFAULT_SLIPPAGE_BPS,
  PAY_MAX_SLIPPAGE_BPS,
  payRetrySlippageBps,
  getProjectNftInventory,
  PAY_QUOTE_FAILED_MESSAGE,
  payNoticeView,
  PAY_SWAP_QUOTE_FAILED_MESSAGE,
  PaySwapQuoteFailedError,
  PERMIT2_ADDRESS,
  permit2PayAuthorizationReusable,
  planErc20PayAuthorization,
  prepareBestUserPay,
  prepareUserPay,
  type Erc20PayAuthorizationPlan,
  type PayRouteCandidate,
  type PreparedUserPay,
} from "@bananapus/nana-sdk-core/v6";
import { useProjectNftProtocol } from "@/hooks/useProjectNftProtocol";
import { useQuerySeeds, type QuerySeed } from "@/hooks/useQuerySeeds";
import { useActiveNftHook } from "@/hooks/useActiveNftHook";
import {
  assertActiveNftCollection,
  NFT_AUTHORITY_QUERY,
  nftPurchaseStatus,
  sameCollection,
  savedCheckoutCollection,
  type NftPurchaseStatus,
} from "@/lib/nft-checkout-authority";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Skeleton } from "@/components/ui/Skeleton";
import { ProjectPayPanelSkeleton } from "@/components/LoadingSkeletons";
import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import {
  formatUnits,
  isAddress,
  isAddressEqual,
  maxUint256,
  zeroAddress,
  type Address,
  type Hex,
  type PublicClient,
  type TransactionReceipt,
} from "viem";
import { usePayPublicClient } from "@/hooks/usePayPublicClient";
import { getAccount, getPublicClient } from "@wagmi/core";
import { useProjectTokenSymbol } from "@/hooks/useProjectTokenSymbol";
import { revertedReceipt, reviewedCall, useReviewedAction, type TxRequest } from "@/hooks/useReviewedAction";
import { PaymentProcessingArtwork } from "@/components/project/PaymentProcessingArtwork";
import type { PaymentReceiptContext } from "@/components/project/ReviewedPaymentReceipt";
import { useStepRun, type StepRunAction } from "@/hooks/useStepRun";
import { useWallet } from "@/hooks/useWallet";
import { preloadSignIn } from "@/providers/preload-sign-in";
import { useTokenBalance } from "@/hooks/useTokenBalance";
import {
  payTokenLabels,
  pickedPayToken,
  pickedTokenIndex,
  type PickedPayToken,
} from "@/lib/pay-choices";
import { OverviewShopPreview, useSettleOverviewShopPreview, useShopCart } from "@/components/project/ShopCartProvider";
import { shopPriceReader } from "@/lib/shop-pricing";
import { exactUnits, excessDecimals, formatTokenAmount, formatTokenMinimum, formatUsd18 } from "@/lib/format";
import { TIER_UNLIMITED_SUPPLY } from "@/lib/tier-metadata";
import { isCanonicalUsdc } from "@/lib/token-symbol";
import {
  buildAddToBalanceRequest,
  buildErc20ApproveRequest,
} from "@/lib/transaction-builders";
import { approvalIntent, payIntent, ReviewLineError, type ReviewContextRow } from "@bananapus/nana-sdk-core/review";
import { legacyPayKeys } from "@/lib/legacy-intents";
import {
  signPayAuthorization,
  withPayAuthorization,
  type SignedPayAuthorization,
} from "@/lib/pay-authorization";
import { isSafeConnection } from "@/lib/safe-connector";
import { chainName } from "@/lib/urn";
import { track } from "@/lib/analytics";
import { getProjectPayNotice } from "@/lib/bendystraw";
import { PayNoticeNote } from "@/components/project/PayNoticeNote";
import { assertReviewedAccountConnected } from "@/lib/wallet-context";
import { SAFE_PROPOSAL_UNCONFIRMED } from "@/lib/safe-connector";
import { wagmiConfig } from "@/providers/Providers";
import { preloadReview } from "@/lib/preload-review";
import { replaceProjectTabHash } from "@/components/project/Tabs";
import { paymentSequenceLocked } from "@/lib/payment-sequence-lock";
import { NFT_CHECKOUT_PREVIEW_PAGE_SIZE, useShop721, useShop721Media, type Shop, type TierMedia } from "@/hooks/useShop721";
import { CheckoutAmountRow, CHECKOUT_AMOUNT_INPUT_CLASS } from "@/components/project/CheckoutAmountRow";
import { NftCartLine } from "@/components/project/NftCartLine";
import { ItemArtLines, type ItemArtRow } from "@/components/project/ItemArtLines";
import { formatShopAmount, publicShopStock, shopCartCredit, shopCartSuggestion, shopCartTotal, shopCheckoutBlocked, shopPaymentAmount, shopPaymentValue, shopPriceLabel } from "@/lib/shop-cart-total";
import { NftCheckoutCard } from "@/components/project/NftCheckoutCard";
import { AllowedDecreaseField } from "@/components/project/AllowedDecreaseField";
import dynamic from 'next/dynamic'
import { byChainOrder, explorerTxUrl } from '@/lib/chainDisplay'
import { attachedPaymentRouterEntries, hasOnlyDifferentDestinationCurrencies, readRegistryRoutesToKnownRouter } from '@/lib/payment-router-entry'
import { useLinkedDeployments, useLinkedPair } from '@/lib/sucker-group'
import { memoWithMedia } from '@/lib/memo-media'
import { COMMUNITY_CATEGORY, splitCommunityTiers } from '@/lib/community-items'
import { RECEIPT_PENDING_LINE } from '@/lib/tx-lines'

const TxProgress = dynamic(() => import('@/components/ui/TxProgress').then(module => module.TxProgress), {
  loading: () => <p role="status" className="text-sm text-smoke-600">Preparing your review…</p>,
})

const ReviewedPaymentReceipt = dynamic(() => import('./ReviewedPaymentReceipt').then(module => module.ReviewedPaymentReceipt), {
  loading: () => <p role="status" className="text-sm text-smoke-600">Loading payment receipt…</p>,
})

// From the pay receipt's module, so both receipts load in one chunk.
const ProjectPaymentReceipt = dynamic(() => import('./ReviewedPaymentReceipt').then(module => module.ProjectPaymentReceipt), {
  loading: () => <p role="status" className="text-sm text-smoke-600">Loading receipt…</p>,
})

const NO_NFT_ROUTES: number[] = []

// The loading line is the chunk's own boundary; without it a first load falls
// through to the route skeleton.
const DefifaCheckout = dynamic(() => import('./DefifaCheckout').then(module => module.DefifaCheckout), {
  loading: () => <p role="status" className="text-sm text-smoke-600">Loading checkout…</p>,
})

// Arbitrum first, then the other L2s; testnets mirror the order.
const SIGNAL_CHAIN_ORDER: number[] = [42161, 8453, 10, 421614, 84532, 11155420];

function payChainName(chainId: JBChainId): string {
  const compactNames: Partial<Record<JBChainId, string>> = {
    11155420: "OP Sep",
    84532: "Base Sep",
    421614: "Arb Sep",
  };
  return compactNames[chainId] ?? chainName(chainId);
}


type PaymentSequenceAction =
  /** A free signature: the payer's exact, expiring Permit2 allowance for this payment. */
  | { kind: "payment-authorization"; label: string }
  | PaymentSequenceCall;

type PaymentSequenceCall = {
  kind: "token-approval" | "payment";
  label: string;
  request: TxRequest;
  /** The write hold key for an action whose calldata regenerates on retry (an expiration, a deadline, a quote). */
  intent?: string;
  /** The keys the last release built for this action (legacy-intents). */
  legacy?: string[];
};

type PaymentCall = StepRunAction["calls"][number] & { nftCollection?: Address };
type ReceiptReview = { call: PaymentCall; context: PaymentReceiptContext };

/** Legacy journals only saved calldata. Recover its original amount, mode and beneficiary under this chain/project/terminal/token scope. */
function receiptContextOf(call: PaymentCall | undefined, snapshot: ReceiptReview | null): PaymentReceiptContext | null {
  if (!call || (call.functionName !== "pay" && call.functionName !== "addToBalanceOf")) return null;
  if (!snapshot) return null;
  const { context: reviewed } = snapshot;
  if (call.chainId === snapshot.call.chainId && isAddressEqual(call.to, snapshot.call.to) &&
      call.data === snapshot.call.data && call.value === snapshot.call.value) return reviewed;
  const [projectId, token, amount, beneficiary] = call.args ?? [];
  if (call.chainId !== reviewed.chainId || projectId !== BigInt(reviewed.projectId) ||
      typeof token !== "string" || !isAddress(token) || !isAddressEqual(token, reviewed.token) ||
      !isAddressEqual(call.to, reviewed.terminal) || typeof amount !== "bigint") return null;
  const pay = call.functionName === "pay";
  if (pay && (typeof beneficiary !== "string" || !isAddress(beneficiary))) return null;
  return {
    ...reviewed, amountRaw: amount, mode: pay ? (amount === 0n ? "signal" : "pay") : "addbalance", beneficiary: pay ? beneficiary as Address : reviewed.payer,
    memo: String(call.args?.[pay ? 5 : 4] ?? ""), collection: call.nftCollection ?? null, hook: call.nftCollection,
    items: [], pricing: sameCollection(call.nftCollection, reviewed.hook) ? reviewed.pricing : undefined,
  };
}

type MinimumBasis = PreparedUserPay["minimumBasis"];
function tokenReturnLabel(quote?: { minimumBasis?: MinimumBasis; quoteFailed?: boolean } | null) {
  return !quote || (quote.minimumBasis === "issuance" && !quote.quoteFailed) ? "You get" : "You get at least";
}

/** What a review froze: the wallet write is refused once the form says otherwise. */
type ReviewedPayment = {
  receiptContext: PaymentReceiptContext;
  amountRaw: bigint;
  minReturned: bigint;
  minimumBasis?: MinimumBasis;
  account: Address;
  mode: "pay" | "addbalance" | "signal";
  terminal: Address;
  token: Address;
  cartKey: string;
  additionalPayment?: string;
  /** Sale-share disclosure when any bought item routes a percentage away from the project. */
  itemSplitNote?: { label: string; value: string };
  /** The collection the reviewed items mint from, or null for a payment that buys none. */
  collection: Address | null;
  metadata: Hex | undefined;
  /** What a tolerance the payer loosens after this payment fails is bound to. */
  payment: string;
  /** A priced buyback can retry from its reviewed market tolerance. */
  slippageBps: bigint;
  /** The pool's price was unreadable when this minimum was prepared: it covers only the mint rate. */
  quoteFailed: boolean;
};

/** The pay dialog: its frozen actions and summary, and where their run stands. */
type PaySequence = {
  open: boolean;
  /** A run is in progress here. */
  started: boolean;
  complete: boolean;
  feedbackDismissed: boolean;
  status: string | null;
  error: string | null;
  /** The step a Safe was proposed, until it executes or is dismissed: it outlives the dialog. */
  safeStage: PaymentSequenceAction["kind"] | null;
  actions: PaymentSequenceAction[];
  // What the frozen actions actually authorize. The inputs behind them keep
  // moving while the dialog is open (the amount is debounced), so the summary
  // has to be captured with the actions rather than read live. `account`
  // receives the tokens and owns the approvals: only it may send them.
  summary: ReviewedPayment | null;
  completedKinds: PaymentSequenceAction["kind"][];
  /** The run ended without finishing: the run's own state says why, and what may follow. */
  runEnded: boolean;
  /** Wait for the quote after Pay, or for this exact payment’s inputs when reviewing it again. */
  submitWhenFresh: boolean | string;
};

const PAY_SEQUENCE_IDLE: PaySequence = {
  open: false, started: false, complete: false, feedbackDismissed: false, status: null, error: null, safeStage: null,
  actions: [], summary: null, completedKinds: [], runEnded: false, submitWhenFresh: false,
};

type PaySequenceEvent =
  | { type: "set"; patch: Partial<PaySequence> }
  | { type: "completed"; kinds: readonly PaymentSequenceAction["kind"][] }
  /** Freeze a payment's actions and summary, and open its dialog. */
  | { type: "prepared"; actions: PaymentSequenceAction[]; summary: ReviewedPayment }
  /** Close the dialog: a run in progress, a Safe stage and the reviewed summary stay. */
  | { type: "closed"; submitWhenFresh?: string }
  | { type: "reset" };

function paySequence(state: PaySequence, event: PaySequenceEvent): PaySequence {
  switch (event.type) {
    case "set":
      return { ...state, ...event.patch };
    case "completed":
      return { ...state, completedKinds: [...state.completedKinds.filter(kind => !event.kinds.includes(kind)), ...event.kinds] };
    case "prepared":
      return { ...PAY_SEQUENCE_IDLE, actions: event.actions, summary: event.summary, open: true };
    case "closed":
      return { ...state, open: false, actions: [], completedKinds: [], status: null, error: null, runEnded: false, submitWhenFresh: event.submitWhenFresh ?? false };
    case "reset":
      return PAY_SEQUENCE_IDLE;
  }
}

const PAYMENT_CHANGED = "This payment changed during review. Close it and pay again to review the new one.";


/** Sentinel for the token menu's buy entry; never a token index. */

/** A stable identity for a pay token — a token can appear both directly AND
 *  via-router, so the key must include the route. */
function payTokenKey(t: Pick<PayContext, "token" | "viaRouter" | "terminal">): string {
  return `${t.token.toLowerCase()}:${t.viaRouter}:${t.terminal.toLowerCase()}`;
}

type ShopInfo = {
  /** Whether `tiers` is the shop's FULL inventory. The cart prunes rows against it, so a
   *  truncated list would silently delete items the shopper added from the Shop tab. */
  tiersComplete: boolean;
  hook: Address;
  /** The metadata id target — the hook's METADATA_ID_TARGET (the shared
   *  implementation), NOT the clone. Keying by the clone address makes the
   *  hook miss the tier ids entirely: payment goes through, no NFT mints. */
  idTarget: Address;
  pricing: Shop["pricing"];
  tiers: {
    category: number;
    id: number;
    price: bigint;
    splitPercent: number;
    discountPercent: number;
    initial: number;
    remaining: number;
    reservesMinted?: number;
    publicRemaining: number;
    unlimited: boolean;
    cantBuyWithCredits: boolean;
    name: string | null;
    image: string | null;
  }[];
};

function payShopInfo(shop: Shop, media: Record<number, TierMedia>): ShopInfo {
  return {
    // readShop walks every page, so an absent id is a removed tier and not a truncation.
    tiersComplete: true,
    hook: shop.hook,
    idTarget: shop.idTarget!,
    pricing: shop.pricing,
    tiers: shop.tiers.filter(tier => tier.initial > 0).map(tier => ({
      id: tier.id,
      price: tier.price,
      category: tier.category,
      splitPercent: tier.splitPercent,
      discountPercent: tier.discountPercent,
      initial: tier.initial,
      remaining: tier.remaining,
      reservesMinted: tier.reservesMinted,
      publicRemaining: publicShopStock(tier.initial, tier.remaining, tier.reserveFrequency, tier.reservesMinted),
      unlimited: tier.initial >= TIER_UNLIMITED_SUPPLY,
      // Fail closed if a legacy store does not return flags: charging
      // fresh funds is safer than underfunding a credit-restricted mint.
      cantBuyWithCredits: tier.flags?.cantBuyWithCredits ?? true,
      // Metadata is cosmetic: a tier without it still sells.
      name: media[tier.id]?.name ?? null,
      image: media[tier.id]?.image ?? null,
    })),
  };
}

type ShopPayRoute = {
  supported: boolean;
  /** Payment-token units per one whole shop-pricing unit. */
  pricePerUnit: bigint | null;
  /** The feed could not be READ, as opposed to not existing. Temporary, and worth retrying. */
  unavailable?: boolean;
};

/**
 * The pay side of the treasury card (website/ pay-card parity, jbm shape):
 * mode select (Pay / Add to balance), the project's real accepted tokens
 * with their own decimals, item checkout via 721 metadata, an exact
 * previewed minimum, and simulate-first sends.
 */
export function PayPanel({
  chainId: initialChainId,
  projectId: initialProjectId,
  projectName,
  isRevnet,
  chains,
  payDisclosure,
  seeds,
}: {
  chainId: JBChainId;
  projectId: number;
  projectName: string;
  isRevnet: boolean;
  /** [chainId, projectId] pairs across the sucker group (chain selector). */
  chains: [number, number][];
  payDisclosure?: string;
  /** The server's first reads for the home chain; the browser's own wait for them. */
  seeds?: Promise<QuerySeed[]>;
}) {
  const queryClient = useQueryClient();
  const seeded = useQuerySeeds(seeds);
  const { isConnected, address, openSignIn } = useWallet();

  // The chain being paid — a project lives on every linked chain, and the
  // payer picks which one. projectId can differ per chain (sucker groups).
  const [deployment, setDeployment] = useState<{
    chainId: JBChainId;
    projectId: number;
  }>(() => ({ chainId: initialChainId, projectId: initialProjectId }));
  const { chainId, projectId } = deployment;
  // Each chain keeps its own project file, so the notice is read per chain. The page's own chain
  // arrives with the page; the others come from the indexer.
  const chainsKey = JSON.stringify(chains);
  const noticeRead = useQuery({
    queryKey: ["payNotices", chainsKey],
    staleTime: 60_000,
    queryFn: async ({ signal }) => Object.fromEntries(await Promise.all(
      (JSON.parse(chainsKey) as [number, number][]).map(async ([cid, pid]) =>
        [cid, await getProjectPayNotice(cid, pid, { signal }).catch(() => null)] as const),
    )),
  });
  const noticeView = payNoticeView(
    chainId,
    {
      ...noticeRead.data,
      ...(payDisclosure !== undefined ? { [initialChainId]: payDisclosure.trim() } : {}),
    },
    byChainOrder,
  );
  // Still reading is not a failed read.
  if (noticeRead.isFetching) noticeView.failed = false;
  const {
    quantities: cart,
    items: cartItems,
    collection: cartCollection,
    count: cartCount,
    countsByChain,
    setQuantity,
    registerItem,
    clear: clearCart,
  } = useShopCart(chainId);

  useEffect(() => {
    setDeployment({ chainId: initialChainId, projectId: initialProjectId });
  }, [initialChainId, initialProjectId]);

  // Another chain's deployment comes from the indexer: it is paid only once the onchain registry links it.
  const pairCheck = useLinkedPair([initialChainId, initialProjectId], [chainId, projectId], chains.length > 1);
  const publicClient = usePayPublicClient(chainId);
  const inventory = useShop721(chainId, projectId, isRevnet);
  const identity = useProjectNftProtocol(chainId, projectId, isRevnet, seeded);
  const nativeMarket = identity.data?.protocol === 'defifa';
  const tx = useReviewedAction(chainId);
  // Once an approval is confirmed, every dependent allowance read and final
  // simulation is anchored to that receipt block. Base providers are load
  // balanced, so an unpinned `latest` call can otherwise land on a sibling
  // backend that still sees the old allowance.
  const [approvalBlock, setApprovalBlock] = useState<bigint | undefined>(undefined);
  /** The signature a reviewed payment's earlier attempt left, reused while it still authorizes it. */
  const signedAuthorization = useRef<{ reviewed: ReviewedPayment; signed: SignedPayAuthorization } | null>(null);
  /** The payment's run: its approval when one is needed, then the payment. */
  const runCalls = useRef<StepRunAction | null>(null);
  const reviewedReceipt = useRef<ReceiptReview | null>(null);
  const [sentContext, setSentContext] = useState<PaymentReceiptContext | null>(null);
  const [submittedPayment, setSubmittedPayment] = useState<{ hash: Hex; context: PaymentReceiptContext } | null>(null);
  const run = useStepRun<PaymentSequenceAction>({
    tx, action: () => runCalls.current, onFinish: () => {},
    send: action => {
      const context = receiptContextOf(action.calls.at(-1), reviewedReceipt.current);
      setSentContext(context);
      return tx.run({ ...action, onSubmitted: (call, step, hash, how) => {
        if (context && step === action.calls.length - 1) {
          setSubmittedPayment({ hash, context });
          track("Payment Submitted", paymentEventProps(context));
        }
        return action.onSubmitted?.(call, step, hash, how);
      } });
    },
  });
  // A recovered or Safe execution must settle the final payment call. A prior approval has its own hash and step.
  const paymentContext = tx.lastStepSent ? sentContext : submittedPayment?.hash === tx.hash ? submittedPayment.context : null;
  const confirmingPayment = paymentContext?.mode === "pay" && (tx.phase === "receipt" || tx.phase === "held");
  const finalHash = tx.phase === "done" && paymentContext ? tx.hash : null;
  const [recoveredReceipt, setRecoveredReceipt] = useState<{ hash: Hex; receipt: TransactionReceipt | null } | null>(null);
  useEffect(() => {
    if (!finalHash || tx.receipt || !paymentContext) return;
    // A completed saved sequence can return only its execution hash.
    const client = getPublicClient(wagmiConfig, { chainId: paymentContext.chainId });
    let current = true;
    void (async () => {
      const receipt = await client?.getTransactionReceipt({ hash: finalHash }).catch(() => null);
      if (current) setRecoveredReceipt({ hash: finalHash, receipt: receipt ?? null });
    })();
    return () => { current = false; };
  }, [finalHash, tx.receipt, paymentContext]);
  const receipt = tx.receipt ?? (recoveredReceipt?.hash === finalHash ? recoveredReceipt.receipt : null);
  // Once per payment: a confirmed hash, or a failed run that had a payment in it.
  const trackedOutcome = useRef<string | null>(null);
  useEffect(() => {
    if (!paymentContext) return;
    const outcome = finalHash ? `confirmed:${finalHash}` : tx.phase === "failed" ? `failed:${tx.hash ?? ""}:${String(tx.error ?? "")}` : null;
    if (!outcome || trackedOutcome.current === outcome) return;
    trackedOutcome.current = outcome;
    track(finalHash ? "Payment Confirmed" : "Payment Failed", paymentEventProps(paymentContext));
  }, [finalHash, paymentContext, tx.phase, tx.hash, tx.error]);
  const paid = !!finalHash && receipt?.transactionHash === finalHash && receipt.status === "success";

  const [mode, setMode] = useState<"pay" | "addbalance" | "signal">("pay");
  // Signal: a payment of nothing with the note, so supporters can show up without paying.
  const signal = mode === "signal";
  const [amount, setAmount] = useState("");
  const [typedBudgetScope, setTypedBudgetScope] = useState<string | null>(null);
  const [debouncedAmount, setDebouncedAmount] = useState("");
  const [tokenIndex, setTokenIndex] = useState(0);
  // True once the user explicitly picks a pay token. Until then the selection
  // auto-defaults to the project's first accounting token (list[0]) so an
  // ETH/USDC router option never shadows a USDC/ETH project's real token — the
  // documented fund-loss desync. (website/ chooseRefinedPayToken parity.)
  const [tokenTouched, setTokenTouched] = useState(false);
  // The identity of the token on screen, so a background refetch or chain switch
  // keeps that exact token (or its verified equivalent) and never a lookalike.
  const pickedRef = useRef<PickedPayToken | null>(null);
  /** A picked token the current chain does not accept, until the payer moves on. */
  const [droppedToken, setDroppedToken] = useState<string | null>(null);
  const [memo, setMemo] = useState("");
  // One picture per note, pinned when picked: its link rides at the end of the memo.
  const [media, setMedia] = useState<{ preview: string; uri: string | null; error?: string } | null>(null);
  const mediaInput = useRef<HTMLInputElement>(null);
  const sentMemo = memoWithMedia(memo, media?.uri ?? null);
  const pickMedia = async (file: File | undefined) => {
    if (!file || !file.type.startsWith("image/")) return;
    const preview = URL.createObjectURL(file);
    setMedia({ preview, uri: null });
    try {
      const { jbCenterIpfs, JBCENTER_MAX_IMAGE_BYTES } = await import("@/lib/jbcenter-ipfs");
      if (file.size > JBCENTER_MAX_IMAGE_BYTES) throw new Error("Pictures must be under 25 MB.");
      const { uri } = await jbCenterIpfs.pinImage(file);
      setMedia(current => current?.preview === preview ? { preview, uri } : current);
    } catch (reason) {
      const error = reason instanceof Error && reason.message.startsWith("Pictures") ? reason.message : "The picture could not be uploaded. Try again.";
      setMedia(current => current?.preview === preview ? { preview, uri: null, error } : current);
    }
  };
  const removeMedia = () => {
    if (media) URL.revokeObjectURL(media.preview);
    setMedia(null);
    if (mediaInput.current) mediaInput.current.value = "";
  };
  const mediaPending = !!media && !media.uri;
  const noteInput = useRef<HTMLInputElement>(null);
  const [sequence, dispatchSequence] = useReducer(paySequence, PAY_SEQUENCE_IDLE);
  const patchSequence = (patch: Partial<PaySequence>) => dispatchSequence({ type: "set", patch });
  const {
    open: sequenceOpen, started: sequenceStarted, complete: sequenceComplete, status: sequenceStatus,
    error: sequenceError, safeStage: sequenceSafeStage, actions: sequenceActions, summary: sequenceSummary,
    completedKinds: sequenceCompletedKinds, runEnded: paymentRunEnded, submitWhenFresh,
  } = sequence;
  /** A tolerance the payer loosened after a shortfall: for the next review of the payment it was set on only. */
  const [payerSlippage, setPayerSlippage] = useState<{ bps: number; payment: string } | null>(null);
  /** The tolerance offered after a shortfall, until the payer reviews again with it. */
  const [retrySlippageBps, setRetrySlippageBps] = useState<number | null>(null);
  useEffect(() => {
    const t = setTimeout(() => setDebouncedAmount(amount), 400);
    return () => clearTimeout(t);
  }, [amount]);

  const nativeSymbol = "ETH";

  // ---- The project's payment surface: accepted tokens + live ruleset ----
  // Direct tokens = the project's accounting contexts (viaRouter:false). When
  // the project also lists the router terminal, native ETH and/or USDC that
  // it does NOT accept directly are offered as swap-via-router options — but
  // ONLY when a preview through the attached entry confirms it can route them (else a
  // dead route reverts at pay time). Built atomically so the token list is
  // never a partial/desynced snapshot.
  const { data: surface, isError: surfaceError, isFetching: surfaceFetching, refetch: refetchSurface } = useQuery({
    ...paySurfaceQuery(queryClient, publicClient!, chainId, projectId),
    enabled: !!publicClient && seeded,
  });

  // The project's OWN token symbol ("You get X MARKEE") — resolved on-chain,
  // NOT bendystraw's accounting symbol.
  const { data: projectToken } = useProjectTokenSymbol(chainId, projectId);
  const projectTokenLabel = projectToken?.symbol || "tokens";

  // The empty fallback is only used before the queried pay surface exists.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const contexts = surface?.contexts ?? [];
  // A signal pays the terminal directly, never through the router: ETH when accepted, else the first direct token.
  const signalContext = contexts.find(ctx => !ctx.viaRouter && ctx.token.toLowerCase() === NATIVE_TOKEN.toLowerCase()) ??
    contexts.find(ctx => !ctx.viaRouter);
  const context = (signal ? signalContext : droppedToken === null ? contexts[Math.min(tokenIndex, contexts.length - 1)] : undefined) as
    PayContext | undefined;
  const tokenLabels = payTokenLabels(contexts);
  const symbol = context?.symbol ?? nativeSymbol;
  const decimals = context?.decimals ?? 18;
  const isNative =
    context?.token.toLowerCase() === NATIVE_TOKEN.toLowerCase() || !context;

  // What the payer can actually spend. Without this the form happily submits a
  // payment the wallet then rejects, with no warning anywhere in the UI.
  const { balance: walletBalance } = useTokenBalance({
    token: context?.token,
    chainId,
    isNative,
    enabled: isConnected,
  });

  // Keep the index in lock-step with the token list as it (re)resolves. With no
  // pick and no amount, default to list[0] (the real accounting token). A pick,
  // or digits typed for the token on screen, stays with that exact token and
  // route. When the list no longer has it, the digits go and the payer picks again.
  useEffect(() => {
    const list = surface?.contexts;
    if (!list || list.length === 0) return;
    const picked = pickedRef.current;
    const found =
      picked && (tokenTouched || amount.trim())
        ? pickedTokenIndex(list, picked, chainId, payTokenKey)
        : 0;
    if (found < 0 && picked) {
      // The digits typed were for the dropped token.
      setDroppedToken(picked.symbol);
      setAmount("");
      setDebouncedAmount("");
      setTokenTouched(false);
    }
    const next = Math.max(found, 0);
    if (next !== tokenIndex) setTokenIndex(next);
    pickedRef.current = pickedPayToken(list[next], chainId, payTokenKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [surface, tokenTouched]);

  const startsAt = surface?.rulesetStart ?? 0;
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    if (!startsAt || startsAt <= now) return;
    const t = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(t);
  }, [startsAt, now]);
  const notStarted = (mode === "pay" || signal) && startsAt > now;

  const parsedAmount = useMemo(() => {
    try {
      return exactUnits(debouncedAmount.trim(), decimals);
    } catch {
      return null;
    }
  }, [debouncedAmount, decimals]);
  const amountRaw = !signal && parsedAmount !== null && parsedAmount > 0n ? parsedAmount : 0n;
  const amountTooFine = excessDecimals(debouncedAmount, decimals);

  const payActionLabel = notStarted
    ? "Soon"
    : pairCheck.pending
      ? "Checking…"
    : !isConnected
      ? "Sign in"
      : mode === "pay"
        ? "Pay"
        : signal
          ? "Signal"
          : "Add";

  // Under 0.1 of the payment token: offer the free way to show support.
  const lowBalance =
    mode === "pay" && isConnected && walletBalance !== undefined &&
    walletBalance < 10n ** BigInt(decimals) / 10n;

  const insufficientBalance =
    isConnected &&
    walletBalance !== undefined &&
    amountRaw > 0n &&
    amountRaw > walletBalance;

  // ---- 721 shop strip: hook + tiers, priced in the shop's currency ----
  // The Shop tab's read, whose tiers come without resolved URIs: asking the store to resolve a
  // whole page reverts on a large shop. Only a verified generic shop is sold from here.
  const inventoryShop = identity.isSuccess && !nativeMarket && inventory.data?.protocol === "jb721" ? inventory.data : null;
  const { data: shopMedia } = useShop721Media(chainId, inventoryShop);
  const shop = useMemo(() => inventoryShop ? payShopInfo(inventoryShop, shopMedia ?? {}) : null, [inventoryShop, shopMedia]);
  const shopPending = identity.isPending || (!nativeMarket && inventory.isPending && !inventory.isError);
  useSettleOverviewShopPreview(!shopPending);
  const shopFailed = !shop && !nativeMarket && !!inventory.isError;

  // The inventory shows a collection whether or not payments reach it. Items are added and bought
  // only while the chain's active pay hook is that same collection: anything unread refuses, and a
  // payment that buys nothing is never held up by it.
  const authority = useActiveNftHook(chainId, projectId, isRevnet, !!inventoryShop);
  const nftStatus: NftPurchaseStatus = inventoryShop
    ? nftPurchaseStatus(authority, inventoryShop.hook)
    : identity.isSuccess && inventory.isSuccess ? "inactive" : "checking";
  /** The chosen items are this inventory's: a tier ID means nothing in any other collection. */
  const cartHere = !!shop && cartCount > 0 && sameCollection(cartCollection, shop.hook);
  const nftReady = cartCount === 0 || (cartHere && nftStatus === "active");
  const canAddNft = !!shop && nftStatus === "active" && (cartCount === 0 || cartHere);
  /** Chosen items that cannot be bought here now. They stay chosen until the payer decides. */
  const cartStranded = mode === "pay" && cartCount > 0 && !nftReady && (nftStatus !== "checking" || shopFailed);

  // The suggested shop can sell the exact selection. Every chain keeps its own cart and price.
  const { deployments: linkedChains } = useLinkedDeployments([initialChainId, initialProjectId], chains);
  const selectedNfts = cartStranded && cartHere && inventoryShop
    ? Object.entries(cart).map(([rawId, quantity]) => {
        const id = Number(rawId);
        return { id, quantity, uri: inventoryShop.tiers.find(tier => tier.id === id)?.encodedIpfsUri ?? "" };
      })
    : [];
  const destinations = linkedChains.filter(([cid]) => cid !== chainId);
  const { data: nftRoutes = NO_NFT_ROUTES, isError: nftRoutesFailed } = useQuery({
    queryKey: ["payNftRoutes", chainId, projectId, destinations, isRevnet, cartCollection, selectedNfts, address],
    enabled: cartStranded && nftStatus === "inactive" && !!address && !!cartCollection && selectedNfts.length > 0 && destinations.length > 0,
    staleTime: 30_000,
    retry: false,
    queryFn: async (): Promise<number[]> => {
      if (!cartCollection || !address) return [];
      const { sellsEveryItem } = await import("@/lib/shop-read");
      const verified = await Promise.all(destinations.map(async ([cid, pid]) => {
        const destination = { chainId: cid as JBChainId, projectId: pid, isRevnet };
        const client = getPublicClient(wagmiConfig, { chainId: destination.chainId }) as PublicClient | undefined;
        if (!client) return null;
        const available = await sellsEveryItem(client, destination, cartCollection, selectedNfts, address).catch(() => false);
        return available ? cid : null;
      }));
      return verified.filter((cid): cid is number => cid !== null);
    },
  });

  // An explicit budget belongs to this payment route and shop, regardless of the selected quantities.
  const budgetScope = mode === "pay" && context && shop
    ? JSON.stringify([chainId, projectId, payTokenKey(context), shop.hook]) : null;
  const usingTypedBudget = budgetScope !== null && typedBudgetScope === budgetScope;
  const previousCartCount = useRef(cartCount);
  useEffect(() => {
    const hadItems = previousCartCount.current > 0;
    previousCartCount.current = cartCount;
    if (hadItems && cartCount === 0 && !usingTypedBudget) {
      setAmount("");
      setDebouncedAmount("");
    }
  }, [cartCount, usingTypedBudget]);

  // Keep the shared cart's presentation metadata fresh even before the user
  // opens the Shop tab. Clamp stale quantities against live per-chain supply.
  useEffect(() => {
    if (!shop) return;
    // Chosen items stay as they were chosen: another collection never renames, clamps or prunes
    // them, whatever tier IDs it shares with theirs.
    if (cartCount > 0 && (!sameCollection(cartCollection, shop.hook) || nftStatus !== "active")) return;
    const liveIds = new Set(shop.tiers.map((tier) => tier.id));
    for (const tier of shop.tiers) {
      registerItem({
        tierId: tier.id,
        // A tier whose media hasn't resolved says nothing: a name already registered stands.
        name: tier.name ?? undefined,
        image: tier.image ?? undefined,
      }, shop.hook);
      const quantity = cart[tier.id] ?? 0;
      const cap = tier.unlimited ? 99 : tier.remaining;
      if (quantity > cap) setQuantity(tier.id, cap);
    }
    // Only ever prune against a COMPLETE tier list. `shop` is now paged to completion, so an
    // id missing from it really is gone from the shop — but the guard stays explicit, because
    // the failure mode is destroying a shopper's cart, and it is silent.
    if (!shop.tiersComplete) return;
    for (const id of Object.keys(cart).map(Number)) {
      if (!liveIds.has(id)) setQuantity(id, 0);
    }
  }, [shop, cart, cartCount, cartCollection, nftStatus, registerItem, setQuantity]);

  const { data: shopCredits = 0n, isLoading: shopCreditsLoading, isError: shopCreditsFailed, refetch: refetchShopCredits } = useQuery({
    queryKey: ["payShopCredits", chainId, shop?.hook, address],
    enabled: !!publicClient && !!shop && !!address,
    staleTime: 15_000,
    retry: 1,
    queryFn: () =>
      publicClient!.readContract({
        address: shop!.hook,
        abi: jb721TiersHookAbi,
        functionName: "payCreditsOf",
        args: [address!],
      }),
  });

  // Verify every direct accounting token against the shop's pricing context.
  // JBPrices returns payment-token units per one whole shop-pricing unit;
  // router inputs stay disabled because the hook only sees the post-swap token.
  const { data: shopRoutes, isLoading: shopRoutesLoading, isError: shopRoutesFailed } = useQuery({
    queryKey: [
      "payShopRoutes",
      chainId,
      projectId,
      shop?.hook,
      shop?.pricing.currency,
      shop?.pricing.decimals,
      contexts.map(ctx => [payTokenKey(ctx), ctx.currency, ctx.decimals]),
    ],
    enabled: !!publicClient && !!shop && contexts.length > 0,
    staleTime: 60_000,
    retry: 1,
    queryFn: async (): Promise<Record<string, ShopPayRoute>> => {
      const priceFor = shopPriceReader(publicClient!, shop!.hook, BigInt(projectId), shop!.pricing.currency);
      const entries = await Promise.all(contexts.map(async (ctx) => {
        const key = payTokenKey(ctx);
        try {
          const pricePerUnit = ctx.viaRouter ? 0n : await priceFor(ctx);
          return [key, { supported: pricePerUnit > 0n, pricePerUnit }] as const;
        } catch {
          return [key, { supported: false, pricePerUnit: null, unavailable: true }] as const;
        }
      }));
      return Object.fromEntries(entries);
    },
  });
  const selectedShopRoute = context
    ? shopRoutes?.[payTokenKey(context)]
    : undefined;
  const shopMatchesToken = !!selectedShopRoute?.supported;
  // A feed the app could not READ is not a feed the protocol lacks. Both hide the route, but
  // only one is permanent, and only one is worth retrying.
  const shopRouteCheckFailed = Object.values(shopRoutes ?? {}).some(
    (route) => route.unavailable,
  );
  const supportedShopContextIndexes = useMemo(
    () =>
      contexts.flatMap((payContext, index) =>
        shopRoutes?.[payTokenKey(payContext)]?.supported ? [index] : [],
      ),
    [contexts, shopRoutes],
  );

  // Selecting an item from either surface moves the currency selector to the
  // best verified checkout token instead of silently discarding the cart.
  useEffect(() => {
    // Items that cannot be bought here move nothing: the payer's token and amount stay as they are.
    if (mode !== "pay" || droppedToken !== null || cartCount === 0 || !nftReady || shopRoutesLoading || shopMatchesToken) return;
    const preferred = supportedShopContextIndexes
      .map((index) => ({ index, context: contexts[index] }))
      .sort((a, b) => {
        const score = (candidate: PayContext) =>
          candidate.currency === shop?.pricing.currency
            ? 3
            : shop?.pricing.currency === BASE_CURRENCY_ETH &&
                candidate.token.toLowerCase() === NATIVE_TOKEN.toLowerCase()
              ? 2
              : shop?.pricing.currency === BASE_CURRENCY_USD &&
                  isCanonicalUsdc(candidate.token, chainId)
                ? 2
                : 1;
        return score(b.context) - score(a.context);
      })[0];
    if (!preferred) return;
    if (context && (amount.trim() || tokenTouched)) {
      setDroppedToken(context.symbol);
      setAmount("");
      setDebouncedAmount("");
      return;
    }
    setTokenIndex(preferred.index);
    pickedRef.current = pickedPayToken(preferred.context, chainId, payTokenKey);
    setTokenTouched(true);
  }, [
    cartCount,
    nftReady,
    mode,
    shopRoutesLoading,
    shopMatchesToken,
    supportedShopContextIndexes,
    contexts,
    context,
    amount,
    tokenTouched,
    droppedToken,
    shop?.pricing.currency,
    chainId,
  ]);

  // The symbol the shop read resolved for its pricing currency.
  const cartValueLine = (label: string, value: bigint, applied = false) => (
    <div>
      <span className="block text-smoke-500">{label}</span>
      <span className={`block text-sm tabular-nums ${applied ? "text-emerald-700" : "text-ink"}`}>
        {applied && "−"}{shop && formatShopAmount(value, shop.pricing)}
      </span>
    </div>
  );
  // Priced only from the collection the items were chosen in.
  const cartTotal = useMemo(() => {
    if (!shop || !cartHere) return 0n;
    return shopCartTotal(shop.tiers, cart);
  }, [shop, cart, cartHere]);
  const restrictedCartTotal = useMemo(() => {
    if (!shop || !cartHere) return 0n;
    return shopCartTotal(shop.tiers.filter(tier => tier.cantBuyWithCredits), cart);
  }, [shop, cart, cartHere]);
  const spendableShopCredit = shopCartCredit(cartTotal, restrictedCartTotal, shopCredits);
  const cartAmountDue = cartTotal - spendableShopCredit;
  const selectedCartRows = useMemo(
    () =>
      Object.entries(cart)
        .filter(([, quantity]) => quantity > 0)
        .map(([rawId, quantity]) => {
          const tierId = Number(rawId);
          const tier = cartHere ? shop?.tiers.find((candidate) => candidate.id === tierId) : undefined;
          const registered = cartItems[tierId];
          return {
            tierId,
            quantity,
            name: registered?.name ?? tier?.name ?? `Item #${tierId}`,
            image: registered?.image ?? tier?.image ?? undefined,
            cap: tier ? (tier.unlimited ? 99 : tier.remaining) : quantity,
            // A kept item with no live tier here has no price to show.
            price: tier && shop ? shopPriceLabel(tier, shop.pricing) : undefined,
            category: tier?.category ?? 0,
            splitPercent: tier?.splitPercent ?? 0,
          };
        })
        .sort((a, b) => a.tierId - b.tierId),
    [cart, cartItems, shop, cartHere],
  );

  // Keep the entered amount at least the verified checkout total. The price
  // feed is expressed in payment-token units and this direction rounds up,
  // exactly matching the hook's fail-safe normalization.
  const cartTotalInToken = useMemo(() => {
    const pricePerUnit = selectedShopRoute?.pricePerUnit;
    if (
      !shop ||
      !nftReady ||
      mode !== "pay" ||
      cartAmountDue === 0n ||
      !context ||
      !selectedShopRoute?.supported ||
      !pricePerUnit
    ) {
      return 0n;
    }
    return shopPaymentAmount(cartAmountDue, pricePerUnit, shop.pricing.decimals);
  }, [shop, nftReady, mode, cartAmountDue, context, selectedShopRoute]);

  useEffect(() => {
    // A typed budget owns the amount across cart edits. A cart built without one sets the field itself.
    if (typedBudgetScope && !usingTypedBudget) setTypedBudgetScope(null);
    if (usingTypedBudget || mode !== "pay" || cartCount === 0 || !nftReady || !shopMatchesToken) return;
    const next = formatUnits(cartTotalInToken, decimals);
    if (amount === next || (!amount && cartTotalInToken === 0n)) return;
    setAmount(next);
    setDebouncedAmount(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cartTotalInToken, cartCount, nftReady, shopMatchesToken, mode, usingTypedBudget]);

  const tierIds = useMemo(
    () =>
      Object.entries(cart).flatMap(([id, qty]) =>
        Array.from({ length: qty }, () => BigInt(id)),
      ),
    [cart],
  );
  const tiers =
    shop && tierIds.length > 0 && shopMatchesToken && nftReady
      ? { metadataIdTarget: shop.idTarget, tierIdsToMint: tierIds }
      : undefined;
  /** The collection a payment carrying `tiers` mints from. */
  const checkoutCollection = tiers && shop ? shop.hook : null;

  // ---- Terminal + preview ----
  // Preview, allowance, approval, and pay target the exact attached entry that
  // supplied this token's route, including a directly attached gateway.
  const entryTerminal = context?.terminal;
  // A payment is quoted on every terminal the project lists that can take this token, and goes to
  // the one that gives the payer the most. A token only a router takes has that one entry. Item
  // checkout stays on the direct terminal: the hook only sees what a swap leaves.
  const listedTerminals = surface?.terminals;
  const hasTiers = !!tiers;
  const payCandidates = useMemo((): PayRouteCandidate[] => {
    if (!context) return [];
    if (context.viaRouter) return [{ terminal: context.terminal, type: "router" }];
    const routers = hasTiers ? [] : attachedPaymentRouterEntries(chainId, listedTerminals ?? []);
    return [
      { terminal: context.terminal, type: "multi" },
      ...routers.map((terminal) => ({ terminal, type: "router" as const })),
    ];
  }, [context, hasTiers, chainId, listedTerminals]);
  const candidatesKey = payCandidates.map((candidate) => candidate.terminal.toLowerCase()).join(",");

  // An explicitly loosened market tolerance belongs only to this payment.
  const paymentInputs = `${address ?? ""}:${chainId}:${projectId}:${entryTerminal}:${context?.token}:${amountRaw}:${tierIds.join(",")}`;
  const slippageBps = payerSlippage?.payment === paymentInputs ? payerSlippage.bps : undefined;
  // Another payment drops it, so coming back to this one starts from the default again.
  useEffect(() => {
    if (payerSlippage && payerSlippage.payment !== paymentInputs) setPayerSlippage(null);
  }, [payerSlippage, paymentInputs]);

  // Only cart changes may carry a previous floor as a provisional estimate.
  const quoteScope = JSON.stringify([chainId, projectId, context?.token, context?.viaRouter, entryTerminal,
    address, amountRaw.toString(), slippageBps, shop?.hook]);
  const quotedItems = tierIds.join(",");
  // One read prepares the payment: the metadata to send (shop items plus the
  // buyback hook's pool-or-mint choice), the preview, and the minimum.
  const {
    data: prepared,
    isFetching: previewLoading,
    isError: previewError,
    error: previewFailure,
    isPlaceholderData: previewIsPrevious,
    isStale: previewIsStale,
    refetch: refetchPreview,
  } = useQuery({
    queryKey: ["prepareUserPay", quoteScope, candidatesKey, tiers?.metadataIdTarget, quotedItems],
    staleTime: 10_000,
    enabled:
      !!publicClient &&
      !!context &&
      payCandidates.length > 0 &&
      (amountRaw > 0n || cartCount > 0) &&
      mode === "pay" && !nativeMarket && identity.isSuccess,
    placeholderData: (previous, previousQuery) =>
      previous && previousQuery?.queryKey[1] === quoteScope && previousQuery.queryKey[4] !== quotedItems &&
      payCandidates.some(candidate => isAddressEqual(candidate.terminal, previous.terminal))
        ? previous : undefined,
    retry: false,
    queryFn: async () => {
      const payment = {
        chainId,
        projectId: BigInt(projectId),
        token: context!.token,
        amount: amountRaw,
        beneficiary: address ?? zeroAddress,
        tiers,
        ...(slippageBps !== undefined ? { slippageBps: BigInt(slippageBps) } : {}),
      };
      // One entry keeps its own failure, which says why the payment cannot be prepared.
      if (payCandidates.length === 1) {
        const [only] = payCandidates;
        return { ...only, ...(await prepareUserPay(publicClient!, { ...payment, terminal: only.terminal })) };
      }
      // With a wallet connected, each native-token route is run as that account and the one that
      // delivers the most tokens wins; otherwise the terminals' previews decide.
      const best = await prepareBestUserPay(publicClient!, {
        ...payment,
        candidates: payCandidates,
        ...(address ? { simulateFrom: address } : {}),
      });
      if (!best) throw new Error("No terminal this project lists can take this payment.");
      return best;
    },
  });
  const preview = prepared?.preview;
  const quotesTokens = (prepared?.simulatedTokenCount ?? preview?.beneficiaryTokenCount ?? 0n) > 0n;
  // Where this payment goes: the terminal its quote came from. Adding to the balance, and a
  // payment not quoted yet, use the token's own entry.
  const terminalAddress = (mode === "pay" ? prepared?.terminal : undefined) ?? entryTerminal;

  const currentQuote = amount === debouncedAmount && !previewIsPrevious && !previewError;
  const estimateKept = amount === debouncedAmount && previewIsPrevious && previewLoading && !previewError;
  const checkConversion = mode === "pay" && amountRaw > 0n && currentQuote && !surfaceError &&
    hasOnlyDifferentDestinationCurrencies(chainId, context, prepared, surface);
  const { data: tokensPerDollar } = useQuery({
    queryKey: ["payTokensPerDollar", chainId, projectId, context?.currency, decimals, prepared?.terminal, surface?.terminals],
    enabled: !!publicClient && checkConversion,
    staleTime: 60_000,
    retry: 1,
    queryFn: async () => {
      if (!await readRegistryRoutesToKnownRouter(publicClient!, chainId, BigInt(projectId), surface!.terminals)) return null;
      return publicClient!.readContract({
        address: jbV6ContractAddress[JBCoreContracts.JBPrices][chainId],
        abi: jbPricesAbi,
        functionName: "pricePerUnitOf",
        args: [BigInt(projectId), BigInt(context!.currency), BigInt(BASE_CURRENCY_USD), BigInt(decimals)],
      });
    },
  });
  const amountUsd = checkConversion && tokensPerDollar
    ? (amountRaw * 10n ** 18n) / tokensPerDollar
    : null;

  const receiptPending =
    amount !== debouncedAmount || previewLoading || previewIsPrevious;
  const receiptPendingClass = receiptPending ? "opacity-40" : "";
  const showReceipt =
    mode === "pay" &&
    amountRaw > 0n && !previewError &&
    ((previewLoading && (!prepared || previewIsPrevious)) || quotesTokens);
  const showTokenAmount = (currentQuote || estimateKept) && prepared && quotesTokens;
  // The payment whose quote the payer asked to read again, until that read settles.
  // A background refetch keeps the notice; only the payer's own retry says Refreshing.
  const [quoteRetryFor, setQuoteRetryFor] = useState<string | null>(null);
  const retryQuote = () => {
    const key = paymentInputs;
    setQuoteRetryFor(key);
    void refetchPreview().finally(() => setQuoteRetryFor(current => (current === key ? null : current)));
  };

  // A VERIFIED zero preview may submit (min 0 — zero-issuance pay is
  // legitimate); an unavailable preview blocks (never send blind).
  const previewReady =
    mode !== "pay" ||
    (!!preview && !previewError && !previewLoading && !previewIsPrevious);
  const minReturned = prepared?.minReturnedTokens ?? 0n;

  // ---- ERC-20 allowance ----
  // ERC-20 pays approve the attached entry that received the preview: the
  // multi terminal, registry, gateway, or direct router. Each accepts a direct
  // ERC-20 allowance, so approve(entry, amount) also preserves gateway custody.
  //
  // How the payer authorizes it is one SDK rule: nothing when the entry is
  // already approved, a free Permit2 signature for an EOA (after one approval of
  // Permit2 itself), an exact approval of the entry for a Safe or other contract wallet.
  const approvalSpender = terminalAddress;
  const { data: authorizationPlan, refetch: refetchAuthorization } = useQuery({
    queryKey: [
      "payAuthorization",
      chainId,
      context?.token,
      approvalSpender,
      address,
      amountRaw.toString(),
      approvalBlock?.toString(),
    ],
    enabled:
      !!publicClient &&
      !!context &&
      !isNative &&
      !!address &&
      !!approvalSpender &&
      amountRaw > 0n,
    staleTime: 15_000,
    queryFn: () =>
      planErc20PayAuthorization(publicClient!, {
        chainId,
        owner: address!,
        token: context!.token,
        entry: approvalSpender!,
        amount: amountRaw,
        blockNumber: approvalBlock,
        isSafe: isSafeConnection(wagmiConfig),
      }),
  });

  // ---- Terminal-surface safety (website/ renderTerminalNotice parity) ----
  // Fail closed: the target terminal MUST be listed among the project's
  // terminals (JBDirectory.terminalsOf), or paying is blocked. Listed
  // terminals we don't recognize are a non-blocking note (surface.unknown).
  const surfaceTerminals = surface?.terminals ?? [];
  const terminalListed =
    !terminalAddress ||
    surfaceTerminals.some(
      (t) => t.toLowerCase() === terminalAddress.toLowerCase(),
    );
  const terminalBlocked = !!surface && !!terminalAddress && !terminalListed;
  // Add-to-balance has no on-chain minimum-output field, so a router swap can't
  // be bounded — refuse it (website/ 6439 parity), only direct tokens top up.
  const addBalanceViaRouter = mode === "addbalance" && !!context?.viaRouter;

  const sequenceSafeTx = tx;
  const sequenceSafePhase = sequenceSafeTx.phase;
  const sequenceSafeError = sequenceSafeTx.error;
  // A Safe stage with the Safe says where it is in place of the stage's own line:
  // awaiting its signers, executed with its receipt still missing, or unproven.
  const sequenceSafeNotice = sequenceSafeStage ? sequenceSafeTx.notice : null;
  // A stage the write hold holds (its follower couldn't prove it) shows the hold's line and exit.
  const sequenceSafeHeld = sequenceSafeStage && sequenceSafeTx.phase === "held" ? sequenceSafeTx.error : null;
  const endedTx = paymentRunEnded ? tx : null;
  const previousPayment = mode === "pay" && !sequenceSafeStage && sequenceOpen ? endedTx?.previousSuccess : null;
  const previousPaymentUrl = previousPayment && explorerTxUrl(previousPayment.chainId, previousPayment.hash);
  const restartingPayment = useRef<ReviewedPayment | null>(null);
  useEffect(() => () => { restartingPayment.current = null; }, [sequenceSummary, sequenceOpen, address, chainId, projectId, mode]);
  const endedPayment = paymentRunEnded ? tx.failure : null;
  const endedPay = mode === "pay" ? endedPayment : null;
  const payFailure = endedPay ? decodePayFailure(endedPay) : null;
  const minedRevert = !!revertedReceipt(endedPayment);
  // A mined revert carries no reason: the pay is reviewed again, quoted and simulated afresh.
  const reviewAfterRevert = mode === "pay" && minedRevert;
  // A candidate from the tolerance this attempt was prepared with; the payer sees and edits it, and it is prepared and reviewed again.
  const suggestedRetryBps = endedPay && sequenceSummary?.minimumBasis === "buyback"
    ? payRetrySlippageBps(payFailure, sequenceSummary.slippageBps) : null;
  const retryBps = suggestedRetryBps === null ? null : retrySlippageBps ?? Number(suggestedRetryBps);
  const requoteMinimum = sequenceSummary?.minimumBasis !== "buyback" && payFailure?.adjustable === "minimum";
  const endedLine = !endedTx || previousPayment ? null
    : endedTx.phase === "held" ? endedTx.error
      : minedRevert ? (mode === "pay" ? "The payment reverted." : "Payment reverted onchain.")
      : payFailure?.message ?? endedTx.error;
  // A payment the hold still has in flight is never sent again from here.
  const sequencePending = paymentRunEnded && tx.phase === "held" ? tx.hash : null;
  const dismissibleFeedback = !sequenceSafeStage && typeof tx.error === "string" &&
    (tx.phase === "cancelled" || tx.phase === "failed");
  const panelTxError = previousPayment || sequenceSafeHeld || (dismissibleFeedback && (sequenceOpen || sequence.feedbackDismissed))
    ? null : tx.error;
  // A stage another flow dismissed shows nothing any more.
  const sequenceSafeLost = !!sequenceSafeStage && sequenceSafeTx.phase === "idle";
  // An unproven or lost stage ends with its line: Dismiss releases its call and frees the panel.
  const sequenceSafeReleasable =
    !!sequenceSafeStage && (sequenceSafeTx.confirmationUncertain || sequenceSafeLost);
  const dismissSequenceSafeStage = () => {
    sequenceSafeTx.dismiss();
    patchSequence({ safeStage: null });
  };

  useEffect(() => {
    if (!sequenceSafeStage) return;
    if (sequenceSafeTx.stopped) {
      patchSequence({ safeStage: null, error: typeof sequenceSafeError === "string" ? sequenceSafeError : "The Safe action could not be completed." });
      return;
    }
    // An approval a Safe ran after its run ended settles as the run's earlier step.
    if (sequenceSafePhase !== "done" && sequenceSafeTx.settledStep == null) return;
    // The payment is the last step: once it ran, so did an approval batched with it.
    dispatchSequence({ type: "completed", kinds: sequenceSafeStage === "payment" ? sequenceActions.map(action => action.kind) : [sequenceSafeStage] });
    if (sequenceSafeStage === "payment") {
      patchSequence({ safeStage: null, complete: true, status: mode === "pay" ? "Payment confirmed." : signal ? "Signal sent." : "Added to the balance." });
    } else {
      patchSequence({ status: "Safe action confirmed. Refreshing approvals…" });
      void refetchAuthorization()
        .then(() => {
          patchSequence({ safeStage: null, status: "Safe action confirmed. Continue to the next payment action." });
        })
        .catch(() => {
          patchSequence({ safeStage: null, error: "The Safe action confirmed, but its updated allowance is not available yet. Try again shortly." });
        });
    }
  }, [
    mode,
    signal,
    refetchAuthorization,
    sequenceActions,
    sequenceSafeError,
    sequenceSafePhase,
    sequenceSafeTx.stopped,
    sequenceSafeTx.settledStep,
    sequenceSafeStage,
  ]);

  const busy =
    tx.phase === "simulating" ||
    tx.phase === "signing" ||
    tx.phase === "receipt" ||
    tx.phase === "held" ||
    sequenceStarted ||
    !!sequenceSafeStage;

  useEffect(() => {
    if (!sequenceOpen) return;
    const activePhase = tx.phase;
    if (activePhase === "simulating") patchSequence({ status: "Checking the reviewed wallet action…" });
    else if (activePhase === "signing") patchSequence({ status: "Confirm this action in your wallet." });
    else if (activePhase === "receipt") patchSequence({ status: `Submitted. ${RECEIPT_PENDING_LINE}` });
  }, [sequenceOpen, tx.phase]);

  const preparePaymentSequence = (): PaymentSequenceAction[] => {
    if (!address || !context || !terminalAddress) return [];
    const actions: PaymentSequenceAction[] = [];
    // One intent for what the user chose, whatever route, price, clamp or fallback the app applies.
    // Every payment to this project for this beneficiary: pay, checkout or add to balance,
    // whatever token, amount, route or cart.
    const paymentKey = payIntent({ chainId, project: projectId, beneficiary: address });
    // The keys the last release built for this payment: an attempt it left unresolved still holds it.
    // A signal has no older release to recover from.
    const paymentLegacy = mode === "signal" ? [] : legacyPayKeys({
      mode, chainId, projectId, hook: shop?.hook, amount: debouncedAmount, token: context.token,
      cart, checkoutReady: !!tiers, beneficiary: address, memo: memo.trim(),
    });
    const approval = (spender: Address, approved: bigint, label: string): PaymentSequenceCall => ({
      kind: "token-approval",
      label,
      request: buildErc20ApproveRequest({ chainId, token: context.token, spender, amount: approved }),
      intent: approvalIntent(paymentKey, { step: "token-approval", token: context.token, spender }),
    });
    // An unread plan is not assumed away: the exact approval works for every wallet.
    const plan: Erc20PayAuthorizationPlan | null = isNative || signal
      ? null
      : authorizationPlan ?? { kind: "approve", spender: approvalSpender!, amount: amountRaw };
    if (plan?.kind === "permit2") {
      // The signature comes first: declining it costs nothing and leaves no approval behind.
      actions.push({ kind: "payment-authorization", label: "Authorize the payment (free signature)" });
      if (plan.needsTokenApproval) {
        actions.push(approval(PERMIT2_ADDRESS, maxUint256, `Let Permit2 move your ${symbol} (one time)`));
      }
    } else if (plan?.kind === "approve") {
      actions.push(approval(plan.spender, plan.amount, `Approve ${symbol} access`));
    }
    let paymentRequest: TxRequest;
    if (signal) {
      // Nothing moves: the terminal records a payment of 0 with the note, which mints nothing.
      const request = buildPayTx({
        chainId,
        terminal: terminalAddress,
        projectId: BigInt(projectId),
        token: context.token,
        amount: 0n,
        beneficiary: address,
        minReturnedTokens: 0n,
        memo: sentMemo || undefined,
      });
      paymentRequest = {
        chainId,
        address: request.address,
        abi: request.abi,
        functionName: request.functionName,
        args: request.args as unknown as readonly unknown[],
        value: request.value,
        label: "Signal support",
      };
    } else if (mode === "pay") {
      const request = buildPayTx({
        chainId,
        terminal: terminalAddress,
        projectId: BigInt(projectId),
        token: context.token,
        amount: amountRaw,
        beneficiary: address,
        minReturnedTokens: minReturned,
        memo: sentMemo || undefined,
        metadata: prepared?.metadata,
      });
      paymentRequest = {
        chainId,
        address: request.address,
        abi: request.abi,
        functionName: request.functionName,
        args: request.args as unknown as readonly unknown[],
        value: request.value,
        label: "Pay project",
      };
    } else {
      paymentRequest = buildAddToBalanceRequest({
        chainId,
        terminal: terminalAddress,
        projectId: BigInt(projectId),
        token: context.token,
        amount: amountRaw,
        memo: sentMemo,
      });
    }
    actions.push({
      kind: "payment",
      label:
        mode === "pay" ? "Execute the payment" : signal ? "Send the signal" : "Add to the project balance",
      request: paymentRequest,
      // Its minimum re-quotes and its route may change on retry: held by what the user chose.
      intent: paymentKey,
      legacy: paymentLegacy,
    });
    return actions;
  };

  // One guard for the Pay button and for submit, which re-enters after a
  // queued preparation: whatever changed meanwhile still blocks the review.
  const formClosed =
    droppedToken !== null ||
    amountTooFine ||
    !pairCheck.linked ||
    notStarted ||
    surfaceError ||
    // An unverified project is never paid: its protocol decides what a payment must carry.
    ((mode === "pay" || signal) && !identity.isSuccess) ||
    terminalBlocked ||
    addBalanceViaRouter ||
    (surface?.pausePay && (mode === "pay" || signal));
  const formBlocked = busy || formClosed;
  const canQuoteShopPayment = mode === "pay" && !formClosed && !insufficientBalance &&
    amount === debouncedAmount && (amountRaw > 0n || cartCount > 0) && canAddNft && !inventory.isError &&
    !shopRoutesLoading && !shopRoutesFailed && shopMatchesToken && context && !context.viaRouter &&
    surface?.terminals.some(t => isAddressEqual(t, context.terminal));
  const suggestionReady = canQuoteShopPayment && amountRaw > 0n && !busy && !sequenceOpen && !shopCreditsLoading && !shopCreditsFailed &&
    (cartCount === 0 || usingTypedBudget);
  const suggestion = useMemo(() => {
    if (!suggestionReady || !shop || !selectedShopRoute?.pricePerUnit) return null;
    return shopCartSuggestion(shop.tiers, {
      payment: amountRaw, pricePerUnit: selectedShopRoute.pricePerUnit, pricingDecimals: shop.pricing.decimals,
      credits: shopCredits, preventOverspending: inventoryShop?.configFlags?.preventOverspending, selected: cart,
    });
  }, [suggestionReady, shop, selectedShopRoute, amountRaw, shopCredits, inventoryShop, cart]);
  const quantities = suggestion ?? {};
  const offered = suggestion && shop ? shop.tiers.filter(tier => quantities[tier.id]) : [];
  const acceptOffered = (id: number) => {
    if (!shop) return;
    setQuantity(id, (cart[id] ?? 0) + quantities[id], undefined, shop.hook);
    setTypedBudgetScope(budgetScope);
  };
  const additionalPayment = usingTypedBudget && cartHere && nftReady && shopMatchesToken &&
    amount === debouncedAmount && amountRaw > cartTotalInToken
      ? `${formatUnits(amountRaw - cartTotalInToken, decimals)} ${symbol}`
      : undefined;
  const suggestionAmountError = usingTypedBudget && cartHere && shop && nftReady && shopMatchesToken &&
    selectedShopRoute?.pricePerUnit && amount === debouncedAmount &&
    (amountRaw < cartTotalInToken || (inventoryShop?.configFlags?.preventOverspending !== false &&
      shopPaymentValue(amountRaw, selectedShopRoute.pricePerUnit, shop.pricing.decimals) + shopCredits !== cartTotal))
      ? offered.length ? "Add the remaining suggested items or adjust the amount to pay for your selection."
        : "The payment no longer fits these items. Adjust the amount or edit your cart."
      : null;
  const cartBlocked = !!suggestionAmountError || mode === "pay" && shopCheckoutBlocked({
    count: cartCount,
    routesLoading: shopRoutesLoading,
    creditsLoading: shopCreditsLoading,
    creditsFailed: shopCreditsFailed,
    matchesToken: shopMatchesToken,
    collectionActive: nftReady,
  });
  // The hook adds the fresh payment less the full price of the selected items. Existing
  // credits can fund a mint, but never count as newly earned. Routers and arbitrary
  // transfer-tax tokens do not guarantee how much the terminal actually receives.
  const shopCreditChange = canQuoteShopPayment && !cartBlocked && currentQuote && prepared?.type === "multi" &&
    isAddressEqual(prepared.terminal, context.terminal) && (isNative || isCanonicalUsdc(context.token, chainId)) &&
    shop && selectedShopRoute?.pricePerUnit
      ? shopPaymentValue(amountRaw, selectedShopRoute.pricePerUnit, shop.pricing.decimals) - cartTotal : 0n;
  const allowsCredit = inventoryShop?.configFlags?.preventOverspending === false;
  const earnedCreditLabel = allowsCredit && shopCreditChange > 0n && shop
    ? `${formatUnits(shopCreditChange, shop.pricing.decimals)} ${shop.pricing.symbol}`
    : null;
  const shopCreditApplied = shopCreditChange < 0n && -shopCreditChange <= spendableShopCredit &&
    (allowsCredit || -shopCreditChange === shopCredits) ? -shopCreditChange : 0n;
  const cartKey = mode === "pay" ? tierIds.join(",") : "";
  /** Every item is covered by shop credit: a payment of nothing that still mints them. */
  const creditOnlyCheckout = mode === "pay" && cartCount > 0 && nftReady && cartAmountDue === 0n &&
    (!usingTypedBudget || parsedAmount === 0n);

  // The last check before the wallet: the same guards, the payment's preparation
  // settled and unchanged, and the form still saying what was reviewed. Read live,
  // since a review or simulation can outlast a refresh or an edit. Age alone never
  // blocks: an older minimum still protects the payer, at worst by reverting.
  const writeState = useRef<(reviewed: ReviewedPayment) => void>(() => {});
  writeState.current = (reviewed) => {
    const unchanged =
      reviewed.mode === mode &&
      reviewed.terminal === terminalAddress &&
      reviewed.token === context?.token &&
      reviewed.amountRaw === amountRaw &&
      amount === debouncedAmount &&
      reviewed.cartKey === cartKey && reviewed.additionalPayment === additionalPayment &&
      (reviewed.collection?.toLowerCase() ?? null) === (mode === "pay" ? checkoutCollection?.toLowerCase() ?? null : null);
    const preparedFresh =
      mode !== "pay" ||
      (!!prepared &&
        !previewError &&
        !previewLoading &&
        !previewIsPrevious &&
        prepared.minimumBasis === reviewed.minimumBasis &&
        !!prepared.quoteFailed === reviewed.quoteFailed &&
        prepared.metadata === reviewed.metadata &&
        prepared.minReturnedTokens === reviewed.minReturned);
    const identityReady = mode !== "pay" || (!nativeMarket && identity.isSuccess);
    if (formClosed || cartBlocked || !identityReady || !unchanged || !preparedFresh) {
      throw new ReviewLineError(PAYMENT_CHANGED);
    }
  };

  const submit = () => {
    if (mode === "pay" && (nativeMarket || !identity.isSuccess)) return;
    track("Pay Clicked", { mode, chain: chainName(chainId), token: symbol, items: cartCount > 0, signed_in: isConnected });
    if (!isConnected) {
      openSignIn();
      return;
    }
    if (!address || formBlocked || cartBlocked || mediaPending) return;
    // The amount sent is the one prepared, which trails the input by its
    // debounce. Prepare what is typed now, then continue once that is ready.
    if (amount !== debouncedAmount) {
      setDebouncedAmount(amount);
      patchSequence({ submitWhenFresh: true });
      return;
    }
    if (
      !context ||
      !terminalAddress ||
      (amountRaw <= 0n && !creditOnlyCheckout && !signal)
    ) {
      return;
    }
    // A quote older than the query's staleTime is refetched first; the effect
    // below re-enters once the refreshed quote is in. A live quote is used as is.
    if (mode === "pay" && previewIsStale) {
      patchSequence({ submitWhenFresh: true });
      void refetchPreview();
      return;
    }
    let actions: PaymentSequenceAction[]
    try {
      // An unhandled builder throw here surfaced as a dead click.
      actions = preparePaymentSequence();
    } catch (reason) {
      patchSequence({
        error: reason instanceof Error
          ? reason.message
          : "This payment could not be prepared. Check the amount and try again.",
        open: true,
      });
      return;
    }
    if (!actions.length) return;
    const splitRows = mode === "pay" && checkoutCollection && amountRaw > 0n ? selectedCartRows.filter(row => row.splitPercent > 0) : [];
    const itemSplitNote = splitRows.length > 0
      ? {
          label: splitRows.every(row => row.category === COMMUNITY_CATEGORY) ? "Poster share" : "Item split",
          value: splitRows.map(row => {
            const share = `${+(row.splitPercent / 1e7).toFixed(2)}%`;
            const dest = row.category === COMMUNITY_CATEGORY ? "the item’s split recipient" : "item recipients";
            const basis = shopCreditApplied > 0n ? "up to " + share + " of the fresh payment" : share + (splitRows.length === 1 && selectedCartRows.length === 1 ? " of the sale" : ` of ${row.name}`);
            return `${basis} goes to ${dest}`;
          }).join(", "),
        }
      : undefined;
    dispatchSequence({
      type: "prepared",
      actions,
      summary: {
        receiptContext: {
          chainId, projectId, projectName, payer: address, beneficiary: address, terminal: terminalAddress,
          viaRouter: mode === "pay" && (prepared?.type === "router" || context.viaRouter),
          mode, amountRaw, decimals, symbol, token: context.token, projectToken: projectToken?.address, projectTokenLabel,
          hook: mode === "pay" && nftStatus === "active" ? shop?.hook : undefined,
          pricing: shop?.pricing, memo: sentMemo, collection: mode === "pay" ? checkoutCollection : null,
          items: checkoutCollection ? selectedCartRows.map(({ tierId, name, image, quantity }) => ({ tierId, name, image, quantity })) : [],
        },
        amountRaw, minReturned, minimumBasis: mode === "pay" ? prepared?.minimumBasis : undefined,
        account: address, mode, terminal: terminalAddress, token: context.token,
        cartKey, additionalPayment, itemSplitNote, collection: mode === "pay" ? checkoutCollection : null,
        metadata: mode === "pay" ? prepared?.metadata : undefined, payment: paymentInputs,
        slippageBps: slippageBps !== undefined ? BigInt(slippageBps) : PAY_DEFAULT_SLIPPAGE_BPS,
        quoteFailed: mode === "pay" && !!prepared?.quoteFailed,
      },
    });
  };

  useEffect(() => {
    if (!submitWhenFresh) return;
    if (previewError || (typeof submitWhenFresh === "string" && (mode !== "pay" || paymentInputs !== submitWhenFresh))) {
      patchSequence({ submitWhenFresh: false });
      return;
    }
    if (!previewReady || (mode === "pay" && previewIsStale)) return;
    patchSequence({ submitWhenFresh: false });
    submit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [submitWhenFresh, previewReady, previewIsStale, previewError, mode, paymentInputs]);

  // The payment's own summary: shown on its progress, and first in its review.
  const reviewedItems = sequenceSummary?.receiptContext.items ?? [];
  const itemLines = reviewedItems.map(item => `${item.quantity} ${item.name}`);
  const itemImages = reviewedItems.map(item => item.image ?? null);
  const reviewedReturnLabel = tokenReturnLabel(sequenceSummary);
  const summaryRows: ReviewContextRow[] = [
    {
      label: "Send",
      value: `${formatUnits(sequenceSummary?.amountRaw ?? amountRaw, decimals)} ${tokenLabels[tokenIndex] ?? symbol}`,
      strong: true,
    },
    ...(sequenceSummary?.additionalPayment ? [{ label: "Additional project payment", value: sequenceSummary.additionalPayment }] : []),
    { label: "On", value: chainName(chainId) },
    ...(mode === "pay" && sequenceSummary
      ? [{ label: reviewedReturnLabel, value: `${formatTokenMinimum(sequenceSummary.minReturned)} ${projectTokenLabel}`, strong: true }]
      : []),
    ...(sequenceSummary?.itemSplitNote ? [sequenceSummary.itemSplitNote] : []),
    ...(sequenceSummary ? [{ label: "Beneficiary", value: sequenceSummary.account, mono: true }] : []),
    // The note reads as written, with its picture, never as the link the memo carries.
    ...(sentMemo ? [{ label: "Note", value: memo.trim(), ...(media?.uri ? { image: media.preview } : {}) }] : []),
  ];
  // Bought items come with the tokens: they sit under what the payer gets, on the progress and in the review.
  const withItems = (label: string) => itemLines.length > 0 && label === reviewedReturnLabel;
  const sequenceRows: TxConfirmRow[] = summaryRows.map(row => withItems(row.label)
    ? { ...row, value: <>{row.value}<ItemArtLines lines={itemLines} images={itemImages} /></> }
    : row);
  const sequenceContext: (ReviewContextRow & ItemArtRow & { notice?: boolean })[] = [
    ...summaryRows.map(row => withItems(row.label) ? { ...row, lines: itemLines, lineImages: itemImages } : row),
    ...(mode === "pay" && sequenceSummary?.quoteFailed ? [{ label: "Quote", value: PAY_QUOTE_FAILED_MESSAGE }] : []),
    ...(noticeView.notice ? [{ label: "Project notice", value: noticeView.notice, notice: true }] : []),
  ];

  const runPaymentSequence = async () => {
    if (mode === "pay" && (nativeMarket || !identity.isSuccess)) return;
    const reviewed = sequenceSummary;
    const account = reviewed?.account;
    if (
      !reviewed ||
      !address ||
      !account ||
      !context ||
      !terminalAddress ||
      !publicClient ||
      !sequenceActions.length ||
      sequenceStarted ||
      // A submitted-but-unconfirmed payment must never be re-sent.
      sequencePending
    ) return;
    patchSequence({ started: true, error: null, runEnded: false });
    setRetrySlippageBps(null);
    // Each send refuses another account on its own; checking before each step
    // also says so here, where a refused send would read as a cancelled one.
    const stillReviewed = () =>
      assertReviewedAccountConnected(account, getAccount(wagmiConfig).address);
    const actionOf = (kind: PaymentSequenceAction["kind"]) =>
      sequenceCompletedKinds.includes(kind)
        ? undefined
        : sequenceActions.find(action => action.kind === kind);
    // An NFT purchase is refused unless the chain says, now, that payments still mint from the
    // reviewed collection: read from the chain before every signature, approval and payment, never
    // from a cached answer. A payment that buys no NFT reads nothing.
    const nftAuthority = async (collection: Address | null) => {
      if (!collection) return;
      try {
        await assertActiveNftCollection(publicClient, { chainId, projectId, isRevnet, collection });
      } catch (refused) {
        // The form reads the change too, so the cart says why it can no longer be bought.
        void queryClient.invalidateQueries({ queryKey: [NFT_AUTHORITY_QUERY, chainId, projectId] });
        throw refused;
      }
    };
    try {
      stillReviewed();
      if (mode === "pay") {
        const liveInventory = await getProjectNftInventory(publicClient, {
          chainId, projectId: BigInt(projectId), isRevnet, tierLimit: 1,
        });
        if (liveInventory?.protocol === 'defifa') {
          throw new ReviewLineError('Defifa payments are not supported by this form.');
        }
      }
      const paymentAction = actionOf("payment");
      if (paymentAction?.kind !== "payment") {
        throw new ReviewLineError("The reviewed payment action is unavailable.");
      }
      // An approval that confirmed after its run ended is not asked for again.
      const reviewedApproval = actionOf("token-approval");
      let tokenApproval = reviewedApproval?.kind === "token-approval" ? reviewedApproval : undefined;
      let payment: PaymentSequenceCall = paymentAction;
      const signs = sequenceActions.some(action => action.kind === "payment-authorization");
      if (tokenApproval || signs) {
        const { data: current } = await refetchAuthorization();
        if (current?.kind === "none") {
          // The entry is approved already: the payment goes as reviewed, with nothing to sign.
          tokenApproval = undefined;
        } else if (signs) {
          // A wallet that turned out to be a contract cannot sign this: the payment is reviewed again.
          if (current?.kind !== "permit2") throw new ReviewLineError(PAYMENT_CHANGED);
          if (!current.needsTokenApproval) tokenApproval = undefined;
          const kept = signedAuthorization.current;
          let signed = kept?.reviewed === reviewed && permit2PayAuthorizationReusable(kept.signed, current.authorization, account)
            ? kept.signed
            : null;
          if (!signed) {
            stillReviewed();
            writeState.current(reviewed);
            patchSequence({ status: "Sign the payment authorization in your wallet. It is free." });
            signed = await signPayAuthorization(current.authorization, account, async () => {
              await nftAuthority(reviewed.collection);
              writeState.current(reviewed);
            });
            signedAuthorization.current = { reviewed, signed };
          }
          stillReviewed();
          writeState.current(reviewed);
          dispatchSequence({ type: "completed", kinds: ["payment-authorization"] });
          // The payment carries the signed allowance in its metadata, its last argument.
          const args = [...(paymentAction.request.args as readonly unknown[])];
          args[args.length - 1] = withPayAuthorization(args.at(-1) as Hex | undefined, signed);
          payment = { ...paymentAction, request: { ...paymentAction.request, args } };
        }
      }
      const steps = [...(tokenApproval ? [tokenApproval] : []), payment];
      const batchedBySafe = steps.length > 1 && isSafeConnection(wagmiConfig);
      await nextUiPaint();
      patchSequence({ status: mode === "pay" ? "Review the payment." : signal ? "Review the signal." : "Review adding to the balance." });
      runCalls.current = {
        account,
        // The approval and the payment are one review: the payment simulates on the approval's receipt block.
        // Core holds a Safe batch under its first call's key: the whole batch is the payment, held by the
        // payment's own key, so paying again another way waits on it.
        calls: steps.map((action, index) => ({ ...reviewedCall(action.request, {
          intent: (batchedBySafe ? payment : action).intent,
          legacy: (batchedBySafe ? payment : action).legacy,
          ...(index > 0 ? {} : { simulationBlockNumber: approvalBlock }),
        }), ...(reviewed.collection ? { nftCollection: reviewed.collection } : {}) })),
        context: sequenceContext,
        // An approval and its payment resume as one action after a reload.
        scope: `jbm:pay:${chainId}:${projectId}:${reviewed.terminal}:${reviewed.token}`,
        // A Safe takes the approval and the payment as one proposal, signed once and run together.
        batch: true,
        // Core awaits this right before each step's wallet request, the payment after an approval
        // included, then checks the reviewed form and account once more.
        beforeWallet: () => nftAuthority(reviewed.collection),
        // Recover the identity from the saved payment, even when reopened from a plain contribution.
        savedBeforeWallet: calls => nftAuthority(savedCheckoutCollection(calls.at(-1), reviewed.collection, payment.legacy)),
        assertWriteState: () => writeState.current(reviewed),
      };
      // Display metadata stays in memory: embedding inline NFT artwork in a saved call could exhaust its journal.
      reviewedReceipt.current = { call: runCalls.current.calls.at(-1)!, context: reviewed.receiptContext };
      // The payment is the run's last step, so a run of fewer calls is the payment alone.
      const paid = await run.start(sequenceActions);
      // The kinds of the run's calls: a saved run continues with its own.
      const kinds = paid ? sequenceActions.slice(paid.shown(0)).map(action => action.kind) : [];
      if (!paid) {
        writeState.current(reviewed);
        // Its line, its retry and a held payment's "do not send again" come from the run's own state.
        patchSequence({ status: null, runEnded: true });
        return;
      }
      if (paid.status === "proposed") {
        // A Safe takes every step as one proposal: it settles as the payment. A resumed run proposes its steps one by one.
        const { batched } = paid;
        const stage = batched ? "payment" : kinds[paid.step] ?? "payment";
        patchSequence({ safeStage: stage, status: batched
          ? "Approval and payment proposed to your Safe as one batch. Execute it there to finish."
          : stage === "token-approval"
            ? "Approval proposed to your Safe. Execute it there before continuing."
            : "Payment proposed to your Safe. Execute it there to finish." });
        return;
      }
      if (kinds.length > 1 && paid.receipts.length > 1) setApprovalBlock(paid.receipts[0]?.blockNumber);
      dispatchSequence({ type: "completed", kinds });
      patchSequence({ complete: true, status: mode === "pay" ? "Payment confirmed." : signal ? "Signal sent." : "Added to the balance." });
    } catch (reason) {
      patchSequence({ status: null });
      // A payment that changed during review, or whose account did, says so; otherwise the revert's own reason, when known.
      let changed: string | null = reason instanceof Error && reason.message === PAYMENT_CHANGED ? PAYMENT_CHANGED : null;
      try {
        stillReviewed();
      } catch (switched) {
        changed = switched instanceof Error ? switched.message : PAYMENT_CHANGED;
      }
      patchSequence({ error: changed ?? (reason instanceof Error ? reason.message : "The payment could not be completed.") });
    } finally {
      patchSequence({ started: false });
    }
  };

  /** Prepare the payment again, with the tolerance the payer chose when given, and review it from the start. */
  const reviewAgain = (bps: number | null) => {
    if (!sequenceSummary) return;
    if (bps !== null) setPayerSlippage({ bps, payment: sequenceSummary.payment });
    // Every review again quotes afresh, even at a tolerance quoted moments ago.
    void queryClient.invalidateQueries({ queryKey: ["prepareUserPay"] });
    run.clear();
    setRetrySlippageBps(null);
    dispatchSequence({ type: "closed", submitWhenFresh: sequenceSummary.payment });
  };

  const startNewPayment = async () => {
    if (!previousPayment || !sequenceSummary || restartingPayment.current) return;
    restartingPayment.current = sequenceSummary;
    try {
      if (paymentInputs !== sequenceSummary.payment) throw new ReviewLineError(PAYMENT_CHANGED);
      assertReviewedAccountConnected(sequenceSummary.account, getAccount(wagmiConfig).address);
      await previousPayment.acknowledge();
      if (restartingPayment.current !== sequenceSummary) return;
      assertReviewedAccountConnected(sequenceSummary.account, getAccount(wagmiConfig).address);
      setPayerSlippage(null);
      reviewAgain(null);
    } catch (reason) {
      if (restartingPayment.current === sequenceSummary) {
        patchSequence({ error: reason instanceof Error ? reason.message : "Couldn’t start a new payment." });
      }
    } finally {
      if (restartingPayment.current === sequenceSummary) restartingPayment.current = null;
    }
  };

  const reset = () => {
    run.clear();
    setSentContext(null);
    setSubmittedPayment(null);
    reviewedReceipt.current = null;
    setRecoveredReceipt(null);
    setApprovalBlock(undefined);
    dispatchSequence({ type: "reset" });
    setRetrySlippageBps(null);
    setPayerSlippage(null);
    setTypedBudgetScope(null);
    setAmount("");
    setDebouncedAmount("");
    setMemo("");
    removeMedia();
  };

  const handledCheckouts = useRef(new Set<string>());
  useEffect(() => {
    if (!paid || !paymentContext?.collection || !paymentContext.items.length || !finalHash) return;
    const execution = `${paymentContext.chainId}:${finalHash}`;
    if (handledCheckouts.current.has(execution)) return;
    handledCheckouts.current.add(execution);
    if (chainId === paymentContext.chainId) clearCart({ collection: paymentContext.collection, items: paymentContext.items });
  }, [paid, paymentContext, finalHash, chainId, clearCart]);

  // An approval whose run ended before it settled can confirm later: it counts as done, and the payment continues.
  useEffect(() => {
    if (!paymentRunEnded || tx.settledStep == null || tx.lastStepSent) return;
    dispatchSequence({ type: "completed", kinds: ["token-approval"] });
    patchSequence({ runEnded: false, status: "Approval confirmed. Continue to the payment." });
    void refetchAuthorization();
  }, [paymentRunEnded, tx.settledStep, tx.lastStepSent, refetchAuthorization]);

  // ---- Success view ----
  if (finalHash && paymentContext && !paid) {
    const url = explorerTxUrl(paymentContext.chainId, finalHash);
    const readingPayment = !receipt && recoveredReceipt?.hash !== finalHash;
    return <div className="space-y-3 text-sm">
      {readingPayment ? <PaymentProcessingArtwork /> : null}
      <p role="status" className={readingPayment ? "text-center" : undefined}>{receipt?.status === "reverted" ? "Transaction reverted." :
        recoveredReceipt?.hash === finalHash ? "The transaction receipt is unavailable." : "Reading the transaction receipt…"}</p>
      {url && <a className="underline" href={url} target="_blank" rel="noopener noreferrer">View transaction</a>}
      <button className="btn-secondary ml-3 min-h-11 px-4" onClick={reset}>Done</button>
    </div>;
  }
  if (paid && paymentContext?.mode === "pay") {
    return <ReviewedPaymentReceipt context={paymentContext} receipt={receipt} onDone={reset} />;
  }
  if (paid) {
    // A signal or an add to balance gets the payment's receipt, with its own words.
    const context = paymentContext;
    return (
      <ProjectPaymentReceipt
        kind={context?.mode === "signal" ? "signal" : "addbalance"}
        projectName={context?.projectName ?? projectName}
        chainId={context?.chainId ?? chainId}
        paidAmount={context && context.mode !== "signal" ? `${formatUnits(context.amountRaw, context.decimals)} ${context.symbol}` : undefined}
        txHash={tx.hash ?? undefined}
        onDone={reset}
      />
    );
  }

  const switchChain = (value: string) => {
    const next = chains.find(([cid]) => cid === Number(value));
    if (!next) return;
    setDeployment({
      chainId: next[0] as JBChainId,
      projectId: next[1],
    });
  };
  // A signal costs only gas, so it goes where gas is cheapest: Arbitrum, else another L2 the project is on.
  const supportWithoutPaying = () => {
    setMode("signal");
    const l2 = SIGNAL_CHAIN_ORDER.find(cid => chains.some(([linked]) => linked === cid));
    if (l2 && l2 !== chainId && (l2 === 42161 || l2 === 421614 || !SIGNAL_CHAIN_ORDER.includes(chainId))) switchChain(String(l2));
  };
  // Items waiting on another of this project's chains, until the payer goes back or empties them.
  const otherChainCart = chains
    .map(([cid]) => ({ chainId: cid, count: countsByChain[cid] ?? 0 }))
    .find(other => other.chainId !== chainId && other.count > 0);

  const addBalanceAction = <button type="button" className="btn-secondary px-4 py-2" disabled={busy} onClick={() => setMode('addbalance')}>Add to balance</button>;
  if (mode === 'pay' && nativeMarket && !pairCheck.linked) {
    return pairCheck.line ? <p role="alert" className="text-sm text-red-600">{pairCheck.line}</p> : <ProjectPayPanelSkeleton embedded />;
  }
  if (mode === 'pay' && nativeMarket && inventory.data?.protocol === 'defifa') {
    return <div className="space-y-4"><DefifaCheckout chainId={chainId} projectId={projectId} projectName={projectName} shop={inventory.data} />{addBalanceAction}</div>;
  }
  if (mode === 'pay' && nativeMarket) {
    const failed = inventory.isError || (inventory.isSuccess && inventory.data?.protocol !== 'defifa');
    if (!failed) return <ProjectPayPanelSkeleton embedded />;
    return <div className="space-y-2 text-sm text-smoke-600">
      <p>Could not read Defifa NFT tiers.</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn-secondary px-4 py-2" onClick={() => void inventory.refetch()}>Try again</button>
        {addBalanceAction}
      </div>
    </div>;
  }

  // One line for every read Pay refuses without. The verdict waits while a read is being tried again.
  const payDetailsFailed = surfaceError || (mode === "pay" && identity.isError);
  const payDetailsRetrying = surfaceFetching || identity.isFetching;
  const retryPayDetails = () => {
    if (surfaceError) void refetchSurface();
    if (identity.isError) void identity.refetch();
  };

  const hasShopItems = !!shop && shop.tiers.length > 0;
  // A plain payment the project takes now, whatever becomes of the items.
  const contributionOpen = mode === "pay" && !!surface && !surfaceError && identity.isSuccess &&
    pairCheck.linked && !notStarted && !surface.pausePay && !terminalBlocked;
  const clearCartAndPay = () => {
    setTypedBudgetScope(null);
    // The digits were the items' total: gone before the payment becomes a plain one.
    setAmount("");
    setDebouncedAmount("");
    clearCart();
  };
  const nftChain = chainName(chainId);
  // What the payer is told once items cannot be bought here. A failed read is never a verdict.
  const nftNotice = mode !== "pay" || (!hasShopItems && cartCount === 0) ? null : nftStatus === "unreadable" ? (
    <p role="alert" className="text-xs leading-relaxed text-red-600">
      Couldn&apos;t check whether NFT purchases are available on {nftChain}.{" "}
      <button
        type="button"
        disabled={authority.isFetching}
        onClick={() => void authority.refetch()}
        className="font-medium underline underline-offset-2 disabled:opacity-60"
      >
        Try again
      </button>
    </p>
  ) : nftStatus === "inactive" ? (
    <p role="status" className="text-xs leading-relaxed text-smoke-700">
      NFT purchases are unavailable on {nftChain}.{contributionOpen ? " This payment won’t mint an NFT." : ""}
    </p>
  ) : nftStatus === "active" && cartCount > 0 && !cartHere ? (
    <p role="status" className="text-xs leading-relaxed text-smoke-700">
      The items in your cart are no longer sold on {nftChain}.
    </p>
  ) : nftStatus === "checking" && cartCount > 0 && inventoryShop ? (
    <p role="status" className="text-xs leading-relaxed text-smoke-700">
      Checking whether NFT purchases are available on {nftChain}…
    </p>
  ) : null;
  const nftRecovery = cartStranded && (nftRoutes.length > 0 || contributionOpen) ? (
    <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs">
      {nftStatus === "inactive" && !nftRoutesFailed && nftRoutes.map((route) => (
        <button
          key={route}
          type="button"
          disabled={busy}
          onClick={() => switchChain(String(route))}
          className="font-medium underline underline-offset-2 disabled:opacity-60"
        >
          Choose these items on {chainName(route)}
        </button>
      ))}
      {contributionOpen ? (
        <button
          type="button"
          disabled={busy}
          onClick={clearCartAndPay}
          className="font-medium underline underline-offset-2 disabled:opacity-60"
        >
          Clear cart and pay project
        </button>
      ) : null}
    </div>
  ) : null;
  const shopCheckoutNotice = mode !== "pay" || !hasShopItems || cartCount === 0 || !nftReady ? null : shopRoutesLoading ? (
    <Skeleton
      className="mt-2 h-3 w-40 rounded"
      role="status"
      aria-label="Loading checkout currencies"
    />
  ) : supportedShopContextIndexes.length === 0 ? (
    <p className="mt-1 text-xs leading-relaxed text-red-600">
      {shopRouteCheckFailed
        ? `Couldn't check which payment tokens have a price feed for these items on ${chainName(chainId)}. Try again in a moment.`
        : `No directly accepted payment token has a verified price feed for these items on ${chainName(chainId)}.`}
    </p>
  ) : !shopMatchesToken ? (
    <p className="mt-1 text-xs leading-relaxed text-smoke-700">
      Switching to a supported checkout currency…
    </p>
  ) : null;

  // The owner's items lead; items the community added follow in a row of their own, ranked by contribution.
  const shopRows = splitCommunityTiers(shop?.tiers ?? []);
  const shopCard = (tier: (typeof shopRows.own)[number], rank?: number) => {
                // Items chosen in another collection are not these, whatever IDs they share.
                const qty = cartHere ? cart[tier.id] ?? 0 : 0;
                const soldOut = !tier.unlimited && tier.remaining === 0;
                const cap = tier.unlimited ? 99 : tier.remaining;
                const item = {
                  tierId: tier.id,
                  name: tier.name ?? undefined,
                  image: tier.image ?? undefined,
                };
                return (
                  <NftCheckoutCard key={tier.id} tierId={tier.id} name={tier.name ?? `Item #${tier.id}`} image={tier.image} qty={qty}
                    priceLabel={shopPriceLabel(tier, shop!.pricing)}
                    soldOut={soldOut} busy={busy} canAdd={canAddNft && qty < cap} rank={rank}
                    onSelect={() => {
                      if (!canAddNft) return;
                      if (mode !== "pay") {
                        // A balance deposit's digits do not belong to the item purchase.
                        setAmount("");
                        setDebouncedAmount("");
                        setMode("pay");
                      }
                      setQuantity(tier.id, 1, item, shop!.hook);
                    }} />
                );
  };

  return (
    <div className="-mt-3">
      {hasShopItems ? (
        <OverviewShopPreview>
          <section aria-label="Shop">
            <div className="flex items-center justify-between gap-3">
              <h2 className="font-agrandir text-xl font-medium">Shop</h2>
              <button
                type="button"
                onClick={() => {
                  replaceProjectTabHash("#shop");
                }}
                className="text-xs font-medium text-bluebs-600 hover:underline"
              >
                See all
              </button>
            </div>
            {shopRows.own.length > 0 ? (
              <div className="mt-2 flex gap-2 overflow-x-auto pb-3 *:w-32 sm:*:w-36">
                {shopRows.own.slice(0, NFT_CHECKOUT_PREVIEW_PAGE_SIZE).map(tier => shopCard(tier))}
              </div>
            ) : null}
            {shopRows.community.length > 0 ? (
              <>
                <h3 className="mt-1 text-sm font-medium text-smoke-700">Community added</h3>
                <div className="mt-2 flex gap-2 overflow-x-auto pb-3 *:w-32 sm:*:w-36">
                  {shopRows.community.slice(0, NFT_CHECKOUT_PREVIEW_PAGE_SIZE).map((tier, index) => shopCard(tier, index + 1))}
                </div>
              </>
            ) : null}
          </section>
        </OverviewShopPreview>
      ) : null}
      {shopCheckoutNotice ? (
        <div className="mb-3">{shopCheckoutNotice}</div>
      ) : null}
      {nftNotice || nftRecovery ? (
        <div className="mb-3">
          {nftNotice}
          {nftRecovery}
        </div>
      ) : null}

      {/* Mode on chain — subtle underlined text dropdowns (website/ parity) */}
      <div
        className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-base text-smoke-700"
      >
        <TextSelect
          value={mode}
          onChange={(v) => {
            if (v === "addbalance" && cartCount > 0) {
              setAmount("");
              setDebouncedAmount("");
            }
            setMode(v as "pay" | "addbalance" | "signal");
          }}
          disabled={busy}
          ariaLabel="Payment mode"
          options={[
            { value: "pay", label: nativeMarket ? "NFTs" : "Pay" },
            {
              value: "addbalance",
              label: "Add to balance",
              selectedLabel: "Add",
            },
            { value: "signal", label: "Signal" },
          ]}
        />
        <span>on</span>
        {chains.length > 1 ? (
          <TextSelect
            value={String(chainId)}
            onChange={switchChain}
            disabled={busy}
            ariaLabel="Chain"
            options={chains.map(([cid]) => ({
              value: String(cid),
              label: payChainName(cid as JBChainId),
            }))}
          />
        ) : (
          <span className="whitespace-nowrap">{payChainName(chainId)}</span>
        )}
      </div>
      {mode === "addbalance" ? (
        <p className="mt-1.5 text-xs leading-relaxed text-smoke-700">
          Adds to the project balance. You get no {projectTokenLabel}.
        </p>
      ) : signal ? (
        <p className="mt-1.5 text-xs leading-relaxed text-smoke-700">
          Show your support without paying in.
        </p>
      ) : null}

      {/* Amount + token + pay, inline (website/ parity) */}
      <div className={signal ? "hidden" : "mt-3"}>
        <CheckoutAmountRow amount={
          <input
            type="text"
            inputMode="decimal"
            value={amount}
            onChange={(e) => {
              setTypedBudgetScope(budgetScope);
              setAmount(e.target.value);
            }}
            disabled={busy || droppedToken !== null}
            placeholder="0.00"
            aria-label="Amount"
            className={CHECKOUT_AMOUNT_INPUT_CLASS}
          />
        } currency={<>
{!surface ? (
            // The unit is unknown until the project's tokens are read: no token is implied meanwhile.
            surfaceError ? null : <Skeleton className="h-4 w-10 rounded" role="status" aria-label="Loading payment tokens" />
          ) : contexts.length > 1 || droppedToken !== null ? (
            // Valued by INDEX, not address — a token can appear direct and
            // via-router, so the option must stay in lock-step with the
            // selected context (website/ fund-loss fix).
            <TextSelect
              value={droppedToken === null ? String(tokenIndex) : ""}
              onChange={(value) => {
                setDroppedToken(null);
                const i = Number(value);
                setTokenIndex(i);
                // Remember the explicit pick so a refetch/chain-switch remaps
                // to this exact token instead of snapping back to list[0].
                const picked = contexts[i];
                if (picked) pickedRef.current = pickedPayToken(picked, chainId, payTokenKey);
                setTokenTouched(true);
              }}
              disabled={busy}
              ariaLabel="Payment token"
              className="relative flex shrink-0 items-center gap-1 text-sm font-medium text-smoke-700"
              labelClassName="max-w-36 truncate"
              selectClassName="absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
              options={[...(droppedToken === null ? [] : [{ value: "", label: "Choose token", disabled: true }]), ...contexts.map((ctx, i) => ({
                value: String(i),
                label: tokenLabels[i],
                disabled:
                  cartCount > 0 && nftReady && !shopRoutes?.[payTokenKey(ctx)]?.supported,
              }))]}
            />
          ) : (
            <span className="flex shrink-0 items-center text-sm font-medium text-smoke-700">
              {symbol}
            </span>
          )}
        </>} />
        {/* Holds the balance line's height before the wallet reads, so the form never jumps. */}
        <div className="mt-1.5 flex min-h-4 items-start">
          <div className="min-w-0 flex-1 pr-3">
            {pairCheck.line ? (
              <p role="alert" className="text-xs text-error-500">{pairCheck.line}</p>
            ) : null}
            {amountUsd !== null ? (
              <p className={`text-xs text-smoke-500 ${receiptPendingClass}`}>
                About {formatUsd18(amountUsd)}
              </p>
            ) : null}
            {notStarted ? (
              <p className="text-xs text-smoke-700">
                Starts in {formatStartCountdown(startsAt - now)}.
              </p>
            ) : null}
            {insufficientBalance ? (
              <p className="text-xs text-error-500">
                You don&apos;t have enough {symbol} on {payChainName(chainId)}.
              </p>
            ) : null}
            {lowBalance ? (
              <p className="mt-0.5 text-xs text-smoke-500">
                or,{" "}
                <button
                  type="button"
                  onClick={supportWithoutPaying}
                  className="underline decoration-smoke-300 underline-offset-2 hover:text-ink"
                >
                  support
                </button>{" "}
                without paying
              </p>
            ) : null}
          </div>
          <div className="flex shrink-0 flex-col items-end gap-0.5">
            {isConnected && walletBalance !== undefined ? (
              <span className="text-xs text-smoke-700">
                Balance: {formatTokenAmount(walletBalance, decimals)}
              </span>
            ) : null}
          </div>
        </div>
      {showReceipt || (earnedCreditLabel && !offered.length) ? (
          <div className="mt-3">
            <p className="text-xs text-smoke-500">{estimateKept ? "Updating estimate…" : tokenReturnLabel(prepared)}</p>
            {showTokenAmount ? (
              <p
                aria-live="polite"
                aria-busy={receiptPending}
                className={`font-agrandir text-xl font-medium text-ink transition-opacity duration-200 ${receiptPendingClass}`}
              >
                {formatTokenMinimum(prepared.minReturnedTokens)}{" "}
                {projectTokenLabel}
              </p>
            ) : showReceipt ? (
              <Skeleton
                className="mt-1 h-7 w-28 rounded"
                role="status"
                aria-label="Calculating token return"
              />
            ) : null}
            {earnedCreditLabel && !offered.length ? (
              <p aria-live="polite" className="text-sm text-smoke-700">
                {earnedCreditLabel} of shop credits
              </p>
            ) : null}
          </div>
        ) : null}
      </div>

      {mode === "pay" && cartCount > 0 && shopCreditsFailed ? (
        <p role="alert" className="mt-4 text-sm text-red-600">
          Couldn&apos;t read your shop credit.{" "}
          <button
            type="button"
            onClick={() => void refetchShopCredits()}
            className="font-medium underline underline-offset-2"
          >
            Try again
          </button>
        </p>
      ) : null}
      {/* Selected shop items share the payment receipt shown above. */}
      {mode === "pay" && cartCount > 0 && shopFailed ? (
        <p role="alert" className="mt-4 text-sm text-red-600">
          Couldn&apos;t read this project&apos;s shop.{" "}
          <button
            type="button"
            onClick={() => void inventory.refetch()}
            className="font-medium underline underline-offset-2"
          >
            Try again
          </button>
        </p>
      ) : mode === "pay" && cartCount > 0 && !shop && shopPending ? (
        <Skeleton className="mt-4 h-16 w-full rounded-lg" role="status" aria-label="Loading your items" />
      ) : mode === "pay" && cartCount > 0 ? (
        <div className="mt-3">
          {selectedCartRows.length > 0 ? (
            <div role="group" aria-label="Selected NFTs" className="space-y-2 pb-2.5">
              {showReceipt && showTokenAmount && nftReady ? <p className="text-xs text-smoke-500">and</p> : null}
              {selectedCartRows.map((row) => (
                <NftCartLine key={row.tierId} tierId={row.tierId} name={row.name} image={row.image} quantity={row.quantity} price={row.price}
                  onRemove={() => setQuantity(row.tierId, row.quantity - 1)}
                  onAdd={() => { if (nftReady) setQuantity(row.tierId, Math.min(row.cap, row.quantity + 1), undefined, cartCollection); }}
                  removeDisabled={busy} addDisabled={busy || !nftReady || row.quantity >= row.cap} />
              ))}
              {/* Priced only while the items can be bought: a kept cart shows what was chosen, not a total. */}
              {nftReady && shop && (cartAmountDue !== cartTotal || (!shopCreditsLoading && shopCredits > 0n)) ? (
                <div className="space-y-2 border-t border-smoke-200 pt-2 text-xs">
                  {cartAmountDue !== cartTotal && cartValueLine(`${cartCount} item${cartCount === 1 ? "" : "s"}`, cartTotal)}
                  {!shopCreditsLoading && shopCredits > 0n && (
                    shopCreditApplied > 0n
                      ? cartValueLine("Shop credit applied", shopCreditApplied, true)
                      : cartValueLine("Shop credit available", shopCredits)
                  )}
                  {!shopCreditsLoading && shopCredits > 0n && restrictedCartTotal > 0n && cartValueLine(
                    restrictedCartTotal === cartTotal ? "These items require fresh payment" : "Some items require fresh payment",
                    restrictedCartTotal,
                  )}
                </div>
              ) : null}
            </div>
          ) : null}

        </div>
      ) : null}

      {offered.length > 0 && shop ? (
        <div className="mt-3 space-y-2 text-sm">
          <p aria-live="polite">
            {earnedCreditLabel
              ? `${earnedCreditLabel} in shop credits you could put toward these:`
              : "Paying could also get you"}
          </p>
          <ul className="space-y-2">
            {offered.map(tier => {
              const registered = sameCollection(cartCollection, shop.hook) ? cartItems[tier.id] : undefined;
              const name = tier.name ?? registered?.name ?? `Item #${tier.id}`;
              return (
                <li key={tier.id}>
                  <NftCartLine tierId={tier.id} name={name} image={tier.image ?? registered?.image}
                    quantity={quantities[tier.id]} price={shopPriceLabel(tier, shop.pricing)} onAdd={() => acceptOffered(tier.id)} />
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
      {suggestionAmountError ? <p role="alert" className="mt-3 text-sm text-error-500">{suggestionAmountError}</p> : null}

      {mode === "pay" && amountRaw > 0n && previewFailure instanceof PaySwapQuoteFailedError ? (
        <p className="mt-2 text-sm text-smoke-700" aria-live="polite">
          {quoteRetryFor === paymentInputs ? "Refreshing…" : (
            <>
              {PAY_SWAP_QUOTE_FAILED_MESSAGE}{" "}
              <button
                type="button"
                onClick={retryQuote}
                className="font-medium underline underline-offset-2"
              >
                Try again
              </button>
            </>
          )}
        </p>
      ) : mode === "pay" && amountRaw > 0n && previewError ? (
        <p className="mt-2 text-sm text-red-600">
          Couldn&apos;t verify what this payment returns — paying is disabled
          until the preview works.{" "}
          <button
            type="button"
            onClick={() => void refetchPreview()}
            disabled={previewLoading}
            className="font-medium underline underline-offset-2"
          >
            Try again
          </button>
        </p>
      ) : null}

      {/* Only while it can still change this payment: not beside an error a retry can't fix, nor once it is sent. */}
      {/* The quote must be the one for what is typed now, not a previous amount's. */}
      {mode === "pay" && amountRaw > 0n && amount === debouncedAmount &&
      !previewError && !previewIsPrevious && prepared?.quoteFailed &&
      !formClosed && !panelTxError && !busy && !sequenceOpen ? (
        <p className="mt-2 text-sm text-smoke-700" aria-live="polite">
          {quoteRetryFor === paymentInputs ? "Refreshing…" : (
            <>
              {PAY_QUOTE_FAILED_MESSAGE}{" "}
              <button
                type="button"
                onClick={retryQuote}
                className="font-medium underline underline-offset-2"
              >
                Try again
              </button>
            </>
          )}
        </p>
      ) : null}

      {/* The note and the action follow the full receipt: tokens, shop items, and splits. */}
      <div className="mt-3 flex items-stretch gap-2">
        <div className="relative flex min-w-0 flex-1">
          <input
            type="text"
            ref={noteInput}
            value={memo}
            onChange={(e) => setMemo(e.target.value.slice(0, 256))}
            disabled={busy}
            placeholder="Add a public note"
            aria-label="Note"
            className="input-well min-h-[44px] min-w-0 flex-1 pl-3.5 pr-10 text-sm disabled:opacity-60"
          />
          <input
            ref={mediaInput}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => void pickMedia(e.target.files?.[0])}
          />
          <button
            type="button"
            onClick={() => mediaInput.current?.click()}
            disabled={busy || !!media}
            aria-label="Add a picture"
            title="Add a picture"
            className="absolute inset-y-0 right-0 flex w-10 items-center justify-center text-smoke-400 hover:text-ink disabled:opacity-40"
          >
            {/* Heroicons' outline photo. */}
            <svg viewBox="0 0 24 24" className="h-[18px] w-[18px]" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M2.25 15.75L7.40901 10.591C8.28769 9.71231 9.71231 9.71231 10.591 10.591L15.75 15.75M14.25 14.25L15.659 12.841C16.5377 11.9623 17.9623 11.9623 18.841 12.841L21.75 15.75M3.75 19.5H20.25C21.0784 19.5 21.75 18.8284 21.75 18V6C21.75 5.17157 21.0784 4.5 20.25 4.5H3.75C2.92157 4.5 2.25 5.17157 2.25 6V18C2.25 18.8284 2.92157 19.5 3.75 19.5ZM14.25 8.25H14.2575V8.2575H14.25V8.25ZM14.625 8.25C14.625 8.45711 14.4571 8.625 14.25 8.625C14.0429 8.625 13.875 8.45711 13.875 8.25C13.875 8.04289 14.0429 7.875 14.25 7.875C14.4571 7.875 14.625 8.04289 14.625 8.25Z" />
            </svg>
          </button>
        </div>
        <button
            onClick={submit}
            // Warm what the click opens on approach, so it never waits for a download:
            // the review when connected, the sign-in sheet when this reads "Sign in".
            onPointerEnter={isConnected ? preloadReview : preloadSignIn}
            onFocus={isConnected ? preloadReview : preloadSignIn}
            onPointerDown={isConnected ? preloadReview : preloadSignIn}
            onTouchStart={isConnected ? undefined : preloadSignIn}
            disabled={
              formBlocked ||
              mediaPending ||
              (isConnected && cartBlocked) ||
              (isConnected &&
                ((amountRaw <= 0n && !creditOnlyCheckout && !signal) ||
                  (mode === "pay" && !previewReady)))
            }
            className="btn-primary min-h-[44px] shrink-0 px-5 text-sm disabled:opacity-60"
          >
            {payActionLabel}
          </button>
      </div>

      {media ? (
        <div className="relative mt-2 w-fit">
          {/* eslint-disable-next-line @next/next/no-img-element -- a local preview of the picked file */}
          <img src={media.preview} alt="Picture for your note" className={`max-h-40 rounded-lg ${media.uri ? "" : "opacity-60"}`} />
          <button
            type="button"
            onClick={removeMedia}
            disabled={busy}
            aria-label="Remove the picture"
            className="absolute right-1.5 top-1.5 flex h-6 w-6 items-center justify-center rounded-full bg-ink/70 text-sm leading-none text-white hover:bg-ink"
          >
            ×
          </button>
          {media.error ? (
            <p role="alert" className="mt-1 text-xs text-error-500">{media.error}</p>
          ) : !media.uri ? (
            <p role="status" className="mt-1 text-xs text-smoke-500">Uploading…</p>
          ) : null}
        </div>
      ) : null}
      {amountTooFine ? (
        <p className="mt-3 text-sm text-error-500" role="alert">
          {symbol} amounts go to {decimals} decimal place{decimals === 1 ? "" : "s"}. Shorten the amount to continue.
        </p>
      ) : null}
      {droppedToken ? (
        <p className="mt-3 text-sm text-smoke-700" role="status">
          The {droppedToken} you picked isn&apos;t offered the same way on {chainName(chainId)}. Choose a payment token, then enter the amount again.
        </p>
      ) : null}
      {otherChainCart && mode === "pay" ? (
        <p className="mt-3 text-sm text-smoke-700" role="status">
          {otherChainCart.count} item{otherChainCart.count === 1 ? "" : "s"} in your{" "}
          {chainName(otherChainCart.chainId)} cart.{" "}
          <button
            type="button"
            disabled={busy}
            onClick={() => switchChain(String(otherChainCart.chainId))}
            className="font-medium underline underline-offset-2"
          >
            Switch
          </button>
        </p>
      ) : null}
      {payDetailsFailed && !payDetailsRetrying ? (
        <p role="alert" className="mt-3 text-sm text-red-600">
          Couldn&apos;t load this project&apos;s payment details.{" "}
          <button
            type="button"
            onClick={retryPayDetails}
            className="font-medium underline underline-offset-2"
          >
            Try again
          </button>
        </p>
      ) : null}
      {surface?.pausePay && mode === "pay" ? (
        <p className="mt-3 text-sm text-smoke-700">
          Payments are paused under the current rules.
        </p>
      ) : null}
      {addBalanceViaRouter ? (
        <p className="mt-3 text-sm text-smoke-700">
          Add to balance can&apos;t convert this token. Pick another, or use Pay.
        </p>
      ) : null}
      {terminalBlocked ? (
        <p className="mt-3 text-sm text-red-600">
          This project hasn&apos;t approved the selected payment contract on{" "}
          {chainName(chainId)}. Review the project contracts before paying.
        </p>
      ) : null}
      {!terminalBlocked && surface?.unknown && surface.unknown.length > 0 ? (
        <p className="mt-3 text-xs leading-relaxed text-smoke-700">
          This app doesn&apos;t recognize some of this project&apos;s payment contracts:{" "}
          {surface.unknown
            .map((a) => `${a.slice(0, 6)}…${a.slice(-4)}`)
            .join(", ")}
          . Payments here only go to recognized ones.
        </p>
      ) : null}
      {panelTxError ? (
        <p className="mt-3 text-sm text-red-600" role={dismissibleFeedback ? "alert" : undefined}>
          {panelTxError}{" "}
          {dismissibleFeedback ? (
            <button
              type="button"
              className="font-medium underline underline-offset-2"
              onClick={() => {
                patchSequence({ feedbackDismissed: true });
                noteInput.current?.focus();
              }}
            >
              OK
            </button>
          ) : null}
        </p>
      ) : null}
      {/* A Safe stage outlives its dialog: its line stays until it ends or is dismissed. */}
      {sequenceSafeStage && !sequenceOpen ? (
        <div className="mt-3 flex items-start justify-between gap-3">
          <p className="text-sm text-smoke-700">
            {sequenceSafeHeld ?? sequenceSafeNotice ??
              (sequenceSafeLost ? SAFE_PROPOSAL_UNCONFIRMED : `Submitted. ${RECEIPT_PENDING_LINE}`)}
          </p>
          {sequenceSafeReleasable ? (
            <button
              type="button"
              onClick={dismissSequenceSafeStage}
              className="shrink-0 text-xs font-medium text-bluebs-600 hover:underline"
            >
              Dismiss
            </button>
          ) : null}
        </div>
      ) : null}
      {sequenceOpen ? (
        <TxProgress
          open
          title={
            confirmingPayment && !previousPayment ? "Confirming payment" : sequenceComplete
              ? mode === "pay"
                ? "Payment confirmed"
                : "Added to the balance"
              : mode === "pay"
                ? "Confirm payment"
                : "Confirm add to balance"
          }
          rows={sequenceRows}
          hideSteps={!!previousPayment || confirmingPayment}
          receiptPending={tx.receiptPending}
          steps={sequenceActions.map(action => ({
            key: `${action.kind}:${action.label}`,
            title: action.label,
          }))}
          activeIndex={Math.max(
            run.steps === sequenceActions ? run.index : 0,
            sequenceActions.filter(action =>
              sequenceCompletedKinds.includes(action.kind),
            ).length,
          )}
          status={previousPayment ? <span role="status" className="text-ink">
            Your previous payment was confirmed.{" "}
            {previousPaymentUrl && <a className="underline" href={previousPaymentUrl} target="_blank" rel="noopener noreferrer">View transaction</a>}
          </span> : sequenceSafeNotice ?? sequenceStatus}
          error={sequenceError ?? sequenceSafeHeld ?? endedLine}
          busy={!previousPayment && paymentSequenceLocked(sequenceStarted, sequencePending)}
          complete={sequenceComplete || !!sequenceSafeStage}
          start={sequenceError ? undefined : () => void runPaymentSequence()}
          next={
            previousPayment ? { label: "Start a new payment", onClick: () => void startNewPayment() }
              : retryBps !== null || reviewAfterRevert || requoteMinimum
              ? { label: "Review again", onClick: () => reviewAgain(retryBps) }
              : !sequenceComplete && !sequenceSafeStage && !sequencePending && !sequenceStarted && sequenceActions.length &&
                  (endedLine || sequenceError || sequenceCompletedKinds.length)
                ? { label: endedLine || sequenceError ? "Try again" : "Continue", onClick: () => void runPaymentSequence() }
                : null
          }
          onClose={() => {
            // A payment its hold is following closes as held: only the wait ends, and Pay stays locked.
            if (paymentSequenceLocked(sequenceStarted, sequencePending) && !tx.dismiss()) return;
            // An unproven or lost Safe stage ends with its line: Done dismisses it,
            // so its call is the user's again and the panel is free.
            if (sequenceSafeReleasable) dismissSequenceSafeStage();
            if (previousPayment) tx.dismiss();
            restartingPayment.current = null;
            dispatchSequence({ type: "closed" });
            setRetrySlippageBps(null);
            setPayerSlippage(null);
          }}
        >
          {retryBps !== null ? (
            <AllowedDecreaseField bps={retryBps} onChange={setRetrySlippageBps} maxBps={Number(PAY_MAX_SLIPPAGE_BPS)} />
          ) : null}
          {mode === "pay" ? <PayNoticeNote view={noticeView} retry={() => void noticeRead.refetch()} /> : null}
        </TxProgress>
      ) : null}
    </div>
  );
}

function nextUiPaint(): Promise<void> {
  return new Promise(resolve => {
    window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve()));
  });
}

/** A subtle underlined-text dropdown (website/ parity: sizeSelectToText) —
 *  a native select styled as bold underlined text with a caret. The class
 *  overrides let the pay-token selector restyle the same structure (plain
 *  label, not-allowed disabled cursor) without duplicating the overlay. */
function TextSelect({
  value,
  onChange,
  options,
  disabled,
  ariaLabel,
  className = "relative inline-flex min-h-11 items-center gap-1",
  labelClassName = "font-medium text-ink underline decoration-smoke-300 decoration-1 underline-offset-4",
  selectClassName = "absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-default",
}: {
  value: string;
  onChange: (value: string) => void;
  options: {
    value: string;
    label: string;
    selectedLabel?: string;
    disabled?: boolean;
  }[];
  disabled?: boolean;
  ariaLabel: string;
  className?: string;
  labelClassName?: string;
  selectClassName?: string;
}) {
  // A native <select> sizes to its WIDEST option, which would leave a gap
  // between a short label and the caret. So show the current label + caret as
  // tight visible text and overlay a transparent, full-cover select for the
  // real (native) dropdown.
  const selected = options.find((o) => o.value === value);
  const current = selected?.selectedLabel ?? selected?.label ?? "";
  return (
    <span className={`${className} ${disabled ? "opacity-60" : ""}`}>
      <span className={labelClassName || undefined}>{current}</span>
      <svg
        viewBox="0 0 24 24"
        className="h-3.5 w-3.5 shrink-0 text-smoke-500"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
      >
        <path d="m6 9 6 6 6-6" />
      </svg>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        disabled={disabled}
        aria-label={ariaLabel}
        className={selectClassName}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value} disabled={o.disabled}>
            {o.label}
          </option>
        ))}
      </select>
    </span>
  );
}

function formatStartCountdown(secs: number): string {
  if (secs <= 0) return "moments";
  const d = Math.floor(secs / 86400);
  if (d >= 1) return `${d}d ${Math.floor((secs % 86400) / 3600)}h`;
  const h = Math.floor(secs / 3600);
  if (h >= 1) return `${h}h ${Math.floor((secs % 3600) / 60)}m`;
  return `${Math.max(1, Math.floor(secs / 60))}m`;
}

/** What a payment event says: its kind, chain and token, never its amount or payer. */
function paymentEventProps(context: PaymentReceiptContext) {
  return { mode: context.mode, chain: chainName(context.chainId), token: context.symbol, items: context.items.length > 0 };
}
