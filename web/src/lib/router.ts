// A tiny history router: the app has a handful of routes and needs no library for them.
import { useSyncExternalStore } from 'react'

const listeners = new Set<() => void>()
window.addEventListener('popstate', () => listeners.forEach((l) => l()))

export function navigate(to: string, opts: { replace?: boolean } = {}): void {
  if (to === location.pathname + location.search) return
  if (opts.replace) history.replaceState(null, '', to)
  else history.pushState(null, '', to)
  listeners.forEach((l) => l())
}

export function useLocation(): { path: string; query: URLSearchParams } {
  const href = useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => location.pathname + location.search,
  )
  const url = new URL(href, location.origin)
  return { path: url.pathname, query: url.searchParams }
}

export type Route =
  | { name: 'home' }
  | { name: 'board'; projectKey: string; boardId: number; card: string | null }
  | { name: 'card'; key: string }
  | { name: 'settings' }
  | { name: 'connect' }
  | { name: 'consent' }

export function match(path: string, query: URLSearchParams): Route {
  const board = /^\/p\/([A-Z][A-Z0-9]{1,9})\/b\/(\d+)\/?$/.exec(path)
  if (board) return { name: 'board', projectKey: board[1], boardId: Number(board[2]), card: query.get('card') }
  const card = /^\/([A-Z][A-Z0-9]{1,9}-\d+)\/?$/.exec(path)
  if (card) return { name: 'card', key: card[1] }
  if (path === '/settings') return { name: 'settings' }
  if (path === '/connect') return { name: 'connect' }
  if (path === '/oauth/consent') return { name: 'consent' }
  return { name: 'home' }
}

/** An open card has its own short URL, `/SN-12`; the board it is on comes from the card. */
export const boardPath = (projectKey: string, boardId: number, card?: string | null) => (card ? `/${card}` : `/p/${projectKey}/b/${boardId}`)
