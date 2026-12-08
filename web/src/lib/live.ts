// One WebSocket to /api/v1/live for the whole app. Views subscribe to events; after a reconnect
// they get `resync`, because the server replays events but not what a view derived from them.
import type { LiveMessage, Notification, SchnipselEvent } from '../../../shared/api.ts'

type Listener = {
  event?: (e: SchnipselEvent) => void
  notification?: (n: Notification) => void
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
