// Reordering lists: PATCH /columns/:id with a position, as the board's list drag and the
// "Move left" and "Move right" menu items send it.
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import type { BoardSnapshot, EventsPage, SchnipselEvent } from '../shared/api.ts'
import { client, devLogin, startServer, type Client, type TestServer } from './helpers.ts'

describe('list order', () => {
  let srv: TestServer
  let me: Client
  let boardId: number

  before(async () => {
    srv = await startServer()
    me = client(srv.base, { cookie: await devLogin(srv.base, 'alice') })
    await me.post('/projects', { key: 'LO', name: 'Order' })
    const board: BoardSnapshot = await me.post('/projects/LO/boards', {
      name: 'Main',
      columns: [
        { name: 'To do', status: 'todo' },
        { name: 'Doing', status: 'doing' },
        { name: 'Done', status: 'done' },
        { name: 'Review', status: 'review' },
      ],
    })
    boardId = board.board.id
  })
  after(() => srv.close())

  const order = async () => ((await me.get(`/boards/${boardId}`)) as BoardSnapshot).columns.map((c) => [c.name, c.position])
  const id = async (name: string) => ((await me.get(`/boards/${boardId}`)) as BoardSnapshot).columns.find((c) => c.name === name)!.id
  const events = async (): Promise<SchnipselEvent[]> => {
    const all: SchnipselEvent[] = []
    let since = 0
    for (;;) {
      const page: EventsPage = await me.get(`/events?project=LO&since=${since}`)
      all.push(...page.events)
      if (!page.more) return all
      since = page.lastEventId
    }
  }

  test('the last list moves to the front and back again, with positions 0..n-1', async () => {
    const review = await id('Review')
    await me.patch(`/columns/${review}`, { position: 0 })
    assert.deepEqual(await order(), [
      ['Review', 0],
      ['To do', 1],
      ['Doing', 2],
      ['Done', 3],
    ])
    await me.patch(`/columns/${review}`, { position: 3 })
    assert.deepEqual(await order(), [
      ['To do', 0],
      ['Doing', 1],
      ['Done', 2],
      ['Review', 3],
    ])
  })

  test('one step left puts Review next to Done, before it', async () => {
    const moved = await me.patch(`/columns/${await id('Review')}`, { position: 2 })
    assert.equal(moved.position, 2)
    assert.deepEqual((await order()).map(([n]) => n), ['To do', 'Doing', 'Review', 'Done'])
  })

  test('a position past the end puts the list last; a negative one is refused', async () => {
    await me.patch(`/columns/${await id('To do')}`, { position: 99 })
    assert.deepEqual((await order()).map(([n]) => n), ['Doing', 'Review', 'Done', 'To do'])
    assert.equal((await me.call('PATCH', `/columns/${await id('Done')}`, { position: -1 })).status, 400)
    await me.patch(`/columns/${await id('To do')}`, { position: 0 })
  })

  test('a move emits column.updated with the new position, and keeps name and status', async () => {
    const done = await id('Done')
    await me.patch(`/columns/${done}`, { position: 0 })
    const e = (await events()).filter((x) => x.type === 'column.updated').at(-1) as Extract<SchnipselEvent, { type: 'column.updated' }>
    assert.equal(e.column.id, done)
    assert.equal(e.column.position, 0)
    assert.deepEqual([e.column.name, e.column.status], ['Done', 'done'])
  })
})
