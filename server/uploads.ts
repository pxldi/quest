// Upload links. The MCP tool `attach` hands an agent a short-lived, single-use URL bound to one card
// and to the connection that asked; the agent's shell sends the files there with curl. The bytes
// never pass through the model, and the agent needs no personal token.
import type { IncomingMessage } from 'node:http'
import type { Attachment } from '../shared/api.ts'
import { random, sha256, type Auth, type UserRow } from './auth.ts'
import { MAX_UPLOAD } from './files.ts'
import { badRequest, conflict, forbidden, HttpError, notFound, readRaw, type Reply } from './http.ts'
import { cardByKey, type Q } from './repo.ts'
import { addAttachments, type Ctx, type Deps, type Upload } from './routes.ts'

export const UPLOAD_PREFIX = '/uploads/'
export const LINK_MINUTES = 10
export const MAX_FILES = 20
/** Room for the multipart boundaries and part headers around the files themselves. */
const FRAMING = 64 * 1024

export interface UploadLink {
  url: string
  expiresAt: string
  maxBytes: number
  maxFiles: number
}

/** A link for the caller to upload files to the card, if the caller may see the card. */
export async function createUploadLink(ctx: Ctx, cardRef: string): Promise<UploadLink> {
  const { db, auth, config } = ctx
  const card = await cardByKey(db, auth.user.id, cardRef)
  const key = `${card.project_key}-${card.number}`
  // The link lives only as long as the credential that asked for it: a grant cascades, and a
  // revoked personal token is checked when the link is used.
  let grantId: number | null = null
  let tokenId: number | null = null
  if (auth.credential?.type === 'access') {
    grantId = (await db.query<{ id: number }>('select id from oauth_grants where access_hash = $1', [auth.credential.hash])).rows[0]?.id ?? null
  } else if (auth.credential?.type === 'token') {
    tokenId = auth.credential.id
  }
  if (grantId === null && tokenId === null) throw forbidden('Upload links are for OAuth connections and personal tokens')
  const secret = `snu_${random(32)}`
  await db.query('delete from upload_links where expires_at < now()')
  const { rows } = await db.query<{ expires_at: Date }>(
    `insert into upload_links (hash, card_id, user_id, via, grant_id, token_id, max_bytes, expires_at)
     values ($1, $2, $3, $4, $5, $6, $7, now() + interval '${LINK_MINUTES} minutes') returning expires_at`,
    [sha256(secret), card.id, auth.user.id, auth.via, grantId, tokenId, MAX_UPLOAD],
  )
  return {
    url: `${config.publicUrl}${UPLOAD_PREFIX}${key}/${secret}`,
    expiresAt: rows[0].expires_at.toISOString(),
    maxBytes: MAX_UPLOAD,
    maxFiles: MAX_FILES,
  }
}

interface LinkRow extends UserRow {
  link_via: string | null
  card_key: string
  max_bytes: number
  used: boolean
  expired: boolean
}

const AGAIN = 'Call the attach tool again for a new link.'

/**
 * POST /uploads/<card key>/<secret>: multipart form fields (`curl -F file=@a.png -F file=@b.png`),
 * or one raw body with `?name=`, the way POST /api/v1/cards/:key/attachments takes it. The files
 * are stored exactly as that route stores them, as the person who asked for the link and under
 * the connection's name.
 */
export async function handleUpload(deps: Deps, req: IncomingMessage, url: URL): Promise<Reply> {
  const m = /^\/uploads\/([^/]+)\/([^/]+)$/.exec(url.pathname)
  if (!m) throw notFound()
  if (req.method !== 'POST') return { status: 405, headers: { allow: 'POST' }, body: { error: { code: 'bad_request', message: 'Use POST' } } }
  const hash = sha256(m[2])
  // The link is checked before the body is read, so nobody without one can make the server buffer 25 MB.
  const { rows } = await deps.db.query<LinkRow>(
    `select u.*, l.via as link_via, l.max_bytes, p.key || '-' || c.number as card_key,
            l.used_at is not null as used, l.expires_at <= now() as expired
       from upload_links l
       join users u on u.id = l.user_id
       join cards c on c.id = l.card_id
       join projects p on p.id = c.project_id
      where l.hash = $1
        and (l.token_id is null or exists (select 1 from api_tokens t where t.id = l.token_id and t.revoked_at is null))`,
    [hash],
  )
  const link = rows[0]
  if (!link || link.card_key !== m[1].toUpperCase()) throw notFound('No such upload link')
  if (link.used) throw conflict(`This upload link was used already. ${AGAIN}`)
  if (link.expired) throw forbidden(`This upload link expired. ${AGAIN}`)

  const files = await readFiles(req, url, link.max_bytes)
  const auth: Auth = { user: link, via: link.link_via, kind: 'token' }
  const attachments = await addAttachments(deps, auth, link.card_key, files, async (tx: Q) => {
    // Two uploads racing on one link: only the first to commit gets it.
    const claimed = await tx.query('update upload_links set used_at = now() where hash = $1 and used_at is null and expires_at > now()', [hash])
    if (!claimed.rowCount) throw conflict(`This upload link was used already or expired. ${AGAIN}`)
  })
  return { status: 201, body: { attachments, markdown: attachments.map(markdownFor).join('\n') } }
}

async function readFiles(req: IncomingMessage, url: URL, maxBytes: number): Promise<Upload[]> {
  const contentType = String(req.headers['content-type'] ?? '')
  const tooBig = () => badRequest(`The files are larger than ${formatBytes(maxBytes)} in all`)
  let raw: Buffer
  try {
    raw = await readRaw(req, maxBytes + FRAMING)
  } catch (err) {
    if (err instanceof HttpError) throw tooBig()
    throw err
  }
  if (!/^multipart\/form-data\s*;/i.test(contentType)) {
    if (raw.length > maxBytes) throw tooBig()
    return [{ name: url.searchParams.get('name'), type: contentType, bytes: raw }]
  }
  const boundary = /;\s*boundary=(?:"([^"]{1,70})"|([^;\s"]{1,70}))/i.exec(contentType)
  if (!boundary) throw badRequest('The multipart body has no boundary')
  const files = multipartFiles(raw, boundary[1] ?? boundary[2])
  if (!files.length) throw badRequest('No file in the form. Send each file as its own field: curl -F file=@a.png -F file=@b.png <url>')
  if (files.length > MAX_FILES) throw badRequest(`At most ${MAX_FILES} files per link`)
  if (files.reduce((n, f) => n + f.bytes.length, 0) > maxBytes) throw tooBig()
  return files
}

/**
 * The file parts of a multipart/form-data body, as views into it. Response.formData() parses the
 * same, but holds several copies of the body at once: about 160 MB for one 25 MB upload.
 */
export function multipartFiles(body: Buffer, boundary: string): Upload[] {
  const invalid = () => badRequest('The body is not valid multipart/form-data')
  const delimiter = Buffer.from(`\r\n--${boundary}`)
  // The first boundary has no line break before it.
  let pos = body.indexOf(delimiter.subarray(2))
  if (pos < 0) throw invalid()
  pos += delimiter.length - 2
  const files: Upload[] = []
  for (;;) {
    if (body[pos] === 0x2d && body[pos + 1] === 0x2d) return files
    if (body[pos] !== 0x0d || body[pos + 1] !== 0x0a) throw invalid()
    const headEnd = body.indexOf('\r\n\r\n', pos + 2)
    if (headEnd < 0) throw invalid()
    const end = body.indexOf(delimiter, headEnd + 4)
    if (end < 0) throw invalid()
    const head = body.toString('utf8', pos + 2, headEnd)
    const disposition = /^content-disposition:(.*)$/im.exec(head)?.[1] ?? ''
    const filename = /;\s*filename="((?:[^"\\]|\\.)*)"/i.exec(disposition)?.[1]
    // Fields without a file name are form values, not files.
    if (filename !== undefined) {
      files.push({ name: fileName(filename), type: /^content-type:(.*)$/im.exec(head)?.[1].trim(), bytes: body.subarray(headEnd + 4, end) })
    }
    pos = end + delimiter.length
  }
}

/**
 * A file name as browsers and curl 7.81+ write it (`"` as %22, line breaks as %0D and %0A), or as
 * older curl did (a backslash before `"`). Any other `%` or backslash is part of the name.
 */
function fileName(quoted: string): string {
  return quoted
    .replace(/%22/gi, '"')
    .replace(/%0d|%0a/gi, ' ')
    .replace(/\\"/g, '"')
}

/** Markdown that shows the attachment: an image inline, any other file as a link. */
export function markdownFor(a: Attachment): string {
  const label = a.name.replace(/[[\]\\]/g, '')
  return `${a.image ? '!' : ''}[${label}](${a.url})`
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`
  return `${Math.round((n / 1024 / 1024) * 10) / 10} MB`
}
