// A board column, as in wusel: status dot, name, count, then a quiet droppable well.
import { useDroppable } from '@dnd-kit/core'
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import NumberFlow from '@number-flow/react'
import { ArrowLeft, ArrowRight, ChevronsRightLeft, MoreHorizontal, Pencil, Plus, Trash2 } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { Fragment, memo, useEffect, useRef, useState } from 'react'
import { STATUS_IDS, STATUSES, statusOf, type Card, type Column as ColumnT, type ColumnStatus } from '../../../shared/api.ts'
import { StatusIcon, statusLook, Tip } from '@/components/bits'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { useT } from '@/lib/i18n'
import { SortableCard } from './Card'

interface Props {
  column: ColumnT
  /** Whether this is the rightmost list, so it cannot move right. */
  last: boolean
  keys: string[]
  cards: Record<string, Card>
  dragging: boolean
  isOver: boolean
  isOrigin: boolean
  firstPaint: boolean
  index: number
  selected: string | null
  composing: boolean
  /** A finished list shown faded: cards at reduced opacity, full on hover. */
  fade: boolean
  /** A finished list folded to a narrow strip; a click on it unfolds it. */
  collapsed: boolean
  /** Whether finished lists fold, so an unfolded one offers to fold again. */
  collapsible: boolean
  onToggle: (columnId: number) => void
  onCompose: (columnId: number | null) => void
  onCreate: (columnId: number, title: string) => Promise<void>
  onOpen: (key: string) => void
  onMove: (key: string, columnId: number) => void
  onArchive: (key: string) => void
  onTrash: (key: string) => void
  onRename: (column: ColumnT) => void
  onDelete: (column: ColumnT) => void
  onStatus: (column: ColumnT, status: ColumnStatus) => void
  /** Moves the list one place left (-1) or right (1). */
  onShift: (column: ColumnT, by: -1 | 1) => void
}

/**
 * A list as a sortable item of the board. Like the card's SortableNode it is thin: dnd-kit
 * re-renders it on every change of the drag target, and its child, the memoised Column, stays.
 * A drag starts only on the list's header or its folded strip, not on a card or a button.
 */
export function SortableList({ id, folded, children }: { id: number; folded: boolean; children: React.ReactNode }) {
  const { setNodeRef, listeners, transform, transition, isDragging } = useSortable({ id: `list:${id}` })
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      onPointerDown={(e) => {
        const target = e.target as Element
        const handle = target.closest('[data-list-handle]')
        const control = target.closest('button, a, input, textarea')
        if (handle && (!control || control === handle)) listeners?.onPointerDown?.(e)
      }}
      className={[
        'flex h-full transition-opacity',
        folded ? 'w-11 shrink-0' : 'max-w-[360px] min-w-[260px] flex-1 basis-0',
        isDragging ? 'opacity-40' : '',
      ].join(' ')}
    >
      {children}
    </div>
  )
}

// `cards` holds the whole board and changes with every snapshot; only this column's entries matter.
function same(a: Props, b: Props) {
  for (const k in a) {
    const key = k as keyof Props
    if (key === 'cards') continue
    if (a[key] !== b[key]) return false
  }
  return a.cards === b.cards || b.keys.every((k) => a.cards[k] === b.cards[k])
}

export const Column = memo(function Column(p: Props) {
  const t = useT()
  const { column, keys } = p
  const look = statusLook(column)
  const status = statusOf(column.category, column.status)
  const highlight = p.dragging && p.isOver && !p.isOrigin
  const setComposing = (on: boolean) => p.onCompose(on ? column.id : null)

  if (p.collapsed) {
    return (
      <motion.section
        initial={p.firstPaint ? { opacity: 0, y: 10 } : false}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.45, ease: [0.22, 1, 0.36, 1], delay: p.firstPaint ? p.index * 0.04 : 0 }}
        className="flex h-full w-full flex-col"
        aria-label={column.name}
        data-col={column.id}
      >
        <Strip column={column} count={keys.length} color={look.color} highlight={highlight} dragging={p.dragging} onExpand={() => p.onToggle(column.id)}>
          <StatusIcon look={look} />
        </Strip>
      </motion.section>
    )
  }

  return (
    <motion.section
      initial={p.firstPaint ? { opacity: 0, y: 10 } : false}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.45, ease: [0.22, 1, 0.36, 1], delay: p.firstPaint ? p.index * 0.04 : 0 }}
      className="group/col flex h-full w-full min-w-0 flex-col"
      aria-label={column.name}
      data-col={column.id}
    >
      {/* The header is the handle that drags the whole list (see SortableList in BoardView). */}
      <header data-list-handle className="flex h-9 cursor-grab items-center gap-2 px-2.5 active:cursor-grabbing">
        {/* The status icon doubles as the quickest way to change the status. */}
        <DropdownMenu>
          <Tip label={`${t('status.label')}: ${t(`status.${status}`)}`}>
            <DropdownMenuTrigger asChild>
              <button
                aria-label={`${t('status.change')}: ${t(`status.${status}`)}`}
                className="-mx-1 grid size-6 shrink-0 place-items-center rounded-md transition-colors hover:bg-surface-2"
              >
                <StatusIcon look={look} />
              </button>
            </DropdownMenuTrigger>
          </Tip>
          <DropdownMenuContent align="start" className="w-44">
            <StatusItems value={status} onChange={(s) => p.onStatus(column, s)} />
          </DropdownMenuContent>
        </DropdownMenu>
        <span className="truncate text-[13px] font-semibold tracking-[-0.005em] text-fg">{column.name}</span>
        <span className="flex items-center text-[12px] tabular-nums text-fg-3">
          <NumberFlow value={keys.length} />
        </span>
        <span className="ml-auto flex items-center gap-0.5 opacity-0 transition-opacity group-hover/col:opacity-100 focus-within:opacity-100">
          {p.collapsible && (
            <button
              onClick={() => p.onToggle(column.id)}
              aria-label={t('board.collapseList', { name: column.name })}
              className="grid size-6 place-items-center rounded-md text-fg-3 hover:bg-surface-2 hover:text-fg"
            >
              <ChevronsRightLeft size={14} />
            </button>
          )}
          <button
            onClick={() => setComposing(true)}
            aria-label={t('board.addCard')}
            className="grid size-6 place-items-center rounded-md text-fg-3 hover:bg-surface-2 hover:text-fg"
          >
            <Plus size={14} />
          </button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button aria-label={column.name} className="grid size-6 place-items-center rounded-md text-fg-3 hover:bg-surface-2 hover:text-fg">
                <MoreHorizontal size={14} />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-48">
              <DropdownMenuItem onSelect={() => p.onRename(column)}>
                <Pencil /> {t('board.renameColumn')}
              </DropdownMenuItem>
              <DropdownMenuSub>
                <DropdownMenuSubTrigger>
                  <StatusIcon look={look} /> {t('status.label')}
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent className="w-44">
                  <StatusItems value={status} onChange={(s) => p.onStatus(column, s)} />
                </DropdownMenuSubContent>
              </DropdownMenuSub>
              <DropdownMenuItem disabled={p.index === 0} onSelect={() => p.onShift(column, -1)}>
                <ArrowLeft /> {t('board.moveLeft')}
              </DropdownMenuItem>
              <DropdownMenuItem disabled={p.last} onSelect={() => p.onShift(column, 1)}>
                <ArrowRight /> {t('board.moveRight')}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" disabled={keys.length > 0} onSelect={() => p.onDelete(column)}>
                <Trash2 /> {t('board.deleteColumn')}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </span>
      </header>

      <Well columnId={column.id} color={look.color} highlight={highlight} dragging={p.dragging}>
        <SortableContext id={`col:${column.id}`} items={keys} strategy={verticalListSortingStrategy}>
          <div
            className={[
              'flex min-h-full flex-col gap-1.5',
              p.fade ? '[&>[data-key]]:opacity-50 [&>[data-key]]:transition-opacity [&>[data-key]]:duration-150 [&>[data-key]:focus-visible]:opacity-100 [&>[data-key]:hover]:opacity-100' : '',
            ].join(' ')}
          >
            {p.composing && <Composer onDone={() => setComposing(false)} onCreate={(title) => p.onCreate(column.id, title)} />}
            {keys.map((k, i) =>
              p.cards[k] ? (
                <SortableCard
                  key={k}
                  card={p.cards[k]}
                  index={i}
                  firstPaint={p.firstPaint}
                  selected={p.selected === k}
                  onOpen={p.onOpen}
                  onMove={p.onMove}
                  onArchive={p.onArchive}
                  onTrash={p.onTrash}
                />
              ) : null,
            )}
            <AnimatePresence>
              {keys.length === 0 && !p.composing && (
                <motion.div
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  className={[
                    'flex h-32 flex-col items-center justify-center gap-2.5 rounded-[10px] border border-dashed text-[12px] transition-colors duration-200',
                    p.dragging ? 'border-line-strong text-fg-2' : 'border-transparent text-fg-3/70',
                  ].join(' ')}
                >
                  <motion.span
                    animate={p.dragging ? { scale: 1.15, opacity: 1 } : { scale: 1, opacity: 0.5 }}
                    transition={{ type: 'spring', stiffness: 400, damping: 22 }}
                    className="inline-flex"
                  >
                    <StatusIcon look={look} size={20} />
                  </motion.span>
                  {p.dragging ? t('board.dropInto', { name: column.name }) : t(`board.empty.${status}`)}
                </motion.div>
              )}
            </AnimatePresence>
            {!p.composing && !p.dragging && (
              <button
                onClick={() => setComposing(true)}
                className="flex h-8 items-center gap-1.5 rounded-lg px-2 text-[12px] text-fg-3 opacity-0 transition-opacity group-hover/col:opacity-100 hover:bg-surface-2 hover:text-fg focus-visible:opacity-100"
              >
                <Plus size={13} /> {t('board.addCard')}
              </button>
            )}
          </div>
        </SortableContext>
      </Well>
    </motion.section>
  )
}, same)

/**
 * The droppable well. dnd-kit re-renders it on every change of the drag target; its children come
 * from the memoised column unchanged, so React does not render them again.
 */
function Well({ columnId, color, highlight, dragging, children }: { columnId: number; color: string; highlight: boolean; dragging: boolean; children: React.ReactNode }) {
  const { setNodeRef } = useDroppable({ id: `col:${columnId}`, data: { columnId } })
  return (
    <div
      ref={setNodeRef}
      data-well
      className="relative flex-1 overflow-y-auto rounded-xl p-1.5 transition-[background-color,box-shadow] duration-200"
      style={{
        background: highlight
          ? `color-mix(in oklab, ${color} 9%, var(--surface-2))`
          : dragging
            ? 'var(--surface-2)'
            : 'color-mix(in oklab, var(--surface-2) 55%, transparent)',
        boxShadow: highlight ? `inset 0 0 0 1px color-mix(in oklab, ${color} 45%, transparent)` : 'inset 0 0 0 1px transparent',
      }}
    >
      {children}
    </div>
  )
}

/**
 * A collapsed finished list: icon, count and the name running down. It is the column's droppable,
 * so a card dropped on it moves there.
 */
function Strip({
  column,
  count,
  color,
  highlight,
  dragging,
  onExpand,
  children,
}: {
  column: ColumnT
  count: number
  color: string
  highlight: boolean
  dragging: boolean
  onExpand: () => void
  children: React.ReactNode
}) {
  const t = useT()
  const { setNodeRef } = useDroppable({ id: `col:${column.id}`, data: { columnId: column.id } })
  return (
    <button
      ref={setNodeRef}
      data-list-handle
      onClick={onExpand}
      aria-label={t('board.expandList', { name: column.name })}
      aria-expanded={false}
      className="flex min-h-0 flex-1 flex-col items-center gap-2 rounded-xl pt-2 pb-3 text-fg-2 transition-[background-color,box-shadow,color] duration-200 hover:text-fg"
      style={{
        background: highlight
          ? `color-mix(in oklab, ${color} 12%, var(--surface-2))`
          : dragging
            ? 'var(--surface-2)'
            : 'color-mix(in oklab, var(--surface-2) 55%, transparent)',
        boxShadow: highlight ? `inset 0 0 0 1px color-mix(in oklab, ${color} 45%, transparent)` : 'inset 0 0 0 1px transparent',
      }}
    >
      <span className="grid size-6 place-items-center">{children}</span>
      <span className="text-[12px] tabular-nums text-fg-3">{count}</span>
      <span className="truncate text-[13px] font-semibold tracking-[-0.005em] [writing-mode:vertical-rl]">{column.name}</span>
    </button>
  )
}

/** The statuses as radio items, each with its icon. */
function StatusItems({ value, onChange }: { value: ColumnStatus; onChange: (s: ColumnStatus) => void }) {
  const t = useT()
  return (
    <DropdownMenuRadioGroup value={value} onValueChange={(v) => onChange(v as ColumnStatus)}>
      {STATUS_IDS.map((s, i) => (
        <Fragment key={s}>
          {/* A line between the categories: todo, doing, done. */}
          {i > 0 && STATUSES[s].category !== STATUSES[STATUS_IDS[i - 1]].category && <DropdownMenuSeparator />}
          <DropdownMenuRadioItem value={s}>
            <StatusIcon look={statusLook({ category: STATUSES[s].category, status: s })} /> {t(`status.${s}`)}
          </DropdownMenuRadioItem>
        </Fragment>
      ))}
    </DropdownMenuRadioGroup>
  )
}

/** Inline "new card" field at the top of a column. Enter creates and stays open for the next. */
function Composer({ onCreate, onDone }: { onCreate: (title: string) => Promise<void>; onDone: () => void }) {
  const t = useT()
  const [title, setTitle] = useState('')
  const [busy, setBusy] = useState(false)
  const ref = useRef<HTMLTextAreaElement>(null)
  useEffect(() => ref.current?.focus(), [])

  async function submit() {
    const v = title.trim()
    if (!v) return onDone()
    setBusy(true)
    try {
      await onCreate(v)
      setTitle('')
    } finally {
      setBusy(false)
      ref.current?.focus()
    }
  }

  return (
    <div className="rounded-[10px] border border-[var(--ring)] bg-surface px-3 py-2 shadow-[0_0_0_3px_var(--accent-soft)]">
      <textarea
        ref={ref}
        value={title}
        readOnly={busy}
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault()
            void submit()
          }
          if (e.key === 'Escape') onDone()
        }}
        onBlur={() => !title.trim() && onDone()}
        placeholder={t('board.cardTitle')}
        rows={2}
        className="field-sizing-content block max-h-40 min-h-[38px] w-full resize-none bg-transparent text-[13px] leading-[1.42] font-[520] text-fg outline-none placeholder:font-normal placeholder:text-fg-3"
      />
    </div>
  )
}
