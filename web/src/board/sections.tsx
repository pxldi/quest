// The parts of the card detail below the fields.
import {
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  EyeOff,
  FileText,
  GitBranch,
  GitPullRequest,
  ImageIcon,
  Link2,
  ListChecks,
  MoreHorizontal,
  Paperclip,
  Pencil,
  Plus,
  Bot,
  Trash2,
  X,
} from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { Dialog as DialogPrimitive } from 'radix-ui'
import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import type {
  Attachment,
  BoardSnapshot,
  CardDetail,
  Checklist,
  Comment,
  EventsPage,
  LinkKind,
  SchnipselEvent,
} from '../../../shared/api.ts'
import { Avatar, ChecklistIcon, GhostButton, PrimaryButton, ProgressPie, StatusIcon, statusLook, Tip, ViaTag, Who } from '@/components/bits'
import { KeyChip } from '@/components/CardKey'
import { useConfirm } from '@/components/FormDialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { useApp } from '../App'
import { api, errorText } from '@/lib/api'
import { describe, describeParts } from '@/lib/events'
import { useT } from '@/lib/i18n'
import { ago, dateTime } from '@/lib/time'
import { cn } from '@/lib/utils'
import { Section } from './Detail'
import { Markdown, MarkdownEditor } from './Markdown'

// --- uploads ----------------------------------------------------------------------------------

/** Uploads files to a card one by one, with a toast per file; returns what was stored. */
export function useUploader(cardKey: string, onDone: () => void) {
  const t = useT()
  return useCallback(
    async (files: File[]): Promise<Attachment[]> => {
      const done: Attachment[] = []
      for (const file of files) {
        const name = file.name || 'pasted.png'
        const id = toast.loading(t('attach.uploading', { name }))
        try {
          done.push(await api.upload(cardKey, file))
          toast.dismiss(id)
        } catch (err) {
          toast.error(t('attach.failed', { name, error: errorText(err) }), { id })
        }
      }
      if (done.length) onDone()
      return done
    },
    [cardKey, onDone, t],
  )
}

// --- checklists -------------------------------------------------------------------------------

export function Checklists({ card, onChanged }: { card: CardDetail; onChanged: () => void }) {
  const t = useT()
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState('')
  const total = card.checklist.total
  return (
    <Section
      title={t('checklist.title')}
      count={
        total > 0 ? (
          <>
            <ChecklistIcon done={card.checklist.done} total={total} />
            {card.checklist.done}/{total}
          </>
        ) : undefined
      }
      action={
        <GhostButton onClick={() => setAdding(true)}>
          <ListChecks size={13} /> {t('checklist.add')}
        </GhostButton>
      }
    >
      <div className="space-y-5">
        {card.checklists.map((cl) => (
          <ChecklistView key={cl.id} list={cl} onChanged={onChanged} />
        ))}
      </div>
      {adding && (
        <form
          className="mt-3 flex gap-2"
          onSubmit={async (e) => {
            e.preventDefault()
            await api.post(`/cards/${card.key}/checklists`, { name: name.trim() || t('checklist.defaultName') }).catch((err) => toast.error(errorText(err)))
            setName('')
            setAdding(false)
            onChanged()
          }}
        >
          <input
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), setAdding(false))}
            placeholder={t('checklist.name')}
            className="h-8 flex-1 rounded-lg border border-line-strong bg-surface px-2.5 text-[13px] outline-none focus:border-[var(--ring)]"
          />
          <PrimaryButton type="submit" className="h-8">
            {t('common.create')}
          </PrimaryButton>
        </form>
      )}
    </Section>
  )
}

function ChecklistView({ list, onChanged }: { list: Checklist; onChanged: () => void }) {
  const t = useT()
  const [items, setItems] = useState(list.items)
  const [text, setText] = useState('')
  const [hideDone, setHideDone] = useState(false)
  const [editing, setEditing] = useState<number | null>(null)
  const [confirmNode, confirm] = useConfirm()
  useEffect(() => setItems(list.items), [list.items])
  const done = items.filter((i) => i.done).length
  const pct = items.length ? Math.round((done / items.length) * 100) : 0

  const apply = (p: Promise<Checklist>) =>
    p.then((cl) => (setItems(cl.items), onChanged())).catch((err) => (toast.error(errorText(err)), setItems(list.items)))

  return (
    <div>
      <div className="group flex items-center gap-2">
        <span className="text-[12.5px] font-semibold text-fg-2">{list.name}</span>
        <span className="text-[11.5px] tabular-nums text-fg-3">
          {done}/{items.length}
        </span>
        <span className="ml-auto flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
          {done > 0 && (
            <button onClick={() => setHideDone(!hideDone)} className="flex h-6 items-center gap-1 rounded-md px-1.5 text-[11px] text-fg-3 hover:bg-surface-2 hover:text-fg">
              <EyeOff size={12} /> {hideDone ? t('checklist.showDone', { n: done }) : t('checklist.hideDone')}
            </button>
          )}
          <Tip label={t('checklist.delete')}>
            <button
              onClick={async () => {
                if (!(await confirm({ title: t('checklist.delete'), body: list.name, action: t('common.delete') }))) return
                await api.del(`/checklists/${list.id}`).catch((err) => toast.error(errorText(err)))
                onChanged()
              }}
              aria-label={t('checklist.delete')}
              className="grid size-6 place-items-center rounded-md text-fg-3 hover:bg-surface-2 hover:text-danger"
            >
              <Trash2 size={13} />
            </button>
          </Tip>
        </span>
      </div>
      <div className="mt-1.5 mb-2 h-[4px] overflow-hidden rounded-full bg-[var(--border)]">
        <motion.div className="h-full rounded-full" style={{ background: pct === 100 ? 'var(--done)' : 'var(--accent)' }} initial={false} animate={{ width: `${pct}%` }} transition={{ type: 'spring', stiffness: 160, damping: 24 }} />
      </div>
      <ul>
        {items
          .filter((i) => !(hideDone && i.done))
          .map((item) => (
            <li key={item.id} className="group/item -mx-2 flex min-h-8 items-start gap-2.5 rounded-lg px-2 py-1 hover:bg-surface-2/60">
              <input
                type="checkbox"
                checked={item.done}
                onChange={() => {
                  setItems(items.map((i) => (i.id === item.id ? { ...i, done: !i.done } : i)))
                  void apply(api.patch<Checklist>(`/checklist-items/${item.id}`, { done: !item.done }))
                }}
                className="mt-[3px] size-[15px] shrink-0 cursor-pointer rounded accent-[var(--accent)]"
              />
              {editing === item.id ? (
                <input
                  autoFocus
                  defaultValue={item.text}
                  onBlur={(e) => {
                    setEditing(null)
                    const v = e.target.value.trim()
                    if (v && v !== item.text) void apply(api.patch<Checklist>(`/checklist-items/${item.id}`, { text: v }))
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') e.currentTarget.blur()
                    if (e.key === 'Escape') (e.stopPropagation(), setEditing(null))
                  }}
                  className="h-6 flex-1 rounded-md border border-line-strong bg-surface px-1.5 text-[13px] outline-none focus:border-[var(--ring)]"
                />
              ) : (
                <span onClick={() => setEditing(item.id)} className={['flex-1 cursor-text pt-px text-[13px] leading-[1.45]', item.done ? 'text-fg-3 line-through decoration-fg-3/50' : 'text-fg'].join(' ')}>
                  {item.text}
                </span>
              )}
              <button
                onClick={() => void apply(api.del<Checklist>(`/checklist-items/${item.id}`))}
                aria-label={t('checklist.deleteItem')}
                className="grid size-6 shrink-0 place-items-center rounded-md text-fg-3 opacity-0 group-hover/item:opacity-100 hover:text-danger focus-visible:opacity-100"
              >
                <X size={13} />
              </button>
            </li>
          ))}
      </ul>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          const v = text.trim()
          if (!v) return
          setText('')
          void apply(api.post<Checklist>(`/checklists/${list.id}/items`, { text: v }))
        }}
        className="-mx-2 flex items-center gap-2.5 px-2 py-1"
      >
        <Plus size={14} className="shrink-0 text-fg-3" />
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder={t('checklist.addItem')} className="h-7 flex-1 bg-transparent text-[13px] text-fg outline-none placeholder:text-fg-3" />
      </form>
      {confirmNode}
    </div>
  )
}

// --- sub-tasks --------------------------------------------------------------------------------

export function Subtasks({ card, snap, onOpen, onChanged }: { card: CardDetail; snap: BoardSnapshot; onOpen: (key: string) => void; onChanged: () => void }) {
  const t = useT()
  const [title, setTitle] = useState('')
  return (
    <Section
      title={t('card.subtasks')}
      count={
        card.subtasks.total > 0 ? (
          <>
            <ProgressPie done={card.subtasks.done} total={card.subtasks.total} />
            {card.subtasks.done}/{card.subtasks.total}
          </>
        ) : undefined
      }
    >
      <ul className="overflow-hidden rounded-xl border border-line">
        {card.children.map((c) => {
          const col = snap.columns.find((x) => x.id === c.columnId)
          return (
            <li key={c.key} className="border-b border-line last:border-b-0">
              <button onClick={() => onOpen(c.key)} className="flex h-9 w-full items-center gap-2.5 px-3 text-left hover:bg-surface-2/60">
                <StatusIcon look={statusLook(col?.name ?? '', c.category)} />
                <span className="shrink-0 font-mono text-[11px] text-fg-3">{c.key}</span>
                <span className={['min-w-0 flex-1 truncate text-[13px]', c.category === 'done' ? 'text-fg-3 line-through decoration-fg-3/50' : 'text-fg'].join(' ')}>{c.title}</span>
                {c.assignee && <Avatar person={c.assignee} size={18} />}
              </button>
            </li>
          )
        })}
        <li>
          <form
            onSubmit={async (e) => {
              e.preventDefault()
              const v = title.trim()
              if (!v) return
              setTitle('')
              await api.post('/cards', { parentKey: card.key, title: v }).catch((err) => toast.error(errorText(err)))
              onChanged()
            }}
            className="flex h-9 items-center gap-2.5 px-3"
          >
            <Plus size={14} className="text-fg-3" />
            <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder={t('card.addSubtask')} className="h-full flex-1 bg-transparent text-[13px] outline-none placeholder:text-fg-3" />
          </form>
        </li>
      </ul>
    </Section>
  )
}

// --- attachments ------------------------------------------------------------------------------

function size(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

export function Attachments({
  card,
  onUpload,
  onChanged,
  onCover,
}: {
  card: CardDetail
  onUpload: (files: File[]) => Promise<Attachment[]>
  onChanged: () => void
  onCover: (id: number | null) => Promise<void>
}) {
  const t = useT()
  const input = useRef<HTMLInputElement>(null)
  const [viewing, setViewing] = useState<number | null>(null)
  const [confirmNode, confirm] = useConfirm()
  const images = card.attachments.filter((a) => a.image)
  const files = card.attachments.filter((a) => !a.image)

  async function remove(a: Attachment) {
    if (!(await confirm({ title: t('attach.delete'), body: t('attach.confirmDelete', { name: a.name }), action: t('common.delete') }))) return
    await api.del(`/attachments/${a.id}`).catch((err) => toast.error(errorText(err)))
    onChanged()
  }

  const menu = (a: Attachment) => (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button aria-label={a.name} onClick={(e) => e.stopPropagation()} className="grid size-6 place-items-center rounded-md bg-surface/80 text-fg-2 backdrop-blur hover:text-fg">
          <MoreHorizontal size={14} />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48">
        {a.image &&
          (card.cover?.attachmentId === a.id ? (
            <DropdownMenuItem onSelect={() => void onCover(null)}>
              <ImageIcon /> {t('card.removeCover')}
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem onSelect={() => void onCover(a.id)}>
              <ImageIcon /> {t('card.setCover')}
            </DropdownMenuItem>
          ))}
        <DropdownMenuItem asChild>
          <a href={a.url} download={a.name}>
            <Download /> {t('attach.download')}
          </a>
        </DropdownMenuItem>
        <DropdownMenuItem variant="destructive" onSelect={() => void remove(a)}>
          <Trash2 /> {t('attach.delete')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )

  return (
    <Section
      title={t('attach.title')}
      count={card.attachments.length || undefined}
      action={
        <GhostButton onClick={() => input.current?.click()}>
          <Paperclip size={13} /> {t('attach.add')}
        </GhostButton>
      }
    >
      <input
        ref={input}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          const list = [...(e.target.files ?? [])]
          e.target.value = ''
          void onUpload(list)
        }}
      />
      {images.length > 0 && (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(132px,1fr))] gap-2">
          {images.map((a, i) => (
            <div key={a.id} className="group relative aspect-[4/3] overflow-hidden rounded-lg border border-line bg-surface-2">
              <button onClick={() => setViewing(i)} className="size-full" aria-label={a.name}>
                <img src={a.url} alt={a.name} loading="lazy" className="size-full object-cover transition-transform duration-300 group-hover:scale-[1.03]" draggable={false} />
              </button>
              {card.cover?.attachmentId === a.id && <span className="absolute top-1.5 left-1.5 rounded-[5px] bg-brand px-1.5 text-[10px] leading-[16px] font-semibold text-brand-ink">{t('card.cover')}</span>}
              <span className="absolute top-1.5 right-1.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">{menu(a)}</span>
              <span className="pointer-events-none absolute inset-x-0 bottom-0 truncate bg-gradient-to-t from-black/60 to-transparent px-2 pt-4 pb-1 text-[11px] text-white opacity-0 transition-opacity group-hover:opacity-100">{a.name}</span>
            </div>
          ))}
        </div>
      )}
      {files.length > 0 && (
        <ul className={['overflow-hidden rounded-xl border border-line', images.length ? 'mt-2' : ''].join(' ')}>
          {files.map((a) => (
            <li key={a.id} className="group flex h-10 items-center gap-2.5 border-b border-line px-3 last:border-b-0 hover:bg-surface-2/60">
              <FileText size={15} className="shrink-0 text-fg-3" />
              <a href={a.url} download={a.name} className="min-w-0 flex-1 truncate text-[13px] text-fg hover:underline">
                {a.name}
              </a>
              <span className="text-[11.5px] tabular-nums text-fg-3">{size(a.size)}</span>
              {a.via && <ViaTag via={a.via} />}
              <span className="opacity-0 group-hover:opacity-100 focus-within:opacity-100">{menu(a)}</span>
            </li>
          ))}
        </ul>
      )}
      {card.attachments.length === 0 && (
        <button onClick={() => input.current?.click()} className="flex h-16 w-full items-center justify-center gap-2 rounded-xl border border-dashed border-line-strong text-[12.5px] text-fg-3 hover:border-[var(--ring)] hover:text-fg">
          <Paperclip size={14} /> {t('attach.drop')}
        </button>
      )}
      <Lightbox images={images} index={viewing} onIndex={setViewing} />
      {confirmNode}
    </Section>
  )
}

function Lightbox({ images, index, onIndex }: { images: Attachment[]; index: number | null; onIndex: (i: number | null) => void }) {
  const t = useT()
  const a = index !== null ? images[index] : null
  useEffect(() => {
    if (index === null) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight') onIndex((index + 1) % images.length)
      if (e.key === 'ArrowLeft') onIndex((index - 1 + images.length) % images.length)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [index, images.length, onIndex])
  return (
    <DialogPrimitive.Root open={!!a} onOpenChange={(o) => !o && onIndex(null)}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm" />
        <DialogPrimitive.Content className="fixed inset-0 z-50 flex flex-col outline-none" onClick={() => onIndex(null)}>
          <DialogPrimitive.Title className="sr-only">{a?.name}</DialogPrimitive.Title>
          <DialogPrimitive.Description className="sr-only">{a?.name}</DialogPrimitive.Description>
          {a && (
            <>
              <div className="flex h-12 shrink-0 items-center gap-3 px-4 text-white/80" onClick={(e) => e.stopPropagation()}>
                <span className="truncate text-[13px] font-medium">{a.name}</span>
                <span className="text-[12px] text-white/50 tabular-nums">
                  {index! + 1} / {images.length}
                </span>
                <a href={a.url} download={a.name} className="ml-auto grid size-8 place-items-center rounded-lg hover:bg-white/10" aria-label={t('attach.download')}>
                  <Download size={16} />
                </a>
                <DialogPrimitive.Close className="grid size-8 place-items-center rounded-lg hover:bg-white/10" aria-label={t('common.close')}>
                  <X size={17} />
                </DialogPrimitive.Close>
              </div>
              <div className="relative flex min-h-0 flex-1 items-center justify-center px-16 pb-10">
                <AnimatePresence mode="wait">
                  <motion.img
                    key={a.id}
                    src={a.url}
                    alt={a.name}
                    initial={{ opacity: 0, scale: 0.98 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0 }}
                    transition={{ duration: 0.16 }}
                    onClick={(e) => e.stopPropagation()}
                    className="max-h-full max-w-full rounded-lg object-contain shadow-2xl"
                  />
                </AnimatePresence>
                {images.length > 1 && (
                  <>
                    <button onClick={(e) => (e.stopPropagation(), onIndex((index! - 1 + images.length) % images.length))} className="absolute left-4 grid size-10 place-items-center rounded-full bg-white/10 text-white hover:bg-white/20" aria-label="←">
                      <ChevronLeft size={20} />
                    </button>
                    <button onClick={(e) => (e.stopPropagation(), onIndex((index! + 1) % images.length))} className="absolute right-4 grid size-10 place-items-center rounded-full bg-white/10 text-white hover:bg-white/20" aria-label="→">
                      <ChevronRight size={20} />
                    </button>
                  </>
                )}
              </div>
            </>
          )}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}

// --- links ------------------------------------------------------------------------------------

const LINK_ICON: Record<LinkKind, typeof Link2> = { branch: GitBranch, pr: GitPullRequest, session: Bot, url: Link2 }

function guessKind(ref: string): { kind: LinkKind; url: string | null } {
  if (/^https?:\/\/\S+\/pull\/\d+/.test(ref) || /^https?:\/\/\S+\/merge_requests\/\d+/.test(ref)) return { kind: 'pr', url: ref }
  if (/^https?:\/\//.test(ref)) return { kind: 'url', url: ref }
  if (/^[0-9a-f-]{20,}$/i.test(ref)) return { kind: 'session', url: null }
  return { kind: 'branch', url: null }
}

export function Links({ card, onChanged }: { card: CardDetail; onChanged: () => void }) {
  const t = useT()
  const [ref, setRef] = useState('')
  const [adding, setAdding] = useState(false)
  return (
    <Section
      title={t('card.links')}
      count={card.links.length || undefined}
      action={
        <GhostButton onClick={() => setAdding(true)}>
          <Link2 size={13} /> {t('card.addLink')}
        </GhostButton>
      }
    >
      {card.links.length > 0 && (
        <ul className="overflow-hidden rounded-xl border border-line">
          {card.links.map((l) => {
            const Icon = LINK_ICON[l.kind]
            return (
              <li key={l.id} className="group flex h-10 items-center gap-2.5 border-b border-line px-3 last:border-b-0">
                <Tip label={t(`link.${l.kind}`)}>
                  <Icon size={14} className={l.kind === 'session' ? 'text-agent' : 'text-fg-3'} />
                </Tip>
                {l.url ? (
                  <a href={l.url} target="_blank" rel="noreferrer noopener" className="flex min-w-0 flex-1 items-center gap-1.5 text-[13px] text-agent hover:underline">
                    <span className="truncate">{l.title ?? l.ref}</span>
                    <ExternalLink size={11} className="shrink-0 opacity-60" />
                  </a>
                ) : (
                  <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-fg-2 select-text">{l.title ?? l.ref}</span>
                )}
                {l.via && <ViaTag via={l.via} />}
                <button
                  onClick={async () => {
                    await api.del(`/cards/${card.key}/links/${l.id}`).catch((err) => toast.error(errorText(err)))
                    onChanged()
                  }}
                  aria-label={t('link.remove')}
                  className="grid size-6 place-items-center rounded-md text-fg-3 opacity-0 group-hover:opacity-100 hover:text-danger focus-visible:opacity-100"
                >
                  <X size={13} />
                </button>
              </li>
            )
          })}
        </ul>
      )}
      {adding && (
        <form
          className="mt-2 flex gap-2"
          onSubmit={async (e) => {
            e.preventDefault()
            const v = ref.trim()
            if (!v) return
            const g = guessKind(v)
            await api.post(`/cards/${card.key}/links`, { kind: g.kind, ref: v, url: g.url }).catch((err) => toast.error(errorText(err)))
            setRef('')
            setAdding(false)
            onChanged()
          }}
        >
          <input
            autoFocus
            value={ref}
            onChange={(e) => setRef(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), setAdding(false))}
            placeholder={t('card.linkRef')}
            className="h-8 flex-1 rounded-lg border border-line-strong bg-surface px-2.5 text-[13px] outline-none focus:border-[var(--ring)]"
          />
          <PrimaryButton type="submit" className="h-8">
            {t('card.addLink')}
          </PrimaryButton>
        </form>
      )}
    </Section>
  )
}

// --- comments ---------------------------------------------------------------------------------

export function Comments({ cardKey, tick }: { cardKey: string; tick: number }) {
  const t = useT()
  const { me } = useApp()
  const [list, setList] = useState<Comment[] | null>(null)
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [editing, setEditing] = useState<number | null>(null)
  const [confirmNode, confirm] = useConfirm()

  const load = useCallback(() => api.get<Comment[]>(`/cards/${cardKey}/comments`).then(setList), [cardKey])
  useEffect(() => void load(), [load, tick])

  async function send() {
    const body = draft.trim()
    if (!body) return
    setBusy(true)
    try {
      await api.post(`/cards/${cardKey}/comments`, { body })
      setDraft('')
      await load()
    } catch (err) {
      toast.error(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Section title={t('comment.title')} count={list?.length || undefined}>
      <div className="mb-5 rounded-xl border border-line bg-surface-2/50 transition-colors focus-within:border-[var(--ring)]">
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault()
              void send()
            }
          }}
          placeholder={t('comment.placeholder')}
          className="field-sizing-content block max-h-60 min-h-[42px] w-full resize-none bg-transparent px-3.5 py-2.5 text-[13px] leading-[1.5] text-fg outline-none placeholder:text-fg-3"
        />
        <AnimatePresence initial={false}>
          {draft.trim() && (
            <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden">
              <div className="flex items-center gap-2 px-2.5 pb-2">
                <span className="text-[11px] text-fg-3">{t('comment.sendHint')}</span>
                <PrimaryButton onClick={() => void send()} disabled={busy} className="ml-auto">
                  {t('comment.send')}
                </PrimaryButton>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
      {list === null ? (
        <div className="space-y-4">
          {[0, 1].map((i) => (
            <div key={i} className="flex gap-3">
              <div className="skeleton size-7 shrink-0 rounded-full" />
              <div className="flex-1 space-y-2 pt-1">
                <div className="skeleton h-3 w-32 rounded" />
                <div className="skeleton h-3 w-4/5 rounded" />
              </div>
            </div>
          ))}
        </div>
      ) : list.length === 0 ? (
        <p className="text-[12.5px] text-fg-3">{t('comment.none')}</p>
      ) : (
        <ul className="space-y-5">
          {[...list].reverse().map((c) => (
            <li key={c.id} className="group flex gap-3">
              <Avatar person={c.author} size={28} via={c.via} />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 text-[12px]">
                  <Who person={c.author} via={c.via} me={me.id} />
                  <span className="shrink-0 text-fg-3" title={dateTime(c.createdAt)}>
                    {ago(c.createdAt)}
                    {c.updatedAt !== c.createdAt && ` · ${t('comment.edited')}`}
                  </span>
                  {c.author.id === me.id && editing !== c.id && (
                    <span className="ml-auto flex gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                      <button onClick={() => setEditing(c.id)} aria-label={t('comment.edit')} className="grid size-6 place-items-center rounded-md text-fg-3 hover:bg-surface-2 hover:text-fg">
                        <Pencil size={12} />
                      </button>
                      <button
                        onClick={async () => {
                          if (!(await confirm({ title: t('comment.confirmDelete'), action: t('common.delete') }))) return
                          await api.del(`/comments/${c.id}`).catch((err) => toast.error(errorText(err)))
                          void load()
                        }}
                        aria-label={t('comment.delete')}
                        className="grid size-6 place-items-center rounded-md text-fg-3 hover:bg-surface-2 hover:text-danger"
                      >
                        <Trash2 size={12} />
                      </button>
                    </span>
                  )}
                </div>
                {editing === c.id ? (
                  <div className="mt-1.5">
                    <MarkdownEditor
                      initial={c.body}
                      onCancel={() => setEditing(null)}
                      onSave={async (body) => {
                        await api.patch(`/comments/${c.id}`, { body })
                        setEditing(null)
                        void load()
                      }}
                    />
                  </div>
                ) : (
                  <Markdown text={c.body} className="prose-md prose-comment mt-1" />
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {confirmNode}
    </Section>
  )
}

// --- activity ---------------------------------------------------------------------------------

export function ActivityList({ cardKey, tick }: { cardKey: string; tick: number }) {
  const t = useT()
  const [events, setEvents] = useState<SchnipselEvent[] | null>(null)
  const [all, setAll] = useState(false)
  useEffect(() => {
    void api.get<EventsPage>(`/events?card=${cardKey}&limit=500`).then((p) => setEvents(p.events.filter((e) => !e.type.startsWith('comment.')).reverse()))
  }, [cardKey, tick])
  if (!events) return null
  const shown = all ? events : events.slice(0, 8)
  return (
    <Section title={t('activity.title')}>
      {events.length === 0 ? <p className="text-[12.5px] text-fg-3">{t('activity.none')}</p> : <EventList events={shown} />}
      {events.length > shown.length && (
        <button onClick={() => setAll(true)} className="mt-2 text-[12px] text-fg-3 hover:text-fg">
          {t('activity.showAll')} ({events.length})
        </button>
      )}
    </Section>
  )
}

/** Runs of the same thing by the same hand (ticking five checklist items) show as one line. */
function group(events: SchnipselEvent[]): { e: SchnipselEvent; n: number }[] {
  const out: { e: SchnipselEvent; n: number }[] = []
  for (const e of events) {
    const prev = out.at(-1)
    if (
      prev &&
      prev.e.type === e.type &&
      prev.e.actor.id === e.actor.id &&
      prev.e.via === e.via &&
      prev.e.cardKey === e.cardKey &&
      describe(prev.e) === describe(e) &&
      Math.abs(Date.parse(prev.e.at) - Date.parse(e.at)) < 15 * 60_000
    ) {
      prev.n++
      continue
    }
    out.push({ e, n: 1 })
  }
  return out
}

export function EventList({ events, onOpen }: { events: SchnipselEvent[]; onOpen?: (key: string) => void }) {
  const { me } = useApp()
  return (
    <ol className="relative space-y-3 before:absolute before:top-2 before:bottom-2 before:left-[10px] before:w-px before:bg-[var(--border)]">
      {group(events).map(({ e, n }) => (
        <li key={e.id} className="relative flex gap-3">
          <span className="relative rounded-full ring-4 ring-[var(--surface)]">
            <Avatar person={e.actor} size={21} via={e.via} />
          </span>
          <div className="min-w-0 flex-1 pt-0.5 text-[12.5px] leading-[1.5]">
            <span className="inline-flex flex-wrap items-center gap-x-1.5">
              <Who person={e.actor} via={e.via} me={me.id} />
              <EventText e={e} onOpen={onOpen} />
              {n > 1 && <span className="text-fg-3 tabular-nums">×{n}</span>}
            </span>
            <div className="text-[11.5px] text-fg-3" title={dateTime(e.at)}>
              {ago(e.at)}
            </div>
          </div>
        </li>
      ))}
    </ol>
  )
}

/** "moved SN-4 from To do to Done", with the key as a chip; with `onOpen` the text opens the card. */
export function EventText({ e, onOpen }: { e: SchnipselEvent; onOpen?: (key: string) => void }) {
  const { before, key, after } = describeParts(e)
  const open = onOpen && e.cardKey ? () => onOpen(e.cardKey!) : undefined
  return (
    <span
      role={open ? 'link' : undefined}
      tabIndex={open ? 0 : undefined}
      onClick={open}
      onKeyDown={open && ((ev) => ev.key === 'Enter' && open())}
      className={cn('text-fg-2', open && 'cursor-pointer outline-none hover:text-fg focus-visible:underline')}
    >
      {before}
      {key && <KeyChip cardKey={key} className="mx-0 text-[11.5px] text-fg" />}
      {after}
    </span>
  )
}
