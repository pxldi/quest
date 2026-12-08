// WebSocket /api/v1/live: hello, then replay after ?since=, then every new event, filtered to the
// caller's projects.
import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocketServer, type WebSocket } from 'ws'
import type { LiveMessage, Me, Notification, SchnipselEvent } from '../shared/api.ts'
import { authenticate, credentialValid, toPerson, type Credential } from './auth.ts'
import { lastEventId, listEvents, type Published } from './events.ts'
import type { Deps } from './routes.ts'
import { originAllowed } from './config.ts'

/** Close code for a socket whose session, token or app connection ended. The client logs in again. */
export const CLOSE_UNAUTHORIZED = 4401

export function liveServer(deps: Deps) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4096 })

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
      if (e.type === 'member.removed' && e.person.id === userId) projects.delete(p.projectId)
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
    ws.on('close', () => {
      clearInterval(ping)
      deps.bus.off('event', onEvent)
      deps.bus.off('notification', onNotification)
    })
    ws.on('message', () => {})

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
    close: () => {
      for (const ws of wss.clients) ws.terminate()
      wss.close()
    },
  }
}
