// The other people's pointers on the board, and a ghost of what they drag.
//
// A position travels anchored to what the pointer is over: a card (key and fractions of its box)
// or a column (fraction of its width, pixels down its scrolling well). Columns scroll on their own,
// widths follow the window, and folding and filters differ per browser, so plain board pixels would
// land somewhere else on another screen.
//
// Nothing here goes through the board's React state. Positions arrive into refs and a frame loop
// moves the pointers by style; React renders this layer only when someone appears, leaves, or
// starts or stops a drag.
import { memo, useEffect, useRef, useState, type RefObject } from 'react'
import type { Card, Column, CursorAt, CursorDrag, CursorMessage } from '../../../shared/api.ts'
import { hue, StatusIcon, statusLook } from '@/components/bits'
import { send, setBoard, subscribe } from '@/lib/live'
import { CardView } from './Card'

/** How often the pointer is sent at most. */
const TICK_MS = 50
/** A still pointer is sent again this often, so the others know it is still there. */
const KEEPALIVE_MS = 1500
/** After this long without moving, the pointer is taken off the others' screens. */
const IDLE_MS = 60_000
/** A pointer not heard from for this long is hidden. */
const STALE_MS = 5000
/** Positions play this far behind the sender, so there is a next one to move towards. */
const DELAY_MS = 100
/** The column header above the well, for a folded list that has no well. */
const HEADER_PX = 36

// --- sending ---------------------------------------------------------------------------------

let drag: CursorDrag | null = null
let flush: ((ended: boolean) => void) | null = null

/** BoardView reports a drag here; the next frame to the others carries it. */
export function setCursorDrag(d: CursorDrag | null): void {
  const ended = drag !== null && d === null
  drag = d
  flush?.(ended)
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
const round = (v: number, digits: number) => Math.round(v * 10 ** digits) / 10 ** digits

/**
 * An element's box without the translations on it and its ancestors up to `root`. During a list
 * drag dnd-kit shifts the lists on the sender's screen only; the others still see them in place.
 */
function settled(el: HTMLElement, root: HTMLElement): DOMRect {
  const r = el.getBoundingClientRect()
  let dx = 0
  let dy = 0
  for (let n: HTMLElement | null = el; n && n !== root; n = n.parentElement) {
    const t = getComputedStyle(n).transform
    if (t && t !== 'none') {
      const m = new DOMMatrixReadOnly(t)
      dx += m.m41
      dy += m.m42
    }
  }
  return new DOMRect(r.left - dx, r.top - dy, r.width, r.height)
}

/** What the pointer at (x, y) is over, or null when it is off the board. */
function anchor(x: number, y: number, root: HTMLElement): CursorAt | null {
  const r = root.getBoundingClientRect()
  if (x < r.left || x > r.right || y < r.top || y > r.bottom) return null
  // The column under the pointer, or the nearest one when it is in a gap.
  let best: { el: HTMLElement; rect: DOMRect; d: number } | null = null
  for (const el of root.querySelectorAll<HTMLElement>('[data-col]')) {
    const rect = drag ? settled(el, root) : el.getBoundingClientRect()
    const d = x < rect.left ? rect.left - x : x > rect.right ? x - rect.right : 0
    if (!best || d < best.d) best = { el, rect, d }
  }
  if (!best || best.d > 40) return null
  const { el, rect } = best
  const well = el.querySelector<HTMLElement>('[data-well]')
  // While dragging, the sender's lists make room for the card and differ from everyone else's,
  // so the pointer goes by column only.
  if (well && !drag) {
    const w = well.getBoundingClientRect()
    if (y >= w.top && y <= w.bottom) {
      for (const card of well.querySelectorAll<HTMLElement>('[data-key]')) {
        const c = card.getBoundingClientRect()
        if (x >= c.left && x <= c.right && y >= c.top && y <= c.bottom && c.width && c.height) {
          return { card: card.dataset.key!, x: round((x - c.left) / c.width, 3), y: round((y - c.top) / c.height, 3) }
        }
      }
    }
  }
  const top = well ? (drag ? settled(well, root) : well.getBoundingClientRect()).top - well.scrollTop : rect.top + HEADER_PX
  return { col: Number(el.dataset.col), x: round(clamp((x - rect.left) / rect.width, -1, 2), 3), y: Math.round(y - top) }
}

/** Sends this tab's pointer on the board about 20 times a second while it moves. */
export function useCursorSender(boardId: number, root: RefObject<HTMLElement | null>) {
  useEffect(() => {
    setBoard(boardId)
    let px: number | null = null
    let py = 0
    // Whether the pointer is on the board itself, not on a dialog or menu above it.
    let over = false
    let moved = 0
    let lastSent = 0
    let last = ''
    let shown = false

    const tick = (force = false) => {
      const now = performance.now()
      const idle = now - moved > IDLE_MS && !drag
      // While dragging, the pointer is over dnd-kit's overlay, which is outside the board element.
      const off = px === null || idle || document.hidden || !root.current || (!over && !drag)
      const at = off ? null : anchor(px!, py, root.current!)
      if (!at && !shown) return
      const msg = JSON.stringify([at, drag])
      if (!force && msg === last && now - lastSent < KEEPALIVE_MS) return
      last = msg
      lastSent = now
      shown = at !== null
      send({ t: 'cursor', at, drag: at ? drag : null, ts: Math.round(now) })
    }
    const onMove = (e: PointerEvent) => {
      px = e.clientX
      py = e.clientY
      over = !!root.current && e.target instanceof Node && root.current.contains(e.target)
      moved = performance.now()
    }
    const onOut = (e: PointerEvent) => {
      // relatedTarget is null when the pointer leaves the window.
      if (e.relatedTarget) return
      px = null
      tick(true)
    }
    const onVisible = () => tick(true)
    const timer = setInterval(tick, TICK_MS)
    flush = (ended) => {
      // The last move went to dnd-kit's overlay, outside the board; the drop was on the board.
      if (ended) over = true
      tick(true)
    }
    window.addEventListener('pointermove', onMove, { capture: true, passive: true })
    window.addEventListener('pointerdown', onMove, { capture: true, passive: true })
    document.addEventListener('pointerout', onOut)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      clearInterval(timer)
      flush = null
      drag = null
      window.removeEventListener('pointermove', onMove, { capture: true })
      window.removeEventListener('pointerdown', onMove, { capture: true })
      document.removeEventListener('pointerout', onOut)
      document.removeEventListener('visibilitychange', onVisible)
      if (shown) send({ t: 'cursor', at: null, drag: null, ts: Math.round(performance.now()) })
      setBoard(null)
    }
  }, [boardId, root])
}

// --- showing ---------------------------------------------------------------------------------

interface Sample {
  ts: number
  at: CursorAt
}

interface Track {
  samples: Sample[]
  /** Local time minus the sender's clock, as low as it was seen: the fastest frame's delay. */
  offset: number
  heard: number
  el: HTMLDivElement | null
}

interface Peer {
  sid: number
  name: string
  username: string
  drag: CursorDrag | null
}

/** Where an anchor is on this screen, in client pixels, or null when it is not shown here. */
function resolve(at: CursorAt, root: HTMLElement): { x: number; y: number } | null {
  if ('card' in at) {
    const el = root.querySelector<HTMLElement>(`[data-key="${CSS.escape(at.card)}"]`)
    if (!el) return null
    const r = el.getBoundingClientRect()
    if (!r.width) return null
    return { x: r.left + at.x * r.width, y: r.top + at.y * r.height }
  }
  const el = root.querySelector<HTMLElement>(`[data-col="${at.col}"]`)
  if (!el) return null
  const r = el.getBoundingClientRect()
  const well = el.querySelector<HTMLElement>('[data-well]')
  const top = well ? well.getBoundingClientRect().top - well.scrollTop : r.top + HEADER_PX
  return { x: r.left + at.x * r.width, y: clamp(top + at.y, r.top, r.bottom) }
}

const sameDrag = (a: CursorDrag | null, b: CursorDrag | null) =>
  a === b || (!!a && !!b && ('card' in a ? 'card' in b && a.card === b.card : 'col' in b && a.col === b.col))

/**
 * The layer with the others' pointers. It sits over the board area (its parent is `relative`)
 * and takes no pointer events.
 */
export const Cursors = memo(function Cursors({
  boardId,
  root,
  cards,
  columns,
}: {
  boardId: number
  root: RefObject<HTMLElement | null>
  cards: Record<string, Card>
  columns: Column[]
}) {
  const [peers, setPeers] = useState<Peer[]>([])
  const tracks = useRef(new Map<number, Track>())
  const layer = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const map = tracks.current
    let frame = 0
    const drop = (sid: number) => {
      map.delete(sid)
      setPeers((ps) => ps.filter((p) => p.sid !== sid))
    }

    const draw = () => {
      frame = 0
      const now = performance.now()
      const host = layer.current
      const board = root.current
      if (!host || !board) return
      const origin = host.getBoundingClientRect()
      for (const [sid, t] of map) {
        if (now - t.heard > STALE_MS) {
          drop(sid)
          continue
        }
        if (!t.el) continue
        // Play the sender's track DELAY_MS late, between the two samples around that time.
        const play = now - t.offset - DELAY_MS
        while (t.samples.length > 2 && t.samples[1].ts <= play) t.samples.shift()
        const [a, b] = t.samples
        let p = resolve(a.at, board)
        if (b && p && play > a.ts) {
          const q = resolve(b.at, board)
          const f = clamp((play - a.ts) / (b.ts - a.ts || 1), 0, 1)
          if (q) p = { x: p.x + (q.x - p.x) * f, y: p.y + (q.y - p.y) * f }
        } else if (!p && b) p = resolve(b.at, board)
        if (!p) {
          t.el.style.opacity = '0'
          continue
        }
        t.el.style.opacity = '1'
        t.el.style.transform = `translate3d(${p.x - origin.left}px, ${p.y - origin.top}px, 0)`
      }
      if (map.size) frame = requestAnimationFrame(draw)
    }
    const wake = () => {
      if (!frame) frame = requestAnimationFrame(draw)
    }

    const off = subscribe({
      cursor: (m: CursorMessage) => {
        if (m.boardId !== boardId) return
        if (m.at === null) return drop(m.sid)
        const now = performance.now()
        let t = map.get(m.sid)
        // A smaller timestamp means the sender reloaded: its clock started again.
        if (t && t.samples.length && m.ts < t.samples[t.samples.length - 1].ts) t = undefined
        const est = now - m.ts
        if (!t) {
          t = { samples: [], offset: est, heard: now, el: map.get(m.sid)?.el ?? null }
          map.set(m.sid, t)
        }
        // Follow a faster path at once and a slower one gradually, so one late frame does not
        // hold every pointer back.
        t.offset = est < t.offset ? est : t.offset + (est - t.offset) * 0.02
        t.heard = now
        t.samples.push({ ts: m.ts, at: m.at })
        // The frame loop trims as it plays, but it pauses in a background tab.
        if (t.samples.length > 40) t.samples.splice(0, t.samples.length - 40)
        setPeers((ps) => {
          const i = ps.findIndex((p) => p.sid === m.sid)
          if (i >= 0 && sameDrag(ps[i].drag, m.drag)) return ps
          const peer: Peer = { sid: m.sid, name: m.person.name || m.person.username, username: m.person.username, drag: m.drag }
          return i >= 0 ? ps.map((p, j) => (j === i ? peer : p)) : [...ps, peer]
        })
        wake()
      },
      // Pointers went with the socket; the others send theirs again after the reconnect.
      status: (online) => {
        if (online) return
        map.clear()
        setPeers([])
      },
    })
    return () => {
      off()
      if (frame) cancelAnimationFrame(frame)
      map.clear()
      setPeers([])
    }
  }, [boardId, root])

  return (
    <div ref={layer} aria-hidden className="pointer-events-none absolute inset-0 z-20 overflow-hidden">
      {peers.map((p) => (
        <div
          key={p.sid}
          ref={(el) => {
            const t = tracks.current.get(p.sid)
            if (t) t.el = el
          }}
          className="absolute top-0 left-0 opacity-0 transition-opacity duration-150 will-change-transform"
        >
          {p.drag && <Ghost drag={p.drag} cards={cards} columns={columns} root={root} />}
          <Pointer name={p.name} h={hue(p.username)} />
        </div>
      ))}
    </div>
  )
})

function Pointer({ name, h }: { name: string; h: number }) {
  const color = `oklch(0.64 0.15 ${h})`
  return (
    <div className="relative">
      <svg width="16" height="18" viewBox="0 0 16 18" className="drop-shadow-[0_1px_1.5px_rgb(0_0_0/0.25)]">
        <path d="M1.5 1.5 L1.5 14.5 L5.2 11.1 L7.8 16.6 L10.3 15.4 L7.7 10 L12.8 9.6 Z" fill={color} stroke="white" strokeWidth="1.4" strokeLinejoin="round" />
      </svg>
      <span
        className="absolute top-[15px] left-[11px] rounded-full px-1.5 py-px text-[11px] leading-[16px] font-medium whitespace-nowrap text-white shadow-sm"
        style={{ background: color }}
      >
        {name}
      </span>
    </div>
  )
}

/** A see-through copy of what the other person drags, held where they hold it. */
function Ghost({ drag, cards, columns, root }: { drag: CursorDrag; cards: Record<string, Card>; columns: Column[]; root: RefObject<HTMLElement | null> }) {
  if ('card' in drag) {
    const card = cards[drag.card]
    if (!card) return null
    const width = root.current?.querySelector<HTMLElement>(`[data-key="${CSS.escape(drag.card)}"]`)?.offsetWidth || 284
    return (
      <div className="absolute opacity-55" style={{ width, left: -drag.dx, top: -drag.dy }}>
        <CardView card={card} lifted />
      </div>
    )
  }
  return <ListGhost drag={drag} columns={columns} cards={cards} />
}

/** A list moves as its header, as on the sender's screen. */
function ListGhost({ drag, columns, cards }: { drag: Extract<CursorDrag, { col: number }>; columns: Column[]; cards: Record<string, Card> }) {
  const col = columns.find((c) => c.id === drag.col)
  if (!col) return null
  let count = 0
  for (const k in cards) if (cards[k].columnId === col.id) count++
  return (
    <div
      className="absolute flex h-10 w-[260px] items-center gap-2 rounded-xl border border-line-strong bg-surface px-3 opacity-55 shadow-[var(--shadow-lift)]"
      style={{ left: -drag.dx, top: -drag.dy }}
    >
      <StatusIcon look={statusLook(col)} />
      <span className="truncate text-[13px] font-semibold text-fg">{col.name}</span>
      <span className="text-[12px] tabular-nums text-fg-3">{count}</span>
    </div>
  )
}
