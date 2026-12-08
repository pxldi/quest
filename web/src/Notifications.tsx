// The notifications popover: changes on cards the person follows.
import { CheckCheck } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import type { Notification, NotificationsPage } from '../../shared/api.ts'
import { Avatar, Who } from '@/components/bits'
import { useApp } from './App'
import { api } from './lib/api'
import { EventText } from './board/sections'
import { useT } from './lib/i18n'
import { subscribe } from './lib/live'
import { boardPath, navigate } from './lib/router'
import { ago, dateTime } from './lib/time'

export function Notifications({ onNavigate }: { onNavigate: () => void }) {
  const t = useT()
  const { me, setUnread } = useApp()
  const [list, setList] = useState<Notification[] | null>(null)
  const [unreadOnly, setUnreadOnly] = useState(false)

  const load = useCallback(async () => {
    const page = await api.get<NotificationsPage>(`/notifications?limit=60${unreadOnly ? '&unread=true' : ''}`)
    setList(page.notifications)
    setUnread(page.unread)
  }, [unreadOnly, setUnread])

  useEffect(() => {
    void load()
    return subscribe({ notification: (n) => setList((l) => (l ? [n, ...l] : l)) })
  }, [load])

  async function open(n: Notification) {
    if (!n.read) {
      const r = await api.post<{ unread: number }>('/notifications/read', { ids: [n.id] })
      setUnread(r.unread)
    }
    if (n.event.cardKey && n.event.boardId) navigate(boardPath(n.event.projectKey, n.event.boardId, n.event.cardKey))
    onNavigate()
  }

  return (
    <div className="flex max-h-[min(560px,80vh)] w-[380px] flex-col overflow-hidden rounded-xl border border-line-strong bg-surface shadow-[var(--shadow-lift)]">
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-line px-3.5">
        <span className="text-[13px] font-semibold text-fg">{t('notif.title')}</span>
        <label className="ml-auto flex items-center gap-1.5 text-[11.5px] text-fg-3">
          <input type="checkbox" checked={unreadOnly} onChange={(e) => setUnreadOnly(e.target.checked)} className="accent-[var(--accent)]" />
          {t('notif.unreadOnly')}
        </label>
        <button
          onClick={async () => {
            const r = await api.post<{ unread: number }>('/notifications/read', { all: true })
            setUnread(r.unread)
            void load()
          }}
          title={t('notif.markAll')}
          aria-label={t('notif.markAll')}
          className="grid size-7 place-items-center rounded-lg text-fg-3 hover:bg-surface-2 hover:text-fg"
        >
          <CheckCheck size={15} />
        </button>
      </div>
      <div className="flex-1 overflow-y-auto">
        {list === null ? (
          <div className="space-y-2 p-3">
            {[0, 1, 2].map((i) => (
              <div key={i} className="skeleton h-10 rounded-lg" />
            ))}
          </div>
        ) : list.length === 0 ? (
          <p className="px-4 py-8 text-center text-[12.5px] text-fg-3">{t('notif.none')}</p>
        ) : (
          <ul>
            {list.map((n) => (
              <li key={n.id}>
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => void open(n)}
                  onKeyDown={(e) => e.key === 'Enter' && void open(n)}
                  className="flex w-full cursor-pointer gap-3 border-b border-line px-3.5 py-2.5 text-left outline-none last:border-b-0 hover:bg-surface-2/60 focus-visible:bg-surface-2/60"
                >
                  <Avatar person={n.event.actor} size={24} via={n.event.via} />
                  <div className="min-w-0 flex-1 text-[12.5px] leading-[1.45]">
                    <span className="inline-flex flex-wrap items-center gap-x-1.5">
                      <Who person={n.event.actor} via={n.event.via} me={me.id} />
                      <EventText e={n.event} />
                    </span>
                    {'card' in n.event && <div className="truncate text-[12px] text-fg-3">{n.event.card.title}</div>}
                    <div className="text-[11px] text-fg-3" title={dateTime(n.createdAt)}>
                      {ago(n.createdAt)}
                    </div>
                  </div>
                  {!n.read && <span className="mt-1.5 size-2 shrink-0 rounded-full bg-brand" aria-label="unread" />}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
