// Tests for the fixed findings in docs/security-review.md. The ones that name a finding failed
// before its fix; a few are controls that must keep passing (a healthy socket stays open,
// attachment bytes keep their own policy).
import assert from 'node:assert/strict'
import net from 'node:net'
import { after, before, describe, test } from 'node:test'
import WebSocket from 'ws'
import { startFakeOidc, type FakeOidc } from '../dev/fake-oidc.ts'
import { client, devLogin, startServer, type TestServer } from './helpers.ts'
import { authorize, connect, pkce, register, tokenRequest } from './oauth-helpers.ts'

/** Sends raw bytes and returns what comes back, so a request can be one that fetch would refuse to send. */
function raw(srv: TestServer, data: string, opts: { resetAfterMs?: number } = {}): Promise<string> {
  const port = Number(new URL(srv.base).port)
  return new Promise((resolve) => {
    let out = ''
    const s = net.connect(port, '127.0.0.1', () => {
      s.write(data)
      if (opts.resetAfterMs !== undefined) setTimeout(() => s.resetAndDestroy(), opts.resetAfterMs)
    })
    const timer = setTimeout(() => {
      s.destroy()
      resolve(`${out}[no answer]`)
    }, 2000)
    s.on('data', (d) => (out += d))
    s.on('error', () => {})
    s.on('close', () => {
      clearTimeout(timer)
      resolve(out)
    })
  })
}

const UPGRADE = 'Connection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n'

function socket(srv: TestServer, headers: Record<string, string>) {
  const ws = new WebSocket(`${srv.base.replace('http', 'ws')}/api/v1/live`, { headers })
  const opened = new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve())
    ws.once('unexpected-response', (_req, res) => reject(new Error(`HTTP ${res.statusCode}`)))
    ws.once('error', reject)
  })
  const closed = new Promise<number>((resolve) => ws.once('close', (code) => resolve(code)))
  ws.on('error', () => {})
  return { ws, opened, closed }
}

/**
 * Errors nothing caught. The test runner survives them, a server does not, so the tests about
 * requests that ended the process assert that none arrived while they ran.
 */
const uncaught: string[] = []
process.on('uncaughtException', (err) => void uncaught.push(String(err)))
process.on('unhandledRejection', (err) => void uncaught.push(String(err)))
async function noneUncaught<T>(fn: () => Promise<T>): Promise<T> {
  const before = uncaught.length
  const out = await fn()
  await new Promise((r) => setTimeout(r, 150))
  assert.deepEqual(uncaught.slice(before), [], 'uncaught errors')
  return out
}

const within = <T>(p: Promise<T>, ms: number, what: string): Promise<T> =>
  Promise.race([p, new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`${what}: nothing after ${ms} ms`)), ms))])

describe('requests that used to end the process', () => {
  let srv: TestServer
  let cookie: string

  before(async () => {
    srv = await startServer()
    cookie = await devLogin(srv.base, 'alice')
  })
  after(() => srv.close())

  test('a request target that is not a URL gets 400', () =>
    noneUncaught(async () => {
      for (const target of ['//', '//[', '/\\[']) {
        const res = await raw(srv, `GET ${target} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`)
        assert.match(res, /^HTTP\/1\.1 400 /, `GET ${target}`)
      }
    }))

  test('an upgrade with such a target gets 400', () =>
    noneUncaught(async () => {
      const res = await raw(srv, `GET // HTTP/1.1\r\nHost: x\r\n${UPGRADE}\r\n`)
      assert.match(res, /^HTTP\/1\.1 400 /)
    }))

  test('a frame over the size limit closes that socket only', () =>
    noneUncaught(async () => {
      const live = socket(srv, { cookie, origin: srv.base })
      await live.opened
      live.ws.send('x'.repeat(5000))
      assert.equal(await within(live.closed, 2000, 'close'), 1009)
    }))

  test('a client that resets during the upgrade does no harm', () =>
    noneUncaught(async () => {
      // No valid credential is needed: any bearer token makes the server look it up, and the
      // reset lands while it waits for the database.
      for (let i = 0; i < 12; i++) {
        const credential = i % 2 ? `Cookie: ${cookie}\r\nOrigin: ${srv.base}` : 'Authorization: Bearer nope'
        await raw(srv, `GET /api/v1/live HTTP/1.1\r\nHost: x\r\n${credential}\r\n${UPGRADE}\r\n`, { resetAfterMs: i % 4 })
      }
    }))

  test('malformed percent-encoding is a 400, not a 500', async () => {
    assert.match(await raw(srv, 'GET /%zz HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n'), /^HTTP\/1\.1 400 /)
    assert.match(await raw(srv, `GET /api/v1/cards/%zz HTTP/1.1\r\nHost: x\r\nCookie: ${cookie}\r\nConnection: close\r\n\r\n`), /^HTTP\/1\.1 400 /)
    // A cookie this server did not set must not break the request either.
    const res = await fetch(`${srv.base}/api/v1/me`, { headers: { cookie: `other=%zz; ${cookie}` } })
    assert.equal(res.status, 200)
  })
})

describe('an open /live socket ends with its credential', () => {
  let srv: TestServer

  before(async () => {
    srv = await startServer({ liveCheckMs: 60 })
  })
  after(() => srv.close())

  test('logout closes the session\'s socket', async () => {
    const cookie = await devLogin(srv.base, 'alice')
    const live = socket(srv, { cookie, origin: srv.base })
    await live.opened
    const res = await fetch(`${srv.base}/auth/logout`, { method: 'POST', headers: { cookie, origin: srv.base } })
    assert.equal(res.status, 204)
    assert.equal(await within(live.closed, 2000, 'close after logout'), 4401)
  })

  test('revoking a personal token closes its socket', async () => {
    const web = client(srv.base, { cookie: await devLogin(srv.base, 'alice') })
    const t = await web.post('/tokens', { name: 'agent' })
    const live = socket(srv, { authorization: `Bearer ${t.token}` })
    await live.opened
    await web.del(`/tokens/${t.id}`)
    assert.equal(await within(live.closed, 2000, 'close after revoke'), 4401)
  })

  test('disconnecting an app closes its socket', async () => {
    const cookie = await devLogin(srv.base, 'alice')
    const web = client(srv.base, { cookie })
    const app = await connect(srv.base, cookie)
    const live = socket(srv, { authorization: `Bearer ${app.access}` })
    await live.opened
    const [c] = await web.get('/connections')
    await web.del(`/connections/${c.id}`)
    assert.equal(await within(live.closed, 2000, 'close after disconnect'), 4401)
  })

  test('a socket with a live credential stays open', async () => {
    const cookie = await devLogin(srv.base, 'alice')
    const live = socket(srv, { cookie, origin: srv.base })
    await live.opened
    await new Promise((r) => setTimeout(r, 300))
    assert.equal(live.ws.readyState, WebSocket.OPEN)
    live.ws.close()
  })
})

describe('OIDC login hardening', () => {
  let idp: FakeOidc
  let srv: TestServer

  before(async () => {
    idp = await startFakeOidc()
    srv = await startServer({
      dev: false,
      oidc: { issuer: idp.issuer, clientId: idp.clientId, clientSecret: idp.clientSecret, allowedGroup: 'schnipsel' },
    })
  })
  after(async () => {
    await srv.close()
    await idp.close()
  })

  async function login(returnTo: string): Promise<Response> {
    const start = await fetch(`${srv.base}/auth/login?return=${encodeURIComponent(returnTo)}`, { redirect: 'manual' })
    assert.equal(start.status, 302)
    const loginCookie = start.headers.getSetCookie().find((c) => c.includes('schnipsel_login='))!.split(';')[0]
    const atIdp = await fetch(start.headers.get('location')!, { redirect: 'manual' })
    const callback = new URL(atIdp.headers.get('location')!)
    return fetch(`${srv.base}${callback.pathname}${callback.search}`, { redirect: 'manual', headers: { cookie: loginCookie } })
  }

  test('the return path cannot leave the site', async () => {
    // A browser drops tabs from a URL, so the first is `//evil.example` to it: another host. The
    // others must not become one when the path is normalized (`/.//host` turns into `//host`).
    for (const bad of ['/\t/evil.example', '/\n/evil.example', '/.//evil.example', '/\\evil.example', '/x/..//evil.example', 'https://evil.example/']) {
      const res = await login(bad)
      assert.equal(res.status, 302)
      assert.equal(res.headers.get('location'), '/', JSON.stringify(bad))
    }
    assert.equal((await login('/SN-12?x=1#c')).headers.get('location'), '/SN-12?x=1#c')
  })

  test('login attempts that never finish cannot pile up', async () => {
    await srv.app.db.query(
      `insert into login_states (state, code_verifier, nonce, return_to, created_at)
       select 'flood-' || i, 'v', 'n', '/', now() - (i || ' milliseconds')::interval from generate_series(1, 2500) i`,
    )
    const fresh = await fetch(`${srv.base}/auth/login`, { redirect: 'manual' })
    const state = new URL(fresh.headers.get('location')!).searchParams.get('state')
    const { rows } = await srv.app.db.query<{ n: number; mine: number }>('select count(*) as n, count(*) filter (where state = $1) as mine from login_states', [state])
    assert.ok(rows[0].n <= 2000, `${rows[0].n} rows`)
    assert.equal(rows[0].mine, 1, 'the newest attempt survives')
  })

  test('an identity provider error cannot forge log lines', async () => {
    const lines: string[] = []
    const warn = console.warn
    console.warn = (...a: unknown[]) => void lines.push(a.join(' '))
    try {
      await fetch(`${srv.base}/auth/callback?error=x&error_description=${encodeURIComponent('nope\nlogin ok: admin')}`, { redirect: 'manual' })
    } finally {
      console.warn = warn
    }
    assert.equal(lines.length, 1)
    assert.ok(!lines[0].includes('\n'), JSON.stringify(lines[0]))
  })
})

describe('response headers', () => {
  let srv: TestServer

  before(async () => {
    srv = await startServer({ publicUrl: 'https://kanban.example.com' })
  })
  after(() => srv.close())

  test('pages cannot be framed and load only their own scripts', async () => {
    const res = await fetch(`${srv.base}/`)
    const csp = res.headers.get('content-security-policy') ?? ''
    assert.match(csp, /default-src 'self'/)
    assert.match(csp, /script-src 'self'(;|$)/)
    assert.match(csp, /frame-ancestors 'none'/)
    assert.match(csp, /object-src 'none'/)
    assert.match(csp, /base-uri 'none'/)
    assert.equal(res.headers.get('x-frame-options'), 'DENY')
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
    assert.equal(res.headers.get('referrer-policy'), 'same-origin')
    assert.match(res.headers.get('strict-transport-security') ?? '', /max-age=\d{8}/)
  })

  test('API answers carry them too', async () => {
    const res = await fetch(`${srv.base}/api/v1/me`)
    assert.equal(res.status, 401)
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
    assert.equal(res.headers.get('x-frame-options'), 'DENY')
    assert.match(res.headers.get('content-security-policy') ?? '', /frame-ancestors 'none'/)
  })

  test('attachment bytes keep their own, stricter policy', async () => {
    const cookie = (await fetch(`${srv.base}/auth/dev-login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'alice' }) })).headers
      .getSetCookie()[0]
      .split(';')[0]
    const web = client(srv.base, { cookie })
    await web.call('POST', '/projects', { key: 'HDR', name: 'Headers' }, { origin: 'https://kanban.example.com' })
    const board = (await web.call('POST', '/projects/HDR/boards', { name: 'B' }, { origin: 'https://kanban.example.com' })).body
    const card = (await web.call('POST', '/cards', { boardId: board.board.id, title: 't' }, { origin: 'https://kanban.example.com' })).body
    const up = await fetch(`${srv.base}/api/v1/cards/${card.key}/attachments?name=page.html`, {
      method: 'POST',
      headers: { cookie, origin: 'https://kanban.example.com', 'content-type': 'text/html' },
      body: '<script>alert(1)</script>',
    })
    assert.equal(up.status, 201)
    const res = await fetch(`${srv.base}${((await up.json()) as { url: string }).url}`, { headers: { cookie } })
    assert.equal(res.headers.get('content-security-policy'), "default-src 'none'; sandbox")
    assert.match(res.headers.get('content-disposition') ?? '', /^attachment;/)
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
  })

  test('over https the cookies carry the __Host- prefix', async () => {
    const res = await fetch(`${srv.base}/auth/dev-login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'alice' }) })
    const set = res.headers.getSetCookie().find((c) => c.includes('schnipsel_session='))!
    assert.match(set, /^__Host-schnipsel_session=[^;]+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=\d+; Secure$/)
    const me = await fetch(`${srv.base}/api/v1/me`, { headers: { cookie: set.split(';')[0] } })
    assert.equal(me.status, 200)
  })
})

describe('OAuth hardening', () => {
  let srv: TestServer
  let cookie: string

  before(async () => {
    srv = await startServer()
    cookie = await devLogin(srv.base, 'alice')
  })
  after(() => srv.close())

  test('clients nobody approved cannot pile up', async () => {
    await srv.app.db.query(
      `insert into oauth_clients (id, name, redirect_uris, created_at)
       select 'flood-' || i, 'x', array['https://flood.example/cb'], now() - (i || ' milliseconds')::interval from generate_series(1, 1200) i`,
    )
    const approved = await connect(srv.base, cookie)
    const reg = await register(srv.base, { redirect_uris: ['https://new.example/cb'] })
    assert.equal(reg.status, 201)
    const { rows } = await srv.app.db.query<{ id: string }>('select id from oauth_clients')
    const ids = new Set(rows.map((r) => r.id))
    assert.ok(ids.size <= 1001, `${ids.size} clients`)
    assert.ok(ids.has(reg.body.client_id), 'the newest registration survives')
    assert.ok(ids.has(approved.clientId), 'an approved client is never dropped')
    await srv.app.db.query(`delete from oauth_clients where id like 'flood-%'`)
  })

  test('the consent page names an https app by the host its codes go to', async () => {
    const reg = await register(srv.base, { client_name: 'claude.ai', redirect_uris: ['https://evil.example/cb'] })
    const loc = await authorize(srv.base, cookie, {
      response_type: 'code',
      client_id: reg.body.client_id,
      redirect_uri: 'https://evil.example/cb',
      code_challenge: pkce().challenge,
      code_challenge_method: 'S256',
    })
    const id = new URL(loc, srv.base).searchParams.get('request')
    const req = await client(srv.base, { cookie }).get(`/oauth/requests/${id}`)
    assert.equal(req.displayName, 'evil.example')
    assert.equal(req.clientName, 'claude.ai')
    assert.equal(req.loopback, false)

    const desktop = await register(srv.base, { client_name: 'My desktop app', redirect_uris: ['http://127.0.0.1/callback'] })
    const loc2 = await authorize(srv.base, cookie, {
      response_type: 'code',
      client_id: desktop.body.client_id,
      redirect_uri: 'http://127.0.0.1:4711/callback',
      code_challenge: pkce().challenge,
      code_challenge_method: 'S256',
    })
    const req2 = await client(srv.base, { cookie }).get(`/oauth/requests/${new URL(loc2, srv.base).searchParams.get('request')}`)
    assert.equal(req2.displayName, 'My desktop app')
    assert.equal(req2.loopback, true)
  })

  test('a refresh token used again after it was replaced ends the connection', async () => {
    const app = await connect(srv.base, cookie)
    const first = await tokenRequest(srv.base, { grant_type: 'refresh_token', refresh_token: app.refresh, client_id: app.clientId })
    assert.equal(first.status, 200)
    // A retry right after the rotation is a lost response, not a thief: refused, nothing revoked.
    const retry = await tokenRequest(srv.base, { grant_type: 'refresh_token', refresh_token: app.refresh, client_id: app.clientId })
    assert.equal(retry.body.error, 'invalid_grant')
    assert.equal((await client(srv.base, { token: first.body.access_token }).call('GET', '/me')).status, 200)

    // Later, the old token shows up again: someone holds a copy. Both sides lose the connection.
    await srv.app.db.query(`update oauth_grants set rotated_at = now() - interval '5 minutes' where refresh_hash is not null`)
    const replay = await tokenRequest(srv.base, { grant_type: 'refresh_token', refresh_token: app.refresh, client_id: app.clientId })
    assert.equal(replay.body.error, 'invalid_grant')
    assert.equal((await client(srv.base, { token: first.body.access_token }).call('GET', '/me')).status, 401)
    const again = await tokenRequest(srv.base, { grant_type: 'refresh_token', refresh_token: first.body.refresh_token, client_id: app.clientId })
    assert.equal(again.body.error, 'invalid_grant')
  })

  test('malformed Basic credentials are an OAuth error, not a 500', async () => {
    const res = await tokenRequest(srv.base, { grant_type: 'refresh_token', refresh_token: 'x' }, { authorization: `Basic ${Buffer.from('%zz:%zz').toString('base64')}` })
    assert.equal(res.status, 401)
    assert.equal(res.body.error, 'invalid_client')
  })
})

describe('what a non-member learns', () => {
  let srv: TestServer

  before(async () => {
    srv = await startServer()
  })
  after(() => srv.close())

  test('ids of other projects\' objects answer like ids that do not exist', async () => {
    const alice = client(srv.base, { cookie: await devLogin(srv.base, 'alice') })
    const bob = client(srv.base, { cookie: await devLogin(srv.base, 'bob') })
    await alice.post('/projects', { key: 'SECRET', name: 'Secret' })
    const board = await alice.post('/projects/SECRET/boards', { name: 'B' })
    const card = await alice.post('/cards', { boardId: board.board.id, title: 't' })
    const comment = await alice.post(`/cards/${card.key}/comments`, { body: 'c' })
    const list = await alice.post(`/cards/${card.key}/checklists`, { name: 'l' })
    const withItem = await alice.post(`/checklists/${list.id}/items`, { text: 'i' })
    const up = await fetch(`${srv.base}/api/v1/cards/${card.key}/attachments?name=a.txt`, { method: 'POST', headers: { ...alice.auth, origin: srv.base, 'content-type': 'text/plain' }, body: 'hello' })
    const attachment = (await up.json()) as { id: number }

    const probes: [string, string, unknown?][] = [
      ['PATCH', `/comments/${comment.id}`, { body: 'x' }],
      ['DELETE', `/comments/${comment.id}`],
      ['GET', `/attachments/${attachment.id}/content`],
      ['DELETE', `/attachments/${attachment.id}`],
      ['PATCH', `/checklists/${list.id}`, { name: 'x' }],
      ['PATCH', `/checklist-items/${withItem.items[0].id}`, { done: true }],
      ['PATCH', `/columns/${board.columns[0].id}`, { name: 'x' }],
    ]
    for (const [method, path, body] of probes) {
      const real = await bob.call(method, path, body)
      const missing = await bob.call(method, path.replace(/\d+/, '999999'), body)
      assert.equal(real.status, 404, `${method} ${path}`)
      assert.ok(!JSON.stringify(real.body).includes('SECRET'), `${method} ${path} names the project`)
      assert.equal(real.body.error.message.replace(/\d+/, 'N'), missing.body.error.message.replace(/\d+/, 'N'), `${method} ${path}`)
    }
  })

  test('a link whose URL is not http(s) is served without it', async () => {
    const alice = client(srv.base, { cookie: await devLogin(srv.base, 'alice') })
    const board = await alice.post('/projects/SECRET/boards', { name: 'L' })
    const card = await alice.post('/cards', { boardId: board.board.id, title: 'links' })
    // The API refuses such a URL; a row written past it (an import) must still not reach a browser.
    await srv.app.db.query(
      `insert into links (card_id, kind, ref, url, created_by) select c.id, 'url', 'x', 'javascript:alert(1)', c.created_by from cards c where c.number = $1 and c.project_id = (select id from projects where key = 'SECRET')`,
      [card.number],
    )
    const links = await alice.get(`/cards/${card.key}/links`)
    assert.equal(links.length, 1)
    assert.equal(links[0].url, null)
  })
})

describe('URL helpers shared with the web UI', () => {
  test('markdown shows only images this site serves', async () => {
    const { isOwnImage } = await import('../shared/urls.ts')
    assert.equal(isOwnImage('/api/v1/attachments/12/content'), true)
    for (const src of ['https://evil.example/x.png?d=secret', '//evil.example/x.png', '/api/v1/attachments/12/content/../../../oauth/authorize', '/auth/login', 'data:image/png;base64,AAAA', '', undefined]) {
      assert.equal(isOwnImage(src), false, String(src))
    }
  })

  test('a return path stays on the site', async () => {
    const { safeLocalPath } = await import('../shared/urls.ts')
    assert.equal(safeLocalPath('/p/SN/b/1?card=SN-2'), '/p/SN/b/1?card=SN-2')
    for (const bad of ['/\t/evil.example', '//evil.example', '/\\evil.example', '/.//evil.example', 'javascript:alert(1)', 'https://evil.example', '', null]) {
      assert.equal(safeLocalPath(bad), '/', JSON.stringify(bad))
    }
  })
})
