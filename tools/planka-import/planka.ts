// Turns the tables of a Planka 2.x dump into an import plan: what schnipsel gets, in which order,
// with Planka ids kept as strings (they are 64-bit and do not fit a JS number).
import type { Category } from '../../shared/api.ts'
import { sniffImage } from '../../server/files.ts'
import { utc, type Row, type Tables } from './dump.ts'

/** Stands for a Planka user that was deleted (Planka sets the reference to null). */
export const DELETED = 'deleted'

export interface PlanUser {
  plankaId: string
  email: string | null
  username: string
  name: string
}

export interface PlanColumn {
  plankaId: string
  name: string
  category: Category
  position: number
  createdAt: Date
}

export interface PlanBoard {
  plankaId: string
  name: string
  position: number
  createdAt: Date
  columns: PlanColumn[]
}

export interface PlanAttachment {
  plankaId: string
  name: string
  /** Relative to the attachments directory: `<uploadedFileId>/<filename>`. */
  file: string
  mimeType: string | null
  createdBy: string
  createdAt: Date
}

/** An image pasted into a description or comment, which Planka keeps as a data: URI in the text. */
export interface PlanInline {
  /** Stands in the text where the image URL goes, until the import knows the attachment id. */
  token: string
  name: string
  mimeType: string
  bytes: Buffer
  createdBy: string
  createdAt: Date
}

export interface PlanLink {
  url: string
  title: string
  createdBy: string
  createdAt: Date
}

export interface PlanChecklist {
  name: string
  createdAt: Date
  items: { text: string; done: boolean }[]
}

export interface PlanComment {
  author: string
  body: string
  createdAt: Date
  updatedAt: Date
}

export interface PlanCard {
  plankaId: string
  number: number
  boardId: string
  columnId: string
  position: number
  title: string
  description: string
  labels: string[]
  assignee: string | null
  due: string | null
  createdBy: string
  createdAt: Date
  updatedAt: Date
  state: { kind: 'archived' | 'trashed'; at: Date; by: string } | null
  cover: string | null
  followers: string[]
  attachments: PlanAttachment[]
  inline: PlanInline[]
  links: PlanLink[]
  checklists: PlanChecklist[]
  comments: PlanComment[]
}

// Planka's editor writes the base64 with markdown escapes (`\+`) and hard line breaks in it.
const INLINE_RE = /!\[([^\]]*)\]\(data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\\\s]+)\)/g

/** Takes data: images out of markdown and puts a token where their URL was. */
function extractInline(text: string, into: PlanInline[], createdBy: string, createdAt: Date): string {
  return text.replace(INLINE_RE, (m, alt: string, mimeType: string, data: string) => {
    const bytes = Buffer.from(data.replace(/[\\\s]/g, ''), 'base64')
    // Text that only looks like an image stays as it is.
    if (!sniffImage(bytes)) return m
    const token = `planka-inline:${into.length}`
    into.push({ token, name: (alt.trim() || 'image').slice(0, 255), mimeType, bytes, createdBy, createdAt })
    return `![${alt}](${token})`
  })
}

/** Puts the attachment URLs in place of the tokens. */
export function fillInline(text: string, urls: Map<string, string>): string {
  return text.replace(/\]\((planka-inline:\d+)\)/g, (m, token: string) => (urls.has(token) ? `](${urls.get(token)})` : m))
}

export interface PlanProject {
  plankaId: string
  key: string
  name: string
  description: string
  createdAt: Date
  /** Who the project-level events are recorded for. */
  actor: string
  members: string[]
  boards: PlanBoard[]
  cards: PlanCard[]
}

export interface Plan {
  users: PlanUser[]
  projects: PlanProject[]
  /** What the source holds, for the count check after the import. */
  source: Counts
  /** Things in the dump the import leaves out, with how many. */
  skipped: Record<string, number>
  /** Things the import changes on the way, for the summary. */
  notes: string[]
}

export interface Counts {
  projects: number
  boards: number
  columns: number
  cards: number
  archived: number
  trashed: number
  attachments: number
  links: number
  covers: number
  checklists: number
  checklistItems: number
  checklistItemsDone: number
  cardLabels: number
  assignees: number
  followers: number
  comments: number
}

const need = (r: Row, k: string): string => {
  const v = r[k]
  if (v === null || v === undefined) throw new Error(`Missing ${k} in ${JSON.stringify(r)}`)
  return v
}
const num = (v: string | null) => (v === null ? 0 : Number(v))
const time = (v: string | null) => utc(v) ?? new Date(0)
const byPosition = (a: Row, b: Row) => num(a.position) - num(b.position) || cmpId(a.id, b.id)
const cmpId = (a: string | null, b: string | null) => (BigInt(a ?? 0) < BigInt(b ?? 0) ? -1 : BigInt(a ?? 0) > BigInt(b ?? 0) ? 1 : 0)
const byCreated = (a: Row, b: Row) => time(a.created_at).getTime() - time(b.created_at).getTime() || cmpId(a.id, b.id)
const user = (id: string | null) => id ?? DELETED

function groupBy(rows: Row[], key: string): Map<string, Row[]> {
  const m = new Map<string, Row[]>()
  for (const r of rows) {
    const k = r[key]
    if (k === null) continue
    m.set(k, [...(m.get(k) ?? []), r])
  }
  return m
}

export interface PlanOptions {
  /** Planka project name -> schnipsel key. With one project, the key under '' applies to it. */
  keys: Map<string, string>
}

export function buildPlan(t: Tables, opts: PlanOptions): Plan {
  const table = (name: string) => t.get(name) ?? []
  if (!t.has('card') || !t.has('list') || !t.has('user_account')) throw new Error('This does not look like a Planka 2.x dump (no card, list or user_account table)')

  const projectsRows = [...table('project')].sort(byCreated)
  const boardsByProject = groupBy(table('board'), 'project_id')
  const listsByBoard = groupBy(table('list'), 'board_id')
  const listById = new Map(table('list').map((l) => [need(l, 'id'), l]))
  const cardsByBoard = groupBy(table('card'), 'board_id')
  const labelById = new Map(table('label').map((l) => [need(l, 'id'), l]))
  const labelsByCard = groupBy(table('card_label'), 'card_id')
  const membersByCard = groupBy(table('card_membership'), 'card_id')
  const subsByCard = groupBy(table('card_subscription'), 'card_id')
  const attachmentsByCard = groupBy(table('attachment'), 'card_id')
  const taskListsByCard = groupBy(table('task_list'), 'card_id')
  const tasksByList = groupBy(table('task'), 'task_list_id')
  const commentsByCard = groupBy(table('comment'), 'card_id')
  const actionsByCard = groupBy(table('action'), 'card_id')
  const cardById = new Map(table('card').map((c) => [need(c, 'id'), c]))

  const keyFor = (name: string): string => {
    const k = opts.keys.get(name) ?? (projectsRows.length === 1 ? opts.keys.get('') : undefined)
    if (!k) throw new Error(`No key for the Planka project "${name}". Pass --key ${projectsRows.length === 1 ? 'KEY' : `"${name}=KEY"`}.`)
    return k
  }

  let usedDeleted = false
  const projects: PlanProject[] = projectsRows.map((p) => {
    const projectId = need(p, 'id')
    const boardRows = [...(boardsByProject.get(projectId) ?? [])].sort(byPosition)
    const boards: PlanBoard[] = []
    const cards: PlanCard[] = []
    const people = new Set<string>()

    for (const [bi, b] of boardRows.entries()) {
      const boardId = need(b, 'id')
      const lists = listsByBoard.get(boardId) ?? []
      // Planka's own lists are active or closed; archive and trash are special lists without a place.
      const shown = lists.filter((l) => l.type === 'active' || l.type === 'closed').sort(byPosition)
      const firstActive = shown.find((l) => l.type === 'active')
      const columns: PlanColumn[] = shown.map((l, i) => ({
        plankaId: need(l, 'id'),
        name: l.name ?? (l.type === 'closed' ? 'Done' : 'List'),
        category: l.type === 'closed' ? 'done' : l === firstActive ? 'todo' : 'doing',
        position: i,
        createdAt: time(l.created_at),
      }))
      if (!columns.length) {
        // A board with nothing but archive and trash still needs one column for those cards.
        columns.push({ plankaId: `board:${boardId}`, name: 'To do', category: 'todo', position: 0, createdAt: time(b.created_at) })
      }
      boards.push({ plankaId: boardId, name: b.name ?? 'Board', position: bi, createdAt: time(b.created_at), columns })
      const columnIds = new Set(columns.map((c) => c.plankaId))

      for (const c of cardsByBoard.get(boardId) ?? []) {
        const cardId = need(c, 'id')
        const list = listById.get(need(c, 'list_id'))
        if (!list) throw new Error(`Card ${cardId} is in an unknown list`)
        let columnId: string
        let state: PlanCard['state'] = null
        if (list.type === 'archive' || list.type === 'trash') {
          const kind = list.type === 'archive' ? 'archived' : 'trashed'
          // Where it was before it went to the archive or trash; the first column otherwise.
          columnId = c.prev_list_id && columnIds.has(c.prev_list_id) ? c.prev_list_id : columns[0].plankaId
          const move = [...(actionsByCard.get(cardId) ?? [])]
            .filter((a) => a.type === 'moveCard' && JSON.parse(a.data ?? '{}')?.toList?.type === list.type)
            .sort(byCreated)
            .at(-1)
          state = { kind, at: utc(c.list_changed_at) ?? utc(move?.created_at ?? null) ?? time(c.updated_at ?? c.created_at), by: user(move ? move.user_id : c.creator_user_id) }
        } else columnId = need(list, 'id')

        const labels = [...(labelsByCard.get(cardId) ?? [])]
          .map((cl) => labelById.get(need(cl, 'label_id')))
          .filter((l): l is Row => !!l && !!l.name?.trim())
          .sort(byPosition)
          .map((l) => l.name!.trim().slice(0, 50))
        const members = [...(membersByCard.get(cardId) ?? [])].sort(byCreated).map((m) => need(m, 'user_id'))
        const subscribers = (subsByCard.get(cardId) ?? []).map((s) => need(s, 'user_id'))

        const attachments: PlanAttachment[] = []
        const links: PlanLink[] = []
        for (const a of [...(attachmentsByCard.get(cardId) ?? [])].sort(byCreated)) {
          const data = JSON.parse(a.data ?? '{}') as { uploadedFileId?: string; filename?: string; mimeType?: string; url?: string }
          if (a.type === 'link') {
            if (data.url) links.push({ url: data.url, title: a.name ?? data.url, createdBy: user(a.creator_user_id), createdAt: time(a.created_at) })
            continue
          }
          if (!data.uploadedFileId || !data.filename) throw new Error(`Attachment ${a.id} has no uploadedFileId or filename`)
          attachments.push({
            plankaId: need(a, 'id'),
            name: (a.name ?? data.filename).slice(0, 255),
            file: `${data.uploadedFileId}/${data.filename}`,
            mimeType: data.mimeType ?? null,
            createdBy: user(a.creator_user_id),
            createdAt: time(a.created_at),
          })
        }

        const checklists: PlanChecklist[] = [...(taskListsByCard.get(cardId) ?? [])].sort(byPosition).map((tl) => ({
          name: tl.name ?? 'Checklist',
          createdAt: time(tl.created_at),
          items: [...(tasksByList.get(need(tl, 'id')) ?? [])].sort(byPosition).map((task) => ({
            text: task.name ?? cardById.get(task.linked_card_id ?? '')?.name ?? '',
            done: task.is_completed === 't',
          })),
        }))

        const inline: PlanInline[] = []
        const description = extractInline(c.description ?? '', inline, user(c.creator_user_id), time(c.created_at))
        const comments: PlanComment[] = [...(commentsByCard.get(cardId) ?? [])].sort(byCreated).map((cm) => ({
          author: user(cm.user_id),
          body: extractInline(cm.text ?? '', inline, user(cm.user_id), time(cm.created_at)),
          createdAt: time(cm.created_at),
          updatedAt: time(cm.updated_at ?? cm.created_at),
        }))

        const cover = c.cover_attachment_id && attachments.some((a) => a.plankaId === c.cover_attachment_id) ? c.cover_attachment_id : null
        const createdBy = user(c.creator_user_id)
        const card: PlanCard = {
          plankaId: cardId,
          number: 0,
          boardId,
          columnId,
          position: num(c.position),
          title: (c.name ?? '').trim() || 'Untitled',
          description,
          labels: [...new Set(labels)],
          assignee: members[0] ?? null,
          due: c.due_date ? utc(c.due_date)!.toISOString().slice(0, 10) : null,
          createdBy,
          createdAt: time(c.created_at),
          updatedAt: time(c.updated_at ?? c.created_at),
          state,
          cover,
          // Card members and subscribers: both are Planka's "tell me about this card".
          followers: [...new Set([...members, ...subscribers])],
          attachments,
          inline,
          links,
          checklists,
          comments,
        }
        cards.push(card)
        for (const u of [createdBy, ...members, ...subscribers, ...attachments.map((a) => a.createdBy), ...links.map((l) => l.createdBy), ...comments.map((x) => x.author)]) people.add(u)
        if (state) people.add(state.by)
      }
    }

    // Oldest card first: SN-1 is the oldest card of the project.
    cards.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || cmpId(a.plankaId, b.plankaId))
    cards.forEach((c, i) => (c.number = i + 1))

    const boardIds = new Set(boardRows.map((b) => b.id))
    for (const m of table('board_membership')) if (boardIds.has(m.board_id)) people.add(need(m, 'user_id'))
    const managers = table('project_manager').filter((m) => m.project_id === projectId).sort(byCreated).map((m) => need(m, 'user_id'))
    for (const m of managers) people.add(m)
    if (people.has(DELETED)) usedDeleted = true
    people.delete(DELETED)
    const actor = managers[0] ?? [...people][0] ?? DELETED
    if (actor === DELETED) usedDeleted = true

    return {
      plankaId: projectId,
      key: keyFor(p.name ?? ''),
      name: p.name ?? 'Planka',
      description: p.description ?? '',
      createdAt: time(p.created_at),
      actor,
      members: [...people],
      boards,
      cards,
    }
  })

  const users: PlanUser[] = table('user_account').map((u) => ({
    plankaId: need(u, 'id'),
    email: u.email?.trim().toLowerCase() || null,
    username: u.username ?? u.email?.split('@')[0] ?? `planka-${u.id}`,
    name: u.name ?? u.username ?? 'Planka user',
  }))
  if (usedDeleted) users.push({ plankaId: DELETED, email: null, username: 'deleted-planka-user', name: 'Deleted Planka user' })

  const all = projects.flatMap((p) => p.cards)
  const source: Counts = {
    projects: projects.length,
    boards: projects.reduce((n, p) => n + p.boards.length, 0),
    columns: projects.reduce((n, p) => n + p.boards.reduce((m, b) => m + b.columns.length, 0), 0),
    cards: table('card').length,
    archived: all.filter((c) => c.state?.kind === 'archived').length,
    trashed: all.filter((c) => c.state?.kind === 'trashed').length,
    // Images pasted into text become attachments too.
    attachments: table('attachment').filter((a) => a.type !== 'link').length + all.reduce((n, c) => n + c.inline.length, 0),
    links: all.reduce((n, c) => n + c.links.length, 0),
    covers: table('card').filter((c) => c.cover_attachment_id !== null).length,
    checklists: table('task_list').length,
    checklistItems: table('task').length,
    checklistItemsDone: table('task').filter((x) => x.is_completed === 't').length,
    // A label without a name has nothing to carry over.
    cardLabels: table('card_label').filter((cl) => labelById.get(cl.label_id ?? '')?.name?.trim()).length,
    assignees: all.filter((c) => c.assignee).length,
    followers: all.reduce((n, c) => n + c.followers.length, 0),
    comments: table('comment').length,
  }

  const inlineCount = all.reduce((n, c) => n + c.inline.length, 0)
  const notes = inlineCount ? [`${inlineCount} images pasted into descriptions or comments become attachments`] : []
  const skipped: Record<string, number> = {}
  const skip = (what: string, n: number) => n && (skipped[what] = n)
  skip('label colours (schnipsel labels are names only)', table('label').length)
  skip('custom fields', table('custom_field').length + table('custom_field_value').length)
  skip('task assignees', table('task').filter((x) => x.assignee_user_id !== null).length)
  skip('stopwatches', table('card').filter((c) => c.stopwatch !== null).length)
  skip('due-date done flags', table('card').filter((c) => c.is_due_completed === 't').length)
  skip('history entries (Planka actions)', table('action').length)
  skip('notifications', table('notification').length)
  skip('webhooks', table('webhook').length)
  skip('background images', table('background_image').length)
  return { users, projects, source, skipped, notes }
}
