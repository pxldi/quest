// The MCP endpoint (Streamable HTTP, stateless): POST /mcp takes JSON-RPC and answers with JSON.
// Every tool calls the API v1 route handlers in-process with the caller's Auth, so project
// membership, validation and the event log work exactly as they do for REST clients. Results are
// short text that names cards by key.
import type { IncomingMessage } from 'node:http'
import {
  API_BASE,
  LINK_KINDS,
  PRIORITIES,
  STATUS_IDS,
  type Attachment,
  type BoardSnapshot,
  type Card,
  type CardDetail,
  type Checklist,
  type Column,
  type Comment,
  type Person,
  type ProjectWithBoards,
  type SearchResult,
} from '../shared/api.ts'
import { authenticate, type Auth } from './auth.ts'
import { baseUrlFor } from './config.ts'
import { HttpError, readJson, type Reply, type Router } from './http.ts'
import { CORS } from './oauth.ts'
import { addAttachments, type Ctx, type Deps } from './routes.ts'
import { createUploadLink, formatBytes, LINK_MINUTES, markdownFor, MAX_FILES } from './uploads.ts'

const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
/** A file `attach` takes inline as base64. Larger files go through an upload link. */
export const INLINE_MAX = 1024 * 1024
/** Room for an inline file in base64 (4/3 of its size) and the JSON-RPC around it. */
const MAX_MCP_BODY = 2 * 1024 * 1024
const VERSION = process.env.npm_package_version ?? '0.1.0'

const INSTRUCTIONS = `QUEST is a kanban board. Cards have keys like SN-12 (project key, number). Projects hold boards,
boards hold columns, each column is in a category: todo, doing or done. A column also has a finer status
(${STATUS_IDS.join(', ')}) that belongs to one category. Start with \`boards\` to see the
projects and boards, or \`search\`. Everything you change is recorded under the person who connected
you, marked with this connection's name.`

// --- JSON-RPC ----------------------------------------------------------------------------------

interface RpcMessage {
  jsonrpc?: string
  id?: string | number | null
  method?: string
  params?: Record<string, unknown>
}

const rpcError = (id: RpcMessage['id'], code: number, message: string) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } })

/** POST /mcp. Bearer tokens only: a browser session cookie never reaches the tools. */
export async function handleMcp(deps: Deps, api: Router<Ctx>, req: IncomingMessage): Promise<Reply> {
  if (req.method === 'OPTIONS') return { status: 204, headers: { ...CORS } }
  if (req.method !== 'POST') {
    // No server-sent stream: the server never starts a message on its own.
    return { status: 405, headers: { ...CORS, allow: 'POST, OPTIONS' }, body: { error: { code: 'bad_request', message: 'Use POST' } } }
  }
  const auth = await authenticate(deps.db, deps.config, req, { bearerOnly: true })
  if (!auth) {
    const base = baseUrlFor(deps.config, req.headers.host)
    const metadata = `${base}/.well-known/oauth-protected-resource/mcp`
    const error = req.headers.authorization ? ', error="invalid_token"' : ''
    return {
      status: 401,
      headers: { ...CORS, 'www-authenticate': `Bearer resource_metadata="${metadata}"${error}` },
      body: { error: { code: 'unauthorized', message: 'Send an OAuth access token or a personal token' } },
    }
  }
  let payload: unknown
  try {
    payload = await readJson(req, MAX_MCP_BODY)
  } catch (err) {
    return { status: 400, headers: { ...CORS }, body: rpcError(null, -32700, (err as Error).message) }
  }
  const ctx: Ctx = { ...deps, auth }
  const batch = Array.isArray(payload)
  const messages = (batch ? payload : [payload]) as RpcMessage[]
  const answers = []
  for (const m of messages) {
    const answer = await dispatch(ctx, api, m)
    if (answer) answers.push(answer)
  }
  // Notifications and responses from the client get no answer.
  if (!answers.length) return { status: 202, headers: { ...CORS } }
  return { headers: { ...CORS }, body: batch ? answers : answers[0] }
}

async function dispatch(ctx: Ctx, api: Router<Ctx>, m: RpcMessage): Promise<object | null> {
  if (!m || typeof m !== 'object' || typeof m.method !== 'string') {
    return m && typeof m === 'object' && 'id' in m && ('result' in m || 'error' in m) ? null : rpcError(m?.id, -32600, 'Invalid request')
  }
  const isNotification = m.id === undefined
  const reply = (result: unknown) => (isNotification ? null : { jsonrpc: '2.0', id: m.id, result })
  switch (m.method) {
    case 'initialize': {
      const asked = typeof m.params?.protocolVersion === 'string' ? m.params.protocolVersion : ''
      return reply({
        protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'quest', title: 'QUEST', version: VERSION },
        instructions: INSTRUCTIONS,
      })
    }
    case 'ping':
      return reply({})
    case 'tools/list':
      return reply({ tools: TOOLS.map(({ run: _run, ...t }) => t) })
    case 'tools/call': {
      const name = m.params?.name
      const tool = TOOLS.find((t) => t.name === name)
      if (!tool) return isNotification ? null : rpcError(m.id, -32602, `Unknown tool ${String(name)}`)
      const args = (m.params?.arguments ?? {}) as Record<string, unknown>
      try {
        const text = await tool.run(new Api(ctx, api), args)
        return reply({ content: [{ type: 'text', text }] })
      } catch (err) {
        // Tool failures go back to the model as text so it can correct itself.
        let message = 'Internal error'
        if (err instanceof HttpError || err instanceof ToolError) message = err.message
        else console.error('mcp: tool failed', err)
        return reply({ content: [{ type: 'text', text: message }], isError: true })
      }
    }
    default:
      if (isNotification) return null
      return rpcError(m.id, -32601, `Unknown method ${m.method}`)
  }
}

class ToolError extends Error {}

// --- calling the REST handlers in-process -------------------------------------------------------

class Api {
  ctx: Ctx
  router: Router<Ctx>
  constructor(ctx: Ctx, router: Router<Ctx>) {
    this.ctx = ctx
    this.router = router
  }

  async call<T>(method: string, path: string, opts: { query?: Record<string, string | undefined>; body?: unknown } = {}): Promise<T> {
    const url = new URL(`http://local${API_BASE}${path}`)
    for (const [k, v] of Object.entries(opts.query ?? {})) if (v !== undefined) url.searchParams.set(k, v)
    const m = this.router.match(method, url.pathname.slice(API_BASE.length))
    if (!m || m === 'method') throw new Error(`mcp: no route ${method} ${path}`)
    const reply = await m.route.handler(
      { method, url, params: m.params, raw: undefined as unknown as IncomingMessage, json: opts.body ?? (method === 'GET' ? undefined : {}) },
      this.ctx,
    )
    return reply.body as T
  }

  get auth(): Auth {
    return this.ctx.auth
  }
}

const enc = encodeURIComponent

// --- argument helpers ---------------------------------------------------------------------------

function argStr(a: Record<string, unknown>, k: string, required = false): string | undefined {
  const v = a[k]
  if (v === undefined || v === null || v === '') {
    if (required) throw new ToolError(`${k} is required`)
    return undefined
  }
  if (typeof v !== 'string') throw new ToolError(`${k} must be a string`)
  return v
}

function argKey(a: Record<string, unknown>, k = 'key'): string {
  return argStr(a, k, true)!.trim().toUpperCase()
}

function argList(a: Record<string, unknown>, k: string): (string | number)[] | undefined {
  const v = a[k]
  if (v === undefined || v === null) return undefined
  const list = Array.isArray(v) ? v : [v]
  if (list.some((x) => typeof x !== 'string' && typeof x !== 'number')) throw new ToolError(`${k} must be a list of strings or ids`)
  return list as (string | number)[]
}

// --- formatting ---------------------------------------------------------------------------------

const who = (p: Person | null | undefined) => (p ? `@${p.username}` : 'nobody')

/** One line per card, with the column's status: `SN-12 [doing] Title · @alice · high · #bug · due 2026-12-24`. */
function cardLine(c: Card): string {
  const bits = [`${c.key} [${c.status ?? c.category}] ${c.title}`]
  if (c.assignee) bits.push(who(c.assignee))
  if (c.priority) bits.push(c.priority)
  if (c.labels.length) bits.push(c.labels.map((l) => `#${l}`).join(' '))
  if (c.due) bits.push(`due ${c.due}`)
  if (c.subtasks.total) bits.push(`sub-tasks ${c.subtasks.done}/${c.subtasks.total}`)
  if (c.checklist.total) bits.push(`checklist ${c.checklist.done}/${c.checklist.total}`)
  if (c.archived) bits.push('archived')
  if (c.trashed) bits.push('trashed')
  return bits.join(' · ')
}

/** `#12 shot.png (image/png, 34 KB, 800×600): ![shot.png](/api/v1/attachments/12/content)` */
function attachmentLine(a: Attachment): string {
  const bits = [a.contentType, formatBytes(a.size)]
  if (a.width && a.height) bits.push(`${a.width}×${a.height}`)
  return `#${a.id} ${a.name} (${bits.join(', ')}): ${markdownFor(a)}`
}

/** Shell-quotes a curl form field that reads a file. curl's own quotes keep `;` and `,` in a path. */
function fileField(path: string): string {
  const field = `file=@"${path.replace(/[\\"]/g, '\\$&')}"`
  return `'${field.replace(/'/g, `'\\''`)}'`
}

function checklistText(l: Checklist): string {
  const lines = [`Checklist "${l.name}" (id ${l.id}), ${l.items.filter((i) => i.done).length}/${l.items.length} done`]
  for (const i of l.items) lines.push(`  [${i.done ? 'x' : ' '}] ${i.text} (item ${i.id})`)
  return lines.join('\n')
}

/** `review, doing` for a status finer than its category, else just `doing`. */
const stateText = (c: Column) => (c.status && c.status !== c.category ? `${c.status}, ${c.category}` : c.category)

function columnsText(cols: Column[]): string {
  return cols.map((c) => `${c.name} (${stateText(c)}, column ${c.id})`).join(', ')
}

// --- shared lookups -----------------------------------------------------------------------------

async function snapshot(api: Api, boardId: number): Promise<BoardSnapshot> {
  return api.call<BoardSnapshot>('GET', `/boards/${boardId}`)
}

/**
 * A column by id, by name (case-insensitive), by status or by category, for a tool argument. For a
 * category the column whose status has the category's name wins, as in POST /cards/:key/move.
 */
function pickColumn(cols: Column[], want: string | number): Column {
  if (typeof want === 'number' || /^\d+$/.test(want)) {
    const c = cols.find((x) => x.id === Number(want))
    if (c) return c
  }
  const w = String(want).trim().toLowerCase()
  const byName = cols.filter((c) => c.name.toLowerCase() === w)
  if (byName.length === 1) return byName[0]
  const byStatus = cols.find((c) => c.status === w)
  if (byStatus) return byStatus
  const byCategory = cols.find((c) => c.category === w)
  if (byCategory) return byCategory
  throw new ToolError(`No column "${want}" on this board. Columns: ${columnsText(cols)}`)
}

/** A username (or "me") to the person's id, among the project's members. */
async function memberId(api: Api, projectKey: string, username: string): Promise<number> {
  if (username.toLowerCase() === 'me') return api.auth.user.id
  const name = username.replace(/^@/, '').toLowerCase()
  const members = await api.call<Person[]>('GET', `/projects/${enc(projectKey)}/members`)
  const m = members.find((p) => p.username.toLowerCase() === name)
  if (!m) throw new ToolError(`${username} is not a member of ${projectKey}. Members: ${members.map((p) => p.username).join(', ')}`)
  return m.id
}

/** null to clear: accepts null, "" and "none". */
function clearable(a: Record<string, unknown>, k: string): string | null | undefined {
  const v = a[k]
  if (v === undefined) return undefined
  if (v === null || v === '' || v === 'none') return null
  if (typeof v !== 'string') throw new ToolError(`${k} must be a string`)
  return v
}

// --- tools --------------------------------------------------------------------------------------

interface Tool {
  name: string
  title: string
  description: string
  inputSchema: Record<string, unknown>
  annotations?: Record<string, unknown>
  run(api: Api, args: Record<string, unknown>): Promise<string>
}

const keyProp = { type: 'string', description: 'Card key, e.g. SN-12' }
const READ = { readOnlyHint: true, openWorldHint: false }
const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false }

export const TOOLS: Tool[] = [
  {
    name: 'boards',
    title: 'Projects and boards',
    description:
      'Without arguments: the projects you are a member of and their boards. With board (an id): that board\'s columns, its cards in column order with their sub-tasks, and the members cards can be assigned to.',
    inputSchema: { type: 'object', properties: { board: { type: 'integer', description: 'Board id from the list' } } },
    annotations: READ,
    async run(api, a) {
      if (a.board === undefined || a.board === null) {
        const projects = await api.call<ProjectWithBoards[]>('GET', '/projects')
        if (!projects.length) return 'You are not a member of any project.'
        return projects
          .map((p) => [`${p.key} ${p.name}`, ...p.boards.map((b) => `  board ${b.id}: ${b.name}`)].join('\n'))
          .join('\n')
      }
      const id = Number(a.board)
      if (!Number.isInteger(id)) throw new ToolError('board must be an integer id')
      const s = await snapshot(api, id)
      const out = [`${s.project.key} ${s.project.name} / board ${s.board.id}: ${s.board.name}`]
      for (const col of s.columns) {
        const cards = s.cards.filter((c) => c.columnId === col.id)
        out.push('', `## ${col.name} (${stateText(col)}, column ${col.id}): ${cards.length} card${cards.length === 1 ? '' : 's'}`)
        for (const c of cards) {
          out.push(cardLine(c))
          for (const sub of s.subtasks.filter((x) => x.parentKey === c.key)) out.push(`  ↳ ${cardLine(sub)}`)
        }
      }
      out.push('', `Members: ${s.members.map((m) => `${m.username} (${m.name})`).join(', ')}`)
      return out.join('\n')
    },
  },
  {
    name: 'search',
    title: 'Search cards',
    description: 'Finds cards by key, or by words in the title or description. At most 50 results, the newest first.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'A card key or words' },
        project: { type: 'string', description: 'Only this project key' },
        archived: { type: 'boolean', description: 'Include archived cards' },
      },
      required: ['query'],
    },
    annotations: READ,
    async run(api, a) {
      const query = argStr(a, 'query', true)!
      const project = argStr(a, 'project')?.toUpperCase()
      const r = await api.call<SearchResult>('GET', '/search', { query: { q: query, project, archived: a.archived === true ? 'true' : undefined } })
      if (!r.cards.length) return `No cards match "${query}".`
      return r.cards.map(cardLine).join('\n')
    },
  },
  {
    name: 'card',
    title: 'Read a card',
    description: 'One card by key: fields, description, sub-tasks, checklists with item ids, links and the latest comments.',
    inputSchema: { type: 'object', properties: { key: keyProp }, required: ['key'] },
    annotations: READ,
    async run(api, a) {
      const key = argKey(a)
      const c = await api.call<CardDetail>('GET', `/cards/${enc(key)}`)
      const comments = await api.call<Comment[]>('GET', `/cards/${enc(key)}/comments`)
      const col = (await api.ctx.db.query<{ name: string }>('select name from columns where id = $1', [c.columnId])).rows[0]
      const out = [`${c.key}: ${c.title}`]
      const fields = [
        `board ${c.boardId}`,
        `column ${col?.name ?? c.columnId} (${c.category})`,
        `assignee ${who(c.assignee)}`,
        `priority ${c.priority ?? 'none'}`,
      ]
      if (c.labels.length) fields.push(`labels ${c.labels.join(', ')}`)
      if (c.due) fields.push(`due ${c.due}`)
      if (c.archived) fields.push('archived')
      if (c.trashed) fields.push('trashed')
      out.push(fields.join(' · '))
      if (c.parent) out.push(`Sub-task of ${c.parent.key} [${c.parent.category}] ${c.parent.title}`)
      out.push(`Created by ${who(c.createdBy)} ${c.createdAt.slice(0, 10)}, updated ${c.updatedAt.slice(0, 16).replace('T', ' ')}`)
      out.push('', c.description.trim() ? c.description.trim() : '(no description)')
      if (c.children.length) out.push('', 'Sub-tasks:', ...c.children.map((x) => `  ${cardLine(x)}`))
      if (c.checklists.length) out.push('', ...c.checklists.map(checklistText))
      if (c.links.length) {
        out.push('', 'Links:', ...c.links.map((l) => `  ${l.kind}: ${l.ref}${l.url && l.url !== l.ref ? ` (${l.url})` : ''}${l.title ? ` "${l.title}"` : ''}`))
      }
      if (c.attachments.length) out.push('', 'Attachments:', ...c.attachments.map((x) => `  ${attachmentLine(x)}`))
      if (comments.length) {
        const shown = comments.slice(-10)
        out.push('', `Comments (${comments.length}${comments.length > shown.length ? `, latest ${shown.length}` : ''}):`)
        for (const m of shown) out.push(`- ${who(m.author)}${m.via ? ` via ${m.via}` : ''}, ${m.createdAt.slice(0, 16).replace('T', ' ')}: ${m.body}`)
      }
      return out.join('\n')
    },
  },
  {
    name: 'create_card',
    title: 'Create a card',
    description:
      `Creates a card on a board (board id, or project key for its first board) or a sub-task (parent). Column is a name, an id, a status (${STATUS_IDS.join(', ')}) or a category (todo, doing, done); default is the first column.`,
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        project: { type: 'string', description: 'Project key; the card goes on its first board unless board is set' },
        board: { type: 'integer', description: 'Board id' },
        parent: { type: 'string', description: 'Key of the card this becomes a sub-task of' },
        column: { type: 'string', description: 'Column name, id, status, or category' },
        description: { type: 'string', description: 'Markdown' },
        priority: { type: 'string', enum: PRIORITIES },
        labels: { type: 'array', items: { type: 'string' } },
        assignee: { type: 'string', description: 'Username of a project member, or "me"' },
        due: { type: 'string', description: 'YYYY-MM-DD' },
      },
      required: ['title'],
    },
    annotations: WRITE,
    async run(api, a) {
      const title = argStr(a, 'title', true)!
      const parent = argStr(a, 'parent')?.trim().toUpperCase()
      let boardId = a.board === undefined || a.board === null ? undefined : Number(a.board)
      if (boardId !== undefined && !Number.isInteger(boardId)) throw new ToolError('board must be an integer id')
      if (boardId === undefined && parent) boardId = (await api.call<CardDetail>('GET', `/cards/${enc(parent)}`)).boardId
      if (boardId === undefined) {
        const project = argStr(a, 'project')?.toUpperCase()
        if (!project) throw new ToolError('Give board, project or parent')
        const p = await api.call<ProjectWithBoards>('GET', `/projects/${enc(project)}`)
        if (!p.boards.length) throw new ToolError(`${project} has no boards`)
        boardId = p.boards[0].id
      }
      const s = await snapshot(api, boardId)
      const column = a.column !== undefined && a.column !== null ? pickColumn(s.columns, a.column as string) : undefined
      const assignee = argStr(a, 'assignee')
      const c = await api.call<CardDetail>('POST', '/cards', {
        body: {
          title,
          boardId,
          parentKey: parent,
          columnId: column?.id,
          description: argStr(a, 'description'),
          priority: argStr(a, 'priority'),
          labels: a.labels,
          assigneeId: assignee ? await memberId(api, s.project.key, assignee) : undefined,
          due: argStr(a, 'due'),
        },
      })
      const col = s.columns.find((x) => x.id === c.columnId)
      return `Created ${c.key} in ${col?.name ?? c.category} on board ${c.boardId}${c.parentKey ? `, sub-task of ${c.parentKey}` : ''}.\n${cardLine(c)}`
    },
  },
  {
    name: 'update_card',
    title: 'Update a card',
    description:
      'Changes the fields given and leaves the rest. Use null or "none" to clear priority, assignee, due or parent. archived: true archives the card, false restores it.',
    inputSchema: {
      type: 'object',
      properties: {
        key: keyProp,
        title: { type: 'string' },
        description: { type: 'string', description: 'Markdown; replaces the whole description' },
        priority: { type: ['string', 'null'], enum: [...PRIORITIES, 'none', null] },
        labels: { type: 'array', items: { type: 'string' }, description: 'Replaces all labels' },
        assignee: { type: ['string', 'null'], description: 'Username of a project member, "me", or null' },
        due: { type: ['string', 'null'], description: 'YYYY-MM-DD or null' },
        parent: { type: ['string', 'null'], description: 'Key of a card on the same board to become its sub-task, or null' },
        archived: { type: 'boolean' },
      },
      required: ['key'],
    },
    annotations: WRITE,
    async run(api, a) {
      const key = argKey(a)
      const body: Record<string, unknown> = {}
      if (a.title !== undefined) body.title = argStr(a, 'title', true)
      if (a.description !== undefined) body.description = typeof a.description === 'string' ? a.description : ''
      const priority = clearable(a, 'priority')
      if (priority !== undefined) body.priority = priority
      if (a.labels !== undefined) body.labels = a.labels
      const due = clearable(a, 'due')
      if (due !== undefined) body.due = due
      const parent = clearable(a, 'parent')
      if (parent !== undefined) body.parentKey = parent?.toUpperCase() ?? null
      if (a.archived !== undefined) body.archived = a.archived
      const assignee = clearable(a, 'assignee')
      if (assignee !== undefined) body.assigneeId = assignee === null ? null : await memberId(api, key.split('-')[0], assignee)
      if (!Object.keys(body).length) throw new ToolError('Nothing to change: give at least one field')
      const c = await api.call<CardDetail>('PATCH', `/cards/${enc(key)}`, { body })
      return `Updated ${c.key}.\n${cardLine(c)}`
    },
  },
  {
    name: 'move_card',
    title: 'Move a card',
    description: `Moves a card to another column of its board: a column name, id, status (${STATUS_IDS.join(', ')}) or category (todo, doing, done). position is the 0-based index in the column; default is the end.`,
    inputSchema: {
      type: 'object',
      properties: { key: keyProp, column: { type: 'string', description: 'Column name, id, status, or category' }, position: { type: 'integer', minimum: 0 } },
      required: ['key', 'column'],
    },
    annotations: WRITE,
    async run(api, a) {
      const key = argKey(a)
      const want = a.column
      if (typeof want !== 'string' && typeof want !== 'number') throw new ToolError('column is required')
      const card = await api.call<CardDetail>('GET', `/cards/${enc(key)}`)
      const s = await snapshot(api, card.boardId)
      const column = pickColumn(s.columns, want)
      const from = s.columns.find((c) => c.id === card.columnId)
      const moved = await api.call<CardDetail>('POST', `/cards/${enc(key)}/move`, {
        body: { columnId: column.id, position: typeof a.position === 'number' ? a.position : undefined },
      })
      return `Moved ${moved.key} from ${from?.name ?? card.category} to ${column.name} (${stateText(column)}).`
    },
  },
  {
    name: 'comment',
    title: 'Comment on a card',
    description:
      'Adds a markdown comment to a card. To show an attachment of the card in it, write ![name](/api/v1/attachments/<id>/content) for an image or [name](/api/v1/attachments/<id>/content) for another file; `card` and `attach` give these lines.',
    inputSchema: { type: 'object', properties: { key: keyProp, body: { type: 'string', description: 'Markdown' } }, required: ['key', 'body'] },
    annotations: WRITE,
    async run(api, a) {
      const key = argKey(a)
      const c = await api.call<Comment>('POST', `/cards/${enc(key)}/comments`, { body: { body: argStr(a, 'body', true) } })
      return `Commented on ${c.cardKey} (comment ${c.id}).`
    },
  },
  {
    name: 'link',
    title: 'Link a branch, PR or session',
    description:
      'Links a card to a git branch, a pull request, an agent session or any URL. ref is the branch name, PR URL or number, session id, or URL. Linking the same kind and ref twice is a no-op.',
    inputSchema: {
      type: 'object',
      properties: {
        key: keyProp,
        kind: { type: 'string', enum: LINK_KINDS },
        ref: { type: 'string' },
        url: { type: 'string', description: 'http(s) URL to open, if ref is not one' },
        title: { type: 'string' },
      },
      required: ['key', 'kind', 'ref'],
    },
    annotations: WRITE,
    async run(api, a) {
      const key = argKey(a)
      const ref = argStr(a, 'ref', true)!
      const url = argStr(a, 'url') ?? (/^https?:\/\//i.test(ref) ? ref : undefined)
      const l = await api.call<{ kind: string; ref: string; cardKey: string }>('POST', `/cards/${enc(key)}/links`, {
        body: { kind: argStr(a, 'kind', true), ref, url, title: argStr(a, 'title') },
      })
      return `Linked ${l.kind} ${l.ref} to ${l.cardKey}.`
    },
  },
  {
    name: 'checklist',
    title: 'Checklist items',
    description:
      'Adds items to a card\'s checklist and ticks or unticks items. checklist is a name or id; default is the card\'s first checklist, and adding to a card without one creates it ("Checklist", or the name given). Items to tick are ids or their text. Without changes it shows the checklists.',
    inputSchema: {
      type: 'object',
      properties: {
        key: keyProp,
        checklist: { type: 'string', description: 'Checklist name or id' },
        add: { type: 'array', items: { type: 'string' }, description: 'New item texts' },
        tick: { type: 'array', items: { type: ['string', 'integer'] }, description: 'Items to mark done: ids or texts' },
        untick: { type: 'array', items: { type: ['string', 'integer'] }, description: 'Items to mark not done: ids or texts' },
      },
      required: ['key'],
    },
    annotations: WRITE,
    async run(api, a) {
      const key = argKey(a)
      const add = argList(a, 'add')?.map(String)
      const tick = argList(a, 'tick')
      const untick = argList(a, 'untick')
      const wanted = a.checklist === undefined || a.checklist === null ? undefined : String(a.checklist)
      const card = await api.call<CardDetail>('GET', `/cards/${enc(key)}`)
      let lists = card.checklists
      const pick = (ls: Checklist[]) =>
        wanted === undefined ? ls[0] : ls.find((l) => String(l.id) === wanted) ?? ls.find((l) => l.name.toLowerCase() === wanted.toLowerCase())

      let list = pick(lists)
      if (wanted !== undefined && !list && !add?.length) {
        throw new ToolError(`${card.key} has no checklist "${wanted}". Checklists: ${lists.map((l) => `${l.name} (id ${l.id})`).join(', ') || 'none'}`)
      }
      if (add?.length) {
        if (!list) {
          if (wanted !== undefined && /^\d+$/.test(wanted)) throw new ToolError(`${card.key} has no checklist ${wanted}`)
          list = await api.call<Checklist>('POST', `/cards/${enc(key)}/checklists`, { body: { name: wanted ?? 'Checklist' } })
        }
        for (const text of add) list = await api.call<Checklist>('POST', `/checklists/${list.id}/items`, { body: { text } })
        lists = (await api.call<CardDetail>('GET', `/cards/${enc(key)}`)).checklists
      }
      const scope = wanted !== undefined || add?.length ? lists.filter((l) => l.id === list?.id) : lists
      const findItem = (ref: string | number) => {
        const items = scope.flatMap((l) => l.items)
        const byId = items.find((i) => String(i.id) === String(ref))
        if (byId) return byId
        const t = String(ref).trim().toLowerCase()
        const exact = items.filter((i) => i.text.toLowerCase() === t)
        if (exact.length === 1) return exact[0]
        const partial = items.filter((i) => i.text.toLowerCase().includes(t))
        if (partial.length === 1) return partial[0]
        throw new ToolError(partial.length > 1 ? `"${ref}" matches ${partial.length} items; use the item id` : `No checklist item "${ref}" on ${card.key}`)
      }
      for (const [refs, done] of [[tick, true], [untick, false]] as const) {
        for (const ref of refs ?? []) await api.call('PATCH', `/checklist-items/${findItem(ref).id}`, { body: { done } })
      }
      const final = (await api.call<CardDetail>('GET', `/cards/${enc(key)}`)).checklists
      if (!final.length) return `${card.key} has no checklists.`
      return `${card.key}\n${final.map(checklistText).join('\n')}`
    },
  },
  {
    name: 'attach',
    title: 'Attach files',
    description:
      `Attaches files to a card. With a shell, give the local paths in files: you get a single-use upload link (${LINK_MINUTES} minutes, up to 25 MB and ${MAX_FILES} files in all) and the curl command that sends them. Run it; its answer lists the new attachments with markdown to show them. Without a shell, send one small file (at most ${formatBytes(INLINE_MAX)}) as base64 in content, with its name. Images (PNG, JPEG, GIF, WebP) show inline; the first one becomes the cover of a card without one.`,
    inputSchema: {
      type: 'object',
      properties: {
        key: keyProp,
        files: { type: 'array', items: { type: 'string' }, description: 'Absolute local paths of the files to upload with curl, used to write the command (the command quotes them, so ~ is not expanded)' },
        content: { type: 'string', description: `The file's bytes as base64, at most ${formatBytes(INLINE_MAX)}. Leave out to get an upload link.` },
        name: { type: 'string', description: 'File name for content, e.g. shot.png' },
        type: { type: 'string', description: 'MIME type for content; images are recognised from the bytes' },
      },
      required: ['key'],
    },
    annotations: WRITE,
    async run(api, a) {
      const key = argKey(a)
      const content = argStr(a, 'content')
      if (content !== undefined) {
        const tooBig = `content is larger than ${formatBytes(INLINE_MAX)}. Leave content out to get an upload link and send the file with curl.`
        const b64 = content.replace(/^data:[^,]*;base64,/, '').replace(/\s+/g, '')
        if (!/^[A-Za-z0-9+/]*={0,2}$/.test(b64) || b64.length % 4 === 1) throw new ToolError('content must be base64')
        if (Math.floor((b64.length * 3) / 4) > INLINE_MAX + 2) throw new ToolError(tooBig)
        const bytes = Buffer.from(b64, 'base64')
        if (bytes.length > INLINE_MAX) throw new ToolError(tooBig)
        const [att] = await addAttachments(api.ctx, api.auth, key, [{ name: argStr(a, 'name'), type: argStr(a, 'type'), bytes }])
        return `Attached to ${att.cardKey}:\n${attachmentLine(att)}`
      }
      const paths = argList(a, 'files')?.map(String) ?? []
      if (paths.length > MAX_FILES) throw new ToolError(`At most ${MAX_FILES} files per upload link; ask for a second link for the rest`)
      const link = await createUploadLink(api.ctx, key)
      const fields = (paths.length ? paths : ['<path>']).map((p) => `-F ${fileField(p)}`)
      const command = `curl -sS --fail-with-body ${fields.join(' ')} '${link.url}'`
      return [
        `Upload link for ${key}, single use, until ${link.expiresAt.slice(0, 16).replace('T', ' ')} UTC, at most ${formatBytes(link.maxBytes)} and ${link.maxFiles} files in all:`,
        link.url,
        '',
        paths.length ? 'Run:' : 'Run, with one -F per file:',
        command,
        '',
        'The answer is JSON with the new attachments and a markdown line for each, to paste into a comment or the description.',
      ].join('\n')
    },
  },
]
