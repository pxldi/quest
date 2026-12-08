import { EventEmitter } from 'node:events'
import type pg from 'pg'
import type { EventPayload, EventsPage, Notification, NotificationsPage, SchnipselEvent } from '../shared/api.ts'
import { toPerson, type Auth, type UserRow } from './auth.ts'
import type { Db } from './db.ts'

/** An event plus the internal project id, which the live socket uses to check membership. */
export interface Published {
  projectId: number
  event: SchnipselEvent
}

/** In-process fan-out of committed events. One server process serves every client. */
export class Bus extends EventEmitter<{ event: [Published]; notification: [{ userId: number; notification: Notification }] }> {}

export interface EventTarget {
  projectId: number
  projectKey: string
  boardId?: number | null
  cardKey?: string | null
}

/**
 * Records an event inside the caller's transaction and publishes it once the transaction commits.
 * The advisory lock is held until commit, so event ids become visible in increasing order.
 */
export async function emit(
  tx: pg.PoolClient,
  after: (cb: () => void) => void,
  bus: Bus,
  auth: Auth,
  target: EventTarget,
  payload: EventPayload,
): Promise<SchnipselEvent> {
  await tx.query('select pg_advisory_xact_lock(7243002)')
  const { type, ...data } = payload
  const { rows } = await tx.query<{ id: number; at: Date }>(
    'insert into events (actor_id, via, project_id, board_id, card_key, type, data) values ($1, $2, $3, $4, $5, $6, $7) returning id, at',
    [auth.user.id, auth.via, target.projectId, target.boardId ?? null, target.cardKey ?? null, type, data],
  )
  const event = {
    id: rows[0].id,
    at: rows[0].at.toISOString(),
    actor: toPerson(auth.user),
    via: auth.via,
    projectKey: target.projectKey,
    boardId: target.boardId ?? null,
    cardKey: target.cardKey ?? null,
    ...payload,
  } as SchnipselEvent
  // Followers of the card hear about it, except about what they did themselves in the browser.
  if (target.cardKey) {
    const number = Number(target.cardKey.split('-')[1])
    const { rows: notes } = await tx.query<{ id: number; user_id: number; created_at: Date }>(
      `insert into notifications (user_id, event_id)
       select f.user_id, $1 from card_followers f
         join cards c on c.id = f.card_id
         join project_members m on m.project_id = c.project_id and m.user_id = f.user_id
        where c.project_id = $2 and c.number = $3 and not (f.user_id = $4 and $5::text is null)
       returning id, user_id, created_at`,
      [event.id, target.projectId, number, auth.user.id, auth.via],
    )
    for (const n of notes) {
      after(() => bus.emit('notification', { userId: n.user_id, notification: { id: n.id, event, read: false, createdAt: n.created_at.toISOString() } }))
    }
  }
  after(() => bus.emit('event', { projectId: target.projectId, event }))
  return event
}

interface EventRow extends UserRow {
  event_id: number
  at: Date
  via: string | null
  project_id: number
  project_key: string
  board_id: number | null
  card_key: string | null
  type: string
  data: Record<string, unknown>
}

function toEvent(r: EventRow): Published {
  return {
    projectId: r.project_id,
    event: {
      id: r.event_id,
      at: r.at.toISOString(),
      actor: toPerson(r),
      via: r.via,
      projectKey: r.project_key,
      boardId: r.board_id,
      cardKey: r.card_key,
      type: r.type,
      ...r.data,
    } as SchnipselEvent,
  }
}

export async function lastEventId(db: Db | pg.PoolClient): Promise<number> {
  const { rows } = await db.query<{ id: number | null }>('select max(id) as id from events')
  return rows[0].id ?? 0
}

export async function listEvents(
  db: Db,
  userId: number,
  opts: { since: number; project?: string; card?: string; limit: number },
): Promise<EventsPage> {
  const params: unknown[] = [userId, opts.since, opts.limit + 1]
  let filter = ''
  if (opts.project) {
    params.push(opts.project)
    filter += ` and p.key = $${params.length}`
  }
  if (opts.card) {
    params.push(opts.card)
    filter += ` and e.card_key = $${params.length}`
  }
  const { rows } = await db.query<EventRow>(
    `select e.id as event_id, e.at, e.via, e.project_id, p.key as project_key, e.board_id, e.card_key, e.type, e.data, u.*
       from events e
       join projects p on p.id = e.project_id
       join users u on u.id = e.actor_id
      where e.id > $2
        and e.project_id in (select project_id from project_members where user_id = $1)
        ${filter}
      order by e.id
      limit $3`,
    params,
  )
  const more = rows.length > opts.limit
  const events = rows.slice(0, opts.limit).map((r) => toEvent(r).event)
  return { events, lastEventId: events.at(-1)?.id ?? opts.since, more }
}

export async function listNotifications(db: Db, userId: number, opts: { unread: boolean; limit: number }): Promise<NotificationsPage> {
  const { rows } = await db.query<EventRow & { notification_id: number; read_at: Date | null; notified_at: Date }>(
    `select n.id as notification_id, n.read_at, n.created_at as notified_at,
            e.id as event_id, e.at, e.via, e.project_id, p.key as project_key, e.board_id, e.card_key, e.type, e.data, u.*
       from notifications n
       join events e on e.id = n.event_id
       join projects p on p.id = e.project_id
       join users u on u.id = e.actor_id
      where n.user_id = $1 ${opts.unread ? 'and n.read_at is null' : ''}
        and e.project_id in (select project_id from project_members where user_id = $1)
      order by n.id desc
      limit $2`,
    [userId, opts.limit],
  )
  return {
    notifications: rows.map((r) => ({ id: r.notification_id, event: toEvent(r).event, read: r.read_at !== null, createdAt: r.notified_at.toISOString() })),
    unread: await unreadCount(db, userId),
  }
}

/** Unread notifications from projects the user is still a member of. */
export async function unreadCount(db: Db, userId: number): Promise<number> {
  const { rows } = await db.query<{ n: number }>(
    `select count(*) as n from notifications n join events e on e.id = n.event_id
      where n.user_id = $1 and n.read_at is null
        and e.project_id in (select project_id from project_members where user_id = $1)`,
    [userId],
  )
  return rows[0].n
}
