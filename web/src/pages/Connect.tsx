// /connect?name=&redirect_uri=&state=: a desktop client asks for a token. After the person
// confirms, a token is created and the browser goes back to the client on 127.0.0.1 or localhost.
import { Bot } from 'lucide-react'
import { useState } from 'react'
import type { CreatedToken } from '../../../shared/api.ts'
import { GhostButton, PrimaryButton } from '@/components/bits'
import { api, errorText } from '@/lib/api'
import { useT } from '@/lib/i18n'

function target(raw: string | null): URL | null {
  if (!raw) return null
  try {
    const u = new URL(raw)
    if (u.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(u.hostname)) return null
    if (u.username || u.password) return null
    return u
  } catch {
    return null
  }
}

export function Connect() {
  const t = useT()
  const q = new URLSearchParams(location.search)
  const name = (q.get('name') ?? '').trim().slice(0, 100) || 'desktop client'
  const redirect = target(q.get('redirect_uri'))
  const state = q.get('state') ?? ''
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)

  async function allow() {
    if (!redirect) return
    setBusy(true)
    try {
      const tok = await api.post<CreatedToken>('/tokens', { name })
      const back = new URL(redirect)
      back.searchParams.set('token', tok.token)
      back.searchParams.set('state', state)
      setDone(true)
      location.replace(back.toString())
    } catch (err) {
      setError(errorText(err))
      setBusy(false)
    }
  }

  return (
    <div className="grid h-full place-items-center px-6">
      <div className="w-full max-w-[400px] rounded-2xl border border-line-strong bg-surface p-6 shadow-[var(--shadow-hover)]">
        <div className="mb-4 flex items-center gap-3">
          <img src="/favicon.svg" alt="" className="size-9" />
          <span className="text-fg-3">→</span>
          <span className="grid size-9 place-items-center rounded-xl bg-agent-soft text-agent">
            <Bot size={18} />
          </span>
        </div>
        {!redirect ? (
          <p className="text-[13px] leading-[1.55] text-fg-2">{t('connect.bad')}</p>
        ) : done ? (
          <p className="text-[13px] text-fg-2">{t('connect.done')}</p>
        ) : (
          <>
            <h1 className="text-[16px] font-semibold tracking-[-0.01em] text-fg">{t('connect.title', { name })}</h1>
            <p className="mt-2 text-[13px] leading-[1.55] text-fg-2">{t('connect.body', { name })}</p>
            <p className="mt-3 truncate rounded-md bg-surface-2 px-2 py-1 font-mono text-[11.5px] text-fg-3">{redirect.origin}</p>
            {error && <p className="mt-3 text-[12px] text-danger">{error}</p>}
            <div className="mt-5 flex justify-end gap-2">
              <GhostButton onClick={() => (location.href = '/')}>{t('connect.deny')}</GhostButton>
              <PrimaryButton onClick={() => void allow()} disabled={busy}>
                {t('connect.allow')}
              </PrimaryButton>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
