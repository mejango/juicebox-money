'use client'

/**
 * Deterministic-browser-only surface for `test/browser/tall-confirm.spec.ts`.
 *
 * It mounts the real review dialog with content taller than any viewport the
 * spec uses, so the browser can prove the dialog scrolls from its top instead
 * of clipping it. Like `/modal-proof`, it is a route only in the deterministic
 * browser build (see next.config.js).
 */

import { useEffect, useState } from 'react'
import { TxProgress } from '@/components/ui/TxProgress'

export default function TallConfirmProofPage() {
  const [ready, setReady] = useState(false)
  useEffect(() => setReady(true), [])
  if (ready && new URLSearchParams(window.location.search).has('signing')) {
    return <TxProgress open busy onClose={() => {}} title="Confirm ERC-20 deployment"
      rows={[{ label: 'Token name', value: 'Juicebox SOS' }, { label: 'Symbol', value: 'SOS' }]}
      steps={['Ethereum', 'Base', 'Arbitrum', 'Optimism'].map(chain => ({ title: `Deploy the ERC-20 on ${chain}` }))}
      activeIndex={3} relayrProgress={{ callIndexes: [0, 1, 2, 3], event: { phase: 'signing', current: 4, total: 4, chainId: 10 } }}
      status="Review and sign 4/4 chain requests…" />
  }
  return (
    <main data-ready={ready ? 'true' : 'false'}>
      {ready ? (
        <TxProgress
          open
          title="Tall review"
          steps={[{ title: 'First' }, { title: 'Second' }]}
          activeIndex={-1}
          next={{ label: 'Try again', onClick: () => {} }}
          onClose={() => {}}
          rows={[{ label: 'Project owner', value: '0x1111111111111111111111111111111111111111', mono: true }, ...Array.from({ length: 30 }, (_, index) => ({ label: `Row ${index + 1}`, value: `Value ${index + 1}` }))]}
        />
      ) : null}
    </main>
  )
}
