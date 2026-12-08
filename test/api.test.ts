import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import type { BoardSnapshot, CardDetail } from '../shared/api.ts'
import { client, devLogin, startServer, type Client, type TestServer } from './helpers.ts'

describe('API v1', () => {
  let srv: TestServer
  let me: Client
  let other: Client
  let board: BoardSnapshot

  before(async () => {
    srv = await startServer()
    me = client(srv.base, { cookie: await devLogin(srv.base, 'alice') })
    other = client(srv.base, { cookie: await devLogin(srv.base, 'bob') })
  })
  after(() => srv.close())

  const cols = () => board.columns
  const order = async (columnId: number) =>
    ((await me.get(`/boards/${board.board.id}`)) as BoardSnapshot).cards.filter((c) => c.columnId === columnId).map((c) => c.key)

  test('project keys are validated and unique', async () => {
    assert.equal((await me.call('POST', '/projects', { key: 'dx', name: 'x' })).status, 201, 'lower case is upper-cased')
    assert.equal((await me.call('POST', '/projects', { key: '1X', name: 'x' })).body.error.code, 'bad_request')
    assert.equal((await me.call('POST', '/projects', { key: 'D', name: 'x' })).status, 400, 'one letter is too short')
    const p = await me.post('/projects', { key: 'SN', name: 'Snippets' })
    assert.equal(p.key, 'SN')
    assert.equal((await other.call('POST', '/projects', { key: 'SN', name: 'again' })).status, 409)
  })

  test('a new board gets todo, doing and done columns', async () => {
    board = await me.post('/projects/SN/boards', { name: 'Main' })
    assert.deepEqual(board.columns.map((c) => c.category), ['todo', 'doing', 'done'])
    assert.equal(board.board.projectKey, 'SN')
    const projects = await me.get('/projects')
    assert.equal(projects.find((p: any) => p.key === 'SN').boards.length, 1)
  })

  test('cards get per-project keys in order', async () => {
    const a = await me.post('/cards', { boardId: board.board.id, title: 'A' })
    const b = await me.post('/cards', { boardId: board.board.id, title: 'B', labels: ['ui', 'ui', ' bug '], priority: 'high' })
    const c = await me.post('/cards', { boardId: board.board.id, title: 'C', position: 0 })
    assert.deepEqual([a.key, b.key, c.key], ['SN-1', 'SN-2', 'SN-3'])
    assert.deepEqual(b.labels, ['ui', 'bug'])
    assert.equal(b.priority, 'high')
    assert.equal(a.columnId, cols()[0].id)
    assert.deepEqual(await order(cols()[0].id), ['SN-3', 'SN-1', 'SN-2'])
    await me.post('/projects', { key: 'DEMO', name: 'Demo' })
    const wb = await me.post('/projects/DEMO/boards', { name: 'W' })
    assert.equal((await me.post('/cards', { boardId: wb.board.id, title: 'w' })).key, 'DEMO-1')
  })

  test('move by column id and position, and by category', async () => {
    const [todo, doing, done] = cols()
    let moved: CardDetail = await me.post('/cards/SN-2/move', { columnId: doing.id })
    assert.equal(moved.category, 'doing')
    assert.equal(moved.position, 0)
    await me.post('/cards/SN-3/move', { columnId: doing.id, position: 0 })
    assert.deepEqual(await order(doing.id), ['SN-3', 'SN-2'])
    assert.deepEqual(await order(todo.id), ['SN-1'])
    await me.post('/cards/SN-2/move', { columnId: doing.id, position: 0 })
    assert.deepEqual(await order(doing.id), ['SN-2', 'SN-3'])
    moved = await me.post('/cards/SN-1/move', { category: 'done' })
    assert.equal(moved.columnId, done.id)
    assert.equal((await me.call('POST', '/cards/SN-1/move', { columnId: 999999 })).status, 400)
    assert.equal((await me.call('POST', '/cards/SN-1/move', {})).status, 400)
  })

  test('the move event names both columns', async () => {
    const { events } = await me.get('/events?card=SN-1')
    const mv = events.find((e: any) => e.type === 'card.moved')
    assert.equal(mv.from.category, 'todo')
    assert.equal(mv.to.category, 'done')
    assert.equal(mv.card.key, 'SN-1')
    assert.equal(mv.actor.username, 'alice')
  })

  test('sub-tasks live under their parent and count toward it', async () => {
    const s1 = await me.post('/cards', { parentKey: 'SN-2', title: 'sub 1' })
    const s2 = await me.post('/cards', { parentKey: 'SN-2', title: 'sub 2' })
    assert.equal(s1.parentKey, 'SN-2')
    assert.equal(s1.category, 'todo')
    assert.equal((await me.call('POST', '/cards', { parentKey: s1.key, title: 'nested' })).status, 400)
    await me.post(`/cards/${s1.key}/move`, { category: 'done' })
    const parent: CardDetail = await me.get('/cards/SN-2')
    assert.deepEqual(parent.subtasks, { total: 2, done: 1 })
    assert.deepEqual(parent.children.map((c) => c.key), [s1.key, s2.key])
    const snap: BoardSnapshot = await me.get(`/boards/${board.board.id}`)
    assert.ok(!snap.cards.some((c) => c.key === s1.key), 'sub-tasks are not board cards')
    assert.equal(snap.subtasks.length, 2)
    const child: CardDetail = await me.get(`/cards/${s2.key}`)
    assert.deepEqual(child.parent, { key: 'SN-2', title: 'B', category: 'doing', status: 'doing' })
  })

  test('patch records field changes; assignees must be members', async () => {
    const bob = (await other.get('/me')).id
    assert.equal((await me.call('PATCH', '/cards/SN-3', { assigneeId: bob })).status, 400)
    const members = await me.post('/projects/SN/members', { userId: bob })
    assert.equal(members.length, 2)
    const card = await me.patch('/cards/SN-3', { title: 'C2', assigneeId: bob, due: '2026-12-24', labels: ['x'], description: '# hi' })
    assert.equal(card.assignee.username, 'bob')
    assert.equal(card.due, '2026-12-24')
    const { events } = await me.get('/events?card=SN-3')
    const upd = events.find((e: any) => e.type === 'card.updated')
    assert.deepEqual(upd.changes.map((c: any) => c.field).sort(), ['assignee', 'description', 'due', 'labels', 'title'])
    assert.equal(upd.changes.find((c: any) => c.field === 'assignee').to.username, 'bob')
    assert.equal((await me.call('PATCH', '/cards/SN-3', { due: '24.12.2026' })).status, 400)
    assert.equal((await me.call('PATCH', '/cards/SN-3', { priority: 'meh' })).status, 400)
    const unchanged = (await me.get('/events?card=SN-3')).events.length
    await me.patch('/cards/SN-3', { title: 'C2' })
    assert.equal((await me.get('/events?card=SN-3')).events.length, unchanged, 'no-op patches record nothing')
  })

  test('archive and restore', async () => {
    const doing = cols()[1].id
    const archived = await me.del('/cards/SN-2').then(() => me.get('/cards/SN-2'))
    assert.equal(archived.archived, true)
    assert.deepEqual(await order(doing), ['SN-3'])
    const restored = await me.patch('/cards/SN-2', { archived: false })
    assert.equal(restored.archived, false)
    assert.deepEqual(await order(doing), ['SN-3', 'SN-2'])
    const types = (await me.get('/events?card=SN-2')).events.map((e: any) => e.type)
    assert.ok(types.includes('card.archived') && types.includes('card.restored'))
  })

  test('comments: anyone in the project writes, only the author edits', async () => {
    const c = await me.post('/cards/SN-1/comments', { body: 'hello **world**' })
    await other.post('/cards/SN-1/comments', { body: 'hi' })
    const list = await me.get('/cards/SN-1/comments')
    assert.deepEqual(list.map((x: any) => x.author.username), ['alice', 'bob'])
    assert.equal((await other.call('PATCH', `/comments/${c.id}`, { body: 'hacked' })).status, 403)
    assert.equal((await me.patch(`/comments/${c.id}`, { body: 'edited' })).body, 'edited')
    assert.equal((await other.call('DELETE', `/comments/${c.id}`)).status, 403)
    await me.del(`/comments/${c.id}`)
    assert.equal((await me.get('/cards/SN-1/comments')).length, 1)
    assert.equal((await me.get('/cards/SN-1')).commentCount, 1)
  })

  test('links are idempotent per kind and ref', async () => {
    const first = await me.call('POST', '/cards/SN-1/links', { kind: 'branch', ref: 'feat/dd-1-thing' })
    assert.equal(first.status, 201)
    const again = await me.call('POST', '/cards/SN-1/links', { kind: 'branch', ref: 'feat/dd-1-thing' })
    assert.equal(again.status, 200)
    assert.equal(again.body.id, first.body.id)
    await me.post('/cards/SN-1/links', { kind: 'pr', ref: 'https://github.com/example/x/pull/1', url: 'https://github.com/example/x/pull/1', title: 'PR' })
    assert.equal((await me.call('POST', '/cards/SN-1/links', { kind: 'url', ref: 'x', url: 'javascript:alert(1)' })).status, 400)
    const links = await me.get('/cards/SN-1/links')
    assert.equal(links.length, 2)
    await me.del(`/cards/SN-1/links/${first.body.id}`)
    assert.equal((await me.get('/cards/SN-1')).links.length, 1)
  })

  test('search by key and text', async () => {
    assert.deepEqual((await me.get('/search?q=sn-3')).cards.map((c: any) => c.key), ['SN-3'])
    assert.ok((await me.get('/search?q=sub')).cards.length >= 2)
    assert.equal((await me.get('/search?q=100%25')).cards.length, 0, 'like wildcards are escaped')
    assert.equal((await me.call('GET', '/search')).status, 400)
  })

  test('columns: create, rename, reorder, delete only when empty', async () => {
    const col = await me.post(`/boards/${board.board.id}/columns`, { name: 'Review', category: 'doing', position: 2 })
    let snap: BoardSnapshot = await me.get(`/boards/${board.board.id}`)
    assert.deepEqual(snap.columns.map((c) => c.name), ['To do', 'In progress', 'Review', 'Done'])
    await me.patch(`/columns/${col.id}`, { name: 'In review', position: 0 })
    snap = await me.get(`/boards/${board.board.id}`)
    assert.deepEqual(snap.columns.map((c) => c.name), ['In review', 'To do', 'In progress', 'Done'])
    assert.equal((await me.call('DELETE', `/columns/${snap.columns[2].id}`)).status, 409)
    await me.del(`/columns/${col.id}`)
    snap = await me.get(`/boards/${board.board.id}`)
    assert.deepEqual(snap.columns.map((c) => c.position), [0, 1, 2])
    board = snap
  })

  test('boards are deleted only when empty', async () => {
    const extra = await me.post('/projects/SN/boards', { name: 'Extra', columns: [{ name: 'Only', category: 'todo' }] })
    assert.deepEqual(extra.columns.map((c: any) => c.name), ['Only'])
    assert.equal((await me.call('DELETE', `/boards/${board.board.id}`)).status, 409)
    await me.del(`/boards/${extra.board.id}`)
    assert.equal((await me.call('GET', `/boards/${extra.board.id}`)).status, 404)
  })

  test('people outside a project see nothing of it', async () => {
    const stranger = client(srv.base, { cookie: await devLogin(srv.base, 'stranger') })
    assert.equal((await stranger.call('GET', '/cards/SN-1')).status, 404)
    assert.equal((await stranger.call('GET', `/boards/${board.board.id}`)).status, 404)
    assert.equal((await stranger.call('POST', '/cards/SN-1/comments', { body: 'x' })).status, 404)
    assert.equal((await stranger.get('/projects')).length, 0)
    assert.equal((await stranger.get('/events')).events.length, 0)
    assert.equal((await stranger.get('/search?q=SN-1')).cards.length, 0)
  })

  test('the last member cannot leave', async () => {
    const bob = (await other.get('/me')).id
    await me.del(`/projects/SN/members/${bob}`)
    const pid = (await me.get('/me')).id
    assert.equal((await me.call('DELETE', `/projects/SN/members/${pid}`)).status, 409)
  })

  test('events page with since and limit', async () => {
    const all = await me.get('/events?since=0&limit=1000')
    assert.equal(all.more, false)
    const ids = all.events.map((e: any) => e.id)
    assert.deepEqual(ids, [...ids].sort((a: number, b: number) => a - b))
    const page = await me.get('/events?since=0&limit=3')
    assert.equal(page.events.length, 3)
    assert.equal(page.more, true)
    const next = await me.get(`/events?since=${page.lastEventId}&limit=3`)
    assert.equal(next.events[0].id > page.lastEventId, true)
    const snap: BoardSnapshot = await me.get(`/boards/${board.board.id}`)
    assert.equal(snap.lastEventId, ids.at(-1))
    assert.equal((await me.call('GET', '/events?since=-1')).status, 400)
  })

  test('unknown routes and methods', async () => {
    assert.equal((await me.call('GET', '/nope')).status, 404)
    assert.equal((await me.call('PUT', '/projects')).status, 400)
    assert.equal((await me.call('GET', '/cards/not-a-key')).status, 404)
  })
})
