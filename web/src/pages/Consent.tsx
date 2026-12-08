// /oauth/consent?request=<id>: an app (an MCP client, a desktop app) asks to act as the person.
// The server has checked the app and its redirect URI; approving sends the browser back to the
// app with a one-time code.
import { Bot } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { AuthorizationRequest, AuthorizationResult } from '../../../shared/api.ts'
import { GhostButton, inputClass, PrimaryButton } from '@/components/bits'
import { api, errorText } from '@/lib/api'
import { useT } from '@/lib/i18n'

function Frame({ children }: { children: React.ReactNode }) {
  return (
    <div className="grid h-full place-items-center px-6">
      <div className="w-full max-w-[420px] rounded-2xl border border-line-strong bg-surface p-6 shadow-[var(--shadow-hover)]">
        <div className="mb-4 flex items-center gap-3">
          <img src="/favicon.svg" alt="" className="size-9" />
          <span className="text-fg-3">→</span>
          <span className="grid size-9 place-items-center rounded-xl bg-agent-soft text-agent">
            <Bot size={18} />
          </span>
        </div>
        {children}
      </div>
    </div>
  )
}

/** The server refused the request before any login: unknown app or redirect URI. */
export function ConsentError({ kind }: { kind: string }) {
  const t = useT()
  return (
    <Frame>
      <p className="text-[13px] leading-[1.55] text-fg-2">{kind === 'redirect' ? t('consent.badRedirect') : t('consent.badClient')}</p>
    </Frame>
  )
}

export function Consent() {
  const t = useT()
  const id = new URLSearchParams(location.search).get('request') ?? ''
  const [req, setReq] = useState<AuthorizationRequest | null>(null)
  const [name, setName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)

  useEffect(() => {
    api
      .get<AuthorizationRequest>(`/oauth/requests/${encodeURIComponent(id)}`)
      .then((r) => {
        setReq(r)
        setName(r.suggestedName)
      })
      .catch((err) => setError(errorText(err)))
  }, [id])

  async function decide(approve: boolean) {
    setBusy(true)
    try {
      const r = await api.post<AuthorizationResult>(`/oauth/requests/${encodeURIComponent(id)}`, { approve, name: name.trim() || undefined })
      setDone(true)
      location.replace(r.redirect)
    } catch (err) {
      setError(errorText(err))
      setBusy(false)
    }
  }

  if (done) {
    return (
      <Frame>
        <p className="text-[13px] text-fg-2">{t('consent.done')}</p>
      </Frame>
    )
  }
  if (!req) {
    return <Frame>{error ? <p className="text-[13px] leading-[1.55] text-fg-2">{error}</p> : <p className="text-[13px] text-fg-3">{t('app.loading')}</p>}</Frame>
  }
  const target = new URL(req.redirectUri)
  return (
    <Frame>
      <h1 className="text-[16px] font-semibold tracking-[-0.01em] text-fg">{t('consent.title', { name: req.displayName })}</h1>
      <p className="mt-2 text-[13px] leading-[1.55] text-fg-2">{t('consent.body', { name: req.displayName })}</p>
      <p className="mt-3 truncate rounded-md bg-surface-2 px-2 py-1 font-mono text-[11.5px] text-fg-3" title={req.redirectUri}>
        {target.origin}
      </p>
      {/* The registered name is the app's own claim, so it never stands in the question above. */}
      <p className="mt-2 text-[12px] leading-[1.5] text-fg-3">
        {req.loopback ? t('consent.loopback') : t('consent.selfNamed', { name: req.clientName, host: req.displayName })}
      </p>
      <label className="mt-4 block">
        <span className="text-[12px] font-medium text-fg-2">{t('consent.name')}</span>
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} className={`${inputClass} mt-1`} />
        <span className="mt-1 block text-[11.5px] text-fg-3">{t('consent.nameHint')}</span>
      </label>
      {error && <p className="mt-3 text-[12px] text-danger">{error}</p>}
      <div className="mt-5 flex justify-end gap-2">
        <GhostButton onClick={() => void decide(false)} disabled={busy}>
          {t('consent.deny')}
        </GhostButton>
        <PrimaryButton onClick={() => void decide(true)} disabled={busy}>
          {t('consent.allow')}
        </PrimaryButton>
      </div>
    </Frame>
  )
}
