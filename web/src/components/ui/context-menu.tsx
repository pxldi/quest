// Radix ContextMenu parts with the shared menu look from ./menu.
import * as React from 'react'
import { CheckIcon, ChevronRightIcon } from 'lucide-react'
import { ContextMenu as P } from 'radix-ui'
import { cn } from '@/lib/utils'
import * as m from './menu'

function ContextMenu(props: React.ComponentProps<typeof P.Root>) {
  return <P.Root data-slot="context-menu" {...props} />
}

function ContextMenuTrigger(props: React.ComponentProps<typeof P.Trigger>) {
  return <P.Trigger data-slot="context-menu-trigger" {...props} />
}

function ContextMenuGroup(props: React.ComponentProps<typeof P.Group>) {
  return <P.Group data-slot="context-menu-group" {...props} />
}

function ContextMenuPortal(props: React.ComponentProps<typeof P.Portal>) {
  return <P.Portal data-slot="context-menu-portal" {...props} />
}

function ContextMenuSub(props: React.ComponentProps<typeof P.Sub>) {
  return <P.Sub data-slot="context-menu-sub" {...props} />
}

function ContextMenuRadioGroup(props: React.ComponentProps<typeof P.RadioGroup>) {
  return <P.RadioGroup data-slot="context-menu-radio-group" {...props} />
}

function ContextMenuContent({ className, ...props }: React.ComponentProps<typeof P.Content>) {
  return (
    <P.Portal>
      <P.Content
        data-slot="context-menu-content"
        className={cn(m.content, 'max-h-(--radix-context-menu-content-available-height)', className)}
        {...props}
      />
    </P.Portal>
  )
}

function ContextMenuSubContent({ className, ...props }: React.ComponentProps<typeof P.SubContent>) {
  return (
    <P.Portal>
      <P.SubContent data-slot="context-menu-sub-content" sideOffset={6} alignOffset={-7} className={cn(m.content, className)} {...props} />
    </P.Portal>
  )
}

function ContextMenuSubTrigger({ className, inset, children, ...props }: React.ComponentProps<typeof P.SubTrigger> & { inset?: boolean }) {
  return (
    <P.SubTrigger data-slot="context-menu-sub-trigger" data-inset={inset} className={cn(m.subTrigger, className)} {...props}>
      {children}
      <ChevronRightIcon className="ml-auto size-3.5 text-fg-3" />
    </P.SubTrigger>
  )
}

function ContextMenuItem({
  className,
  inset,
  variant = 'default',
  confirm,
  onSelect,
  children,
  ...props
}: React.ComponentProps<typeof P.Item> & { inset?: boolean; variant?: 'default' | 'destructive'; confirm?: boolean }) {
  const c = m.useConfirmSelect(variant, confirm, onSelect, children)
  return (
    <P.Item
      data-slot="context-menu-item"
      data-inset={inset}
      data-variant={variant}
      data-armed={c.armed || undefined}
      className={cn(m.item, className)}
      onSelect={c.onSelect}
      {...props}
    >
      {c.children}
    </P.Item>
  )
}

function ContextMenuCheckboxItem({ className, children, checked, ...props }: React.ComponentProps<typeof P.CheckboxItem>) {
  return (
    <P.CheckboxItem data-slot="context-menu-checkbox-item" className={cn(m.item, className)} checked={checked} {...props}>
      {children}
      <span className={m.indicator}>
        <P.ItemIndicator>
          <CheckIcon className="size-3.5 text-fg-2" />
        </P.ItemIndicator>
      </span>
    </P.CheckboxItem>
  )
}

function ContextMenuRadioItem({ className, children, ...props }: React.ComponentProps<typeof P.RadioItem>) {
  return (
    <P.RadioItem data-slot="context-menu-radio-item" className={cn(m.item, className)} {...props}>
      {children}
      <span className={m.indicator}>
        <P.ItemIndicator>
          <CheckIcon className="size-3.5 text-fg-2" />
        </P.ItemIndicator>
      </span>
    </P.RadioItem>
  )
}

function ContextMenuLabel({ className, inset, ...props }: React.ComponentProps<typeof P.Label> & { inset?: boolean }) {
  return <P.Label data-slot="context-menu-label" data-inset={inset} className={cn(m.label, 'data-[inset]:pl-8', className)} {...props} />
}

function ContextMenuSeparator({ className, ...props }: React.ComponentProps<typeof P.Separator>) {
  return <P.Separator data-slot="context-menu-separator" className={cn(m.separator, className)} {...props} />
}

function ContextMenuShortcut({ className, ...props }: React.ComponentProps<'span'>) {
  return <span data-slot="context-menu-shortcut" className={cn(m.shortcut, className)} {...props} />
}

export {
  ContextMenu,
  ContextMenuTrigger,
  ContextMenuContent,
  ContextMenuGroup,
  ContextMenuPortal,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuItem,
  ContextMenuCheckboxItem,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuShortcut,
}
