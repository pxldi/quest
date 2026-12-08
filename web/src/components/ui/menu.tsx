// The look every menu and popover shares: dropdown menus, context menus and the notifications
// popover. dropdown-menu.tsx and context-menu.tsx build their parts from these classes.
import { TriangleAlert } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { useT } from '@/lib/i18n'

/** A lifted surface, for menus and popovers. */
export const panel = 'rounded-[11px] border border-line-strong bg-surface text-fg shadow-[var(--shadow-lift)]'

/** `menu-pop` (styles.css) scales and fades the element in and out with its Radix data-state. */
export const surface = `menu-pop ${panel}`

export const content = `${surface} z-50 min-w-[11rem] overflow-x-hidden overflow-y-auto p-1.5 outline-none`

export const item = [
  'relative flex h-8 cursor-default items-center gap-2.5 rounded-lg px-2 text-[13px] text-fg-2 outline-none select-none',
  'data-[highlighted]:bg-[var(--hover)] data-[highlighted]:text-fg data-[disabled]:pointer-events-none data-[disabled]:opacity-45 data-[inset]:pl-8',
  "[&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 [&_svg:not([class*='text-'])]:text-fg-3",
  "data-[highlighted]:[&_svg:not([class*='text-'])]:text-fg",
  // Destructive items are red only while highlighted or waiting for the confirming second select.
  'data-[variant=destructive]:data-[highlighted]:bg-[color-mix(in_oklab,var(--danger)_12%,transparent)] data-[variant=destructive]:data-[highlighted]:text-danger',
  'data-[variant=destructive]:data-[highlighted]:[&_svg]:text-danger! data-[armed]:text-danger data-[armed]:[&_svg]:text-danger!',
].join(' ')

export const subTrigger = `${item} data-[state=open]:bg-[var(--hover)] data-[state=open]:text-fg`

export const separator = '-mx-1.5 my-1.5 h-px bg-line'

export const label = 'px-2 pt-1.5 pb-1 text-[11px] font-medium text-fg-3'

export const shortcut = 'ml-auto pl-4 text-[11.5px] text-fg-3'

/** The check of a checkbox or radio item, at the row's end so a leading icon stays in line. */
export const indicator = 'ml-auto flex size-4 items-center justify-center text-fg-2'

type Select = ((e: Event) => void) | undefined

/**
 * A destructive item asks once more: the first select keeps the menu open and turns the item into
 * "Click again to confirm", the second runs it. Items that open their own confirm dialog pass
 * `confirm={false}`.
 */
export function useConfirmSelect(variant: string | undefined, confirm: boolean | undefined, onSelect: Select, children: ReactNode) {
  const t = useT()
  const [armed, setArmed] = useState(false)
  const needs = variant === 'destructive' && confirm !== false
  return {
    armed: needs && armed,
    onSelect: (e: Event) => {
      if (needs && !armed) {
        e.preventDefault()
        setArmed(true)
        return
      }
      onSelect?.(e)
    },
    children:
      needs && armed ? (
        <>
          <TriangleAlert /> {t('menu.confirm')}
        </>
      ) : (
        children
      ),
  }
}
