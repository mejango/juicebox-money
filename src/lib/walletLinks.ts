// ipfs.io 302s page loads to the inbrowser.link service worker (sunset 2026-09-21) and path gateways either
// send a default-src 'self' CSP (Filebase) or download HTML (JB Center), so wallet browsers get the eth.sucks
// subdomain gateway, which serves the site without a service worker.
const WALLET_SAFE_GATEWAY_HOST = 'eth.sucks'
const SUBDOMAIN_IPFS_SUFFIXES = [
  '.ipfs.inbrowser.link',
  '.ipfs.dweb.link',
  '.ipfs.w3s.link',
] as const

function ipfsPathUrl(
  cid: string,
  pathname: string,
  search: string,
  hash: string,
) {
  return `https://${cid}.${WALLET_SAFE_GATEWAY_HOST}${pathname || '/'}${search}${hash}`
}

/** Use a non-service-worker gateway in wallet browsers, which may not support IPFS gateway service workers. */
export function walletDappUrl(href: string) {
  let url: URL
  try {
    url = new URL(href)
  } catch {
    return href
  }

  const hostname = url.hostname.toLowerCase()
  for (const suffix of SUBDOMAIN_IPFS_SUFFIXES) {
    if (hostname.endsWith(suffix) && hostname.length > suffix.length) {
      return ipfsPathUrl(
        hostname.slice(0, -suffix.length),
        url.pathname,
        url.search,
        url.hash,
      )
    }
  }

  if (hostname === 'ipfs.inbrowser.link') {
    const match = /^\/ipfs\/([^/]+)(\/.*)?$/.exec(url.pathname)
    if (match) {
      return ipfsPathUrl(
        match[1],
        match[2] || '/',
        url.search,
        url.hash,
      )
    }
  }

  return href
}

// Each wallet's own app scheme, not its web link: iOS sent the web links to the wallet's website
// instead of the app (seen with link.trustwallet.com). A scheme opens the installed app directly.
export function mobileWalletLinks(href: string) {
  const full = walletDappUrl(href)
  const schemeless = encodeURIComponent(full.replace(/^https?:\/\//i, ''))
  const encoded = encodeURIComponent(full)
  return [
    { name: 'MetaMask', url: `metamask://dapp/${schemeless}` },
    { name: 'Coinbase Wallet', url: `cbwallet://dapp?url=${encoded}` },
    { name: 'Trust Wallet', url: `trust://open_url?coin_id=60&url=${encoded}` },
  ]
}

/**
 * A WalletConnect pairing, opened in a chosen phone wallet. A bare `wc:` link
 * goes to whichever single app claimed the scheme (or none on iOS), so each
 * wallet gets its own link carrying the same pairing. The schemes are the
 * wallets' native links in the WalletConnect registry, used the way AppKit
 * uses them on a phone: they open the installed app directly, where the web
 * (universal) links can land on the wallet's website instead.
 */
const WALLETCONNECT_WALLETS = [
  { name: 'Rainbow', scheme: 'rainbow://' },
  { name: 'MetaMask', scheme: 'metamask://' },
  { name: 'Trust Wallet', scheme: 'trust://' },
  { name: 'Zerion', scheme: 'zerion://' },
  { name: 'Uniswap', scheme: 'uniswap://' },
  { name: 'Rabby', scheme: 'rabby://' },
] as const

export function walletConnectLinks(pairingUri: string): { name: string; url: string }[] {
  const uri = encodeURIComponent(pairingUri)
  return [
    ...WALLETCONNECT_WALLETS.map(wallet => ({ name: wallet.name, url: `${wallet.scheme}wc?uri=${uri}` })),
    { name: 'Other wallet', url: pairingUri },
  ]
}

/**
 * The app whose built-in browser this page is open in, or null. These browsers
 * block wallet links and pop-ups, so sign-in sends people to their real
 * browser instead. X and Telegram on iOS open links in Safari's own view,
 * which works, and carry no marker.
 */
export function inAppBrowser(userAgent: string): string | null {
  const apps: [RegExp, string][] = [
    [/Instagram/i, 'Instagram'],
    [/FBAN|FBAV|FB_IAB/i, 'Facebook'],
    [/BytedanceWebview|musical_ly|TikTok/i, 'TikTok'],
    [/LinkedInApp/i, 'LinkedIn'],
    [/Snapchat/i, 'Snapchat'],
    [/\bLine\//i, 'LINE'],
    [/Twitter/i, 'X'],
    [/Telegram/i, 'Telegram'],
  ]
  return apps.find(([pattern]) => pattern.test(userAgent))?.[1] ?? null
}

/** A link that reopens this page in the phone's own browser, or null where there is none. */
export function systemBrowserUrl(href: string, userAgent: string): string | null {
  if (/iPhone|iPad|iPod/i.test(userAgent)) return `x-safari-${href}`
  if (/Android/i.test(userAgent)) {
    const url = new URL(href)
    return `intent://${url.host}${url.pathname}${url.search}${url.hash}#Intent;scheme=https;action=android.intent.action.VIEW;end`
  }
  return null
}

/** Why a sign-in failed, in a few buckets: what the event records, never the raw message. */
export function signInFailureReason(cause: unknown): string {
  const error = cause as { name?: string; code?: number; message?: string } | null
  const text = `${error?.name ?? ''} ${error?.message ?? String(cause)}`
  if (error?.code === 4001 || /UserRejected|reject|denied|cancel/i.test(text)) return 'rejected'
  if (error?.code === -32002 || /already pending/i.test(text)) return 'already pending'
  if (/ProviderNotFound|ConnectorNotFound|not found|not installed/i.test(text)) return 'no wallet'
  if (/timeout|timed out|expired/i.test(text)) return 'timed out'
  return 'other'
}
