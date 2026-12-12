import { describe, expect, it } from 'vitest'
import {
  inAppBrowser,
  mobileWalletLinks,
  signInFailureReason,
  systemBrowserUrl,
  walletConnectLinks,
  walletDappUrl,
} from '@/lib/walletLinks'

const CID = 'bafybeif2pn5x3mxfhin4cflqyeu3spqlanc3r6nutyufh7ijw54gggtdra'

describe('mobile wallet links', () => {
  it('rewrites every deployed IPFS subdomain gateway for a wallet browser', () => {
    for (const gateway of ['inbrowser.link', 'dweb.link', 'w3s.link']) {
      expect(walletDappUrl(`https://${CID}.ipfs.${gateway}/project#pay`)).toBe(
        `https://${CID}.eth.sucks/project#pay`,
      )
    }
  })

  it('creates a MetaMask dapp handoff without losing the current route', () => {
    const page = `https://juicebox.money/base:1?tab=pay#checkout`
    const metamask = mobileWalletLinks(page)[0]
    expect(metamask.name).toBe('MetaMask')
    expect(decodeURIComponent(metamask.url.split('/dapp/')[1])).toBe(
      page.replace(/^https?:\/\//, ''),
    )
  })
})

describe('walletConnectLinks', () => {
  const pairing = 'wc:abc@2?relay-protocol=irn&symKey=xyz'
  it('opens the same pairing in each wallet, then any wallet', () => {
    const links = walletConnectLinks(pairing)
    const encoded = encodeURIComponent(pairing)
    expect(links.map(link => link.name)).toEqual(['Rainbow', 'MetaMask', 'Trust Wallet', 'Zerion', 'Uniswap', 'Rabby', 'Other wallet'])
    expect(links[0].url).toBe(`rainbow://wc?uri=${encoded}`)
    expect(links[2].url).toBe(`trust://wc?uri=${encoded}`)
    expect(links[5].url).toBe(`rabby://wc?uri=${encoded}`)
    expect(links[6].url).toBe(pairing)
  })
})

describe('inAppBrowser', () => {
  it('names the app browsers that block wallet links, and not Safari or Chrome', () => {
    expect(inAppBrowser('Mozilla/5.0 (iPhone) AppleWebKit Instagram 300.0')).toBe('Instagram')
    expect(inAppBrowser('Mozilla/5.0 (iPhone) [FBAN/FBIOS;FBAV/400.0]')).toBe('Facebook')
    expect(inAppBrowser('Mozilla/5.0 (Linux; Android 14) TwitterAndroid')).toBe('X')
    expect(inAppBrowser('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) Version/18.0 Mobile Safari/604.1')).toBeNull()
    expect(inAppBrowser('Mozilla/5.0 (Linux; Android 14) Chrome/130.0 Mobile Safari/537.36')).toBeNull()
  })
})

describe('systemBrowserUrl', () => {
  it('reopens the page in Safari on iOS and Chrome on Android', () => {
    expect(systemBrowserUrl('https://juicebox.money/eth:13#shop', 'iPhone')).toBe('x-safari-https://juicebox.money/eth:13#shop')
    expect(systemBrowserUrl('https://juicebox.money/eth:13?a=1', 'Linux; Android 14')).toBe(
      'intent://juicebox.money/eth:13?a=1#Intent;scheme=https;action=android.intent.action.VIEW;end',
    )
    expect(systemBrowserUrl('https://juicebox.money/', 'Macintosh')).toBeNull()
  })
})

describe('signInFailureReason', () => {
  it('buckets wallet errors without keeping their text', () => {
    expect(signInFailureReason({ code: 4001, message: 'User rejected the request.' })).toBe('rejected')
    expect(signInFailureReason({ name: 'UserRejectedRequestError', message: 'x' })).toBe('rejected')
    expect(signInFailureReason({ code: -32002, message: 'Request already pending' })).toBe('already pending')
    expect(signInFailureReason(new Error('Provider not found.'))).toBe('no wallet')
    expect(signInFailureReason(new Error('Request expired. Please try again.'))).toBe('timed out')
    expect(signInFailureReason(new Error('boom'))).toBe('other')
  })
})

describe('mobileWalletLinks', () => {
  it('opens each wallet app by its own scheme, not a web link that can land on the wallet site', () => {
    const encoded = encodeURIComponent('https://juicebox.money/eth:13')
    expect(mobileWalletLinks('https://juicebox.money/eth:13').map(link => link.url)).toEqual([
      `metamask://dapp/${encodeURIComponent('juicebox.money/eth:13')}`,
      `cbwallet://dapp?url=${encoded}`,
      `trust://open_url?coin_id=60&url=${encoded}`,
    ])
  })
})
