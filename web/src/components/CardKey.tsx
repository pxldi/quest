// The card number (`SN-12`) as people meet it: a chip that copies itself, and a link with a preview.
import { HoverCard } from 'radix-ui'
import { useEffect, useState, type MouseEvent, type PointerEvent } from 'react'
import { toast } from 'sonner'
import type { CardDetail } from '../../../shared/api.ts'
import { Avatar, LabelPill, StatusIcon, statusLook } from '@/components/bits'
import { ApiFailure } from '@/lib/api'
import { copyText, getCard } from '@/lib/cards'
import { useT } from '@/lib/i18n'
import { navigate } from '@/lib/router'
import { cn } from '@/lib/utils'

/** A click copies the key. It sits inside clickable rows and draggable cards, so it keeps the click to itself. */
export function KeyChip({ cardKey, className }: { cardKey: string; className?: string }) {
  const t = useT()
  const copy = (e: MouseEvent) => {
    e.stopPropagation()
    e.preventDefault()
    void copyText(cardKey).then((ok) => (ok ? toast(t('card.copied', { key: cardKey })) : toast.error(t('card.copyFailed'))))
  }
  return (
    <button
      type="button"
      onClick={copy}
      onPointerDown={(e: PointerEvent) => e.stopPropagation()}
      onKeyDown={(e) => e.key === 'Enter' && e.stopPropagation()}
      title={t('card.clickToCopy')}
      className={cn(
        '-mx-1 shrink-0 cursor-copy rounded px-1 font-mono font-medium tracking-tight whitespace-nowrap transition-colors hover:bg-surface-2 hover:text-fg',
        className,
      )}
    >
      {cardKey}
    </button>
  )
}

/** `SN-12` written in a description or comment: a link to the card that previews it on hover. */
export function CardRef({ cardKey }: { cardKey: string }) {
  return (
    <HoverCard.Root openDelay={250} closeDelay={80}>
      <HoverCard.Trigger asChild>
        <a
          href={`/${cardKey}`}
          onClick={(e) => {
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return
            e.preventDefault()
            navigate(`/${cardKey}`)
          }}
          className="card-ref"
        >
          {cardKey}
        </a>
      </HoverCard.Trigger>
      <HoverCard.Portal>
        <HoverCard.Content side="top" align="start" sideOffset={6} className="z-50 outline-none">
          <Preview cardKey={cardKey} />
        </HoverCard.Content>
      </HoverCard.Portal>
    </HoverCard.Root>
  )
}

function Preview({ cardKey }: { cardKey: string }) {
  const t = useT()
  const [card, setCard] = useState<CardDetail | 'missing' | null>(null)
  useEffect(() => {
    let live = true
    getCard(cardKey)
      .then((c) => live && setCard(c))
      .catch((err) => live && err instanceof ApiFailure && setCard('missing'))
    return () => {
      live = false
    }
  }, [cardKey])

  return (
    <div className="w-[300px] rounded-xl border border-line-strong bg-surface p-3 shadow-[var(--shadow-lift)]">
      {card === null ? (
        <div className="space-y-2">
          <div className="skeleton h-3 w-16 rounded" />
          <div className="skeleton h-4 w-full rounded" />
        </div>
      ) : card === 'missing' ? (
        <p className="text-[12.5px] text-fg-3">{t('card.missing', { key: cardKey })}</p>
      ) : (
        <>
          <div className="flex items-center gap-1.5 text-[11.5px] text-fg-3">
            <StatusIcon look={statusLook('', card.category)} size={13} />
            <span className="font-mono font-medium">{card.key}</span>
            {card.trashed ? (
              <span className="text-danger">{t('card.trashed')}</span>
            ) : card.archived ? (
              <span>{t('card.archived')}</span>
            ) : null}
            {card.assignee && (
              <span className="ml-auto">
                <Avatar person={card.assignee} size={18} />
              </span>
            )}
          </div>
          <div className={cn('mt-1.5 line-clamp-3 text-[13px] leading-[1.42] font-[520]', card.category === 'done' ? 'text-fg-2' : 'text-fg')}>{card.title}</div>
          {card.labels.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {card.labels.slice(0, 4).map((l) => (
                <LabelPill key={l} label={l} />
              ))}
            </div>
          )}
        </>
      )}
    </div>
  )
}
