// One WebSocket to /api/v1/live for the whole app. Views subscribe to events; after a reconnect
// they get `resync`, because the server replays events but not what a view derived from them.
import type { CursorMessage, LiveClientMessage, LiveMessage, Notification, SchnipselEvent } from '../../../shared/api.ts'

type Listener = {
  event?: (e: SchnipselEvent) => void
  notification?: (n: Notification) => void
  cursor?: (m: CursorMessage) => void
  resync?: () => void
  status?: (online: boolean) => void
}

const listeners = new Set<Listener>()
let ws: WebSocket | null = null
let lastEventId: number | null = null
let retry = 0
let stopped = false
let online = false
let reconnecting = false
/** The board this tab shows. The server forgets it when the socket closes, so hello sends it again. */
let board: number | null = null

function setOnline(v: boolean) {
  if (online === v) return
  online = v
  listeners.forEach((l) => l.status?.(v))
}

function connect() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws'
  const since = lastEventId === null ? '' : `?since=${lastEventId}`
  const sock = new WebSocket(`${proto}://${location.host}/api/v1/live${since}`)
  ws = sock
  sock.onmessage = (m) => {
    if (sock !== ws) return
    const msg = JSON.parse(String(m.data)) as LiveMessage
    if (msg.t === 'hello') {
      retry = 0
      setOnline(true)
      if (lastEventId === null) lastEventId = msg.lastEventId
      if (board !== null) send({ t: 'join', boardId: board })
      if (reconnecting) {
        reconnecting = false
        listeners.forEach((l) => l.resync?.())
      }
    } else if (msg.t === 'event') {
      // The replay after `since` and the live stream can overlap by an event.
      if (lastEventId !== null && msg.event.id <= lastEventId) return
      lastEventId = msg.event.id
      listeners.forEach((l) => l.event?.(msg.event))
    } else if (msg.t === 'notification') {
      listeners.forEach((l) => l.notification?.(msg.notification))
    } else if (msg.t === 'cursor') {
      listeners.forEach((l) => l.cursor?.(msg))
    }
  }
  sock.onclose = () => {
    if (sock !== ws) return
    setOnline(false)
    if (stopped) return
    reconnecting = true
    const delay = Math.min(15_000, 500 * 2 ** retry++) + Math.random() * 300
    setTimeout(connect, delay)
  }
}
export function startLive(): void {
  stopped = false
  if (!ws) connect()
}

export function stopLive(): void {
  stopped = true
  ws?.close()
  ws = null
}

export function subscribe(l: Listener): () => void {
  listeners.add(l)
  return () => listeners.delete(l)
}

export function isOnline(): boolean {
  return online
}

/** Sends a frame when the socket is open; a frame sent while it is down is dropped. */
export function send(m: LiveClientMessage): void {
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m))
}

/** Tells the server which board this tab shows, or none, so pointers go to the right people. */
export function setBoard(id: number | null): void {
  if (board === id) return
  board = id
  send({ t: 'join', boardId: id })
}
