// The app's side of the OAuth flow, as an MCP client or a desktop app runs it.
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'

export const pkce = () => {
  const verifier = randomBytes(32).toString('base64url')
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') }
}

export async function register(base: string, body: Record<string, unknown>): Promise<{ status: number; body: any }> {
  const res = await fetch(`${base}/oauth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  return { status: res.status, body: await res.json() }
}

export async function tokenRequest(base: string, form: Record<string, string>, headers: Record<string, string> = {}): Promise<{ status: number; body: any }> {
  const res = await fetch(`${base}/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
    body: new URLSearchParams(form),
  })
  return { status: res.status, body: await res.json() }
}

/** GET /oauth/authorize with the person's cookie; returns the Location it redirects to. */
export async function authorize(base: string, cookie: string | null, params: Record<string, string>): Promise<string> {
  const res = await fetch(`${base}/oauth/authorize?${new URLSearchParams(params)}`, { redirect: 'manual', headers: cookie ? { cookie } : {} })
  assert.equal(res.status, 302)
  return res.headers.get('location')!
}

/** The consent page's API call: approve or deny. Returns the redirect the browser follows. */
export async function decide(base: string, cookie: string, requestId: string, approve: boolean, name?: string): Promise<{ status: number; body: any }> {
  const res = await fetch(`${base}/api/v1/oauth/requests/${requestId}`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ approve, name }),
  })
  return { status: res.status, body: await res.json() }
}

export interface Connected {
  clientId: string
  access: string
  refresh: string
}

/** Registers a public client, logs in with `cookie`, approves, and exchanges the code. */
export async function connect(base: string, cookie: string, opts: { name?: string; redirect?: string; clientName?: string } = {}): Promise<Connected> {
  const redirect = opts.redirect ?? 'https://client.example.com/callback'
  const reg = await register(base, { client_name: opts.clientName ?? 'Test client', redirect_uris: [redirect], token_endpoint_auth_method: 'none' })
  assert.equal(reg.status, 201, JSON.stringify(reg.body))
  const { verifier, challenge } = pkce()
  const loc = await authorize(base, cookie, {
    response_type: 'code',
    client_id: reg.body.client_id,
    redirect_uri: redirect,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state: 'st',
  })
  const requestId = new URL(loc, base).searchParams.get('request')!
  assert.ok(requestId, loc)
  const d = await decide(base, cookie, requestId, true, opts.name)
  assert.equal(d.status, 200, JSON.stringify(d.body))
  const code = new URL(d.body.redirect).searchParams.get('code')!
  const t = await tokenRequest(base, { grant_type: 'authorization_code', code, redirect_uri: redirect, client_id: reg.body.client_id, code_verifier: verifier })
  assert.equal(t.status, 200, JSON.stringify(t.body))
  return { clientId: reg.body.client_id, access: t.body.access_token, refresh: t.body.refresh_token }
}

/** One JSON-RPC call to /mcp. */
export async function mcp(base: string, token: string | null, method: string, params?: unknown, id: number | null = 1) {
  const res = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ jsonrpc: '2.0', ...(id === null ? {} : { id }), method, params }),
  })
  const text = await res.text()
  return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : undefined }
}

/** A tool call: the text and whether it failed. */
export async function tool(base: string, token: string, name: string, args: Record<string, unknown> = {}): Promise<{ text: string; isError: boolean }> {
  const r = await mcp(base, token, 'tools/call', { name, arguments: args })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.ok(r.body.result, JSON.stringify(r.body))
  return { text: r.body.result.content[0].text, isError: r.body.result.isError === true }
}
