// WebSocket /api/v1/live: hello, then replay after ?since=, then every new event, filtered to the
// caller's projects. A browser on a board also sends its pointer, which goes to the others on that
// board and nowhere else.
import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocketServer, type WebSocket } from 'ws'
import type { CursorAt, CursorDrag, CursorMessage, LiveClientMessage, LiveMessage, Me, Notification, SchnipselEvent } from '../shared/api.ts'
import { authenticate, credentialValid, toPerson, type Credential } from './auth.ts'
import { lastEventId, listEvents, type Published } from './events.ts'
import type { Deps } from './routes.ts'
import { originAllowed } from './config.ts'
import { CARD_KEY_RE } from './repo.ts'

/** Close code for a socket whose session, token or app connection ended. The client logs in again. */
export const CLOSE_UNAUTHORIZED = 4401

/** A socket that joined a board. */
interface Viewer {
  sid: number
  userId: number
  projects: Set<number>
  ws: WebSocket
}

/** Past this many unsent bytes a viewer skips cursor frames until its socket drains. */
const BACKLOG = 64 * 1024

export function liveServer(deps: Deps) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4096 })
  // One replica, so presence lives in memory. Board id -> its viewers, and each board's project.
  const boards = new Map<number, { projectId: number; viewers: Set<Viewer> }>()
  let nextSid = 1

  /** Sends a cursor to everyone else on the board who is still a member of its project. */
  function relay(boardId: number, from: Viewer, m: CursorMessage) {
    const b = boards.get(boardId)
    if (!b || !from.projects.has(b.projectId)) return
    const data = JSON.stringify(m)
    for (const v of b.viewers) {
      if (v === from || v.userId === from.userId) continue
      if (!v.projects.has(b.projectId)) continue
      if (v.ws.readyState !== v.ws.OPEN || v.ws.bufferedAmount > BACKLOG) continue
      v.ws.send(data)
    }
  }

  /** `adopted` runs right before ws takes the socket over, to remove the caller's own listeners. */
  async function upgrade(req: IncomingMessage, socket: Duplex, head: Buffer, url: URL, adopted: () => void = () => {}): Promise<void> {
    const reject = (status: number, text: string) => {
      socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
    }
    const auth = await authenticate(deps.db, deps.config, req).catch(() => null)
    if (!auth) return reject(401, 'Unauthorized')
    // A cookie rides along on cross-site WebSocket requests, so the browser must come from here.
    if (auth.kind === 'session' && !originAllowed(deps.config, req.headers.origin)) return reject(403, 'Forbidden')
    const sinceParam = url.searchParams.get('since')
    const since = sinceParam === null ? null : Number(sinceParam)
    if (since !== null && (!Number.isInteger(since) || since < 0)) return reject(400, 'Bad Request')

    if (socket.destroyed) return
    adopted()
    wss.handleUpgrade(req, socket, head, (ws) => {
      void serve(ws, auth.user.id, { ...toPerson(auth.user), via: auth.via }, since, auth.credential)
    })
  }

  async function serve(ws: WebSocket, userId: number, me: Me, since: number | null, credential: Credential | undefined) {
    const projects = new Set<number>()
    let ready = false
    let sent = since ?? 0
    const buffered: Published[] = []

    const send = (m: LiveMessage) => {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(m))
    }
    const deliver = (p: Published) => {
      const e: SchnipselEvent = p.event
      if (e.type === 'member.added' && e.person.id === userId) projects.add(p.projectId)
      if (e.type === 'project.created' && e.actor.id === userId) projects.add(p.projectId)
      if (!projects.has(p.projectId)) return
      if (e.type === 'member.removed' && e.person.id === userId) {
        // Hide the pointer from the others while this socket can still relay into the project.
        if (board !== null && boards.get(board)?.projectId === p.projectId) hide()
        projects.delete(p.projectId)
      }
      if (e.id <= sent) return
      sent = e.id
      send({ t: 'event', event: e })
    }
    const onEvent = (p: Published) => (ready ? deliver(p) : buffered.push(p))
    // Notifications are not replayed: a client that reconnects reads GET /notifications.
    const onNotification = (n: { userId: number; notification: Notification }) => {
      if (n.userId === userId && ready) send({ t: 'notification', notification: n.notification })
    }

    // Subscribe before reading the cursor, so nothing committed in between is lost.
    deps.bus.on('event', onEvent)
    deps.bus.on('notification', onNotification)
    let alive = true
    const ping = setInterval(() => {
      if (!alive) return ws.terminate()
      alive = false
      ws.ping()
      // The upgrade checked the credential once. A logout, a revoked token or a disconnected app
      // must end the stream too, so every tick asks again.
      if (credential) {
        credentialValid(deps.db, credential).then(
          (ok) => !ok && ws.close(CLOSE_UNAUTHORIZED, 'credential ended'),
          (err) => console.error('live: credential check failed', err),
        )
      }
    }, deps.config.liveCheckMs)
    ws.on('pong', () => (alive = true))
    // ws reports a protocol violation or a frame over maxPayload as an 'error' event and closes
    // the socket itself. Without a listener that event is an uncaught exception.
    ws.on('error', () => {})
    // --- cursors ---------------------------------------------------------------------------
    const viewer: Viewer = { sid: nextSid++, userId, projects, ws }
    const person = { id: me.id, username: me.username, name: me.name, avatarUrl: me.avatarUrl }
    let board: number | null = null
    let joinSeq = 0
    let shown = false
    const rate = deps.config.cursorRate
    let tokens = rate.burst
    let refilled = Date.now()

    const hide = () => {
      if (board === null || !shown) return
      shown = false
      relay(board, viewer, { t: 'cursor', boardId: board, sid: viewer.sid, person, at: null, drag: null, ts: 0 })
    }
    const leave = () => {
      if (board === null) return
      hide()
      const b = boards.get(board)
      b?.viewers.delete(viewer)
      if (b && !b.viewers.size) boards.delete(board)
      board = null
    }
    async function join(boardId: number | null) {
      const seq = ++joinSeq
      leave()
      if (boardId === null) return
      const { rows } = await deps.db.query<{ project_id: number }>('select project_id from boards where id = $1', [boardId])
      // A later join or the close won the race; a board in a project the caller is not in is ignored.
      if (seq !== joinSeq || ws.readyState !== ws.OPEN || !rows[0] || !projects.has(rows[0].project_id)) return
      const b = boards.get(boardId) ?? { projectId: rows[0].project_id, viewers: new Set<Viewer>() }
      boards.set(boardId, b)
      b.viewers.add(viewer)
      board = boardId
    }
    function cursor(m: Extract<LiveClientMessage, { t: 'cursor' }>) {
      if (board === null) return
      const now = Date.now()
      tokens = Math.min(rate.burst, tokens + ((now - refilled) / 1000) * rate.perSecond)
      refilled = now
      if (tokens < 1) return
      tokens -= 1
      if (m.at === null) return hide()
      shown = true
      relay(board, viewer, { t: 'cursor', boardId: board, sid: viewer.sid, person, at: m.at, drag: m.drag, ts: m.ts })
    }

    ws.on('close', () => {
      clearInterval(ping)
      deps.bus.off('event', onEvent)
      deps.bus.off('notification', onNotification)
      joinSeq++
      leave()
    })
    ws.on('message', (data, isBinary) => {
      const m = isBinary ? null : parseClientMessage(String(data))
      if (!m) return
      if (m.t === 'join') join(m.boardId).catch((err) => console.error('live: join failed', err))
      else cursor(m)
    })

    try {
      const { rows } = await deps.db.query<{ project_id: number }>('select project_id from project_members where user_id = $1', [userId])
      for (const r of rows) projects.add(r.project_id)
      const last = await lastEventId(deps.db)
      send({ t: 'hello', me, lastEventId: last })
      if (since !== null) {
        let cursor = since
        for (;;) {
          const page = await listEvents(deps.db, userId, { since: cursor, limit: 1000 })
          for (const e of page.events) {
            sent = e.id
            send({ t: 'event', event: e })
          }
          cursor = page.lastEventId
          if (!page.more) break
        }
      } else {
        sent = last
      }
      ready = true
      for (const p of buffered.splice(0)) deliver(p)
    } catch (err) {
      console.error('live: setup failed', err)
      ws.close(1011, 'internal error')
    }
  }

  return {
    upgrade,
    /** Who is on which board, for tests. */
    viewers: (boardId: number) => boards.get(boardId)?.viewers.size ?? 0,
    close: () => {
      for (const ws of wss.clients) ws.terminate()
      wss.close()
    },
  }
}

const num = (v: unknown, min: number, max: number): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : null
const id = (v: unknown): number | null => (typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : null)
const cardKey = (v: unknown): string | null => (typeof v === 'string' && CARD_KEY_RE.test(v) ? v : null)

/**
 * Reads a client frame into a fresh object of known fields, so nothing a client adds is relayed.
 * Returns null for anything that is not a valid join or cursor.
 */
export function parseClientMessage(text: string): LiveClientMessage | null {
  let raw: any
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  if (!raw || typeof raw !== 'object') return null
  if (raw.t === 'join') {
    if (raw.boardId === null) return { t: 'join', boardId: null }
    const boardId = id(raw.boardId)
    return boardId === null ? null : { t: 'join', boardId }
  }
  if (raw.t !== 'cursor') return null
  const ts = num(raw.ts, 0, 1e12)
  if (ts === null) return null
  let at: CursorAt | null = null
  if (raw.at !== null) {
    const a = raw.at
    if (!a || typeof a !== 'object' || ('card' in a) === ('col' in a)) return null
    const card = 'card' in a ? cardKey(a.card) : null
    const col = 'col' in a ? id(a.col) : null
    const x = num(a.x, -1, 2)
    const y = card ? num(a.y, -1, 2) : num(a.y, -500, 20_000)
    if (x === null || y === null || (card === null && col === null)) return null
    at = card ? { card, x, y } : { col: col!, x, y }
  }
  let drag: CursorDrag | null = null
  if (raw.drag != null) {
    const d = raw.drag
    if (typeof d !== 'object' || ('card' in d) === ('col' in d)) return null
    const card = 'card' in d ? cardKey(d.card) : null
    const col = 'col' in d ? id(d.col) : null
    const dx = num(d.dx, 0, 2000)
    const dy = num(d.dy, 0, 2000)
    if (dx === null || dy === null || (card === null && col === null)) return null
    drag = card ? { card, dx, dy } : { col: col!, dx, dy }
  }
  return { t: 'cursor', at, drag, ts: Math.round(ts) }
}
