// Card keys (`SN-12`): where a card lives, and a short-lived cache of cards for hover previews.
import type { CardDetail } from '../../../shared/api.ts'
import { api } from './api'
import { subscribe } from './live'

/** Copies text; falls back to a hidden textarea where the browser refuses the clipboard API. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    const el = document.createElement('textarea')
    el.value = text
    el.style.cssText = 'position:fixed;opacity:0'
    document.body.append(el)
    el.select()
    const ok = document.execCommand('copy')
    el.remove()
    return ok
  }
}

export const KEY_RE = /^[A-Z][A-Z0-9]{1,9}-\d+$/

/** Turns what someone typed into a key: `sn-12` and `SN-12` as they are, `12` in the given project. */
export function toKey(input: string, projectKey?: string): string | null {
  const q = input.trim().toUpperCase().replace(/^#/, '')
  if (KEY_RE.test(q)) return q
  if (projectKey && /^\d{1,9}$/.test(q)) return `${projectKey}-${Number(q)}`
  return null
}

// Boards fill this as they load, so opening a card on a board needs no request.
const where = new Map<string, { projectKey: string; boardId: number }>()

export function remember(cards: { key: string; projectKey: string; boardId: number }[]): void {
  for (const c of cards) where.set(c.key, { projectKey: c.projectKey, boardId: c.boardId })
}

export function locate(key: string): { projectKey: string; boardId: number } | undefined {
  return where.get(key)
}

// Previews may be a few seconds stale; any event on the card drops it.
const cache = new Map<string, { at: number; card: Promise<CardDetail> }>()

export function getCard(key: string): Promise<CardDetail> {
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < 60_000) return hit.card
  const card = api.get<CardDetail>(`/cards/${key}`)
  cache.set(key, { at: Date.now(), card })
  card.then((c) => remember([c])).catch(() => cache.delete(key))
  return card
}

subscribe({
  event: (e) => {
    if (e.cardKey) cache.delete(e.cardKey)
  },
  resync: () => cache.clear(),
})
