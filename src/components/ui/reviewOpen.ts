import { createContext } from 'react'

/** Whether the transaction review is open; null where no review surface is mounted. */
export const ReviewOpenContext = createContext<boolean | null>(null)
