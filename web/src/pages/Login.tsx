import { KeyRound } from 'lucide-react'
import { useEffect, useState } from 'react'
import { inputClass, PrimaryButton } from '@/components/bits'
import { useT } from '@/lib/i18n'
import { safeLocalPath } from '../../../shared/urls.ts'
import { Wordmark } from '../App'

interface Info {
  oidc: boolean
  devLogin: boolean
}

export function Login() {
  const t = useT()
  const [info, setInfo] = useState<Info | null>(null)
  const [username, setUsername] = useState('')
  const [busy, setBusy] = useState(false)
  const params = new URLSearchParams(location.search)
  const error = params.get('error')
  // Where to go after logging in: the page that sent us here.
  const back = safeLocalPath(location.pathname === '/login' ? params.get('return') : location.pathname + location.search)

  useEffect(() => {
    void fetch('/auth/info').then((r) => r.json()).then(setInfo)
  }, [])

  async function devLogin(e: React.FormEvent) {
    e.preventDefault()
    if (!username.trim()) return
    setBusy(true)
    const res = await fetch('/auth/dev-login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: username.trim() }),
    })
    if (res.ok) location.href = back.startsWith('/login') ? '/' : back
    else setBusy(false)
  }

  return (
    <div className="grid h-full place-items-center px-6">
      <div className="w-full max-w-[340px]">
        <div className="mb-8 flex flex-col items-center gap-5 text-center">
          <img src="/favicon.svg" alt="" className="size-14 drop-shadow-[0_10px_24px_rgb(233_176_44/0.18)]" draggable={false} />
          <Wordmark className="h-5" />
          <p className="text-[13px] text-fg-3">{t('login.subtitle')}</p>
        </div>
        {error && (
          <p role="alert" className="mb-4 rounded-lg border border-[color-mix(in_oklab,var(--danger)_35%,transparent)] bg-[color-mix(in_oklab,var(--danger)_8%,transparent)] px-3 py-2 text-[12.5px] text-fg-2">
            {error === 'denied' ? t('login.denied') : t('login.failed')}
          </p>
        )}
        <div className="rounded-xl border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
          {info?.oidc && (
            <a
              href={`/auth/login?return=${encodeURIComponent(back.startsWith('/login') ? '/' : back)}`}
              className="flex h-9 w-full items-center justify-center gap-2 rounded-lg bg-brand text-[13px] font-semibold text-brand-ink transition-[filter] hover:brightness-105"
            >
              <KeyRound size={15} strokeWidth={2.2} />
              {t('login.oidc')}
            </a>
          )}
          {info?.devLogin && (
            <form onSubmit={devLogin} className={info.oidc ? 'mt-4 border-t border-line pt-4' : ''}>
              <div className="mb-2 text-[11px] font-semibold tracking-[0.06em] text-fg-3 uppercase">{t('login.dev')}</div>
              <input
                autoFocus
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder={t('login.username')}
                className={inputClass}
                autoComplete="username"
              />
              <PrimaryButton type="submit" disabled={busy || !username.trim()} className="mt-2 h-8 w-full justify-center">
                {t('login.submit')}
              </PrimaryButton>
              <p className="mt-2 text-[11.5px] leading-[1.5] text-fg-3">{t('login.devHint')}</p>
            </form>
          )}
          {!info && <div className="skeleton h-9 rounded-lg" />}
        </div>
      </div>
    </div>
  )
}
