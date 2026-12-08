// The image viewer: one image of a card at a time, arrows between them, and zoom. Wheel or pinch
// zooms towards the pointer, a drag pans a zoomed image, a double-click toggles fit and 100 %.
// Past 100 % the image is drawn with hard pixel edges, so pixel art stays sharp.
import { ChevronLeft, ChevronRight, Download, Maximize, Minus, Plus, X } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { Dialog as DialogPrimitive } from 'radix-ui'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { Attachment } from '../../../shared/api.ts'
import { useT } from '@/lib/i18n'

export function Lightbox({ images, index, onIndex }: { images: Attachment[]; index: number | null; onIndex: (i: number | null) => void }) {
  const t = useT()
  const a = index !== null ? images[index] : null
  // Set by a press on the image or a drag or pinch: the click that ends it must not close the
  // viewer. The stage captures the pointer, so that click lands on the stage, not on the image.
  const gesture = useRef(false)
  useEffect(() => {
    if (index === null) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight') onIndex((index + 1) % images.length)
      if (e.key === 'ArrowLeft') onIndex((index - 1 + images.length) % images.length)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [index, images.length, onIndex])
  return (
    <DialogPrimitive.Root open={!!a} onOpenChange={(o) => !o && onIndex(null)}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm" />
        <DialogPrimitive.Content
          className="fixed inset-0 z-50 flex flex-col outline-none"
          onClick={() => {
            if (gesture.current) gesture.current = false
            else onIndex(null)
          }}
        >
          <DialogPrimitive.Title className="sr-only">{a?.name}</DialogPrimitive.Title>
          <DialogPrimitive.Description className="sr-only">{a?.name}</DialogPrimitive.Description>
          {a && (
            // Keyed by the image, so each image starts at fit.
            <Stage key={a.id} image={a} gesture={gesture}>
              {(zoom) => (
                <>
                  <div className="flex h-12 shrink-0 items-center gap-3 px-4 text-white/80" onClick={(e) => e.stopPropagation()}>
                    <span className="truncate text-[13px] font-medium">{a.name}</span>
                    <span className="text-[12px] text-white/50 tabular-nums">
                      {index! + 1} / {images.length}
                    </span>
                    <div className="ml-auto flex items-center gap-0.5">
                      <ToolButton label={t('viewer.zoomOut')} onClick={zoom.out} disabled={zoom.atFit}>
                        <Minus size={16} />
                      </ToolButton>
                      <span className="w-12 text-center text-[12px] text-white/70 tabular-nums" aria-live="polite">
                        {Math.round(zoom.percent)} %
                      </span>
                      <ToolButton label={t('viewer.zoomIn')} onClick={zoom.in} disabled={zoom.atMax}>
                        <Plus size={16} />
                      </ToolButton>
                      <ToolButton label={t('viewer.fit')} onClick={zoom.fit} disabled={zoom.atFit}>
                        <Maximize size={15} />
                      </ToolButton>
                    </div>
                    <a href={a.url} download={a.name} className="grid size-8 place-items-center rounded-lg hover:bg-white/10" aria-label={t('attach.download')}>
                      <Download size={16} />
                    </a>
                    <DialogPrimitive.Close className="grid size-8 place-items-center rounded-lg hover:bg-white/10" aria-label={t('common.close')}>
                      <X size={17} />
                    </DialogPrimitive.Close>
                  </div>
                  {images.length > 1 && (
                    <>
                      <button
                        onClick={(e) => (e.stopPropagation(), onIndex((index! - 1 + images.length) % images.length))}
                        className="absolute top-1/2 left-4 z-10 grid size-10 place-items-center rounded-full bg-white/10 text-white hover:bg-white/20"
                        aria-label="←"
                      >
                        <ChevronLeft size={20} />
                      </button>
                      <button
                        onClick={(e) => (e.stopPropagation(), onIndex((index! + 1) % images.length))}
                        className="absolute top-1/2 right-4 z-10 grid size-10 place-items-center rounded-full bg-white/10 text-white hover:bg-white/20"
                        aria-label="→"
                      >
                        <ChevronRight size={20} />
                      </button>
                    </>
                  )}
                </>
              )}
            </Stage>
          )}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}

function ToolButton({ label, onClick, disabled, children }: { label: string; onClick: () => void; disabled?: boolean; children: React.ReactNode }) {
  return (
    <button onClick={onClick} disabled={disabled} aria-label={label} title={label} className="grid size-8 place-items-center rounded-lg hover:bg-white/10 disabled:opacity-35 disabled:hover:bg-transparent">
      {children}
    </button>
  )
}

interface Zoom {
  percent: number
  atFit: boolean
  atMax: boolean
  in: () => void
  out: () => void
  fit: () => void
}

/** Most zoom, in image pixels per screen pixel. */
const MAX_PIXEL = 16
const STEP = 1.5

/**
 * The zoomable image. `z` scales the image from its fitted size, so 1 is fit; `fitRatio` is the
 * fitted size over the natural size, so z × fitRatio is the zoom in image pixels (100 % = 1).
 */
function Stage({ image, gesture, children }: { image: Attachment; gesture: React.RefObject<boolean>; children: (zoom: Zoom) => React.ReactNode }) {
  const stage = useRef<HTMLDivElement>(null)
  const img = useRef<HTMLImageElement>(null)
  const [view, setView] = useState({ z: 1, x: 0, y: 0 })
  const [fitRatio, setFitRatio] = useState(1)
  const [smooth, setSmooth] = useState(false)
  const viewRef = useRef(view)
  viewRef.current = view

  const measure = useCallback(() => {
    const el = img.current
    if (el?.naturalWidth) setFitRatio(el.offsetWidth / el.naturalWidth)
  }, [])
  useEffect(() => {
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [measure])

  const maxZ = Math.max(1, MAX_PIXEL / fitRatio)

  /** Keeps a zoomed image from leaving the stage; an image smaller than the stage stays centred. */
  const clamp = useCallback((z: number, x: number, y: number) => {
    const s = stage.current
    const el = img.current
    if (!s || !el) return { z, x, y }
    const mx = Math.max(0, (el.offsetWidth * z - s.clientWidth) / 2)
    const my = Math.max(0, (el.offsetHeight * z - s.clientHeight) / 2)
    return { z, x: Math.min(mx, Math.max(-mx, x)), y: Math.min(my, Math.max(-my, y)) }
  }, [])

  /** Zooms to z with the stage point (px, py), relative to the stage centre, staying in place. */
  const zoomAt = useCallback(
    (z: number, px = 0, py = 0) => {
      const v = viewRef.current
      const nz = Math.min(maxZ, Math.max(1, z))
      // The image's centre sits at the stage centre plus the pan; a point under the pointer is
      // (p - pan) / z from it in fitted pixels, and must stay under the pointer.
      const k = nz / v.z
      setView(clamp(nz, px - (px - v.x) * k, py - (py - v.y) * k))
    },
    [clamp, maxZ],
  )

  const fromStage = (clientX: number, clientY: number) => {
    const r = stage.current!.getBoundingClientRect()
    return [clientX - (r.left + r.width / 2), clientY - (r.top + r.height / 2)] as const
  }

  // Wheel and trackpad pinch (a wheel event with ctrlKey). React's wheel listener is passive.
  useEffect(() => {
    const s = stage.current
    if (!s) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      setSmooth(false)
      const [px, py] = fromStage(e.clientX, e.clientY)
      zoomAt(viewRef.current.z * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)), px, py)
    }
    s.addEventListener('wheel', onWheel, { passive: false })
    return () => s.removeEventListener('wheel', onWheel)
  }, [zoomAt])

  // Touch and mouse: one pointer pans a zoomed image, two pinch.
  const pointers = useRef(new Map<number, { x: number; y: number }>())
  const last = useRef<{ x: number; y: number; dist: number } | null>(null)
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return
    gesture.current = e.target === img.current
    stage.current?.setPointerCapture(e.pointerId)
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    last.current = null
    setSmooth(false)
  }
  const onPointerMove = (e: React.PointerEvent) => {
    if (!pointers.current.has(e.pointerId)) return
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    const ps = [...pointers.current.values()]
    const cx = ps.reduce((s, p) => s + p.x, 0) / ps.length
    const cy = ps.reduce((s, p) => s + p.y, 0) / ps.length
    const dist = ps.length > 1 ? Math.hypot(ps[0].x - ps[1].x, ps[0].y - ps[1].y) : 0
    const prev = last.current
    last.current = { x: cx, y: cy, dist }
    if (!prev) return
    const v = viewRef.current
    if (ps.length > 1 && prev.dist > 0) {
      gesture.current = true
      const [px, py] = fromStage(cx, cy)
      zoomAt(v.z * (dist / prev.dist), px, py)
    } else if (v.z > 1 && (cx !== prev.x || cy !== prev.y)) {
      gesture.current = true
      setView(clamp(v.z, v.x + cx - prev.x, v.y + cy - prev.y))
    }
  }
  const onPointerUp = (e: React.PointerEvent) => {
    pointers.current.delete(e.pointerId)
    last.current = null
  }

  const atFit = view.z <= 1.001
  const zoom: Zoom = {
    percent: view.z * fitRatio * 100,
    atFit,
    atMax: view.z >= maxZ - 0.001,
    in: () => (setSmooth(true), zoomAt(view.z * STEP)),
    out: () => (setSmooth(true), zoomAt(view.z / STEP)),
    fit: () => (setSmooth(true), setView({ z: 1, x: 0, y: 0 })),
  }
  const sharp = view.z * fitRatio > 1.001

  return (
    <>
      {children(zoom)}
      <div
        ref={stage}
        className="relative flex min-h-0 flex-1 touch-none items-center justify-center overflow-hidden px-16 pb-10 select-none"
        style={{ cursor: atFit ? 'zoom-in' : pointers.current.size ? 'grabbing' : 'grab' }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onDoubleClick={(e) => {
          e.stopPropagation()
          setSmooth(true)
          if (!atFit) return setView({ z: 1, x: 0, y: 0 })
          // To 100 %; an image already shown at its natural size goes to 2×.
          const [px, py] = fromStage(e.clientX, e.clientY)
          zoomAt(fitRatio < 0.99 ? 1 / fitRatio : 2, px, py)
        }}
      >
        <AnimatePresence mode="wait">
          <motion.img
            ref={img}
            key={image.id}
            src={image.url}
            alt={image.name}
            draggable={false}
            onLoad={measure}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={(e) => e.stopPropagation()}
            className="max-h-full max-w-full rounded-lg object-contain shadow-2xl"
            style={{
              transform: `translate(${view.x}px, ${view.y}px) scale(${view.z})`,
              transition: smooth ? 'transform 160ms cubic-bezier(0.22, 1, 0.36, 1)' : 'none',
              imageRendering: sharp ? 'pixelated' : 'auto',
              borderRadius: atFit ? undefined : 0,
            }}
          />
        </AnimatePresence>
      </div>
    </>
  )
}
