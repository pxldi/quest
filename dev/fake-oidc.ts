// A tiny OpenID provider for tests: discovery, JWKS, an authorize endpoint that approves at once,
// and a token endpoint that checks the client secret and the PKCE verifier. Not for real use.
import { createHash, randomBytes } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'

export interface FakeUser {
  sub: string
  preferred_username: string
  name: string
  email?: string
  groups: string[]
}

export interface FakeOidc {
  issuer: string
  clientId: string
  clientSecret: string
  /** The person the next authorize request logs in as. */
  user: FakeUser
  /** Authorize requests seen, for assertions (PKCE method, scope). */
  requests: URLSearchParams[]
  close(): Promise<void>
}

export async function startFakeOidc(): Promise<FakeOidc> {
  const { publicKey, privateKey } = await generateKeyPair('RS256')
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' }
  const codes = new Map<string, { challenge: string; nonce: string; redirect: string; user: FakeUser }>()
  const state: FakeOidc = {
    issuer: '',
    clientId: 'schnipsel',
    clientSecret: 'fake-secret',
    user: { sub: 'u-1', preferred_username: 'alice', name: 'Alice', email: 'alice@example.test', groups: ['schnipsel'] },
    requests: [],
    close: async () => {},
  }

  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', state.issuer)
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    if (url.pathname === '/.well-known/openid-configuration') {
      return json(200, {
        issuer: state.issuer,
        authorization_endpoint: `${state.issuer}/authorize`,
        token_endpoint: `${state.issuer}/token`,
        jwks_uri: `${state.issuer}/jwks`,
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post'],
      })
    }
    if (url.pathname === '/jwks') return json(200, { keys: [jwk] })
    if (url.pathname === '/authorize') {
      const p = url.searchParams
      state.requests.push(p)
      const code = randomBytes(16).toString('hex')
      codes.set(code, { challenge: p.get('code_challenge') ?? '', nonce: p.get('nonce') ?? '', redirect: p.get('redirect_uri') ?? '', user: { ...state.user } })
      const back = new URL(p.get('redirect_uri')!)
      back.searchParams.set('code', code)
      back.searchParams.set('state', p.get('state') ?? '')
      back.searchParams.set('iss', state.issuer)
      res.writeHead(302, { location: back.href })
      return res.end()
    }
    if (url.pathname === '/token' && req.method === 'POST') {
      let raw = ''
      for await (const chunk of req) raw += chunk
      const form = new URLSearchParams(raw)
      let id = form.get('client_id')
      let secret = form.get('client_secret')
      const basic = /^Basic (.+)$/.exec(req.headers.authorization ?? '')
      if (basic) {
        const [u, s] = Buffer.from(basic[1], 'base64').toString().split(':').map(decodeURIComponent)
        id = u
        secret = s
      }
      if (id !== state.clientId || secret !== state.clientSecret) return json(401, { error: 'invalid_client' })
      const grant = codes.get(form.get('code') ?? '')
      codes.delete(form.get('code') ?? '')
      if (!grant) return json(400, { error: 'invalid_grant' })
      const verifier = form.get('code_verifier') ?? ''
      if (createHash('sha256').update(verifier).digest('base64url') !== grant.challenge) return json(400, { error: 'invalid_grant', error_description: 'PKCE' })
      if (form.get('redirect_uri') !== grant.redirect) return json(400, { error: 'invalid_grant', error_description: 'redirect_uri' })
      const idToken = await new SignJWT({ ...grant.user, nonce: grant.nonce })
        .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
        .setIssuer(state.issuer)
        .setAudience(state.clientId)
        .setSubject(grant.user.sub)
        .setIssuedAt()
        .setExpirationTime('5m')
        .sign(privateKey)
      return json(200, { access_token: randomBytes(16).toString('hex'), token_type: 'Bearer', expires_in: 300, id_token: idToken })
    }
    json(404, { error: 'not_found' })
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  state.issuer = `http://127.0.0.1:${port}`
  state.close = () => new Promise((resolve) => server.close(() => resolve()))
  return state
}
