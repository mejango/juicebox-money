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
  | 'Launch Started'
  | 'Project Launched'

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
  window.plausible?.(event, { props: { ...pageProps, ...props } })
}
