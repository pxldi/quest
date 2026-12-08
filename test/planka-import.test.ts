// The Planka import, run against a small made-up Planka dump.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import type { BoardSnapshot, CardDetail, Comment, Link } from '../shared/api.ts'
import { bindUser } from '../tools/planka-import/bind.ts'
import { parseDump } from '../tools/planka-import/dump.ts'
import { runImport, VIA } from '../tools/planka-import/import.ts'
import { buildPlan, type Plan } from '../tools/planka-import/planka.ts'
import { client, devLogin, startServer, type Client, type TestServer } from './helpers.ts'

// A 3x2 PNG: signature, then an IHDR chunk with the width and height.
const PNG = Buffer.concat([
  Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'),
  Buffer.from([0, 0, 0, 3, 0, 0, 0, 2, 8, 6, 0, 0, 0]),
  Buffer.alloc(16),
])

type Value = string | number | boolean | null

/** One COPY block in pg_dump's text format. */
function copy(table: string, rows: Record<string, Value>[]): string {
  const cols = Object.keys(rows[0])
  const field = (v: Value) =>
    v === null ? '\\N' : typeof v === 'boolean' ? (v ? 't' : 'f') : String(v).replace(/\\/g, '\\\\').replace(/\t/g, '\\t').replace(/\n/g, '\\n')
  return [`COPY public.${table} (${cols.map((c) => (c === 'position' ? '"position"' : c)).join(', ')}) FROM stdin;`, ...rows.map((r) => cols.map((c) => field(r[c])).join('\t')), '\\.', ''].join('\n')
}

const U1 = '100'
const U2 = '200'
const at = (day: number, h = 0) => `2026-01-0${day} ${String(h).padStart(2, '0')}:00:00.000`
// Planka's editor puts hard line breaks into pasted base64.
const b64 = PNG.toString('base64')
const pasted = `${b64.slice(0, 10)}\\\n${b64.slice(10)}`

const card = (id: string, list: string, created: number, position: number | null, extra: Record<string, Value> = {}) => ({
  id,
  board_id: '20',
  list_id: list,
  creator_user_id: U1,
  prev_list_id: null,
  cover_attachment_id: null,
  type: 'project',
  position,
  name: `card ${id}`,
  description: null,
  due_date: null,
  stopwatch: null,
  created_at: at(created),
  updated_at: at(created, 5),
  list_changed_at: null,
  comments_total: 0,
  is_closed: list === '33',
  is_due_completed: null,
  ...extra,
})

const DUMP = [
  '-- PostgreSQL database dump',
  copy('user_account', [
    { id: U1, email: 'Ann@Example.com', name: 'Ann Example', username: 'ann' },
    { id: U2, email: 'ben@example.com', name: 'Ben Example', username: 'ben' },
  ]),
  copy('project', [{ id: '10', name: 'Demo', description: null, created_at: at(1) }]),
  copy('project_manager', [{ id: '11', project_id: '10', user_id: U1, created_at: at(1) }]),
  copy('board', [{ id: '20', project_id: '10', position: 65536, name: 'Main', created_at: at(1) }]),
  copy('board_membership', [
    { id: '21', project_id: '10', board_id: '20', user_id: U1, created_at: at(1) },
    { id: '22', project_id: '10', board_id: '20', user_id: U2, created_at: at(1) },
  ]),
  copy('list', [
    { id: '30', board_id: '20', type: 'archive', position: null, name: null, created_at: at(1) },
    { id: '31', board_id: '20', type: 'active', position: 65536, name: 'Todo', created_at: at(1) },
    { id: '33', board_id: '20', type: 'closed', position: 196608, name: 'Done', created_at: at(1) },
    { id: '32', board_id: '20', type: 'active', position: 131072, name: 'Doing', created_at: at(1) },
    { id: '34', board_id: '20', type: 'trash', position: null, name: null, created_at: at(1) },
  ]),
  // Ids and creation order differ on purpose: numbers follow creation.
  copy('card', [
    card('1005', '31', 3, 200),
    card('1001', '33', 1, 100, { cover_attachment_id: '60', description: 'Has a\ttab and a \\ backslash' }),
    card('1003', '34', 2, null, { prev_list_id: '32', list_changed_at: at(5) }),
    card('1004', '31', 4, 100, { description: `Pasted:\n\n![pasted.png](data:image/png;base64,${pasted})` }),
    card('1002', '30', 5, null),
  ]),
  copy('label', [
    { id: '40', board_id: '20', position: 1, name: 'Bug', color: 'berry-red', created_at: at(1) },
    { id: '41', board_id: '20', position: 2, name: null, color: 'lagoon-blue', created_at: at(1) },
  ]),
  copy('card_label', [
    { id: '42', card_id: '1001', label_id: '40', created_at: at(1) },
    { id: '43', card_id: '1005', label_id: '41', created_at: at(3) },
  ]),
  copy('card_membership', [
    { id: '51', card_id: '1001', user_id: U2, created_at: at(2) },
    { id: '50', card_id: '1001', user_id: U1, created_at: at(1, 1) },
  ]),
  copy('card_subscription', [
    { id: '52', card_id: '1001', user_id: U2, is_permanent: false, created_at: at(2) },
    { id: '53', card_id: '1004', user_id: U1, is_permanent: false, created_at: at(4) },
  ]),
  copy('attachment', [
    {
      id: '60',
      card_id: '1001',
      creator_user_id: U2,
      type: 'file',
      data: JSON.stringify({ size: PNG.length, filename: 'shot.png', mimeType: 'image/png', uploadedFileId: '600' }),
      name: 'shot.png',
      created_at: at(1, 2),
    },
    { id: '61', card_id: '1005', creator_user_id: U1, type: 'link', data: JSON.stringify({ url: 'https://example.com/spec' }), name: 'Spec', created_at: at(3, 1) },
  ]),
  copy('task_list', [{ id: '70', card_id: '1001', position: 65536, name: 'Steps', created_at: at(1, 3) }]),
  copy('task', [
    { id: '72', task_list_id: '70', assignee_user_id: null, position: 131072, name: 'second step', is_completed: true, linked_card_id: null },
    { id: '71', task_list_id: '70', assignee_user_id: null, position: 65536, name: 'first step', is_completed: false, linked_card_id: null },
  ]),
  copy('comment', [
    { id: '81', card_id: '1001', user_id: U1, text: 'second', created_at: at(2, 4), updated_at: null },
    { id: '82', card_id: '1001', user_id: U2, text: 'first', created_at: at(2, 3), updated_at: null },
    { id: '83', card_id: '1004', user_id: null, text: 'from a deleted account', created_at: at(4, 1), updated_at: null },
  ]),
  copy('action', [
    { id: '90', card_id: '1003', user_id: U2, type: 'moveCard', data: JSON.stringify({ toList: { id: '34', type: 'trash' } }), created_at: at(5) },
  ]),
].join('\n')

describe('planka import', () => {
  let srv: TestServer
  let dataDir: string
  let files: string
  let plan: Plan
  let ben: Client

  before(async () => {
    dataDir = await mkdtemp(join(tmpdir(), 'schnipsel-import-'))
    files = join(dataDir, 'planka')
    await mkdir(join(files, '600'), { recursive: true })
    await writeFile(join(files, '600', 'shot.png'), PNG)
    srv = await startServer({ dataDir })
    // Ann has logged in to schnipsel already; Ben has not.
    await srv.app.db.query(`insert into users (sub, username, name, email) values ('oidc-ann', 'ann', 'Ann', 'ann@example.com')`)
    plan = buildPlan(parseDump(DUMP), { keys: new Map([['', 'DM']]) })
  })
  after(async () => {
    await srv.close()
    await rm(dataDir, { recursive: true, force: true })
  })

  test('the dump parser undoes the text format escapes', () => {
    const t = parseDump(copy('x', [{ a: 'tab\there', b: null, c: 'line\nbreak \\ slash' }]))
    assert.deepEqual(t.get('x'), [{ a: 'tab\there', b: null, c: 'line\nbreak \\ slash' }])
  })

  test('imports everything and the counts match', async () => {
    const result = await runImport(plan, { db: srv.app.db, dataDir, files, subs: new Map(), allowExisting: false, log: () => {} })
    assert.deepEqual(result.target, plan.source)
    assert.equal(plan.source.cards, 5)
    assert.equal(plan.source.attachments, 2)
    assert.equal(plan.source.cardLabels, 1)
    assert.deepEqual(
      result.users.map((u) => [u.planka, u.how]),
      [
        ['ann@example.com', 'email'],
        ['ben@example.com', 'created'],
        ['deleted-planka-user', 'created'],
      ],
    )
    const notes = await srv.app.db.query('select count(*)::int as n from notifications')
    assert.equal(notes.rows[0].n, 0)
  })

  test('refuses a target that already has projects', async () => {
    await assert.rejects(
      runImport(plan, { db: srv.app.db, dataDir, files, subs: new Map(), allowExisting: false, log: () => {} }),
      /already has projects/,
    )
  })

  test('bind gives the placeholder to the person who logged in', async () => {
    ben = client(srv.base, { cookie: await devLogin(srv.base, 'benny') })
    await bindUser(srv.app.db, 'ben@example.com', 'benny', () => {})
    const me = await ben.get('/me')
    assert.equal(me.username, 'benny')
    const { rows } = await srv.app.db.query<{ n: number }>(`select count(*)::int as n from users where sub like 'planka:%' and username = 'ben'`)
    assert.equal(rows[0].n, 0)
  })

  test('columns, numbers and positions follow Planka', async () => {
    const [project] = await ben.get('/projects')
    assert.equal(project.key, 'DM')
    const snap: BoardSnapshot = await ben.get(`/boards/${project.boards[0].id}`)
    assert.deepEqual(snap.columns.map((c) => [c.name, c.category]), [['Todo', 'todo'], ['Doing', 'doing'], ['Done', 'done']])
    const todo = snap.columns[0].id
    assert.deepEqual(snap.cards.filter((c) => c.columnId === todo).map((c) => c.title), ['card 1004', 'card 1005'])
    assert.equal((await ben.get('/cards/DM-1')).title, 'card 1001')
    assert.equal((await ben.get('/cards/DM-5')).title, 'card 1002')
  })

  test('assignee, followers, labels, cover, checklist and comments', async () => {
    const c: CardDetail = await ben.get('/cards/DM-1')
    assert.equal(c.description, 'Has a\ttab and a \\ backslash')
    assert.equal(c.assignee?.username, 'ann')
    assert.deepEqual(c.followers.map((f) => f.username).sort(), ['ann', 'benny'])
    assert.deepEqual(c.labels, ['Bug'])
    assert.equal(c.cover?.attachmentId, c.attachments[0].id)
    assert.deepEqual([c.attachments[0].width, c.attachments[0].height, c.attachments[0].createdBy.username], [3, 2, 'benny'])
    assert.deepEqual(c.checklists[0].items.map((i) => [i.text, i.done]), [['first step', false], ['second step', true]])
    assert.equal(c.createdAt, '2026-01-01T00:00:00.000Z')
    const comments: Comment[] = await ben.get('/cards/DM-1/comments')
    assert.deepEqual(comments.map((x) => [x.body, x.author.username, x.createdAt, x.via]), [
      ['first', 'benny', '2026-01-02T03:00:00.000Z', VIA],
      ['second', 'ann', '2026-01-02T04:00:00.000Z', VIA],
    ])
  })

  test('trash and archive keep their column and time', async () => {
    const trashed: CardDetail = await ben.get('/cards/DM-2')
    assert.equal(trashed.trashed, true)
    const snap: BoardSnapshot = await ben.get(`/boards/${trashed.boardId}`)
    assert.equal(snap.columns.find((c) => c.id === trashed.columnId)?.name, 'Doing')
    const { rows } = await srv.app.db.query(`select e.at, u.username from events e join users u on u.id = e.actor_id where e.type = 'card.trashed'`)
    assert.deepEqual([rows[0].at.toISOString(), rows[0].username], ['2026-01-05T00:00:00.000Z', 'benny'])
    const archived: CardDetail = await ben.get('/cards/DM-5')
    assert.equal(archived.archived, true)
    assert.equal(snap.columns.find((c) => c.id === archived.columnId)?.name, 'Todo')
  })

  test('link attachments become links, pasted images become attachments', async () => {
    const links: Link[] = (await ben.get('/cards/DM-3')).links
    assert.deepEqual(links.map((l) => [l.kind, l.url, l.title]), [['url', 'https://example.com/spec', 'Spec']])
    const c: CardDetail = await ben.get('/cards/DM-4')
    assert.equal(c.attachments.length, 1)
    assert.equal(c.description, `Pasted:\n\n![pasted.png](/api/v1/attachments/${c.attachments[0].id}/content)`)
    const res = await fetch(`${srv.base}${c.attachments[0].url}`, { headers: ben.auth })
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), PNG)
    const comments: Comment[] = await ben.get('/cards/DM-4/comments')
    assert.equal(comments[0].author.username, 'deleted-planka-user')
  })
})
