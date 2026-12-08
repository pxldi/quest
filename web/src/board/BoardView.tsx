// The board page: header, columns with drag and drop, and the card detail pane on the right.
import {
  closestCenter,
  closestCorners,
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MeasuringStrategy,
  PointerSensor,
  pointerWithin,
  type CollisionDetection,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from '@dnd-kit/core'
import { arrayMove, horizontalListSortingStrategy, SortableContext, sortableKeyboardCoordinates } from '@dnd-kit/sortable'
import { Activity, Archive, Blend, ChevronDown, ChevronsRightLeft, Eye, Pencil, Plus, Search, Trash2, User, WifiOff, X } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Dialog as DialogPrimitive } from 'radix-ui'
import { STATUS_IDS, STATUSES, statusOf, type BoardSnapshot, type Card, type Column as ColumnT, type ColumnStatus, type CreateCardRequest } from '../../../shared/api.ts'
import { IconButton, PrimaryButton, StatusIcon, statusLook } from '@/components/bits'
import { fieldClass, FormDialog, useConfirm } from '@/components/FormDialog'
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
import { useApp } from '../App'
import { api, errorText } from '@/lib/api'
import { useCardOpen } from '@/lib/cardOpen'
import { setFinished, useFinished, type Finished } from '@/lib/finished'
import { useT } from '@/lib/i18n'
import { remember, toKey } from '@/lib/cards'
import { boardPath, navigate } from '@/lib/router'
import { ActivityPane } from './ActivityPane'
import { BoardColumns, CardView } from './Card'
import { Column, SortableList } from './Column'
import { Cursors, setCursorDrag, useCursorSender } from './Cursors'
import { Detail } from './Detail'
import { StatePane } from './StatePane'
import { useBoard } from './useBoard'

type Side = 'archived' | 'trashed' | 'activity' | null

// A list drag (`list:` ids) sees only the lists, a card drag only the columns and cards.
// For a card, the column under the pointer wins, and within it the card under the pointer.
// closestCorners alone pulls a drop over an empty column towards the nearest card in the next one.
const collision: CollisionDetection = (all) => {
  const isList = String(all.active.id).startsWith('list:')
  const args = { ...all, droppableContainers: all.droppableContainers.filter((c) => String(c.id).startsWith('list:') === isList) }
  if (isList) return closestCenter(args)
  const hits = pointerWithin(args)
  if (!hits.length) return closestCorners(args)
  const cards = hits.filter((h) => !String(h.id).startsWith('col:'))
  return cards.length ? cards : hits
}

// Module constants, so the sensors and DndContext's measuring config keep their identity.
const POINTER = { activationConstraint: { distance: 5 } }
const KEYBOARD = {
  coordinateGetter: sortableKeyboardCoordinates,
  // Space lifts a card, Enter opens it (dnd-kit would take Enter for lifting too).
  keyboardCodes: { start: ['Space'], cancel: ['Escape'], end: ['Space', 'Enter'] },
}
const MEASURING = { droppable: { strategy: MeasuringStrategy.WhileDragging } }
const NONE: string[] = []

/** A function whose identity never changes and which always calls the latest `fn`. */
function useStable<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  const ref = useRef(fn)
  useLayoutEffect(() => {
    ref.current = fn
  })
  return useCallback((...args: A) => ref.current(...args), [])
}

export function BoardView({ projectKey, boardId, cardKey }: { projectKey: string; boardId: number; cardKey: string | null }) {
  const t = useT()
  const { me, online, reloadProjects } = useApp()
  const { snap, setSnap, error, refetch } = useBoard(boardId)
  const [filter, setFilter] = useState('')
  const [mine, setMine] = useState(false)
  const [side, setSide] = useState<Side>(null)
  const [composing, setComposing] = useState<number | null>(null)
  const [renameCol, setRenameCol] = useState<ColumnT | null>(null)
  const [addCol, setAddCol] = useState(false)
  const [renameBoard, setRenameBoard] = useState(false)
  const [confirmNode, confirm] = useConfirm()
  const firstPaint = useRef(true)
  const modal = useCardOpen() === 'modal'
  const finished = useFinished()
  // Finished lists unfolded by a click on their strip, until the page reloads.
  const [unfolded, setUnfolded] = useState<number[]>([])
  const toggleFold = useCallback((id: number) => setUnfolded((u) => (u.includes(id) ? u.filter((x) => x !== id) : [...u, id])), [])
  const folds = (col: ColumnT) => finished === 'collapse' && col.category === 'done'
  const isFolded = (id: number) => {
    const col = snap?.columns.find((c) => c.id === id)
    return !!col && folds(col) && !unfolded.includes(id)
  }
  const filterRef = useRef<HTMLInputElement>(null)
  const boardRef = useRef<HTMLDivElement>(null)
  useCursorSender(boardId, boardRef)

  useEffect(() => {
    localStorage.setItem('lastBoard', String(boardId))
  }, [boardId])
  useEffect(() => {
    if (!snap) return
    remember(snap.cards)
    requestAnimationFrame(() => (firstPaint.current = false))
  }, [snap])

  const open = useCallback((key: string | null) => navigate(boardPath(projectKey, boardId, key)), [projectKey, boardId])

  // Keyboard: N new card, / filter, Esc closes the pane.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement
      if (el.closest('input, textarea, [contenteditable], [role="dialog"], [role="menu"]')) return
      if (e.metaKey || e.ctrlKey || e.altKey) return
      if (e.key === 'n' && snap) {
        e.preventDefault()
        setComposing(firstTodo(snap.columns))
      } else if (e.key === '/') {
        e.preventDefault()
        filterRef.current?.focus()
      } else if (e.key === 'Escape') {
        if (composing !== null) setComposing(null)
        // In the dialog Radix handles Esc; this one closes only the side panel.
        else if (cardKey) {
          if (!modal) open(null)
        }
        else setSide(null)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [snap, cardKey, open, composing, modal])

  const cards = useMemo(() => Object.fromEntries((snap?.cards ?? []).map((c) => [c.key, c])), [snap?.cards])
  const visible = useCallback(
    (c: Card) => {
      if (mine && c.assignee?.id !== me.id) return false
      const q = filter.trim().toLowerCase()
      if (!q) return true
      return c.key.toLowerCase() === q || String(c.number) === q || c.title.toLowerCase().includes(q) || c.labels.some((l) => l.toLowerCase().includes(q))
    },
    [filter, mine, me.id],
  )
  // A column whose keys did not change keeps its array, so its memoised Column does not render.
  const prevBase = useRef<Record<number, string[]>>({})
  const base = useMemo(() => {
    const lists: Record<number, string[]> = {}
    for (const col of snap?.columns ?? []) lists[col.id] = []
    for (const c of snap?.cards ?? []) if (visible(c)) lists[c.columnId]?.push(c.key)
    for (const id in lists) {
      const old = prevBase.current[id]
      if (old && old.length === lists[id].length && old.every((k, i) => k === lists[id][i])) lists[id] = old
    }
    prevBase.current = lists
    return lists
  }, [snap?.cards, snap?.columns, visible])

  // --- drag and drop ------------------------------------------------------------------------
  const [order, setOrder] = useState<Record<number, string[]> | null>(null)
  const [active, setActive] = useState<string | null>(null)
  const [activeList, setActiveList] = useState<number | null>(null)
  const [overCol, setOverCol] = useState<number | null>(null)
  const origin = useRef<number | null>(null)
  const lists = order ?? base
  const sensors = useSensors(useSensor(PointerSensor, POINTER), useSensor(KeyboardSensor, KEYBOARD))

  const containerOf = (id: string, l = lists): number | null => {
    if (id.startsWith('col:')) return Number(id.slice(4))
    for (const [col, keys] of Object.entries(l)) if (keys.includes(id)) return Number(col)
    return null
  }

  function onDragStart(e: DragStartEvent) {
    const key = String(e.active.id)
    reportDrag(e)
    // A list drag changes no state until the drop; dnd-kit moves the lists meanwhile.
    if (key.startsWith('list:')) return setActiveList(Number(key.slice(5)))
    setActive(key)
    setOrder(base)
    origin.current = containerOf(key, base)
  }

  /**
   * The others see what this pointer drags, held where it was grabbed. A keyboard lift has no
   * pointer to show. dnd-kit measures the dragged node after onDragStart, so the box comes from
   * the DOM.
   */
  function reportDrag(e: DragStartEvent) {
    const key = String(e.active.id)
    const list = key.startsWith('list:') ? Number(key.slice(5)) : null
    const sel = list !== null ? `[data-col="${list}"]` : `[data-key="${CSS.escape(key)}"]`
    const box = boardRef.current?.querySelector(sel)?.getBoundingClientRect()
    const at = e.activatorEvent
    if (!at || !('clientX' in at) || !box) return
    const p = at as PointerEvent
    const dx = Math.max(0, p.clientX - box.left)
    const dy = Math.max(0, p.clientY - box.top)
    setCursorDrag(list !== null ? { col: list, dx, dy } : { card: key, dx, dy })
  }

  function onDragOver(e: DragOverEvent) {
    if (!e.over || String(e.active.id).startsWith('list:')) return
    const key = String(e.active.id)
    const from = containerOf(key)
    const to = containerOf(String(e.over.id))
    setOverCol(to)
    // A folded list shows no cards to make room among; the drop puts the card at its end.
    if (from === null || to === null || from === to || isFolded(to)) return
    setOrder((prev) => {
      const l = prev ?? base
      const target = [...l[to]]
      const overIndex = target.indexOf(String(e.over!.id))
      target.splice(overIndex < 0 ? target.length : overIndex, 0, key)
      return { ...l, [from]: l[from].filter((k) => k !== key), [to]: target }
    })
  }

  async function onDragEnd(e: DragEndEvent) {
    const key = String(e.active.id)
    setCursorDrag(null)
    if (key.startsWith('list:')) {
      setActiveList(null)
      const to = snap?.columns.findIndex((c) => `list:${c.id}` === String(e.over?.id)) ?? -1
      if (to >= 0) await moveList(Number(key.slice(5)), to)
      return
    }
    const cur = lists
    setActive(null)
    setOverCol(null)
    const to = e.over ? containerOf(String(e.over.id)) : null
    if (to === null || !snap) return setOrder(null)
    if (isFolded(to)) {
      setOrder(null)
      if (to !== origin.current) await moveCard(key, to)
      return
    }
    let target = cur[to]
    const oldIndex = target.indexOf(key)
    const overIndex = target.indexOf(String(e.over!.id))
    if (overIndex >= 0 && oldIndex !== overIndex) target = arrayMove(target, oldIndex, overIndex)
    const index = target.indexOf(key)
    setOrder(null)
    if (to === origin.current && base[to].indexOf(key) === index) return
    await moveCard(key, to, index, target)
  }

  /** Moves a card; `index` and `visibleList` are in the filtered view, the API wants the full column. */
  async function moveCard(key: string, columnId: number, index?: number, visibleList?: string[]) {
    if (!snap) return
    const full = snap.cards.filter((c) => c.columnId === columnId && c.key !== key).map((c) => c.key)
    let position = full.length
    if (index !== undefined && visibleList) {
      const before = visibleList[index - 1]
      const after = visibleList[index + 1]
      position = before ? full.indexOf(before) + 1 : after ? Math.max(0, full.indexOf(after)) : 0
    }
    const col = snap.columns.find((c) => c.id === columnId)!
    // Optimistic: put the card where it was dropped, then let the server's answer win.
    setSnap((s) => (s ? placeCard(s, key, col, position) : s))
    try {
      await api.post(`/cards/${key}/move`, { columnId, position })
    } catch (err) {
      toast.error(errorText(err))
      void refetch()
    }
  }

  async function createCard(columnId: number, title: string) {
    try {
      await api.post('/cards', { boardId, columnId, title, position: 0 } satisfies CreateCardRequest)
      await refetch()
    } catch (err) {
      toast.error(errorText(err))
      throw err
    }
  }

  async function setState(key: string, body: { archived?: boolean; trashed?: boolean }) {
    setSnap((s) => (s ? { ...s, cards: s.cards.filter((c) => c.key !== key) } : s))
    try {
      if (body.archived) await api.del(`/cards/${key}`)
      else await api.patch(`/cards/${key}`, body)
    } catch (err) {
      toast.error(errorText(err))
    }
    void refetch()
  }

  // Stable props for the memoised columns and cards.
  const onCreate = useStable(createCard)
  const onMove = useStable((key: string, columnId: number) => void moveCard(key, columnId))
  const onArchive = useStable((key: string) => void setState(key, { archived: true }))
  const onTrash = useStable((key: string) => void setState(key, { trashed: true }))
  const onDelete = useStable(async (c: ColumnT) => {
    try {
      await api.del(`/columns/${c.id}`)
      void refetch()
    } catch (err) {
      toast.error(errorText(err))
    }
  })
  const onStatus = useStable(async (c: ColumnT, status: ColumnStatus) => {
    // Optimistic, so the icon changes at once; the refetch brings the server's view.
    setSnap((s) => (s ? { ...s, columns: s.columns.map((x) => (x.id === c.id ? { ...x, status, category: STATUSES[status].category } : x)) } : s))
    await api.patch(`/columns/${c.id}`, { status }).catch((err) => toast.error(errorText(err)))
    void refetch()
  })

  /** Puts a list at `to` among the board's lists: at once on screen, then through the API. */
  const moveList = useStable(async (id: number, to: number) => {
    const from = snap?.columns.findIndex((c) => c.id === id) ?? -1
    if (from < 0 || from === to) return
    setSnap((s) => (s ? { ...s, columns: arrayMove(s.columns, from, to).map((c, i) => (c.position === i ? c : { ...c, position: i })) } : s))
    await api.patch(`/columns/${id}`, { position: to }).catch((err) => {
      toast.error(errorText(err))
      void refetch()
    })
  })
  const onShift = useStable((c: ColumnT, by: -1 | 1) => {
    const i = snap?.columns.findIndex((x) => x.id === c.id) ?? -1
    if (i >= 0) void moveList(c.id, i + by)
  })
  const listIds = useMemo(() => (snap?.columns ?? []).map((c) => `list:${c.id}`), [snap?.columns])

  if (error) {
    return (
      <div className="grid flex-1 place-items-center px-6 text-center text-[13px] text-fg-3">
        <p className="max-w-[360px]">{t('board.notFound')}</p>
      </div>
    )
  }
  if (!snap) return <BoardSkeleton />

  const activeCard = active ? cards[active] : null
  const listCol = activeList !== null ? snap.columns.find((c) => c.id === activeList) : undefined
  const cardCount = snap.cards.length

  return (
    <div className="flex min-h-0 flex-1">
      <div className="relative flex min-w-0 flex-1 flex-col">
        <header className="@container/head flex h-12 shrink-0 items-center gap-3 border-b border-line px-4 whitespace-nowrap">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button className="flex max-w-[280px] min-w-[90px] shrink items-center gap-1.5 rounded-lg px-1.5 py-1 hover:bg-surface-2">
                <span className="font-mono text-[11.5px] font-semibold text-brand-text">{snap.project.key}</span>
                <span className="text-fg-3">/</span>
                <span className="truncate text-[13px] font-semibold tracking-[-0.01em] text-fg">{snap.board.name}</span>
                <ChevronDown size={13} className="text-fg-3" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-52">
              <DropdownMenuItem onSelect={() => setRenameBoard(true)}>
                <Pencil /> {t('board.rename')}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setAddCol(true)}>
                <Plus /> {t('board.addColumn')}
              </DropdownMenuItem>
              <DropdownMenuSub>
                <DropdownMenuSubTrigger>
                  <ChevronsRightLeft /> {t('settings.finished')}
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent className="w-44">
                  <DropdownMenuRadioGroup value={finished} onValueChange={(v) => setFinished(v as Finished)}>
                    <DropdownMenuRadioItem value="show">
                      <Eye /> {t('settings.finished.show')}
                    </DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="fade">
                      <Blend /> {t('settings.finished.fade')}
                    </DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="collapse">
                      <ChevronsRightLeft /> {t('settings.finished.collapse')}
                    </DropdownMenuRadioItem>
                  </DropdownMenuRadioGroup>
                </DropdownMenuSubContent>
              </DropdownMenuSub>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                variant="destructive"
                // The dialog asks.
                confirm={false}
                onSelect={async () => {
                  if (!(await confirm({ title: t('board.delete'), body: snap.board.name, action: t('common.delete') }))) return
                  try {
                    await api.del(`/boards/${boardId}`)
                    await reloadProjects()
                    navigate('/')
                  } catch (err) {
                    toast.error(errorText(err))
                  }
                }}
              >
                <Trash2 /> {t('board.delete')}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <span className="hidden text-[12px] text-fg-3 tabular-nums @[480px]/head:inline">{cardCount}</span>
          {!online && (
            <span className="flex items-center gap-1.5 rounded-full border border-line px-2 text-[11px] leading-[19px] text-fg-3">
              <WifiOff size={11} /> {t('app.offline')}
            </span>
          )}

          <div className="ml-auto flex items-center gap-1.5">
            <label className="relative hidden h-7 w-[180px] items-center @[560px]/head:flex rounded-lg border border-line bg-surface-2/50 pr-1 pl-2 transition-colors focus-within:border-[var(--ring)]">
              <Search size={13} className="shrink-0 text-fg-3" />
              <input
                ref={filterRef}
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') (setFilter(''), e.currentTarget.blur())
                  // Enter on a card number opens it, on this board or any other.
                  const key = e.key === 'Enter' ? toKey(filter, projectKey) : null
                  if (key) {
                    setFilter('')
                    e.currentTarget.blur()
                    navigate(`/${key}`)
                  }
                }}
                placeholder={t('board.filter')}
                aria-label={t('board.filter')}
                className="min-w-0 flex-1 bg-transparent px-1.5 text-[12px] text-fg outline-none placeholder:text-fg-3"
              />
              {filter ? (
                <button onClick={() => setFilter('')} aria-label={t('common.close')} className="text-fg-3 hover:text-fg">
                  <X size={13} />
                </button>
              ) : (
                <kbd className="rounded border border-line px-1 font-mono text-[10px] text-fg-3">/</kbd>
              )}
            </label>
            <IconButton label={t('board.onlyMine')} active={mine} onClick={() => setMine(!mine)}>
              <User size={14} />
            </IconButton>
            <IconButton label={t('activity.board')} active={side === 'activity'} onClick={() => setSide(side === 'activity' ? null : 'activity')}>
              <Activity size={14} />
            </IconButton>
            <IconButton label={t('board.archive')} active={side === 'archived'} onClick={() => setSide(side === 'archived' ? null : 'archived')}>
              <Archive size={14} />
            </IconButton>
            <IconButton label={t('board.trash')} active={side === 'trashed'} onClick={() => setSide(side === 'trashed' ? null : 'trashed')}>
              <Trash2 size={14} />
            </IconButton>
            <PrimaryButton
              className="ml-1"
              onClick={() => setComposing(firstTodo(snap.columns))}
            >
              <Plus size={14} strokeWidth={2.4} />
              <span className="hidden @[720px]/head:inline">{t('board.newCard')}</span>
              <kbd className="ml-0.5 hidden rounded bg-black/10 px-1 font-mono text-[10px] @[720px]/head:inline">N</kbd>
            </PrimaryButton>
          </div>
        </header>

        <DndContext
          sensors={sensors}
          collisionDetection={collision}
          measuring={MEASURING}
          onDragStart={onDragStart}
          onDragOver={onDragOver}
          onDragEnd={(e) => void onDragEnd(e)}
          onDragCancel={() => {
            setCursorDrag(null)
            setActiveList(null)
            setActive(null)
            setOrder(null)
            setOverCol(null)
          }}
        >
          <div ref={boardRef} className="flex min-h-0 flex-1 gap-3 overflow-x-auto px-4 pt-3 pb-4">
            <BoardColumns.Provider value={snap.columns}>
            <SortableContext id="lists" items={listIds} strategy={horizontalListSortingStrategy}>
            {snap.columns.map((col, i) => (
              <SortableList key={col.id} id={col.id} folded={folds(col) && !unfolded.includes(col.id)}>
              <Column
                column={col}
                last={i === snap.columns.length - 1}
                keys={lists[col.id] ?? NONE}
                cards={cards}
                dragging={active !== null}
                isOver={overCol === col.id}
                isOrigin={origin.current === col.id}
                firstPaint={firstPaint.current}
                index={i}
                selected={cardKey}
                composing={composing === col.id}
                fade={finished === 'fade' && col.category === 'done'}
                collapsed={folds(col) && !unfolded.includes(col.id)}
                collapsible={folds(col)}
                onToggle={toggleFold}
                onCompose={setComposing}
                onCreate={onCreate}
                onOpen={open}
                onMove={onMove}
                onArchive={onArchive}
                onTrash={onTrash}
                onRename={setRenameCol}
                onDelete={onDelete}
                onStatus={onStatus}
                onShift={onShift}
              />
              </SortableList>
            ))}
            </SortableContext>
            </BoardColumns.Provider>
            <button
              onClick={() => setAddCol(true)}
              className="mt-9 flex h-10 w-[220px] shrink-0 items-center gap-1.5 rounded-xl border border-dashed border-line-strong px-3 text-[12.5px] text-fg-3 transition-colors hover:border-[var(--ring)] hover:text-fg"
            >
              <Plus size={14} /> {t('board.addColumn')}
            </button>
          </div>
          <DragOverlay dropAnimation={{ duration: 180, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }}>
            {activeCard ? (
              <div className="w-[284px]">
                <CardView card={activeCard} lifted />
              </div>
            ) : listCol && folds(listCol) && !unfolded.includes(listCol.id) ? (
              // A folded list moves as its strip, so the ghost sits under the pointer.
              <div className="flex h-full w-11 flex-col items-center gap-2 rounded-xl border border-line-strong bg-surface pt-2 shadow-[var(--shadow-lift)]">
                <span className="grid size-6 place-items-center">
                  <StatusIcon look={statusLook(listCol)} />
                </span>
                <span className="text-[12px] tabular-nums text-fg-3">{(lists[listCol.id] ?? NONE).length}</span>
                <span className="text-[13px] font-semibold text-fg [writing-mode:vertical-rl]">{listCol.name}</span>
              </div>
            ) : listCol ? (
              <div className="flex h-10 w-[260px] items-center gap-2 rounded-xl border border-line-strong bg-surface px-3 shadow-[var(--shadow-lift)]">
                <StatusIcon look={statusLook(listCol)} />
                <span className="truncate text-[13px] font-semibold text-fg">{listCol.name}</span>
                <span className="text-[12px] tabular-nums text-fg-3">{(lists[listCol.id] ?? NONE).length}</span>
              </div>
            ) : null}
          </DragOverlay>
        </DndContext>
        <Cursors boardId={boardId} root={boardRef} cards={cards} columns={snap.columns} />
      </div>

      <AnimatePresence initial={false}>
        {cardKey && !modal ? (
          <Pane key="detail">
            <Detail key={cardKey} cardKey={cardKey} snap={snap} onClose={() => open(null)} onOpen={open} onChanged={refetch} />
          </Pane>
        ) : side === 'activity' ? (
          <Pane key="activity" narrow>
            <ActivityPane projectKey={projectKey} boardId={boardId} onClose={() => setSide(null)} onOpen={open} />
          </Pane>
        ) : side ? (
          <Pane key={side} narrow>
            <StatePane boardId={boardId} state={side} onClose={() => setSide(null)} onOpen={open} onChanged={refetch} />
          </Pane>
        ) : null}
      </AnimatePresence>

      {modal && (
        <CardModal cardKey={cardKey} onClose={() => open(null)}>
          {(key) => <Detail key={key} cardKey={key} snap={snap} onClose={() => open(null)} onOpen={open} onChanged={refetch} />}
        </CardModal>
      )}

      <ColumnDialog
        column={renameCol}
        open={!!renameCol || addCol}
        onClose={() => {
          setRenameCol(null)
          setAddCol(false)
        }}
        onSubmit={async (name, status) => {
          if (renameCol) await api.patch(`/columns/${renameCol.id}`, { name, status })
          else await api.post(`/boards/${boardId}/columns`, { name, status })
          await refetch()
        }}
      />
      <BoardRenameDialog
        open={renameBoard}
        name={snap.board.name}
        onClose={() => setRenameBoard(false)}
        onSubmit={async (name) => {
          await api.patch(`/boards/${boardId}`, { name })
          await Promise.all([refetch(), reloadProjects()])
        }}
      />
      {confirmNode}
    </div>
  )
}

function Pane({ children, narrow }: { children: React.ReactNode; narrow?: boolean }) {
  return (
    <motion.aside
      initial={{ opacity: 0, x: 16 }}
      animate={{ opacity: 1, x: 0 }}
      exit={{ opacity: 0, x: 16 }}
      transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
      className={['flex min-h-0 shrink-0 flex-col border-l border-line bg-surface', narrow ? 'w-[380px]' : 'w-[min(640px,52vw)]'].join(' ')}
    >
      {children}
    </motion.aside>
  )
}

/** Where N and "New card" put the composer: the To do column, skipping a Backlog on its left. */
function firstTodo(cols: ColumnT[]): number | null {
  const plain = cols.find((c) => statusOf(c.category, c.status) === 'todo') ?? cols.find((c) => c.category === 'todo') ?? cols[0]
  return plain?.id ?? null
}

const editable = (el: EventTarget | null) => el instanceof HTMLElement && !!el.closest('input, textarea, select, [contenteditable]')

/**
 * The card centred over the board. The dialog stays mounted while one card replaces another
 * (parent, sub-task, a linked card), and keeps the last card during the closing animation.
 */
function CardModal({ cardKey, onClose, children }: { cardKey: string | null; onClose: () => void; children: (key: string) => React.ReactNode }) {
  const last = useRef(cardKey)
  if (cardKey) last.current = cardKey
  const shown = cardKey ?? last.current
  const content = useRef<HTMLDivElement>(null)
  return (
    <DialogPrimitive.Root open={!!cardKey} onOpenChange={(o) => !o && onClose()}>
      <AnimatePresence>
        {cardKey && shown && (
          <DialogPrimitive.Portal forceMount>
            <DialogPrimitive.Overlay asChild forceMount>
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.18 }}
                className="fixed inset-0 z-50 bg-black/40 backdrop-blur-[2px]"
              />
            </DialogPrimitive.Overlay>
            <DialogPrimitive.Content
              asChild
              forceMount
              aria-describedby={undefined}
              // Focus the dialog itself, so the first button's tooltip does not pop up on open.
              onOpenAutoFocus={(e) => {
                e.preventDefault()
                content.current?.focus()
              }}
              // Back to the card on the board, which may be another one than the dialog opened with.
              onCloseAutoFocus={(e) => {
                const el = document.querySelector<HTMLElement>(`[data-key="${CSS.escape(last.current ?? '')}"]`)
                if (el) {
                  e.preventDefault()
                  el.focus()
                }
              }}
              // Esc in a field ends the edit there (the field reverts or saves); the next Esc closes.
              onEscapeKeyDown={(e) => {
                if (editable(e.target)) e.preventDefault()
              }}
            >
              <motion.div
                ref={content}
                // The box takes focus on open; the global focus ring would frame the whole dialog.
                style={{ outline: 'none' }}
                initial={{ opacity: 0, scale: 0.98, x: '-50%', y: '-48%' }}
                animate={{ opacity: 1, scale: 1, x: '-50%', y: '-50%' }}
                exit={{ opacity: 0, scale: 0.98, x: '-50%', y: '-49%' }}
                transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
                className="fixed top-1/2 left-1/2 z-50 flex h-[min(88vh,960px)] w-[min(880px,calc(100vw-2rem))] flex-col overflow-hidden rounded-2xl border border-line-strong bg-surface shadow-[0_24px_64px_-16px_rgb(0_0_0/0.45)] outline-none"
              >
                <DialogPrimitive.Title className="sr-only">{shown}</DialogPrimitive.Title>
                {children(shown)}
              </motion.div>
            </DialogPrimitive.Content>
          </DialogPrimitive.Portal>
        )}
      </AnimatePresence>
    </DialogPrimitive.Root>
  )
}

function placeCard(s: BoardSnapshot, key: string, col: ColumnT, position: number): BoardSnapshot {
  const card = s.cards.find((c) => c.key === key)
  if (!card) return s
  const moved: Card = { ...card, columnId: col.id, category: col.category, status: col.status }
  const rest = s.cards.filter((c) => c.key !== key)
  const target = rest.filter((c) => c.columnId === col.id)
  target.splice(Math.min(position, target.length), 0, moved)
  const others = rest.filter((c) => c.columnId !== col.id)
  // Cards whose position stays keep their object, so they do not render again.
  const placed = target.map((c, i) => (c.position === i ? c : { ...c, position: i }))
  return { ...s, cards: [...others, ...placed].sort((a, b) => a.columnId - b.columnId || a.position - b.position) }
}

function BoardSkeleton() {
  return (
    <div className="flex flex-1 flex-col">
      <div className="h-12 border-b border-line" />
      <div className="flex gap-3 px-4 pt-3">
        {[0, 1, 2].map((i) => (
          <div key={i} className="w-[300px] space-y-1.5">
            <div className="skeleton mb-3 h-4 w-28 rounded" />
            {[0, 1, 2].slice(0, 3 - i).map((j) => (
              <div key={j} className="skeleton h-20 rounded-[10px]" />
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}

function ColumnDialog({ column, open, onClose, onSubmit }: { column: ColumnT | null; open: boolean; onClose: () => void; onSubmit: (name: string, status: ColumnStatus) => Promise<void> }) {
  const t = useT()
  const [name, setName] = useState('')
  const [status, setStatus] = useState<ColumnStatus>('doing')
  useEffect(() => {
    if (!open) return
    setName(column?.name ?? '')
    setStatus(column ? statusOf(column.category, column.status) : 'doing')
  }, [open, column])
  return (
    <FormDialog open={open} title={column ? t('board.renameColumn') : t('board.addColumn')} submit={column ? t('common.save') : t('common.create')} onClose={onClose} onSubmit={() => onSubmit(name.trim(), status)}>
      <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder={t('board.columnName')} className={fieldClass} />
      <div role="radiogroup" aria-label={t('status.label')} className="grid grid-cols-2 gap-1">
        {STATUS_IDS.map((s) => (
          <button
            type="button"
            role="radio"
            aria-checked={status === s}
            key={s}
            onClick={() => setStatus(s)}
            className={[
              'flex h-8 items-center gap-2 rounded-lg border px-2.5 text-left text-[12.5px] font-medium transition-colors',
              status === s ? 'border-line-strong bg-surface-2 text-fg' : 'border-line text-fg-3 hover:text-fg',
            ].join(' ')}
          >
            <StatusIcon look={statusLook({ category: STATUSES[s].category, status: s })} />
            {t(`status.${s}`)}
          </button>
        ))}
      </div>
    </FormDialog>
  )
}

function BoardRenameDialog({ open, name, onClose, onSubmit }: { open: boolean; name: string; onClose: () => void; onSubmit: (name: string) => Promise<void> }) {
  const t = useT()
  const [value, setValue] = useState(name)
  useEffect(() => {
    if (open) setValue(name)
  }, [open, name])
  return (
    <FormDialog open={open} title={t('board.rename')} submit={t('common.save')} onClose={onClose} onSubmit={() => onSubmit(value.trim())}>
      <input autoFocus value={value} onChange={(e) => setValue(e.target.value)} placeholder={t('board.name')} className={fieldClass} />
    </FormDialog>
  )
}
