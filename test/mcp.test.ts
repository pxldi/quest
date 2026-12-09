import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import type { BoardSnapshot } from '../shared/api.ts'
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
      ['boards', 'search', 'card', 'create_card', 'update_card', 'move_card', 'comment', 'link', 'checklist'],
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
