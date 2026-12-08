// Thin fetch wrapper for /api/v1. Throws ApiFailure on non-2xx with the server's error shape.
import type { ApiError, Attachment } from '../../../shared/api.ts'

export class ApiFailure extends Error {
  status: number
  code: string
  constructor(status: number, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api/v1${path}`, {
    method,
    headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  })
  return parse<T>(res)
}

async function parse<T>(res: Response): Promise<T> {
  const text = await res.text()
  const data = text ? JSON.parse(text) : undefined
  if (!res.ok) {
    const e = (data as ApiError | undefined)?.error
    throw new ApiFailure(res.status, e?.code ?? 'internal', e?.message ?? res.statusText)
  }
  return data as T
}

export const api = {
  get: <T>(path: string) => request<T>('GET', path),
  post: <T>(path: string, body: unknown = {}) => request<T>('POST', path, body),
  patch: <T>(path: string, body: unknown) => request<T>('PATCH', path, body),
  put: <T>(path: string) => request<T>('PUT', path),
  del: <T = void>(path: string) => request<T>('DELETE', path),
  upload: async (cardKey: string, file: File): Promise<Attachment> => {
    const res = await fetch(`/api/v1/cards/${cardKey}/attachments?name=${encodeURIComponent(file.name || 'pasted.png')}`, {
      method: 'POST',
      headers: { 'content-type': file.type || 'application/octet-stream' },
      body: file,
      credentials: 'same-origin',
    })
    return parse<Attachment>(res)
  },
}

export function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}
