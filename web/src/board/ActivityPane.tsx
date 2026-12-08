// What happened on this board, newest first, with who did it and through which token.
import { X } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import type { EventsPage, SchnipselEvent } from '../../../shared/api.ts'
import { IconButton } from '@/components/bits'
import { api } from '@/lib/api'
import { useT } from '@/lib/i18n'
import { subscribe } from '@/lib/live'
import { EventList } from './sections'

export function ActivityPane({ projectKey, boardId, onClose, onOpen }: { projectKey: string; boardId: number; onClose: () => void; onOpen: (key: string) => void }) {
  const t = useT()
  const [events, setEvents] = useState<SchnipselEvent[] | null>(null)

  // The API pages oldest first, so read to the end and keep the last 200 of this board.
  const load = useCallback(async () => {
    let since = 0
    let kept: SchnipselEvent[] = []
    for (let i = 0; i < 20; i++) {
      const page = await api.get<EventsPage>(`/events?project=${projectKey}&since=${since}&limit=1000`)
      kept = [...kept, ...page.events.filter((e) => e.boardId === boardId)].slice(-200)
      since = page.lastEventId
      if (!page.more) break
    }
    setEvents(kept.reverse())
  }, [projectKey, boardId])

  useEffect(() => {
    void load()
    return subscribe({
      event: (e) => {
        if (e.boardId === boardId) setEvents((list) => (list ? [e, ...list].slice(0, 200) : list))
      },
      resync: () => void load(),
    })
  }, [boardId, load])

  return (
    <>
      <div className="flex h-12 shrink-0 items-center gap-2.5 border-b border-line px-4">
        <span className="text-[13px] font-semibold text-fg">{t('activity.board')}</span>
        <span className="ml-auto">
          <IconButton label={t('common.close')} onClick={onClose}>
            <X size={15} />
          </IconButton>
        </span>
      </div>
      <div className="flex-1 overflow-y-auto px-4 py-4">
        {events === null ? (
          <div className="space-y-3">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="skeleton h-8 rounded-lg" />
            ))}
          </div>
        ) : events.length === 0 ? (
          <p className="text-[12.5px] text-fg-3">{t('activity.none')}</p>
        ) : (
          <EventList events={events} onOpen={onOpen} />
        )}
      </div>
    </>
  )
}
