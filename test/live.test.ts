import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import WebSocket from 'ws'
import type { LiveMessage } from '../shared/api.ts'
import { parseClientMessage } from '../server/live.ts'
import { client, devLogin, startServer, type Client, type TestServer } from './helpers.ts'

/** Opens /live and collects messages. */
function connect(srv: TestServer, headers: Record<string, string>, since?: number) {
  const url = `${srv.base.replace('http', 'ws')}/api/v1/live${since === undefined ? '' : `?since=${since}`}`
  const ws = new WebSocket(url, { headers })
  const messages: LiveMessage[] = []
  const waiters: (() => void)[] = []
  ws.on('message', (data) => {
    messages.push(JSON.parse(String(data)))
    waiters.splice(0).forEach((w) => w())
  })
  const opened = new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve())
    ws.once('unexpected-response', (_req, res) => reject(new Error(`HTTP ${res.statusCode}`)))
    ws.once('error', reject)
  })
  async function waitFor(pred: (m: LiveMessage[]) => boolean, ms = 3000) {
    const deadline = Date.now() + ms
    while (!pred(messages)) {
      if (Date.now() > deadline) throw new Error(`timed out; got ${JSON.stringify(messages.map((m) => (m.t === 'event' ? m.event.type : m.t)))}`)
      await new Promise<void>((r) => {
        waiters.push(r)
        setTimeout(r, 50)
      })
    }
  }
  return { ws, messages, opened, waitFor }
}

describe('live WebSocket', () => {
  let srv: TestServer
  let web: Client
  let cookie: string
  let boardId: number

  before(async () => {
    srv = await startServer()
    cookie = await devLogin(srv.base, 'alice')
    web = client(srv.base, { cookie })
    await web.post('/projects', { key: 'LIVE', name: 'Live' })
    boardId = (await web.post('/projects/LIVE/boards', { name: 'B' })).board.id
  })
  after(() => srv.close())

  test('hello, then events as they commit, with via from the token', async () => {
    const { token } = await web.post('/tokens', { name: 'agent' })
    const live = connect(srv, { authorization: `Bearer ${token}` })
    await live.opened
    await live.waitFor((m) => m.length >= 1)
    const hello = live.messages[0]
    assert.equal(hello.t, 'hello')
    if (hello.t !== 'hello') return
    assert.equal(hello.me.via, 'agent')

    await client(srv.base, { token }).post('/cards', { boardId, title: 'pushed' })
    await live.waitFor((m) => m.some((x) => x.t === 'event' && x.event.type === 'card.created'))
    const ev = live.messages.find((x) => x.t === 'event' && x.event.type === 'card.created')!
    assert.ok(ev.t === 'event' && ev.event.via === 'agent' && ev.event.cardKey === 'LIVE-1')
    assert.ok(ev.t === 'event' && ev.event.id > hello.lastEventId)
    live.ws.close()
  })

  test('since replays what was missed, without duplicates', async () => {
    const snap = await web.get(`/boards/${boardId}`)
    await web.post('/cards', { boardId, title: 'missed 1' })
    await web.post('/cards', { boardId, title: 'missed 2' })
    const live = connect(srv, { cookie, origin: srv.base }, snap.lastEventId)
    await live.opened
    await live.waitFor((m) => m.filter((x) => x.t === 'event').length >= 2)
    await web.post('/cards', { boardId, title: 'live' })
    await live.waitFor((m) => m.filter((x) => x.t === 'event').length >= 3)
    const ids = live.messages.flatMap((x) => (x.t === 'event' ? [x.event.id] : []))
    assert.equal(new Set(ids).size, ids.length)
    assert.deepEqual(ids, [...ids].sort((a, b) => a - b))
    live.ws.close()
  })

  test('events from projects the caller is not in are not sent', async () => {
    const bobCookie = await devLogin(srv.base, 'bob')
    const bob = client(srv.base, { cookie: bobCookie })
    const live = connect(srv, { cookie: bobCookie, origin: srv.base })
    await live.opened
    await live.waitFor((m) => m.length >= 1)
    await web.post('/cards', { boardId, title: 'secret' })
    await bob.post('/projects', { key: 'BOB', name: 'Bob' })
    await live.waitFor((m) => m.some((x) => x.t === 'event' && x.event.type === 'project.created'))
    assert.ok(!live.messages.some((x) => x.t === 'event' && x.event.projectKey === 'LIVE'))

    // Added as a member: from then on the project's events arrive.
    await web.post('/projects/LIVE/members', { userId: (await bob.get('/me')).id })
    await web.post('/cards', { boardId, title: 'now visible' })
    await live.waitFor((m) => m.some((x) => x.t === 'event' && x.event.type === 'card.created' && x.event.card.title === 'now visible'))
    live.ws.close()
  })

  test('a follower gets notifications on the socket, nobody else does', async () => {
    const card = await web.post('/cards', { boardId, title: 'followed' })
    const bobCookie = await devLogin(srv.base, 'bob')
    const mine = connect(srv, { cookie, origin: srv.base })
    const his = connect(srv, { cookie: bobCookie, origin: srv.base })
    await Promise.all([mine.opened, his.opened])
    await Promise.all([mine.waitFor((m) => m.length >= 1), his.waitFor((m) => m.length >= 1)])
    await client(srv.base, { cookie: bobCookie }).post(`/cards/${card.key}/comments`, { body: 'hi' })
    await mine.waitFor((m) => m.some((x) => x.t === 'notification'))
    const n = mine.messages.find((x) => x.t === 'notification')
    assert.ok(n?.t === 'notification' && n.notification.event.type === 'comment.created' && !n.notification.read)
    await his.waitFor((m) => m.some((x) => x.t === 'event' && x.event.type === 'comment.created'))
    assert.ok(!his.messages.some((x) => x.t === 'notification'), 'his own comment does not notify him')
    mine.ws.close()
    his.ws.close()
  })

  test('cookie upgrades from another origin and unauthenticated upgrades are refused', async () => {
    await assert.rejects(connect(srv, { cookie, origin: 'https://evil.example' }).opened, /HTTP 403/)
    await assert.rejects(connect(srv, {}).opened, /HTTP 401/)
  })
})

describe('live cursors', () => {
  let srv: TestServer
  let alice: string
  let bob: string
  let carol: string
  let eve: string
  let b1: number
  let b2: number

  const at = (x: number) => ({ col: 1, x, y: 10 })
  const cursors = (l: ReturnType<typeof connect>) => l.messages.filter((m) => m.t === 'cursor')
  async function open(cookie: string) {
    const l = connect(srv, { cookie, origin: srv.base })
    await l.opened
    await l.waitFor((m) => m.length >= 1)
    return l
  }
  async function join(l: ReturnType<typeof connect>, boardId: number) {
    const before = srv.app.viewers(boardId)
    l.ws.send(JSON.stringify({ t: 'join', boardId }))
    const deadline = Date.now() + 3000
    while (srv.app.viewers(boardId) <= before) {
      if (Date.now() > deadline) throw new Error('join timed out')
      await new Promise((r) => setTimeout(r, 10))
    }
  }
  const send = (l: ReturnType<typeof connect>, m: object) => l.ws.send(JSON.stringify({ t: 'cursor', drag: null, ts: 1, ...m }))
  /** Creates a card on the board and waits until every socket saw it: what came before has arrived. */
  async function sentinel(title: string, ...ls: ReturnType<typeof connect>[]) {
    await client(srv.base, { cookie: alice }).post('/cards', { boardId: b1, title })
    await Promise.all(ls.map((l) => l.waitFor((m) => m.some((x) => x.t === 'event' && x.event.type === 'card.created' && x.event.card.title === title))))
  }

  before(async () => {
    srv = await startServer()
    alice = await devLogin(srv.base, 'alice')
    bob = await devLogin(srv.base, 'bob')
    carol = await devLogin(srv.base, 'carol')
    eve = await devLogin(srv.base, 'eve')
    const web = client(srv.base, { cookie: alice })
    await web.post('/projects', { key: 'CUR', name: 'Cursors' })
    b1 = (await web.post('/projects/CUR/boards', { name: 'One' })).board.id
    b2 = (await web.post('/projects/CUR/boards', { name: 'Two' })).board.id
    for (const c of [bob, carol]) await web.post('/projects/CUR/members', { userId: (await client(srv.base, { cookie: c }).get('/me')).id })
  })
  after(() => srv.close())

  test('a pointer reaches the others on the same board only, without email and not back to its sender', async () => {
    const [a, a2, b, c, e] = await Promise.all([open(alice), open(alice), open(bob), open(carol), open(eve)])
    await join(a, b1)
    await join(a2, b1)
    await join(b, b1)
    await join(c, b2)
    // Eve is in no project of this board: her join is ignored.
    e.ws.send(JSON.stringify({ t: 'join', boardId: b1 }))
    await new Promise((r) => setTimeout(r, 200))
    assert.equal(srv.app.viewers(b1), 3)
    send(e, { at: at(0.9) })

    send(a, { at: { card: 'CUR-1', x: 0.5, y: 0.25 }, drag: { card: 'CUR-1', dx: 20, dy: 12 }, extra: 'dropped' })
    await b.waitFor((m) => m.some((x) => x.t === 'cursor'))
    const got = cursors(b)[0]
    assert.ok(got.t === 'cursor')
    assert.equal(got.boardId, b1)
    assert.deepEqual(got.at, { card: 'CUR-1', x: 0.5, y: 0.25 })
    assert.deepEqual(got.drag, { card: 'CUR-1', dx: 20, dy: 12 })
    assert.equal(got.person.username, 'alice')
    assert.ok(!('email' in got.person) && !('extra' in got))

    await sentinel('after relay', a, a2, b, c)
    assert.equal(cursors(a).length, 0, 'no echo to the sender')
    assert.equal(cursors(a2).length, 0, 'no echo to the same person in another tab')
    assert.equal(cursors(c).length, 0, 'another board of the same project gets nothing')
    assert.equal(cursors(b).length, 1, "eve's pointer is not relayed")
    // Eve gets nothing: she sees no event of this project either, so her own project is the sentinel.
    await client(srv.base, { cookie: eve }).post('/projects', { key: 'EVE', name: 'Eve' })
    await e.waitFor((m) => m.some((x) => x.t === 'event' && x.event.type === 'project.created'))
    assert.equal(cursors(e).length, 0)
    for (const l of [a, a2, b, c, e]) l.ws.close()
  })

  test('a socket over its rate loses the excess', async () => {
    const saved = srv.config.cursorRate
    srv.config.cursorRate = { perSecond: 1, burst: 10 }
    try {
      const [a, b] = await Promise.all([open(alice), open(bob)])
      await join(a, b1)
      await join(b, b1)
      for (let i = 0; i < 60; i++) send(a, { at: at(i / 100) })
      await sentinel('after burst', b)
      const n = cursors(b).length
      assert.ok(n >= 10 && n <= 12, `relayed ${n} of 60`)
      a.ws.close()
      b.ws.close()
    } finally {
      srv.config.cursorRate = saved
    }
  })

  test('the others see the pointer go on close, on a board change and when the sender loses membership', async () => {
    const [a, b, c] = await Promise.all([open(alice), open(bob), open(carol)])
    for (const l of [a, b, c]) await join(l, b1)
    const gone = (l: ReturnType<typeof connect>, who: string) => cursors(l).some((m) => m.t === 'cursor' && m.person.username === who && m.at === null)

    send(b, { at: at(0.1) })
    await a.waitFor((m) => m.some((x) => x.t === 'cursor'))
    await join(b, b2)
    await a.waitFor(() => gone(a, 'bob'))

    send(c, { at: at(0.2) })
    await a.waitFor((m) => m.some((x) => x.t === 'cursor' && x.person.username === 'carol' && x.at !== null))
    await client(srv.base, { cookie: alice }).del(`/projects/CUR/members/${(await client(srv.base, { cookie: carol }).get('/me')).id}`)
    await a.waitFor(() => gone(a, 'carol'))
    // Removed, carol's pointer is no longer relayed.
    send(c, { at: at(0.3) })
    await sentinel('after removal', a)
    assert.ok(!cursors(a).some((m) => m.t === 'cursor' && m.person.username === 'carol' && m.at !== null && m.at.x === 0.3))

    const d = await open(bob)
    await join(d, b1)
    send(a, { at: at(0.4) })
    await d.waitFor((m) => m.some((x) => x.t === 'cursor'))
    a.ws.close()
    await d.waitFor(() => gone(d, 'alice'))
    for (const l of [b, c, d]) l.ws.close()
  })

  test('client frames are read field by field', () => {
    assert.deepEqual(parseClientMessage('{"t":"join","boardId":3,"x":1}'), { t: 'join', boardId: 3 })
    assert.deepEqual(parseClientMessage('{"t":"join","boardId":null}'), { t: 'join', boardId: null })
    assert.equal(parseClientMessage('{"t":"join","boardId":"3"}'), null)
    assert.equal(parseClientMessage('not json'), null)
    assert.equal(parseClientMessage('{"t":"event"}'), null)
    assert.equal(parseClientMessage('{"t":"cursor","at":{"card":"<img>","x":0,"y":0},"ts":1}'), null)
    assert.equal(parseClientMessage('{"t":"cursor","at":{"card":"A-1","col":2,"x":0,"y":0},"ts":1}'), null)
    assert.deepEqual(parseClientMessage('{"t":"cursor","at":{"col":2,"x":9,"y":1e9},"drag":{"col":2,"dx":-5,"dy":4},"ts":12.6}'), {
      t: 'cursor',
      at: { col: 2, x: 2, y: 20000 },
      drag: { col: 2, dx: 0, dy: 4 },
      ts: 13,
    })
  })
})
