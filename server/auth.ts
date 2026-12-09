import { createHash, randomBytes } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import * as oidc from 'openid-client'
import type { ApiToken, CreatedToken, Person } from '../shared/api.ts'
import { safeLocalPath } from '../shared/urls.ts'
import type { Config } from './config.ts'
import type { Db } from './db.ts'
import { badRequest, cookie, forbidden, HttpError, notFound, parseCookies, unauthorized, type Reply } from './http.ts'

const SESSION_DAYS = 30
const LOGIN_STATE_MINUTES = 10
/** Logins in flight at once. Past this the oldest go, so requests to /auth/login cannot fill the table. */
const MAX_LOGIN_STATES = 2000

/**
 * Over https the cookies carry the `__Host-` prefix: a browser then accepts them only from this
 * exact host, so another application on a sibling subdomain cannot plant a session or a login
 * state of its own choosing here.
 */
const cookieName = (config: Config, name: string) => (secure(config) ? `__Host-${name}` : name)
export const sessionCookieName = (config: Config) => cookieName(config, 'quest_session')
const loginCookieName = (config: Config) => cookieName(config, 'quest_login')

/**
 * The cookie names from before the rename to QUEST. A browser that logged in under them keeps its
 * session until the cookie runs out (30 days after that login); only the new names are written.
 * Drop these once every old cookie has expired.
 */
const OLD_COOKIES = { quest_session: 'schnipsel_session', quest_login: 'schnipsel_login' } as const
const warnedOld = new Set<string>()

/** A cookie of ours by its current name, or by its name before the rename when only that one came. */
function readCookie(config: Config, req: IncomingMessage, name: keyof typeof OLD_COOKIES): string | undefined {
  const jar = parseCookies(req.headers.cookie)
  const current = jar[cookieName(config, name)]
  if (current) return current
  const old = jar[cookieName(config, OLD_COOKIES[name])]
  if (old && !warnedOld.has(name)) {
    warnedOld.add(name)
    console.warn(`A browser sent the cookie ${OLD_COOKIES[name]}, the name before the rename to QUEST. It still works; new logins write ${name}.`)
  }
  return old
}

/** Set-Cookie values that delete the cookies with the names from before the rename. */
const clearOldCookies = (config: Config, ...names: (keyof typeof OLD_COOKIES)[]) =>
  names.map((n) => cookie(cookieName(config, OLD_COOKIES[n]), '', { maxAge: 0, secure: secure(config) }))

export interface UserRow {
  id: number
  sub: string
  username: string
  name: string
  email: string | null
  avatar_url: string | null
}

/** The stored row a caller proved, so a long-lived connection can ask later whether it still counts. */
export type Credential =
  | { type: 'session'; hash: string }
  | { type: 'token'; id: number }
  /** An OAuth access token: gone when the app is disconnected, when it refreshes, or after an hour. */
  | { type: 'access'; hash: string }

/** Who is calling and how. `via` is the token's name, null for the browser session. */
export interface Auth {
  user: UserRow
  via: string | null
  kind: 'session' | 'token'
  /** Absent only for callers that never came through a request (the import tool). */
  credential?: Credential
}

/** Whether the credential would still authenticate a request. Reads only: it renews nothing. */
export async function credentialValid(db: Db, c: Credential): Promise<boolean> {
  const sql =
    c.type === 'session'
      ? 'select 1 from sessions where id_hash = $1 and expires_at > now()'
      : c.type === 'token'
        ? 'select 1 from api_tokens where id = $1 and revoked_at is null'
        : 'select 1 from oauth_grants where access_hash = $1 and access_expires_at > now()'
  return !!(await db.query(sql, [c.type === 'token' ? c.id : c.hash])).rowCount
}

export function toPerson(u: UserRow): Person {
  return { id: u.id, username: u.username, name: u.name, email: u.email, avatarUrl: u.avatar_url }
}

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex')
export const random = (bytes: number) => randomBytes(bytes).toString('base64url')

// --- sessions ---------------------------------------------------------------------------------

export async function createSession(db: Db, config: Config, userId: number): Promise<string> {
  const id = random(32)
  await db.query('delete from sessions where expires_at < now()')
  await db.query(`insert into sessions (id_hash, user_id, expires_at) values ($1, $2, now() + interval '${SESSION_DAYS} days')`, [sha256(id), userId])
  return cookie(sessionCookieName(config), id, { maxAge: SESSION_DAYS * 86400, secure: secure(config) })
}

function secure(config: Config): boolean {
  return config.publicUrl.startsWith('https://')
}

// --- tokens -----------------------------------------------------------------------------------

interface TokenRow {
  id: number
  name: string
  prefix: string
  created_at: Date
  last_used_at: Date | null
}

const toToken = (r: TokenRow): ApiToken => ({
  id: r.id,
  name: r.name,
  prefix: r.prefix,
  createdAt: r.created_at.toISOString(),
  lastUsedAt: r.last_used_at?.toISOString() ?? null,
})

export async function createToken(db: Db, userId: number, name: string): Promise<CreatedToken> {
  const secret = `sn_${random(24)}`
  const prefix = secret.slice(0, 9)
  const { rows } = await db.query<TokenRow>(
    'insert into api_tokens (user_id, name, prefix, hash) values ($1, $2, $3, $4) returning *',
    [userId, name, prefix, sha256(secret)],
  )
  return { ...toToken(rows[0]), token: secret }
}

export async function listTokens(db: Db, userId: number): Promise<ApiToken[]> {
  const { rows } = await db.query<TokenRow>('select * from api_tokens where user_id = $1 and revoked_at is null order by id', [userId])
  return rows.map(toToken)
}

export async function revokeToken(db: Db, userId: number, id: number): Promise<void> {
  const { rowCount } = await db.query('update api_tokens set revoked_at = now() where id = $1 and user_id = $2 and revoked_at is null', [id, userId])
  if (!rowCount) throw notFound('No such token')
}

// --- authenticate a request ----------------------------------------------------------------------

/** OAuth access tokens start with this; personal tokens with `sn_`. */
export const ACCESS_PREFIX = 'sna_'

/**
 * The caller from the Bearer token (a personal token or an OAuth access token) or the session
 * cookie, or null. `bearerOnly` ignores the cookie, for endpoints that other sites' scripts must
 * not reach with the person's browser session.
 */
export async function authenticate(db: Db, config: Config, req: IncomingMessage, opts: { bearerOnly?: boolean } = {}): Promise<Auth | null> {
  const header = req.headers.authorization
  if (header) {
    const m = /^Bearer\s+(\S+)$/i.exec(header)
    if (!m) return null
    if (m[1].startsWith(ACCESS_PREFIX)) {
      const hash = sha256(m[1])
      const { rows } = await db.query<UserRow & { grant_id: number; grant_name: string; stale: boolean }>(
        `select u.*, g.id as grant_id, g.name as grant_name,
                (g.last_used_at is null or g.last_used_at < now() - interval '1 minute') as stale
           from oauth_grants g join users u on u.id = g.user_id
          where g.access_hash = $1 and g.access_expires_at > now()`,
        [hash],
      )
      const row = rows[0]
      if (!row) return null
      if (row.stale) await db.query('update oauth_grants set last_used_at = now() where id = $1', [row.grant_id])
      return { user: row, via: row.grant_name, kind: 'token', credential: { type: 'access', hash } }
    }
    const { rows } = await db.query<UserRow & { token_id: number; token_name: string; stale: boolean }>(
      `select u.*, t.id as token_id, t.name as token_name,
              (t.last_used_at is null or t.last_used_at < now() - interval '1 minute') as stale
         from api_tokens t join users u on u.id = t.user_id
        where t.hash = $1 and t.revoked_at is null`,
      [sha256(m[1])],
    )
    const row = rows[0]
    if (!row) return null
    if (row.stale) await db.query('update api_tokens set last_used_at = now() where id = $1', [row.token_id])
    return { user: row, via: row.token_name, kind: 'token', credential: { type: 'token', id: row.token_id } }
  }
  if (opts.bearerOnly) return null
  const sid = readCookie(config, req, 'quest_session')
  if (!sid) return null
  const hash = sha256(sid)
  const { rows } = await db.query<UserRow & { renew: boolean }>(
    `select u.*, (s.expires_at < now() + interval '${SESSION_DAYS / 2} days') as renew
       from sessions s join users u on u.id = s.user_id
      where s.id_hash = $1 and s.expires_at > now()`,
    [hash],
  )
  const row = rows[0]
  if (!row) return null
  // Sliding expiry: a session in use stays alive.
  if (row.renew) await db.query(`update sessions set expires_at = now() + interval '${SESSION_DAYS} days' where id_hash = $1`, [hash])
  return { user: row, via: null, kind: 'session', credential: { type: 'session', hash } }
}

export async function requireAuth(db: Db, config: Config, req: IncomingMessage): Promise<Auth> {
  const auth = await authenticate(db, config, req)
  if (!auth) throw unauthorized()
  return auth
}

// --- users --------------------------------------------------------------------------------------

export async function upsertUser(db: Db, u: { sub: string; username: string; name: string; email: string | null; avatarUrl: string | null }): Promise<UserRow> {
  const { rows } = await db.query<UserRow>(
    `insert into users (sub, username, name, email, avatar_url, last_login_at) values ($1, $2, $3, $4, $5, now())
     on conflict (sub) do update set username = excluded.username, name = excluded.name, email = excluded.email,
       avatar_url = excluded.avatar_url, last_login_at = now()
     returning *`,
    [u.sub, u.username, u.name, u.email, u.avatarUrl],
  )
  return rows[0]
}

// --- OIDC ---------------------------------------------------------------------------------------

export class Oidc {
  #discovered: Promise<oidc.Configuration> | null = null
  config: Config
  db: Db

  constructor(config: Config, db: Db) {
    this.config = config
    this.db = db
  }

  get redirectUri(): string {
    return `${this.config.publicUrl}/auth/callback`
  }

  /** Discovery runs on first use and again after a failure, so a slow IdP at boot is not fatal. */
  #client(): Promise<oidc.Configuration> {
    const o = this.config.oidc
    if (!o) throw notFound('OIDC is not configured')
    if (!this.#discovered) {
      const issuer = new URL(o.issuer)
      // Plain http only for a local issuer (tests, development).
      const local = issuer.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(issuer.hostname)
      this.#discovered = oidc
        .discovery(issuer, o.clientId, o.clientSecret, undefined, local ? { execute: [oidc.allowInsecureRequests] } : undefined)
        .catch((err) => {
          this.#discovered = null
          throw err
        })
    }
    return this.#discovered
  }

  async login(returnTo: string): Promise<Reply> {
    const client = await this.#client()
    const state = oidc.randomState()
    const nonce = oidc.randomNonce()
    const verifier = oidc.randomPKCECodeVerifier()
    await this.db.query(`delete from login_states where created_at < now() - interval '${LOGIN_STATE_MINUTES} minutes'`)
    await this.db.query('insert into login_states (state, code_verifier, nonce, return_to) values ($1, $2, $3, $4)', [state, verifier, nonce, safeReturn(returnTo)])
    // Anyone can start a login. The newest ones stay; a flood only pushes out its own rows.
    await this.db.query('delete from login_states where state in (select state from login_states order by created_at desc offset $1)', [MAX_LOGIN_STATES])
    const url = oidc.buildAuthorizationUrl(client, {
      redirect_uri: this.redirectUri,
      scope: 'openid profile email',
      code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
      code_challenge_method: 'S256',
      state,
      nonce,
    })
    return {
      status: 302,
      headers: {
        location: url.href,
        // Binds the login to this browser: a callback with someone else's state is refused.
        'set-cookie': cookie(loginCookieName(this.config), state, { maxAge: LOGIN_STATE_MINUTES * 60, secure: secure(this.config) }),
      },
    }
  }

  async callback(req: IncomingMessage, url: URL): Promise<Reply> {
    const client = await this.#client()
    if (url.searchParams.get('error')) {
      throw forbidden(`Login failed: ${url.searchParams.get('error_description') ?? url.searchParams.get('error')}`)
    }
    const state = url.searchParams.get('state') ?? ''
    if (!state || readCookie(this.config, req, 'quest_login') !== state) throw badRequest('Login expired or started in another browser. Try again.')
    const { rows } = await this.db.query<{ code_verifier: string; nonce: string; return_to: string }>(
      `delete from login_states where state = $1 and created_at > now() - interval '${LOGIN_STATE_MINUTES} minutes' returning *`,
      [state],
    )
    const pending = rows[0]
    if (!pending) throw badRequest('Login expired. Try again.')

    // The URL the IdP redirected to, as the outside world sees it.
    const current = new URL(`${this.redirectUri}${url.search}`)
    let claims: oidc.IDToken
    try {
      const tokens = await oidc.authorizationCodeGrant(client, current, {
        pkceCodeVerifier: pending.code_verifier,
        expectedState: state,
        expectedNonce: pending.nonce,
        idTokenExpected: true,
      })
      claims = tokens.claims()!
    } catch (err) {
      console.error('OIDC code exchange failed:', err)
      throw new HttpError('unauthorized', 'Login failed at the identity provider')
    }

    const group = this.config.oidc!.allowedGroup
    const groups = Array.isArray(claims.groups) ? (claims.groups as unknown[]).map(String) : []
    if (group && !groups.includes(group)) throw forbidden(`Your account is not in the group "${group}".`)

    const username = String(claims.preferred_username ?? claims.email ?? claims.sub)
    const user = await upsertUser(this.db, {
      sub: claims.sub,
      username,
      name: String(claims.name ?? username),
      email: typeof claims.email === 'string' ? claims.email : null,
      avatarUrl: typeof claims.picture === 'string' ? claims.picture : null,
    })
    const session = await createSession(this.db, this.config, user.id)
    return {
      status: 302,
      headers: {
        location: pending.return_to,
        'set-cookie': [
          session,
          cookie(loginCookieName(this.config), '', { maxAge: 0, secure: secure(this.config) }),
          ...clearOldCookies(this.config, 'quest_session', 'quest_login'),
        ],
      },
    }
  }
}

/** Only same-site paths: never an open redirect to another host. */
export const safeReturn = safeLocalPath

export async function logout(db: Db, config: Config, req: IncomingMessage): Promise<Reply> {
  // A browser can hold a session under the old cookie name too; both end here.
  const jar = parseCookies(req.headers.cookie)
  const sids = [jar[sessionCookieName(config)], jar[cookieName(config, OLD_COOKIES.quest_session)]].filter((s): s is string => !!s)
  if (sids.length) await db.query('delete from sessions where id_hash = any($1)', [sids.map(sha256)])
  return {
    status: 204,
    headers: {
      'set-cookie': [cookie(sessionCookieName(config), '', { maxAge: 0, secure: secure(config) }), ...clearOldCookies(config, 'quest_session')],
    },
  }
}

/** Local development only: log in as anyone, no identity provider. */
export async function devLogin(db: Db, config: Config, username: string): Promise<Reply> {
  if (!/^[a-z0-9._-]{1,40}$/i.test(username)) throw badRequest('username: letters, digits, dot, dash, underscore')
  const user = await upsertUser(db, { sub: `dev:${username}`, username, name: username[0].toUpperCase() + username.slice(1), email: null, avatarUrl: null })
  return { status: 200, body: toPerson(user), headers: { 'set-cookie': await createSession(db, config, user.id) } }
}
