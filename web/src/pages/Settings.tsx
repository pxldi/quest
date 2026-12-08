// Appearance, language, how cards open, personal tokens and apps connected through OAuth.
import { Blend, Bot, Check, ChevronsRightLeft, Copy, Eye, KeyRound, Monitor, Moon, PanelRight, Plug, SquareSquare, Sun } from 'lucide-react'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import type { ApiToken, Connection, CreatedToken } from '../../../shared/api.ts'
import { Avatar, GhostButton, inputClass, PrimaryButton } from '@/components/bits'
import { useConfirm } from '@/components/FormDialog'
import { useApp } from '../App'
import { api, errorText } from '@/lib/api'
import { setCardOpen, useCardOpen, type CardOpen } from '@/lib/cardOpen'
import { setFinished, useFinished, type Finished } from '@/lib/finished'
import { browserLang, langChoice, setLang, useT, type LangChoice } from '@/lib/i18n'
import { setTheme, useTheme, type ThemeMode } from '@/lib/theme'
import { ago, dateTime } from '@/lib/time'

export function Settings() {
  const t = useT()
  const { me } = useApp()
  const theme = useTheme()
  const lang = langChoice()
  const cardOpen = useCardOpen()
  const finished = useFinished()
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-12 shrink-0 items-center border-b border-line px-6">
        <h1 className="text-[13px] font-semibold text-fg">{t('settings.title')}</h1>
      </div>
      <div className="flex-1 overflow-y-auto px-6 py-8">
        <div className="mx-auto max-w-[640px] space-y-10">
          <div className="flex items-center gap-3">
            <Avatar person={me} size={40} />
            <div>
              <div className="text-[14px] font-semibold text-fg">{me.name || me.username}</div>
              <div className="text-[12px] text-fg-3">
                {me.username}
                {me.email ? ` · ${me.email}` : ''}
              </div>
            </div>
          </div>

          <Group title={t('settings.appearance')}>
            <Segmented<ThemeMode>
              value={theme}
              onChange={setTheme}
              options={[
                ['system', t('theme.system'), <Monitor key="s" size={14} />],
                ['light', t('theme.light'), <Sun key="l" size={14} />],
                ['dark', t('theme.dark'), <Moon key="d" size={14} />],
              ]}
            />
          </Group>

          <Group title={t('settings.language')}>
            <Segmented<LangChoice>
              value={lang}
              onChange={setLang}
              options={[
                ['auto', t('lang.auto', { lang: t(`lang.${browserLang()}`) })],
                ['en', t('lang.en')],
                ['de', t('lang.de')],
              ]}
            />
          </Group>

          <Group title={t('settings.cardOpen')}>
            <Segmented<CardOpen>
              value={cardOpen}
              onChange={setCardOpen}
              options={[
                ['modal', t('settings.cardOpen.modal'), <SquareSquare key="m" size={14} />],
                ['panel', t('settings.cardOpen.panel'), <PanelRight key="p" size={14} />],
              ]}
            />
          </Group>
          <Group title={t('settings.finished')}>
            <Segmented<Finished>
              value={finished}
              onChange={setFinished}
              options={[
                ['show', t('settings.finished.show'), <Eye key="s" size={14} />],
                ['fade', t('settings.finished.fade'), <Blend key="f" size={14} />],
                ['collapse', t('settings.finished.collapse'), <ChevronsRightLeft key="c" size={14} />],
              ]}
            />
          </Group>

          <Tokens />

          <Connections />
        </div>
      </div>
    </div>
  )
}

function Group({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section>
      <h2 className="text-[13px] font-semibold text-fg">{title}</h2>
      {hint && <p className="mt-1 max-w-[60ch] text-[12.5px] leading-[1.55] text-fg-3">{hint}</p>}
      <div className="mt-3">{children}</div>
    </section>
  )
}

function Segmented<T extends string>({ value, onChange, options }: { value: T; onChange: (v: T) => void; options: [T, string, React.ReactNode?][] }) {
  return (
    <div role="radiogroup" className="inline-flex rounded-lg border border-line bg-surface-2/60 p-0.5">
      {options.map(([v, label, icon]) => (
        <button
          key={v}
          role="radio"
          aria-checked={value === v}
          onClick={() => onChange(v)}
          className={[
            'flex h-7 items-center gap-1.5 rounded-md px-3 text-[12.5px] font-medium transition-colors',
            value === v ? 'bg-surface text-fg shadow-[var(--shadow-card)]' : 'text-fg-3 hover:text-fg',
          ].join(' ')}
        >
          {icon}
          {label}
        </button>
      ))}
    </div>
  )
}

function Tokens() {
  const t = useT()
  const [tokens, setTokens] = useState<ApiToken[] | null>(null)
  const [name, setName] = useState('')
  const [created, setCreated] = useState<CreatedToken | null>(null)
  const [copied, setCopied] = useState(false)
  const [confirmNode, confirm] = useConfirm()
  const load = () => api.get<ApiToken[]>('/tokens').then(setTokens)
  useEffect(() => void load(), [])

  return (
    <Group title={t('settings.tokens')} hint={t('settings.tokensHint')}>
      <form
        className="flex gap-2"
        onSubmit={async (e) => {
          e.preventDefault()
          if (!name.trim()) return
          try {
            setCreated(await api.post<CreatedToken>('/tokens', { name: name.trim() }))
            setCopied(false)
            setName('')
            void load()
          } catch (err) {
            toast.error(errorText(err))
          }
        }}
      >
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder={t('settings.tokenName')} className={inputClass} />
        <PrimaryButton type="submit" disabled={!name.trim()} className="h-8 shrink-0">
          <KeyRound size={13} /> {t('settings.createToken')}
        </PrimaryButton>
      </form>

      {created && (
        <div className="mt-3 rounded-xl border border-[color-mix(in_oklab,var(--accent)_35%,transparent)] bg-brand-soft px-4 py-3">
          <div className="text-[12px] font-medium text-fg-2">{t('settings.tokenCreated')}</div>
          <div className="mt-2 flex items-center gap-2">
            <code className="min-w-0 flex-1 truncate rounded-md border border-line bg-surface px-2 py-1.5 font-mono text-[12px] text-fg select-all">{created.token}</code>
            <GhostButton
              onClick={() => {
                void navigator.clipboard.writeText(created.token)
                setCopied(true)
              }}
            >
              {copied ? <Check size={13} /> : <Copy size={13} />}
              {copied ? t('settings.copied') : t('settings.copy')}
            </GhostButton>
          </div>
        </div>
      )}

      <ul className="mt-4 overflow-hidden rounded-xl border border-line">
        {tokens?.length === 0 && <li className="px-4 py-3 text-[12.5px] text-fg-3">{t('settings.noTokens')}</li>}
        {tokens?.map((tok) => (
          <li key={tok.id} className="flex items-center gap-3 border-b border-line px-4 py-2.5 last:border-b-0">
            <span className="grid size-7 shrink-0 place-items-center rounded-full bg-agent-soft text-agent">
              <Bot size={14} />
            </span>
            <div className="min-w-0 flex-1">
              <div className="truncate text-[13px] font-medium text-fg">{tok.name}</div>
              <div className="text-[11.5px] text-fg-3">
                <span className="font-mono">{tok.prefix}…</span> · <span title={dateTime(tok.createdAt)}>{ago(tok.createdAt)}</span> ·{' '}
                {tok.lastUsedAt ? t('settings.lastUsed', { when: ago(tok.lastUsedAt) }) : t('settings.neverUsed')}
              </div>
            </div>
            <GhostButton
              danger
              onClick={async () => {
                if (!(await confirm({ title: t('settings.revoke'), body: t('settings.confirmRevoke', { name: tok.name }), action: t('settings.revoke') }))) return
                await api.del(`/tokens/${tok.id}`).catch((err) => toast.error(errorText(err)))
                void load()
              }}
            >
              {t('settings.revoke')}
            </GhostButton>
          </li>
        ))}
      </ul>
      {confirmNode}
    </Group>
  )
}

function Connections() {
  const t = useT()
  const [list, setList] = useState<Connection[] | null>(null)
  const [confirmNode, confirm] = useConfirm()
  const load = () => api.get<Connection[]>('/connections').then(setList)
  useEffect(() => void load(), [])

  return (
    <Group title={t('settings.connections')} hint={t('settings.connectionsHint')}>
      <ul className="overflow-hidden rounded-xl border border-line">
        {list?.length === 0 && <li className="px-4 py-3 text-[12.5px] text-fg-3">{t('settings.noConnections')}</li>}
        {list?.map((c) => (
          <li key={c.id} className="flex items-center gap-3 border-b border-line px-4 py-2.5 last:border-b-0">
            <span className="grid size-7 shrink-0 place-items-center rounded-full bg-agent-soft text-agent">
              <Plug size={14} />
            </span>
            <div className="min-w-0 flex-1">
              <div className="truncate text-[13px] font-medium text-fg">{c.name}</div>
              <div className="truncate text-[11.5px] text-fg-3">
                <span className="font-mono">{c.redirectHost}</span> · <span title={dateTime(c.createdAt)}>{ago(c.createdAt)}</span> ·{' '}
                {c.lastUsedAt ? t('settings.lastUsed', { when: ago(c.lastUsedAt) }) : t('settings.neverUsed')}
              </div>
            </div>
            <GhostButton
              danger
              onClick={async () => {
                if (!(await confirm({ title: t('settings.disconnect'), body: t('settings.confirmDisconnect', { name: c.name }), action: t('settings.disconnect') }))) return
                await api.del(`/connections/${c.id}`).catch((err) => toast.error(errorText(err)))
                void load()
              }}
            >
              {t('settings.disconnect')}
            </GhostButton>
          </li>
        ))}
      </ul>
      {confirmNode}
    </Group>
  )
}
