import { activityTitleParts, activityTitleText } from '@/components/ActivityMeta'
import { activityAmountToken, combinedActivityParts, groupSameTxEvents, projectFeedEvents } from '@/components/activity-summary'
import { getActivityByTx } from '@/lib/bendystraw'
import { lookupEnsName } from '@/lib/ens'
import { truncateAddress } from '@/lib/format'
import { memoMedia } from '@/lib/memo-media'
import { getPreviewPageData, getProjectPageData, getShopItemPreview } from '@/lib/project-server-data'

/**
 * A shared feed row as text for crawlers and its card. A purchase leads with what was
 * bought ("Bought Hat", "By x for 0.01 ETH"); anything else with the title slot
 * ("0.01 ETH in", "By x"). The picture is the note's, else the bought item's, else none:
 * the project's logo would read as an item nobody bought.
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
  const mints = group.flatMap(event => event.mintNftEvent ? [event.mintNftEvent] : [])
  const item = mints[0]
    ? await getShopItemPreview(link.chainId, group[0].projectId, project.isRevnet === true,
      { collection: mints[0].hook.toLowerCase(), tierId: Number(mints[0].tierId) }).catch(() => null)
    : null
  const amount = activityTitleParts({ ...parts, amountToken }).amount
  return {
    /** Set for a purchase: the card draws it as its own line above the item's name. */
    label: item ? 'Bought' : null,
    name: item ? `${item.name}${mints.length > 1 ? ` and ${mints.length - 1} more` : ''}` : title,
    title: item ? `Bought ${item.name}${mints.length > 1 ? ` and ${mints.length - 1} more` : ''}` : title,
    by: actor ? `By ${actor}${item && amount ? ` for ${amount}` : ''}` : null,
    note: note.text || null,
    pictureUri: note.mediaUri ?? item?.logoUri ?? null,
  }
}
