// How a click on a card opens it: centred over the board, or in the side panel. Stored per
// browser, like the language and the theme.
import { useSyncExternalStore } from 'react'

export type CardOpen = 'modal' | 'panel'

const listeners = new Set<() => void>()

function stored(): CardOpen {
  return localStorage.getItem('cardOpen') === 'panel' ? 'panel' : 'modal'
}

export function setCardOpen(mode: CardOpen): void {
  localStorage.setItem('cardOpen', mode)
  listeners.forEach((l) => l())
}

export function useCardOpen(): CardOpen {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    stored,
  )
}
