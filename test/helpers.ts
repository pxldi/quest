import pg from 'pg'
import { createApp, type App } from '../server/app.ts'
import { loadConfig, type Config } from '../server/config.ts'
import { migrate } from '../server/db.ts'

export const TEST_DB = process.env.TEST_DATABASE_URL ?? 'postgres://schnipsel:schnipsel@127.0.0.1:5439/schnipsel_test'

export interface TestServer {
  app: App
  base: string
  config: Config
  close(): Promise<void>
}

/** A fresh schema and a server on a free port. Each test file gets its own. */
export async function startServer(overrides: Partial<Config> = {}, opts: { mcpHost?: string } = {}): Promise<TestServer> {
  const reset = new pg.Client({ connectionString: TEST_DB })
  await reset.connect()
  await reset.query('drop schema public cascade; create schema public')
  await reset.end()

  const base0 = loadConfig({ NODE_ENV: 'development', DATABASE_URL: TEST_DB, PORT: '0' })
  const config: Config = { ...base0, ...overrides }
  const app = createApp(config)
  await migrate(app.db)
  await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve))
  const port = (app.server.address() as { port: number }).port
  const base = `http://127.0.0.1:${port}`
  if (!overrides.publicUrl) config.publicUrl = base
  // A second host name for the MCP side: localhost reaches the same server as 127.0.0.1.
  config.mcpUrl = opts.mcpHost ? `http://${opts.mcpHost}:${port}` : (overrides.mcpUrl ?? config.publicUrl)
  return { app, base, config, close: () => app.close() }
}

export interface Client {
  call<T = any>(method: string, path: string, body?: unknown, headers?: Record<string, string>): Promise<{ status: number; body: T; headers: Headers }>
  get<T = any>(path: string): Promise<T>
  post<T = any>(path: string, body?: unknown): Promise<T>
  patch<T = any>(path: string, body: unknown): Promise<T>
  del(path: string): Promise<void>
  auth: Record<string, string>
}

/** API client authenticated with a cookie or a bearer token. Helpers throw on non-2xx. */
export function client(base: string, auth: { cookie?: string; token?: string } = {}): Client {
  const authHeaders: Record<string, string> = {}
  if (auth.cookie) authHeaders.cookie = auth.cookie
  if (auth.token) authHeaders.authorization = `Bearer ${auth.token}`
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(`${base}${path.startsWith('/auth') || path.startsWith('/healthz') ? '' : '/api/v1'}${path}`, {
      method,
      headers: { ...authHeaders, ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      redirect: 'manual',
    })
    const text = await res.text()
    return { status: res.status, body: text ? JSON.parse(text) : undefined, headers: res.headers }
  }
  const ok = async (method: string, path: string, body?: unknown) => {
    const r = await call(method, path, body)
    if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(r.body)}`)
    return r.body
  }
  return {
    call,
    get: (p) => ok('GET', p),
    post: (p, b = {}) => ok('POST', p, b),
    patch: (p, b) => ok('PATCH', p, b),
    del: async (p) => void (await ok('DELETE', p)),
    auth: authHeaders,
  }
}

/** Logs in through the development login and returns the session cookie. */
export async function devLogin(base: string, username: string): Promise<string> {
  const res = await fetch(`${base}/auth/dev-login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username }),
  })
  if (res.status !== 200) throw new Error(`dev-login ${res.status}`)
  return sessionCookie(res.headers)
}

export function sessionCookie(headers: Headers): string {
  const c = headers.getSetCookie().find((x) => x.startsWith('schnipsel_session='))
  if (!c) throw new Error('no session cookie')
  return c.split(';')[0]
}
