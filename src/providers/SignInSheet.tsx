'use client'

import { track } from '@/lib/analytics'
import { useEffect, useState } from 'react'
import { useMobileWallet } from '@bananapus/nana-sdk-core/review/react'
import { WalletIcon } from '@/components/BrandMarks'
import { ModalShell } from '@/components/ui/ModalShell'
import { ViewAsForm } from '@/components/ViewAsForm'
import { useWallet } from '@/hooks/useWallet'
import { mobileWalletLinks, walletDappUrl } from '@/lib/walletLinks'

/**
 * Every way in: the wallets this browser announces, WalletConnect for one on
 * another device, and a handoff into a wallet app's own browser on a phone.
 *
 * Sign-in is reachable from inside other modals. ModalShell opens in the top
 * layer above them.
 */
export default function SignInSheet({ onClose }: { onClose: () => void }) {
  const { connectors, connectWith } = useWallet()
  const mobileWallet = useMobileWallet()
  const [error, setError] = useState<string | null>(null)
  const [viewAsOpen, setViewAsOpen] = useState(false)
  const [pairingQr, setPairingQr] = useState<string | null>(null)
  const [pairingUri, setPairingUri] = useState<string | null>(null)

  // WalletConnect runs with its own modal suppressed, so the pairing URI
  // arrives as a connector message and this sheet is what shows it.
  useEffect(() => {
    const wc = connectors.find(connector => connector.id === 'walletConnect')
    if (!wc) return
    let live = true
    const onMessage = ({ type, data }: { type: string; data?: unknown }) => {
      if (type !== 'display_uri' || typeof data !== 'string') return
      setPairingUri(data)
      void import('qrcode')
        .then(qr =>
          qr.toDataURL(data, { margin: 1, width: 320, errorCorrectionLevel: 'M' }),
        )
        .then(url => {
          if (live) setPairingQr(url)
        })
        .catch(() => {
          // The link below still works without it.
        })
    }
    wc.emitter.on('message', onMessage)
    return () => {
      live = false
      wc.emitter.off('message', onMessage)
    }
  }, [connectors])

  return (
    <ModalShell title="Sign in" maxWidth="max-w-sm" onClose={onClose}>
      {pairingUri ? (
        <div className="mb-4 rounded-lg border border-smoke-200 bg-white p-3 text-center">
          <p className="text-xs text-smoke-700">
            Scan with your wallet app, or open it on this device.
          </p>
          {pairingQr ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={pairingQr}
              alt="WalletConnect pairing QR code"
              className="mx-auto mt-2 h-40 w-40"
            />
          ) : null}
          <a
            href={pairingUri}
            className="btn-primary mt-2 flex h-10 items-center justify-center text-sm no-underline"
          >
            Open in wallet app
          </a>
        </div>
      ) : null}

      {/* The list's height is reserved: EIP-6963 wallets announce themselves
          over the first few hundred milliseconds. */}
      <div className="flex min-h-11 flex-col gap-1.5">
        {connectors.map(connector => (
          <button
            key={connector.id}
            type="button"
            onClick={() => {
              setError(null)
              connectWith(connector.id)
                .then(() => {
                  track('Wallet Connected', { wallet: connector.name })
                  onClose()
                })
                .catch(cause =>
                  setError(cause instanceof Error ? cause.message : String(cause)),
                )
            }}
            className="btn-secondary flex h-11 w-full items-center justify-start gap-3 px-4 text-sm"
          >
            <WalletIcon
              id={connector.id}
              icon={connector.icon}
              className="h-5 w-5 shrink-0"
            />
            {connector.name}
          </button>
        ))}
      </div>

      {/* A phone browser with no injected wallet can still get there, but
          only by reopening the page inside the wallet's own browser. */}
      {mobileWallet === 'handoff' && typeof window !== 'undefined' ? (
        <>
          <p className="mb-2 mt-4 text-xs text-smoke-500">Open in a wallet app</p>
          <div className="flex flex-wrap gap-1.5">
            {mobileWalletLinks(window.location.href).map(link => (
              <a
                key={link.name}
                href={link.url}
                className="btn-secondary flex h-10 items-center px-3 text-xs no-underline"
              >
                {link.name}
              </a>
            ))}
            {typeof navigator.share === 'function' ? (
              <button
                type="button"
                onClick={() => {
                  void navigator
                    .share({
                      title: document.title,
                      url: walletDappUrl(window.location.href),
                    })
                    .catch(cause => {
                      if (cause instanceof Error && cause.name === 'AbortError') return
                      console.error('Wallet handoff share failed:', cause)
                    })
                }}
                className="btn-secondary flex h-10 items-center px-3 text-xs"
              >
                Other…
              </button>
            ) : null}
          </div>
        </>
      ) : null}

      {error ? <p className="mt-3 text-xs text-error-500">{error}</p> : null}

      {/* Looking without signing in. Folded away by default: it answers a
          different question from the ways in above. */}
      <div className="mt-6 border-t border-smoke-200 pt-3">
        <button
          type="button"
          onClick={() => setViewAsOpen(open => !open)}
          aria-expanded={viewAsOpen}
          className="text-xs text-smoke-500 underline underline-offset-2 hover:text-smoke-700"
        >
          View as…
        </button>
        {viewAsOpen ? (
          <>
            <p className="mt-1.5 text-xs text-smoke-500">
              You can browse the site as if you were a different account.
            </p>
            <div className="mt-2">
              <ViewAsForm onDone={onClose} />
            </div>
          </>
        ) : null}
      </div>
    </ModalShell>
  )
}
