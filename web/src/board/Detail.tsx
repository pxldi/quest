// The card detail pane, in the layout of wusel's ticket detail: key and actions on top, a large
// title, status pills, a field grid, then description, checklists, sub-tasks, attachments, links,
// comments and activity.
import {
  Archive,
  ArchiveRestore,
  Bell,
  BellOff,
  ChevronRight,
  Copy,
  MoreHorizontal,
  Trash2,
  Undo2,
  X,
} from 'lucide-react'
import { motion } from 'motion/react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { Attachment, BoardSnapshot, CardDetail, Priority, UpdateCardRequest } from '../../../shared/api.ts'
import { embeddedAttachmentIds } from '../../../shared/urls.ts'
import { Avatar, IconButton, LabelPill, labelColor, PriorityIcon, StatusIcon, statusLook, Tip } from '@/components/bits'
import { KeyChip } from '@/components/CardKey'
import { copyText } from '@/lib/cards'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { useApp } from '../App'
import { api, ApiFailure, errorText } from '@/lib/api'
import { fromOutside } from '@/lib/dropGuard'
import { useT } from '@/lib/i18n'
import { subscribe } from '@/lib/live'
import { dateTime, day } from '@/lib/time'
import { Lightbox } from './Lightbox'
import { Markdown, MarkdownEditor, ViewImage } from './Markdown'
import { ActivityList, Attachments, Checklists, Comments, Links, Subtasks, useUploader } from './sections'

interface Props {
  cardKey: string
  snap: BoardSnapshot
  onClose: () => void
  onOpen: (key: string) => void
  onChanged: () => void
}

export function Detail({ cardKey, snap, onClose, onOpen, onChanged }: Props) {
  const t = useT()
  const { me } = useApp()
  const [card, setCard] = useState<CardDetail | null>(null)
  const [missing, setMissing] = useState(false)
  const [tick, setTick] = useState(0)
  const [dropping, setDropping] = useState(false)
  /** The image viewer opened from the cover or an image in the text: a list and a place in it. */
  const [viewing, setViewing] = useState<{ list: Attachment[]; index: number } | null>(null)
  /** Attachments the description shows inline; the attachment list leaves them out. */
  const embedded = useMemo(() => embeddedAttachmentIds(card?.description), [card?.description])

  const load = useCallback(async () => {
    try {
      setCard(await api.get<CardDetail>(`/cards/${cardKey}`))
    } catch (err) {
      if (err instanceof ApiFailure && err.status === 404) setMissing(true)
      else toast.error(errorText(err))
    }
  }, [cardKey])

  useEffect(() => {
    void load()
    return subscribe({
      event: (e) => {
        if (e.cardKey === cardKey || ('card' in e && e.card.parentKey === cardKey)) {
          void load()
          setTick((n) => n + 1)
        }
      },
      resync: () => {
        void load()
        setTick((n) => n + 1)
      },
    })
  }, [cardKey, load])

  const patch = useCallback(
    async (body: UpdateCardRequest) => {
      try {
        setCard(await api.patch<CardDetail>(`/cards/${cardKey}`, body))
        onChanged()
      } catch (err) {
        toast.error(errorText(err))
      }
    },
    [cardKey, onChanged],
  )

  const upload = useUploader(cardKey, () => void load())

  if (missing) {
    return (
      <>
        <PaneBar onClose={onClose} />
        <p className="p-6 text-[13px] text-fg-3">{t('card.notFound')}</p>
      </>
    )
  }
  if (!card) {
    return (
      <>
        <PaneBar onClose={onClose} />
        <div className="space-y-3 p-6">
          <div className="skeleton h-6 w-3/4 rounded" />
          <div className="skeleton h-4 w-1/2 rounded" />
          <div className="skeleton h-24 w-full rounded-lg" />
        </div>
      </>
    )
  }

  const column = snap.columns.find((c) => c.id === card.columnId)
  const images = card.attachments.filter((x) => x.image)
  const view = (src: string) => {
    const index = images.findIndex((x) => x.url === src)
    // An image of another card shows on its own.
    const list = index >= 0 ? images : [{ id: -1, url: src, name: src.split('/').at(-2) ?? '', image: true } as Attachment]
    setViewing({ list, index: Math.max(index, 0) })
  }
  const labels = [...new Set([...snap.labels, ...card.labels])].sort((a, b) => a.localeCompare(b))

  return (
    <ViewImage.Provider value={view}>
    <div
      className="relative flex min-h-0 flex-1 flex-col"
      // Only files from outside the page: a drag that starts on an image in the card is no upload.
      onDragOver={(e) => {
        if (fromOutside(e.dataTransfer)) {
          e.preventDefault()
          setDropping(true)
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setDropping(false)
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length || !fromOutside(e.dataTransfer)) return
        e.preventDefault()
        setDropping(false)
        void upload([...e.dataTransfer.files])
      }}
    >
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-line px-4">
        {card.parent && (
          <>
            <button
              onClick={() => onOpen(card.parent!.key)}
              className="flex min-w-0 items-center gap-1.5 rounded-md px-1 py-0.5 text-[12px] text-fg-3 transition-colors hover:bg-surface-2 hover:text-fg"
            >
              <span className="font-mono font-medium">{card.parent.key}</span>
              <span className="max-w-[160px] truncate">{card.parent.title}</span>
            </button>
            <ChevronRight size={13} className="shrink-0 text-fg-3/60" />
          </>
        )}
        <KeyChip cardKey={card.key} className="text-[12px] text-fg-2" />
        {card.archived && !card.trashed && <StateTag>{t('card.archived')}</StateTag>}
        {card.trashed && <StateTag danger>{t('card.trashed')}</StateTag>}
        <div className="ml-auto flex items-center gap-1">
          <Tip label={t('card.followHint')}>
            <button
              onClick={async () => {
                if (card.following) await api.del(`/cards/${card.key}/follow`)
                else await api.put(`/cards/${card.key}/follow`)
                void load()
              }}
              aria-pressed={card.following}
              className={[
                'flex h-7 items-center gap-1.5 rounded-lg border px-2.5 text-[12px] font-medium transition-colors',
                card.following ? 'border-line-strong bg-surface-2 text-fg' : 'border-line text-fg-2 hover:bg-surface-2 hover:text-fg',
              ].join(' ')}
            >
              {card.following ? <Bell size={13} /> : <BellOff size={13} />}
              {card.following ? t('card.following') : t('card.follow')}
              {card.followers.length > 0 && (
                <span className="ml-0.5 flex -space-x-1.5">
                  {card.followers.slice(0, 3).map((f) => (
                    <span key={f.id} className="rounded-full ring-2 ring-[var(--surface)]">
                      <Avatar person={f} size={16} />
                    </span>
                  ))}
                </span>
              )}
            </button>
          </Tip>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button aria-label={t('card.edit')} className="grid size-7 place-items-center rounded-lg text-fg-3 hover:bg-surface-2 hover:text-fg">
                <MoreHorizontal size={15} />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-52">
              <DropdownMenuItem
                onSelect={() => void copyText(card.key).then((ok) => (ok ? toast(t('card.copied', { key: card.key })) : toast.error(t('card.copyFailed'))))}
              >
                <Copy /> {t('card.copyKey')}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              {card.archived ? (
                <DropdownMenuItem onSelect={() => void patch({ archived: false })}>
                  <ArchiveRestore /> {t('card.restore')}
                </DropdownMenuItem>
              ) : (
                <DropdownMenuItem onSelect={() => void api.del(`/cards/${card.key}`).then(load).then(onChanged)}>
                  <Archive /> {t('card.archive')}
                </DropdownMenuItem>
              )}
              {card.trashed ? (
                <DropdownMenuItem onSelect={() => void patch({ trashed: false })}>
                  <Undo2 /> {t('card.untrash')}
                </DropdownMenuItem>
              ) : (
                <DropdownMenuItem variant="destructive" onSelect={() => void patch({ trashed: true })}>
                  <Trash2 /> {t('card.trash')}
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
          <IconButton label={t('card.close')} keys={['Esc']} onClick={onClose}>
            <X size={15} />
          </IconButton>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-6 pt-6 pb-12">
        {card.cover && (
          <button
            onClick={() => setViewing({ list: images, index: Math.max(0, images.findIndex((x) => x.id === card.cover!.attachmentId)) })}
            aria-label={t('card.viewCover')}
            className="mb-5 block w-full cursor-zoom-in overflow-hidden rounded-xl border border-line bg-surface-2"
          >
            <img src={card.cover.url} alt="" className="max-h-[200px] w-full object-cover" draggable={false} />
          </button>
        )}
        <Lightbox images={viewing?.list ?? images} index={viewing?.index ?? null} onIndex={(i) => setViewing((v) => (v && i !== null ? { ...v, index: i } : null))} />
        <Title value={card.title} onSave={(title) => patch({ title })} />

        <div className="mt-5 flex flex-wrap gap-1">
          {snap.columns.map((c) => {
            const on = c.id === card.columnId
            return (
              <button
                key={c.id}
                disabled={on || !!card.parentKey}
                onClick={async () => {
                  await api.post(`/cards/${card.key}/move`, { columnId: c.id }).catch((err) => toast.error(errorText(err)))
                  void load()
                  onChanged()
                }}
                className={[
                  'relative flex h-7 items-center gap-1.5 rounded-lg px-2.5 text-[12px] font-medium transition-colors',
                  on ? 'text-fg' : 'text-fg-3 hover:bg-surface-2 hover:text-fg-2 disabled:hover:bg-transparent',
                ].join(' ')}
              >
                {on && <motion.span layoutId="status-pill" className="absolute inset-0 rounded-lg border border-line-strong bg-surface-2" transition={{ type: 'spring', stiffness: 500, damping: 36 }} />}
                <span className="relative">
                  <StatusIcon look={statusLook(c)} />
                </span>
                <span className="relative">{c.name}</span>
              </button>
            )
          })}
          {card.parentKey && column && <span className="self-center pl-2 text-[11.5px] text-fg-3">{column.name}</span>}
        </div>

        <dl className="mt-6 grid max-w-[640px] grid-cols-[120px_1fr] items-center gap-y-2.5 text-[12.5px]">
          <dt className="text-fg-3">{t('card.assignee')}</dt>
          <dd>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button className="-ml-1.5 flex h-7 items-center gap-2 rounded-lg px-1.5 text-fg-2 hover:bg-surface-2 hover:text-fg">
                  {card.assignee ? (
                    <>
                      <Avatar person={card.assignee} size={20} />
                      {card.assignee.name || card.assignee.username}
                    </>
                  ) : (
                    <span className="text-fg-3">{t('card.unassigned')}</span>
                  )}
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-56">
                {card.assignee?.id !== me.id && snap.members.some((m) => m.id === me.id) && (
                  <>
                    <DropdownMenuItem onSelect={() => void patch({ assigneeId: me.id })}>
                      <Avatar person={me} size={18} /> {t('card.assignMe')}
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                  </>
                )}
                {snap.members.map((m) => (
                  <DropdownMenuCheckboxItem key={m.id} checked={card.assignee?.id === m.id} onSelect={() => void patch({ assigneeId: m.id })}>
                    <Avatar person={m} size={18} /> {m.name || m.username}
                  </DropdownMenuCheckboxItem>
                ))}
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => void patch({ assigneeId: null })}>{t('card.unassigned')}</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </dd>

          <dt className="text-fg-3">{t('priority.label')}</dt>
          <dd>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button className="-ml-1.5 flex h-7 items-center gap-2 rounded-lg px-1.5 text-fg-2 hover:bg-surface-2 hover:text-fg">
                  {card.priority ? (
                    <>
                      <PriorityIcon priority={card.priority} /> {t(`priority.${card.priority}`)}
                    </>
                  ) : (
                    <span className="text-fg-3">{t('priority.none')}</span>
                  )}
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-44">
                {(['urgent', 'high', 'medium', 'low'] as Priority[]).map((p) => (
                  <DropdownMenuCheckboxItem key={p} checked={card.priority === p} onSelect={() => void patch({ priority: p })}>
                    <PriorityIcon priority={p} /> {t(`priority.${p}`)}
                  </DropdownMenuCheckboxItem>
                ))}
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => void patch({ priority: null })}>{t('priority.none')}</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </dd>

          <dt className="self-start pt-1.5 text-fg-3">{t('card.labels')}</dt>
          <dd className="flex flex-wrap items-center gap-1.5">
            {card.labels.map((l) => (
              <LabelPill key={l} label={l} onRemove={() => void patch({ labels: card.labels.filter((x) => x !== l) })} />
            ))}
            <LabelPicker all={labels} current={card.labels} onChange={(next) => void patch({ labels: next })} />
          </dd>

          <dt className="text-fg-3">{t('card.due')}</dt>
          <dd className="flex items-center gap-2">
            <input
              type="date"
              value={card.due ?? ''}
              onChange={(e) => void patch({ due: e.target.value || null })}
              className="-ml-1.5 h-7 rounded-lg bg-transparent px-1.5 text-[12.5px] text-fg-2 outline-none hover:bg-surface-2 focus:bg-surface-2 [&::-webkit-calendar-picker-indicator]:opacity-50 dark:[color-scheme:dark]"
            />
            {card.due && <span className="text-[11.5px] text-fg-3">{day(card.due)}</span>}
          </dd>

          <dt className="text-fg-3">{t('card.created')}</dt>
          <dd className="flex items-center gap-2 text-fg-2">
            <Avatar person={card.createdBy} size={18} />
            <span>{card.createdBy.name || card.createdBy.username}</span>
            <span className="text-fg-3" title={dateTime(card.createdAt)}>
              · {day(card.createdAt)}
            </span>
          </dd>
        </dl>

        <Section title={t('card.description')}>
          <Description
            value={card.description}
            onSave={(description) => patch({ description })}
            onUpload={async (files) => {
              const done = await upload(files)
              return done.map((a) => (a.image ? `![${a.name}](${a.url})` : `[${a.name}](${a.url})`)).join('\n')
            }}
          />
        </Section>

        <Checklists card={card} onChanged={load} />
        {!card.parentKey && <Subtasks card={card} snap={snap} onOpen={onOpen} onChanged={() => (void load(), onChanged())} />}
        <Attachments card={card} embedded={embedded} onUpload={upload} onChanged={() => (void load(), onChanged())} onCover={(id) => patch({ coverAttachmentId: id })} />
        <Links card={card} onChanged={load} />
        <Comments cardKey={card.key} tick={tick} />
        <ActivityList cardKey={card.key} tick={tick} />
      </div>

      {dropping && (
        <div className="pointer-events-none absolute inset-2 z-10 grid place-items-center rounded-xl border-2 border-dashed border-[var(--ring)] bg-[color-mix(in_oklab,var(--surface)_80%,transparent)] text-[13px] font-medium text-fg-2 backdrop-blur-[2px]">
          {t('attach.drop')}
        </div>
      )}
    </div>
    </ViewImage.Provider>
  )
}

function StateTag({ children, danger }: { children: React.ReactNode; danger?: boolean }) {
  return (
    <span className={['rounded-[5px] px-1.5 text-[10.5px] leading-[17px] font-medium', danger ? 'bg-[color-mix(in_oklab,var(--danger)_14%,transparent)] text-danger' : 'bg-[var(--border)] text-fg-3'].join(' ')}>
      {children}
    </span>
  )
}

function PaneBar({ onClose }: { onClose: () => void }) {
  const t = useT()
  return (
    <div className="flex h-12 shrink-0 items-center justify-end border-b border-line px-4">
      <IconButton label={t('card.close')} onClick={onClose}>
        <X size={15} />
      </IconButton>
    </div>
  )
}

export function Section({ title, count, action, children }: { title: string; count?: React.ReactNode; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="mt-8 max-w-[72ch]">
      <div className="mb-2.5 flex min-h-7 items-center gap-2.5">
        <h3 className="text-[13px] font-semibold text-fg">{title}</h3>
        {count !== undefined && <span className="flex items-center gap-1.5 text-[12px] font-medium tabular-nums text-fg-3">{count}</span>}
        {action && <span className="ml-auto">{action}</span>}
      </div>
      {children}
    </section>
  )
}

function Title({ value, onSave }: { value: string; onSave: (v: string) => Promise<void> }) {
  const [draft, setDraft] = useState(value)
  const ref = useRef<HTMLTextAreaElement>(null)
  useEffect(() => setDraft(value), [value])
  const commit = () => {
    const v = draft.trim()
    if (v && v !== value) void onSave(v)
    else setDraft(value)
  }
  return (
    <textarea
      ref={ref}
      value={draft}
      rows={1}
      onChange={(e) => setDraft(e.target.value.replace(/\n/g, ' '))}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault()
          ref.current?.blur()
        }
        if (e.key === 'Escape') {
          setDraft(value)
          e.stopPropagation()
          requestAnimationFrame(() => ref.current?.blur())
        }
      }}
      className="field-sizing-content -mx-1.5 block w-[calc(100%+12px)] max-w-[72ch] resize-none rounded-lg bg-transparent px-1.5 py-0.5 text-[22px] leading-[1.3] font-semibold tracking-[-0.025em] text-balance text-fg outline-none hover:bg-surface-2/60 focus:bg-surface-2/60"
    />
  )
}

function Description({ value, onSave, onUpload }: { value: string; onSave: (v: string) => Promise<void>; onUpload: (files: File[]) => Promise<string> }) {
  const t = useT()
  const [editing, setEditing] = useState(false)
  if (editing) {
    return (
      <MarkdownEditor
        initial={value}
        onUpload={onUpload}
        onCancel={() => setEditing(false)}
        onSave={async (v) => {
          await onSave(v)
          setEditing(false)
        }}
      />
    )
  }
  return value.trim() ? (
    <div
      onClick={(e) => {
        if ((e.target as HTMLElement).closest('a, button, input, img')) return
        setEditing(true)
      }}
      className="-mx-2 cursor-text rounded-lg px-2 py-1 transition-colors hover:bg-surface-2/50"
    >
      <Markdown text={value} />
    </div>
  ) : (
    <button onClick={() => setEditing(true)} className="-mx-2 w-full rounded-lg px-2 py-2 text-left text-[13px] text-fg-3 italic hover:bg-surface-2/50">
      {t('card.noDescription')}
    </button>
  )
}

function LabelPicker({ all, current, onChange }: { all: string[]; current: string[]; onChange: (labels: string[]) => void }) {
  const t = useT()
  const [q, setQ] = useState('')
  const fresh = q.trim()
  const shown = all.filter((l) => l.toLowerCase().includes(fresh.toLowerCase()))
  return (
    <DropdownMenu onOpenChange={(o) => !o && setQ('')}>
      <DropdownMenuTrigger asChild>
        <button className="h-6 rounded-full border border-dashed border-line-strong px-2 text-[11px] text-fg-3 hover:border-[var(--ring)] hover:text-fg">+ {t('card.addLabel')}</button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-56">
        <input
          autoFocus
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation()
            if (e.key === 'Enter' && fresh && !current.includes(fresh)) onChange([...current, fresh])
          }}
          placeholder={t('card.newLabel')}
          className="mb-1 h-8 w-full rounded-md border border-line bg-surface-2/60 px-2 text-[12.5px] outline-none focus:border-[var(--ring)]"
        />
        {shown.map((l) => (
          <DropdownMenuCheckboxItem
            key={l}
            checked={current.includes(l)}
            onSelect={(e) => {
              e.preventDefault()
              onChange(current.includes(l) ? current.filter((x) => x !== l) : [...current, l])
            }}
          >
            <span className="size-2 rounded-full" style={{ background: labelColor(l) }} />
            {l}
          </DropdownMenuCheckboxItem>
        ))}
        {fresh && !all.includes(fresh) && (
          <DropdownMenuItem onSelect={() => onChange([...current, fresh])}>
            + <span className="font-medium">{fresh}</span>
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
