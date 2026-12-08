// URL checks the server and the web UI must agree on.

const BASE = 'http://site.invalid'

/**
 * A path on this site, or `/`. The value is parsed the way a browser parses it, because a browser
 * drops tabs and newlines and reads a backslash as a slash: `/\t/host`, `/\host` and `/.//host`
 * all look like paths and all lead to another host.
 */
export function safeLocalPath(p: string | null | undefined): string {
  if (!p || !p.startsWith('/')) return '/'
  let u: URL
  try {
    u = new URL(p, BASE)
  } catch {
    return '/'
  }
  if (u.origin !== BASE) return '/'
  const out = u.pathname + u.search + u.hash
  return out.startsWith('//') ? '/' : out
}

const OWN_IMAGE = /^\/api\/v1\/attachments\/\d+\/content$/

/**
 * Whether markdown may show this image: only an attachment this site serves. An image on another
 * host is fetched by every reader's browser, so its URL can carry data out and tells that host who
 * read the card.
 */
export function isOwnImage(src: string | null | undefined): boolean {
  return !!src && OWN_IMAGE.test(src)
}

/** A link target people can open: http or https, nothing a browser would run. */
export function isHttpUrl(url: string | null | undefined): boolean {
  return !!url && /^https?:\/\//i.test(url)
}

/** Ids of the attachments that markdown shows inline, as `![…](/api/v1/attachments/14/content)`. */
export function embeddedAttachmentIds(text: string | null | undefined): Set<number> {
  const ids = new Set<number>()
  for (const m of (text ?? '').matchAll(/\/api\/v1\/attachments\/(\d+)\/content\b/g)) ids.add(Number(m[1]))
  return ids
}
