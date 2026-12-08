import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { client, devLogin, startServer, type TestServer } from './helpers.ts'
import { authorize, connect, decide, mcp, pkce, register, tokenRequest } from './oauth-helpers.ts'

describe('OAuth', () => {
  let srv: TestServer
  /** The second host name: the MCP side. */
  let mcpBase: string
  let alice: string
  let bob: string

  before(async () => {
    srv = await startServer({}, { mcpHost: 'localhost' })
    mcpBase = srv.config.mcpUrl
    alice = await devLogin(srv.base, 'alice')
    bob = await devLogin(srv.base, 'bob')
  })
  after(() => srv.close())

  /** Registers a client and starts an authorization request as alice; returns what the test needs. */
  async function start(redirect = 'https://client.example.com/cb', extra: Record<string, string> = {}) {
    const reg = await register(srv.base, { client_name: 'Example', redirect_uris: [redirect] })
    const { verifier, challenge } = pkce()
    const loc = await authorize(srv.base, alice, {
      response_type: 'code',
      client_id: reg.body.client_id,
      redirect_uri: redirect,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state: 'xyz',
      ...extra,
    })
    return { clientId: reg.body.client_id as string, verifier, challenge, loc, requestId: new URL(loc, srv.base).searchParams.get('request')! }
  }

  test('metadata names the host it was fetched from; authorization stays on the public URL', async () => {
    const pub = await (await fetch(`${srv.base}/.well-known/oauth-authorization-server`)).json()
    assert.equal(pub.issuer, srv.base)
    assert.equal(pub.token_endpoint, `${srv.base}/oauth/token`)
    assert.deepEqual(pub.code_challenge_methods_supported, ['S256'])
    assert.ok(pub.registration_endpoint)

    const res = await fetch(`${mcpBase}/.well-known/oauth-authorization-server`)
    assert.equal(res.headers.get('access-control-allow-origin'), '*')
    const viaMcp = await res.json()
    assert.equal(viaMcp.issuer, mcpBase)
    assert.equal(viaMcp.token_endpoint, `${mcpBase}/oauth/token`)
    assert.equal(viaMcp.registration_endpoint, `${mcpBase}/oauth/register`)
    assert.equal(viaMcp.authorization_endpoint, `${srv.base}/oauth/authorize`)

    for (const path of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp']) {
      const prm = await (await fetch(`${mcpBase}${path}`)).json()
      assert.equal(prm.resource, `${mcpBase}/mcp`)
      assert.deepEqual(prm.authorization_servers, [mcpBase])
    }
    assert.equal((await fetch(`${srv.base}/.well-known/openid-configuration`)).status, 404)
  })

  test('a forged Host header cannot change the metadata', async () => {
    const { request } = await import('node:http')
    const body = await new Promise<string>((resolve, reject) => {
      const u = new URL(srv.base)
      request({ host: u.hostname, port: u.port, path: '/.well-known/oauth-authorization-server', headers: { host: 'evil.example' } }, (res) => {
        let s = ''
        res.on('data', (c) => (s += c))
        res.on('end', () => resolve(s))
      })
        .on('error', reject)
        .end()
    })
    assert.equal(JSON.parse(body).issuer, srv.base)
  })

  test('/mcp without a token answers 401 with a pointer to the resource metadata', async () => {
    const r = await mcp(mcpBase, null, 'initialize', { protocolVersion: '2025-06-18' })
    assert.equal(r.status, 401)
    assert.equal(r.headers.get('www-authenticate'), `Bearer resource_metadata="${mcpBase}/.well-known/oauth-protected-resource/mcp"`)
    const bad = await mcp(mcpBase, 'sna_nope', 'ping')
    assert.equal(bad.status, 401)
    assert.match(bad.headers.get('www-authenticate')!, /error="invalid_token"/)
  })

  test('/mcp ignores the session cookie', async () => {
    const res = await fetch(`${srv.base}/mcp`, {
      method: 'POST',
      headers: { cookie: alice, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    })
    assert.equal(res.status, 401)
  })

  test('registration accepts https and loopback redirect URIs only', async () => {
    for (const bad of ['http://example.com/cb', 'https://example.com/cb#frag', 'javascript:alert(1)', 'https://user:pw@example.com/cb', 'myapp:/cb']) {
      const r = await register(srv.base, { redirect_uris: [bad] })
      assert.equal(r.status, 400, bad)
      assert.equal(r.body.error, 'invalid_redirect_uri')
    }
    assert.equal((await register(srv.base, {})).body.error, 'invalid_redirect_uri')
    assert.equal((await register(srv.base, { redirect_uris: ['https://a.example/cb'], grant_types: ['client_credentials'] })).body.error, 'invalid_client_metadata')

    const pub = await register(srv.base, { client_name: 'Claude', redirect_uris: ['https://claude.example/api/mcp/auth_callback'] })
    assert.equal(pub.status, 201)
    assert.match(pub.body.client_id, /^snc_/)
    assert.equal(pub.body.client_secret, undefined)
    assert.equal(pub.body.token_endpoint_auth_method, 'none')

    const conf = await register(mcpBase, { redirect_uris: ['http://127.0.0.1/callback', 'http://localhost/callback', 'http://[::1]/cb'], token_endpoint_auth_method: 'client_secret_post' })
    assert.equal(conf.status, 201)
    assert.match(conf.body.client_secret, /^sns_/)
    assert.equal(conf.body.client_name, '127.0.0.1', 'without a name the redirect host names the client')
  })

  test('authorization code with PKCE gives tokens that act as the person with the chosen name', async () => {
    const { clientId, verifier, requestId, loc } = await start()
    assert.match(loc, /^\/oauth\/consent\?request=/)

    const reqInfo = await client(srv.base, { cookie: alice }).get(`/oauth/requests/${requestId}`)
    assert.equal(reqInfo.clientName, 'Example')
    assert.equal(reqInfo.suggestedName, 'client.example.com')
    assert.equal(reqInfo.redirectUri, 'https://client.example.com/cb')

    const d = await decide(srv.base, alice, requestId, true, 'claude.ai')
    const back = new URL(d.body.redirect)
    assert.equal(back.origin + back.pathname, 'https://client.example.com/cb')
    assert.equal(back.searchParams.get('state'), 'xyz')
    const code = back.searchParams.get('code')!

    const t = await tokenRequest(mcpBase, { grant_type: 'authorization_code', code, redirect_uri: 'https://client.example.com/cb', client_id: clientId, code_verifier: verifier })
    assert.equal(t.status, 200, JSON.stringify(t.body))
    assert.equal(t.body.token_type, 'Bearer')
    assert.equal(t.body.expires_in, 3600)
    assert.match(t.body.access_token, /^sna_/)
    assert.match(t.body.refresh_token, /^snr_/)

    const me = await client(srv.base, { token: t.body.access_token }).get('/me')
    assert.equal(me.username, 'alice')
    assert.equal(me.via, 'claude.ai')
    const init = await mcp(mcpBase, t.body.access_token, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } })
    assert.equal(init.status, 200)
    assert.equal(init.body.result.protocolVersion, '2025-06-18')

    // A code works once.
    const again = await tokenRequest(mcpBase, { grant_type: 'authorization_code', code, client_id: clientId, code_verifier: verifier })
    assert.equal(again.status, 400)
    assert.equal(again.body.error, 'invalid_grant')
  })

  test('the connection name defaults to the redirect host for https apps', async () => {
    const c = await connect(srv.base, alice, { clientName: 'Some MCP client', redirect: 'https://mcp.example.com/api/mcp/auth_callback' })
    assert.equal((await client(srv.base, { token: c.access }).get('/me')).via, 'mcp.example.com')
    const long = await connect(srv.base, alice, { name: `  ${'x'.repeat(80)}\n` })
    assert.equal((await client(srv.base, { token: long.access }).get('/me')).via, 'x'.repeat(60))
  })

  test('a wrong or missing code_verifier is refused', async () => {
    const { clientId, requestId } = await start()
    const code = new URL((await decide(srv.base, alice, requestId, true)).body.redirect).searchParams.get('code')!
    const wrong = await tokenRequest(srv.base, { grant_type: 'authorization_code', code, client_id: clientId, code_verifier: pkce().verifier })
    assert.equal(wrong.body.error, 'invalid_grant')
    assert.match(wrong.body.error_description, /code_verifier/)

    const s2 = await start()
    const code2 = new URL((await decide(srv.base, alice, s2.requestId, true)).body.redirect).searchParams.get('code')!
    const missing = await tokenRequest(srv.base, { grant_type: 'authorization_code', code: code2, client_id: s2.clientId })
    assert.equal(missing.body.error, 'invalid_grant')
  })

  test('a code is bound to its client and redirect URI, and expires', async () => {
    const { clientId, verifier, requestId } = await start()
    const other = await register(srv.base, { redirect_uris: ['https://client.example.com/cb'] })
    const code = new URL((await decide(srv.base, alice, requestId, true)).body.redirect).searchParams.get('code')!
    const stolen = await tokenRequest(srv.base, { grant_type: 'authorization_code', code, client_id: other.body.client_id, code_verifier: verifier })
    assert.equal(stolen.body.error, 'invalid_grant')
    // The failed attempt used the code up.
    assert.equal((await tokenRequest(srv.base, { grant_type: 'authorization_code', code, client_id: clientId, code_verifier: verifier })).body.error, 'invalid_grant')

    const s2 = await start()
    const code2 = new URL((await decide(srv.base, alice, s2.requestId, true)).body.redirect).searchParams.get('code')!
    const r = await tokenRequest(srv.base, { grant_type: 'authorization_code', code: code2, client_id: s2.clientId, code_verifier: s2.verifier, redirect_uri: 'https://client.example.com/other' })
    assert.equal(r.body.error, 'invalid_grant')

    const s3 = await start()
    const code3 = new URL((await decide(srv.base, alice, s3.requestId, true)).body.redirect).searchParams.get('code')!
    await srv.app.db.query("update oauth_requests set approved_at = now() - interval '10 minutes' where id = $1", [s3.requestId])
    const late = await tokenRequest(srv.base, { grant_type: 'authorization_code', code: code3, client_id: s3.clientId, code_verifier: s3.verifier })
    assert.equal(late.body.error, 'invalid_grant')
    assert.match(late.body.error_description, /expired/)
  })

  test('a bad client or redirect URI never redirects to the app', async () => {
    const reg = await register(srv.base, { redirect_uris: ['https://client.example.com/cb'] })
    const base = { response_type: 'code', code_challenge: pkce().challenge, code_challenge_method: 'S256' }
    assert.equal(await authorize(srv.base, alice, { ...base, client_id: 'snc_unknown', redirect_uri: 'https://client.example.com/cb' }), '/oauth/consent?error=client')
    assert.equal(await authorize(srv.base, alice, { ...base, client_id: reg.body.client_id, redirect_uri: 'https://evil.example/cb' }), '/oauth/consent?error=redirect')
    assert.equal(await authorize(srv.base, alice, { ...base, client_id: reg.body.client_id, redirect_uri: 'https://client.example.com/cb/x' }), '/oauth/consent?error=redirect')
    // With one registered URI the parameter may be left out.
    assert.match(await authorize(srv.base, alice, { ...base, client_id: reg.body.client_id }), /^\/oauth\/consent\?request=/)
  })

  test('other request errors go back to the app', async () => {
    const reg = await register(srv.base, { redirect_uris: ['https://client.example.com/cb'] })
    const p = { client_id: reg.body.client_id, redirect_uri: 'https://client.example.com/cb', state: 's1' }
    const noPkce = new URL(await authorize(srv.base, alice, { ...p, response_type: 'code' }))
    assert.equal(noPkce.searchParams.get('error'), 'invalid_request')
    assert.equal(noPkce.searchParams.get('state'), 's1')
    const plain = new URL(await authorize(srv.base, alice, { ...p, response_type: 'code', code_challenge: pkce().challenge, code_challenge_method: 'plain' }))
    assert.equal(plain.searchParams.get('error'), 'invalid_request')
    const implicit = new URL(await authorize(srv.base, alice, { ...p, response_type: 'token', code_challenge: pkce().challenge, code_challenge_method: 'S256' }))
    assert.equal(implicit.searchParams.get('error'), 'unsupported_response_type')
    const target = new URL(await authorize(srv.base, alice, { ...p, response_type: 'code', code_challenge: pkce().challenge, code_challenge_method: 'S256', resource: 'https://elsewhere.example/mcp' }))
    assert.equal(target.searchParams.get('error'), 'invalid_target')
  })

  test('the resource parameter accepts the MCP endpoint on either host', async () => {
    for (const resource of [`${mcpBase}/mcp`, `${srv.base}/mcp`]) {
      const s = await start('https://client.example.com/cb', { resource })
      assert.match(s.loc, /^\/oauth\/consent\?request=/, resource)
    }
  })

  test('a loopback redirect URI may use any port (desktop apps)', async () => {
    const reg = await register(srv.base, { client_name: 'Desktop app', redirect_uris: ['http://127.0.0.1/callback'] })
    const { verifier, challenge } = pkce()
    const p = { response_type: 'code', client_id: reg.body.client_id, code_challenge: challenge, code_challenge_method: 'S256', state: 'd' }
    const loc = await authorize(srv.base, alice, { ...p, redirect_uri: 'http://127.0.0.1:53682/callback' })
    const requestId = new URL(loc, srv.base).searchParams.get('request')!
    const d = await decide(srv.base, alice, requestId, true)
    const back = new URL(d.body.redirect)
    assert.equal(back.host, '127.0.0.1:53682')
    const t = await tokenRequest(srv.base, {
      grant_type: 'authorization_code',
      code: back.searchParams.get('code')!,
      client_id: reg.body.client_id,
      redirect_uri: 'http://127.0.0.1:53682/callback',
      code_verifier: verifier,
    })
    assert.equal(t.status, 200)
    assert.equal((await client(srv.base, { token: t.body.access_token }).get('/me')).via, 'Desktop app')

    // The path and the loopback host must still match.
    assert.equal(await authorize(srv.base, alice, { ...p, redirect_uri: 'http://127.0.0.1:53682/other' }), '/oauth/consent?error=redirect')
    assert.equal(await authorize(srv.base, alice, { ...p, redirect_uri: 'http://localhost:53682/callback' }), '/oauth/consent?error=redirect')
    // Any port applies to loopback only.
    const https = await register(srv.base, { redirect_uris: ['https://client.example.com/cb'] })
    assert.equal(await authorize(srv.base, alice, { ...p, client_id: https.body.client_id, redirect_uri: 'https://client.example.com:8443/cb' }), '/oauth/consent?error=redirect')
  })

  test('without a session the person logs in first and comes back', async () => {
    const reg = await register(srv.base, { redirect_uris: ['https://client.example.com/cb'] })
    const params = { response_type: 'code', client_id: reg.body.client_id, code_challenge: pkce().challenge, code_challenge_method: 'S256' }
    const loc = await authorize(srv.base, null, params)
    const login = new URL(loc, srv.base)
    assert.equal(login.pathname, '/auth/login')
    assert.equal(login.searchParams.get('return'), `/oauth/authorize?${new URLSearchParams(params)}`)
  })

  test('authorize on the MCP host sends the browser to the public URL', async () => {
    const res = await fetch(`${mcpBase}/oauth/authorize?client_id=x&state=1`, { redirect: 'manual' })
    assert.equal(res.status, 302)
    assert.equal(res.headers.get('location'), `${srv.base}/oauth/authorize?client_id=x&state=1`)
  })

  test('only the person who started a request can see or approve it, and only in the browser', async () => {
    const { requestId } = await start()
    assert.equal((await client(srv.base, { cookie: bob }).call('GET', `/oauth/requests/${requestId}`)).status, 404)
    assert.equal((await decide(srv.base, bob, requestId, true)).status, 404)

    const tok = await client(srv.base, { cookie: alice }).post('/tokens', { name: 'script' })
    const viaToken = await client(srv.base, { token: tok.token }).call('POST', `/oauth/requests/${requestId}`, { approve: true })
    assert.equal(viaToken.status, 403)

    const crossSite = await client(srv.base, { cookie: alice }).call('POST', `/oauth/requests/${requestId}`, { approve: true }, { origin: 'https://evil.example' })
    assert.equal(crossSite.status, 403)
  })

  test('denying sends access_denied back and leaves nothing to exchange', async () => {
    const { requestId } = await start()
    const d = await decide(srv.base, alice, requestId, false)
    const back = new URL(d.body.redirect)
    assert.equal(back.searchParams.get('error'), 'access_denied')
    assert.equal(back.searchParams.get('state'), 'xyz')
    assert.equal(back.searchParams.get('code'), null)
    assert.equal((await decide(srv.base, alice, requestId, true)).status, 404)
  })

  test('refresh tokens rotate', async () => {
    const c = await connect(srv.base, alice)
    const r1 = await tokenRequest(mcpBase, { grant_type: 'refresh_token', refresh_token: c.refresh, client_id: c.clientId })
    assert.equal(r1.status, 200)
    assert.notEqual(r1.body.refresh_token, c.refresh)
    assert.equal((await client(srv.base, { token: c.access }).call('GET', '/me')).status, 401, 'the old access token is replaced')
    assert.equal((await client(srv.base, { token: r1.body.access_token }).get('/me')).username, 'alice')
    const reuse = await tokenRequest(mcpBase, { grant_type: 'refresh_token', refresh_token: c.refresh, client_id: c.clientId })
    assert.equal(reuse.body.error, 'invalid_grant')
    const otherClient = await register(srv.base, { redirect_uris: ['https://x.example/cb'] })
    const wrongClient = await tokenRequest(mcpBase, { grant_type: 'refresh_token', refresh_token: r1.body.refresh_token, client_id: otherClient.body.client_id })
    assert.equal(wrongClient.body.error, 'invalid_grant')
  })

  test('an expired access token is refused', async () => {
    const c = await connect(srv.base, alice)
    await srv.app.db.query("update oauth_grants set access_expires_at = now() - interval '1 second' where client_id = $1", [c.clientId])
    assert.equal((await client(srv.base, { token: c.access }).call('GET', '/me')).status, 401)
    assert.equal((await mcp(srv.base, c.access, 'ping')).status, 401)
  })

  test('connections are listed on the token page and revoking one ends both tokens', async () => {
    const c = await connect(srv.base, alice, { name: 'to revoke' })
    const api = client(srv.base, { cookie: alice })
    const list = await api.get('/connections')
    const mine = list.find((x: any) => x.name === 'to revoke')
    assert.ok(mine)
    assert.equal(mine.redirectHost, 'client.example.com')
    assert.equal(mine.clientName, 'Test client')
    assert.equal((await client(srv.base, { cookie: bob }).get('/connections')).length, 0)
    assert.equal((await client(srv.base, { cookie: bob }).call('DELETE', `/connections/${mine.id}`)).status, 404)

    await api.del(`/connections/${mine.id}`)
    assert.equal((await client(srv.base, { token: c.access }).call('GET', '/me')).status, 401)
    assert.equal((await tokenRequest(srv.base, { grant_type: 'refresh_token', refresh_token: c.refresh, client_id: c.clientId })).body.error, 'invalid_grant')
  })

  test('an approved client survives a disconnect and the cleanup of unapproved ones', async () => {
    const c = await connect(srv.base, alice, { redirect: 'https://back.example/cb' })
    const never = await register(srv.base, { redirect_uris: ['https://never.example/cb'] })
    const id = (await client(srv.base, { cookie: alice }).get('/connections')).find((x: any) => x.redirectHost === 'back.example').id
    await client(srv.base, { cookie: alice }).del(`/connections/${id}`)
    await srv.app.db.query("update oauth_clients set created_at = now() - interval '2 days' where id = any($1)", [[c.clientId, never.body.client_id]])
    await register(srv.base, { redirect_uris: ['https://trigger.example/cb'] })

    const p = { response_type: 'code', redirect_uri: 'https://back.example/cb', code_challenge: pkce().challenge, code_challenge_method: 'S256' }
    assert.match(await authorize(srv.base, alice, { ...p, client_id: c.clientId }), /^\/oauth\/consent\?request=/)
    assert.equal(await authorize(srv.base, alice, { ...p, client_id: never.body.client_id, redirect_uri: 'https://never.example/cb' }), '/oauth/consent?error=client')
  })

  test('the app can revoke its own tokens (RFC 7009)', async () => {
    const c = await connect(srv.base, alice)
    const res = await fetch(`${mcpBase}/oauth/revoke`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: c.refresh, client_id: c.clientId }),
    })
    assert.equal(res.status, 200)
    assert.equal((await client(srv.base, { token: c.access }).call('GET', '/me')).status, 401)
  })

  test('a confidential client must send its secret, in the body or as Basic auth', async () => {
    const reg = await register(srv.base, { redirect_uris: ['https://conf.example/cb'], token_endpoint_auth_method: 'client_secret_basic' })
    const { client_id: id, client_secret: secret } = reg.body
    const issue = async () => {
      const { verifier, challenge } = pkce()
      const loc = await authorize(srv.base, alice, { response_type: 'code', client_id: id, code_challenge: challenge, code_challenge_method: 'S256' })
      const d = await decide(srv.base, alice, new URL(loc, srv.base).searchParams.get('request')!, true)
      return { code: new URL(d.body.redirect).searchParams.get('code')!, verifier }
    }
    const a = await issue()
    const noSecret = await tokenRequest(srv.base, { grant_type: 'authorization_code', code: a.code, client_id: id, code_verifier: a.verifier })
    assert.equal(noSecret.status, 401)
    assert.equal(noSecret.body.error, 'invalid_client')
    const b = await issue()
    const wrong = await tokenRequest(srv.base, { grant_type: 'authorization_code', code: b.code, client_id: id, client_secret: 'sns_wrong', code_verifier: b.verifier })
    assert.equal(wrong.body.error, 'invalid_client')
    const c = await issue()
    const basic = Buffer.from(`${id}:${secret}`).toString('base64')
    const ok = await tokenRequest(srv.base, { grant_type: 'authorization_code', code: c.code, code_verifier: c.verifier }, { authorization: `Basic ${basic}` })
    assert.equal(ok.status, 200, JSON.stringify(ok.body))
  })

  test('the token endpoint answers in OAuth errors', async () => {
    const reg = await register(srv.base, { redirect_uris: ['https://x.example/cb'] })
    assert.equal((await tokenRequest(srv.base, { grant_type: 'password', client_id: reg.body.client_id })).body.error, 'unsupported_grant_type')
    assert.equal((await tokenRequest(srv.base, { grant_type: 'authorization_code', client_id: 'snc_nobody', code: 'x' })).body.error, 'invalid_client')
    const json = await fetch(`${srv.base}/oauth/token`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: 'x' })
    assert.equal((await json.json()).error, 'invalid_request')
  })

  test("a token for one person cannot reach another person's projects", async () => {
    const aliceApi = client(srv.base, { cookie: alice })
    await aliceApi.post('/projects', { key: 'PRIV', name: 'Private' })
    const b = await aliceApi.post('/projects/PRIV/boards', { name: 'Main' })
    await aliceApi.post('/cards', { boardId: b.board.id, title: 'secret' })

    const bobConn = await connect(srv.base, bob, { name: 'bob agent' })
    const bobApi = client(srv.base, { token: bobConn.access })
    assert.equal((await bobApi.call('GET', '/cards/PRIV-1')).status, 404)
    assert.equal((await bobApi.call('GET', `/boards/${b.board.id}`)).status, 404)
    assert.equal((await bobApi.call('POST', '/cards/PRIV-1/comments', { body: 'hi' })).status, 404)
    assert.deepEqual((await bobApi.get('/projects')).map((p: any) => p.key), [])
    assert.equal((await bobApi.get('/search?q=secret')).cards.length, 0)
  })
})
