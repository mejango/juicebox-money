'use client'

import { createContext, useContext } from 'react'

/** Opens the sign-in sheet. */
export const SignInContext = createContext<() => void>(() => {})

export function useRequestSignIn() {
  return useContext(SignInContext)
}
