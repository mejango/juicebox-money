import { createHash } from 'node:crypto'
import { cache } from 'react'
import {
  projectGroupIsIncomplete,
  getShareCardParticipants,
  resolveProjectDeployments,
} from '@/lib/bendystraw'
import { distinctTokenHolders, projectVolumeUsd } from '@/lib/project-stats'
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
  volumeUsd: string | null
  holders: ReturnType<typeof distinctTokenHolders>
  isRevnet: boolean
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

const linkPreview = (
  pageData: typeof getProjectPageData,
  siblingsOf: typeof getProjectSiblings,
) => cache(
  async (chainId: number, projectId: number, includeStats = true): Promise<ProjectLinkPreview | null> => {
    const result = await pageData(chainId, projectId)
    if (!result) return null

    const project = result.project
    const [metadata, siblings] = await Promise.all([
      getProjectMetadata(project.metadataUri),
      includeStats && !result.degraded && project.suckerGroupId
        ? siblingsOf(chainId, projectId, project.suckerGroupId).catch(() => null)
        : Promise.resolve(result.degraded && project.suckerGroupId ? null : []),
    ])
    const name = metadata?.name?.trim() || project.name || `Project ${project.projectId}`

    const deployments = includeStats && !result.degraded && siblings && !projectGroupIsIncomplete(project, siblings)
      ? resolveProjectDeployments(project, siblings)
      : null
    const holders = deployments
      ? await getShareCardParticipants(deployments)
          .then(page => distinctTokenHolders(page, deployments.length === 1))
          .catch(() => null)
      : null

    return {
      name,
      tagline: projectPreviewSlogan(
        metadata?.projectTagline,
        metadata?.description,
        project.projectTagline,
      ),
      logoUri: metadata?.logoUri?.trim() || project.logoUri,
      isRevnet: project.isRevnet === true,
      volumeUsd: deployments ? projectVolumeUsd(deployments) : null,
      holders,
    }
  },
)

/** The page's own preview: its indexer reads are retried. */
export const getProjectLinkPreview = linkPreview(getProjectPageData, getProjectSiblings)

/** The share card route's preview: each indexer read is asked once. */
export const getCardLinkPreview = linkPreview(getPreviewPageData, getPreviewSiblings)

/** Bumped whenever the card's drawing changes, so scrapers refetch a cached URL. */
export const CARD_DESIGN_VERSION = 3

/** Cache key for the share card: changes exactly when the rendered card does. */
export function previewVersion(preview: ProjectLinkPreview | null): string {
  if (!preview) return `${CARD_DESIGN_VERSION}-0`
  const identity = JSON.stringify([
    preview.name,
    preview.tagline,
    preview.logoUri,
    preview.volumeUsd,
    preview.holders,
    preview.isRevnet,
  ])
  const digest = createHash('sha256').update(identity).digest('base64url').slice(0, 12)
  return `${CARD_DESIGN_VERSION}-${digest}`
}
