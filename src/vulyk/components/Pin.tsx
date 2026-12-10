import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { motion, useAnimationControls } from 'motion/react'
import { adminAction, ApiError } from '../lib/api'
import { useI18n } from '../i18n'
import { Modal } from './ui'
import { I } from './Icons'

/** Ввод 4 цифр: точки + клавиатура, плюс ввод с физической клавиатуры */
export function PinPad({ onComplete, busy, error, shakeKey, ok, note }: {
  onComplete: (pin: string) => void
  busy?: boolean
  error?: string
  shakeKey?: number
  /** PIN принят — точки становятся зелёными */
  ok?: boolean
  /** подпись под точками во время проверки */
  note?: string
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
      <motion.div className={`pin-dots${busy ? ' busy' : ''}${ok ? ' ok' : ''}`} animate={controls}>
        {[0, 1, 2, 3].map((i) => (
          <motion.i key={i} className={i < pin.length || ok ? 'on' : ''}
            animate={busy ? { y: [0, -7, 0], scale: [1, 1.15, 1] } : ok ? { scale: [1, 1.35, 1] } : { y: 0, scale: 1 }}
            transition={busy ? { duration: 0.7, repeat: Infinity, delay: i * 0.11, ease: 'easeInOut' } : ok ? { duration: 0.35, delay: i * 0.05 } : { duration: 0.15 }} />
        ))}
      </motion.div>
      <div className="pin-note" aria-live="polite">{busy || ok ? note : ''}</div>
      <div className={`pin-pad${busy || ok ? ' dim' : ''}`}>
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
  const [ok, setOk] = useState(false)
  const [slow, setSlow] = useState(false)

  const run = useCallback(<T,>(action: string, payload: Record<string, unknown> = {}) =>
    new Promise<T>((resolve, reject) => {
      setError('')
      setOk(false)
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
    setSlow(false)
    // долгие действия (публикация видео и т.п.) — меняем подпись, чтобы было видно, что работа идёт
    const slowTimer = setTimeout(() => setSlow(true), 1500)
    try {
      const res = await adminAction(pending.action, pin, pending.payload)
      clearTimeout(slowTimer)
      setBusy(false)
      setOk(true)
      await new Promise((r) => setTimeout(r, 480))
      pending.resolve(res)
      setPending(null)
      setOk(false)
    } catch (e) {
      clearTimeout(slowTimer)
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
          <motion.div className={`kpi-ico pin-ico${ok ? ' ok' : ''}`} style={{ width: 44, height: 44, borderRadius: 14, margin: '0 auto 12px' }}
            animate={busy ? { rotate: [0, -8, 8, 0] } : ok ? { scale: [1, 1.12, 1] } : { rotate: 0, scale: 1 }}
            transition={busy ? { duration: 1.1, repeat: Infinity, ease: 'easeInOut' } : { duration: 0.35 }}>
            {ok ? <I.check /> : <I.lock />}
          </motion.div>
          <h2>{t.pin.title}</h2>
          <p className="sub" style={{ marginBottom: 6 }}>{t.pin.subtitle}</p>
        </div>
        <PinPad onComplete={submit} busy={busy} error={error} shakeKey={shake} ok={ok} note={ok ? t.pin.ok : slow ? t.pin.working : t.pin.checking} />
        <p className="pin-hint">{t.pin.forgot}</p>
      </Modal>
    </PinCtx.Provider>
  )
}
