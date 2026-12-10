import { BaseError, ContractFunctionRevertedError } from 'viem'

/** A revert means the chain answered, so a missing feed (or similar) is a fact about the
 *  protocol rather than about the network. */
export function contractReverted(error: unknown): boolean {
  return (
    error instanceof BaseError &&
    !!error.walk(cause => cause instanceof ContractFunctionRevertedError)
  )
}
