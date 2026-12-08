// One line of text for an event, in the UI's language: "moved SN-4 from To do to Done".
import type { SchnipselEvent } from '../../../shared/api.ts'
import { t, type MessageKey } from './i18n'

export function describe(e: SchnipselEvent): string {
  return describeWith(e, e.cardKey ?? '')
}

/** The same line cut around the card key, so a view can show the key as a chip. */
export function describeParts(e: SchnipselEvent): { before: string; key: string | null; after: string } {
  const mark = '\u0000'
  const text = describeWith(e, mark)
  const at = text.indexOf(mark)
  if (!e.cardKey || at < 0) return { before: text.replaceAll(mark, ''), key: null, after: '' }
  return { before: text.slice(0, at), key: e.cardKey, after: text.slice(at + 1) }
}

function describeWith(e: SchnipselEvent, card: string): string {
  const vars: Record<string, string> = { card }
  switch (e.type) {
    case 'card.updated':
      vars.fields = e.changes.map((c) => t(`field.${c.field}` as MessageKey)).join(', ')
      break
    case 'card.moved':
      vars.from = e.from.name
      vars.to = e.to.name
      break
    case 'link.added':
    case 'link.removed':
      vars.ref = e.link.title ?? e.link.ref
      break
    case 'attachment.added':
    case 'attachment.removed':
      vars.name = e.attachment.name
      break
    case 'checklist.created':
    case 'checklist.updated':
    case 'checklist.deleted':
      vars.name = e.checklist.name
      break
    case 'project.created':
    case 'project.updated':
      vars.name = e.project.name
      break
    case 'member.added':
    case 'member.removed':
      vars.name = e.person.name || e.person.username
      break
    case 'board.created':
    case 'board.updated':
    case 'board.deleted':
      vars.name = e.board.name
      break
    case 'column.created':
    case 'column.updated':
    case 'column.deleted':
      vars.name = e.column.name
      break
  }
  return t(`ev.${e.type}` as MessageKey, vars)
}

/** The card title an event carries, when it carries one. */
export function cardTitle(e: SchnipselEvent): string | null {
  if (e.type.startsWith('card.') && 'card' in e) return e.card.title
  return null
}
