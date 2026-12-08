// A card on the board: wusel's card face plus schnipsel's cover, checklist count and assignee.
import { useSortable } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { Archive, CalendarDays, Copy, MessageSquare, PanelRight, Paperclip, Trash2 } from 'lucide-react'
import { motion } from 'motion/react'
import { createContext, memo, useCallback, useContext, type HTMLAttributes, type Ref } from 'react'
import { toast } from 'sonner'
import type { Card, Column } from '../../../shared/api.ts'
import { Avatar, ChecklistIcon, LabelPill, PriorityIcon, ProgressPie, StatusIcon, statusLook } from '@/components/bits'
import { KeyChip } from '@/components/CardKey'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from '@/components/ui/context-menu'
import { useT } from '@/lib/i18n'
import { day, daysUntil } from '@/lib/time'

interface ViewProps {
  card: Card
  lifted?: boolean
  ghost?: boolean
  selected?: boolean
}

function DueChip({ due, done }: { due: string; done: boolean }) {
  const d = daysUntil(due)
  const tone = done ? 'text-fg-3' : d < 0 ? 'text-danger' : d <= 1 ? 'text-clay' : 'text-fg-3'
  return (
    <span className={`inline-flex items-center gap-1 text-[11px] font-medium tabular-nums ${tone}`}>
      <CalendarDays size={11.5} strokeWidth={2} />
      {day(due)}
    </span>
  )
}

/** Pure card visual, shared by the board and the drag overlay. */
export const CardView = memo(function CardView({ card, lifted, ghost, selected }: ViewProps) {
  const t = useT()
  const done = card.category === 'done'
  const hasMeta =
    card.checklist.total > 0 || card.subtasks.total > 0 || card.commentCount > 0 || card.attachmentCount > 0 || card.due || card.assignee
  return (
    <motion.div
      initial={false}
      animate={lifted ? { scale: 1.035, rotate: -1.2 } : { scale: 1, rotate: 0 }}
      transition={{ type: 'spring', stiffness: 520, damping: 30 }}
      className={[
        'group relative overflow-hidden rounded-[10px] border bg-surface',
        'transition-[box-shadow,border-color,background-color,opacity,translate] duration-150',
        lifted
          ? 'cursor-grabbing border-line-strong shadow-[var(--shadow-lift)]'
          : selected
            ? 'cursor-grab border-[var(--ring)] bg-surface-hover shadow-[0_0_0_3px_var(--accent-soft)]'
            : 'cursor-grab border-line shadow-[var(--shadow-card)] hover:-translate-y-px hover:border-line-strong hover:bg-surface-hover hover:shadow-[var(--shadow-hover)]',
        ghost ? 'opacity-0!' : '',
      ].join(' ')}
    >
      {card.cover && (
        <div
          className="w-full overflow-hidden border-b border-line bg-surface-2"
          style={{ aspectRatio: card.cover.width && card.cover.height ? `${Math.max(card.cover.width / card.cover.height, 1.4)}` : '16 / 9', maxHeight: 180 }}
        >
          <img src={card.cover.url} alt="" loading="lazy" draggable={false} className="size-full object-cover" />
        </div>
      )}
      <div className="px-3 pt-2.5 pb-2.5">
        <div className="flex items-center gap-1.5 text-[11.5px] text-fg-3">
          <KeyChip cardKey={card.key} className="text-[11px]" />
          <span className="ml-auto flex items-center gap-1.5">{card.priority && card.priority !== 'medium' && <PriorityIcon priority={card.priority} />}</span>
        </div>
        <div className={['mt-1.5 line-clamp-3 text-[13px] leading-[1.42] font-[520] tracking-[-0.006em]', done ? 'text-fg-2' : 'text-fg'].join(' ')}>{card.title}</div>
        {card.labels.length > 0 && (
          <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
            {card.labels.slice(0, 3).map((l) => (
              <LabelPill key={l} label={l} />
            ))}
            {card.labels.length > 3 && <span className="text-[11px] text-fg-3">+{card.labels.length - 3}</span>}
          </div>
        )}
        {hasMeta && (
          <div className="mt-2.5 flex items-center gap-2.5 text-[11px] font-medium text-fg-3 tabular-nums">
            {card.checklist.total > 0 && (
              <span title={t('card.checklistProgress', card.checklist)} className={['inline-flex items-center gap-1', card.checklist.done === card.checklist.total ? 'text-done' : ''].join(' ')}>
                <ChecklistIcon done={card.checklist.done} total={card.checklist.total} />
                {card.checklist.done}/{card.checklist.total}
              </span>
            )}
            {card.subtasks.total > 0 && (
              <span title={t('card.subtaskProgress', card.subtasks)} className="inline-flex items-center gap-1">
                <ProgressPie done={card.subtasks.done} total={card.subtasks.total} />
                {card.subtasks.done}/{card.subtasks.total}
              </span>
            )}
            {card.commentCount > 0 && (
              <span title={t('card.comments', { n: card.commentCount })} className="inline-flex items-center gap-1">
                <MessageSquare size={11.5} strokeWidth={2} />
                {card.commentCount}
              </span>
            )}
            {card.attachmentCount > 0 && (
              <span title={t('card.attachments', { n: card.attachmentCount })} className="inline-flex items-center gap-1">
                <Paperclip size={11.5} strokeWidth={2} />
                {card.attachmentCount}
              </span>
            )}
            {card.due && <DueChip due={card.due} done={done} />}
            {card.assignee && (
              <span className="ml-auto" title={card.assignee.name || card.assignee.username}>
                <Avatar person={card.assignee} size={20} />
              </span>
            )}
          </div>
        )}
      </div>
    </motion.div>
  )
})

/**
 * The board's lists, for the "Move to" submenu. A context, so that a change of the lists (a
 * rename, a new order) renders only an open menu, and not every card on the board.
 */
export const BoardColumns = createContext<Column[]>([])

interface SortableProps {
  card: Card
  index: number
  firstPaint: boolean
  selected: boolean
  onOpen: (key: string) => void
  onMove: (key: string, columnId: number) => void
  onArchive: (key: string) => void
  onTrash: (key: string) => void
}

// index and firstPaint only set the entrance animation, which runs once at mount. Leaving them
// out of the comparison keeps a drag that shifts the cards below from re-rendering them.
// A card whose only change is its position (cards above it moved) looks the same, so it is skipped.
const sameFace = (a: Card, b: Card) => a === b || JSON.stringify({ ...a, position: 0 }) === JSON.stringify({ ...b, position: 0 })
const sameCard = (a: SortableProps, b: SortableProps) =>
  sameFace(a.card, b.card) &&
  a.selected === b.selected &&
  a.onOpen === b.onOpen &&
  a.onMove === b.onMove &&
  a.onArchive === b.onArchive &&
  a.onTrash === b.onTrash

/**
 * A card on the board with its context menu. dnd-kit re-renders every sortable on each change of
 * the drag target, so only the thin SortableNode inside uses it; this part stays memoised.
 */
export const SortableCard = memo(function SortableCard({ card, index, firstPaint, selected, onOpen, onMove, onArchive, onTrash }: SortableProps) {
  const t = useT()
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <SortableNode id={card.key} columnId={card.columnId} onOpen={onOpen}>
          <motion.div
            initial={firstPaint ? { opacity: 0, y: 8 } : false}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.38, ease: [0.22, 1, 0.36, 1], delay: firstPaint ? 0.06 + Math.min(index, 12) * 0.035 : 0 }}
          >
            <CardView card={card} selected={selected} />
          </motion.div>
        </SortableNode>
      </ContextMenuTrigger>
      <ContextMenuContent className="w-56">
        <ContextMenuItem onSelect={() => onOpen(card.key)}>
          <PanelRight /> {t('card.open')}
        </ContextMenuItem>
        <ContextMenuItem
          onSelect={() => {
            void navigator.clipboard.writeText(card.key)
            toast(t('card.copied', { key: card.key }))
          }}
        >
          <Copy /> {t('card.copyKey')}
          <ContextMenuShortcut className="font-mono">{card.key}</ContextMenuShortcut>
        </ContextMenuItem>
        <ContextMenuSeparator />
        <MoveTo card={card} onMove={onMove} />
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={() => onArchive(card.key)}>
          <Archive /> {t('card.archive')}
        </ContextMenuItem>
        <ContextMenuItem variant="destructive" onSelect={() => onTrash(card.key)}>
          <Trash2 /> {t('card.trash')}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}, sameCard)

/** Rendered only while the card's menu is open, so only then does it follow the lists. */
function MoveTo({ card, onMove }: { card: Card; onMove: (key: string, columnId: number) => void }) {
  const t = useT()
  const columns = useContext(BoardColumns)
  return (
    <ContextMenuSub>
      <ContextMenuSubTrigger>
        <StatusIcon look={statusLook(columns.find((c) => c.id === card.columnId) ?? card)} size={14} />
        {t('card.moveTo')}
      </ContextMenuSubTrigger>
      <ContextMenuSubContent className="w-48">
        {columns.map((c) => (
          <ContextMenuItem key={c.id} disabled={c.id === card.columnId} onSelect={() => onMove(card.key, c.id)}>
            <StatusIcon look={statusLook(c)} size={14} />
            {c.name}
          </ContextMenuItem>
        ))}
      </ContextMenuSubContent>
    </ContextMenuSub>
  )
}

type NodeProps = Omit<HTMLAttributes<HTMLDivElement>, 'id'> & {
  id: string
  columnId: number
  onOpen: (key: string) => void
  ref?: Ref<HTMLDivElement>
}

/**
 * The draggable element. It is the context menu's trigger too, so it takes the trigger's props
 * (ref, pointer and contextmenu handlers, style) and merges them with dnd-kit's. Its children come
 * from SortableCard unchanged, so React skips them when only the drag state here changes.
 */
function SortableNode({ id, columnId, onOpen, ref, style, children, ...trigger }: NodeProps) {
  const { setNodeRef, attributes, listeners, transform, transition, isDragging } = useSortable({ id, data: { columnId } })
  const setRef = useCallback(
    (el: HTMLDivElement | null) => {
      setNodeRef(el)
      if (typeof ref === 'function') ref(el)
      else if (ref) ref.current = el
    },
    [setNodeRef, ref],
  )
  return (
    <div
      {...trigger}
      ref={setRef}
      data-key={id}
      style={{ ...style, transform: CSS.Translate.toString(transform), transition }}
      {...attributes}
      onPointerDown={(e) => {
        trigger.onPointerDown?.(e)
        listeners?.onPointerDown?.(e)
      }}
      onKeyDown={(e) => {
        trigger.onKeyDown?.(e)
        listeners?.onKeyDown?.(e)
        if (e.key === 'Enter' && !e.defaultPrevented) onOpen(id)
      }}
      onClick={() => onOpen(id)}
      className="relative rounded-[10px] outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
    >
      {isDragging && <div className="absolute inset-0 rounded-[10px] border border-dashed border-line-strong bg-brand-soft/40" />}
      <div className={isDragging ? 'opacity-0' : undefined}>{children}</div>
    </div>
  )
}
