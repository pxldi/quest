// Reads and the row -> API object mapping. Writes live in routes.ts, inside transactions.
import type pg from 'pg'
import { statusOf } from '../shared/api.ts'
import type { Attachment, Board, Card, CardDetail, Category, Checklist, Column, Comment, Link, Person, Priority, Project, ProjectWithBoards } from '../shared/api.ts'
import { toPerson, type UserRow } from './auth.ts'
import type { Db } from './db.ts'
import { isHttpUrl } from '../shared/urls.ts'
import { HttpError, notFound } from './http.ts'

export type Q = Db | pg.PoolClient

export interface ProjectRow {
  id: number
  key: string
  name: string
  description: string
  next_number: number
  created_at: Date
}

export interface BoardRow {
  id: number
  project_id: number
  name: string
  position: number
}

export interface ColumnRow {
  id: number
  board_id: number
  name: string
  category: Category
  /** Null on columns written by older images; statusOf reads it. */
  status: string | null
  position: number
}

export interface CardRow {
  id: number
  project_id: number
  number: number
  board_id: number
  column_id: number
  parent_id: number | null
  position: number
  title: string
  description: string
  priority: Priority | null
  labels: string[]
  assignee_id: number | null
  due: string | null
  created_by: number
  created_at: Date
  updated_at: Date
  archived_at: Date | null
  trashed_at: Date | null
  cover_attachment_id: number | null
  // joined
  project_key: string
  category: Category
  column_status: string | null
  parent_number: number | null
  sub_total: number
  sub_done: number
  comment_count: number
  attachment_count: number
  check_total: number
  check_done: number
  cover_width: number | null
  cover_height: number | null
}

/** A card that is on the board: neither archived nor trashed. */
export const ACTIVE = (alias: string) => `${alias}.archived_at is null and ${alias}.trashed_at is null`

export const KEY_RE = /^[A-Z][A-Z0-9]{1,9}$/
export const CARD_KEY_RE = /^([A-Z][A-Z0-9]{1,9})-([1-9][0-9]{0,8})$/

export const toProject = (r: ProjectRow): Project => ({
  id: r.id,
  key: r.key,
  name: r.name,
  description: r.description,
  createdAt: r.created_at.toISOString(),
})

export const toBoard = (r: BoardRow, projectKey: string): Board => ({ id: r.id, projectKey, name: r.name, position: r.position })

export const toColumn = (r: ColumnRow): Column => ({
  id: r.id,
  boardId: r.board_id,
  name: r.name,
  category: r.category,
  status: statusOf(r.category, r.status),
  position: r.position,
})

// --- access -------------------------------------------------------------------------------------

const MEMBER = 'exists (select 1 from project_members m where m.project_id = p.id and m.user_id = $1)'

/** The project if the user is a member; 404 otherwise (a non-member learns nothing about it). */
export async function projectByKey(db: Q, userId: number, key: string): Promise<ProjectRow> {
  const { rows } = await db.query<ProjectRow>(`select p.* from projects p where p.key = $2 and ${MEMBER}`, [userId, key])
  if (!rows[0]) throw notFound(`No project ${key}`)
  return rows[0]
}

export async function boardById(db: Q, userId: number, id: number): Promise<{ board: BoardRow; project: ProjectRow }> {
  const { rows } = await db.query<BoardRow & { p: ProjectRow }>(
    `select b.*, row_to_json(p) as p from boards b join projects p on p.id = b.project_id where b.id = $2 and ${MEMBER}`,
    [userId, id],
  )
  if (!rows[0]) throw notFound(`No board ${id}`)
  const { p, ...board } = rows[0]
  return { board, project: { ...p, created_at: new Date(p.created_at) } }
}

export async function columnById(db: Q, userId: number, id: number): Promise<{ column: ColumnRow; board: BoardRow; project: ProjectRow }> {
  const { rows } = await db.query<{ board_id: number }>('select board_id from columns where id = $1', [id])
  // Someone else's column answers exactly like one that does not exist.
  const found = rows[0]
    ? await boardById(db, userId, rows[0].board_id).catch((err) => {
        if (err instanceof HttpError) return null
        throw err
      })
    : null
  if (!found) throw notFound(`No column ${id}`)
  const { board, project } = found
  const column = (await db.query<ColumnRow>('select * from columns where id = $1', [id])).rows[0]
  return { column, board, project }
}

export async function isMember(db: Q, userId: number, projectId: number): Promise<boolean> {
  return !!(await db.query('select 1 from project_members where project_id = $1 and user_id = $2', [projectId, userId])).rowCount
}

/**
 * The column a status or category names. For a category, the column whose status has the
 * category's name comes first, so "todo" skips a Backlog column left of To do.
 */
export function pickColumn<C extends ColumnRow>(cols: C[], want: { status?: string; category?: Category }): C | undefined {
  if (want.status) return cols.find((c) => statusOf(c.category, c.status) === want.status)
  if (want.category) return cols.find((c) => statusOf(c.category, c.status) === want.category) ?? cols.find((c) => c.category === want.category)
  return undefined
}

export async function columnsOf(db: Q, boardId: number): Promise<ColumnRow[]> {
  return (await db.query<ColumnRow>('select * from columns where board_id = $1 order by position, id', [boardId])).rows
}

const CARD_SELECT = `
  select c.*, p.key as project_key, col.category, col.status as column_status, par.number as parent_number,
         (select count(*) from cards s where s.parent_id = c.id and s.archived_at is null and s.trashed_at is null) as sub_total,
         (select count(*) from cards s join columns sc on sc.id = s.column_id
           where s.parent_id = c.id and s.archived_at is null and s.trashed_at is null and sc.category = 'done') as sub_done,
         (select count(*) from comments cm where cm.card_id = c.id) as comment_count,
         (select count(*) from attachments a where a.card_id = c.id) as attachment_count,
         (select count(*) from checklist_items ci join checklists cl on cl.id = ci.checklist_id where cl.card_id = c.id) as check_total,
         (select count(*) from checklist_items ci join checklists cl on cl.id = ci.checklist_id where cl.card_id = c.id and ci.done) as check_done,
         cov.width as cover_width, cov.height as cover_height
    from cards c
    join projects p on p.id = c.project_id
    join columns col on col.id = c.column_id
    left join cards par on par.id = c.parent_id
    left join attachments cov on cov.id = c.cover_attachment_id`

/** A card the user may see, by key (`SN-12`). 404 for unknown keys and other people's projects. */
export async function cardByKey(db: Q, userId: number, key: string, opts: { lock?: boolean } = {}): Promise<CardRow> {
  const m = CARD_KEY_RE.exec(key)
  if (!m) throw notFound(`No card ${key}`)
  if (opts.lock) {
    await db.query('select c.id from cards c join projects p on p.id = c.project_id where p.key = $1 and c.number = $2 for update of c', [m[1], Number(m[2])])
  }
  const { rows } = await db.query<CardRow>(`${CARD_SELECT} where p.key = $2 and c.number = $3 and ${MEMBER}`, [userId, m[1], Number(m[2])])
  if (!rows[0]) throw notFound(`No card ${key}`)
  return rows[0]
}

export async function cardRows(db: Q, where: string, params: unknown[], order = 'c.position, c.id'): Promise<CardRow[]> {
  return (await db.query<CardRow>(`${CARD_SELECT} where ${where} order by ${order}`, params)).rows
}

export async function people(db: Q, ids: Iterable<number>): Promise<Map<number, Person>> {
  const list = [...new Set(ids)]
  const map = new Map<number, Person>()
  if (!list.length) return map
  const { rows } = await db.query<UserRow>('select * from users where id = any($1::int[])', [list])
  for (const r of rows) map.set(r.id, toPerson(r))
  return map
}

interface LinkRow {
  id: number
  card_id: number
  kind: Link['kind']
  ref: string
  url: string | null
  title: string | null
  created_by: number
  via: string | null
  created_at: Date
}

export function toLink(r: LinkRow, cardKey: string, who: Map<number, Person>): Link {
  return {
    id: r.id,
    cardKey,
    kind: r.kind,
    ref: r.ref,
    // The API takes only http(s); a row written past it (an import) must not hand a browser anything else.
    url: isHttpUrl(r.url) ? r.url : null,
    title: r.title,
    createdBy: who.get(r.created_by)!,
    via: r.via,
    createdAt: r.created_at.toISOString(),
  }
}

export async function linkRows(db: Q, cardIds: number[]): Promise<LinkRow[]> {
  if (!cardIds.length) return []
  return (await db.query<LinkRow>('select * from links where card_id = any($1::int[]) order by id', [cardIds])).rows
}

/** Turns card rows into API cards, loading people and links in two queries for the whole list. */
export async function toCards(db: Q, rows: CardRow[]): Promise<Card[]> {
  const links = await linkRows(db, rows.map((r) => r.id))
  const who = await people(db, [
    ...rows.flatMap((r) => (r.assignee_id ? [r.created_by, r.assignee_id] : [r.created_by])),
    ...links.map((l) => l.created_by),
  ])
  const byCard = new Map<number, LinkRow[]>()
  for (const l of links) byCard.set(l.card_id, [...(byCard.get(l.card_id) ?? []), l])
  return rows.map((r) => {
    const key = `${r.project_key}-${r.number}`
    return {
      key,
      number: r.number,
      projectKey: r.project_key,
      boardId: r.board_id,
      columnId: r.column_id,
      category: r.category,
      status: statusOf(r.category, r.column_status),
      position: r.position,
      title: r.title,
      description: r.description,
      priority: r.priority,
      labels: r.labels,
      assignee: r.assignee_id ? (who.get(r.assignee_id) ?? null) : null,
      due: r.due,
      parentKey: r.parent_number ? `${r.project_key}-${r.parent_number}` : null,
      subtasks: { total: r.sub_total, done: r.sub_done },
      checklist: { total: r.check_total, done: r.check_done },
      commentCount: r.comment_count,
      attachmentCount: r.attachment_count,
      cover: r.cover_attachment_id
        ? { attachmentId: r.cover_attachment_id, url: contentUrl(r.cover_attachment_id), width: r.cover_width, height: r.cover_height }
        : null,
      links: (byCard.get(r.id) ?? []).map((l) => toLink(l, key, who)),
      createdBy: who.get(r.created_by)!,
      createdAt: r.created_at.toISOString(),
      updatedAt: r.updated_at.toISOString(),
      archived: r.archived_at !== null,
      trashed: r.trashed_at !== null,
    }
  })
}

export async function toCard(db: Q, row: CardRow): Promise<Card> {
  return (await toCards(db, [row]))[0]
}

export async function cardDetail(db: Q, row: CardRow, userId: number): Promise<CardDetail> {
  const card = await toCard(db, row)
  let parent: CardDetail['parent'] = null
  if (row.parent_id) {
    const [p] = await cardRows(db, 'c.id = $1', [row.parent_id])
    if (p) parent = { key: `${p.project_key}-${p.number}`, title: p.title, category: p.category, status: statusOf(p.category, p.column_status) }
  }
  const children = await toCards(db, await cardRows(db, `c.parent_id = $1 and ${ACTIVE('c')}`, [row.id]))
  const followerRows = (await db.query<UserRow>('select u.* from card_followers f join users u on u.id = f.user_id where f.card_id = $1 order by u.name, u.id', [row.id])).rows
  return {
    ...card,
    parent,
    children,
    attachments: await attachmentsOf(db, row.id, card.key),
    checklists: await checklistsOf(db, row.id, card.key),
    followers: followerRows.map(toPerson),
    following: followerRows.some((u) => u.id === userId),
  }
}

export const contentUrl = (id: number) => `/api/v1/attachments/${id}/content`

export interface AttachmentRow {
  id: number
  card_id: number
  name: string
  content_type: string
  size: number
  storage_key: string
  width: number | null
  height: number | null
  created_by: number
  via: string | null
  created_at: Date
}

export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']

export function toAttachment(r: AttachmentRow, cardKey: string, who: Map<number, Person>): Attachment {
  return {
    id: r.id,
    cardKey,
    name: r.name,
    contentType: r.content_type,
    size: r.size,
    width: r.width,
    height: r.height,
    image: IMAGE_TYPES.includes(r.content_type),
    url: contentUrl(r.id),
    createdBy: who.get(r.created_by)!,
    via: r.via,
    createdAt: r.created_at.toISOString(),
  }
}

export async function attachmentsOf(db: Q, cardId: number, cardKey: string): Promise<Attachment[]> {
  const rows = (await db.query<AttachmentRow>('select * from attachments where card_id = $1 order by id', [cardId])).rows
  const who = await people(db, rows.map((r) => r.created_by))
  return rows.map((r) => toAttachment(r, cardKey, who))
}

export async function checklistsOf(db: Q, cardId: number, cardKey: string, only?: number): Promise<Checklist[]> {
  const lists = (await db.query<{ id: number; name: string; position: number }>(
    `select * from checklists where card_id = $1 ${only ? 'and id = $2' : ''} order by position, id`,
    only ? [cardId, only] : [cardId],
  )).rows
  if (!lists.length) return []
  const items = (await db.query<{ id: number; checklist_id: number; text: string; done: boolean; position: number }>(
    'select * from checklist_items where checklist_id = any($1::int[]) order by position, id',
    [lists.map((l) => l.id)],
  )).rows
  return lists.map((l) => ({
    id: l.id,
    cardKey,
    name: l.name,
    position: l.position,
    items: items.filter((i) => i.checklist_id === l.id).map((i) => ({ id: i.id, checklistId: l.id, text: i.text, done: i.done, position: i.position })),
  }))
}

// --- projects, members, comments ------------------------------------------------------------------

export async function projectsWithBoards(db: Q, userId: number, key?: string): Promise<ProjectWithBoards[]> {
  const params: unknown[] = [userId]
  let filter = ''
  if (key) {
    params.push(key)
    filter = ' and p.key = $2'
  }
  const projects = (await db.query<ProjectRow>(`select p.* from projects p where ${MEMBER}${filter} order by p.name, p.id`, params)).rows
  if (!projects.length) return []
  const boards = (await db.query<BoardRow>('select * from boards where project_id = any($1::int[]) order by position, id', [projects.map((p) => p.id)])).rows
  return projects.map((p) => ({ ...toProject(p), boards: boards.filter((b) => b.project_id === p.id).map((b) => toBoard(b, p.key)) }))
}

export async function members(db: Q, projectId: number): Promise<Person[]> {
  const { rows } = await db.query<UserRow>(
    'select u.* from project_members m join users u on u.id = m.user_id where m.project_id = $1 order by u.name, u.id',
    [projectId],
  )
  return rows.map(toPerson)
}

export async function labels(db: Q, projectId: number): Promise<string[]> {
  const { rows } = await db.query<{ label: string }>(
    'select distinct unnest(labels) as label from cards where project_id = $1 and archived_at is null and trashed_at is null order by 1',
    [projectId],
  )
  return rows.map((r) => r.label)
}

export interface CommentRow {
  id: number
  card_id: number
  author_id: number
  via: string | null
  body: string
  created_at: Date
  updated_at: Date
}

export function toComment(r: CommentRow, cardKey: string, who: Map<number, Person>): Comment {
  return {
    id: r.id,
    cardKey,
    body: r.body,
    author: who.get(r.author_id)!,
    via: r.via,
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
  }
}

/** Rewrites positions 0..n-1 in the given order. */
export async function writeOrder(tx: Q, table: 'cards' | 'columns' | 'boards' | 'checklists' | 'checklist_items', ids: number[]): Promise<void> {
  if (!ids.length) return
  await tx.query(
    `update ${table} t set position = x.ord - 1 from unnest($1::int[]) with ordinality as x(id, ord) where t.id = x.id and t.position <> x.ord - 1`,
    [ids],
  )
}

/** Inserts id into list at index (clamped; undefined means the end). */
export function insertAt(list: number[], id: number, index: number | undefined): number[] {
  const out = list.filter((x) => x !== id)
  const i = index === undefined ? out.length : Math.max(0, Math.min(index, out.length))
  out.splice(i, 0, id)
  return out
}
