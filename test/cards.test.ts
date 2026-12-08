// Attachments, covers, checklists, archive and trash, following and notifications.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import type { Attachment, BoardSnapshot, CardDetail, Checklist, NotificationsPage } from '../shared/api.ts'
import { client, devLogin, startServer, type Client, type TestServer } from './helpers.ts'

// A 3x2 PNG: signature, then an IHDR chunk with the width and height.
const PNG = Buffer.concat([
  Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'),
  Buffer.from([0, 0, 0, 3, 0, 0, 0, 2, 8, 6, 0, 0, 0]),
  Buffer.alloc(16),
])

describe('cards: attachments, checklists, trash, notifications', () => {
  let srv: TestServer
  let dataDir: string
  let alice: Client
  let bob: Client
  let aliceCookie: string
  let bobToken: string
  let board: BoardSnapshot

  before(async () => {
    dataDir = await mkdtemp(join(tmpdir(), 'schnipsel-test-'))
    srv = await startServer({ dataDir })
    aliceCookie = await devLogin(srv.base, 'alice')
    alice = client(srv.base, { cookie: aliceCookie })
    const bobCookie = await devLogin(srv.base, 'bob')
    bobToken = (await client(srv.base, { cookie: bobCookie }).post('/tokens', { name: 'build agent' })).token
    bob = client(srv.base, { token: bobToken })
    await alice.post('/projects', { key: 'SN', name: 'Snippets' })
    await alice.post('/projects/SN/members', { userId: (await bob.get('/me')).id })
    board = await alice.post('/projects/SN/boards', { name: 'Main' })
    await alice.post('/cards', { boardId: board.board.id, title: 'with files' })
    await alice.post('/cards', { boardId: board.board.id, title: 'second' })
  })
  after(async () => {
    await srv.close()
    await rm(dataDir, { recursive: true, force: true })
  })

  const upload = (auth: Record<string, string>, key: string, name: string, type: string, body: Buffer) =>
    fetch(`${srv.base}/api/v1/cards/${key}/attachments?name=${encodeURIComponent(name)}`, {
      method: 'POST',
      headers: { ...auth, 'content-type': type },
      body: new Uint8Array(body),
    })

  test('an uploaded image is sniffed, measured and becomes the cover', async () => {
    const res = await upload({ cookie: aliceCookie, origin: srv.base }, 'SN-1', 'shot.png', 'image/png', PNG)
    assert.equal(res.status, 201)
    const a: Attachment = await res.json()
    assert.equal(a.image, true)
    assert.deepEqual([a.width, a.height, a.size], [3, 2, PNG.length])
    assert.equal(a.url, `/api/v1/attachments/${a.id}/content`)
    const card: CardDetail = await alice.get('/cards/SN-1')
    assert.equal(card.cover?.attachmentId, a.id)
    assert.equal(card.attachmentCount, 1)
    assert.equal(card.attachments[0].name, 'shot.png')

    const file = await fetch(`${srv.base}${a.url}`, { headers: { cookie: aliceCookie } })
    assert.equal(file.status, 200)
    assert.equal(file.headers.get('content-type'), 'image/png')
    assert.match(file.headers.get('content-disposition') ?? '', /^inline/)
    assert.equal(file.headers.get('x-content-type-options'), 'nosniff')
    assert.deepEqual(Buffer.from(await file.arrayBuffer()), PNG)
  })

  test('a file claiming to be an image but not one downloads as a plain file', async () => {
    const res = await upload({ authorization: `Bearer ${bobToken}` }, 'SN-1', 'evil.png', 'image/png', Buffer.from('<script>alert(1)</script>'))
    assert.equal(res.status, 201)
    const a: Attachment = await res.json()
    assert.equal(a.image, false)
    assert.equal(a.contentType, 'application/octet-stream')
    assert.equal(a.via, 'build agent')
    const file = await fetch(`${srv.base}${a.url}`, { headers: { cookie: aliceCookie } })
    assert.match(file.headers.get('content-disposition') ?? '', /^attachment/)
    assert.equal((await alice.get('/cards/SN-1')).attachmentCount, 2, 'the first image stays the cover')
  })

  test('a cookie upload needs an Origin, and strangers get 404', async () => {
    assert.equal((await upload({ cookie: aliceCookie }, 'SN-1', 'x.txt', 'text/plain', Buffer.from('x'))).status, 403)
    const eve = client(srv.base, { cookie: await devLogin(srv.base, 'eve') })
    const a = (await alice.get('/cards/SN-1')).attachments[0] as Attachment
    assert.equal((await eve.call('GET', `/attachments/${a.id}/content`)).status, 404)
    assert.equal((await eve.call('DELETE', `/attachments/${a.id}`)).status, 404)
  })

  test('the cover can be set, cleared, and goes when its attachment is deleted', async () => {
    const card: CardDetail = await alice.get('/cards/SN-1')
    const [img, other] = card.attachments
    assert.equal((await alice.call('PATCH', '/cards/SN-1', { coverAttachmentId: other.id })).status, 400, 'not an image')
    assert.equal((await alice.patch('/cards/SN-1', { coverAttachmentId: null })).cover, null)
    assert.equal((await alice.patch('/cards/SN-1', { coverAttachmentId: img.id })).cover.attachmentId, img.id)
    await alice.del(`/attachments/${img.id}`)
    const after: CardDetail = await alice.get('/cards/SN-1')
    assert.equal(after.cover, null)
    assert.equal(after.attachmentCount, 1)
    assert.equal((await fetch(`${srv.base}${img.url}`, { headers: { cookie: aliceCookie } })).status, 404)
    const { events } = await alice.get('/events?card=SN-1')
    assert.deepEqual(
      events.filter((e: any) => e.type.startsWith('attachment.')).map((e: any) => e.type),
      ['attachment.added', 'attachment.added', 'attachment.removed'],
    )
  })

  test('checklists keep their items in order and count toward the card', async () => {
    let list: Checklist = await alice.post('/cards/SN-2/checklists', { name: 'Steps' })
    list = await alice.post(`/checklists/${list.id}/items`, { text: 'one' })
    list = await alice.post(`/checklists/${list.id}/items`, { text: 'three' })
    list = await alice.post(`/checklists/${list.id}/items`, { text: 'two', position: 1 })
    assert.deepEqual(list.items.map((i) => i.text), ['one', 'two', 'three'])
    list = await alice.patch(`/checklist-items/${list.items[0].id}`, { done: true })
    list = await alice.patch(`/checklist-items/${list.items[2].id}`, { position: 0, text: 'three!' })
    assert.deepEqual(list.items.map((i) => [i.text, i.done]), [['three!', false], ['one', true], ['two', false]])
    assert.deepEqual(list.items.map((i) => i.position), [0, 1, 2])
    let snap: BoardSnapshot = await alice.get(`/boards/${board.board.id}`)
    assert.deepEqual(snap.cards.find((c) => c.key === 'SN-2')?.checklist, { total: 3, done: 1 })

    const second: Checklist = await alice.post('/cards/SN-2/checklists', { name: 'First', position: 0 })
    assert.deepEqual((await alice.get('/cards/SN-2')).checklists.map((c: Checklist) => c.name), ['First', 'Steps'])
    list = await alice.call('DELETE', `/checklist-items/${list.items[1].id}`).then((r) => r.body)
    assert.deepEqual(list.items.map((i) => i.text), ['three!', 'two'])
    await alice.del(`/checklists/${second.id}`)
    snap = await alice.get(`/boards/${board.board.id}`)
    assert.deepEqual(snap.cards.find((c) => c.key === 'SN-2')?.checklist, { total: 2, done: 0 })
    assert.equal((await alice.call('POST', `/checklists/${list.id}/items`, { text: '' })).status, 400)
  })

  test('archived and trashed cards leave the board and show in their lists', async () => {
    const c = await alice.post('/cards', { boardId: board.board.id, title: 'old' })
    const d = await alice.post('/cards', { boardId: board.board.id, title: 'junk' })
    await alice.del(`/cards/${c.key}`)
    await alice.patch(`/cards/${d.key}`, { trashed: true })
    const snap: BoardSnapshot = await alice.get(`/boards/${board.board.id}`)
    assert.ok(!snap.cards.some((x) => x.key === c.key || x.key === d.key))
    const archived = await alice.get(`/boards/${board.board.id}/cards?state=archived`)
    const trashed = await alice.get(`/boards/${board.board.id}/cards?state=trashed`)
    assert.deepEqual(archived.cards.map((x: any) => x.key), [c.key])
    assert.deepEqual(trashed.cards.map((x: any) => [x.key, x.trashed]), [[d.key, true]])
    assert.equal((await alice.call('GET', `/boards/${board.board.id}/cards?state=gone`)).status, 400)
    assert.ok(!(await alice.get(`/search?q=junk`)).cards.length, 'search skips the trash')
    await alice.patch(`/cards/${d.key}`, { trashed: false })
    assert.ok((await alice.get(`/boards/${board.board.id}`)).cards.some((x: any) => x.key === d.key))
  })

  test('followers are notified of others\' changes and of their own agents\' work', async () => {
    const bobWeb = client(srv.base, { cookie: await devLogin(srv.base, 'bob') })
    const card = await alice.post('/cards', { boardId: board.board.id, title: 'watched' })
    let page: NotificationsPage = await alice.get('/notifications')
    const before = page.unread
    await bobWeb.patch(`/cards/${card.key}`, { title: 'watched!' })
    page = await alice.get('/notifications?unread=true')
    assert.equal(page.unread, before + 1)
    assert.equal(page.notifications[0].event.type, 'card.updated')
    assert.equal(page.notifications[0].event.cardKey, card.key)

    // Bob comments in the browser: he follows the card but is not notified of his own comment.
    await bobWeb.post(`/cards/${card.key}/comments`, { body: 'on it' })
    assert.equal((await bobWeb.get(`/cards/${card.key}`)).following, true)
    const bobBefore = (await bobWeb.get('/notifications')).unread
    await bob.post(`/cards/${card.key}/comments`, { body: 'agent: done' })
    assert.equal((await bobWeb.get('/notifications')).unread, bobBefore + 1, 'his agent\'s comment notifies him')

    await alice.call('DELETE', `/cards/${card.key}/follow`)
    const quiet = (await alice.get('/notifications')).unread
    await bobWeb.patch(`/cards/${card.key}`, { title: 'watched?' })
    assert.equal((await alice.get('/notifications')).unread, quiet)
    assert.equal((await alice.call('PUT', `/cards/${card.key}/follow`)).status, 204)
    assert.equal((await alice.get(`/cards/${card.key}`)).following, true)

    const ids = (await alice.get('/notifications?unread=true')).notifications.map((n: any) => n.id)
    assert.deepEqual(await alice.post('/notifications/read', { ids: ids.slice(0, 1) }), { unread: ids.length - 1 })
    assert.deepEqual(await alice.post('/notifications/read', { all: true }), { unread: 0 })
    assert.equal((await alice.call('POST', '/notifications/read', { ids: ['x'] })).status, 400)
  })

  test('someone removed from the project gets no more notifications from it', async () => {
    const carol = client(srv.base, { cookie: await devLogin(srv.base, 'carol') })
    const carolId = (await carol.get('/me')).id
    await alice.post('/projects/SN/members', { userId: carolId })
    const card = await carol.post('/cards', { boardId: board.board.id, title: 'carol\'s' })
    await alice.post(`/cards/${card.key}/comments`, { body: 'one' })
    assert.equal((await carol.get('/notifications')).unread, 1)
    await alice.del(`/projects/SN/members/${carolId}`)
    assert.deepEqual(await carol.get('/notifications'), { notifications: [], unread: 0 })
    await alice.post(`/cards/${card.key}/comments`, { body: 'two' })
    await alice.post('/projects/SN/members', { userId: carolId })
    const page: NotificationsPage = await carol.get('/notifications')
    assert.equal(page.notifications.filter((n) => n.event.type === 'comment.created').length, 1, 'nothing arrived while she was out')
    assert.equal((await carol.get(`/cards/${card.key}`)).following, false, 'removal ends following')
  })

  test('card keys are never reused, also after the last card goes to the trash', async () => {
    const a: CardDetail = await alice.post('/cards', { boardId: board.board.id, title: 'to trash' })
    await alice.patch(`/cards/${a.key}`, { trashed: true })
    const b: CardDetail = await alice.post('/cards', { boardId: board.board.id, title: 'after' })
    assert.equal(b.key, `SN-${a.number + 1}`)
    // A board with cards, trashed ones too, cannot be deleted, so no card row ever goes away.
    await assert.rejects(alice.del(`/boards/${board.board.id}`), /409/)
  })
})
