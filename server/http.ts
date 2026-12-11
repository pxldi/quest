import { createReadStream } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { ErrorCode } from '../shared/api.ts'

const STATUS: Record<ErrorCode, number> = {
  bad_request: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  internal: 500,
}

export class HttpError extends Error {
  code: ErrorCode
  status: number
  constructor(code: ErrorCode, message: string) {
    super(message)
    this.code = code
    this.status = STATUS[code]
  }
}

export const badRequest = (m: string) => new HttpError('bad_request', m)
export const notFound = (m = 'Not found') => new HttpError('not_found', m)
export const forbidden = (m: string) => new HttpError('forbidden', m)
export const conflict = (m: string) => new HttpError('conflict', m)
export const unauthorized = (m = 'Log in or send a valid token') => new HttpError('unauthorized', m)

export interface Reply {
  status?: number
  body?: unknown
  headers?: Record<string, string | string[]>
  /** Stream this file as the body instead of JSON. */
  file?: string
}

export interface Request {
  method: string
  url: URL
  params: Record<string, string>
  raw: IncomingMessage
  /** A body that is already parsed: set when the MCP endpoint calls a route in-process. */
  json?: unknown
}

export type Handler<C> = (req: Request, ctx: C) => Promise<Reply> | Reply

interface Route<C> {
  method: string
  /** The path as written, e.g. /cards/:key/move. */
  path: string
  regex: RegExp
  names: string[]
  handler: Handler<C>
}

/** A small method + path router. Params are `:name` segments. */
export class Router<C> {
  routes: Route<C>[] = []

  add(method: string, path: string, handler: Handler<C>): void {
    const names: string[] = []
    const pattern = path.replace(/:([a-zA-Z]+)/g, (_, n: string) => {
      names.push(n)
      return '([^/]+)'
    })
    this.routes.push({ method, path, regex: new RegExp(`^${pattern}$`), names, handler })
  }

  get(p: string, h: Handler<C>) { this.add('GET', p, h) }
  post(p: string, h: Handler<C>) { this.add('POST', p, h) }
  patch(p: string, h: Handler<C>) { this.add('PATCH', p, h) }
  delete(p: string, h: Handler<C>) { this.add('DELETE', p, h) }

  /** The matching route, 'method' when only the method is wrong, or null. */
  match(method: string, path: string): { route: Route<C>; params: Record<string, string> } | 'method' | null {
    let pathMatched = false
    for (const route of this.routes) {
      const m = route.regex.exec(path)
      if (!m) continue
      pathMatched = true
      if (route.method !== method) continue
      const params: Record<string, string> = {}
      route.names.forEach((n, i) => (params[n] = decodePath(m[i + 1])))
      return { route, params }
    }
    return pathMatched ? 'method' : null
  }
}

/** decodeURIComponent that answers a malformed escape (`%zz`) with 400 instead of throwing. */
export function decodePath(s: string): string {
  try {
    return decodeURIComponent(s)
  } catch {
    throw badRequest('The path has a malformed percent-escape')
  }
}

const MAX_BODY = 1024 * 1024

/** Reads a raw body up to `max` bytes (uploads). */
export async function readRaw(req: IncomingMessage, max: number): Promise<Buffer> {
  const declared = Number(req.headers['content-length'] ?? 0)
  if (declared > max) throw badRequest(`The file is larger than ${Math.round(max / 1024 / 1024)} MB`)
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > max) throw badRequest(`The file is larger than ${Math.round(max / 1024 / 1024)} MB`)
    chunks.push(chunk as Buffer)
  }
  return Buffer.concat(chunks)
}

/** Reads a JSON body. Writes must send application/json, which also keeps cross-site forms out. */
export async function readJson(req: IncomingMessage, max = MAX_BODY): Promise<unknown> {
  const type = req.headers['content-type'] ?? ''
  if (!type.toLowerCase().startsWith('application/json')) {
    throw badRequest('Send the body as application/json')
  }
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > max) throw badRequest('Body too large')
    chunks.push(chunk as Buffer)
  }
  const text = Buffer.concat(chunks).toString('utf8')
  if (!text) return {}
  try {
    return JSON.parse(text)
  } catch {
    throw badRequest('Body is not valid JSON')
  }
}

export function send(res: ServerResponse, reply: Reply): void {
  if (reply.file) {
    const stream = createReadStream(reply.file)
    stream.once('open', () => {
      res.writeHead(reply.status ?? 200, reply.headers)
      stream.pipe(res)
    })
    // Before the first byte the file is simply missing; after it, only cutting the response is left.
    stream.once('error', () => (res.headersSent ? res.destroy() : sendError(res, notFound('File missing'))))
    return
  }
  const status = reply.status ?? (reply.body === undefined ? 204 : 200)
  const headers: Record<string, string | string[]> = { 'cache-control': 'no-store', ...reply.headers }
  if (reply.body !== undefined && status !== 204) {
    headers['content-type'] = 'application/json; charset=utf-8'
    res.writeHead(status, headers)
    res.end(JSON.stringify(reply.body))
  } else {
    res.writeHead(status, headers)
    res.end()
  }
}

export function sendError(res: ServerResponse, err: unknown): void {
  if (err instanceof HttpError) {
    send(res, { status: err.status, body: { error: { code: err.code, message: err.message } } })
    return
  }
  console.error(err)
  send(res, { status: 500, body: { error: { code: 'internal', message: 'Internal error' } } })
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  if (!header) return out
  for (const part of header.split(';')) {
    const i = part.indexOf('=')
    if (i < 0) continue
    const value = part.slice(i + 1).trim()
    try {
      out[part.slice(0, i).trim()] = decodeURIComponent(value)
    } catch {
      // Another application's cookie on the same domain; none of ours is encoded like this.
    }
  }
  return out
}

export function cookie(name: string, value: string, opts: { maxAge: number; secure: boolean; path?: string }): string {
  const parts = [`${name}=${encodeURIComponent(value)}`, `Path=${opts.path ?? '/'}`, 'HttpOnly', 'SameSite=Lax', `Max-Age=${opts.maxAge}`]
  if (opts.secure) parts.push('Secure')
  return parts.join('; ')
}

// --- body validation helpers -------------------------------------------------------------------

export type Body = Record<string, unknown>

export function asObject(v: unknown): Body {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw badRequest('Body must be a JSON object')
  return v as Body
}

export function str(b: Body, k: string, opts: { min?: number; max?: number } = {}): string | undefined {
  const v = b[k]
  if (v === undefined) return undefined
  if (typeof v !== 'string') throw badRequest(`${k} must be a string`)
  const t = opts.min ? v.trim() : v
  if (opts.min !== undefined && t.length < opts.min) throw badRequest(`${k} must not be empty`)
  if (opts.max !== undefined && t.length > opts.max) throw badRequest(`${k} is longer than ${opts.max}`)
  return t
}

export function int(b: Body, k: string, opts: { min?: number } = {}): number | undefined {
  const v = b[k]
  if (v === undefined) return undefined
  if (typeof v !== 'number' || !Number.isInteger(v)) throw badRequest(`${k} must be an integer`)
  if (opts.min !== undefined && v < opts.min) throw badRequest(`${k} must be at least ${opts.min}`)
  return v
}

export function oneOf<T extends string>(b: Body, k: string, values: readonly T[]): T | undefined {
  const v = b[k]
  if (v === undefined) return undefined
  if (typeof v !== 'string' || !values.includes(v as T)) throw badRequest(`${k} must be one of ${values.join(', ')}`)
  return v as T
}

export function pathInt(v: string, name = 'id'): number {
  const n = Number(v)
  if (!Number.isInteger(n) || n <= 0 || n > 2147483647) throw notFound(`No such ${name}`)
  return n
}
