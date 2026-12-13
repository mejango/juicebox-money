import { activityTitleText } from '@/components/ActivityMeta'
import { activityAmountToken, combinedActivityParts, groupSameTxEvents, projectFeedEvents } from '@/components/activity-summary'
import { getActivityByTx } from '@/lib/bendystraw'
import { lookupEnsName } from '@/lib/ens'
import { truncateAddress } from '@/lib/format'
import { memoMedia } from '@/lib/memo-media'
import { getPreviewPageData, getProjectPageData, getShopItemPreview } from '@/lib/project-server-data'

/**
 * A shared feed row as text for crawlers and its card: the title slot ("0.01 ETH in"),
 * who acted, the note, and the picture (the note's, else the first bought item's).
 * Null when the project has no feed row in that transaction.
 */
export async function getActivityPreview(
  projectChainId: number,
  projectId: number,
  link: { chainId: number; txHash: string },
  { card = false }: { card?: boolean } = {},
) {
  const page = await (card ? getPreviewPageData : getProjectPageData)(projectChainId, projectId)
  if (!page) return null
  const project = page.project
  const events = await getActivityByTx(link.chainId, link.txHash,
    { projectId, suckerGroupId: project.suckerGroupId ?? null }, { policy: 'no-store' })
  const group = groupSameTxEvents(projectFeedEvents(events))[0]
  if (!group) return null
  const parts = combinedActivityParts(group, project.tokenSymbol ?? 'tokens')
  const amountToken = activityAmountToken(parts.amountRaw, parts.amountAsset, null, link.chainId)
  const title = activityTitleText({ ...parts, amountToken }) ?? 'Activity'
  const actor = parts.actor ? (await lookupEnsName(parts.actor).catch(() => null)) ?? truncateAddress(parts.actor) : null
  const note = memoMedia(parts.memo ?? '')
  const mint = group.find(event => event.mintNftEvent)?.mintNftEvent
  const item = !note.mediaUri && mint
    ? await getShopItemPreview(link.chainId, group[0].projectId, project.isRevnet === true,
      { collection: mint.hook.toLowerCase(), tierId: Number(mint.tierId) }).catch(() => null)
    : null
  return {
    title,
    by: actor ? `By ${actor}` : null,
    note: note.text || null,
    pictureUri: note.mediaUri ?? item?.logoUri ?? null,
  }
}
