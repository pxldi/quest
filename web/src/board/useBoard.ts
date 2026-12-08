// A board's snapshot, kept current from the live socket. card.updated carries the whole card, so
// it is applied in place; everything else that touches the board (moves, new cards, counts) is
// followed by a fresh snapshot, because sibling positions and counts are not in the event.
import { useCallback, useEffect, useRef, useState } from 'react'
import type { BoardSnapshot, Card } from '../../../shared/api.ts'
import { api, ApiFailure } from '@/lib/api'
import { subscribe } from '@/lib/live'

export function useBoard(boardId: number) {
  const [snap, setSnap] = useState<BoardSnapshot | null>(null)
  const [error, setError] = useState<ApiFailure | Error | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const last = useRef(0)

  const refetch = useCallback(async () => {
    try {
      const s = await api.get<BoardSnapshot>(`/boards/${boardId}`)
      last.current = s.lastEventId
      setSnap(s)
      setError(null)
    } catch (err) {
      setError(err as Error)
    }
  }, [boardId])

  const soon = useCallback(() => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => void refetch(), 120)
  }, [refetch])

  useEffect(() => {
    void refetch()
    const off = subscribe({
      event: (e) => {
        if (e.id <= last.current) return
        if (e.type === 'member.added' || e.type === 'member.removed' || e.type === 'project.updated') {
          soon()
          return
        }
        if (e.boardId !== boardId) return
        if (e.type === 'board.deleted') {
          setError(new ApiFailure(404, 'not_found', 'deleted'))
          return
        }
        if (e.type === 'card.updated' && !e.changes.some((c) => c.field === 'parent')) {
          setSnap((s) => (s ? upsert(s, e.card) : s))
          if (e.changes.some((c) => c.field === 'labels')) soon()
          return
        }
        soon()
      },
      resync: () => void refetch(),
    })
    return () => {
      off()
      if (timer.current) clearTimeout(timer.current)
    }
  }, [boardId, refetch, soon])

  return { snap, setSnap, error, refetch }
}

function upsert(s: BoardSnapshot, card: Card): BoardSnapshot {
  const list = card.parentKey ? 'subtasks' : 'cards'
  if (card.archived || card.trashed) return { ...s, [list]: s[list].filter((c) => c.key !== card.key) }
  return { ...s, [list]: s[list].map((c) => (c.key === card.key ? card : c)) }
}
