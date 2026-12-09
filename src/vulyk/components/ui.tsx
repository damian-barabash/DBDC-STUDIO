import {
  createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState,
  type ReactNode, type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import { AnimatePresence, animate, motion, useMotionValue, useTransform } from 'motion/react'
import { I } from './Icons'

/* ───────── Откуда открылось окно ─────────
   Запоминаем прямоугольник последнего нажатого элемента, чтобы окно «вырастало» из него,
   а не появлялось из ниоткуда. */
let lastOrigin: { rect: DOMRect; at: number } | null = null
if (typeof document !== 'undefined') {
  document.addEventListener('pointerdown', (e) => {
    const el = (e.target as HTMLElement | null)?.closest('button, a, [data-origin], .card, tr, .cal-chip, .acc-row')
    if (el) lastOrigin = { rect: el.getBoundingClientRect(), at: Date.now() }
  }, true)
}
function takeOrigin() {
  if (lastOrigin && Date.now() - lastOrigin.at < 1500) return lastOrigin.rect
  return null
}

const spring = { type: 'spring' as const, stiffness: 420, damping: 34, mass: 0.9 }

export function Modal({ open, onClose, children, wide, label }: {
  open: boolean
  onClose: () => void
  children: ReactNode
  wide?: boolean
  label?: string
}) {
  const [from, setFrom] = useState<{ x: number; y: number } | null>(null)
  useLayoutEffect(() => {
    if (!open) return
    const r = takeOrigin()
    setFrom(r ? { x: r.left + r.width / 2 - window.innerWidth / 2, y: r.top + r.height / 2 - window.innerHeight / 2 } : { x: 0, y: 24 })
  }, [open])
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])
  const o = from ?? { x: 0, y: 24 }
  return createPortal(
    <AnimatePresence>
      {open && (
        <>
          <motion.div className="overlay" key="ov" onClick={onClose}
            initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.2 }} />
          <div className="modal-layer" key="ml">
            <motion.div
              className={`modal${wide ? ' wide' : ''}`}
              role="dialog" aria-modal="true" aria-label={label}
              initial={{ opacity: 0, x: o.x, y: o.y, scale: 0.35 }}
              animate={{ opacity: 1, x: 0, y: 0, scale: 1 }}
              exit={{ opacity: 0, x: o.x, y: o.y, scale: 0.35, transition: { duration: 0.22, ease: [0.4, 0, 1, 1] } }}
              transition={spring}
            >
              {children}
            </motion.div>
          </div>
        </>
      )}
    </AnimatePresence>,
    document.body,
  )
}

/** Выпадающее меню, привязанное к элементу: раскрывается от него */
export function Popover({ anchor, open, onClose, children, align = 'start', width }: {
  anchor: RefObject<HTMLElement | null>
  open: boolean
  onClose: () => void
  children: ReactNode
  align?: 'start' | 'end'
  width?: number
}) {
  const [pos, setPos] = useState<{ top: number; left?: number; right?: number; origin: string } | null>(null)
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (!open || !anchor.current) return
    const r = anchor.current.getBoundingClientRect()
    const below = window.innerHeight - r.bottom > 260 || r.top < 260
    const top = below ? r.bottom + 6 : Math.max(8, r.top - 6)
    if (align === 'end') setPos({ top, right: Math.max(8, window.innerWidth - r.right), origin: below ? 'top right' : 'bottom right' })
    else setPos({ top, left: Math.min(r.left, window.innerWidth - (width ?? 220) - 8), origin: below ? 'top left' : 'bottom left' })
  }, [open, anchor, align, width])
  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => {
      if (ref.current?.contains(e.target as Node) || anchor.current?.contains(e.target as Node)) return
      onClose()
    }
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    document.addEventListener('pointerdown', onDown)
    window.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('pointerdown', onDown); window.removeEventListener('keydown', onKey) }
  }, [open, onClose, anchor])
  return createPortal(
    <AnimatePresence>
      {open && pos && (
        <motion.div
          ref={ref}
          className="popover"
          style={{ top: pos.top, left: pos.left, right: pos.right, transformOrigin: pos.origin, width, translateY: pos.origin.startsWith('bottom') ? '-100%' : 0 }}
          initial={{ opacity: 0, scale: 0.92, y: pos.origin.startsWith('top') ? -6 : 6 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.95, transition: { duration: 0.12 } }}
          transition={{ type: 'spring', stiffness: 520, damping: 34 }}
        >
          {children}
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  )
}

/* ───────── Тосты ───────── */
type Toast = { id: number; text: string; kind: 'ok' | 'err' }
const ToastCtx = createContext<(text: string, kind?: 'ok' | 'err') => void>(() => {})
export const useToast = () => useContext(ToastCtx)

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Toast[]>([])
  const push = useCallback((text: string, kind: 'ok' | 'err' = 'ok') => {
    const id = Date.now() + Math.random()
    setItems((x) => [...x, { id, text, kind }])
    setTimeout(() => setItems((x) => x.filter((t) => t.id !== id)), kind === 'err' ? 5200 : 3200)
  }, [])
  return (
    <ToastCtx.Provider value={push}>
      {children}
      {createPortal(
        <div className="toasts" aria-live="polite">
          <AnimatePresence initial={false}>
            {items.map((t) => (
              <motion.div key={t.id} layout className={`toast${t.kind === 'err' ? ' err' : ''}`}
                initial={{ opacity: 0, y: 20, scale: 0.95 }} animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, x: 40, transition: { duration: 0.18 } }} transition={spring}>
                {t.kind === 'err' ? <I.alert /> : <I.check />}
                <span>{t.text}</span>
              </motion.div>
            ))}
          </AnimatePresence>
        </div>,
        document.body,
      )}
    </ToastCtx.Provider>
  )
}

/* ───────── Мелочи ───────── */
export function Switch({ on, onChange, disabled, label }: { on: boolean; onChange: (v: boolean) => void; disabled?: boolean; label?: string }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} className={`switch${on ? ' on' : ''}`} onClick={() => onChange(!on)} />
}

export function Segmented<T extends string>({ value, options, onChange, id }: {
  value: T
  options: { value: T; label: ReactNode }[]
  onChange: (v: T) => void
  id: string
}) {
  return (
    <div className="segmented" role="tablist">
      {options.map((o) => (
        <button key={o.value} type="button" role="tab" aria-selected={value === o.value} className={value === o.value ? 'on' : ''} onClick={() => onChange(o.value)}>
          {value === o.value && <motion.span layoutId={`seg-${id}`} className="seg-pill" transition={{ type: 'spring', stiffness: 500, damping: 38 }} />}
          {o.label}
        </button>
      ))}
    </div>
  )
}

/** Число, которое «докручивается» до значения */
export function CountUp({ value, format }: { value: number; format: (n: number) => string }) {
  const mv = useMotionValue(0)
  const text = useTransform(mv, (v) => format(Math.round(v)))
  const first = useRef(true)
  useEffect(() => {
    const c = animate(mv, value, { duration: first.current ? 1.1 : 0.6, ease: [0.22, 1, 0.36, 1] })
    first.current = false
    return c.stop
  }, [value, mv])
  return <motion.span>{text}</motion.span>
}

/** Появление блоков страницы по очереди */
export const stagger = {
  container: { hidden: {}, show: { transition: { staggerChildren: 0.045, delayChildren: 0.02 } } },
  item: {
    hidden: { opacity: 0, y: 12 },
    show: { opacity: 1, y: 0, transition: { type: 'spring' as const, stiffness: 380, damping: 32 } },
  },
}

export function initials(name: string) {
  const parts = name.replace(/@.*/, '').split(/[\s._-]+/).filter(Boolean)
  return ((parts[0]?.[0] ?? '?') + (parts[1]?.[0] ?? '')).toUpperCase()
}

export function downloadFile(name: string, content: string, mime = 'text/csv;charset=utf-8') {
  const blob = new Blob(['﻿' + content], { type: mime })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/* ───────── Подтверждение (вместо window.confirm) ───────── */
type ConfirmReq = { text: string; danger?: boolean; ok?: string; resolve: (v: boolean) => void }
const ConfirmCtx = createContext<(text: string, opts?: { danger?: boolean; ok?: string }) => Promise<boolean>>(async () => false)
export const useConfirm = () => useContext(ConfirmCtx)

export function ConfirmProvider({ children, labels }: { children: ReactNode; labels: { ok: string; cancel: string } }) {
  const [req, setReq] = useState<ConfirmReq | null>(null)
  const ask = useCallback((text: string, opts: { danger?: boolean; ok?: string } = {}) =>
    new Promise<boolean>((resolve) => setReq({ text, ...opts, resolve })), [])
  const done = (v: boolean) => { req?.resolve(v); setReq(null) }
  return (
    <ConfirmCtx.Provider value={ask}>
      {children}
      <Modal open={!!req} onClose={() => done(false)}>
        <p style={{ margin: '4px 0 0', fontSize: 15 }}>{req?.text}</p>
        <div className="modal-foot">
          <button className="btn btn-ghost" onClick={() => done(false)}>{labels.cancel}</button>
          <button className={`btn ${req?.danger ? 'btn-danger' : 'btn-dark'}`} autoFocus onClick={() => done(true)}>{req?.ok ?? labels.ok}</button>
        </div>
      </Modal>
    </ConfirmCtx.Provider>
  )
}
