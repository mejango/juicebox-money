import type { ReactNode } from 'react'
import { TxError } from './TxError'

/** A read that stops an action or a section: the failure box, with the way out inside it. */
export function ReadFailed({
  children,
  retry,
  fetching = false,
}: {
  children: ReactNode
  retry: () => unknown
  fetching?: boolean
}) {
  return (
    <div role="alert">
      <TxError
        error={
          <>
            {children}{' '}
            <button
              type="button"
              disabled={fetching}
              onClick={() => void retry()}
              className="font-medium underline underline-offset-2 disabled:opacity-50"
            >
              {fetching ? 'Retrying…' : 'Try again'}
            </button>
          </>
        }
      />
    </div>
  )
}
