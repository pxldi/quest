// Dates in the UI's language: relative for recent things, absolute in tooltips.
import { lang, t } from './i18n.ts'

export function ago(iso: string, now = Date.now()): string {
  const s = Math.round((now - Date.parse(iso)) / 1000)
  const rel = new Intl.RelativeTimeFormat(lang(), { numeric: 'auto' })
  if (s < 45) return t('time.justNow')
  if (s < 3600) return rel.format(-Math.round(s / 60), 'minute')
  if (s < 86400) return rel.format(-Math.round(s / 3600), 'hour')
  if (s < 86400 * 30) return rel.format(-Math.round(s / 86400), 'day')
  return day(iso)
}

export function dateTime(iso: string): string {
  return new Intl.DateTimeFormat(lang(), { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso))
}

/** A YYYY-MM-DD date or a timestamp, as "8 Dec" (with the year when it is not this year). */
export function day(value: string): string {
  const d = new Date(value.length === 10 ? `${value}T12:00:00` : value)
  const sameYear = d.getFullYear() === new Date().getFullYear()
  return new Intl.DateTimeFormat(lang(), { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) }).format(d)
}

/** Days from today to a YYYY-MM-DD date: negative when it is past. */
export function daysUntil(date: string): number {
  const today = new Date()
  today.setHours(12, 0, 0, 0)
  return Math.round((new Date(`${date}T12:00:00`).getTime() - today.getTime()) / 86_400_000)
}
