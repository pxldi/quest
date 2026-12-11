// Column statuses (0.3.0): the migration on existing rows, the API rules that keep old clients
// working, and the MCP tools that resolve a column by status.
import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { after, before, describe, test } from 'node:test'
import pg from 'pg'
import type { BoardSnapshot, CardDetail, Column, EventsPage, QuestEvent } from '../shared/api.ts'
import { createPool, migrate } from '../server/db.ts'
import { client, devLogin, startServer, TEST_DB, type Client, type TestServer } from './helpers.ts'
import { connect, tool } from './oauth-helpers.ts'

const MIGRATIONS = new URL('../server/migrations/', import.meta.url)

describe('migration 005 on a database that 0.2.0 wrote', () => {
  test('existing columns get a status from their category, or from their name where it fits', async () => {
    const raw = new pg.Client({ connectionString: TEST_DB })
    await raw.connect()
    try {
      await raw.query('drop schema public cascade; create schema public')
      // The schema as 0.2.0 left it: migrations 001 to 004, recorded as applied.
      await raw.query('create table schema_migrations (name text primary key, applied_at timestamptz not null default now())')
      const files = (await readdir(MIGRATIONS)).filter((f) => f.endsWith('.sql') && f < '005').sort()
      assert.deepEqual(files, ['001_init.sql', '002_attachments_checklists_notifications.sql', '003_oauth.sql', '004_refresh_reuse.sql'])
      for (const f of files) {
        await raw.query(await readFile(new URL(f, MIGRATIONS), 'utf8'))
        await raw.query('insert into schema_migrations (name) values ($1)', [f])
      }
      await raw.query(`insert into projects (key, name) values ('OLD', 'Old')`)
      await raw.query(`insert into boards (project_id, name, position) values (1, 'Main', 0)`)
      const old: [string, string][] = [
        ['Backlog', 'todo'],
        ['TODO', 'todo'],
        ['IN PROGRESS', 'doing'],
        ['Blocked', 'doing'],
        ['In review', 'doing'],
        ['Ideas', 'doing'], // a name that reads as backlog, in a doing column: the category wins
        ['Testing', 'done'],
        ['DONE', 'done'],
      ]
      for (const [i, [name, category]] of old.entries()) {
        await raw.query('insert into columns (board_id, name, category, position) values (1, $1, $2, $3)', [name, category, i])
      }

      const db = createPool(TEST_DB)
      try {
        // Later migrations run after it on such a database too.
        assert.equal((await migrate(db))[0], '005_column_status.sql')
        assert.deepEqual(await migrate(db), [], 'a second start applies nothing')
      } finally {
        await db.end()
      }

      const rows = (await raw.query<{ name: string; category: string; status: string }>('select name, category, status from columns order by position')).rows
      assert.deepEqual(
        rows.map((r) => [r.name, r.category, r.status]),
        [
          ['Backlog', 'todo', 'backlog'],
          ['TODO', 'todo', 'todo'],
          ['IN PROGRESS', 'doing', 'doing'],
          ['Blocked', 'doing', 'blocked'],
          ['In review', 'doing', 'review'],
          ['Ideas', 'doing', 'doing'],
          ['Testing', 'done', 'done'],
          ['DONE', 'done', 'done'],
        ],
      )
      // An older image still inserts columns without a status after the migration.
      await raw.query(`insert into columns (board_id, name, category, position) values (1, 'Late', 'doing', 8)`)
    } finally {
      await raw.end()
    }
  })
})

describe('column status in the API', () => {
  let srv: TestServer
  let me: Client
  let board: BoardSnapshot
  let agent: string

  before(async () => {
    srv = await startServer()
    const cookie = await devLogin(srv.base, 'alice')
    me = client(srv.base, { cookie })
    await me.post('/projects', { key: 'ST', name: 'Status' })
    board = await me.post('/projects/ST/boards', { name: 'Main' })
    agent = (await connect(srv.base, cookie, { name: 'agent' })).access
  })
  after(() => srv.close())

  const snap = (): Promise<BoardSnapshot> => me.get(`/boards/${board.board.id}`)
  /** The newest event of a type in the project, paging through all of them. */
  const latest = async (type: QuestEvent['type']): Promise<any> => {
    let since = 0
    let found: QuestEvent | undefined
    for (;;) {
      const page: EventsPage = await me.get(`/events?project=ST&since=${since}`)
      found = page.events.filter((e) => e.type === type).at(-1) ?? found
      if (!page.more) return found
      since = page.lastEventId
    }
  }
  const byName = async (name: string): Promise<Column> => (await snap()).columns.find((c) => c.name === name)!

  test('a new board has the three plain statuses', () => {
    assert.deepEqual(
      board.columns.map((c) => [c.category, c.status]),
      [
        ['todo', 'todo'],
        ['doing', 'doing'],
        ['done', 'done'],
      ],
    )
  })

  test('a column takes a status, a category, or both when they agree', async () => {
    const review: Column = await me.post(`/boards/${board.board.id}/columns`, { name: 'Review', status: 'review', position: 2 })
    assert.equal(review.category, 'doing')
    assert.equal(review.status, 'review')

    const backlog: Column = await me.post(`/boards/${board.board.id}/columns`, { name: 'Backlog', status: 'backlog', category: 'todo', position: 0 })
    assert.equal(backlog.status, 'backlog')

    const old: Column = await me.post(`/boards/${board.board.id}/columns`, { name: 'Shipped', category: 'done' })
    assert.equal(old.status, 'done', 'an old client that sends only the category gets the plain status')

    const clash = await me.call('POST', `/boards/${board.board.id}/columns`, { name: 'x', status: 'blocked', category: 'done' })
    assert.equal(clash.status, 400)
    assert.match(clash.body.error.message, /blocked belongs to category doing/)
    assert.equal((await me.call('POST', `/boards/${board.board.id}/columns`, { name: 'x', status: 'waiting' })).status, 400)
    assert.equal((await me.call('POST', `/boards/${board.board.id}/columns`, { name: 'x' })).status, 400)
    await me.del(`/columns/${old.id}`)

    assert.deepEqual(
      (await snap()).columns.map((c) => `${c.name}:${c.status}`),
      ['Backlog:backlog', 'To do:todo', 'In progress:doing', 'Review:review', 'Done:done'],
    )
  })

  test('a board can be created with statuses', async () => {
    const b: BoardSnapshot = await me.post('/projects/ST/boards', {
      name: 'Second',
      columns: [
        { name: 'Ideas', status: 'backlog' },
        { name: 'Doing', category: 'doing' },
        { name: 'Dropped', status: 'cancelled' },
      ],
    })
    assert.deepEqual(
      b.columns.map((c) => [c.category, c.status]),
      [
        ['todo', 'backlog'],
        ['doing', 'doing'],
        ['done', 'cancelled'],
      ],
    )
    assert.equal((await me.call('POST', '/projects/ST/boards', { name: 'Bad', columns: [{ name: 'x' }] })).status, 400)
  })

  test('a status can be changed later, and the category follows it', async () => {
    const col = await byName('Review')
    let changed: Column = await me.patch(`/columns/${col.id}`, { status: 'blocked' })
    assert.deepEqual([changed.category, changed.status], ['doing', 'blocked'])

    changed = await me.patch(`/columns/${col.id}`, { name: 'Waiting' })
    assert.equal(changed.status, 'blocked', 'a rename keeps the status')

    changed = await me.patch(`/columns/${col.id}`, { category: 'doing' })
    assert.equal(changed.status, 'blocked', 'an old client that saves the same category keeps the status')

    changed = await me.patch(`/columns/${col.id}`, { category: 'done' })
    assert.deepEqual([changed.category, changed.status], ['done', 'done'], 'a new category drops a status of another category')

    changed = await me.patch(`/columns/${col.id}`, { status: 'review', name: 'Review' })
    assert.deepEqual([changed.category, changed.status], ['doing', 'review'])

    assert.equal((await me.call('PATCH', `/columns/${col.id}`, { status: 'review', category: 'todo' })).status, 400)
  })

  test('events carry the status', async () => {
    const col = await byName('Review')
    await me.patch(`/columns/${col.id}`, { status: 'blocked' })
    const e = await latest('column.updated')
    assert.equal(e.column.id, col.id)
    assert.equal(e.column.status, 'blocked')
    await me.patch(`/columns/${col.id}`, { status: 'review' })
  })

  test('moving by category prefers the column of the same-named status', async () => {
    const card: CardDetail = await me.post('/cards', { boardId: board.board.id, title: 'A card' })
    assert.equal(card.columnId, (await byName('Backlog')).id, 'a new card still lands in the first column')
    assert.equal(card.status, 'backlog')

    let moved: CardDetail = await me.post(`/cards/${card.key}/move`, { category: 'todo' })
    assert.equal(moved.columnId, (await byName('To do')).id, 'todo skips the Backlog column on its left')
    assert.equal(moved.status, 'todo')

    moved = await me.post(`/cards/${card.key}/move`, { status: 'review' })
    assert.equal(moved.columnId, (await byName('Review')).id)
    assert.deepEqual([moved.category, moved.status], ['doing', 'review'])

    await me.post(`/cards/${card.key}/move`, { category: 'doing' })
    const ev = await latest('card.moved')
    assert.deepEqual(ev.from, { id: (await byName('Review')).id, name: 'Review', category: 'doing', status: 'review' })
    assert.equal(ev.to.status, 'doing')

    assert.equal((await me.call('POST', `/cards/${card.key}/move`, { status: 'cancelled' })).status, 400, 'no cancelled column on this board')
  })

  test('a sub-task starts in the todo column, not in Backlog', async () => {
    const sub: CardDetail = await me.post('/cards', { parentKey: 'ST-1', title: 'A sub-task' })
    assert.equal(sub.columnId, (await byName('To do')).id)
    const parent: CardDetail = await me.get('/cards/ST-2')
    assert.deepEqual(parent.parent && [parent.parent.category, parent.parent.status], ['doing', 'doing'])
  })

  test('a column an older image wrote without a status reads as its category', async () => {
    const raw = new pg.Client({ connectionString: TEST_DB })
    await raw.connect()
    try {
      await raw.query(`insert into columns (board_id, name, category, position) values ($1, 'Legacy', 'doing', 99)`, [board.board.id])
      // A status this server does not know, as a newer image might write it.
      await raw.query(`insert into columns (board_id, name, category, status, position) values ($1, 'Future', 'todo', 'someday', 100)`, [board.board.id])
    } finally {
      await raw.end()
    }
    assert.equal((await byName('Legacy')).status, 'doing')
    assert.equal((await byName('Future')).status, 'todo')
    const legacy = await byName('Legacy')
    const changed: Column = await me.patch(`/columns/${legacy.id}`, { category: 'done' })
    assert.deepEqual([changed.category, changed.status], ['done', 'done'])
    await me.del(`/columns/${legacy.id}`)
    await me.del(`/columns/${(await byName('Future')).id}`)
  })

  test('MCP shows statuses and moves a card by status', async () => {
    const one = await tool(srv.base, agent, 'boards', { board: board.board.id })
    assert.match(one.text, /## Review \(review, doing, column \d+\)/)
    assert.match(one.text, /## To do \(todo, column \d+\)/)
    const r = await tool(srv.base, agent, 'move_card', { key: 'ST-1', column: 'review' })
    assert.equal(r.text, 'Moved ST-1 from In progress to Review (review, doing).')
    const todo = await tool(srv.base, agent, 'move_card', { key: 'ST-1', column: 'todo' })
    assert.equal(todo.text, 'Moved ST-1 from Review to To do (todo).')
  })
})
