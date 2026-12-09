import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { motion, useAnimationControls } from 'motion/react'
import { adminAction, ApiError } from '../lib/api'
import { useI18n } from '../i18n'
import { Modal } from './ui'
import { I } from './Icons'

/** Ввод 4 цифр: точки + клавиатура, плюс ввод с физической клавиатуры */
export function PinPad({ onComplete, busy, error, shakeKey }: {
  onComplete: (pin: string) => void
  busy?: boolean
  error?: string
  shakeKey?: number
}) {
  const [pin, setPin] = useState('')
  const controls = useAnimationControls()
  const pinRef = useRef('')
  pinRef.current = pin

  useEffect(() => {
    if (!shakeKey) return
    setPin('')
    controls.start({ x: [0, -12, 11, -8, 6, -3, 0], transition: { duration: 0.42 } })
  }, [shakeKey, controls])

  const press = useCallback((d: string) => {
    if (busy) return
    const cur = pinRef.current
    if (d === 'del') return setPin(cur.slice(0, -1))
    if (cur.length >= 4) return
    const next = cur + d
    setPin(next)
    if (next.length === 4) setTimeout(() => onComplete(next), 120)
  }, [busy, onComplete])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (/^\d$/.test(e.key)) press(e.key)
      else if (e.key === 'Backspace') press('del')
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [press])

  return (
    <div>
      <motion.div className="pin-dots" animate={controls}>
        {[0, 1, 2, 3].map((i) => <i key={i} className={i < pin.length ? 'on' : ''} />)}
      </motion.div>
      <div className="pin-pad">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', 'del'].map((d, i) =>
          d === '' ? <button key={i} className="blank" tabIndex={-1} aria-hidden /> : (
            <button key={i} type="button" onClick={() => press(d)} disabled={busy} aria-label={d === 'del' ? 'delete' : d}>
              {d === 'del' ? <I.left style={{ width: 20, height: 20, margin: 'auto', display: 'block' }} /> : d}
            </button>
          ))}
      </div>
      <div className="pin-msg">{error}</div>
    </div>
  )
}

type Pending = {
  action: string
  payload: Record<string, unknown>
  resolve: (v: any) => void
  reject: (e: unknown) => void
}

const PinCtx = createContext<<T = Record<string, any>>(action: string, payload?: Record<string, unknown>) => Promise<T>>(
  () => Promise.reject(new Error('PinProvider missing')),
)

/** usePin()(action, payload) — спросит PIN, выполнит действие на сервере и вернёт результат */
export const usePin = () => useContext(PinCtx)

export function PinProvider({ children }: { children: ReactNode }) {
  const { t, fill, time } = useI18n()
  const [pending, setPending] = useState<Pending | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [shake, setShake] = useState(0)

  const run = useCallback(<T,>(action: string, payload: Record<string, unknown> = {}) =>
    new Promise<T>((resolve, reject) => {
      setError('')
      setPending({ action, payload, resolve, reject })
    }), [])

  const close = useCallback(() => {
    if (pending) pending.reject(new ApiError('cancelled'))
    setPending(null)
  }, [pending])

  const submit = useCallback(async (pin: string) => {
    if (!pending) return
    setBusy(true)
    setError('')
    try {
      const res = await adminAction(pending.action, pin, pending.payload)
      pending.resolve(res)
      setPending(null)
    } catch (e) {
      if (e instanceof ApiError && e.code === 'pin_wrong') {
        setError(fill(t.pin.wrong, { n: e.data.left ?? '?' }))
        setShake((s) => s + 1)
      } else if (e instanceof ApiError && e.code === 'pin_locked') {
        setError(fill(t.pin.locked, { time: e.data.locked_until ? time(e.data.locked_until) : '—' }))
        setShake((s) => s + 1)
      } else if (e instanceof ApiError && e.code === 'pin_no_pin') {
        setError(t.pin.noPin)
      } else {
        pending.reject(e)
        setPending(null)
      }
    } finally {
      setBusy(false)
    }
  }, [pending, t, fill, time])

  return (
    <PinCtx.Provider value={run as any}>
      {children}
      <Modal open={!!pending} onClose={close} label={t.pin.title}>
        <div style={{ textAlign: 'center', marginBottom: 14 }}>
          <div className="kpi-ico" style={{ width: 44, height: 44, borderRadius: 14, margin: '0 auto 12px' }}><I.lock /></div>
          <h2>{t.pin.title}</h2>
          <p className="sub" style={{ marginBottom: 6 }}>{t.pin.subtitle}</p>
        </div>
        <PinPad onComplete={submit} busy={busy} error={error} shakeKey={shake} />
        <p className="pin-hint">{t.pin.forgot}</p>
      </Modal>
    </PinCtx.Provider>
  )
}
