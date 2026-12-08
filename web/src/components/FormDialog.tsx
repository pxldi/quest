// A small form in a dialog, in the look of wusel's rename dialog.
import { useEffect, useState, type ReactNode } from 'react'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { errorText } from '@/lib/api'
import { useT } from '@/lib/i18n'

export const fieldClass =
  'h-9 w-full rounded-lg border border-line bg-surface-2/60 px-3 text-[13px] text-fg outline-none placeholder:text-fg-3 focus:border-[var(--ring)]'

export function FormDialog({
  open,
  title,
  description,
  submit,
  danger,
  onClose,
  onSubmit,
  children,
}: {
  open: boolean
  title: string
  description?: ReactNode
  submit: string
  danger?: boolean
  onClose: () => void
  /** Throws to keep the dialog open and show the error. */
  onSubmit: () => Promise<void> | void
  children?: ReactNode
}) {
  const t = useT()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (open) setError(null)
  }, [open])

  async function go(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await onSubmit()
      onClose()
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent showCloseButton={false} className="max-w-[420px] gap-0 rounded-2xl border-line-strong bg-surface p-0">
        <form onSubmit={go}>
          <div className="space-y-3 px-5 pt-4 pb-3">
            <DialogTitle className="text-[14px] font-semibold">{title}</DialogTitle>
            {description ? (
              <DialogDescription className="text-[12.5px] leading-[1.5] text-fg-2">{description}</DialogDescription>
            ) : (
              <DialogDescription className="sr-only">{title}</DialogDescription>
            )}
            {children}
            {error && <p className="text-[12px] text-danger">{error}</p>}
          </div>
          <div className="flex justify-end gap-2 border-t border-line px-5 py-3">
            <button type="button" onClick={onClose} className="h-8 rounded-lg px-3 text-[12.5px] text-fg-2 hover:bg-surface-2">
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              disabled={busy}
              className={[
                'h-8 rounded-lg px-3.5 text-[12.5px] font-semibold transition-[filter,opacity] disabled:opacity-50',
                danger ? 'bg-danger text-white hover:brightness-110' : 'bg-brand text-brand-ink hover:brightness-105',
              ].join(' ')}
            >
              {submit}
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/** A yes/no question as a dialog; resolves when answered. */
export function useConfirm(): [ReactNode, (opts: { title: string; body?: string; action: string }) => Promise<boolean>] {
  const [state, setState] = useState<{ title: string; body?: string; action: string; resolve: (v: boolean) => void } | null>(null)
  const node = (
    <FormDialog
      open={!!state}
      title={state?.title ?? ''}
      description={state?.body}
      submit={state?.action ?? ''}
      danger
      onClose={() => {
        state?.resolve(false)
        setState(null)
      }}
      onSubmit={() => {
        state?.resolve(true)
        setState(null)
      }}
    />
  )
  const ask = (opts: { title: string; body?: string; action: string }) => new Promise<boolean>((resolve) => setState({ ...opts, resolve }))
  return [node, ask]
}
