// Light, dark or follow the system. The choice is stored per browser.
import { useSyncExternalStore } from 'react'

export type ThemeMode = 'system' | 'light' | 'dark'

const media = matchMedia('(prefers-color-scheme: dark)')
const listeners = new Set<() => void>()

function stored(): ThemeMode {
  const v = localStorage.getItem('theme')
  return v === 'light' || v === 'dark' ? v : 'system'
}

export function applyTheme(mode: ThemeMode = stored()): void {
  const dark = mode === 'dark' || (mode === 'system' && media.matches)
  document.documentElement.classList.toggle('dark', dark)
}

export function setTheme(mode: ThemeMode): void {
  localStorage.setItem('theme', mode)
  const go = () => applyTheme(mode)
  if ('startViewTransition' in document && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    document.startViewTransition(go)
  } else go()
  listeners.forEach((l) => l())
}

media.addEventListener('change', () => applyTheme())

export function useTheme(): ThemeMode {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    stored,
  )
}
