'use client'

import { track } from '@/lib/analytics'
import type { Address } from 'viem'
import { useAccount, useConnect, useDisconnect } from 'wagmi'
import { IS_DETERMINISTIC_BROWSER } from '@/providers/Providers'
import { offerableWallets } from '@/lib/wallet-list'
import { useRequestSignIn } from '@/providers/SignInContext'

let signingOut: Promise<void> | null = null

/** One sign-out at a time, app-wide: a second call joins the one under way. */
function signOutOnce(run: () => Promise<unknown>): Promise<void> {
  signingOut ??= run().then(() => undefined).finally(() => { signingOut = null })
  return signingOut
}

/**
 * Wallet state with wagmi as the single source of truth.
 *
 * Wallets connect straight through wagmi connectors (see the `connectors`
 * list, which the sign-in sheet renders as options).
 */
export function useWallet() {
  const { address, isConnected } = useAccount()
  const { connectAsync, connectors } = useConnect()
  const { disconnectAsync: wagmiDisconnect } = useDisconnect()
  const requestSignIn = useRequestSignIn()

  return {
    isConnected,
    address: address as Address | undefined,
    /**
     * A Juicebox Center wallet, which pays through its own review and cannot
     * send these writes. Homerun and Sticky offer one; this app does not.
     */
    isCenterWallet: false,
    /** Wallet connectors the user can pick from (excludes the redundant
     *  injected fallback and duplicate names). */
    connectors: offerableWallets(connectors),
    /** Connect a specific external wallet connector. */
    connectWith: (connectorId: string) => {
      const connector = connectors.find(c => c.id === connectorId)
      if (connector) return connectAsync({ connector })
      return Promise.reject(new Error('Unknown wallet'))
    },
    /** Open the sign-in sheet. */
    openSignIn: () => {
      track('Sign In Opened')
      if (!IS_DETERMINISTIC_BROWSER) requestSignIn()
    },
    disconnect: () => signOutOnce(() => wagmiDisconnect()),
  }
}
