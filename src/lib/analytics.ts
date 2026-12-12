'use client'

/**
 * Plausible custom events: the one home for event names and what they carry. Each needs a goal of
 * the same name in Plausible (Site settings > Goals) to show up. Never send wallet addresses,
 * hashes or amounts typed by a person: only what a campaign's funnel needs.
 */
export type AnalyticsEvent =
  | 'Project View'
  | 'Project Tab'
  | 'Pay Clicked'
  | 'Payment Submitted'
  | 'Payment Confirmed'
  | 'Payment Failed'
  | 'Shop Item Added'
  | 'Share Link Copied'
  | 'Audit Prompt Copied'
  | 'Sign In Opened'
  | 'Wallet Connected'
  | 'Sign In Failed'
  | 'Wallet Link Opened'
  | 'In-App Browser'
  | 'Create Step'
  | 'Launch Started'
  | 'Launch Failed'
  | 'Project Launched'
  | 'Nav Clicked'
  | 'Onchain Action'

type Props = Record<string, string | number | boolean>

declare global {
  interface Window {
    plausible?: (event: string, options?: { props?: Props }) => void
  }
}

/** The project page's campaign (`project`, `flavor`), added to every event fired while it is open. */
let pageProps: Props = {}

export function setAnalyticsPage(props: Props | null) {
  pageProps = props ?? {}
}

export function track(event: AnalyticsEvent, props: Props = {}) {
  if (typeof window === 'undefined') return
  // Analytics never breaks the flow it observes.
  try {
    window.plausible?.(event, { props: { ...pageProps, ...props } })
  } catch {}
}

type ActionCall = { chainId: number; functionName?: string; data?: string }

/**
 * Any reviewed transaction run (owner edits, holder actions, payments): its main call's function,
 * the last one since approvals come first, or its selector when unnamed, and how the run ended.
 */
export function trackOnchainAction(calls: readonly ActionCall[] | undefined, status: 'done' | 'proposed' | 'failed' | 'cancelled') {
  const main = calls?.at(-1)
  if (!calls || !main) return
  track('Onchain Action', {
    action: main.functionName ?? main.data?.slice(0, 10) ?? 'unknown',
    status,
    chains: new Set(calls.map(call => call.chainId)).size,
  })
}
