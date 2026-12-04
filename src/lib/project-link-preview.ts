import { createHash } from 'node:crypto'
import { cache } from 'react'
import {
  projectGroupIsIncomplete,
  projectGroupPaymentsCount,
  resolveProjectDeployments,
  type BsProject,
} from '@/lib/bendystraw'
import {
  getPreviewPageData,
  getPreviewSiblings,
  getProjectMetadata,
  getProjectPageData,
  getProjectSiblings,
} from '@/lib/project-server-data'

type ProjectLinkPreview = {
  name: string
  tagline: string | null
  logoUri: string | null
  /** Verified across every known deployment, or null when any part is unknown. */
  paymentsCount: number | null
}

export function projectPreviewSlogan(...values: Array<string | null | undefined>): string | null {
  for (const value of values) {
    const text = value
      ?.replace(/<br\s*\/?>/giu, ' ')
      .replace(/<[^>]+>/gu, ' ')
      .replace(/&amp;/gu, '&')
      .replace(/&quot;/gu, '"')
      .replace(/&#39;|&apos;/gu, "'")
      .replace(/&nbsp;/gu, ' ')
      .replace(/\s+/gu, ' ')
      .trim()
    if (text) return text.slice(0, 240)
  }
  return null
}

/**
 * The group's payment count, only when every deployment states one. A missing
 * or malformed count would silently read as zero, understating the group, so
 * it makes the whole fact unknown instead.
 */
export function knownPaymentsCount(
  deployments: readonly Pick<BsProject, 'paymentsCount'>[],
): number | null {
  if (deployments.some(({ paymentsCount }) => !Number.isSafeInteger(paymentsCount) || paymentsCount < 0)) {
    return null
  }
  const count = projectGroupPaymentsCount(deployments)
  return Number.isSafeInteger(count) ? count : null
}

const linkPreview = (
  pageData: typeof getProjectPageData,
  siblingsOf: typeof getProjectSiblings,
) => cache(
  async (chainId: number, projectId: number): Promise<ProjectLinkPreview | null> => {
    const result = await pageData(chainId, projectId)
    if (!result) return null

    const project = result.project
    const [metadata, siblings] = await Promise.all([
      getProjectMetadata(project.metadataUri),
      !result.degraded && project.suckerGroupId
        ? siblingsOf(chainId, projectId, project.suckerGroupId).catch(() => null)
        : Promise.resolve(result.degraded && project.suckerGroupId ? null : []),
    ])
    const name = metadata?.name?.trim() || project.name || `Project ${project.projectId}`

    return {
      name,
      tagline: projectPreviewSlogan(
        metadata?.projectTagline,
        metadata?.description,
        project.projectTagline,
      ),
      logoUri: metadata?.logoUri?.trim() || project.logoUri,
      // A degraded identity, an unreadable sibling list or an incomplete group
      // could all understate the count; the card shows a number only when the
      // whole group is known.
      paymentsCount:
        result.degraded || siblings === null || projectGroupIsIncomplete(project, siblings)
          ? null
          : knownPaymentsCount(resolveProjectDeployments(project, siblings)),
    }
  },
)

/** The page's own preview: its indexer reads are retried. */
export const getProjectLinkPreview = linkPreview(getProjectPageData, getProjectSiblings)

/** The share card route's preview: each indexer read is asked once. */
export const getCardLinkPreview = linkPreview(getPreviewPageData, getPreviewSiblings)

/** Bumped whenever the card's drawing changes, so scrapers refetch a cached URL. */
export const CARD_DESIGN_VERSION = 2

/** Cache key for the share card: changes exactly when the rendered card does. */
export function previewVersion(preview: ProjectLinkPreview | null): string {
  if (!preview) return `${CARD_DESIGN_VERSION}-0`
  const identity = JSON.stringify([
    preview.name,
    preview.tagline,
    preview.logoUri,
    // The card only draws a verified nonzero count, so zero and unknown share a URL.
    preview.paymentsCount != null && preview.paymentsCount > 0 ? preview.paymentsCount : null,
  ])
  const digest = createHash('sha256').update(identity).digest('base64url').slice(0, 12)
  return `${CARD_DESIGN_VERSION}-${digest}`
}
