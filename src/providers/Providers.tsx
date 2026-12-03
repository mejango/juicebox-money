'use client'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  lazy,
  PropsWithChildren,
  Suspense,
  useCallback,
  useEffect,
  useState,
} from 'react'
import { createConfig, injected, WagmiProvider } from 'wagmi'
import { TransactionReviewProvider } from '@/components/TransactionReviewProvider'
import { SUPPORTED_CHAINS } from '@/lib/chains'
import { jbCenterRpcTransport } from '@/lib/jbcenter-rpc'
import { installQueryPersistence } from '@/lib/query-persist'
import { watchSafeWalletPeer } from '@/lib/safe-wallet-peer'
import { ProjectRouteProvider } from './ProjectRouteContext'
import { SignInContext } from './SignInContext'
import { externalWalletConnectors } from './wallet-connectors'
import {
  arbitrum,
  arbitrumSepolia,
  base,
  baseSepolia,
  mainnet,
  optimism,
  optimismSepolia,
  sepolia,
} from '@bananapus/nana-sdk-core/chains'

export const IS_DETERMINISTIC_BROWSER =
  process.env.NEXT_PUBLIC_DETERMINISTIC_BROWSER === 'true'
export { SUPPORTED_CHAINS } from '@/lib/chains'

const transports = {
  [mainnet.id]: jbCenterRpcTransport(mainnet.id),
  [optimism.id]: jbCenterRpcTransport(optimism.id),
  [base.id]: jbCenterRpcTransport(base.id),
  [arbitrum.id]: jbCenterRpcTransport(arbitrum.id),
  [sepolia.id]: jbCenterRpcTransport(sepolia.id),
  [optimismSepolia.id]: jbCenterRpcTransport(optimismSepolia.id),
  [baseSepolia.id]: jbCenterRpcTransport(baseSepolia.id),
  [arbitrumSepolia.id]: jbCenterRpcTransport(arbitrumSepolia.id),
}

const SignInSheet = lazy(() => import('./SignInSheet'))

/**
 * The app's single wagmi config — the one source of truth for connections,
 * chain switching, and writes. EIP-6963 discovery plus a generic injected
 * fallback cover browser wallets. Every remaining wallet — WalletConnect,
 * Coinbase, Safe — sits behind a lazy delegate, so no vendor SDK is downloaded
 * until that wallet is picked or restored. `reconnect()` probes every connector
 * on mount, which is exactly what those delegates short-circuit.
 */
export const wagmiConfig = createConfig({
  chains: SUPPORTED_CHAINS,
  transports,
  connectors: IS_DETERMINISTIC_BROWSER
    ? []
    : [
        injected({ shimDisconnect: true }),
        ...externalWalletConnectors(),
      ],
  multiInjectedProviderDiscovery: !IS_DETERMINISTIC_BROWSER,
  ssr: true,
})

/**
 * Root providers: react-query + wagmi only. Both render children
 * synchronously, so server-rendered pages stream unblocked.
 */
export function Providers({ children }: PropsWithChildren) {
  const [queryClient] = useState(() => {
    const client = new QueryClient({
      defaultOptions: {
        queries: {
          staleTime: 30_000,
          gcTime: 10 * 60_000,
          retry: 1,
          refetchOnWindowFocus: false,
        },
      },
    })
    return client
  })
  // Keep restoration off the document's initial load. A component may still hydrate
  // later: persisted reads use useKeptQuery to match their own server render before
  // showing browser data, independently of this provider's lifecycle.
  useEffect(() => {
    let teardown: (() => void) | undefined
    const restore = () => {
      teardown = installQueryPersistence(queryClient)
    }
    if (document.readyState === 'complete') restore()
    else window.addEventListener('load', restore, { once: true })
    return () => {
      window.removeEventListener('load', restore)
      teardown?.()
    }
  }, [queryClient])
  const [signInOpen, setSignInOpen] = useState(false)

  // Safe{Wallet} over WalletConnect proposes like the Safe app, and only the
  // WalletConnect session's peer tells it apart from other wallets.
  useEffect(() => watchSafeWalletPeer(wagmiConfig), [])

  const requestSignIn = useCallback(() => {
    if (!IS_DETERMINISTIC_BROWSER) setSignInOpen(true)
  }, [])
  const closeSignIn = useCallback(() => setSignInOpen(false), [])

  return (
    <QueryClientProvider client={queryClient}>
      <WagmiProvider
        config={wagmiConfig}
        reconnectOnMount={!IS_DETERMINISTIC_BROWSER}
      >
        <SignInContext.Provider value={requestSignIn}>
          <ProjectRouteProvider>
            <TransactionReviewProvider>{children}</TransactionReviewProvider>
          </ProjectRouteProvider>
          {signInOpen ? (
            <Suspense fallback={null}>
              <SignInSheet onClose={closeSignIn} />
            </Suspense>
          ) : null}
        </SignInContext.Provider>
      </WagmiProvider>
    </QueryClientProvider>
  )
}
