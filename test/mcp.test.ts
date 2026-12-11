import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { promisify } from 'node:util'
import type { Attachment, BoardSnapshot } from '../shared/api.ts'
import { client, devLogin, startServer, type Client, type TestServer } from './helpers.ts'
import { connect, mcp, tool } from './oauth-helpers.ts'

describe('MCP', () => {
  let srv: TestServer
  let alice: Client
  /** alice through an MCP client named claude.ai. */
  let agent: string
  /** bob, who is in no project of alice's. */
  let stranger: string
  let board: BoardSnapshot

  before(async () => {
    srv = await startServer()
    const aliceCookie = await devLogin(srv.base, 'alice')
    alice = client(srv.base, { cookie: aliceCookie })
    await devLogin(srv.base, 'carol')
    await alice.post('/projects', { key: 'SN', name: 'Snippets' })
    board = await alice.post('/projects/SN/boards', { name: 'Main' })
    await alice.post('/cards', { boardId: board.board.id, title: 'First card', description: 'Hello' })
    const carol = (await alice.get('/users')).find((u: any) => u.username === 'carol')
    await alice.post('/projects/SN/members', { userId: carol.id })
    agent = (await connect(srv.base, aliceCookie, { name: 'claude.ai' })).access
    stranger = (await connect(srv.base, await devLogin(srv.base, 'bob'), { name: 'bob agent' })).access
  })
  after(() => srv.close())

  test('initialize, ping and tools/list', async () => {
    const init = await mcp(srv.base, agent, 'initialize', { protocolVersion: '2099-01-01', capabilities: {}, clientInfo: { name: 't', version: '1' } })
    assert.equal(init.body.result.serverInfo.name, 'quest')
    assert.equal(init.body.result.serverInfo.title, 'QUEST')
    assert.equal(init.body.result.protocolVersion, '2025-11-25', 'an unknown version gets the newest')
    assert.ok(init.body.result.capabilities.tools)
    assert.equal((await mcp(srv.base, agent, 'notifications/initialized', undefined, null)).status, 202)
    assert.deepEqual((await mcp(srv.base, agent, 'ping')).body.result, {})
    const tools = (await mcp(srv.base, agent, 'tools/list')).body.result.tools
    assert.deepEqual(
      tools.map((t: any) => t.name),
      ['boards', 'search', 'card', 'create_card', 'update_card', 'move_card', 'comment', 'link', 'checklist', 'attach'],
    )
    for (const t of tools) assert.equal(t.inputSchema.type, 'object')
    assert.equal((await mcp(srv.base, agent, 'nope')).body.error.code, -32601)
    assert.equal((await mcp(srv.base, agent, 'tools/call', { name: 'nope' })).body.error.code, -32602)
  })

  test('GET /mcp has no stream', async () => {
    const res = await fetch(`${srv.base}/mcp`, { headers: { authorization: `Bearer ${agent}` } })
    assert.equal(res.status, 405)
  })

  test('a personal token works too', async () => {
    const tok = await alice.post('/tokens', { name: 'claude code' })
    const r = await tool(srv.base, tok.token, 'search', { query: 'SN-1' })
    assert.match(r.text, /^SN-1 \[todo\] First card/)
  })

  test('boards', async () => {
    const list = await tool(srv.base, agent, 'boards')
    assert.equal(list.text, `SN Snippets\n  board ${board.board.id}: Main`)
    const one = await tool(srv.base, agent, 'boards', { board: board.board.id })
    assert.match(one.text, /## To do \(todo, column \d+\): 1 card\nSN-1 \[todo\] First card/)
    assert.match(one.text, /Members: alice \(Alice\), carol \(Carol\)/)

    assert.equal((await tool(srv.base, stranger, 'boards')).text, 'You are not a member of any project.')
    const denied = await tool(srv.base, stranger, 'boards', { board: board.board.id })
    assert.equal(denied.isError, true)
    assert.match(denied.text, /No board/)
  })

  test('search', async () => {
    const r = await tool(srv.base, agent, 'search', { query: 'first' })
    assert.match(r.text, /^SN-1 \[todo\] First card$/m)
    assert.equal((await tool(srv.base, agent, 'search', { query: 'zzz' })).text, 'No cards match "zzz".')
    assert.equal((await tool(srv.base, stranger, 'search', { query: 'first' })).text, 'No cards match "first".')
    assert.equal((await tool(srv.base, agent, 'search', {})).isError, true)
  })

  test('card', async () => {
    const r = await tool(srv.base, agent, 'card', { key: 'sn-1' })
    assert.match(r.text, /^SN-1: First card\n/)
    assert.match(r.text, /column To do \(todo\)/)
    assert.match(r.text, /\nHello\n?/)
    const denied = await tool(srv.base, stranger, 'card', { key: 'SN-1' })
    assert.deepEqual(denied, { text: 'No card SN-1', isError: true })
  })

  test('create_card', async () => {
    const r = await tool(srv.base, agent, 'create_card', { project: 'SN', title: 'From the agent', column: 'doing', priority: 'high', labels: ['mcp'], assignee: 'carol' })
    assert.match(r.text, /^Created SN-2 in In progress on board \d+\.\nSN-2 \[doing\] From the agent · @carol · high · #mcp$/)
    const sub = await tool(srv.base, agent, 'create_card', { parent: 'SN-2', title: 'A sub-task' })
    assert.match(sub.text, /^Created SN-3 .*sub-task of SN-2/)
    const onBoard = await tool(srv.base, agent, 'create_card', { board: board.board.id, title: 'By board id', column: 'Done' })
    assert.match(onBoard.text, /SN-4 \[done\]/)

    // Recorded as alice, via the connection's name.
    const events = await alice.get('/events?card=SN-2')
    assert.equal(events.events[0].type, 'card.created')
    assert.equal(events.events[0].actor.username, 'alice')
    assert.equal(events.events[0].via, 'claude.ai')

    assert.equal((await tool(srv.base, agent, 'create_card', { project: 'SN', title: 'x', assignee: 'bob' })).isError, true, 'bob is no member')
    assert.equal((await tool(srv.base, agent, 'create_card', { project: 'SN', title: 'x', column: 'Nowhere' })).isError, true)
    const denied = await tool(srv.base, stranger, 'create_card', { project: 'SN', title: 'intruder' })
    assert.deepEqual(denied, { text: 'No project SN', isError: true })
    assert.equal((await tool(srv.base, stranger, 'create_card', { board: board.board.id, title: 'intruder' })).isError, true)
    assert.equal((await tool(srv.base, stranger, 'create_card', { parent: 'SN-1', title: 'intruder' })).isError, true)
  })

  test('update_card', async () => {
    const r = await tool(srv.base, agent, 'update_card', { key: 'SN-1', title: 'Renamed', priority: 'low', due: '2026-12-24', assignee: 'me' })
    assert.equal(r.text, 'Updated SN-1.\nSN-1 [todo] Renamed · @alice · low · due 2026-12-24')
    const cleared = await tool(srv.base, agent, 'update_card', { key: 'SN-1', priority: null, assignee: 'none' })
    assert.equal(cleared.text, 'Updated SN-1.\nSN-1 [todo] Renamed · due 2026-12-24')
    assert.equal((await tool(srv.base, agent, 'update_card', { key: 'SN-1' })).isError, true)
    const ev = (await alice.get('/events?card=SN-1')).events.filter((e: any) => e.type === 'card.updated')
    assert.ok(ev.length >= 2 && ev.every((e: any) => e.via === 'claude.ai'))
    assert.deepEqual(await tool(srv.base, stranger, 'update_card', { key: 'SN-1', title: 'mine' }), { text: 'No card SN-1', isError: true })
  })

  test('move_card', async () => {
    const r = await tool(srv.base, agent, 'move_card', { key: 'SN-1', column: 'In progress' })
    assert.equal(r.text, 'Moved SN-1 from To do to In progress (doing).')
    assert.equal((await tool(srv.base, agent, 'move_card', { key: 'SN-1', column: 'done' })).text, 'Moved SN-1 from In progress to Done (done).')
    const bad = await tool(srv.base, agent, 'move_card', { key: 'SN-1', column: 'Later' })
    assert.equal(bad.isError, true)
    assert.match(bad.text, /Columns: To do \(todo, column \d+\)/)
    assert.deepEqual(await tool(srv.base, stranger, 'move_card', { key: 'SN-1', column: 'todo' }), { text: 'No card SN-1', isError: true })
    assert.equal((await alice.get('/cards/SN-1')).category, 'done')
  })

  test('comment', async () => {
    const r = await tool(srv.base, agent, 'comment', { key: 'SN-1', body: 'Looked into it' })
    assert.match(r.text, /^Commented on SN-1 \(comment \d+\)\.$/)
    const comments = await alice.get('/cards/SN-1/comments')
    assert.equal(comments.at(-1).via, 'claude.ai')
    assert.match((await tool(srv.base, agent, 'card', { key: 'SN-1' })).text, /- @alice via claude\.ai, .*: Looked into it/)
    assert.deepEqual(await tool(srv.base, stranger, 'comment', { key: 'SN-1', body: 'hi' }), { text: 'No card SN-1', isError: true })
  })

  test('link', async () => {
    assert.equal((await tool(srv.base, agent, 'link', { key: 'SN-1', kind: 'branch', ref: 'feat/mcp' })).text, 'Linked branch feat/mcp to SN-1.')
    assert.equal((await tool(srv.base, agent, 'link', { key: 'SN-1', kind: 'pr', ref: 'https://git.example.com/o/r/pull/7' })).text, 'Linked pr https://git.example.com/o/r/pull/7 to SN-1.')
    assert.equal((await tool(srv.base, agent, 'link', { key: 'SN-1', kind: 'session', ref: 'abc123', title: 'agent session' })).text, 'Linked session abc123 to SN-1.')
    const links = await alice.get('/cards/SN-1/links')
    assert.deepEqual(links.map((l: any) => [l.kind, l.via]), [['branch', 'claude.ai'], ['pr', 'claude.ai'], ['session', 'claude.ai']])
    assert.equal(links[1].url, 'https://git.example.com/o/r/pull/7')
    assert.equal((await tool(srv.base, agent, 'link', { key: 'SN-1', kind: 'ticket', ref: 'x' })).isError, true)
    assert.deepEqual(await tool(srv.base, stranger, 'link', { key: 'SN-1', kind: 'branch', ref: 'x' }), { text: 'No card SN-1', isError: true })
  })

  test('checklist', async () => {
    const added = await tool(srv.base, agent, 'checklist', { key: 'SN-1', add: ['Write tests', 'Update docs'] })
    assert.match(added.text, /^SN-1\nChecklist "Checklist" \(id \d+\), 0\/2 done\n {2}\[ \] Write tests \(item \d+\)\n {2}\[ \] Update docs \(item \d+\)$/)
    const ticked = await tool(srv.base, agent, 'checklist', { key: 'SN-1', tick: ['write tests'] })
    assert.match(ticked.text, /1\/2 done\n {2}\[x\] Write tests/)
    const itemId = Number(/Update docs \(item (\d+)\)/.exec(ticked.text)![1])
    assert.match((await tool(srv.base, agent, 'checklist', { key: 'SN-1', tick: [itemId] })).text, /2\/2 done/)
    assert.match((await tool(srv.base, agent, 'checklist', { key: 'SN-1', untick: ['docs'] })).text, /1\/2 done/)

    const release = await tool(srv.base, agent, 'checklist', { key: 'SN-1', checklist: 'Release', add: ['Tag'] })
    assert.match(release.text, /Checklist "Release" \(id \d+\), 0\/1 done/)
    assert.match((await tool(srv.base, agent, 'checklist', { key: 'SN-1', checklist: 'Release', tick: ['Tag'] })).text, /"Release" \(id \d+\), 1\/1 done/)
    assert.equal((await tool(srv.base, agent, 'checklist', { key: 'SN-1', tick: ['nothing like it'] })).isError, true)
    assert.equal((await tool(srv.base, agent, 'checklist', { key: 'SN-1', checklist: 'Missing', tick: ['Tag'] })).isError, true)

    const ev = (await alice.get('/events?card=SN-1')).events.filter((e: any) => e.type.startsWith('checklist.'))
    assert.ok(ev.length > 0 && ev.every((e: any) => e.via === 'claude.ai'))
    assert.deepEqual(await tool(srv.base, stranger, 'checklist', { key: 'SN-1', add: ['x'] }), { text: 'No card SN-1', isError: true })
    assert.deepEqual(await tool(srv.base, stranger, 'checklist', { key: 'SN-1' }), { text: 'No card SN-1', isError: true })
  })

  test('a batch of messages gets a batch of answers', async () => {
    const res = await fetch(`${srv.base}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${agent}` },
      body: JSON.stringify([
        { jsonrpc: '2.0', id: 1, method: 'ping' },
        { jsonrpc: '2.0', method: 'notifications/initialized' },
        { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'search', arguments: { query: 'SN-1' } } },
      ]),
    })
    const body = await res.json()
    assert.deepEqual(body.map((m: any) => m.id), [1, 2])
  })
})

// A 3x2 PNG: signature, then an IHDR chunk with the width and height.
const PNG = Buffer.concat([
  Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'),
  Buffer.from([0, 0, 0, 3, 0, 0, 0, 2, 8, 6, 0, 0, 0]),
  Buffer.alloc(16),
])

describe('MCP attach and upload links', () => {
  let srv: TestServer
  let dataDir: string
  let alice: Client
  let aliceCookie: string
  let agent: string
  let stranger: string

  before(async () => {
    dataDir = await mkdtemp(join(tmpdir(), 'quest-test-'))
    srv = await startServer({ dataDir })
    aliceCookie = await devLogin(srv.base, 'alice')
    alice = client(srv.base, { cookie: aliceCookie })
    await alice.post('/projects', { key: 'SN', name: 'Snippets' })
    const board: BoardSnapshot = await alice.post('/projects/SN/boards', { name: 'Main' })
    await alice.post('/cards', { boardId: board.board.id, title: 'Compare renders' })
    await alice.post('/cards', { boardId: board.board.id, title: 'Another card' })
    agent = (await connect(srv.base, aliceCookie, { name: 'claude.ai' })).access
    stranger = (await connect(srv.base, await devLogin(srv.base, 'bob'), { name: 'bob agent' })).access
  })
  after(async () => {
    await srv.close()
    await rm(dataDir, { recursive: true, force: true })
  })

  /** A new upload link for the card, and the command the tool printed. */
  const link = async (key = 'SN-1', files?: string[], token = agent) => {
    const r = await tool(srv.base, token, 'attach', { key, ...(files ? { files } : {}) })
    assert.equal(r.isError, false, r.text)
    const url = /^(http\S+)$/m.exec(r.text)![1]
    const command = /^(curl .*)$/m.exec(r.text)![1]
    return { url, command, text: r.text }
  }

  const post = (url: string, files: { name: string; type?: string; bytes: Buffer }[]) => {
    const form = new FormData()
    for (const f of files) form.append('file', new Blob([new Uint8Array(f.bytes)], { type: f.type ?? 'application/octet-stream' }), f.name)
    return fetch(url, { method: 'POST', body: form })
  }

  const linkRow = async (url: string) =>
    (await srv.app.db.query('select * from upload_links where hash = encode(sha256(convert_to($1, \'utf8\')), \'hex\')', [url.split('/').at(-1)])).rows[0]

  test('attach gives a single-use link on PUBLIC_URL and the curl command', async () => {
    const { url, command, text } = await link('sn-1', ['/home/me/shots/before.png', '/home/me/shots/after.png'])
    assert.match(url, new RegExp(`^${srv.config.publicUrl}/uploads/SN-1/snu_[A-Za-z0-9_-]{43}$`))
    assert.match(text, /single use, until \d{4}-\d\d-\d\d \d\d:\d\d UTC, at most 25 MB and 20 files in all/)
    assert.equal(command, `curl -sS --fail-with-body -F 'file=@"/home/me/shots/before.png"' -F 'file=@"/home/me/shots/after.png"' '${url}'`)
    const row = await linkRow(url)
    assert.equal(row.via, 'claude.ai')
    assert.ok(row.grant_id, 'bound to the connection')
    assert.ok(new Date(row.expires_at).getTime() - Date.now() <= 10 * 60_000)
    // The secret itself is not stored.
    assert.equal(JSON.stringify(row).includes(url.split('/').at(-1)!), false)
  })

  test('an upload stores the files like the REST route, as the person via the connection', async () => {
    const { url } = await link()
    const res = await post(url, [
      { name: 'before.png', type: 'image/png', bytes: PNG },
      { name: 'notes.txt', type: 'text/plain', bytes: Buffer.from('diff notes') },
    ])
    assert.equal(res.status, 201)
    const body = await res.json()
    const [png, txt] = body.attachments as Attachment[]
    assert.deepEqual([png.name, png.contentType, png.image, png.width, png.height], ['before.png', 'image/png', true, 3, 2])
    assert.deepEqual([txt.name, txt.contentType, txt.image], ['notes.txt', 'text/plain', false])
    assert.equal(png.via, 'claude.ai')
    assert.equal(png.createdBy.username, 'alice')
    assert.equal(body.markdown, `![before.png](/api/v1/attachments/${png.id}/content)\n[notes.txt](/api/v1/attachments/${txt.id}/content)`)

    const card = await alice.get('/cards/SN-1')
    assert.equal(card.cover?.attachmentId, png.id, 'the first image becomes the cover')
    const file = await fetch(`${srv.base}${png.url}`, { headers: { cookie: aliceCookie } })
    assert.deepEqual(Buffer.from(await file.arrayBuffer()), PNG)
    const events = (await alice.get('/events?card=SN-1')).events.filter((e: any) => e.type === 'attachment.added')
    assert.equal(events.length, 2)
    assert.ok(events.every((e: any) => e.via === 'claude.ai' && e.actor.username === 'alice'))

    const shown = await tool(srv.base, agent, 'card', { key: 'SN-1' })
    assert.match(shown.text, new RegExp(`\\n {2}#${png.id} before\\.png \\(image/png, \\d+ B, 3×2\\): !\\[before\\.png\\]\\(/api/v1/attachments/${png.id}/content\\)`))
    assert.match(shown.text, new RegExp(`\\n {2}#${txt.id} notes\\.txt \\(text/plain, 10 B\\): \\[notes\\.txt\\]`))
  })

  test('a link works once', async () => {
    const { url } = await link()
    assert.equal((await post(url, [{ name: 'a.txt', bytes: Buffer.from('a') }])).status, 201)
    const again = await post(url, [{ name: 'b.txt', bytes: Buffer.from('b') }])
    assert.equal(again.status, 409)
    assert.match((await again.json()).error.message, /used already/)
  })

  test('two uploads racing on one link: one wins', async () => {
    const { url } = await link()
    const results = await Promise.all([1, 2, 3].map((n) => post(url, [{ name: `${n}.txt`, bytes: Buffer.from(String(n)) }])))
    assert.deepEqual(results.map((r) => r.status).sort(), [201, 409, 409])
  })

  test('an unknown or altered secret, or another card, is refused and leaves the link unused', async () => {
    const { url } = await link()
    const secret = url.split('/').at(-1)!
    const altered = `${secret.slice(0, -1)}${secret.endsWith('A') ? 'B' : 'A'}`
    for (const bad of [url.replace(secret, altered), url.replace('/SN-1/', '/SN-2/'), url.replace(secret, 'snu_nothing'), `${srv.base}/uploads/SN-1`]) {
      const res = await post(bad, [{ name: 'x.txt', bytes: Buffer.from('x') }])
      assert.equal(res.status, 404, bad)
    }
    assert.equal((await linkRow(url)).used_at, null)
    assert.equal((await fetch(url)).status, 405, 'only POST')
    assert.equal((await post(url, [{ name: 'x.txt', bytes: Buffer.from('x') }])).status, 201)
    assert.equal((await alice.get('/cards/SN-2')).attachmentCount, 0)
  })

  test('an expired link is refused', async () => {
    const { url } = await link()
    await srv.app.db.query(`update upload_links set expires_at = now() - interval '1 second' where hash = encode(sha256(convert_to($1, 'utf8')), 'hex')`, [url.split('/').at(-1)])
    const res = await post(url, [{ name: 'x.txt', bytes: Buffer.from('x') }])
    assert.equal(res.status, 403)
    assert.match((await res.json()).error.message, /expired/)
  })

  test('the size cap counts all files together, and a refused upload leaves the link unused', async () => {
    const { url } = await link()
    await srv.app.db.query(`update upload_links set max_bytes = 100 where hash = encode(sha256(convert_to($1, 'utf8')), 'hex')`, [url.split('/').at(-1)])
    const res = await post(url, [
      { name: 'a.bin', bytes: Buffer.alloc(60, 1) },
      { name: 'b.bin', bytes: Buffer.alloc(60, 2) },
    ])
    assert.equal(res.status, 400)
    assert.match((await res.json()).error.message, /larger than 100 B in all/)
    const huge = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: new Uint8Array(200 * 1024) })
    assert.equal(huge.status, 400)
    assert.equal((await post(url, [{ name: 'empty.txt', bytes: Buffer.alloc(0) }])).status, 400, 'an empty file')
    assert.equal((await fetch(url, { method: 'POST', body: new FormData() })).status, 400, 'no file')
    const fieldOnly = new FormData()
    fieldOnly.append('note', 'just text')
    assert.equal((await fetch(url, { method: 'POST', body: fieldOnly })).status, 400, 'a text field is no file')
    const broken = await fetch(url, { method: 'POST', headers: { 'content-type': 'multipart/form-data; boundary=abc' }, body: '--abc\r\nno end' })
    assert.equal(broken.status, 400)
    assert.equal((await linkRow(url)).used_at, null)
    assert.equal((await post(url, [{ name: 'small.bin', bytes: Buffer.alloc(100, 3) }])).status, 201)
  })

  test('the bytes decide the type, as on the REST route', async () => {
    const { url } = await link()
    const res = await post(url, [
      { name: 'evil.png', type: 'image/png', bytes: Buffer.from('<script>alert(1)</script>') },
      { name: 'render', type: 'application/octet-stream', bytes: PNG },
      { name: 'odd.bin', type: 'not a type', bytes: Buffer.from('x') },
    ])
    const [evil, render, odd] = (await res.json()).attachments as Attachment[]
    assert.deepEqual([evil.contentType, evil.image], ['application/octet-stream', false])
    assert.deepEqual([render.contentType, render.image], ['image/png', true])
    assert.equal(odd.contentType, 'application/octet-stream')
  })

  test('a raw body with ?name= works too', async () => {
    const { url } = await link()
    const res = await fetch(`${url}?name=raw.png`, { method: 'POST', headers: { 'content-type': 'image/png' }, body: new Uint8Array(PNG) })
    assert.equal(res.status, 201)
    assert.deepEqual((await res.json()).attachments.map((a: Attachment) => [a.name, a.contentType]), [['raw.png', 'image/png']])
  })

  test('the printed curl command uploads files with awkward names', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'quest-curl-'))
    try {
      const files = [join(dir, `it's a "shot"; v2.png`), join(dir, 'plain, with comma \\ 100%41.txt')]
      await writeFile(files[0], PNG)
      await writeFile(files[1], 'text')
      const { command } = await link('SN-1', files)
      const { stdout } = await promisify(execFile)('sh', ['-c', command])
      const body = JSON.parse(stdout)
      assert.deepEqual(body.attachments.map((a: Attachment) => [a.name, a.contentType]), [
        [`it's a "shot"; v2.png`, 'image/png'],
        ['plain, with comma \\ 100%41.txt', 'text/plain'],
      ])
      // A spent link makes curl fail and print the reason.
      const again = await promisify(execFile)('sh', ['-c', command]).catch((err) => err)
      assert.notEqual(again.code, 0)
      assert.match(again.stdout, /used already/)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test('a link ends with the connection, and a stranger gets none', async () => {
    const other = await connect(srv.base, aliceCookie, { name: 'laptop' })
    const { url } = await link('SN-1', undefined, other.access)
    const conn = (await alice.get('/connections')).find((c: any) => c.name === 'laptop')
    await alice.del(`/connections/${conn.id}`)
    assert.equal((await post(url, [{ name: 'x.txt', bytes: Buffer.from('x') }])).status, 404)

    const tok = await alice.post('/tokens', { name: 'script' })
    const viaToken = await link('SN-1', undefined, tok.token)
    await alice.del(`/tokens/${tok.id}`)
    assert.equal((await post(viaToken.url, [{ name: 'x.txt', bytes: Buffer.from('x') }])).status, 404)

    assert.deepEqual(await tool(srv.base, stranger, 'attach', { key: 'SN-1' }), { text: 'No card SN-1', isError: true })
  })

  test('a link stops working when its person leaves the project', async () => {
    const carolCookie = await devLogin(srv.base, 'carol')
    const carolId = (await client(srv.base, { cookie: carolCookie }).get('/me')).id
    await alice.post('/projects/SN/members', { userId: carolId })
    const carol = (await connect(srv.base, carolCookie, { name: 'carol agent' })).access
    const { url } = await link('SN-1', undefined, carol)
    await alice.del(`/projects/SN/members/${carolId}`)
    const res = await post(url, [{ name: 'x.txt', bytes: Buffer.from('x') }])
    assert.equal(res.status, 404)
    assert.match((await res.json()).error.message, /No card SN-1/)
  })

  test('a small file goes inline as base64', async () => {
    const r = await tool(srv.base, agent, 'attach', { key: 'SN-2', content: PNG.toString('base64'), name: 'inline.png' })
    assert.match(r.text, /^Attached to SN-2:\n#\d+ inline\.png \(image\/png, 45 B, 3×2\): !\[inline\.png\]\(\/api\/v1\/attachments\/\d+\/content\)$/)
    const card = await alice.get('/cards/SN-2')
    assert.equal(card.attachments[0].via, 'claude.ai')
    assert.equal(card.cover?.attachmentId, card.attachments[0].id)

    const dataUrl = await tool(srv.base, agent, 'attach', { key: 'SN-2', content: `data:text/plain;base64,${Buffer.from('hi').toString('base64')}`, name: 'hi.txt', type: 'text/plain' })
    assert.match(dataUrl.text, /hi\.txt \(text\/plain, 2 B\)/)

    assert.deepEqual(await tool(srv.base, agent, 'attach', { key: 'SN-2', content: 'not base64!' }), { text: 'content must be base64', isError: true })
    const big = await tool(srv.base, agent, 'attach', { key: 'SN-2', content: Buffer.alloc(1024 * 1024 + 1).toString('base64') })
    assert.equal(big.isError, true)
    assert.match(big.text, /larger than 1 MB/)
    const atCap = await tool(srv.base, agent, 'attach', { key: 'SN-2', content: Buffer.alloc(1024 * 1024).toString('base64'), name: 'max.bin' })
    assert.equal(atCap.isError, false, atCap.text)
    assert.deepEqual(await tool(srv.base, stranger, 'attach', { key: 'SN-2', content: 'aGk=' }), { text: 'No card SN-2', isError: true })
  })
})
