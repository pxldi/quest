// Search across all projects (Ctrl/⌘K). A card number, `SN-12` or just `12`, opens that card on Enter.
import { CornerDownLeft, Search as SearchIcon } from 'lucide-react'
import { Dialog } from 'radix-ui'
import { useEffect, useRef, useState } from 'react'
import type { Card, SearchResult } from '../../shared/api.ts'
import { Avatar, StatusIcon, statusLook } from '@/components/bits'
import { api } from './lib/api'
import { toKey } from './lib/cards'
import { useT } from './lib/i18n'
import { navigate } from './lib/router'
import { cn } from './lib/utils'

const OPEN = 'schnipsel:search'
export const openSearch = () => window.dispatchEvent(new Event(OPEN))

export function SearchDialog({ projectKey }: { projectKey?: string }) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const [hits, setHits] = useState<Card[] | null>(null)
  const [sel, setSel] = useState(0)
  const listRef = useRef<HTMLUListElement>(null)

  useEffect(() => {
    const show = () => setOpen(true)
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setOpen((o) => !o)
      }
    }
    window.addEventListener(OPEN, show)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener(OPEN, show)
      window.removeEventListener('keydown', onKey)
    }
  }, [])

  // A key typed in full goes first, whatever the text search finds.
  const jump = toKey(q, projectKey)
  useEffect(() => {
    const term = q.trim()
    if (!term) return setHits(null)
    let live = true
    const timer = setTimeout(() => {
      void api
        .get<SearchResult>(`/search?q=${encodeURIComponent(jump ?? term)}`)
        .then(async (r) => {
          // `12` alone is also a text search: show the card number match first, then the rest.
          if (jump && jump !== term.toUpperCase()) {
            const more = await api.get<SearchResult>(`/search?q=${encodeURIComponent(term)}`)
            return [...r.cards, ...more.cards.filter((c) => !r.cards.some((x) => x.key === c.key))]
          }
          return r.cards
        })
        .then((cards) => live && (setHits(cards), setSel(0)))
        .catch(() => live && setHits([]))
    }, 120)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [q, jump])

  function go(key: string) {
    setOpen(false)
    setQ('')
    setHits(null)
    navigate(`/${key}`)
  }

  function onKeyDown(e: React.KeyboardEvent) {
    const n = hits?.length ?? 0
    if (e.key === 'ArrowDown' && n) {
      e.preventDefault()
      setSel((s) => (s + 1) % n)
    } else if (e.key === 'ArrowUp' && n) {
      e.preventDefault()
      setSel((s) => (s - 1 + n) % n)
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const hit = hits?.[sel]
      // Enter on a card number opens it even before the results arrive.
      if (jump && (!hit || sel === 0)) go(jump)
      else if (hit) go(hit.key)
    }
  }

  useEffect(() => {
    listRef.current?.querySelector('[data-sel="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [sel])

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/30" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed top-[14vh] left-1/2 z-50 flex max-h-[64vh] w-[min(600px,92vw)] -translate-x-1/2 flex-col overflow-hidden rounded-xl border border-line-strong bg-surface shadow-[var(--shadow-lift)] outline-none"
        >
          <Dialog.Title className="sr-only">{t('nav.search')}</Dialog.Title>
          <div className="flex h-12 shrink-0 items-center gap-2.5 border-b border-line px-4">
            <SearchIcon size={15} className="shrink-0 text-fg-3" />
            <input
              autoFocus
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={onKeyDown}
              placeholder={t('search.placeholder')}
              aria-label={t('nav.search')}
              className="min-w-0 flex-1 bg-transparent text-[14px] text-fg outline-none placeholder:text-fg-3"
            />
            {jump && (
              <span className="flex shrink-0 items-center gap-1 rounded-md border border-line px-1.5 text-[11px] leading-[20px] text-fg-3">
                {t('search.jump', { key: jump })} <CornerDownLeft size={11} />
              </span>
            )}
          </div>
          {hits !== null && (
            <ul ref={listRef} className="overflow-y-auto py-1.5">
              {hits.length === 0 ? (
                <li className="px-4 py-6 text-center text-[12.5px] text-fg-3">{t('search.none')}</li>
              ) : (
                hits.map((c, i) => (
                  <li key={c.key}>
                    <button
                      data-sel={i === sel}
                      onMouseMove={() => setSel(i)}
                      onClick={() => go(c.key)}
                      className={cn('flex h-9 w-full items-center gap-2.5 px-4 text-left', i === sel && 'bg-surface-2')}
                    >
                      <StatusIcon look={statusLook('', c.category)} />
                      <span className="w-[68px] shrink-0 font-mono text-[11.5px] font-medium text-fg-2">{c.key}</span>
                      <span className={cn('min-w-0 flex-1 truncate text-[13px]', c.category === 'done' ? 'text-fg-3' : 'text-fg')}>{c.title}</span>
                      {c.assignee && <Avatar person={c.assignee} size={18} />}
                    </button>
                  </li>
                ))
              )}
            </ul>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
