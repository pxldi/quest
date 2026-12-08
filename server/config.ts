import { resolve } from 'node:path'

// Everything the server reads from the environment, in one place.

export interface Config {
  port: number
  /** The external URL without a trailing slash. The OIDC redirect URI and cookie flags come from it. */
  publicUrl: string
  /**
   * A second external URL that serves the MCP endpoint, OAuth metadata and token endpoints, e.g. a
   * host name open to an MCP client's servers. Equals publicUrl when unset.
   */
  mcpUrl: string
  databaseUrl: string | undefined
  dev: boolean
  oidc: {
    issuer: string
    clientId: string
    clientSecret: string
    /** Empty: anyone the identity provider lets through may log in. */
    allowedGroup: string
  } | null
  /** Where the built web UI lives. */
  webDir: string
  /** Writable directory for attachments (a volume in production). */
  dataDir: string
  /** How often an open /live socket is pinged and its credential checked again. */
  liveCheckMs: number
  /** Cursor messages one /live socket may send: a bucket of `burst` that refills at `perSecond`. */
  cursorRate: { perSecond: number; burst: number }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const port = Number(env.PORT ?? 3000)
  const publicUrl = (env.PUBLIC_URL ?? `http://localhost:${port}`).replace(/\/+$/, '')
  const issuer = env.OIDC_ISSUER?.trim()
  const oidc = issuer
    ? {
        issuer,
        clientId: required(env, 'OIDC_CLIENT_ID'),
        clientSecret: required(env, 'OIDC_CLIENT_SECRET'),
        allowedGroup: env.OIDC_ALLOWED_GROUP?.trim() ?? '',
      }
    : null
  const mcpUrl = (env.MCP_PUBLIC_URL?.trim() || publicUrl).replace(/\/+$/, '')
  return {
    port,
    publicUrl,
    mcpUrl,
    databaseUrl: env.DATABASE_URL,
    dev: env.NODE_ENV === 'development',
    oidc,
    webDir: env.WEB_DIR ?? new URL('../dist/web', import.meta.url).pathname,
    dataDir: resolve(env.DATA_DIR ?? 'data'),
    liveCheckMs: 30_000,
    cursorRate: { perSecond: 30, burst: 40 },
  }
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const v = env[name]?.trim()
  if (!v) throw new Error(`${name} is required when OIDC_ISSUER is set`)
  return v
}

/**
 * Whether a browser request's Origin may use the session cookie. A missing Origin is a same-origin
 * GET or a non-browser client. In development any localhost origin is fine (the Vite dev server).
 */
export function originAllowed(config: Config, origin: string | undefined): boolean {
  if (!origin) return true
  if (origin === new URL(config.publicUrl).origin) return true
  if (config.dev) {
    try {
      return ['localhost', '127.0.0.1'].includes(new URL(origin).hostname)
    } catch {
      return false
    }
  }
  return false
}

/**
 * Headers every response carries. The policy lets a page load scripts, styles and fonts from this
 * site only, so markup that slipped past the markdown renderer could not run or fetch anything.
 * Styles allow inline because the UI libraries write <style> elements at run time. Images allow
 * https for avatars from the identity provider; markdown itself shows only attachments.
 * A response that sets its own policy (attachment bytes) replaces this one.
 */
export function securityHeaders(config: Config): Record<string, string> {
  const site = new URL(config.publicUrl)
  // Safari matches a WebSocket against 'self' only since 15.4; naming the origin covers the rest.
  const ws = `${site.protocol === 'https:' ? 'wss' : 'ws'}://${site.host}`
  const policy = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    `connect-src 'self' ${ws}`,
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ')
  const headers: Record<string, string> = {
    'content-security-policy': policy,
    'x-frame-options': 'DENY',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'same-origin',
  }
  if (site.protocol === 'https:') headers['strict-transport-security'] = 'max-age=31536000'
  return headers
}

/**
 * The configured external URL whose host the request was sent to, or publicUrl. Only the two
 * configured URLs can come out, so a forged Host header cannot put another host into metadata.
 */
export function baseUrlFor(config: Config, host: string | undefined): string {
  for (const u of [config.mcpUrl, config.publicUrl]) {
    if (host && new URL(u).host === host.toLowerCase()) return u
  }
  return config.publicUrl
}
