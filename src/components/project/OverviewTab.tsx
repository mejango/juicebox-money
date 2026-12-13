import type { JBChainId } from "@bananapus/nana-sdk-core";
import type { QuerySeed } from "@/hooks/useQuerySeeds";
import { ChainIcon } from "@/components/ChainIcon";
import { Expandable } from "@/components/Expandable";
import { ProjectLink } from "@/components/ProjectLink";
import { RICH_CONTENT_CLASS, RichContent } from "@/components/RichContent";
import { CopyProjectAuditPrompt } from "@/components/project/CopyProjectAuditPrompt";
import { FundingChart } from "@/components/project/FundingChart";
import { HolderDistributionCard } from "@/components/project/HolderDistribution";
import { RevnetPriceCard } from "@/components/project/RevnetPriceCard";
import { OverviewShopPreviewHost } from "@/components/project/ShopCartProvider";
import { TokenPanel } from "@/components/project/TokenPanel";
import { AddressLink } from "@/components/ui/AddressLink";
import { chainName, toUrn } from "@/lib/urn";

/** The owner/operator address, linked to its own chain's explorer. */
function AuthorityLink({
  chainId,
  address,
}: {
  chainId: number;
  address: string;
}) {
  return <AddressLink address={address} chainId={chainId} />;
}

function ExternalLinkIcon() {
  return (
    <svg
      aria-hidden
      viewBox="0 0 16 16"
      fill="none"
      className="h-3.5 w-3.5"
    >
      <path
        d="M5 11 11 5m-4 0h4v4"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * The owner/operator row(s), for what the header can't say: a per-chain
 * breakdown when they differ (a project's owner — or a revnet's operator —
 * can be set independently on each chain).
 */
function AuthorityRows({
  label,
  authorities,
}: {
  label: string;
  /** `null` = the indexer says there is none; `undefined` = it couldn't be read. */
  authorities: [number, string | null | undefined][];
}) {
  const known = authorities.filter(([, a]) => !!a) as [number, string][];
  const unreadable = authorities.some(([, a]) => a === undefined);
  if (known.length === 0) {
    // "No operator" and "we couldn't check" are different claims.
    return unreadable ? (
      <div className="flex items-center justify-between gap-3 pt-1">
        <dt className="text-smoke-700">{label}</dt>
        <dd className="text-smoke-500">Couldn&apos;t load</dd>
      </div>
    ) : null;
  }

  const uniform = known.every(
    ([, a]) => a.toLowerCase() === known[0][1].toLowerCase(),
  );

  if (uniform) {
    // The page header already names an owner every chain agrees on.
    if (known.length === authorities.length) return null;
    return (
      <div className="flex items-center justify-between gap-3 pt-1">
        <dt className="shrink-0 text-smoke-700">{label}</dt>
        {/* A long ENS name truncates rather than overflowing the card. */}
        <dd className="min-w-0 truncate">
          <AuthorityLink chainId={known[0][0]} address={known[0][1]} />
        </dd>
      </div>
    );
  }

  return (
    <div className="pt-1">
      <dt className="text-smoke-700">{label} — differs by chain</dt>
      <dd className="mt-1 space-y-1">
        {known.map(([id, a]) => (
          <div key={id} className="flex items-center justify-between gap-3">
            <span className="flex shrink-0 items-center gap-1.5 text-xs text-smoke-500">
              <ChainIcon chainId={id} size={14} />
              {chainName(id)}
            </span>
            <span className="min-w-0 truncate">
              <AuthorityLink chainId={id} address={a} />
            </span>
          </div>
        ))}
      </dd>
    </div>
  );
}

/**
 * Overview tab (website/ parity: About card + Other info panel), leading
 * with the human story — description and links first, protocol details
 * after.
 */
export function OverviewTab({
  chainId,
  projectId,
  description,
  descriptionFallback,
  socialLinks,
  isRevnet,
  authorities,
  chains,
  suckerGroupId,
  severalTokens,
  seeds,
  shopHasItems,
}: {
  chainId: JBChainId;
  projectId: number;
  description: string;
  descriptionFallback: string[];
  socialLinks: [string, string | null][];
  isRevnet: boolean;
  /** Owner (custom) or operator (revnet) address; null hides the row. */
  authority: string | null;
  /** The authority per chain — [chainId, address|null]. Can differ.
   *  `undefined` for a chain whose authority could not be read. */
  authorities: [number, string | null | undefined][];
  /** Per-chain deployments: [chainId, projectId]. */
  chains: [number, number][];
  suckerGroupId: string | null;
  /** The group accepts more than one token kind, so its raw balance adds unlike units. */
  severalTokens: boolean;
  /** The server's price history read for a revnet, seeded into the browser cache. */
  seeds?: Promise<QuerySeed[]>;
  /** The server's hint that the shop has items, so its preview holds its place. */
  shopHasItems?: Promise<boolean>;
}) {
  const links = socialLinks.filter(([, href]) => href);
  return (
    <div className="space-y-5">
      <OverviewShopPreviewHost hasItems={shopHasItems} />
      {description || links.length > 0 ? (
        <section>
          <div className="mb-3 flex items-center justify-between gap-3">
            <h2 className="font-agrandir text-xl font-medium">About</h2>
            <CopyProjectAuditPrompt urn={toUrn(chainId, projectId)} />
          </div>
          {description ? (
            <Expandable className="card p-5">
              <RichContent
                html={description}
                fallback={descriptionFallback}
                className={RICH_CONTENT_CLASS}
              />
            </Expandable>
          ) : null}
          {links.length > 0 ? (
            <div className="mt-4 flex flex-wrap gap-2">
              {links.map(([label, href]) => (
                <a
                  key={label}
                  href={href!}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn-tertiary min-h-10 gap-2 px-3.5 text-sm transition-colors hover:bg-bluebs-50 hover:text-bluebs-700"
                >
                  <span>{label}</span>
                  <ExternalLinkIcon />
                </a>
              ))}
            </div>
          ) : null}
        </section>
      ) : (
        <div className="flex justify-end">
          <CopyProjectAuditPrompt urn={toUrn(chainId, projectId)} />
        </div>
      )}

      {isRevnet ? (
        <RevnetPriceCard
          chainId={chainId}
          projectId={projectId}
          chains={chains}
          suckerGroupId={suckerGroupId}
          severalTokens={severalTokens}
          seeds={seeds}
        />
      ) : (
        <FundingChart suckerGroupId={suckerGroupId} chains={chains} />
      )}

      <HolderDistributionCard chainId={chainId} projectId={projectId} suckerGroupId={suckerGroupId} chains={chains} isRevnet={isRevnet} />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <TokenPanel chainId={chainId} projectId={projectId} />

        <div className="card p-5">
          <span className="field-label">Details</span>
          <dl className="mt-2 space-y-1.5 text-sm">
            {chains.every(([, pid]) => pid === projectId) ? (
              <div className="flex items-center justify-between gap-3">
                <dt className="text-smoke-700">Project</dt>
                <dd className="text-ink">#{projectId}</dd>
              </div>
            ) : chains.map(([id, pid]) => (
              <div key={id} className="flex items-center justify-between gap-3">
                <dt className="flex items-center gap-1.5 text-smoke-700">
                  <ChainIcon chainId={id} size={16} />
                  {chainName(id)}
                </dt>
                <dd>
                  <ProjectLink
                    href={`/${toUrn(id, pid)}`}
                    className="text-ink hover:underline"
                  >
                    Project #{pid}
                  </ProjectLink>
                </dd>
              </div>
            ))}
            <AuthorityRows
              label={isRevnet ? "Revnet operator" : "Project owner"}
              authorities={authorities}
            />
          </dl>
        </div>
      </div>
    </div>
  );
}
