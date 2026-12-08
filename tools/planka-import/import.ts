// Writes an import plan into schnipsel through the server's own pieces: the same tables, the same
// file store and the same event log as the API. It writes directly instead of calling the API
// because the API stamps every write with the caller and the current time, and the import has to
// keep who wrote each card and comment, and when.
import { readFile } from 'node:fs/promises'
import { resolve, sep } from 'node:path'
import type pg from 'pg'
import type { Card, EventPayload } from '../../shared/api.ts'
import { toPerson, type Auth, type UserRow } from '../../server/auth.ts'
import { withTx, type Db } from '../../server/db.ts'
import { Bus, emit, type EventTarget } from '../../server/events.ts'
import { imageSize, MAX_UPLOAD, removeFile, sniffImage, storeFile } from '../../server/files.ts'
import {
  cardRows,
  checklistsOf,
  contentUrl,
  IMAGE_TYPES,
  toAttachment,
  toBoard,
  toCard,
  toColumn,
  toComment,
  toLink,
  toProject,
  type AttachmentRow,
  type BoardRow,
  type ColumnRow,
  type CommentRow,
  type ProjectRow,
} from '../../server/repo.ts'
import { fillInline, type Counts, type Plan, type PlanCard, type PlanUser } from './planka.ts'

/** Shown as `via` on every event the import records. */
export const VIA = 'planka-import'
/** Users the import creates get this `sub` prefix until `bind` ties them to a real login. */
export const PLACEHOLDER = 'planka:'

export interface ImportOptions {
  db: Db
  dataDir: string
  /** Planka's attachment directory, the one that holds `<uploadedFileId>/<filename>`. */
  files: string
  /** email -> OIDC sub, for people who have not logged in to schnipsel yet but whose sub is known. */
  subs: Map<string, string>
  /** Import next to existing projects (keys must still be free). Default: refuse any existing project. */
  allowExisting: boolean
  log: (line: string) => void
}

/** The import ran but its counts differ from Planka's; nothing was committed. */
export class CountMismatch extends Error {
  target: Counts
  constructor(target: Counts) {
    super('Counts differ from the source; the import was rolled back')
    this.target = target
  }
}

export interface ImportResult {
  users: { planka: string; schnipsel: string; how: 'email' | 'sub' | 'created' }[]
  target: Counts
}

export async function runImport(plan: Plan, o: ImportOptions): Promise<ImportResult> {
  const stored: string[] = []
  const bus = new Bus()
  try {
    return await withTx(o.db, async (tx, after) => {
      await tx.query('lock table projects in exclusive mode')
      const existing = (await tx.query<{ key: string }>('select key from projects order by key')).rows.map((r) => r.key)
      if (existing.length && !o.allowExisting) {
        throw new Error(`The target already has projects (${existing.join(', ')}). Import into an empty schnipsel, or pass --allow-existing.`)
      }
      for (const p of plan.projects) if (existing.includes(p.key)) throw new Error(`Project key ${p.key} is taken`)
      const notesBefore = (await tx.query<{ n: number }>('select count(*) as n from notifications')).rows[0].n

      const { users, report } = await resolveUsers(tx, plan.users, o.subs)
      const auth = (plankaId: string): Auth => {
        const user = users.get(plankaId)
        if (!user) throw new Error(`Planka user ${plankaId} is referenced but not in user_account`)
        return { user, via: VIA, kind: 'token' }
      }
      const uid = (plankaId: string) => auth(plankaId).user.id

      /** emit(), then dates the event to when it happened in Planka. */
      const record = async (by: string, target: EventTarget, at: Date, payload: EventPayload) => {
        const ev = await emit(tx, after, bus, auth(by), target, payload)
        await tx.query('update events set at = $2 where id = $1', [ev.id, at])
      }

      const projectIds: number[] = []
      for (const p of plan.projects) {
        o.log(`project ${p.key}: ${p.cards.length} cards`)
        const project = (await tx.query<ProjectRow>(
          'insert into projects (key, name, description, next_number, created_at) values ($1, $2, $3, $4, $5) returning *',
          [p.key, p.name, p.description, p.cards.length + 1, p.createdAt],
        )).rows[0]
        projectIds.push(project.id)
        const ptarget = { projectId: project.id, projectKey: project.key }
        await record(p.actor, ptarget, p.createdAt, { type: 'project.created', project: toProject(project) })
        for (const m of p.members) {
          await tx.query('insert into project_members (project_id, user_id, added_at) values ($1, $2, $3)', [project.id, uid(m), p.createdAt])
          await record(p.actor, ptarget, p.createdAt, { type: 'member.added', person: toPerson(users.get(m)!) })
        }

        const boardIds = new Map<string, number>()
        const columnIds = new Map<string, number>()
        for (const b of p.boards) {
          const board = (await tx.query<BoardRow>(
            'insert into boards (project_id, name, position, created_at) values ($1, $2, $3, $4) returning *',
            [project.id, b.name, b.position, b.createdAt],
          )).rows[0]
          boardIds.set(b.plankaId, board.id)
          const btarget = { ...ptarget, boardId: board.id }
          await record(p.actor, btarget, b.createdAt, { type: 'board.created', board: toBoard(board, project.key) })
          for (const c of b.columns) {
            const col = (await tx.query<ColumnRow>(
              'insert into columns (board_id, name, category, status, position) values ($1, $2, $3, $3, $4) returning *',
              [board.id, c.name, c.category, c.position],
            )).rows[0]
            columnIds.set(c.plankaId, col.id)
            await record(p.actor, btarget, c.createdAt, { type: 'column.created', column: toColumn(col) })
          }
        }

        const positions = positionsOf(p.cards)
        for (const c of p.cards) {
          await importCard(c, {
            tx,
            record,
            uid,
            users,
            projectId: project.id,
            projectKey: project.key,
            boardId: boardIds.get(c.boardId)!,
            columnId: columnIds.get(c.columnId)!,
            position: positions.get(c.plankaId)!,
            dataDir: o.dataDir,
            files: o.files,
            stored,
          })
        }
      }

      const notesAfter = (await tx.query<{ n: number }>('select count(*) as n from notifications')).rows[0].n
      if (notesAfter !== notesBefore) throw new Error(`The import would notify people (${notesAfter - notesBefore} notifications)`)
      const target = await countTarget(tx, projectIds)
      // A count that differs rolls the whole import back.
      if (mismatches(plan.source, target).length) throw new CountMismatch(target)
      return { users: report, target }
    })
  } catch (err) {
    for (const key of stored) await removeFile(o.dataDir, key)
    throw err
  }
}

interface CardCtx {
  tx: pg.PoolClient
  record: (by: string, target: EventTarget, at: Date, payload: EventPayload) => Promise<void>
  uid: (plankaId: string) => number
  users: Map<string, UserRow>
  projectId: number
  projectKey: string
  boardId: number
  columnId: number
  position: number
  dataDir: string
  files: string
  stored: string[]
}

async function importCard(c: PlanCard, x: CardCtx): Promise<void> {
  const { tx, record, uid } = x
  const key = `${x.projectKey}-${c.number}`
  const target = { projectId: x.projectId, projectKey: x.projectKey, boardId: x.boardId, cardKey: key }
  // Pasted images get their attachment ids up front, so the text has its final URLs from the start.
  const inlineIds = new Map<string, number>()
  const inlineUrls = new Map<string, string>()
  for (const im of c.inline) {
    const n = (await tx.query<{ id: number }>(`select nextval(pg_get_serial_sequence('attachments', 'id'))::int as id`)).rows[0].id
    inlineIds.set(im.token, n)
    inlineUrls.set(im.token, contentUrl(n))
  }
  const id = (await tx.query<{ id: number }>(
    `insert into cards (project_id, number, board_id, column_id, position, title, description, labels, assignee_id, due, created_by, created_at, updated_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $12) returning id`,
    [x.projectId, c.number, x.boardId, x.columnId, x.position, c.title, fillInline(c.description, inlineUrls), c.labels, c.assignee ? uid(c.assignee) : null, c.due, uid(c.createdBy), c.createdAt],
  )).rows[0].id
  const card = async (): Promise<Card> => toCard(tx, (await cardRows(tx, 'c.id = $1', [id]))[0])
  await record(c.createdBy, target, c.createdAt, { type: 'card.created', card: await card() })

  const who = new Map([...x.users.values()].map((u) => [u.id, toPerson(u)]))
  const attachmentIds = new Map<string, number>()
  const files = [
    ...c.attachments.map((a) => ({ ...a, id: null as number | null, read: () => readAttachment(x.files, a.file) })),
    ...c.inline.map((im) => ({ ...im, plankaId: im.token, id: inlineIds.get(im.token)!, read: async () => im.bytes })),
  ].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
  for (const a of files) {
    const bytes = await a.read()
    if (bytes.length > MAX_UPLOAD) throw new Error(`Attachment ${a.name} is larger than ${MAX_UPLOAD} bytes`)
    // The bytes decide whether it is an image, as they do for an upload.
    const sniffed = sniffImage(bytes)
    let type = (a.mimeType ?? 'application/octet-stream').toLowerCase()
    if (IMAGE_TYPES.includes(type) && sniffed !== type) type = sniffed ?? 'application/octet-stream'
    else if (sniffed && !IMAGE_TYPES.includes(type)) type = sniffed
    if (!/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(type)) type = 'application/octet-stream'
    const size = IMAGE_TYPES.includes(type) ? imageSize(bytes) : null
    const storageKey = await storeFile(x.dataDir, bytes)
    x.stored.push(storageKey)
    const row = (await tx.query<AttachmentRow>(
      `insert into attachments (id, card_id, name, content_type, size, storage_key, width, height, created_by, via, created_at)
       values (coalesce($11, nextval(pg_get_serial_sequence('attachments', 'id'))), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning *`,
      [id, a.name, type, bytes.length, storageKey, size?.width ?? null, size?.height ?? null, uid(a.createdBy), VIA, a.createdAt, a.id],
    )).rows[0]
    attachmentIds.set(a.plankaId, row.id)
    await record(a.createdBy, target, a.createdAt, { type: 'attachment.added', attachment: toAttachment(row, key, who) })
  }
  if (c.cover) await tx.query('update cards set cover_attachment_id = $2 where id = $1', [id, attachmentIds.get(c.cover)])

  for (const l of c.links) {
    const { rows } = await tx.query(
      `insert into links (card_id, kind, ref, url, title, created_by, via, created_at) values ($1, 'url', $2, $2, $3, $4, $5, $6)
       on conflict do nothing returning *`,
      [id, l.url, l.title, uid(l.createdBy), VIA, l.createdAt],
    )
    if (rows[0]) await record(l.createdBy, target, l.createdAt, { type: 'link.added', link: toLink(rows[0], key, who) })
  }

  for (const [i, cl] of c.checklists.entries()) {
    const listId = (await tx.query<{ id: number }>('insert into checklists (card_id, name, position) values ($1, $2, $3) returning id', [id, cl.name, i])).rows[0].id
    for (const [j, item] of cl.items.entries()) {
      await tx.query('insert into checklist_items (checklist_id, text, done, position) values ($1, $2, $3, $4)', [listId, item.text, item.done, j])
    }
    const [checklist] = await checklistsOf(tx, id, key, listId)
    await record(c.createdBy, target, cl.createdAt, { type: 'checklist.created', checklist })
  }

  for (const cm of c.comments) {
    const row = (await tx.query<CommentRow>(
      'insert into comments (card_id, author_id, via, body, created_at, updated_at) values ($1, $2, $3, $4, $5, $6) returning *',
      [id, uid(cm.author), VIA, fillInline(cm.body, inlineUrls), cm.createdAt, cm.updatedAt],
    )).rows[0]
    await record(cm.author, target, cm.createdAt, { type: 'comment.created', comment: toComment(row, key, who) })
  }

  if (c.state) {
    await tx.query(`update cards set ${c.state.kind === 'archived' ? 'archived_at' : 'trashed_at'} = $2 where id = $1`, [id, c.state.at])
    await record(c.state.by, target, c.state.at, { type: c.state.kind === 'archived' ? 'card.archived' : 'card.trashed', card: await card() })
  }
  await tx.query('update cards set updated_at = $2 where id = $1', [id, c.updatedAt])
  // Followers last: emit() notifies followers, and history must not ring anyone's bell.
  for (const f of c.followers) {
    await tx.query('insert into card_followers (card_id, user_id) values ($1, $2) on conflict do nothing', [id, uid(f)])
  }
}

/** Index in the column by Planka's order; cards in the archive or trash go after the visible ones. */
function positionsOf(cards: PlanCard[]): Map<string, number> {
  const byColumn = new Map<string, PlanCard[]>()
  for (const c of cards) byColumn.set(c.columnId, [...(byColumn.get(c.columnId) ?? []), c])
  const out = new Map<string, number>()
  for (const list of byColumn.values()) {
    list
      .sort((a, b) => Number(!!a.state) - Number(!!b.state) || a.position - b.position || a.number - b.number)
      .forEach((c, i) => out.set(c.plankaId, i))
  }
  return out
}

async function readAttachment(dir: string, rel: string): Promise<Buffer> {
  const root = resolve(dir)
  const path = resolve(root, rel)
  if (!path.startsWith(root + sep)) throw new Error(`Attachment path leaves the attachment directory: ${rel}`)
  const bytes = await readFile(path).catch((err: NodeJS.ErrnoException) => {
    throw new Error(`Attachment file missing: ${rel} (${err.code})`)
  })
  return bytes
}

/**
 * Finds each Planka user in schnipsel: by OIDC sub when one was given, else by email among people
 * who have logged in; anyone else becomes a placeholder that `bind` later ties to their login.
 */
async function resolveUsers(tx: pg.PoolClient, planUsers: PlanUser[], subs: Map<string, string>) {
  const users = new Map<string, UserRow>()
  const report: ImportResult['users'] = []
  for (const u of planUsers) {
    const label = u.email ?? u.username
    const sub = u.email ? subs.get(u.email) : undefined
    if (sub) {
      const row = (await tx.query<UserRow>(
        `insert into users (sub, username, name, email) values ($1, $2, $3, $4)
         on conflict (sub) do update set sub = excluded.sub returning *`,
        [sub, u.username, u.name, u.email],
      )).rows[0]
      users.set(u.plankaId, row)
      report.push({ planka: label, schnipsel: row.username, how: 'sub' })
      continue
    }
    if (u.email) {
      const { rows } = await tx.query<UserRow>(`select * from users where lower(email) = $1 and sub not like '${PLACEHOLDER}%' order by id`, [u.email])
      if (rows.length > 1) throw new Error(`${rows.length} schnipsel users have the email ${u.email}; pass --sub ${u.email}=<sub> to pick one`)
      if (rows[0]) {
        users.set(u.plankaId, rows[0])
        report.push({ planka: label, schnipsel: rows[0].username, how: 'email' })
        continue
      }
    }
    const row = (await tx.query<UserRow>(
      `insert into users (sub, username, name, email) values ($1, $2, $3, $4)
       on conflict (sub) do update set sub = excluded.sub returning *`,
      [`${PLACEHOLDER}${u.plankaId}`, u.username, u.name, u.email],
    )).rows[0]
    users.set(u.plankaId, row)
    report.push({ planka: label, schnipsel: row.username, how: 'created' })
  }
  return { users, report }
}

export async function countTarget(db: Db | pg.PoolClient, projectIds: number[]): Promise<Counts> {
  const one = async (sql: string) => (await db.query<{ n: number }>(sql, [projectIds])).rows[0].n
  const cards = 'select id from cards where project_id = any($1::int[])'
  return {
    projects: projectIds.length,
    boards: await one('select count(*) as n from boards where project_id = any($1::int[])'),
    columns: await one('select count(*) as n from columns c join boards b on b.id = c.board_id where b.project_id = any($1::int[])'),
    cards: await one('select count(*) as n from cards where project_id = any($1::int[])'),
    archived: await one('select count(*) as n from cards where project_id = any($1::int[]) and archived_at is not null'),
    trashed: await one('select count(*) as n from cards where project_id = any($1::int[]) and trashed_at is not null'),
    attachments: await one(`select count(*) as n from attachments where card_id in (${cards})`),
    links: await one(`select count(*) as n from links where card_id in (${cards})`),
    covers: await one('select count(*) as n from cards where project_id = any($1::int[]) and cover_attachment_id is not null'),
    checklists: await one(`select count(*) as n from checklists where card_id in (${cards})`),
    checklistItems: await one(`select count(*) as n from checklist_items i join checklists l on l.id = i.checklist_id where l.card_id in (${cards})`),
    checklistItemsDone: await one(`select count(*) as n from checklist_items i join checklists l on l.id = i.checklist_id where i.done and l.card_id in (${cards})`),
    cardLabels: await one('select coalesce(sum(cardinality(labels)), 0)::int as n from cards where project_id = any($1::int[])'),
    assignees: await one('select count(*) as n from cards where project_id = any($1::int[]) and assignee_id is not null'),
    followers: await one(`select count(*) as n from card_followers where card_id in (${cards})`),
    comments: await one(`select count(*) as n from comments where card_id in (${cards})`),
  }
}

/** The rows where source and target disagree. */
export function mismatches(source: Counts, target: Counts): string[] {
  return (Object.keys(source) as (keyof Counts)[]).filter((k) => source[k] !== target[k]).map((k) => `${k}: Planka ${source[k]}, schnipsel ${target[k]}`)
}
