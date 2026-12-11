// API v1 handlers. Every write runs in one transaction with its event, so the event log and the
// data never disagree.
import type pg from 'pg'
import {
  CATEGORIES,
  LINK_KINDS,
  PRIORITIES,
  STATUS_IDS,
  STATUSES,
  statusOf,
  type Attachment,
  type ColumnStatus,
  type BoardSnapshot,
  type Card,
  type CardField,
  type Category,
  type CardList,
  type Comment,
  type FieldChange,
  type Me,
  type Person,
  type SearchResult,
} from '../shared/api.ts'
import { createToken, listTokens, revokeToken, toPerson, type Auth, type UserRow } from './auth.ts'
import type { Config } from './config.ts'
import { withTx, type Db } from './db.ts'
import { decideAuthorizationRequest, getAuthorizationRequest, listConnections, revokeConnection } from './oauth.ts'
import { emit, lastEventId, listEvents, listNotifications, unreadCount, type Bus } from './events.ts'
import { filePath, imageSize, MAX_UPLOAD, removeFile, sniffImage, storeFile } from './files.ts'
import {
  asObject,
  badRequest,
  conflict,
  forbidden,
  int,
  notFound,
  oneOf,
  pathInt,
  readJson,
  readRaw,
  Router,
  str,
  type Body,
} from './http.ts'
import {
  ACTIVE,
  attachmentsOf,
  checklistsOf,
  IMAGE_TYPES,
  toAttachment,
  type AttachmentRow,
  boardById,
  cardByKey,
  cardDetail,
  cardRows,
  columnById,
  columnsOf,
  insertAt,
  pickColumn,
  isMember,
  KEY_RE,
  labels,
  members,
  people,
  projectByKey,
  projectsWithBoards,
  toBoard,
  toCard,
  toCards,
  toColumn,
  toComment,
  toLink,
  toProject,
  writeOrder,
  type BoardRow,
  type CardRow,
  type ColumnRow,
  type CommentRow,
  type ProjectRow,
  type Q,
} from './repo.ts'

export interface Deps {
  db: Db
  bus: Bus
  config: Config
}

export interface Ctx extends Deps {
  auth: Auth
}

type After = (cb: () => void) => void

const body = async (req: { raw: import('node:http').IncomingMessage; json?: unknown }) => asObject(req.json !== undefined ? req.json : await readJson(req.raw))

/** Card writes on one board run one at a time, so positions never interleave. */
const lockBoard = (tx: Q, boardId: number) => tx.query('select pg_advisory_xact_lock(7243100, $1)', [boardId])

function labelList(b: Body, k: string): string[] | undefined {
  const v = b[k]
  if (v === undefined) return undefined
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw badRequest(`${k} must be an array of strings`)
  const out = [...new Set((v as string[]).map((s) => s.trim()).filter(Boolean))]
  if (out.some((s) => s.length > 50)) throw badRequest('A label is at most 50 characters')
  return out
}

function nullable<T>(b: Body, k: string, read: (b: Body, k: string) => T | undefined): T | null | undefined {
  if (b[k] === null) return null
  return read(b, k)
}

function dueDate(b: Body, k: string): string | undefined {
  const v = str(b, k)
  if (v === undefined) return undefined
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v))) throw badRequest(`${k} must be YYYY-MM-DD`)
  return v
}

async function requireMember(tx: Q, projectId: number, userId: number): Promise<void> {
  const { rowCount } = await tx.query('select 1 from project_members where project_id = $1 and user_id = $2', [projectId, userId])
  if (!rowCount) throw badRequest(`User ${userId} is not a member of this project`)
}

async function columnRef(tx: Q, id: number) {
  const c = (await tx.query<ColumnRow>('select * from columns where id = $1', [id])).rows[0]
  return refOf(c)
}

const refOf = (c: ColumnRow) => ({ id: c.id, name: c.name, category: c.category, status: statusOf(c.category, c.status) })

/**
 * A column's category and status from a body that may carry either or both. status decides the
 * category. category alone keeps the current status if it belongs to that category, so a client
 * that knows only categories cannot turn a Review column into a plain "doing" one by saving it.
 */
function columnState(b: Body, current?: ColumnRow): { category: Category; status: ColumnStatus } | undefined {
  const status = oneOf(b, 'status', STATUS_IDS)
  const category = oneOf(b, 'category', CATEGORIES)
  if (status && category && STATUSES[status].category !== category) throw badRequest(`status ${status} belongs to category ${STATUSES[status].category}, not ${category}`)
  if (status) return { status, category: STATUSES[status].category }
  if (category) return { category, status: statusOf(category, current?.status) }
  return undefined
}

async function reloadCard(tx: Q, id: number): Promise<CardRow> {
  return (await cardRows(tx, 'c.id = $1', [id]))[0]
}

/** The ids of a card's siblings in display order: its column's top-level cards, or its parent's sub-tasks. */
async function siblings(tx: Q, card: { parent_id: number | null; column_id: number }): Promise<number[]> {
  const { rows } = card.parent_id
    ? await tx.query<{ id: number }>('select id from cards where parent_id = $1 and archived_at is null and trashed_at is null order by position, id', [card.parent_id])
    : await tx.query<{ id: number }>(
        'select id from cards where column_id = $1 and parent_id is null and archived_at is null and trashed_at is null order by position, id',
        [card.column_id],
      )
  return rows.map((r) => r.id)
}

/** Takes a card out of its list and closes the gap. */
async function compact(tx: Q, card: { id: number; parent_id: number | null; column_id: number }): Promise<void> {
  await writeOrder(tx, 'cards', (await siblings(tx, card)).filter((id) => id !== card.id))
}

/**
 * The card a comment, attachment or checklist hangs on, if the caller may see it. These objects are
 * addressed by a bare id, so an id from someone else's project must answer exactly like one that
 * does not exist: `missing` is the message for both.
 */
async function cardOf(tx: Q, auth: Auth, cardId: number | undefined, missing: string): Promise<CardRow> {
  const card = cardId === undefined ? undefined : (await cardRows(tx, 'c.id = $1', [cardId]))[0]
  if (!card || !(await isMember(tx, auth.user.id, card.project_id))) throw notFound(missing)
  return card
}

/** A file to attach, with its name and type as the client declared them. */
export interface Upload {
  name: string | null | undefined
  type: string | null | undefined
  bytes: Buffer
}

/**
 * Attaches files to a card, for every way a file comes in: the REST upload, an upload link and the
 * MCP tool. `claim` runs first in the same transaction, so a single-use link is spent only when the
 * files are stored.
 */
export async function addAttachments(
  { db, bus, config }: Deps,
  auth: Auth,
  cardRef: string,
  uploads: Upload[],
  claim?: (tx: Q) => Promise<void>,
): Promise<Attachment[]> {
  const files = uploads.map((u) => {
    if (!u.bytes.length) throw badRequest(uploads.length > 1 && u.name ? `The file ${u.name} is empty` : 'The file is empty')
    const name = (u.name ?? '').trim().slice(0, 255) || 'file'
    let type = String(u.type || 'application/octet-stream').split(';')[0].trim().toLowerCase()
    // The bytes decide whether it is an image, never the declared type alone.
    const sniffed = sniffImage(u.bytes)
    if (IMAGE_TYPES.includes(type) && sniffed !== type) type = sniffed ?? 'application/octet-stream'
    else if (sniffed && !IMAGE_TYPES.includes(type)) type = sniffed
    if (!/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(type)) type = 'application/octet-stream'
    const size = IMAGE_TYPES.includes(type) ? imageSize(u.bytes) : null
    return { name, type, size, bytes: u.bytes, key: '' }
  })
  try {
    for (const f of files) f.key = await storeFile(config.dataDir, f.bytes)
    return await withTx(db, async (tx, after) => {
      await claim?.(tx)
      const card = await cardByKey(tx, auth.user.id, cardRef, { lock: true })
      const cardKey = `${card.project_key}-${card.number}`
      let cover = card.cover_attachment_id
      const out: Attachment[] = []
      for (const f of files) {
        const row = (await tx.query<AttachmentRow>(
          `insert into attachments (card_id, name, content_type, size, storage_key, width, height, created_by, via)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning *`,
          [card.id, f.name, f.type, f.bytes.length, f.key, f.size?.width ?? null, f.size?.height ?? null, auth.user.id, auth.via],
        )).rows[0]
        if (!cover && IMAGE_TYPES.includes(f.type)) {
          await tx.query('update cards set cover_attachment_id = $2, updated_at = now() where id = $1', [card.id, row.id])
          cover = row.id
        }
        const attachment = toAttachment(row, cardKey, new Map([[auth.user.id, toPerson(auth.user)]]))
        await emit(tx, after, bus, auth, { projectId: card.project_id, projectKey: card.project_key, boardId: card.board_id, cardKey }, { type: 'attachment.added', attachment })
        out.push(attachment)
      }
      return out
    })
  } catch (err) {
    for (const f of files) if (f.key) await removeFile(config.dataDir, f.key)
    throw err
  }
}

export function apiRoutes(): Router<Ctx> {
  const r = new Router<Ctx>()

  // --- me, users, tokens ----------------------------------------------------------------------

  r.get('/me', (_req, { auth }) => ({ body: { ...toPerson(auth.user), via: auth.via } satisfies Me }))

  r.get('/users', async (_req, { db }) => {
    const { rows } = await db.query<UserRow>('select * from users order by name, id')
    return { body: rows.map(toPerson) }
  })

  r.get('/tokens', async (_req, { db, auth }) => ({ body: await listTokens(db, auth.user.id) }))

  r.post('/tokens', async (req, { db, auth }) => {
    if (auth.kind !== 'session') throw forbidden('Tokens can only be created from the web UI')
    const b = await body(req)
    const name = str(b, 'name', { min: 1, max: 100 })
    if (!name) throw badRequest('name is required')
    return { status: 201, body: await createToken(db, auth.user.id, name) }
  })

  r.delete('/tokens/:id', async (req, { db, auth }) => {
    await revokeToken(db, auth.user.id, pathInt(req.params.id, 'token'))
    return {}
  })

  // --- OAuth: consent page and connected apps ------------------------------------------------

  r.get('/connections', async (_req, { db, auth }) => ({ body: await listConnections(db, auth.user.id) }))

  r.delete('/connections/:id', async (req, { db, auth }) => {
    await revokeConnection(db, auth.user.id, pathInt(req.params.id, 'connection'))
    return {}
  })

  r.get('/oauth/requests/:id', async (req, { db, auth }) => ({ body: await getAuthorizationRequest(db, auth, req.params.id) }))

  r.post('/oauth/requests/:id', async (req, { db, auth }) => {
    const b = await body(req)
    if (typeof b.approve !== 'boolean') throw badRequest('approve must be a boolean')
    const name = str(b, 'name', { max: 100 })
    return { body: await decideAuthorizationRequest(db, auth, req.params.id, b.approve, name) }
  })

  // --- projects -------------------------------------------------------------------------------

  r.get('/projects', async (_req, { db, auth }) => ({ body: await projectsWithBoards(db, auth.user.id) }))

  r.post('/projects', async (req, { db, bus, auth }) => {
    const b = await body(req)
    const key = str(b, 'key')?.trim().toUpperCase()
    const name = str(b, 'name', { min: 1, max: 200 })
    const description = str(b, 'description') ?? ''
    if (!key || !KEY_RE.test(key)) throw badRequest('key must be 2 to 10 of A-Z and 0-9, starting with a letter')
    if (!name) throw badRequest('name is required')
    return withTx(db, async (tx, after) => {
      const { rows } = await tx.query<ProjectRow>(
        'insert into projects (key, name, description) values ($1, $2, $3) on conflict (key) do nothing returning *',
        [key, name, description],
      )
      if (!rows[0]) throw conflict(`Project key ${key} is taken`)
      const p = rows[0]
      await tx.query('insert into project_members (project_id, user_id) values ($1, $2)', [p.id, auth.user.id])
      await emit(tx, after, bus, auth, { projectId: p.id, projectKey: p.key }, { type: 'project.created', project: toProject(p) })
      return { status: 201, body: toProject(p) }
    })
  })

  r.get('/projects/:key', async (req, { db, auth }) => {
    const [p] = await projectsWithBoards(db, auth.user.id, req.params.key)
    if (!p) throw notFound(`No project ${req.params.key}`)
    return { body: p }
  })

  r.patch('/projects/:key', async (req, { db, bus, auth }) => {
    const b = await body(req)
    const name = str(b, 'name', { min: 1, max: 200 })
    const description = str(b, 'description')
    return withTx(db, async (tx, after) => {
      const p = await projectByKey(tx, auth.user.id, req.params.key)
      const { rows } = await tx.query<ProjectRow>(
        'update projects set name = coalesce($2, name), description = coalesce($3, description) where id = $1 returning *',
        [p.id, name ?? null, description ?? null],
      )
      await emit(tx, after, bus, auth, { projectId: p.id, projectKey: p.key }, { type: 'project.updated', project: toProject(rows[0]) })
      return { body: toProject(rows[0]) }
    })
  })

  r.get('/projects/:key/boards', async (req, { db, auth }) => {
    const [p] = await projectsWithBoards(db, auth.user.id, req.params.key)
    if (!p) throw notFound(`No project ${req.params.key}`)
    return { body: p.boards }
  })

  r.get('/projects/:key/members', async (req, { db, auth }) => {
    const p = await projectByKey(db, auth.user.id, req.params.key)
    return { body: await members(db, p.id) }
  })

  r.post('/projects/:key/members', async (req, { db, bus, auth }) => {
    const b = await body(req)
    const userId = int(b, 'userId')
    if (userId === undefined) throw badRequest('userId is required')
    return withTx(db, async (tx, after) => {
      const p = await projectByKey(tx, auth.user.id, req.params.key)
      const user = (await tx.query<UserRow>('select * from users where id = $1', [userId])).rows[0]
      if (!user) throw notFound(`No user ${userId}`)
      const { rowCount } = await tx.query('insert into project_members (project_id, user_id) values ($1, $2) on conflict do nothing', [p.id, userId])
      if (rowCount) await emit(tx, after, bus, auth, { projectId: p.id, projectKey: p.key }, { type: 'member.added', person: toPerson(user) })
      return { body: await members(tx, p.id) }
    })
  })

  r.delete('/projects/:key/members/:userId', async (req, { db, bus, auth }) => {
    const userId = pathInt(req.params.userId, 'user')
    return withTx(db, async (tx, after) => {
      const p = await projectByKey(tx, auth.user.id, req.params.key)
      await tx.query('select id from projects where id = $1 for update', [p.id])
      const current = await members(tx, p.id)
      const person = current.find((m) => m.id === userId)
      if (!person) throw notFound(`User ${userId} is not a member`)
      if (current.length === 1) throw conflict('A project keeps at least one member')
      await tx.query('delete from project_members where project_id = $1 and user_id = $2', [p.id, userId])
      await tx.query('delete from card_followers f using cards c where c.id = f.card_id and c.project_id = $1 and f.user_id = $2', [p.id, userId])
      await emit(tx, after, bus, auth, { projectId: p.id, projectKey: p.key }, { type: 'member.removed', person })
      return { body: await members(tx, p.id) }
    })
  })

  r.get('/projects/:key/labels', async (req, { db, auth }) => {
    const p = await projectByKey(db, auth.user.id, req.params.key)
    return { body: await labels(db, p.id) }
  })

  // --- boards and columns ---------------------------------------------------------------------

  r.post('/projects/:key/boards', async (req, deps) => {
    const { db, bus, auth } = deps
    const b = await body(req)
    const name = str(b, 'name', { min: 1, max: 200 })
    if (!name) throw badRequest('name is required')
    let cols: { name: string; category: Category; status: ColumnStatus }[] = [
      { name: 'To do', category: 'todo', status: 'todo' },
      { name: 'In progress', category: 'doing', status: 'doing' },
      { name: 'Done', category: 'done', status: 'done' },
    ]
    if (b.columns !== undefined) {
      if (!Array.isArray(b.columns) || !b.columns.length) throw badRequest('columns must be a non-empty array')
      cols = b.columns.map((c) => {
        const o = asObject(c)
        const n = str(o, 'name', { min: 1, max: 100 })
        const state = columnState(o)
        if (!n || !state) throw badRequest('each column needs name and category or status')
        return { name: n, ...state }
      })
    }
    const boardId = await withTx(db, async (tx, after) => {
      const p = await projectByKey(tx, auth.user.id, req.params.key)
      await tx.query('select id from projects where id = $1 for update', [p.id])
      const { rows } = await tx.query<BoardRow>(
        'insert into boards (project_id, name, position) values ($1, $2, (select count(*) from boards where project_id = $1)) returning *',
        [p.id, name],
      )
      const board = rows[0]
      await emit(tx, after, bus, auth, { projectId: p.id, projectKey: p.key, boardId: board.id }, { type: 'board.created', board: toBoard(board, p.key) })
      for (const [i, c] of cols.entries()) {
        const col = (
          await tx.query<ColumnRow>('insert into columns (board_id, name, category, status, position) values ($1, $2, $3, $4, $5) returning *', [board.id, c.name, c.category, c.status, i])
        ).rows[0]
        await emit(tx, after, bus, auth, { projectId: p.id, projectKey: p.key, boardId: board.id }, { type: 'column.created', column: toColumn(col) })
      }
      return board.id
    })
    return { status: 201, body: await snapshot(deps, boardId) }
  })

  r.get('/boards/:id', async (req, deps) => ({ body: await snapshot(deps, pathInt(req.params.id, 'board')) }))

  r.patch('/boards/:id', async (req, { db, bus, auth }) => {
    const b = await body(req)
    const name = str(b, 'name', { min: 1, max: 200 })
    const position = int(b, 'position', { min: 0 })
    return withTx(db, async (tx, after) => {
      const { board, project } = await boardById(tx, auth.user.id, pathInt(req.params.id, 'board'))
      await tx.query('select id from projects where id = $1 for update', [project.id])
      if (name !== undefined) await tx.query('update boards set name = $2 where id = $1', [board.id, name])
      if (position !== undefined) {
        const ids = (await tx.query<{ id: number }>('select id from boards where project_id = $1 order by position, id', [project.id])).rows.map((x) => x.id)
        await writeOrder(tx, 'boards', insertAt(ids, board.id, position))
      }
      const row = (await tx.query<BoardRow>('select * from boards where id = $1', [board.id])).rows[0]
      await emit(tx, after, bus, auth, { projectId: project.id, projectKey: project.key, boardId: board.id }, { type: 'board.updated', board: toBoard(row, project.key) })
      return { body: toBoard(row, project.key) }
    })
  })

  r.delete('/boards/:id', async (req, { db, bus, auth }) => {
    return withTx(db, async (tx, after) => {
      const { board, project } = await boardById(tx, auth.user.id, pathInt(req.params.id, 'board'))
      await lockBoard(tx, board.id)
      const { rowCount } = await tx.query('select 1 from cards where board_id = $1 limit 1', [board.id])
      if (rowCount) throw conflict('The board still has cards (archived ones count too)')
      await tx.query('delete from boards where id = $1', [board.id])
      const rest = (await tx.query<{ id: number }>('select id from boards where project_id = $1 order by position, id', [project.id])).rows.map((x) => x.id)
      await writeOrder(tx, 'boards', rest)
      await emit(tx, after, bus, auth, { projectId: project.id, projectKey: project.key, boardId: board.id }, { type: 'board.deleted', board: toBoard(board, project.key) })
      return {}
    })
  })

  r.post('/boards/:id/columns', async (req, { db, bus, auth }) => {
    const b = await body(req)
    const name = str(b, 'name', { min: 1, max: 100 })
    const state = columnState(b)
    const position = int(b, 'position', { min: 0 })
    if (!name || !state) throw badRequest('name and category or status are required')
    return withTx(db, async (tx, after) => {
      const { board, project } = await boardById(tx, auth.user.id, pathInt(req.params.id, 'board'))
      await lockBoard(tx, board.id)
      const before = await columnsOf(tx, board.id)
      const col = (
        await tx.query<ColumnRow>('insert into columns (board_id, name, category, status, position) values ($1, $2, $3, $4, $5) returning *', [
          board.id,
          name,
          state.category,
          state.status,
          before.length,
        ])
      ).rows[0]
      await writeOrder(tx, 'columns', insertAt(before.map((c) => c.id), col.id, position))
      const row = (await tx.query<ColumnRow>('select * from columns where id = $1', [col.id])).rows[0]
      await emit(tx, after, bus, auth, { projectId: project.id, projectKey: project.key, boardId: board.id }, { type: 'column.created', column: toColumn(row) })
      return { status: 201, body: toColumn(row) }
    })
  })

  r.patch('/columns/:id', async (req, { db, bus, auth }) => {
    const b = await body(req)
    const name = str(b, 'name', { min: 1, max: 100 })
    // Validated before the transaction; columnState runs again below against the current row.
    columnState(b)
    const position = int(b, 'position', { min: 0 })
    return withTx(db, async (tx, after) => {
      const { column: found, board, project } = await columnById(tx, auth.user.id, pathInt(req.params.id, 'column'))
      await lockBoard(tx, board.id)
      const column = (await tx.query<ColumnRow>('select * from columns where id = $1', [found.id])).rows[0]
      const state = columnState(b, column)
      await tx.query('update columns set name = coalesce($2, name), category = coalesce($3, category), status = coalesce($4, status) where id = $1', [
        column.id,
        name ?? null,
        state?.category ?? null,
        state?.status ?? null,
      ])
      if (position !== undefined) {
        await writeOrder(tx, 'columns', insertAt((await columnsOf(tx, board.id)).map((c) => c.id), column.id, position))
      }
      const row = (await tx.query<ColumnRow>('select * from columns where id = $1', [column.id])).rows[0]
      await emit(tx, after, bus, auth, { projectId: project.id, projectKey: project.key, boardId: board.id }, { type: 'column.updated', column: toColumn(row) })
      return { body: toColumn(row) }
    })
  })

  r.delete('/columns/:id', async (req, { db, bus, auth }) => {
    return withTx(db, async (tx, after) => {
      const { column, board, project } = await columnById(tx, auth.user.id, pathInt(req.params.id, 'column'))
      await lockBoard(tx, board.id)
      const { rowCount } = await tx.query('select 1 from cards where column_id = $1 limit 1', [column.id])
      if (rowCount) throw conflict('The column still holds cards (archived ones count too)')
      await tx.query('delete from columns where id = $1', [column.id])
      await writeOrder(tx, 'columns', (await columnsOf(tx, board.id)).map((c) => c.id))
      await emit(tx, after, bus, auth, { projectId: project.id, projectKey: project.key, boardId: board.id }, { type: 'column.deleted', column: toColumn(column) })
      return {}
    })
  })

  // --- cards ----------------------------------------------------------------------------------

  r.post('/cards', async (req, { db, bus, auth }) => {
    const b = await body(req)
    const title = str(b, 'title', { min: 1, max: 500 })
    if (!title) throw badRequest('title is required')
    const description = str(b, 'description') ?? ''
    const priority = nullable(b, 'priority', (o, k) => oneOf(o, k, PRIORITIES)) ?? null
    const cardLabels = labelList(b, 'labels') ?? []
    const assigneeId = nullable(b, 'assigneeId', int) ?? null
    const due = nullable(b, 'due', dueDate) ?? null
    const parentKey = str(b, 'parentKey')
    const position = int(b, 'position', { min: 0 })
    let boardId = int(b, 'boardId')
    const columnId = int(b, 'columnId')

    return withTx(db, async (tx, after) => {
      let parent: CardRow | null = null
      if (parentKey) {
        parent = await cardByKey(tx, auth.user.id, parentKey)
        if (parent.parent_id) throw badRequest('A sub-task cannot have sub-tasks of its own')
        if (boardId !== undefined && boardId !== parent.board_id) throw badRequest('boardId differs from the parent card\'s board')
        boardId = parent.board_id
      }
      if (boardId === undefined) throw badRequest('boardId (or parentKey) is required')
      const { board, project } = await boardById(tx, auth.user.id, boardId)
      await lockBoard(tx, board.id)
      const cols = await columnsOf(tx, board.id)
      if (!cols.length) throw badRequest('The board has no columns')
      let column: ColumnRow | undefined
      if (columnId !== undefined) {
        column = cols.find((c) => c.id === columnId)
        if (!column) throw badRequest(`Column ${columnId} is not on board ${board.id}`)
      } else {
        column = parent ? (pickColumn(cols, { category: 'todo' }) ?? cols[0]) : cols[0]
      }
      if (assigneeId !== null) await requireMember(tx, project.id, assigneeId)

      const number = (await tx.query<{ n: number }>('update projects set next_number = next_number + 1 where id = $1 returning next_number - 1 as n', [project.id])).rows[0].n
      const { rows } = await tx.query<{ id: number }>(
        `insert into cards (project_id, number, board_id, column_id, parent_id, position, title, description, priority, labels, assignee_id, due, created_by)
         values ($1, $2, $3, $4, $5, 2147483647, $6, $7, $8, $9, $10, $11, $12) returning id`,
        [project.id, number, board.id, column.id, parent?.id ?? null, title, description, priority, cardLabels, assigneeId, due, auth.user.id],
      )
      const id = rows[0].id
      await follow(tx, id, auth.user.id)
      if (assigneeId !== null) await follow(tx, id, assigneeId)
      await writeOrder(tx, 'cards', insertAt(await siblings(tx, { parent_id: parent?.id ?? null, column_id: column.id }), id, position))
      const row = await reloadCard(tx, id)
      const card = await toCard(tx, row)
      await emit(tx, after, bus, auth, { projectId: project.id, projectKey: project.key, boardId: board.id, cardKey: card.key }, { type: 'card.created', card })
      return { status: 201, body: await cardDetail(tx, row, auth.user.id) }
    })
  })

  r.get('/cards/:key', async (req, { db, auth }) => ({ body: await cardDetail(db, await cardByKey(db, auth.user.id, req.params.key), auth.user.id) }))

  r.patch('/cards/:key', async (req, { db, bus, auth }) => {
    const b = await body(req)
    const title = str(b, 'title', { min: 1, max: 500 })
    const description = str(b, 'description')
    const priority = nullable(b, 'priority', (o, k) => oneOf(o, k, PRIORITIES))
    const newLabels = labelList(b, 'labels')
    const assigneeId = nullable(b, 'assigneeId', int)
    const due = nullable(b, 'due', dueDate)
    const parentKey = nullable(b, 'parentKey', str)
    const archived = b.archived === undefined ? undefined : b.archived
    if (archived !== undefined && typeof archived !== 'boolean') throw badRequest('archived must be a boolean')
    const trashed = b.trashed === undefined ? undefined : b.trashed
    if (trashed !== undefined && typeof trashed !== 'boolean') throw badRequest('trashed must be a boolean')
    const coverId = nullable(b, 'coverAttachmentId', int)

    return withTx(db, async (tx, after) => {
      let card = await cardByKey(tx, auth.user.id, req.params.key)
      await lockBoard(tx, card.board_id)
      card = await reloadCard(tx, card.id)
      const target = { projectId: card.project_id, projectKey: card.project_key, boardId: card.board_id, cardKey: `${card.project_key}-${card.number}` }
      const changes: FieldChange[] = []
      const sets: string[] = []
      const params: unknown[] = [card.id]
      const set = (col: string, value: unknown) => {
        params.push(value)
        sets.push(`${col} = $${params.length}`)
      }
      const change = (field: CardField, from: unknown, to: unknown) => changes.push({ field, from, to })

      if (title !== undefined && title !== card.title) { set('title', title); change('title', card.title, title) }
      if (description !== undefined && description !== card.description) { set('description', description); change('description', card.description, description) }
      if (priority !== undefined && priority !== card.priority) { set('priority', priority); change('priority', card.priority, priority) }
      if (newLabels !== undefined && JSON.stringify(newLabels) !== JSON.stringify(card.labels)) { set('labels', newLabels); change('labels', card.labels, newLabels) }
      if (due !== undefined && due !== card.due) { set('due', due); change('due', card.due, due) }
      if (assigneeId !== undefined && assigneeId !== card.assignee_id) {
        if (assigneeId !== null) await requireMember(tx, card.project_id, assigneeId)
        const who = await people(tx, [card.assignee_id, assigneeId].filter((x): x is number => x !== null))
        set('assignee_id', assigneeId)
        if (assigneeId !== null) await follow(tx, card.id, assigneeId)
        change('assignee', card.assignee_id ? who.get(card.assignee_id) : null, assigneeId ? who.get(assigneeId) : null)
      }
      if (coverId !== undefined && coverId !== card.cover_attachment_id) {
        if (coverId !== null) {
          const a = (await tx.query<AttachmentRow>('select * from attachments where id = $1 and card_id = $2', [coverId, card.id])).rows[0]
          if (!a || !IMAGE_TYPES.includes(a.content_type)) throw badRequest('The cover must be an image attached to this card')
        }
        set('cover_attachment_id', coverId)
        change('cover', card.cover_attachment_id, coverId)
      }
      const oldParentKey = card.parent_number ? `${card.project_key}-${card.parent_number}` : null
      let reparent: { parentId: number | null } | null = null
      if (parentKey !== undefined && parentKey !== oldParentKey) {
        let parentId: number | null = null
        if (parentKey !== null) {
          const parent = await cardByKey(tx, auth.user.id, parentKey)
          if (parent.project_id !== card.project_id || parent.board_id !== card.board_id) throw badRequest('The parent must be on the same board')
          if (parent.id === card.id || parent.parent_id) throw badRequest('The parent must be a top-level card other than this one')
          if (card.sub_total > 0) throw badRequest('A card with sub-tasks cannot become a sub-task')
          parentId = parent.id
        }
        reparent = { parentId }
        change('parent', oldParentKey, parentKey)
      }

      if (reparent) {
        await compact(tx, card)
        set('parent_id', reparent.parentId)
        set('position', 2147483647)
      }
      if (sets.length) {
        await tx.query(`update cards set ${sets.join(', ')}, updated_at = now() where id = $1`, params)
      }
      if (reparent) {
        const moved = await reloadCard(tx, card.id)
        await writeOrder(tx, 'cards', insertAt(await siblings(tx, moved), card.id, undefined))
      }
      if (changes.length) {
        const row = await reloadCard(tx, card.id)
        await emit(tx, after, bus, auth, target, { type: 'card.updated', card: await toCard(tx, row), changes })
      }
      if (archived !== undefined && archived !== (card.archived_at !== null)) {
        await setState(tx, after, bus, auth, await reloadCard(tx, card.id), 'archived', archived)
      }
      if (trashed !== undefined && trashed !== (card.trashed_at !== null)) {
        await setState(tx, after, bus, auth, await reloadCard(tx, card.id), 'trashed', trashed)
      }
      return { body: await cardDetail(tx, await reloadCard(tx, card.id), auth.user.id) }
    })
  })

  r.delete('/cards/:key', async (req, { db, bus, auth }) => {
    return withTx(db, async (tx, after) => {
      let card = await cardByKey(tx, auth.user.id, req.params.key)
      await lockBoard(tx, card.board_id)
      card = await reloadCard(tx, card.id)
      if (!card.archived_at) await setState(tx, after, bus, auth, card, 'archived', true)
      return { body: await cardDetail(tx, await reloadCard(tx, card.id), auth.user.id) }
    })
  })

  r.post('/cards/:key/move', async (req, { db, bus, auth }) => {
    const b = await body(req)
    const columnId = int(b, 'columnId')
    const category = oneOf(b, 'category', CATEGORIES)
    const status = oneOf(b, 'status', STATUS_IDS)
    const position = int(b, 'position', { min: 0 })
    if (columnId === undefined && category === undefined && status === undefined) throw badRequest('columnId, status or category is required')
    return withTx(db, async (tx, after) => {
      let card = await cardByKey(tx, auth.user.id, req.params.key)
      await lockBoard(tx, card.board_id)
      card = await reloadCard(tx, card.id)
      if (card.archived_at || card.trashed_at) throw badRequest('Restore the card before moving it')
      const cols = await columnsOf(tx, card.board_id)
      const column = columnId !== undefined ? cols.find((c) => c.id === columnId) : pickColumn(cols, { status, category })
      if (!column) throw badRequest(columnId !== undefined ? `Column ${columnId} is not on this card's board` : `The board has no ${status ?? category} column`)
      const from = await columnRef(tx, card.column_id)

      if (card.parent_id) {
        // A sub-task's order is within its parent, whatever column it is in.
        await tx.query('update cards set column_id = $2, updated_at = now() where id = $1', [card.id, column.id])
        if (position !== undefined) await writeOrder(tx, 'cards', insertAt(await siblings(tx, card), card.id, position))
      } else {
        if (column.id !== card.column_id) await compact(tx, card)
        await tx.query('update cards set column_id = $2, updated_at = now() where id = $1', [card.id, column.id])
        const list = await siblings(tx, { parent_id: null, column_id: column.id })
        await writeOrder(tx, 'cards', insertAt(list, card.id, position))
      }
      const row = await reloadCard(tx, card.id)
      const moved = await toCard(tx, row)
      await emit(
        tx,
        after,
        bus,
        auth,
        { projectId: card.project_id, projectKey: card.project_key, boardId: card.board_id, cardKey: moved.key },
        { type: 'card.moved', card: moved, from, to: refOf(column) },
      )
      return { body: await cardDetail(tx, row, auth.user.id) }
    })
  })

  // --- comments -------------------------------------------------------------------------------

  r.get('/cards/:key/comments', async (req, { db, auth }) => {
    const card = await cardByKey(db, auth.user.id, req.params.key)
    const { rows } = await db.query<CommentRow>('select * from comments where card_id = $1 order by id', [card.id])
    const who = await people(db, rows.map((c) => c.author_id))
    return { body: rows.map((c) => toComment(c, `${card.project_key}-${card.number}`, who)) }
  })

  r.post('/cards/:key/comments', async (req, { db, bus, auth }) => {
    const b = await body(req)
    const text = str(b, 'body', { min: 1, max: 100_000 })
    if (!text) throw badRequest('body is required')
    return withTx(db, async (tx, after) => {
      const card = await cardByKey(tx, auth.user.id, req.params.key)
      const key = `${card.project_key}-${card.number}`
      const row = (await tx.query<CommentRow>('insert into comments (card_id, author_id, via, body) values ($1, $2, $3, $4) returning *', [card.id, auth.user.id, auth.via, text])).rows[0]
      await follow(tx, card.id, auth.user.id)
      const comment = toComment(row, key, new Map([[auth.user.id, toPerson(auth.user)]]))
      await emit(tx, after, bus, auth, { projectId: card.project_id, projectKey: card.project_key, boardId: card.board_id, cardKey: key }, { type: 'comment.created', comment })
      return { status: 201, body: comment }
    })
  })

  async function ownComment(tx: Q, auth: Auth, id: number): Promise<{ row: CommentRow; card: CardRow; comment: Comment }> {
    const row = (await tx.query<CommentRow>('select * from comments where id = $1', [id])).rows[0]
    const card = await cardOf(tx, auth, row?.card_id, `No comment ${id}`)
    if (row.author_id !== auth.user.id) throw forbidden('Only the author can change a comment')
    const who = await people(tx, [row.author_id])
    return { row, card, comment: toComment(row, `${card.project_key}-${card.number}`, who) }
  }

  r.patch('/comments/:id', async (req, { db, bus, auth }) => {
    const b = await body(req)
    const text = str(b, 'body', { min: 1, max: 100_000 })
    if (!text) throw badRequest('body is required')
    return withTx(db, async (tx, after) => {
      const { row, card } = await ownComment(tx, auth, pathInt(req.params.id, 'comment'))
      const updated = (await tx.query<CommentRow>('update comments set body = $2, updated_at = now() where id = $1 returning *', [row.id, text])).rows[0]
      const comment = toComment(updated, `${card.project_key}-${card.number}`, await people(tx, [row.author_id]))
      await emit(tx, after, bus, auth, { projectId: card.project_id, projectKey: card.project_key, boardId: card.board_id, cardKey: comment.cardKey }, { type: 'comment.updated', comment })
      return { body: comment }
    })
  })

  r.delete('/comments/:id', async (req, { db, bus, auth }) => {
    return withTx(db, async (tx, after) => {
      const { row, card, comment } = await ownComment(tx, auth, pathInt(req.params.id, 'comment'))
      await tx.query('delete from comments where id = $1', [row.id])
      await emit(tx, after, bus, auth, { projectId: card.project_id, projectKey: card.project_key, boardId: card.board_id, cardKey: comment.cardKey }, { type: 'comment.deleted', comment })
      return {}
    })
  })

  // --- links ----------------------------------------------------------------------------------

  r.get('/cards/:key/links', async (req, { db, auth }) => {
    const card = await cardByKey(db, auth.user.id, req.params.key)
    return { body: (await toCard(db, card)).links }
  })

  r.post('/cards/:key/links', async (req, { db, bus, auth }) => {
    const b = await body(req)
    const kind = oneOf(b, 'kind', LINK_KINDS)
    const ref = str(b, 'ref', { min: 1, max: 2000 })
    const url = nullable(b, 'url', (o, k) => str(o, k, { max: 2000 })) ?? null
    const title = nullable(b, 'title', (o, k) => str(o, k, { max: 500 })) ?? null
    if (!kind || !ref) throw badRequest('kind and ref are required')
    if (url !== null && !/^https?:\/\//i.test(url)) throw badRequest('url must start with http:// or https://')
    return withTx(db, async (tx, after) => {
      const card = await cardByKey(tx, auth.user.id, req.params.key)
      const key = `${card.project_key}-${card.number}`
      const { rows } = await tx.query(
        `insert into links (card_id, kind, ref, url, title, created_by, via) values ($1, $2, $3, $4, $5, $6, $7)
         on conflict (card_id, kind, ref) do nothing returning *`,
        [card.id, kind, ref, url, title, auth.user.id, auth.via],
      )
      if (!rows[0]) {
        const existing = (await tx.query('select * from links where card_id = $1 and kind = $2 and ref = $3', [card.id, kind, ref])).rows[0]
        return { status: 200, body: toLink(existing, key, await people(tx, [existing.created_by])) }
      }
      const link = toLink(rows[0], key, new Map([[auth.user.id, toPerson(auth.user)]]))
      await emit(tx, after, bus, auth, { projectId: card.project_id, projectKey: card.project_key, boardId: card.board_id, cardKey: key }, { type: 'link.added', link })
      return { status: 201, body: link }
    })
  })

  r.delete('/cards/:key/links/:id', async (req, { db, bus, auth }) => {
    const id = pathInt(req.params.id, 'link')
    return withTx(db, async (tx, after) => {
      const card = await cardByKey(tx, auth.user.id, req.params.key)
      const key = `${card.project_key}-${card.number}`
      const row = (await tx.query('delete from links where id = $1 and card_id = $2 returning *', [id, card.id])).rows[0]
      if (!row) throw notFound(`No link ${id} on ${key}`)
      const link = toLink(row, key, await people(tx, [row.created_by]))
      await emit(tx, after, bus, auth, { projectId: card.project_id, projectKey: card.project_key, boardId: card.board_id, cardKey: key }, { type: 'link.removed', link })
      return {}
    })
  })

  // --- search and events ----------------------------------------------------------------------

  r.get('/search', async (req, { db, auth }) => {
    const q = req.url.searchParams.get('q')?.trim()
    if (!q) throw badRequest('q is required')
    const project = req.url.searchParams.get('project')
    const archived = req.url.searchParams.get('archived') === 'true'
    const params: unknown[] = [auth.user.id, `%${q.replace(/[\\%_]/g, (m) => '\\' + m)}%`, q.toUpperCase()]
    let where = `exists (select 1 from project_members m where m.project_id = p.id and m.user_id = $1)
      and (p.key || '-' || c.number = $3 or c.title ilike $2 or c.description ilike $2)`
    where += ' and c.trashed_at is null'
    if (!archived) where += ' and c.archived_at is null'
    if (project) {
      params.push(project)
      where += ` and p.key = $${params.length}`
    }
    const rows = await cardRows(db, where, params, `(p.key || '-' || c.number = $3) desc, c.updated_at desc limit 50`)
    return { body: { cards: await toCards(db, rows) } satisfies SearchResult }
  })

  r.get('/events', async (req, { db, auth }) => {
    const sp = req.url.searchParams
    const since = Number(sp.get('since') ?? 0)
    const limit = Number(sp.get('limit') ?? 200)
    if (!Number.isInteger(since) || since < 0) throw badRequest('since must be a non-negative integer')
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw badRequest('limit must be 1 to 1000')
    return { body: await listEvents(db, auth.user.id, { since, limit, project: sp.get('project') ?? undefined, card: sp.get('card') ?? undefined }) }
  })

  // --- board archive and trash ----------------------------------------------------------------

  r.get('/boards/:id/cards', async (req, { db, auth }) => {
    const state = req.url.searchParams.get('state')
    if (state !== 'archived' && state !== 'trashed') throw badRequest('state must be archived or trashed')
    const { board } = await boardById(db, auth.user.id, pathInt(req.params.id, 'board'))
    const where = state === 'trashed' ? 'c.board_id = $1 and c.trashed_at is not null' : 'c.board_id = $1 and c.archived_at is not null and c.trashed_at is null'
    const rows = await cardRows(db, where, [board.id], `coalesce(c.${state === 'trashed' ? 'trashed_at' : 'archived_at'}, c.updated_at) desc limit 500`)
    return { body: { cards: await toCards(db, rows) } satisfies CardList }
  })

  // --- attachments ----------------------------------------------------------------------------

  r.post('/cards/:key/attachments', async (req, ctx) => {
    // A cookie write is guarded by its JSON content type; an upload is not JSON, so it must show
    // where it comes from.
    if (ctx.auth.kind === 'session' && !req.raw.headers.origin) throw forbidden('Uploads with the session cookie need an Origin header')
    const bytes = await readRaw(req.raw, MAX_UPLOAD)
    const [attachment] = await addAttachments(ctx, ctx.auth, req.params.key, [
      { name: req.url.searchParams.get('name'), type: req.raw.headers['content-type'], bytes },
    ])
    return { status: 201, body: attachment }
  })

  async function attachmentFor(tx: Q, auth: Auth, id: number): Promise<{ row: AttachmentRow; card: CardRow }> {
    const row = (await tx.query<AttachmentRow>('select * from attachments where id = $1', [id])).rows[0]
    const card = await cardOf(tx, auth, row?.card_id, `No attachment ${id}`)
    return { row, card }
  }

  r.get('/attachments/:id/content', async (req, { db, auth, config }) => {
    const { row } = await attachmentFor(db, auth, pathInt(req.params.id, 'attachment'))
    const inline = IMAGE_TYPES.includes(row.content_type)
    return {
      file: filePath(config.dataDir, row.storage_key),
      headers: {
        'content-type': row.content_type,
        'content-length': String(row.size),
        'content-disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(row.name)}`,
        'x-content-type-options': 'nosniff',
        'content-security-policy': "default-src 'none'; sandbox",
        // The bytes behind an id never change.
        'cache-control': 'private, max-age=31536000, immutable',
      },
    }
  })

  r.delete('/attachments/:id', async (req, { db, bus, auth, config }) => {
    const key = await withTx(db, async (tx, after) => {
      const { row, card } = await attachmentFor(tx, auth, pathInt(req.params.id, 'attachment'))
      await tx.query('delete from attachments where id = $1', [row.id])
      const cardKey = `${card.project_key}-${card.number}`
      const attachment = toAttachment(row, cardKey, await people(tx, [row.created_by]))
      await emit(tx, after, bus, auth, { projectId: card.project_id, projectKey: card.project_key, boardId: card.board_id, cardKey }, { type: 'attachment.removed', attachment })
      return row.storage_key
    })
    await removeFile(config.dataDir, key)
    return {}
  })

  r.get('/cards/:key/attachments', async (req, { db, auth }) => {
    const card = await cardByKey(db, auth.user.id, req.params.key)
    return { body: await attachmentsOf(db, card.id, `${card.project_key}-${card.number}`) }
  })

  // --- checklists -----------------------------------------------------------------------------

  async function checklistFor(tx: Q, auth: Auth, id: number, missing = `No checklist ${id}`): Promise<{ card: CardRow; listId: number }> {
    const row = (await tx.query<{ id: number; card_id: number }>('select id, card_id from checklists where id = $1', [id])).rows[0]
    const card = await cardOf(tx, auth, row?.card_id, missing)
    await tx.query('select id from cards where id = $1 for update', [card.id])
    return { card, listId: row.id }
  }

  async function itemFor(tx: Q, auth: Auth, id: number): Promise<{ card: CardRow; listId: number; itemId: number }> {
    const row = (await tx.query<{ id: number; checklist_id: number }>('select id, checklist_id from checklist_items where id = $1', [id])).rows[0]
    if (!row) throw notFound(`No checklist item ${id}`)
    return { ...(await checklistFor(tx, auth, row.checklist_id, `No checklist item ${id}`)), itemId: row.id }
  }

  async function emitChecklist(tx: pg.PoolClient, after: After, bus: Bus, auth: Auth, card: CardRow, listId: number, type: 'checklist.created' | 'checklist.updated') {
    const cardKey = `${card.project_key}-${card.number}`
    const [checklist] = await checklistsOf(tx, card.id, cardKey, listId)
    await tx.query('update cards set updated_at = now() where id = $1', [card.id])
    await emit(tx, after, bus, auth, { projectId: card.project_id, projectKey: card.project_key, boardId: card.board_id, cardKey }, { type, checklist })
    return checklist
  }

  const itemIds = async (tx: Q, listId: number) =>
    (await tx.query<{ id: number }>('select id from checklist_items where checklist_id = $1 order by position, id', [listId])).rows.map((x) => x.id)
  const listIds = async (tx: Q, cardId: number) =>
    (await tx.query<{ id: number }>('select id from checklists where card_id = $1 order by position, id', [cardId])).rows.map((x) => x.id)

  r.post('/cards/:key/checklists', async (req, { db, bus, auth }) => {
    const b = await body(req)
    const name = str(b, 'name', { min: 1, max: 200 })
    const position = int(b, 'position', { min: 0 })
    if (!name) throw badRequest('name is required')
    return withTx(db, async (tx, after) => {
      const card = await cardByKey(tx, auth.user.id, req.params.key, { lock: true })
      const id = (await tx.query<{ id: number }>('insert into checklists (card_id, name, position) values ($1, $2, 2147483647) returning id', [card.id, name])).rows[0].id
      await writeOrder(tx, 'checklists', insertAt(await listIds(tx, card.id), id, position))
      return { status: 201, body: await emitChecklist(tx, after, bus, auth, card, id, 'checklist.created') }
    })
  })

  r.patch('/checklists/:id', async (req, { db, bus, auth }) => {
    const b = await body(req)
    const name = str(b, 'name', { min: 1, max: 200 })
    const position = int(b, 'position', { min: 0 })
    return withTx(db, async (tx, after) => {
      const { card, listId } = await checklistFor(tx, auth, pathInt(req.params.id, 'checklist'))
      if (name !== undefined) await tx.query('update checklists set name = $2 where id = $1', [listId, name])
      if (position !== undefined) await writeOrder(tx, 'checklists', insertAt(await listIds(tx, card.id), listId, position))
      return { body: await emitChecklist(tx, after, bus, auth, card, listId, 'checklist.updated') }
    })
  })

  r.delete('/checklists/:id', async (req, { db, bus, auth }) => {
    return withTx(db, async (tx, after) => {
      const { card, listId } = await checklistFor(tx, auth, pathInt(req.params.id, 'checklist'))
      const cardKey = `${card.project_key}-${card.number}`
      const [checklist] = await checklistsOf(tx, card.id, cardKey, listId)
      await tx.query('delete from checklists where id = $1', [listId])
      await writeOrder(tx, 'checklists', await listIds(tx, card.id))
      await emit(tx, after, bus, auth, { projectId: card.project_id, projectKey: card.project_key, boardId: card.board_id, cardKey }, { type: 'checklist.deleted', checklist })
      return {}
    })
  })

  r.post('/checklists/:id/items', async (req, { db, bus, auth }) => {
    const b = await body(req)
    const text = str(b, 'text', { min: 1, max: 1000 })
    const position = int(b, 'position', { min: 0 })
    if (!text) throw badRequest('text is required')
    if (b.done !== undefined && typeof b.done !== 'boolean') throw badRequest('done must be a boolean')
    return withTx(db, async (tx, after) => {
      const { card, listId } = await checklistFor(tx, auth, pathInt(req.params.id, 'checklist'))
      const id = (await tx.query<{ id: number }>('insert into checklist_items (checklist_id, text, done, position) values ($1, $2, $3, 2147483647) returning id', [listId, text, b.done === true])).rows[0].id
      await writeOrder(tx, 'checklist_items', insertAt(await itemIds(tx, listId), id, position))
      return { status: 201, body: await emitChecklist(tx, after, bus, auth, card, listId, 'checklist.updated') }
    })
  })

  r.patch('/checklist-items/:id', async (req, { db, bus, auth }) => {
    const b = await body(req)
    const text = str(b, 'text', { min: 1, max: 1000 })
    const position = int(b, 'position', { min: 0 })
    if (b.done !== undefined && typeof b.done !== 'boolean') throw badRequest('done must be a boolean')
    return withTx(db, async (tx, after) => {
      const { card, listId, itemId } = await itemFor(tx, auth, pathInt(req.params.id, 'checklist item'))
      await tx.query('update checklist_items set text = coalesce($2, text), done = coalesce($3, done) where id = $1', [itemId, text ?? null, b.done ?? null])
      if (position !== undefined) await writeOrder(tx, 'checklist_items', insertAt(await itemIds(tx, listId), itemId, position))
      return { body: await emitChecklist(tx, after, bus, auth, card, listId, 'checklist.updated') }
    })
  })

  r.delete('/checklist-items/:id', async (req, { db, bus, auth }) => {
    return withTx(db, async (tx, after) => {
      const { card, listId, itemId } = await itemFor(tx, auth, pathInt(req.params.id, 'checklist item'))
      await tx.query('delete from checklist_items where id = $1', [itemId])
      await writeOrder(tx, 'checklist_items', await itemIds(tx, listId))
      return { body: await emitChecklist(tx, after, bus, auth, card, listId, 'checklist.updated') }
    })
  })

  // --- following and notifications ------------------------------------------------------------

  r.add('PUT', '/cards/:key/follow', async (req, { db, auth }) => {
    const card = await cardByKey(db, auth.user.id, req.params.key)
    await follow(db, card.id, auth.user.id)
    return {}
  })

  r.delete('/cards/:key/follow', async (req, { db, auth }) => {
    const card = await cardByKey(db, auth.user.id, req.params.key)
    await db.query('delete from card_followers where card_id = $1 and user_id = $2', [card.id, auth.user.id])
    return {}
  })

  r.get('/notifications', async (req, { db, auth }) => {
    const limit = Number(req.url.searchParams.get('limit') ?? 50)
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw badRequest('limit must be 1 to 200')
    return { body: await listNotifications(db, auth.user.id, { unread: req.url.searchParams.get('unread') === 'true', limit }) }
  })

  r.post('/notifications/read', async (req, { db, auth }) => {
    const b = await body(req)
    if (b.all === true) {
      await db.query('update notifications set read_at = now() where user_id = $1 and read_at is null', [auth.user.id])
    } else {
      const ids = b.ids
      if (!Array.isArray(ids) || ids.some((x) => !Number.isInteger(x))) throw badRequest('ids must be an array of integers, or set all: true')
      await db.query('update notifications set read_at = now() where user_id = $1 and id = any($2::int[]) and read_at is null', [auth.user.id, ids])
    }
    return { body: { unread: await unreadCount(db, auth.user.id) } }
  })

  return r
}

async function setState(tx: pg.PoolClient, after: After, bus: Bus, auth: Auth, card: CardRow, state: 'archived' | 'trashed', on: boolean): Promise<void> {
  const col = state === 'archived' ? 'archived_at' : 'trashed_at'
  if (on) {
    await compact(tx, card)
    await tx.query(`update cards set ${col} = now(), updated_at = now() where id = $1`, [card.id])
  } else {
    await tx.query(`update cards set ${col} = null, position = 2147483647, updated_at = now() where id = $1`, [card.id])
    const row = await reloadCard(tx, card.id)
    if (!row.archived_at && !row.trashed_at) await writeOrder(tx, 'cards', insertAt(await siblings(tx, row), card.id, undefined))
  }
  const row = await reloadCard(tx, card.id)
  const c: Card = await toCard(tx, row)
  await emit(
    tx,
    after,
    bus,
    auth,
    { projectId: card.project_id, projectKey: card.project_key, boardId: card.board_id, cardKey: c.key },
    { type: on ? (state === 'archived' ? 'card.archived' : 'card.trashed') : 'card.restored', card: c },
  )
}

async function follow(tx: Q, cardId: number, userId: number): Promise<void> {
  await tx.query('insert into card_followers (card_id, user_id) values ($1, $2) on conflict do nothing', [cardId, userId])
}

/** One consistent read: the cards and lastEventId come from the same database snapshot. */
export async function snapshot({ db, auth }: Ctx, boardId: number): Promise<BoardSnapshot> {
  const client = await db.connect()
  try {
    await client.query('begin isolation level repeatable read read only')
    const { board, project } = await boardById(client, auth.user.id, boardId)
    const last = await lastEventId(client)
    const cols = await columnsOf(client, board.id)
    const top = await cardRows(
      client,
      `c.board_id = $1 and c.parent_id is null and ${ACTIVE('c')}`,
      [board.id],
      'col.position, c.position, c.id',
    )
    const subs = await cardRows(
      client,
      `c.parent_id = any($1::int[]) and ${ACTIVE('c')}`,
      [top.map((c) => c.id)],
      'c.parent_id, c.position, c.id',
    )
    const result: BoardSnapshot = {
      project: toProject(project),
      board: toBoard(board, project.key),
      columns: cols.map(toColumn),
      cards: await toCards(client, top),
      subtasks: await toCards(client, subs),
      members: await members(client, project.id),
      labels: await labels(client, project.id),
      lastEventId: last,
      fetchedAt: new Date().toISOString(),
    }
    await client.query('commit')
    return result
  } catch (err) {
    await client.query('rollback').catch(() => {})
    throw err
  } finally {
    client.release()
  }
}

export type { Person }
