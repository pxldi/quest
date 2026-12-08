// Radix DropdownMenu parts with the shared menu look from ./menu.
import * as React from 'react'
import { CheckIcon, ChevronRightIcon } from 'lucide-react'
import { DropdownMenu as P } from 'radix-ui'
import { cn } from '@/lib/utils'
import * as m from './menu'

function DropdownMenu(props: React.ComponentProps<typeof P.Root>) {
  return <P.Root data-slot="dropdown-menu" {...props} />
}

function DropdownMenuTrigger(props: React.ComponentProps<typeof P.Trigger>) {
  return <P.Trigger data-slot="dropdown-menu-trigger" {...props} />
}

function DropdownMenuGroup(props: React.ComponentProps<typeof P.Group>) {
  return <P.Group data-slot="dropdown-menu-group" {...props} />
}

function DropdownMenuPortal(props: React.ComponentProps<typeof P.Portal>) {
  return <P.Portal data-slot="dropdown-menu-portal" {...props} />
}

function DropdownMenuSub(props: React.ComponentProps<typeof P.Sub>) {
  return <P.Sub data-slot="dropdown-menu-sub" {...props} />
}

function DropdownMenuRadioGroup(props: React.ComponentProps<typeof P.RadioGroup>) {
  return <P.RadioGroup data-slot="dropdown-menu-radio-group" {...props} />
}

function DropdownMenuContent({ className, sideOffset = 6, ...props }: React.ComponentProps<typeof P.Content>) {
  return (
    <P.Portal>
      <P.Content
        data-slot="dropdown-menu-content"
        sideOffset={sideOffset}
        className={cn(m.content, 'max-h-(--radix-dropdown-menu-content-available-height)', className)}
        {...props}
      />
    </P.Portal>
  )
}

function DropdownMenuSubContent({ className, ...props }: React.ComponentProps<typeof P.SubContent>) {
  return (
    <P.Portal>
      <P.SubContent data-slot="dropdown-menu-sub-content" sideOffset={6} alignOffset={-7} className={cn(m.content, className)} {...props} />
    </P.Portal>
  )
}

function DropdownMenuSubTrigger({ className, inset, children, ...props }: React.ComponentProps<typeof P.SubTrigger> & { inset?: boolean }) {
  return (
    <P.SubTrigger data-slot="dropdown-menu-sub-trigger" data-inset={inset} className={cn(m.subTrigger, className)} {...props}>
      {children}
      <ChevronRightIcon className="ml-auto size-3.5 text-fg-3" />
    </P.SubTrigger>
  )
}

function DropdownMenuItem({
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
      data-slot="dropdown-menu-item"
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

function DropdownMenuCheckboxItem({ className, children, checked, ...props }: React.ComponentProps<typeof P.CheckboxItem>) {
  return (
    <P.CheckboxItem data-slot="dropdown-menu-checkbox-item" className={cn(m.item, className)} checked={checked} {...props}>
      {children}
      <span className={m.indicator}>
        <P.ItemIndicator>
          <CheckIcon className="size-3.5 text-fg-2" />
        </P.ItemIndicator>
      </span>
    </P.CheckboxItem>
  )
}

function DropdownMenuRadioItem({ className, children, ...props }: React.ComponentProps<typeof P.RadioItem>) {
  return (
    <P.RadioItem data-slot="dropdown-menu-radio-item" className={cn(m.item, className)} {...props}>
      {children}
      <span className={m.indicator}>
        <P.ItemIndicator>
          <CheckIcon className="size-3.5 text-fg-2" />
        </P.ItemIndicator>
      </span>
    </P.RadioItem>
  )
}

function DropdownMenuLabel({ className, inset, ...props }: React.ComponentProps<typeof P.Label> & { inset?: boolean }) {
  return <P.Label data-slot="dropdown-menu-label" data-inset={inset} className={cn(m.label, 'data-[inset]:pl-8', className)} {...props} />
}

function DropdownMenuSeparator({ className, ...props }: React.ComponentProps<typeof P.Separator>) {
  return <P.Separator data-slot="dropdown-menu-separator" className={cn(m.separator, className)} {...props} />
}

function DropdownMenuShortcut({ className, ...props }: React.ComponentProps<'span'>) {
  return <span data-slot="dropdown-menu-shortcut" className={cn(m.shortcut, className)} {...props} />
}

export {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuPortal,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuItem,
  DropdownMenuCheckboxItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
}
