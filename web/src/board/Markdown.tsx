// Markdown display and a plain textarea editor that uploads pasted or dropped images.
import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { useAppMaybe } from '@/App'
import { GhostButton, PrimaryButton } from '@/components/bits'
import { CardRef } from '@/components/CardKey'
import { KEY_RE } from '@/lib/cards'
import { fromOutside } from '@/lib/dropGuard'
import { useT } from '@/lib/i18n'
import { navigate } from '@/lib/router'
import { isOwnImage } from '../../../shared/urls.ts'

type MdNode = { type: string; value?: string; url?: string; children?: MdNode[] }

/**
 * Turns `SN-12` in plain text into a link to the card. Only keys of the person's projects count,
 * so `UTF-8` or `ISO-9001` stay text. Code and existing links are left alone.
 */
function remarkCardKeys(projects: Set<string>) {
  const re = /\b([A-Z][A-Z0-9]{1,9})-(\d+)\b/g
  const walk = (node: MdNode) => {
    if (!node.children || node.type === 'link' || node.type === 'linkReference') return
    const out: MdNode[] = []
    for (const child of node.children) {
      if (child.type !== 'text' || !child.value) {
        walk(child)
        out.push(child)
        continue
      }
      const v = child.value
      let last = 0
      for (const m of v.matchAll(re)) {
        if (!projects.has(m[1])) continue
        if (m.index > last) out.push({ type: 'text', value: v.slice(last, m.index) })
        out.push({ type: 'link', url: `/${m[0]}`, children: [{ type: 'text', value: m[0] }] })
        last = m.index + m[0].length
      }
      if (last === 0) out.push(child)
      else if (last < v.length) out.push({ type: 'text', value: v.slice(last) })
    }
    node.children = out
  }
  return () => (tree: MdNode) => walk(tree)
}

/** Opens an inline image in the image viewer. A card provides it; elsewhere images stay plain. */
export const ViewImage = createContext<((src: string) => void) | null>(null)

export function Markdown({ text, className = 'prose-md' }: { text: string; className?: string }) {
  const t = useT()
  const view = useContext(ViewImage)
  const app = useAppMaybe()
  const keys = useMemo(() => app?.projects.map((p) => p.key).join(' ') ?? '', [app?.projects])
  const plugins = useMemo(() => [remarkGfm, remarkCardKeys(new Set(keys.split(' ')))], [keys])
  return (
    <div className={className}>
      <ReactMarkdown
        remarkPlugins={plugins}
        components={{
          // Only attachments are shown as images. One on another host would be fetched by every
          // reader, which tells that host who read the card and lets a URL carry data out.
          // Not draggable: Chrome hands a dragged image over as a file, and a card uploads dropped files.
          img: ({ src, alt }) =>
            isOwnImage(src) && view ? (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation()
                  view(src!)
                }}
                aria-label={alt || t('card.viewImage')}
                className="inline-block max-w-full cursor-zoom-in rounded-[8px] align-top outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
              >
                <img src={src} alt={alt ?? ''} loading="lazy" draggable={false} />
              </button>
            ) : isOwnImage(src) ? (
              <img src={src} alt={alt ?? ''} loading="lazy" draggable={false} />
            ) : (
              <a href={src} target="_blank" rel="noreferrer noopener">
                {alt || src}
              </a>
            ),
          a: ({ href, children }) => {
            const key = href?.slice(1)
            if (key && href === `/${key}` && KEY_RE.test(key)) return <CardRef cardKey={key} />
            const local = !!href?.startsWith('/') && !href.startsWith('//')
            // App pages move in place; files under /api open as they are.
            const internal = local && !href!.startsWith('/api/')
            return (
              <a
                href={href}
                target={local ? undefined : '_blank'}
                rel="noreferrer noopener"
                onClick={(e) => {
                  if (!internal || e.metaKey || e.ctrlKey || e.shiftKey) return
                  e.preventDefault()
                  navigate(href!)
                }}
              >
                {children}
              </a>
            )
          },
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  )
}

export function MarkdownEditor({
  initial,
  onSave,
  onCancel,
  onUpload,
  placeholder,
  saveLabel,
  autoFocus = true,
}: {
  initial: string
  onSave: (v: string) => Promise<void>
  onCancel?: () => void
  onUpload?: (files: File[]) => Promise<string>
  placeholder?: string
  saveLabel?: string
  autoFocus?: boolean
}) {
  const t = useT()
  const [value, setValue] = useState(initial)
  const [busy, setBusy] = useState(false)
  const ref = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (!autoFocus) return
    const el = ref.current
    el?.focus()
    el?.setSelectionRange(el.value.length, el.value.length)
  }, [autoFocus])

  async function insertUploads(files: File[]) {
    if (!onUpload || !files.length) return
    const el = ref.current
    const at = el?.selectionStart ?? value.length
    const text = await onUpload(files)
    if (!text) return
    setValue((v) => `${v.slice(0, at)}${at > 0 && v[at - 1] !== '\n' ? '\n' : ''}${text}\n${v.slice(at)}`)
  }

  async function save() {
    setBusy(true)
    try {
      await onSave(value)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="rounded-xl border border-line bg-surface-2/50 transition-colors focus-within:border-[var(--ring)]">
      <textarea
        ref={ref}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onPaste={(e) => {
          const files = [...e.clipboardData.files]
          if (files.length && onUpload) {
            e.preventDefault()
            void insertUploads(files)
          }
        }}
        onDrop={(e) => {
          const files = [...e.dataTransfer.files]
          if (files.length && onUpload && fromOutside(e.dataTransfer)) {
            e.preventDefault()
            e.stopPropagation()
            void insertUploads(files)
          }
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault()
            void save()
          }
          if (e.key === 'Escape' && onCancel) {
            e.stopPropagation()
            onCancel()
          }
        }}
        placeholder={placeholder}
        className="field-sizing-content block max-h-[60vh] min-h-[120px] w-full resize-none bg-transparent px-3.5 py-2.5 font-mono text-[12.5px] leading-[1.6] text-fg outline-none placeholder:font-sans placeholder:text-fg-3"
      />
      <div className="flex items-center gap-2 px-2.5 pb-2">
        <span className="text-[11px] text-fg-3">{t('card.markdownHint')}</span>
        <span className="ml-auto flex gap-1.5">
          {onCancel && <GhostButton onClick={onCancel}>{t('card.cancel')}</GhostButton>}
          <PrimaryButton onClick={() => void save()} disabled={busy}>
            {saveLabel ?? t('card.save')}
          </PrimaryButton>
        </span>
      </div>
    </div>
  )
}
