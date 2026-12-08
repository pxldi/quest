// How the board shows lists of the done category (Done, Cancelled): as they are, faded, or
// collapsed to a narrow strip. Stored per browser, like the card-open setting.
import { useSyncExternalStore } from 'react'

export type Finished = 'show' | 'fade' | 'collapse'

const listeners = new Set<() => void>()

function stored(): Finished {
  const v = localStorage.getItem('finishedLists')
  return v === 'show' || v === 'fade' ? v : 'collapse'
}

export function setFinished(mode: Finished): void {
  localStorage.setItem('finishedLists', mode)
  listeners.forEach((l) => l())
}

export function useFinished(): Finished {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    stored,
  )
}
