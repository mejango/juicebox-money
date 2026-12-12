import {
  JBCoreContracts,
  NATIVE_TOKEN,
  USDC_ADDRESSES,
  jbDirectoryAbi,
  jbV6ContractAddress,
  type JBChainId,
} from '@bananapus/nana-sdk-core'
import { tokenCurrencyId } from '@bananapus/nana-sdk-core/v6'
import type { QueryClient } from '@tanstack/query-core'
import type { Address, PublicClient } from 'viem'
import { projectDisplayKey } from '@/lib/project-display-cache'
import { accountingContextsQuery, currentRulesetQuery, projectDisplayQuery } from '@/lib/project-display-queries'
import { knownPaymentRouterEntries, readPaymentRouterEntry } from '@/lib/payment-router-entry'
import { recoveringRead } from '@/lib/read-recovery'
import { tokenSymbol } from '@/lib/token-symbol'

export type PayContext = {
  token: Address;
  decimals: number;
  currency: number;
  symbol: string;
  /** The attached terminal used consistently for preview, authorization, and payment. */
  terminal: Address;
  /** True for a registry, gateway, or direct router entry that converts the
   * token into the project's accounting token. */
  viaRouter: boolean;
};

export type PaySurface = {
  contexts: PayContext[];
  rulesetStart: number;
  pausePay: boolean;
  /** The project's payment terminals (JBDirectory.terminalsOf) — the surface a
   *  pay is fail-closed against: the target terminal MUST appear here. */
  terminals: Address[];
  /** Listed terminals this form doesn't recognize — a non-blocking note. */
  unknown: Address[];
};

// ---- The project's payment surface: accepted tokens + live ruleset ----
// Direct tokens = the project's accounting contexts (viaRouter:false). When
// the project also lists the router terminal, native ETH and/or USDC that
// it does NOT accept directly are offered as swap-via-router options — but
// ONLY when a preview through the attached entry confirms it can route them (else a
// dead route reverts at pay time). Built atomically so the token list is
// never a partial/desynced snapshot.
export function paySurfaceQuery(queryClient: QueryClient, publicClient: PublicClient, chainId: JBChainId, projectId: number) {
  const nativeSymbol = "ETH";
  return projectDisplayQuery(queryClient, {
    queryKey: projectDisplayKey({ chainId, projectId: BigInt(projectId) }, "paySurface"),
    ...recoveringRead,
    queryFn: async (reader): Promise<PaySurface> => {
      const client = publicClient;
      const pid = BigInt(projectId);
      const args = { chainId, projectId: pid };
      const directory =
        jbV6ContractAddress[JBCoreContracts.JBDirectory][chainId];
      const multiTerminal =
        jbV6ContractAddress[JBCoreContracts.JBMultiTerminal][chainId];
      const [contexts, ruleset, terminalsRaw] = await Promise.all([
        reader.fetchQuery(accountingContextsQuery(client, args)),
        reader.fetchQuery(currentRulesetQuery(client, args)),
        client
          .readContract({
            address: directory,
            abi: jbDirectoryAbi,
            functionName: "terminalsOf",
            args: [pid],
          }),
      ]);

      const direct: PayContext[] = await Promise.all(
        contexts.map(async (ctx) => ({
          token: ctx.token,
          decimals: ctx.decimals,
          currency: ctx.currency,
          terminal: multiTerminal,
          viaRouter: false,
          symbol: await tokenSymbol(client, ctx.token, { nativeSymbol }),
        })),
      );

      const terminals = (terminalsRaw ?? []).filter(Boolean) as Address[];
      const known = new Set(
        [multiTerminal, ...knownPaymentRouterEntries(chainId)]
          .filter(Boolean)
          .map((a) => (a as Address).toLowerCase()),
      );
      const unknown = terminals.filter((t) => !known.has(t.toLowerCase()));

      // Router candidates: ETH/USDC that aren't already accepted directly,
      // each gated by an actual previewPayFor route probe.
      const has = (a: Address) =>
        direct.some((t) => t.token.toLowerCase() === a.toLowerCase());
      let routable: PayContext[] = [];
      if (terminals.length) {
        const candidates: Omit<PayContext, "terminal">[] = [];
        if (!has(NATIVE_TOKEN)) {
          candidates.push({
            token: NATIVE_TOKEN,
            decimals: 18,
            currency: tokenCurrencyId(NATIVE_TOKEN),
            symbol: nativeSymbol,
            viaRouter: true,
          });
        }
        const usdc = USDC_ADDRESSES[chainId as JBChainId];
        if (usdc && !has(usdc)) {
          candidates.push({
            token: usdc,
            decimals: 6,
            currency: tokenCurrencyId(usdc),
            symbol: "USDC",
            viaRouter: true,
          });
        }
        const gated = await Promise.all(
          candidates.map(async (c): Promise<PayContext | null> => {
            const terminal = await readPaymentRouterEntry(client, {
              chainId,
              projectId: pid,
              terminals,
              token: c.token,
              decimals: c.decimals,
            });
            return terminal ? { ...c, terminal } : null;
          }),
        );
        routable = gated.filter((c): c is PayContext => c !== null);
      }

      return {
        contexts: [...direct, ...routable],
        rulesetStart: ruleset ? ruleset.ruleset.start : 0,
        pausePay: ruleset ? ruleset.metadata.pausePay : false,
        terminals,
        unknown,
      };
    },
  });
}
