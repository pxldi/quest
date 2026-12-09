import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { startFakeOidc, type FakeOidc } from '../dev/fake-oidc.ts'
import { client, devLogin, sessionCookie, startServer, type TestServer } from './helpers.ts'

describe('OIDC login', () => {
  let idp: FakeOidc
  let srv: TestServer

  before(async () => {
    idp = await startFakeOidc()
    srv = await startServer({
      dev: false,
      oidc: { issuer: idp.issuer, clientId: idp.clientId, clientSecret: idp.clientSecret, allowedGroup: 'quest' },
    })
  })
  after(async () => {
    await srv.close()
    await idp.close()
  })

  /** Runs the browser's part: /auth/login -> IdP -> /auth/callback. Returns the callback response. */
  async function login(returnTo = '/'): Promise<Response> {
    const start = await fetch(`${srv.base}/auth/login?return=${encodeURIComponent(returnTo)}`, { redirect: 'manual' })
    assert.equal(start.status, 302)
    const loginCookie = start.headers.getSetCookie().find((c) => c.startsWith('quest_login='))!.split(';')[0]
    const atIdp = await fetch(start.headers.get('location')!, { redirect: 'manual' })
    assert.equal(atIdp.status, 302)
    const callback = new URL(atIdp.headers.get('location')!)
    assert.equal(callback.pathname, '/auth/callback')
    return fetch(`${srv.base}${callback.pathname}${callback.search}`, { redirect: 'manual', headers: { cookie: loginCookie } })
  }

  test('code flow with PKCE logs in and creates the person', async () => {
    const res = await login('/b/1')
    assert.equal(res.status, 302)
    assert.equal(res.headers.get('location'), '/b/1')
    const cookie = sessionCookie(res.headers)
    const authorize = idp.requests.at(-1)!
    assert.equal(authorize.get('code_challenge_method'), 'S256')
    assert.equal(authorize.get('redirect_uri'), `${srv.base}/auth/callback`)
    assert.match(authorize.get('scope')!, /openid/)

    const me = await client(srv.base, { cookie }).get('/me')
    assert.equal(me.username, 'alice')
    assert.equal(me.name, 'Alice')
    assert.equal(me.email, 'alice@example.test')
    assert.equal(me.via, null)
  })

  test('a second login updates the same person', async () => {
    idp.user = { ...idp.user, name: 'Alice Renamed' }
    const cookie = sessionCookie((await login()).headers)
    const me = await client(srv.base, { cookie }).get('/me')
    assert.equal(me.name, 'Alice Renamed')
    const users = await client(srv.base, { cookie }).get('/users')
    assert.equal(users.length, 1)
  })

  test('someone outside the allowed group is refused', async () => {
    idp.user = { sub: 'u-2', preferred_username: 'mallory', name: 'Mallory', groups: ['other'] }
    const res = await login()
    assert.equal(res.status, 302)
    assert.equal(res.headers.get('location'), '/login?error=denied')
    assert.equal(res.headers.getSetCookie().some((c) => c.startsWith('quest_session=')), false)
  })

  test('a callback without the login cookie is refused', async () => {
    const start = await fetch(`${srv.base}/auth/login`, { redirect: 'manual' })
    const atIdp = await fetch(start.headers.get('location')!, { redirect: 'manual' })
    const callback = new URL(atIdp.headers.get('location')!)
    const res = await fetch(`${srv.base}${callback.pathname}${callback.search}`, { redirect: 'manual' })
    assert.equal(res.headers.get('location'), '/login?error=failed')
  })

  test('return paths to other hosts fall back to /', async () => {
    idp.user = { ...idp.user, groups: ['quest'] }
    const res = await login('//evil.example/x')
    assert.equal(res.headers.get('location'), '/')
  })

  test('dev-login does not exist outside development', async () => {
    const res = await client(srv.base).call('POST', '/auth/dev-login', { username: 'x' })
    assert.equal(res.status, 404)
  })

  test('logout ends the session', async () => {
    idp.user = { ...idp.user, groups: ['quest'] }
    const cookie = sessionCookie((await login()).headers)
    const c = client(srv.base, { cookie })
    assert.equal((await c.call('POST', '/auth/logout')).status, 204)
    assert.equal((await c.call('GET', '/me')).status, 401)
  })

  test('cookies under the names from before the rename still work', async () => {
    idp.user = { ...idp.user, groups: ['quest'] }
    // A login started before the upgrade sends its state back under the old name.
    const start = await fetch(`${srv.base}/auth/login`, { redirect: 'manual' })
    const state = start.headers.getSetCookie().find((c) => c.startsWith('quest_login='))!.split(';')[0].split('=')[1]
    const atIdp = await fetch(start.headers.get('location')!, { redirect: 'manual' })
    const callback = new URL(atIdp.headers.get('location')!)
    const res = await fetch(`${srv.base}${callback.pathname}${callback.search}`, {
      redirect: 'manual',
      headers: { cookie: `schnipsel_login=${state}` },
    })
    assert.equal(res.headers.get('location'), '/')
    const set = res.headers.getSetCookie()
    assert.ok(set.some((c) => c.startsWith('schnipsel_session=;')), 'the old session cookie is cleared')
    assert.ok(set.some((c) => c.startsWith('schnipsel_login=;')), 'the old login cookie is cleared')

    // A browser that still holds its session under the old name.
    const sid = sessionCookie(res.headers).split('=')[1]
    const old = client(srv.base, { cookie: `schnipsel_session=${sid}` })
    assert.equal((await old.call('GET', '/me')).status, 200)

    const out = await old.call('POST', '/auth/logout')
    assert.equal(out.status, 204)
    assert.ok(out.headers.getSetCookie().some((c) => c.startsWith('quest_session=;')))
    assert.ok(out.headers.getSetCookie().some((c) => c.startsWith('schnipsel_session=;')))
    assert.equal((await old.call('GET', '/me')).status, 401)
  })
})

describe('sessions and tokens', () => {
  let srv: TestServer
  before(async () => (srv = await startServer()))
  after(() => srv.close())

  test('requests without auth get 401 with the error shape', async () => {
    const res = await client(srv.base).call('GET', '/me')
    assert.equal(res.status, 401)
    assert.equal(res.body.error.code, 'unauthorized')
    const bad = await client(srv.base, { token: 'sn_nope' }).call('GET', '/me')
    assert.equal(bad.status, 401)
  })

  test('a token acts as its person, with via set to its name', async () => {
    const cookie = await devLogin(srv.base, 'bob')
    const web = client(srv.base, { cookie })
    const created = await web.post('/tokens', { name: 'desktop agent on laptop' })
    assert.match(created.token, /^sn_/)
    assert.equal(created.prefix, created.token.slice(0, 9))

    const agent = client(srv.base, { token: created.token })
    const me = await agent.get('/me')
    assert.equal(me.username, 'bob')
    assert.equal(me.via, 'desktop agent on laptop')

    const list = await web.get('/tokens')
    assert.equal(list.length, 1)
    assert.equal(list[0].token, undefined, 'the secret is never listed')
    assert.ok(list[0].lastUsedAt)

    await web.post('/projects', { key: 'TK', name: 'Tokens' })
    const snap = await agent.post('/projects/TK/boards', { name: 'B' })
    await agent.post('/cards', { boardId: snap.board.id, title: 'by agent' })
    const ev = await web.get('/events?project=TK')
    const created_ = ev.events.find((e: any) => e.type === 'card.created')
    assert.equal(created_.via, 'desktop agent on laptop')
    assert.equal(created_.actor.username, 'bob')
    const projectEvent = ev.events.find((e: any) => e.type === 'project.created')
    assert.equal(projectEvent.via, null)
  })

  test('a token cannot create tokens', async () => {
    const web = client(srv.base, { cookie: await devLogin(srv.base, 'carol') })
    const { token } = await web.post('/tokens', { name: 'script' })
    const res = await client(srv.base, { token }).call('POST', '/tokens', { name: 'more' })
    assert.equal(res.status, 403)
  })

  test('a revoked token stops working', async () => {
    const web = client(srv.base, { cookie: await devLogin(srv.base, 'dave') })
    const t = await web.post('/tokens', { name: 'temp' })
    assert.equal((await client(srv.base, { token: t.token }).call('GET', '/me')).status, 200)
    await web.del(`/tokens/${t.id}`)
    assert.equal((await client(srv.base, { token: t.token }).call('GET', '/me')).status, 401)
    assert.equal((await web.get('/tokens')).length, 0)
  })

  test('someone else\'s token cannot be revoked', async () => {
    const a = client(srv.base, { cookie: await devLogin(srv.base, 'erin') })
    const b = client(srv.base, { cookie: await devLogin(srv.base, 'frank') })
    const t = await a.post('/tokens', { name: 'mine' })
    assert.equal((await b.call('DELETE', `/tokens/${t.id}`)).status, 404)
  })

  test('cookie writes from another origin are refused; bearer writes have no origin check', async () => {
    const cookie = await devLogin(srv.base, 'gina')
    const web = client(srv.base, { cookie })
    const cross = await web.call('POST', '/projects', { key: 'XS', name: 'x' }, { origin: 'https://evil.example' })
    assert.equal(cross.status, 403)
    const same = await web.call('POST', '/projects', { key: 'XS', name: 'x' }, { origin: srv.base })
    assert.equal(same.status, 201)
  })

  test('writes must be JSON', async () => {
    const cookie = await devLogin(srv.base, 'hank')
    const res = await fetch(`${srv.base}/api/v1/projects`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' },
      body: 'key=FM&name=form',
    })
    assert.equal(res.status, 400)
  })

  test('healthz answers without auth', async () => {
    const res = await fetch(`${srv.base}/healthz`)
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), { ok: true })
  })
})
