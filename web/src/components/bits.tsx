// Small shared visuals: status icons (from wusel's board), avatars, priority, progress, tooltips.
import { Bot, ChevronsUp, Equal, SignalHigh, SignalLow } from 'lucide-react'
import { motion } from 'motion/react'
import type { ReactNode } from 'react'
import { statusOf, type Category, type ColumnStatus, type Person, type Priority } from '../../../shared/api.ts'
import { Kbd, KbdGroup } from '@/components/ui/kbd'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { t } from '@/lib/i18n'

/** Visual identity of a column status. */
export interface StatusLook {
  color: string
  kind: 'proposed' | 'hold' | 'planned' | 'progress' | 'review' | 'done' | 'cancelled'
}

const LOOKS: Record<ColumnStatus, StatusLook> = {
  backlog: { kind: 'proposed', color: '#9a9ea7' },
  todo: { kind: 'planned', color: '#8d93a5' },
  doing: { kind: 'progress', color: '#e9b02c' },
  review: { kind: 'review', color: '#8b6cf0' },
  blocked: { kind: 'hold', color: '#e5484d' },
  done: { kind: 'done', color: '#3fae78' },
  cancelled: { kind: 'cancelled', color: '#9a9ea7' },
}

/** The look of a column or card. A status this client does not know shows as its category. */
export function statusLook(of: { category: Category; status?: string | null }): StatusLook {
  return LOOKS[statusOf(of.category, of.status)]
}

export function StatusIcon({ look, size = 14 }: { look: StatusLook; size?: number }) {
  const c = look.color
  const r = 5.25
  const common = { width: size, height: size, viewBox: '0 0 14 14', fill: 'none' as const, 'aria-hidden': true }
  switch (look.kind) {
    case 'proposed':
      return (
        <svg {...common}>
          <circle cx="7" cy="7" r={r} stroke={c} strokeWidth="1.5" strokeDasharray="2.2 1.9" />
        </svg>
      )
    case 'hold':
      return (
        <svg {...common}>
          <circle cx="7" cy="7" r={r} stroke={c} strokeWidth="1.5" />
          <path d="M5.6 5v4M8.4 5v4" stroke={c} strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      )
    case 'planned':
      return (
        <svg {...common}>
          <circle cx="7" cy="7" r={r} stroke={c} strokeWidth="1.5" />
        </svg>
      )
    case 'progress':
      return (
        <svg {...common}>
          <circle cx="7" cy="7" r={r} stroke={c} strokeWidth="1.5" />
          <path d="M7 3.5A3.5 3.5 0 0 1 7 10.5Z" fill={c} />
        </svg>
      )
    case 'review':
      return (
        <svg {...common}>
          <circle cx="7" cy="7" r={r} stroke={c} strokeWidth="1.5" />
          <path d="M7 3.5A3.5 3.5 0 1 1 3.5 7H7Z" fill={c} />
        </svg>
      )
    case 'done':
      return (
        <svg {...common}>
          <circle cx="7" cy="7" r="6" fill={c} />
          <path d="M4.4 7.2 6.2 9l3.4-3.8" stroke="var(--surface)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      )
    case 'cancelled':
      return (
        <svg {...common}>
          <circle cx="7" cy="7" r="6" fill={c} />
          <path d="M5 5l4 4M9 5l-4 4" stroke="var(--surface)" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      )
  }
}

/** Little pie that fills as sub-tasks or checklist items get done. */
export function ProgressPie({ done, total, size = 12 }: { done: number; total: number; size?: number }) {
  const r = 4.25
  const c = 2 * Math.PI * r
  const f = total ? done / total : 0
  const color = f === 1 ? 'var(--done)' : 'var(--accent)'
  return (
    <svg width={size} height={size} viewBox="0 0 12 12" className="-rotate-90" aria-hidden>
      <circle cx="6" cy="6" r={r} fill="none" stroke="var(--border-strong)" strokeWidth="1.5" />
      <motion.circle
        cx="6"
        cy="6"
        r={r}
        fill="none"
        stroke={color}
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeDasharray={c}
        initial={false}
        animate={{ strokeDashoffset: c * (1 - f) }}
        transition={{ type: 'spring', stiffness: 140, damping: 22 }}
      />
    </svg>
  )
}

/** A checkbox square with the count, as on the brand sheet: ☐ 2/5. */
export function ChecklistIcon({ done, total, size = 12 }: { done: number; total: number; size?: number }) {
  const full = total > 0 && done === total
  return (
    <svg width={size} height={size} viewBox="0 0 12 12" fill="none" aria-hidden>
      <rect x="1.25" y="1.25" width="9.5" height="9.5" rx="2.5" stroke={full ? 'var(--done)' : 'currentColor'} strokeWidth="1.3" fill={full ? 'var(--done)' : 'none'} />
      {full && <path d="M3.6 6.1 5.2 7.6 8.4 4.4" stroke="var(--surface)" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />}
    </svg>
  )
}

const HUES = [28, 42, 160, 200, 225, 265, 300, 340]

export function hue(seed: string): number {
  let h = 0
  for (const ch of seed) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return HUES[h % HUES.length]
}

export function initials(p: Person): string {
  const base = (p.name || p.username).trim()
  const parts = base.split(/\s+/)
  return (parts.length > 1 ? parts[0][0] + parts[parts.length - 1][0] : base.slice(0, 2)).toUpperCase()
}

export function Avatar({ person, size = 22, via }: { person: Person; size?: number; via?: string | null }) {
  const h = hue(person.username)
  return (
    <span className="relative inline-flex shrink-0" style={{ width: size, height: size }}>
      {person.avatarUrl ? (
        <img src={person.avatarUrl} alt="" className="size-full rounded-full object-cover" draggable={false} />
      ) : (
        <span
          className="grid size-full place-items-center rounded-full font-semibold"
          style={{
            fontSize: Math.max(9, size * 0.42),
            background: `oklch(0.72 0.09 ${h} / 0.22)`,
            color: `oklch(0.62 0.12 ${h})`,
          }}
        >
          {initials(person)}
        </span>
      )}
      {via && (
        <span
          className="absolute -right-1 -bottom-1 grid place-items-center rounded-full bg-agent text-surface ring-2 ring-[var(--surface)]"
          style={{ width: Math.max(11, size * 0.55), height: Math.max(11, size * 0.55) }}
        >
          <Bot size={Math.max(8, size * 0.38)} strokeWidth={2.4} />
        </span>
      )}
    </span>
  )
}

/** "Name" plus, for an agent's work, a blue "via token" tag. */
export function Who({ person, via }: { person: Person; via: string | null; me?: number }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <span className="truncate font-semibold text-fg">{person.name || person.username}</span>
      {via && <ViaTag via={via} />}
    </span>
  )
}

export function ViaTag({ via }: { via: string }) {
  return (
    <span
      title={t('activity.via', { token: via })}
      className="inline-flex max-w-[180px] shrink-0 items-center gap-1 rounded-full bg-agent-soft px-1.5 text-[10.5px] leading-[17px] font-medium text-agent"
    >
      <Bot size={11} strokeWidth={2.2} className="shrink-0" />
      <span className="truncate">{via}</span>
    </span>
  )
}

const PRIORITY: Record<Priority, { Icon: typeof SignalHigh; color: string }> = {
  low: { Icon: SignalLow, color: 'var(--muted)' },
  medium: { Icon: Equal, color: 'var(--text-2)' },
  high: { Icon: SignalHigh, color: 'var(--clay)' },
  urgent: { Icon: ChevronsUp, color: 'var(--danger)' },
}

export function PriorityIcon({ priority, size = 14 }: { priority: Priority; size?: number }) {
  const p = PRIORITY[priority]
  return (
    <span title={`${t('priority.label')}: ${t(`priority.${priority}`)}`} className="inline-flex shrink-0">
      <p.Icon size={size} strokeWidth={2.2} style={{ color: p.color }} />
    </span>
  )
}

/** Stable colour for a label, so the same label looks the same on every card. */
export function labelColor(label: string): string {
  return `oklch(0.68 0.13 ${hue(label.toLowerCase()) + 10})`
}

export function LabelPill({ label, onRemove }: { label: string; onRemove?: () => void }) {
  return (
    <span className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-line px-2 py-[1px] text-[11px] text-fg-2">
      <span className="size-[7px] shrink-0 rounded-full" style={{ background: labelColor(label) }} />
      <span className="truncate">{label}</span>
      {onRemove && (
        <button onClick={onRemove} className="-mr-0.5 text-fg-3 hover:text-fg" aria-label="×">
          ×
        </button>
      )}
    </span>
  )
}

export function Tip({ label, keys, children, side = 'bottom' }: { label: string; keys?: string[]; children: ReactNode; side?: 'top' | 'bottom' | 'left' | 'right' }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side={side} className="flex items-center gap-2">
        {label}
        {keys && (
          <KbdGroup>
            {keys.map((k) => (
              <Kbd key={k}>{k}</Kbd>
            ))}
          </KbdGroup>
        )}
      </TooltipContent>
    </Tooltip>
  )
}

/** Quiet square icon button, as in wusel's headers. */
export function IconButton({ label, onClick, children, active, keys }: { label: string; onClick?: () => void; children: ReactNode; active?: boolean; keys?: string[] }) {
  return (
    <Tip label={label} keys={keys}>
      <button
        onClick={onClick}
        aria-label={label}
        aria-pressed={active}
        className={[
          'grid size-7 shrink-0 place-items-center rounded-lg transition-colors active:scale-95',
          active ? 'bg-surface-2 text-fg' : 'text-fg-3 hover:bg-surface-2 hover:text-fg',
        ].join(' ')}
      >
        {children}
      </button>
    </Tip>
  )
}

/** Primary action: amber fill with dark ink (brand sheet "+ New snippet"). */
export function PrimaryButton({ children, onClick, disabled, type = 'button', className = '' }: { children: ReactNode; onClick?: () => void; disabled?: boolean; type?: 'button' | 'submit'; className?: string }) {
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      className={`inline-flex h-7 items-center gap-1.5 rounded-lg bg-brand px-2.5 text-[12px] font-semibold text-brand-ink shadow-[0_1px_0_rgb(255_255_255/0.25)_inset] transition-[filter,opacity] hover:brightness-105 active:brightness-95 disabled:opacity-50 ${className}`}
    >
      {children}
    </button>
  )
}

/** Bordered secondary button. */
export function GhostButton({ children, onClick, disabled, type = 'button', danger, pressed, className = '' }: { children: ReactNode; onClick?: () => void; disabled?: boolean; type?: 'button' | 'submit'; danger?: boolean; pressed?: boolean; className?: string }) {
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      aria-pressed={pressed}
      className={[
        'inline-flex h-7 items-center gap-1.5 rounded-lg border border-line px-2.5 text-[12px] font-medium transition-colors hover:border-line-strong hover:bg-surface-2 disabled:opacity-50',
        danger ? 'text-danger' : pressed ? 'border-line-strong bg-surface-2 text-fg' : 'text-fg-2 hover:text-fg',
        className,
      ].join(' ')}
    >
      {children}
    </button>
  )
}

export const inputClass =
  'h-8 w-full rounded-lg border border-line-strong bg-surface px-2.5 text-[13px] text-fg outline-none transition-[border-color,box-shadow] placeholder:text-fg-3 focus:border-[var(--ring)] focus:shadow-[0_0_0_3px_var(--accent-soft)]'
