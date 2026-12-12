import { formatUnits, isAddressEqual, type Address, type TransactionReceipt } from "viem";
import { JBCoreContracts, jbV6ContractAddress, NATIVE_TOKEN } from "@bananapus/nana-sdk-core";
import { truncateAddress } from "@/lib/format";
import { knownTokenSymbol } from "@/lib/token-symbol";
import type { Shop } from "@/hooks/useShop721";
import { confirmedProjectPayment, type ProjectPaymentEvidenceIntent } from "@/lib/project-payment-receipt";
import { ProjectPaymentReceipt, type ProjectPaymentReceiptProps } from "./ProjectPaymentReceipt";

/** Presentation captured at review. Stored transaction calls provide the facts for a resumed payment. */
export type PaymentReceiptContext = ProjectPaymentEvidenceIntent & {
  projectName: string;
  mode: "pay" | "addbalance" | "signal";
  amountRaw: bigint;
  token: Address;
  decimals: number;
  symbol: string;
  projectTokenLabel: string;
  pricing?: Shop["pricing"];
  items: NonNullable<ProjectPaymentReceiptProps["items"]>;
  collection: Address | null;
};

export function ReviewedPaymentReceipt({ context, receipt, onDone }: {
  context: PaymentReceiptContext;
  receipt: TransactionReceipt;
  onDone: () => void;
}) {
  const { paidAmount, destinationPayment, tiers, beneficiaryTokenCount, addedShopCredit } = confirmedProjectPayment(receipt, context);
  const destinationSymbol = destinationPayment && (knownTokenSymbol(destinationPayment.token, { chainId: context.chainId }) ??
    (isAddressEqual(destinationPayment.token, context.token) ? context.symbol : truncateAddress(destinationPayment.token)));
  // A router may refund the unused part of its input. A direct ERC-20 may also charge a transfer fee.
  const nativeDirect = !context.viaRouter && isAddressEqual(context.token, NATIVE_TOKEN) &&
    isAddressEqual(context.terminal, jbV6ContractAddress[JBCoreContracts.JBMultiTerminal][context.chainId]);
  const directAmount = paidAmount ?? (nativeDirect ? context.amountRaw : undefined);
  const actualAmount = destinationPayment && destinationSymbol ? `${formatUnits(destinationPayment.amount, destinationPayment.decimals)} ${destinationSymbol}` :
    directAmount !== undefined ? `${formatUnits(directAmount, context.decimals)} ${context.symbol}` : undefined;
  const received = !!destinationPayment || (paidAmount !== undefined && paidAmount !== context.amountRaw);
  const items = tiers.map(({ tierId, quantity }) => {
    const item = context.items.find(row => row.tierId === tierId);
    return { tierId, quantity, name: item?.name ?? `Item #${tierId}`, image: item?.image };
  });
  return (
    <ProjectPaymentReceipt
      projectName={context.projectName}
      chainId={context.chainId}
      paidAmount={received ? undefined : actualAmount}
      projectReceivedAmount={received ? actualAmount : undefined}
      items={items}
      tokens={beneficiaryTokenCount ? `${formatUnits(beneficiaryTokenCount, 18)} ${context.projectTokenLabel}` : undefined}
      credits={addedShopCredit && context.pricing ? `${formatUnits(addedShopCredit, context.pricing.decimals)} ${context.pricing.symbol}` : undefined}
      beneficiary={isAddressEqual(context.payer, context.beneficiary) ? undefined : context.beneficiary}
      txHash={receipt.transactionHash}
      onDone={onDone}
    />
  );
}

export { ProjectPaymentReceipt };
