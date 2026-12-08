import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import WebSocket from 'ws'
import type { LiveMessage } from '../shared/api.ts'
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
