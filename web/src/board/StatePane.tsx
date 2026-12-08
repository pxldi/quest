// The board's archive or trash: cards put away, with a way back.
import { ArchiveRestore, Undo2, X } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import type { CardList } from '../../../shared/api.ts'
import { IconButton } from '@/components/bits'
import { KeyChip } from '@/components/CardKey'
import { api, errorText } from '@/lib/api'
import { subscribe } from '@/lib/live'
import { useT } from '@/lib/i18n'
import { ago, dateTime } from '@/lib/time'

export function StatePane({
  boardId,
  state,
  onClose,
  onOpen,
  onChanged,
}: {
  boardId: number
  state: 'archived' | 'trashed'
  onClose: () => void
  onOpen: (key: string) => void
  onChanged: () => void
}) {
  const t = useT()
  const [list, setList] = useState<CardList['cards'] | null>(null)
  const load = useCallback(() => api.get<CardList>(`/boards/${boardId}/cards?state=${state}`).then((r) => setList(r.cards)), [boardId, state])
  useEffect(() => {
    void load()
    return subscribe({
      event: (e) => {
        if (e.boardId === boardId && /^card\.(archived|restored|trashed|updated)$/.test(e.type)) void load()
      },
    })
  }, [boardId, load])

  return (
    <>
      <div className="flex h-12 shrink-0 items-center gap-2.5 border-b border-line px-4">
        <span className="text-[13px] font-semibold text-fg">{state === 'archived' ? t('archive.title') : t('trash.title')}</span>
        {list && <span className="text-[12px] tabular-nums text-fg-3">{list.length}</span>}
        <span className="ml-auto">
          <IconButton label={t('common.close')} onClick={onClose}>
            <X size={15} />
          </IconButton>
        </span>
      </div>
      <div className="flex-1 overflow-y-auto p-3">
        {list?.length === 0 && <p className="px-1 py-2 text-[12.5px] text-fg-3">{state === 'archived' ? t('archive.empty') : t('trash.empty')}</p>}
        <ul className="space-y-1.5">
          {list?.map((c) => (
            <li key={c.key} className="group flex items-start gap-2 rounded-[10px] border border-line bg-surface px-3 py-2.5 shadow-[var(--shadow-card)]">
              <button onClick={() => onOpen(c.key)} className="min-w-0 flex-1 text-left">
                <KeyChip cardKey={c.key} className="text-[11px] text-fg-3" />
                <div className="mt-0.5 line-clamp-2 text-[13px] font-[520] text-fg">{c.title}</div>
                <div className="mt-1 text-[11px] text-fg-3" title={dateTime(c.updatedAt)}>
                  {ago(c.updatedAt)}
                </div>
              </button>
              <IconButton
                label={state === 'archived' ? t('card.restore') : t('card.untrash')}
                onClick={async () => {
                  try {
                    await api.patch(`/cards/${c.key}`, state === 'archived' ? { archived: false } : { trashed: false })
                    void load()
                    onChanged()
                  } catch (err) {
                    toast.error(errorText(err))
                  }
                }}
              >
                {state === 'archived' ? <ArchiveRestore size={14} /> : <Undo2 size={14} />}
              </IconButton>
            </li>
          ))}
        </ul>
      </div>
    </>
  )
}
