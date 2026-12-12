import { ProjectFlavor } from '@/components/project/ProjectFlavor'
import type { JBChainId } from '@bananapus/nana-sdk-core'
import { Suspense, type ComponentProps } from 'react'
import Image from 'next/image'
import { ChainIcon } from '@/components/ChainIcon'
import { TreasuryCard } from '@/components/TreasuryCard'
import { ProjectLogoWithFallback } from '@/components/ProjectLogoWithFallback'
import { ProjectLink } from '@/components/ProjectLink'
import { AddressLink } from '@/components/ui/AddressLink'
import { CopyProjectAuditPrompt } from '@/components/project/CopyProjectAuditPrompt'
import { OverviewTab } from '@/components/project/OverviewTab'
import { ProjectBalance, ProjectBalanceLoading, ProjectStats } from '@/components/project/ProjectStats'
import { BackOfficeTab, ExtrasTab } from '@/components/project/LazyProjectTabs'
import { raisedByChainRows, type BsProject } from '@/lib/bendystraw'
import type { TreasurySnapshot } from '@/lib/project-treasury'
import { getPaySeeds, getPriceHistorySeeds, getShopHasItems, type ProjectMetadata } from '@/lib/project-server-data'
import type { ResolvedProjectRoute } from '@/lib/project-route.server'
import { formatDate, ipfsUrl, projectLogoUrl } from '@/lib/format'
import { toUrn } from '@/lib/urn'
import { getProjectLinkPreview, previewVersion } from '@/lib/project-link-preview'

type MetadataSectionProps = { project: BsProject; metadata: ProjectMetadata | null | Promise<ProjectMetadata | null> }
/** Escaped, hydration-safe fallback while the browser sanitizer initializes. */
function toParagraphs(text: string): string[] {
  return text
    .replace(/<\/(p|div|li|h[1-6])>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean)
    .slice(0, 40);
}

function httpsOnly(url: string | undefined): string | null {
  if (!url) return null;
  const withScheme = /^https?:\/\//i.test(url) ? url : `https://${url}`;
  try {
    const parsed = new URL(withScheme);
    return parsed.protocol === "https:" || parsed.protocol === "http:"
      ? parsed.toString()
      : null;
  } catch {
    return null;
  }
}

/**
 * Machine-readable identity for search engines and agents, which otherwise have to
 * infer a project from rendered markup.
 */
function ProjectJsonLd({
  name,
  description,
  logoUri,
  path,
  identifier,
}: {
  name: string;
  description: string | null;
  logoUri: string | null | undefined;
  path: string;
  identifier: string;
}) {
  const siteOrigin =
    process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3001";
  const logo = projectLogoUrl(logoUri);
  const data = {
    "@context": "https://schema.org",
    "@type": "Organization",
    name,
    url: new URL(path, siteOrigin).href,
    identifier,
    ...(description ? { description } : {}),
    ...(logo
      ? { logo: logo.startsWith("/") ? new URL(logo, siteOrigin).href : logo }
      : {}),
  };
  return (
    <script
      type="application/ld+json"
      // The name and tagline are untrusted project metadata: escaping `<` keeps a
      // crafted value from closing this script tag.
      dangerouslySetInnerHTML={{
        __html: JSON.stringify(data).replace(/</gu, "\\u003c"),
      }}
    />
  );
}

function projectMetadataView(project: BsProject, metadata: ProjectMetadata | null) {
  const name =
    metadata?.name?.trim() || project.name || `Project ${project.projectId}`;
  const tagline =
    metadata?.projectTagline?.trim() || project.projectTagline || null;
  const logoUri = metadata?.logoUri?.trim() || project.logoUri;
  const description = metadata?.description?.trim() ?? "";
  const descriptionFallback = description ? toParagraphs(description) : [];
  const infoUri = httpsOnly(metadata?.infoUri);
  const twitterHandle = metadata?.twitter?.replace(/^@/, "").trim();
  const twitter =
    twitterHandle && /^\w{1,15}$/.test(twitterHandle)
      ? `https://x.com/${twitterHandle}`
      : null;
  const igHandle = metadata?.instagram?.replace(/^@/, "").trim();
  const instagram =
    igHandle && /^[\w.]{1,30}$/.test(igHandle)
      ? `https://instagram.com/${igHandle}`
      : null;
  const httpsLink = (value: string | undefined) =>
    value?.startsWith("https://") ? httpsOnly(value) : null;
  const discord = httpsLink(metadata?.discord);
  const telegram = httpsLink(metadata?.telegram);
  const whatsapp = httpsLink(metadata?.whatsapp);
  const coverImage = ipfsUrl(metadata?.coverImageUri ?? null);
  const socialLinks: [string, string | null][] = [
    ["Website", infoUri],
    ["X", twitter],
    ["Discord", discord],
    ["Telegram", telegram],
    ["WhatsApp", whatsapp],
    ["Instagram", instagram],
  ];

  const profile = {
    name: metadata?.name ?? name,
    tagline: metadata?.projectTagline ?? project.projectTagline ?? "",
    description: metadata?.description ?? "",
    infoUri: metadata?.infoUri,
    twitter: metadata?.twitter,
    discord: metadata?.discord,
    telegram: metadata?.telegram,
    whatsapp: metadata?.whatsapp,
    instagram: metadata?.instagram,
  }
  return { name, tagline, logoUri, description, descriptionFallback, socialLinks, coverImage, profile }
}

async function StreamedBalance({ chains, snapshot, incompleteGroup }: {
  chains: [number, number][]; snapshot: Promise<TreasurySnapshot>; incompleteGroup: boolean
}) {
  return <ProjectBalance chains={chains} initial={await snapshot} incompleteGroup={incompleteGroup} />
}

export async function ProjectHeader({ project, metadata: pending, urn, chains, chainPairs, isRevnet, authority, totalRaisedUsd, paymentsCount, treasury, incompleteGroup }: MetadataSectionProps & {
  treasury: Promise<TreasurySnapshot>; incompleteGroup: boolean;
  urn: ResolvedProjectRoute; chains: BsProject[]; chainPairs: [number, number][];
  isRevnet: boolean; authority: string | null | undefined; totalRaisedUsd: string | null; paymentsCount: number;
}) {
  const metadata = await pending
  const { name, tagline, logoUri, coverImage } = projectMetadataView(project, metadata)
  // The share card's read (request-cached, also made for the page metadata) carries the holder count.
  const preview = getProjectLinkPreview(urn.chainId, urn.projectId).catch(() => null)
  return <>
      <ProjectJsonLd
        name={name}
        description={tagline}
        logoUri={logoUri}
        path={
          urn.handle
            ? `/@${encodeURIComponent(urn.handle)}`
            : `/${toUrn(urn.chainId, urn.projectId)}`
        }
        identifier={toUrn(urn.chainId, urn.projectId)}
      />
        {coverImage ? (
          <div className="relative mb-6 h-32 w-full overflow-hidden rounded-xl border border-smoke-200 sm:h-44">
            <Image
              src={coverImage}
              alt=""
              fill
              priority
              sizes="(min-width: 1152px) 1152px, calc(100vw - 2rem)"
              className="object-cover"
            />
          </div>
        ) : null}
        {/* Header */}
        <header className="relative flex flex-col gap-5 sm:flex-row sm:items-start">
          <CopyProjectAuditPrompt
            urn={toUrn(urn.chainId, urn.projectId)}
            share={{
              path: urn.handle ? `/@${encodeURIComponent(urn.handle)}` : `/${toUrn(urn.chainId, urn.projectId)}`,
              version: preview.then(previewVersion),
            }}
          />
          <ProjectLogoWithFallback
            name={name}
            logoUri={logoUri}
            size={112}
            className="rounded-xl"
          />
          <div className="min-w-0 sm:flex-1">
            <h1 className="break-words font-agrandir text-3xl font-medium sm:pr-36 sm:text-4xl">
              {name}
            </h1>
            {tagline ? (
              <p className="mt-1.5 text-base text-smoke-700 sm:text-lg">
                {tagline}
              </p>
            ) : null}
            <ProjectStats
              balance={
                <Suspense fallback={<ProjectBalanceLoading />}>
                  <StreamedBalance chains={chainPairs} snapshot={treasury} incompleteGroup={incompleteGroup} />
                </Suspense>
              }
              totalRaisedUsd={totalRaisedUsd}
              raisedByChain={raisedByChainRows(chains)}
              paymentsCount={paymentsCount}
              suckerGroupId={project.suckerGroupId}
              chains={chainPairs}
              isRevnet={isRevnet}
              serverHolders={preview.then(card => card?.holders ?? null)}
            />
            <div className="mt-2 text-sm text-smoke-700">
              <div className="space-y-1 md:hidden">
                <div className="flex items-center">
                  <span>
                    <span className="text-smoke-500">Flavor:</span>{" "}
                    <span className="font-medium text-ink">
                      <ProjectFlavor chainId={urn.chainId as JBChainId} projectId={project.projectId} isRevnet={isRevnet} />
                    </span>
                  </span>
                  {authority ? (
                    <>
                      <span aria-hidden className="mx-2.5 text-smoke-300">
                        |
                      </span>
                      <span>
                        <span className="text-smoke-500">
                          {isRevnet ? "Operator:" : "Owner:"}
                        </span>{" "}
                        <AddressLink
                          showSafe
                          address={authority}
                          chainId={urn.chainId}
                          className="text-smoke-700"
                        />
                      </span>
                    </>
                  ) : null}
                </div>
                <div className="flex items-center">
                  <span>
                    <span className="text-smoke-500">Created:</span>{" "}
                    {formatDate(project.createdAt)}
                  </span>
                  <span aria-hidden className="mx-2.5 text-smoke-300">
                    |
                  </span>
                  <span className="inline-flex items-baseline gap-1.5">
                    <span className="text-smoke-500">On:</span>
                    {chains.map((p) => (
                      <ProjectLink
                        key={p.chainId}
                        href={`/${toUrn(p.chainId, p.projectId)}`}
                        projectHint={{ name, logoUri, tagline }}
                        className="inline-flex translate-y-[2px] transition-opacity hover:opacity-70"
                      >
                        <ChainIcon chainId={p.chainId} standalone />
                      </ProjectLink>
                    ))}
                  </span>
                </div>
              </div>

              <div
                data-project-metadata-inline
                className="hidden items-center whitespace-nowrap md:flex"
              >
                <span>
                  <span className="text-smoke-500">Flavor:</span>{" "}
                  <span className="font-medium text-ink">
                    <ProjectFlavor chainId={urn.chainId as JBChainId} projectId={project.projectId} isRevnet={isRevnet} />
                  </span>
                </span>
                {authority ? (
                  <>
                    <span aria-hidden className="mx-2.5 text-smoke-300">
                      |
                    </span>
                    <span>
                      <span className="text-smoke-500">
                        {isRevnet ? "Operator:" : "Owner:"}
                      </span>{" "}
                      <AddressLink
                        showSafe
                        address={authority}
                        chainId={urn.chainId}
                        className="text-smoke-700"
                      />
                    </span>
                  </>
                ) : null}
                <span aria-hidden className="mx-2.5 text-smoke-300">
                  |
                </span>
                <span>
                  <span className="text-smoke-500">Created:</span>{" "}
                  {formatDate(project.createdAt)}
                </span>
                <span aria-hidden className="mx-2.5 text-smoke-300">
                  |
                </span>
                <span className="inline-flex items-baseline gap-1.5">
                  <span className="text-smoke-500">On:</span>
                  {chains.map((p) => (
                    <ProjectLink
                      key={p.chainId}
                      href={`/${toUrn(p.chainId, p.projectId)}`}
                      projectHint={{ name, logoUri, tagline }}
                      className="inline-flex translate-y-[2px] transition-opacity hover:opacity-70"
                    >
                      <ChainIcon chainId={p.chainId} standalone />
                    </ProjectLink>
                  ))}
                </span>
              </div>
            </div>
          </div>
        </header>

  </>
}

export async function ProjectTreasury({ project, metadata: pending, ...props }: MetadataSectionProps & Omit<ComponentProps<typeof TreasuryCard>, "projectName" | "payDisclosure" | "seeds">) {
  // Started before the metadata wait, so the chain reads run alongside it.
  const seeds = getPaySeeds(props.chainId, props.projectId, props.isRevnet)
  const metadata = await pending
  const { name } = projectMetadataView(project, metadata)
  return (
    <TreasuryCard
      {...props}
      projectName={name}
      payDisclosure={metadata?.payDisclosure}
      seeds={seeds}
    />
  )
}

export async function ProjectOverview({ project, metadata: pending, ...props }: MetadataSectionProps & Omit<ComponentProps<typeof OverviewTab>, "description" | "descriptionFallback" | "socialLinks" | "seeds" | "shopHasItems">) {
  // Started before the metadata wait, so the indexer read runs alongside it.
  const seeds = props.isRevnet ? getPriceHistorySeeds(props.suckerGroupId, props.chainId) : undefined
  const shopHasItems = getShopHasItems(props.chainId, props.projectId, props.isRevnet).catch(() => false)
  const metadata = await pending
  const { description, descriptionFallback, socialLinks } = projectMetadataView(project, metadata)
  return (
    <OverviewTab {...props} description={description} descriptionFallback={descriptionFallback} socialLinks={socialLinks} seeds={seeds} shopHasItems={shopHasItems} />
  )
}

export async function ProjectExtras({ project, metadata: pending, ...props }: MetadataSectionProps & Omit<ComponentProps<typeof ExtrasTab>, "profile">) {
  const metadata = await pending
  const { profile } = projectMetadataView(project, metadata)
  return <ExtrasTab {...props} profile={{ ...profile, payNotice: metadata?.payDisclosure ?? "" }} />
}

export async function ProjectBackOffice({ project, metadata: pending, ...props }: MetadataSectionProps & Omit<ComponentProps<typeof BackOfficeTab>, "profile">) {
  const metadata = await pending
  const { profile } = projectMetadataView(project, metadata)
  return (
    <BackOfficeTab
      {...props}
      profile={{
        ...profile,
        logoUri: metadata?.logoUri ?? project.logoUri ?? null,
        coverImageUri: metadata?.coverImageUri,
        payDisclosure: metadata?.payDisclosure,
      }}
    />
  )
}
