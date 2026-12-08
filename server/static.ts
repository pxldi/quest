import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import type { ServerResponse } from 'node:http'
import { extname, join, normalize } from 'node:path'
import { decodePath } from './http.ts'

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
}

/** Serves the built UI. Unknown paths get index.html, so client-side routes survive a reload. */
export async function serveStatic(webDir: string, pathname: string, res: ServerResponse): Promise<void> {
  const rel = normalize(decodePath(pathname)).replace(/^(\.\.[/\\])+/, '')
  let file = join(webDir, rel)
  if (!file.startsWith(webDir)) file = join(webDir, 'index.html')
  let info = await stat(file).catch(() => null)
  if (!info?.isFile()) {
    file = join(webDir, 'index.html')
    info = await stat(file).catch(() => null)
  }
  if (!info) {
    res.writeHead(404, { 'content-type': 'text/plain' })
    res.end('The web UI is not built. Run npm run build.')
    return
  }
  const hashed = file.includes(`${join(webDir, 'assets')}/`)
  res.writeHead(200, {
    'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
    'content-length': info.size,
    // Vite puts a content hash in every asset name; index.html must always be fresh.
    'cache-control': hashed ? 'public, max-age=31536000, immutable' : 'no-cache',
  })
  const stream = createReadStream(file)
  stream.once('error', () => res.destroy())
  stream.pipe(res)
}
