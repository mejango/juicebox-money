import { effectiveTierPrice } from "@bananapus/nana-sdk-core/v6";
import { formatUnits } from "viem";
import { exactUnits } from "@/lib/format";
import { reservedSupplyOk } from "@/lib/shop-reserves";
import { decimalOk } from "@/lib/decimal";
import { resolvedAddress } from "@/lib/ens";
import { shopSplitOk, splitsTotal, type DraftSplit } from "./SplitsEditor";

export type DraftItem = {
  id: string;
  name: string;
  /** Human units in the store currency (ETH or USD). */
  price: string;
  /** '' = unlimited inventory. */
  supply: string;
  description: string;
  /** Any media: image, video, audio, PDF, or text (website/ parity). */
  mediaFile: File | null;
  /** Object URL preview — images only. */
  mediaPreview: string | null;
  /** The media once pinned: its URI and MIME type. '' until then. */
  mediaUri: string;
  mediaType: string;
  /** Initial discount, 0–100 (%). '' = none. */
  discountPct: string;
  /** Reserve 1 of every N for the beneficiary. '' = off. */
  reserveN: string;
  reserveBeneficiary: string;
  /** % of each sale routed to recipients (percent mode). */
  splits: DraftSplit[];
  /** Category id (0 = default). */
  category: number;
  votingUnits: string;
  allowOwnerMint: boolean;
  transfersPausable: boolean;
  cantBeRemoved: boolean;
  allowCredits: boolean;
  ownerCanEditDiscount: boolean;
  /** Per-chain quantity overrides ('' = default; 'unlimited' allowed). */
  perChainSupply: Record<number, string>;
  perChainSupplyOpen: boolean;
  moreOpen: boolean;
};

export type StoreCategory = { id: number; name: string };

export function newDraftItem(): DraftItem {
  return {
    id: crypto.randomUUID(),
    name: "",
    price: "",
    supply: "",
    description: "",
    mediaFile: null,
    mediaPreview: null,
    mediaUri: "",
    mediaType: "",
    discountPct: "",
    reserveN: "",
    reserveBeneficiary: "",
    splits: [],
    category: 0,
    votingUnits: "",
    allowOwnerMint: false,
    transfersPausable: false,
    cantBeRemoved: false,
    allowCredits: true,
    ownerCanEditDiscount: true,
    perChainSupply: {},
    perChainSupplyOpen: false,
    moreOpen: false,
  };
}

export function itemPriceOk(price: string): boolean {
  const n = Number(price);
  return decimalOk(price) && n > 0;
}

export function itemSupplyOk(supply: string): boolean {
  if (supply.trim() === "") return true;
  const n = Number(supply);
  return Number.isInteger(n) && n >= 1 && n <= 999_999_998;
}

export function itemDiscountOk(discountPct: string): boolean {
  if (discountPct.trim() === "") return true;
  // The hook holds half a percent at a time: 12.3 would be stored as another discount.
  const n = Number(discountPct);
  return /^(?:\d+(?:\.(?:0*|50*))?|\.(?:0+|50*))$/.test(discountPct.trim()) && n <= 100;
}

/** A percent off as the hook stores it: out of 200, half a percent each. Exact for any
 *  discount `itemDiscountOk` accepts, and it refuses the rest instead of rounding them. */
export function discountUnits(discountPct: string): number {
  if (!itemDiscountOk(discountPct)) throw new Error("A discount goes from 0 to 100% in steps of 0.5.");
  return Number(discountPct.trim() || "0") * 2;
}

/** An item's price as a shopper pays it: the discounted price the hook charges first,
 *  then the list price it comes from. Free at 100% off, never the list price alone. */
export function itemPriceText(
  item: { price: string; discountPct?: string },
  unit: string,
  decimals: number,
): string {
  const list = `${item.price.trim()} ${unit}`;
  const pct = item.discountPct?.trim() ?? "";
  if (!pct || Number(pct) === 0 || !itemPriceOk(item.price) || !itemDiscountOk(pct)) return list;
  try {
    const price = effectiveTierPrice(exactUnits(item.price, decimals), discountUnits(pct));
    return `${price === 0n ? "Free" : `${formatUnits(price, decimals)} ${unit}`} (${list} less ${Number(pct)}%)`;
  } catch {
    return list;
  }
}

export function itemReserveOk(item: DraftItem, chainIds?: readonly number[]): boolean {
  if (item.reserveN.trim() === "") return true;
  const n = Number(item.reserveN);
  return (
    Number.isInteger(n) &&
    n >= 1 &&
    n <= 65_535 &&
    resolvedAddress(item.reserveBeneficiary) !== null &&
    (chainIds ?? [undefined, ...Object.keys(item.perChainSupply).map(Number)]).every(chainId => {
      const supply = (chainId === undefined ? "" : item.perChainSupply[chainId]?.trim()) || item.supply.trim();
      return reservedSupplyOk(Number(supply), n);
    })
  );
}

function itemSplitsOk(item: DraftItem, chainIds?: readonly number[]): boolean {
  return (
    item.splits.every((s) => shopSplitOk(s, chainIds)) &&
    splitsTotal(item.splits, "percent") <= 100
  );
}

export function itemOk(item: DraftItem, chainIds?: readonly number[]): boolean {
  return (
    item.name.trim().length > 0 &&
    itemPriceOk(item.price) &&
    itemSupplyOk(item.supply) &&
    itemDiscountOk(item.discountPct) &&
    itemReserveOk(item, chainIds) &&
    itemSplitsOk(item, chainIds) &&
    (chainIds ? chainIds.map(id => item.perChainSupply[id] ?? "") : Object.values(item.perChainSupply)).every(
      (v) => v.trim() === "" || v.trim() === "unlimited" || itemSupplyOk(v),
    )
  );
}
