import type { BsActivityEvent } from '@/lib/bendystraw'
import { knownPaymentRouterEntries } from '@/lib/rollout-addresses'

/**
 * Who a payment row can honestly be attributed to, from indexed evidence only.
 *
 * The indexer stores no payer field. A direct `pay` makes the caller the
 * payer, but an internal pay (a fee, a payout split into this project, a
 * routed payment) does not, and the event-level `from` is only the
 * transaction origin — a relayer or bundler as often as the donor. So:
 * a payer is claimed only when the caller IS the transaction origin and no
 * project funded the pay; everything else stays an intermediary or unknown.
 */

type PayFields = Partial<NonNullable<BsActivityEvent['payEvent']>>

export type PayPayer =
  /** The caller provably paid: it is the transaction origin. */
  | { kind: 'payer'; address: string }
  /** A known Juicebox router on this chain; the original payer is unknown. */
  | { kind: 'router'; address: string }
  /** An intermediary that called the terminal; not claimed as the donor. */
  | { kind: 'via'; address: string }
  | { kind: 'project'; projectId: number }

/** A plain 20-byte non-zero address; anything else is unusable as an identity. */
function usableAddress(value: string | null | undefined): string | null {
  if (!value || !/^0x[0-9a-fA-F]{40}$/.test(value)) return null
  return /^0x0{40}$/.test(value) ? null : value
}

function sameAddress(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase()
}

function positiveCount(value: string | null | undefined): boolean {
  try {
    return BigInt(value ?? '0') > 0n
  } catch {
    return false
  }
}

/** Who provably paid one pay event, or null when no one can be named. */
export function payPayer(
  pay: PayFields,
  txFrom: string | null | undefined,
  chainId: number,
): PayPayer | null {
  // A fee or a project-to-project distribution is funded by a project, not by
  // whoever triggered it; an unreadable marker is treated the same way.
  const projects = [pay.feeFromProject, pay.distributionFromProjectId].filter(id => id != null && id !== 0 && id !== '0')
  if (projects.length) {
    const projectId = Number(projects[0])
    return projects.every(id => /^[1-9]\d*$/.test(String(id)) && Number(id) === projectId) && Number.isSafeInteger(projectId)
      ? { kind: 'project', projectId }
      : null
  }
  const caller = usableAddress(pay.caller)
  if (!caller) return null
  if (knownPaymentRouterEntries(chainId).some(entry => sameAddress(entry, caller))) {
    return { kind: 'router', address: caller }
  }
  const origin = usableAddress(txFrom)
  if (origin && sameAddress(origin, caller) && pay.feeFromProject !== undefined && pay.distributionFromProjectId !== undefined) {
    return { kind: 'payer', address: caller }
  }
  return { kind: 'via', address: caller }
}

type PayAttribution = {
  payer: PayPayer | null
  /** Who the minted tokens went to — only when some were actually minted, and
   *  omitted when they went to the proven payer themselves. */
  tokensTo: string | null
  /** The configured recipient when this group supplies no evidence of a token delivery. */
  beneficiary?: string
}

/**
 * Attribution for one feed row's payments: the group's pays plus its token
 * mints (a zero-issuance buyback pay proves its recipient through the remint).
 * Pays that disagree on payer or recipient claim neither — the row's per-pay
 * fragments already name who got what.
 */
export function payAttribution(
  pays: { pay: PayFields; from: string | null | undefined }[],
  mints: { beneficiary?: string | null; count?: string | null }[],
  chainId: number,
): PayAttribution {
  if (!pays.length) return { payer: null, tokensTo: null }
  const roles = pays.map(({ pay, from }) => payPayer(pay, from, chainId))
  const first = roles[0]
  const payer =
    first &&
    roles.every(role => first.kind === 'project'
      ? role?.kind === 'project' && role.projectId === first.projectId
      : role?.kind === first.kind && sameAddress(role.address, first.address))
      ? first
      : null
  const beneficiaries = pays.map(({ pay }) => usableAddress(pay.beneficiary))
  const shared =
    beneficiaries[0] &&
    beneficiaries.every(each => each && sameAddress(each, beneficiaries[0]!))
      ? beneficiaries[0]
      : null
  const received =
    !!shared &&
    (pays.some(({ pay }) => positiveCount(pay.newlyIssuedTokenCount)) ||
      mints.some(
        mint =>
          positiveCount(mint.count) &&
          !!usableAddress(mint.beneficiary) &&
          sameAddress(mint.beneficiary!, shared),
      ))
  const recipient = shared && !(payer && payer.kind !== 'project' && sameAddress(payer.address, shared)) ? shared : null
  if (recipient && !received) return { payer, tokensTo: null, beneficiary: recipient }
  return { payer, tokensTo: recipient }
}
