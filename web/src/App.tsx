// Session, routing and the app frame (sidebar + main view).
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'
import { Toaster } from 'sonner'
import type { Me, NotificationsPage, ProjectWithBoards } from '../../shared/api.ts'
import { TooltipProvider } from '@/components/ui/tooltip'
import { BoardView } from './board/BoardView'
import { Connect } from './pages/Connect'
import { Consent, ConsentError } from './pages/Consent'
import { Login } from './pages/Login'
import { Settings } from './pages/Settings'
import { Sidebar } from './Sidebar'
import { api, ApiFailure } from './lib/api'
import { getCard, locate } from './lib/cards'
import { useT } from './lib/i18n'
import { startLive, subscribe } from './lib/live'
import { boardPath, match, navigate, useLocation, type Route } from './lib/router'
import { SearchDialog } from './Search'
import { useTheme } from './lib/theme'

interface AppState {
  me: Me
  projects: ProjectWithBoards[]
  reloadProjects: () => Promise<void>
  unread: number
  setUnread: (n: number) => void
  online: boolean
}

const Ctx = createContext<AppState | null>(null)
export const useApp = (): AppState => useContext(Ctx)!
/** For components that also render outside the signed-in shell. */
export const useAppMaybe = (): AppState | null => useContext(Ctx)

export function App() {
  const t = useT()
  const theme = useTheme()
  const { path, query } = useLocation()
  const [me, setMe] = useState<Me | null | undefined>(undefined)

  useEffect(() => {
    api
      .get<Me>('/me')
      .then(setMe)
      .catch((err) => setMe(err instanceof ApiFailure && err.status === 401 ? null : undefined))
  }, [])

  let body
  // A bad OAuth request is shown without a login: there is nothing to approve.
  if (path === '/oauth/consent' && query.get('error')) body = <ConsentError kind={query.get('error')!} />
  else if (me === undefined) body = <Splash text={t('app.loading')} />
  else if (me === null) body = <Login />
  else body = <Shell me={me} />

  return (
    <TooltipProvider delayDuration={350}>
      {path === '/login' && me ? <Redirect to={query.get('return') ?? '/'} /> : body}
      <Toaster
        theme={theme === 'system' ? 'system' : theme}
        position="bottom-right"
        toastOptions={{ className: 'font-sans text-[13px]', style: { background: 'var(--surface)', border: '1px solid var(--border-strong)', color: 'var(--text)' } }}
      />
    </TooltipProvider>
  )
}

function Redirect({ to }: { to: string }) {
  useEffect(() => {
    const safe = to.startsWith('/') && !to.startsWith('//') && !to.startsWith('/\\') ? to : '/'
    // The OAuth authorize endpoint is the server's, not a page of this app.
    if (safe.startsWith('/oauth/authorize')) location.replace(safe)
    else navigate(safe, { replace: true })
  }, [to])
  return null
}

export function Splash({ text }: { text: string }) {
  return (
    <div className="grid h-full place-items-center">
      <div className="flex flex-col items-center gap-4 text-fg-3">
        <img src="/favicon.svg" alt="" className="size-10 opacity-80" />
        <span className="text-[12px]">{text}</span>
      </div>
    </div>
  )
}

type Target = { projectKey: string; boardId: number; card: string | null }

/**
 * The board to show and the card open on it. `/SN-12` names only the card, so its board comes
 * from a board already loaded or from the API; the previous board stays up while that loads.
 */
function useBoardTarget(route: Route): Target | 'missing' | null {
  const key = route.name === 'card' ? route.key : null
  const [fetched, setFetched] = useState<{ key: string; target: Target | 'missing' } | null>(null)
  const last = useRef<Target | null>(null)

  useEffect(() => {
    if (!key || locate(key)) return
    let live = true
    getCard(key)
      .then((c) => live && setFetched({ key, target: { projectKey: c.projectKey, boardId: c.boardId, card: key } }))
      .catch((err) => live && err instanceof ApiFailure && err.status === 404 && setFetched({ key, target: 'missing' }))
    return () => {
      live = false
    }
  }, [key])

  // The old `?card=SN-12` links still work.
  const legacy = route.name === 'board' ? route.card : null
  useEffect(() => {
    if (legacy) navigate(`/${legacy}`, { replace: true })
  }, [legacy])

  let target: Target | 'missing' | null = null
  if (route.name === 'board') target = { projectKey: route.projectKey, boardId: route.boardId, card: null }
  else if (key) {
    const at = locate(key)
    if (at) target = { ...at, card: key }
    else if (fetched?.key === key) target = fetched.target
    else target = last.current
  }
  if (target && target !== 'missing') last.current = target
  return target
}

function Shell({ me }: { me: Me }) {
  const t = useT()
  const { path, query } = useLocation()
  const route = match(path, query)
  const [projects, setProjects] = useState<ProjectWithBoards[] | null>(null)
  const [unread, setUnread] = useState(0)
  const [online, setOnline] = useState(true)

  const reloadProjects = useCallback(async () => {
    setProjects(await api.get<ProjectWithBoards[]>('/projects'))
  }, [])

  useEffect(() => {
    void reloadProjects()
    void api.get<NotificationsPage>('/notifications?limit=1').then((p) => setUnread(p.unread))
    startLive()
    return subscribe({
      event: (e) => {
        if (/^(project|board|member)\./.test(e.type)) void reloadProjects()
      },
      notification: () => setUnread((n) => n + 1),
      resync: () => {
        void reloadProjects()
        void api.get<NotificationsPage>('/notifications?limit=1').then((p) => setUnread(p.unread))
      },
      status: setOnline,
    })
  }, [reloadProjects])

  // "/" opens the last board, else the first one.
  useEffect(() => {
    if (route.name !== 'home' || !projects) return
    const all = projects.flatMap((p) => p.boards.map((b) => ({ p, b })))
    const last = localStorage.getItem('lastBoard')
    const pick = all.find(({ b }) => String(b.id) === last) ?? all[0]
    if (pick) navigate(boardPath(pick.p.key, pick.b.id), { replace: true })
  }, [route.name, projects])

  const target = useBoardTarget(route)

  if (!projects) return <Splash text="" />
  const state: AppState = { me, projects, reloadProjects, unread, setUnread, online }
  // The sidebar marks the board an open card is on.
  const navRoute: Route = route.name === 'card' && target && target !== 'missing' ? { name: 'board', ...target } : route

  if (route.name === 'connect' || route.name === 'consent') {
    return <Ctx.Provider value={state}>{route.name === 'connect' ? <Connect /> : <Consent />}</Ctx.Provider>
  }

  return (
    <Ctx.Provider value={state}>
      <div className="flex h-full">
        <Sidebar route={navRoute} />
        <main className="flex min-w-0 flex-1 flex-col">
          {(route.name === 'board' || route.name === 'card') && target === 'missing' ? (
            <Empty text={t('card.missing', { key: route.name === 'card' ? route.key : '' })} />
          ) : (route.name === 'board' || route.name === 'card') && target && target !== 'missing' ? (
            <BoardView key={target.boardId} projectKey={target.projectKey} boardId={target.boardId} cardKey={target.card} />
          ) : route.name === 'card' ? (
            <Splash text="" />
          ) : route.name === 'settings' ? (
            <Settings />
          ) : (
            <Empty />
          )}
        </main>
      </div>
      <SearchDialog projectKey={navRoute.name === 'board' ? navRoute.projectKey : undefined} />
    </Ctx.Provider>
  )
}

export function Wordmark({ className = '' }: { className?: string }) {
  return (
    <>
      <img src="/wordmark-light.svg" alt="schnipsel" className={`${className} dark:hidden`} draggable={false} />
      <img src="/wordmark-dark.svg" alt="schnipsel" className={`${className} hidden dark:block`} draggable={false} />
    </>
  )
}

function Empty({ text }: { text?: string }) {
  const t = useT()
  return (
    <div className="grid flex-1 place-items-center">
      <div className="flex max-w-[320px] flex-col items-center gap-4 text-center">
        <Wordmark className="h-7" />
        <p className="text-[13px] text-fg-3">{text ?? t('board.pick')}</p>
      </div>
    </div>
  )
}
