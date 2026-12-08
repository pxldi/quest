// OAuth 2.1 authorization server for MCP clients and desktop apps (RFC 8414 metadata, RFC 7591
// registration, RFC 9728 resource metadata, RFC 7009 revocation). The person logs in with the
// existing OIDC session and approves the app on a consent page; the app then gets an access token
// (one hour) and a refresh token (30 days, rotated on use) that act as the person with `via` set to
// the connection's name.
//
// Two host names can serve this: PUBLIC_URL, where people log in, and MCP_PUBLIC_URL, which an MCP
// client's servers reach. Metadata names the host it was fetched from, except the authorization
// endpoint, which is always on PUBLIC_URL because the session cookie lives there.
import { createHash, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { AuthorizationRequest, AuthorizationResult, Connection } from '../shared/api.ts'
import { ACCESS_PREFIX, authenticate, random, sha256, type Auth } from './auth.ts'
import { baseUrlFor, type Config } from './config.ts'
import type { Db } from './db.ts'
import { asObject, badRequest, forbidden, notFound, readJson, type Reply } from './http.ts'

const ACCESS_SECONDS = 3600
const REFRESH_DAYS = 30
const REQUEST_MINUTES = 10
const CODE_SECONDS = 120
const REFRESH_PREFIX = 'snr_'
const MAX_FORM = 64 * 1024
/** Registered clients nobody has approved yet. Past this the oldest go. */
const MAX_UNAPPROVED_CLIENTS = 1000
/** A refresh with the previous token this soon after a rotation is a retry of a lost response. */
const REUSE_GRACE_SECONDS = 60

export const AUTH_METHODS = ['none', 'client_secret_post', 'client_secret_basic'] as const
const GRANT_TYPES = ['authorization_code', 'refresh_token']

/** An OAuth error response (RFC 6749 section 5.2), not the API's error envelope. */
class OAuthError extends Error {
  error: string
  status: number
  constructor(error: string, description: string, status = 400) {
    super(description)
    this.error = error
    this.status = status
  }
}

function oauthReply(err: OAuthError): Reply {
  const headers: Record<string, string> = { 'cache-control': 'no-store', ...CORS }
  if (err.status === 401) headers['www-authenticate'] = 'Basic realm="schnipsel"'
  return { status: err.status, body: { error: err.error, error_description: err.message }, headers }
}

/**
 * Metadata, registration, token and revocation are called by apps, never with cookies, so any
 * origin may call them (browser-based MCP clients need this).
 */
export const CORS: Record<string, string> = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'authorization, content-type, mcp-protocol-version, mcp-session-id',
  'access-control-expose-headers': 'www-authenticate, mcp-session-id',
  'access-control-max-age': '86400',
}

// --- metadata ----------------------------------------------------------------------------------

export function authorizationServerMetadata(config: Config, base: string) {
  return {
    issuer: base,
    authorization_endpoint: `${config.publicUrl}/oauth/authorize`,
    token_endpoint: `${base}/oauth/token`,
    registration_endpoint: `${base}/oauth/register`,
    revocation_endpoint: `${base}/oauth/revoke`,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: GRANT_TYPES,
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: AUTH_METHODS,
    revocation_endpoint_auth_methods_supported: AUTH_METHODS,
    service_documentation: `${config.publicUrl}/`,
  }
}

export function protectedResourceMetadata(base: string) {
  return {
    resource: `${base}/mcp`,
    authorization_servers: [base],
    bearer_methods_supported: ['header'],
    resource_name: 'schnipsel',
  }
}

/** The resource indicators (RFC 8707) a client may ask for: the MCP endpoint or the API on either host. */
function resources(config: Config): Set<string> {
  const out = new Set<string>()
  for (const b of [config.publicUrl, config.mcpUrl]) for (const s of ['', '/', '/mcp', '/mcp/', '/api/v1']) out.add(b + s)
  return out
}

// --- redirect URIs -----------------------------------------------------------------------------

const LOOPBACK = ['127.0.0.1', 'localhost', '[::1]']

/** https anywhere, or http on a loopback address (desktop apps, RFC 8252). No fragments, no credentials. */
export function redirectUriAllowed(raw: string): boolean {
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    return false
  }
  if (u.hash || raw.includes('#') || u.username || u.password) return false
  if (u.protocol === 'https:') return true
  return u.protocol === 'http:' && LOOPBACK.includes(u.hostname)
}

/**
 * Exact match, except that a loopback redirect may use any port: a desktop app gets a free port
 * from the OS at login time (RFC 8252 section 7.3).
 */
export function redirectUriMatches(registered: string[], asked: string): boolean {
  if (registered.includes(asked)) return true
  let a: URL
  try {
    a = new URL(asked)
  } catch {
    return false
  }
  if (a.protocol !== 'http:' || !LOOPBACK.includes(a.hostname) || a.hash || a.username || a.password) return false
  return registered.some((r) => {
    const u = new URL(r)
    return u.protocol === 'http:' && u.hostname === a.hostname && u.pathname === a.pathname && u.search === a.search
  })
}

// --- clients -----------------------------------------------------------------------------------

interface ClientRow {
  id: string
  secret_hash: string | null
  name: string
  redirect_uris: string[]
  created_at: Date
}

async function clientById(db: Db, id: string | null | undefined): Promise<ClientRow | null> {
  if (!id || id.length > 100) return null
  return (await db.query<ClientRow>('select * from oauth_clients where id = $1', [id])).rows[0] ?? null
}

function stringList(v: unknown, name: string): string[] | undefined {
  if (v === undefined) return undefined
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw new OAuthError('invalid_client_metadata', `${name} must be an array of strings`)
  return v as string[]
}

/** POST /oauth/register (RFC 7591). Open to anyone: a client is useless until a person approves it. */
async function register(db: Db, req: IncomingMessage): Promise<Reply> {
  let b: Record<string, unknown>
  try {
    b = asObject(await readJson(req))
  } catch (err) {
    throw new OAuthError('invalid_client_metadata', (err as Error).message)
  }
  const redirectUris = stringList(b.redirect_uris, 'redirect_uris')
  if (!redirectUris?.length || redirectUris.length > 10) throw new OAuthError('invalid_redirect_uri', 'redirect_uris needs 1 to 10 entries')
  for (const u of redirectUris) {
    if (u.length > 2000 || !redirectUriAllowed(u)) {
      throw new OAuthError('invalid_redirect_uri', `${u.slice(0, 200)} is not allowed: use https, or http on 127.0.0.1, localhost or [::1]`)
    }
  }
  const grantTypes = stringList(b.grant_types, 'grant_types') ?? ['authorization_code', 'refresh_token']
  if (grantTypes.some((g) => !GRANT_TYPES.includes(g))) throw new OAuthError('invalid_client_metadata', `grant_types may only hold ${GRANT_TYPES.join(', ')}`)
  const responseTypes = stringList(b.response_types, 'response_types') ?? ['code']
  if (responseTypes.some((r) => r !== 'code')) throw new OAuthError('invalid_client_metadata', 'response_types may only hold code')
  const method = b.token_endpoint_auth_method ?? 'none'
  if (typeof method !== 'string' || !(AUTH_METHODS as readonly string[]).includes(method)) {
    throw new OAuthError('invalid_client_metadata', `token_endpoint_auth_method must be one of ${AUTH_METHODS.join(', ')}`)
  }
  const rawName = typeof b.client_name === 'string' ? b.client_name : ''
  const name = cleanName(rawName) || new URL(redirectUris[0]).host

  // Registration is open to anyone, so the rows it leaves are bounded twice: clients nobody
  // approved are dropped after a day, and only the newest MAX_UNAPPROVED_CLIENTS of them are kept.
  // A flood pushes out its own rows; an approved client is never dropped.
  await db.query(`delete from oauth_clients where approved_at is null and created_at < now() - interval '1 day'`)
  const id = `snc_${random(18)}`
  const secret = method === 'none' ? null : `sns_${random(32)}`
  const { rows } = await db.query<ClientRow>(
    'insert into oauth_clients (id, secret_hash, name, redirect_uris) values ($1, $2, $3, $4) returning *',
    [id, secret ? sha256(secret) : null, name, redirectUris],
  )
  await db.query(
    `delete from oauth_clients where approved_at is null
        and id in (select id from oauth_clients where approved_at is null order by created_at desc, id offset $1)`,
    [MAX_UNAPPROVED_CLIENTS],
  )
  return {
    status: 201,
    headers: { ...CORS },
    body: {
      client_id: id,
      ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
      client_id_issued_at: Math.floor(rows[0].created_at.getTime() / 1000),
      client_name: name,
      redirect_uris: redirectUris,
      grant_types: grantTypes,
      response_types: ['code'],
      token_endpoint_auth_method: method,
    },
  }
}

/** One line of printable text, at most 60 characters. */
function cleanName(s: string): string {
  return s.replace(/[\p{C}]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 60)
}

// --- authorization -----------------------------------------------------------------------------

/** Adds parameters to a redirect URI, keeping the query it already has. */
function withParams(uri: string, params: Record<string, string | null | undefined>): string {
  const u = new URL(uri)
  for (const [k, v] of Object.entries(params)) if (v != null) u.searchParams.set(k, v)
  return u.toString()
}

/**
 * GET /oauth/authorize. A bad client or redirect URI stops here, on schnipsel's own page; every
 * other problem goes back to the app as an OAuth error. A person without a session logs in first
 * and comes back here.
 */
async function authorize(db: Db, config: Config, req: IncomingMessage, url: URL): Promise<Reply> {
  // The session cookie exists only on the public URL.
  const here = baseUrlFor(config, req.headers.host)
  if (here !== config.publicUrl) return { status: 302, headers: { location: `${config.publicUrl}/oauth/authorize${url.search}` } }

  const q = url.searchParams
  const page = (error: string) => ({ status: 302, headers: { location: `/oauth/consent?error=${error}` } })
  const client = await clientById(db, q.get('client_id'))
  if (!client) return page('client')
  const asked = q.get('redirect_uri') ?? (client.redirect_uris.length === 1 ? client.redirect_uris[0] : null)
  if (!asked || !redirectUriMatches(client.redirect_uris, asked)) return page('redirect')

  const state = q.get('state')
  const fail = (error: string, description: string) => ({
    status: 302,
    headers: { location: withParams(asked, { error, error_description: description, state }) },
  })
  if (q.get('response_type') !== 'code') return fail('unsupported_response_type', 'response_type must be code')
  const challenge = q.get('code_challenge')
  if (!challenge || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) return fail('invalid_request', 'code_challenge is required (PKCE)')
  if ((q.get('code_challenge_method') ?? 'plain') !== 'S256') return fail('invalid_request', 'code_challenge_method must be S256')
  const resource = q.get('resource')
  if (resource !== null && !resources(config).has(resource)) return fail('invalid_target', 'Unknown resource')
  if (state !== null && state.length > 2000) return fail('invalid_request', 'state is too long')

  const auth = await authenticate(db, config, req)
  if (!auth || auth.kind !== 'session') {
    return { status: 302, headers: { location: `/auth/login?return=${encodeURIComponent(url.pathname + url.search)}` } }
  }
  await db.query(`delete from oauth_requests where created_at < now() - interval '${REQUEST_MINUTES} minutes'`)
  const id = random(18)
  await db.query(
    'insert into oauth_requests (id, client_id, user_id, redirect_uri, code_challenge, state, scope, resource) values ($1, $2, $3, $4, $5, $6, $7, $8)',
    [id, client.id, auth.user.id, asked, challenge, state, q.get('scope'), resource],
  )
  return { status: 302, headers: { location: `/oauth/consent?request=${id}` } }
}

interface RequestRow {
  id: string
  client_id: string
  user_id: number
  redirect_uri: string
  code_challenge: string
  state: string | null
  scope: string | null
  resource: string | null
  created_at: Date
  name: string | null
  client_name: string
}

async function pendingRequest(db: Db, auth: Auth, id: string): Promise<RequestRow> {
  if (auth.kind !== 'session') throw forbidden('Only the web UI can approve apps')
  const { rows } = await db.query<RequestRow>(
    `select r.*, c.name as client_name from oauth_requests r join oauth_clients c on c.id = r.client_id
      where r.id = $1 and r.user_id = $2 and r.approved_at is null and r.created_at > now() - interval '${REQUEST_MINUTES} minutes'`,
    [id, auth.user.id],
  )
  if (!rows[0]) throw notFound('This request has expired. Start the connection again from the app.')
  return rows[0]
}

/** GET /api/v1/oauth/requests/:id */
export async function getAuthorizationRequest(db: Db, auth: Auth, id: string): Promise<AuthorizationRequest> {
  const r = await pendingRequest(db, auth, id)
  return {
    id: r.id,
    clientName: r.client_name,
    redirectUri: r.redirect_uri,
    suggestedName: suggestedName(r),
    // The page asks "Allow <displayName>?". Anyone can register a client called "claude.ai", so
    // the question names what the client cannot choose: the host that receives the code.
    displayName: suggestedName(r),
    loopback: new URL(r.redirect_uri).protocol === 'http:',
  }
}

/**
 * An https app is named after the host its codes go to ("claude.ai"), which it cannot fake; a
 * desktop app on a loopback address by the name it registered with.
 */
function suggestedName(r: { redirect_uri: string; client_name: string }): string {
  const u = new URL(r.redirect_uri)
  return u.protocol === 'https:' ? u.host : r.client_name
}

/** POST /api/v1/oauth/requests/:id: approve (a code for the app) or deny. */
export async function decideAuthorizationRequest(db: Db, auth: Auth, id: string, approve: boolean, name: string | undefined): Promise<AuthorizationResult> {
  const r = await pendingRequest(db, auth, id)
  if (!approve) {
    await db.query('delete from oauth_requests where id = $1', [r.id])
    return { redirect: withParams(r.redirect_uri, { error: 'access_denied', error_description: 'The person declined', state: r.state }) }
  }
  const via = cleanName(name ?? '') || suggestedName(r)
  const code = random(32)
  await db.query('update oauth_requests set code_hash = $2, approved_at = now(), name = $3 where id = $1', [r.id, sha256(code), via])
  return { redirect: withParams(r.redirect_uri, { code, state: r.state }) }
}

// --- tokens ------------------------------------------------------------------------------------

async function readForm(req: IncomingMessage): Promise<URLSearchParams> {
  const type = (req.headers['content-type'] ?? '').toLowerCase()
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > MAX_FORM) throw new OAuthError('invalid_request', 'Body too large')
    chunks.push(chunk as Buffer)
  }
  const text = Buffer.concat(chunks).toString('utf8')
  if (type.startsWith('application/x-www-form-urlencoded')) return new URLSearchParams(text)
  // Some clients send JSON; accept flat string values.
  if (type.startsWith('application/json')) {
    try {
      const o = JSON.parse(text || '{}') as Record<string, unknown>
      return new URLSearchParams(Object.entries(o).filter(([, v]) => typeof v === 'string') as [string, string][])
    } catch {
      throw new OAuthError('invalid_request', 'Body is not valid JSON')
    }
  }
  throw new OAuthError('invalid_request', 'Send the body as application/x-www-form-urlencoded')
}

const sameSecret = (a: string, b: string) => timingSafeEqual(Buffer.from(a), Buffer.from(b))

/** The client from HTTP Basic or the body; a confidential client must prove its secret. */
async function authenticateClient(db: Db, req: IncomingMessage, form: URLSearchParams): Promise<ClientRow> {
  let id = form.get('client_id')
  let secret = form.get('client_secret')
  const basic = /^Basic\s+(\S+)$/i.exec(req.headers.authorization ?? '')
  if (basic) {
    const decoded = Buffer.from(basic[1], 'base64').toString('utf8')
    const i = decoded.indexOf(':')
    if (i < 0) throw new OAuthError('invalid_client', 'Malformed Basic credentials', 401)
    try {
      id = decodeURIComponent(decoded.slice(0, i))
      secret = decodeURIComponent(decoded.slice(i + 1))
    } catch {
      throw new OAuthError('invalid_client', 'Malformed Basic credentials', 401)
    }
  }
  const client = await clientById(db, id)
  if (!client) throw new OAuthError('invalid_client', 'Unknown client', 401)
  if (client.secret_hash) {
    if (!secret || !sameSecret(sha256(secret), client.secret_hash)) throw new OAuthError('invalid_client', 'Wrong client secret', 401)
  }
  return client
}

function pkceMatches(verifier: string | null, challenge: string): boolean {
  if (!verifier || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return false
  const computed = createHash('sha256').update(verifier).digest('base64url')
  return computed.length === challenge.length && sameSecret(computed, challenge)
}

function tokenResponse(access: string, refresh: string, scope: string | null): Reply {
  return {
    headers: { pragma: 'no-cache', ...CORS },
    body: {
      access_token: access,
      token_type: 'Bearer',
      expires_in: ACCESS_SECONDS,
      refresh_token: refresh,
      ...(scope ? { scope } : {}),
    },
  }
}

const newPair = () => ({ access: `${ACCESS_PREFIX}${random(32)}`, refresh: `${REFRESH_PREFIX}${random(32)}` })

/** POST /oauth/token: authorization_code (with PKCE) and refresh_token (rotating). */
async function token(db: Db, req: IncomingMessage): Promise<Reply> {
  const form = await readForm(req)
  const client = await authenticateClient(db, req, form)
  const grantType = form.get('grant_type')

  if (grantType === 'authorization_code') {
    const code = form.get('code')
    if (!code) throw new OAuthError('invalid_request', 'code is required')
    // Taking the row deletes it: a code works once.
    const { rows } = await db.query<RequestRow & { fresh: boolean }>(
      `delete from oauth_requests where code_hash = $1
       returning *, approved_at > now() - interval '${CODE_SECONDS} seconds' as fresh`,
      [sha256(code)],
    )
    const r = rows[0]
    if (!r || r.client_id !== client.id) throw new OAuthError('invalid_grant', 'Unknown or used code')
    if (!r.fresh) throw new OAuthError('invalid_grant', 'The code has expired')
    const redirect = form.get('redirect_uri')
    if (redirect !== null && redirect !== r.redirect_uri) throw new OAuthError('invalid_grant', 'redirect_uri differs from the authorization request')
    if (!pkceMatches(form.get('code_verifier'), r.code_challenge)) throw new OAuthError('invalid_grant', 'code_verifier does not match the code_challenge')
    const resource = form.get('resource')
    if (resource !== null && r.resource !== null && resource !== r.resource) throw new OAuthError('invalid_target', 'resource differs from the authorization request')
    const pair = newPair()
    await db.query(`delete from oauth_grants where refresh_expires_at < now()`)
    await db.query('update oauth_clients set approved_at = now() where id = $1 and approved_at is null', [client.id])
    await db.query(
      `insert into oauth_grants (user_id, client_id, name, scope, resource, access_hash, access_expires_at, refresh_hash, refresh_expires_at)
       values ($1, $2, $3, $4, $5, $6, now() + interval '${ACCESS_SECONDS} seconds', $7, now() + interval '${REFRESH_DAYS} days')`,
      [r.user_id, client.id, r.name ?? client.name, r.scope, r.resource, sha256(pair.access), sha256(pair.refresh)],
    )
    return tokenResponse(pair.access, pair.refresh, r.scope)
  }

  if (grantType === 'refresh_token') {
    const refresh = form.get('refresh_token')
    if (!refresh) throw new OAuthError('invalid_request', 'refresh_token is required')
    const pair = newPair()
    // Rotation: the old refresh token stops working the moment the new pair exists.
    const { rows } = await db.query<{ scope: string | null }>(
      `update oauth_grants set access_hash = $3, access_expires_at = now() + interval '${ACCESS_SECONDS} seconds',
              refresh_hash = $4, refresh_expires_at = now() + interval '${REFRESH_DAYS} days', last_used_at = now(),
              prev_refresh_hash = refresh_hash, rotated_at = now()
        where refresh_hash = $1 and client_id = $2 and refresh_expires_at > now()
        returning scope`,
      [sha256(refresh), client.id, sha256(pair.access), sha256(pair.refresh)],
    )
    if (!rows[0]) {
      // The token before the last rotation, used again: the app and someone else both hold tokens
      // of this connection and nothing tells them apart, so it ends for both. Inside the grace
      // period it is the app repeating a request whose answer it never received.
      const { rowCount } = await db.query(
        `delete from oauth_grants where prev_refresh_hash = $1 and client_id = $2
            and rotated_at < now() - interval '${REUSE_GRACE_SECONDS} seconds'`,
        [sha256(refresh), client.id],
      )
      if (rowCount) console.warn(`oauth: a replaced refresh token of client ${client.id} was used again; the connection was ended`)
      throw new OAuthError('invalid_grant', 'Unknown, expired or revoked refresh token')
    }
    return tokenResponse(pair.access, pair.refresh, rows[0].scope)
  }

  throw new OAuthError('unsupported_grant_type', 'grant_type must be authorization_code or refresh_token')
}

/** POST /oauth/revoke (RFC 7009): either token ends the whole connection. Unknown tokens are fine. */
async function revoke(db: Db, req: IncomingMessage): Promise<Reply> {
  const form = await readForm(req)
  const client = await authenticateClient(db, req, form)
  const t = form.get('token')
  if (!t) throw new OAuthError('invalid_request', 'token is required')
  await db.query('delete from oauth_grants where client_id = $1 and (access_hash = $2 or refresh_hash = $2)', [client.id, sha256(t)])
  return { status: 200, headers: { ...CORS }, body: {} }
}

// --- connections (the token page) -------------------------------------------------------------

export async function listConnections(db: Db, userId: number): Promise<Connection[]> {
  const { rows } = await db.query<{ id: number; name: string; client_name: string; redirect_uris: string[]; created_at: Date; last_used_at: Date | null }>(
    `select g.id, g.name, c.name as client_name, c.redirect_uris, g.created_at, g.last_used_at
       from oauth_grants g join oauth_clients c on c.id = g.client_id
      where g.user_id = $1 and g.refresh_expires_at > now()
      order by g.id`,
    [userId],
  )
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    clientName: r.client_name,
    redirectHost: new URL(r.redirect_uris[0]).host,
    createdAt: r.created_at.toISOString(),
    lastUsedAt: r.last_used_at?.toISOString() ?? null,
  }))
}

export async function revokeConnection(db: Db, userId: number, id: number): Promise<void> {
  const { rowCount } = await db.query('delete from oauth_grants where id = $1 and user_id = $2', [id, userId])
  if (!rowCount) throw notFound('No such connection')
}

// --- routing -----------------------------------------------------------------------------------

/** /.well-known/* and /oauth/*. Returns null for a path this module does not serve. */
export async function handleOAuth(db: Db, config: Config, req: IncomingMessage, url: URL): Promise<Reply | null> {
  const path = url.pathname
  const method = req.method ?? 'GET'
  const base = baseUrlFor(config, req.headers.host)
  const isMeta = path.startsWith('/.well-known/oauth-')
  if (method === 'OPTIONS' && (isMeta || ['/oauth/token', '/oauth/register', '/oauth/revoke'].includes(path))) {
    return { status: 204, headers: { ...CORS } }
  }
  // Clients look for the metadata at the root and at the path of the resource (RFC 9728, RFC 8414).
  if (method === 'GET' && (path === '/.well-known/oauth-protected-resource' || path === '/.well-known/oauth-protected-resource/mcp')) {
    return { body: protectedResourceMetadata(base), headers: { ...CORS, 'cache-control': 'public, max-age=3600' } }
  }
  if (method === 'GET' && (path === '/.well-known/oauth-authorization-server' || path === '/.well-known/oauth-authorization-server/mcp')) {
    return { body: authorizationServerMetadata(config, base), headers: { ...CORS, 'cache-control': 'public, max-age=3600' } }
  }
  if (path === '/oauth/authorize' && method === 'GET') return authorize(db, config, req, url)
  try {
    if (path === '/oauth/register' && method === 'POST') return await register(db, req)
    if (path === '/oauth/token' && method === 'POST') return await token(db, req)
    if (path === '/oauth/revoke' && method === 'POST') return await revoke(db, req)
  } catch (err) {
    if (err instanceof OAuthError) return oauthReply(err)
    throw err
  }
  if (path.startsWith('/oauth/') && method !== 'GET') throw badRequest(`${method} is not supported on ${path}`)
  return null
}
