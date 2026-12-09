// Left rail: brand, projects with their boards, notifications, settings and the person menu.
import { Bell, Check, ChevronRight, Languages, LogOut, Monitor, Moon, Plus, Search, Settings as Cog, Sun } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { Popover } from 'radix-ui'
import { useState } from 'react'
import type { Board, CreateBoardRequest, ProjectWithBoards } from '../../shared/api.ts'
import { Avatar, Tip } from '@/components/bits'
import { fieldClass, FormDialog } from '@/components/FormDialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { useApp, Wordmark } from './App'
import { Notifications } from './Notifications'
import { openSearch } from './Search'
import { api } from './lib/api'
import { browserLang, langChoice, setLang, useT, type LangChoice } from './lib/i18n'
import { boardPath, navigate, type Route } from './lib/router'
import { setTheme, useTheme, type ThemeMode } from './lib/theme'

export function Sidebar({ route }: { route: Route }) {
  const t = useT()
  const { me, projects, unread, reloadProjects } = useApp()
  const [newProject, setNewProject] = useState(false)
  const [newBoard, setNewBoard] = useState<string | null>(null)
  const [notifOpen, setNotifOpen] = useState(false)
  const activeBoard = route.name === 'board' ? route.boardId : null

  return (
    <aside className="flex w-[232px] shrink-0 flex-col border-r border-line bg-[color-mix(in_oklab,var(--surface-2)_50%,transparent)]">
      <div className="flex h-12 shrink-0 items-center gap-2.5 px-4">
        <img src="/favicon.svg" alt="" className="size-[22px]" draggable={false} />
        <Wordmark className="h-[13px]" />
        <span className="ml-auto">
          <Tip label={t('nav.search')} keys={[/Mac/.test(navigator.userAgent) ? '⌘' : 'Ctrl', 'K']}>
            <button onClick={openSearch} aria-label={t('nav.search')} className="-mr-1.5 grid size-7 place-items-center rounded-lg text-fg-3 hover:bg-surface-2 hover:text-fg">
              <Search size={15} />
            </button>
          </Tip>
        </span>
      </div>

      <nav className="flex-1 overflow-y-auto px-2 pb-3">
        <div className="flex h-8 items-center px-2 text-[11px] font-semibold tracking-[0.06em] text-fg-3 uppercase">
          {t('nav.projects')}
          <span className="ml-auto">
            <Tip label={t('nav.newProject')}>
              <button onClick={() => setNewProject(true)} aria-label={t('nav.newProject')} className="grid size-6 place-items-center rounded-md text-fg-3 hover:bg-surface-2 hover:text-fg">
                <Plus size={14} />
              </button>
            </Tip>
          </span>
        </div>
        {projects.length === 0 && <p className="px-2 py-1 text-[12px] text-fg-3">{t('nav.noProjects')}</p>}
        {projects.map((p) => (
          <ProjectItem key={p.id} project={p} activeBoard={activeBoard} onNewBoard={() => setNewBoard(p.key)} />
        ))}
      </nav>

      <div className="flex shrink-0 items-center gap-1 border-t border-line px-2 py-2">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button className="flex min-w-0 flex-1 items-center gap-2 rounded-lg px-1.5 py-1 text-left hover:bg-surface-2">
              <Avatar person={me} size={24} />
              <span className="truncate text-[12.5px] font-medium text-fg">{me.name || me.username}</span>
            </button>
          </DropdownMenuTrigger>
          <PersonMenu />
        </DropdownMenu>
        <Popover.Root open={notifOpen} onOpenChange={setNotifOpen}>
          <Tip label={t('nav.notifications')}>
            <Popover.Trigger asChild>
              <button aria-label={t('nav.notifications')} className="relative grid size-8 place-items-center rounded-lg text-fg-3 hover:bg-surface-2 hover:text-fg">
                <Bell size={15} />
                <AnimatePresence>
                  {unread > 0 && (
                    <motion.span
                      initial={{ scale: 0 }}
                      animate={{ scale: 1 }}
                      exit={{ scale: 0 }}
                      className="absolute top-0.5 right-0.5 grid h-[15px] min-w-[15px] place-items-center rounded-full bg-brand px-1 text-[9.5px] font-bold text-brand-ink tabular-nums"
                    >
                      {unread > 99 ? '99+' : unread}
                    </motion.span>
                  )}
                </AnimatePresence>
              </button>
            </Popover.Trigger>
          </Tip>
          <Popover.Portal>
            <Popover.Content side="right" align="end" sideOffset={10} className="menu-pop z-50 outline-none">
              <Notifications onNavigate={() => setNotifOpen(false)} />
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
        <Tip label={t('nav.settings')}>
          <button
            onClick={() => navigate('/settings')}
            aria-label={t('nav.settings')}
            className={['grid size-8 place-items-center rounded-lg hover:bg-surface-2 hover:text-fg', route.name === 'settings' ? 'bg-surface-2 text-fg' : 'text-fg-3'].join(' ')}
          >
            <Cog size={15} />
          </button>
        </Tip>
      </div>

      <NewProjectDialog open={newProject} onClose={() => setNewProject(false)} onCreated={reloadProjects} />
      <NewBoardDialog projectKey={newBoard} onClose={() => setNewBoard(null)} onCreated={reloadProjects} />
    </aside>
  )
}

function ProjectItem({ project, activeBoard, onNewBoard }: { project: ProjectWithBoards; activeBoard: number | null; onNewBoard: () => void }) {
  const t = useT()
  const stored = localStorage.getItem(`collapsed:${project.key}`) === '1'
  const [open, setOpen] = useState(!stored)
  const toggle = () => {
    localStorage.setItem(`collapsed:${project.key}`, open ? '1' : '0')
    setOpen(!open)
  }
  return (
    <div className="mb-1">
      <div className="group flex h-8 items-center gap-1.5 rounded-lg px-1.5 hover:bg-surface-2">
        <button onClick={toggle} className="flex min-w-0 flex-1 items-center gap-1.5 text-left">
          <motion.span animate={{ rotate: open ? 90 : 0 }} transition={{ duration: 0.15 }} className="inline-flex text-fg-3">
            <ChevronRight size={13} />
          </motion.span>
          <span className="rounded-[5px] bg-brand-soft px-1.5 font-mono text-[10.5px] leading-[17px] font-semibold text-brand-text">{project.key}</span>
          <span className="truncate text-[13px] font-medium text-fg">{project.name}</span>
        </button>
        <Tip label={t('nav.newBoard')}>
          <button onClick={onNewBoard} aria-label={t('nav.newBoard')} className="grid size-6 place-items-center rounded-md text-fg-3 opacity-0 group-hover:opacity-100 hover:bg-surface-hover hover:text-fg focus-visible:opacity-100">
            <Plus size={13} />
          </button>
        </Tip>
      </div>
      <AnimatePresence initial={false}>
        {open && (
          <motion.ul initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden">
            {project.boards.map((b: Board) => {
              const active = b.id === activeBoard
              return (
                <li key={b.id}>
                  <a
                    href={boardPath(project.key, b.id)}
                    onClick={(e) => {
                      if (e.metaKey || e.ctrlKey) return
                      e.preventDefault()
                      navigate(boardPath(project.key, b.id))
                    }}
                    aria-current={active ? 'page' : undefined}
                    className={[
                      'relative ml-[22px] flex h-7 items-center rounded-md px-2 text-[12.5px] transition-colors',
                      active ? 'bg-surface font-medium text-fg shadow-[var(--shadow-card)]' : 'text-fg-2 hover:bg-surface-2 hover:text-fg',
                    ].join(' ')}
                  >
                    {active && <span className="absolute top-1.5 bottom-1.5 -left-[9px] w-[2px] rounded-full bg-brand" />}
                    <span className="truncate">{b.name}</span>
                  </a>
                </li>
              )
            })}
          </motion.ul>
        )}
      </AnimatePresence>
    </div>
  )
}

function PersonMenu() {
  const t = useT()
  const { me } = useApp()
  const theme = useTheme()
  const lang = langChoice()
  const themes: [ThemeMode, typeof Sun][] = [
    ['system', Monitor],
    ['light', Sun],
    ['dark', Moon],
  ]
  const langs: LangChoice[] = ['auto', 'en', 'de']
  return (
    <DropdownMenuContent side="top" align="start" className="w-56">
      <DropdownMenuLabel className="text-[11.5px] font-normal text-fg-3">
        {t('settings.profile')} <span className="font-medium text-fg-2">{me.username}</span>
      </DropdownMenuLabel>
      <DropdownMenuSeparator />
      <DropdownMenuSub>
        <DropdownMenuSubTrigger>
          <Sun /> {t('nav.theme')}
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent>
          {themes.map(([mode, Icon]) => (
            <DropdownMenuItem key={mode} onSelect={() => setTheme(mode)}>
              <Icon /> {t(`theme.${mode}`)}
              {theme === mode && <Check className="ml-auto" />}
            </DropdownMenuItem>
          ))}
        </DropdownMenuSubContent>
      </DropdownMenuSub>
      <DropdownMenuSub>
        <DropdownMenuSubTrigger>
          <Languages /> {t('settings.language')}
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent>
          {langs.map((l) => (
            <DropdownMenuItem key={l} onSelect={() => setLang(l)}>
              {l === 'auto' ? t('lang.auto', { lang: t(`lang.${browserLang()}`) }) : t(`lang.${l}`)}
              {lang === l && <Check className="ml-auto" />}
            </DropdownMenuItem>
          ))}
        </DropdownMenuSubContent>
      </DropdownMenuSub>
      <DropdownMenuItem onSelect={() => navigate('/settings')}>
        <Cog /> {t('nav.settings')}
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem
        onSelect={async () => {
          await fetch('/auth/logout', { method: 'POST' })
          location.href = '/'
        }}
      >
        <LogOut /> {t('nav.logout')}
      </DropdownMenuItem>
    </DropdownMenuContent>
  )
}

function NewProjectDialog({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: () => Promise<void> }) {
  const t = useT()
  const [key, setKey] = useState('')
  const [name, setName] = useState('')
  return (
    <FormDialog
      open={open}
      title={t('nav.newProject')}
      submit={t('project.create')}
      onClose={() => {
        onClose()
        setKey('')
        setName('')
      }}
      onSubmit={async () => {
        const k = key.trim().toUpperCase()
        await api.post('/projects', { key: k, name: name.trim() })
        const board = await api.post<{ board: Board }>(`/projects/${k}/boards`, { name: 'Board' } satisfies CreateBoardRequest)
        await onCreated()
        navigate(boardPath(k, board.board.id))
      }}
    >
      <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder={t('project.name')} className={fieldClass} />
      <input
        value={key}
        onChange={(e) => setKey(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10))}
        placeholder={t('project.key')}
        className={`${fieldClass} font-mono`}
      />
      <p className="text-[11.5px] text-fg-3">{t('project.keyHint')}</p>
    </FormDialog>
  )
}

function NewBoardDialog({ projectKey, onClose, onCreated }: { projectKey: string | null; onClose: () => void; onCreated: () => Promise<void> }) {
  const t = useT()
  const [name, setName] = useState('')
  return (
    <FormDialog
      open={!!projectKey}
      title={t('nav.newBoard')}
      submit={t('board.create')}
      onClose={() => {
        onClose()
        setName('')
      }}
      onSubmit={async () => {
        const res = await api.post<{ board: Board }>(`/projects/${projectKey}/boards`, { name: name.trim() } satisfies CreateBoardRequest)
        await onCreated()
        navigate(boardPath(projectKey!, res.board.id))
      }}
    >
      <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder={t('board.name')} className={fieldClass} />
    </FormDialog>
  )
}
