import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { API_BASE } from '../shared/api.ts'
import { devLogin, logout, Oidc, requireAuth, safeReturn } from './auth.ts'
import { originAllowed, securityHeaders, type Config } from './config.ts'
import { createPool, type Db } from './db.ts'
import { Bus } from './events.ts'
import { asObject, badRequest, forbidden, HttpError, notFound, readJson, send, sendError, str, type Reply } from './http.ts'
import { liveServer } from './live.ts'
import { handleMcp } from './mcp.ts'
import { handleOAuth } from './oauth.ts'
import { apiRoutes, type Deps } from './routes.ts'
import { serveStatic } from './static.ts'
import { handleUpload, UPLOAD_PREFIX } from './uploads.ts'

export interface App {
  server: Server
  db: Db
  bus: Bus
  /** How many sockets are on a board, for tests. */
  viewers(boardId: number): number
  close(): Promise<void>
}

/**
 * The request target as a URL. `//` and `//[` are valid request targets that are not valid URLs,
 * so this throws 400 where `new URL` would throw a TypeError past every handler.
 */
function requestUrl(req: IncomingMessage): URL {
  try {
    return new URL(req.url ?? '/', 'http://local')
  } catch {
    throw badRequest('The request target is not a valid URL')
  }
}

export function createApp(config: Config, db: Db = createPool(config.databaseUrl)): App {
  const bus = new Bus()
  bus.setMaxListeners(0)
  const deps: Deps = { db, bus, config }
  const api = apiRoutes()
  const oidc = new Oidc(config, db)
  const live = liveServer(deps)

  async function handleAuth(req: IncomingMessage, url: URL): Promise<Reply> {
    const path = url.pathname
    if (path === '/auth/info' && req.method === 'GET') {
      return { body: { oidc: config.oidc !== null, devLogin: config.dev } }
    }
    if (path === '/auth/login' && req.method === 'GET') {
      if (!config.oidc) {
        // No identity provider: development falls back to the dev-login screen.
        if (config.dev) return { status: 302, headers: { location: `/login?return=${encodeURIComponent(safeReturn(url.searchParams.get('return')))}` } }
        throw notFound('OIDC is not configured')
      }
      return oidc.login(url.searchParams.get('return') ?? '/')
    }
    if (path === '/auth/callback' && req.method === 'GET') {
      // A person's browser lands here, so a refusal goes back to the login page with a reason.
      try {
        return await oidc.callback(req, url)
      } catch (err) {
        if (!(err instanceof HttpError)) throw err
        // The message can quote the identity provider's error_description, which the caller wrote.
        console.warn(`login refused: ${JSON.stringify(err.message.slice(0, 300))}`)
        return { status: 302, headers: { location: `/login?error=${err.code === 'forbidden' ? 'denied' : 'failed'}` } }
      }
    }
    if (path === '/auth/logout' && req.method === 'POST') {
      if (!originAllowed(config, req.headers.origin)) throw forbidden('Cross-site request')
      return logout(db, config, req)
    }
    if (path === '/auth/dev-login' && req.method === 'POST' && config.dev) {
      const b = asObject(await readJson(req))
      return devLogin(db, config, str(b, 'username', { min: 1, max: 40 }) ?? '')
    }
    throw notFound()
  }

  async function handleApi(req: IncomingMessage, url: URL): Promise<Reply> {
    const path = url.pathname.slice(API_BASE.length) || '/'
    const m = api.match(req.method ?? 'GET', path)
    if (m === null) throw notFound(`No route ${req.method} ${url.pathname}`)
    if (m === 'method') throw new HttpError('bad_request', `${req.method} is not supported on ${url.pathname}`)
    const auth = await requireAuth(db, config, req)
    // A cookie-authenticated write must come from the app itself (bearer clients have no Origin).
    if (auth.kind === 'session' && req.method !== 'GET' && !originAllowed(config, req.headers.origin)) {
      throw forbidden('Cross-site request')
    }
    return m.route.handler({ method: req.method ?? 'GET', url, params: m.params, raw: req }, { ...deps, auth })
  }

  const baseHeaders = securityHeaders(config)

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    for (const [k, v] of Object.entries(baseHeaders)) res.setHeader(k, v)
    try {
      const url = requestUrl(req)
      if (url.pathname === '/healthz') {
        await db.query('select 1')
        return send(res, { body: { ok: true } })
      }
      if (url.pathname === API_BASE || url.pathname.startsWith(`${API_BASE}/`)) return send(res, await handleApi(req, url))
      if (url.pathname.startsWith('/auth/')) return send(res, await handleAuth(req, url))
      if (url.pathname === '/mcp' || url.pathname === '/mcp/') return send(res, await handleMcp(deps, api, req))
      // The secret in the path is the credential, so these never reach requireAuth.
      if (url.pathname.startsWith(UPLOAD_PREFIX)) return send(res, await handleUpload(deps, req, url))
      if (url.pathname.startsWith('/oauth/') || url.pathname.startsWith('/.well-known/')) {
        const reply = await handleOAuth(db, config, req, url)
        if (reply) return send(res, reply)
        // A client probing for other metadata must get a 404, not the web UI's index.html.
        if (url.pathname.startsWith('/.well-known/')) throw notFound()
        // /oauth/consent is a page of the web UI.
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') throw notFound()
      return await serveStatic(config.webDir, url.pathname, res)
    } catch (err) {
      if (res.headersSent) {
        res.destroy()
        return
      }
      sendError(res, err)
    }
  }

  const server = createServer((req, res) => void handle(req, res))
  server.on('upgrade', (req, socket, head) => {
    // Node takes its own error listener off the socket when it hands it over. Without one, a
    // client that resets the connection while the credential is being checked ends the process.
    const onError = () => socket.destroy()
    socket.on('error', onError)
    const refuse = (status: string) => socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
    let url: URL
    try {
      url = requestUrl(req)
    } catch {
      return refuse('400 Bad Request')
    }
    if (url.pathname !== `${API_BASE}/live`) return refuse('404 Not Found')
    live.upgrade(req, socket, head, url, () => socket.off('error', onError)).catch((err) => {
      console.error('live: upgrade failed', err)
      socket.destroy()
    })
  })

  return {
    server,
    db,
    bus,
    viewers: live.viewers,
    async close() {
      live.close()
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await db.end()
    },
  }
}
