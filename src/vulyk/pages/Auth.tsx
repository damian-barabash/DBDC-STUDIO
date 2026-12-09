import { useState, type FormEvent } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { supabase } from '../lib/supabase'
import type { Lang, Profile } from '../lib/types'
import { LANG_NAMES, useI18n } from '../i18n'
import { VulykLogo } from '../components/Logo'
import { PinPad } from '../components/Pin'

const card = {
  initial: { opacity: 0, y: 18, scale: 0.98 },
  animate: { opacity: 1, y: 0, scale: 1 },
  exit: { opacity: 0, y: -12, scale: 0.98 },
  transition: { type: 'spring' as const, stiffness: 340, damping: 30 },
}

export function Login({ lang, setLang }: { lang: Lang; setLang: (l: Lang) => void }) {
  const { t } = useI18n()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setErr('')
    const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password })
    setBusy(false)
    if (error) setErr(t.auth.wrong)
  }

  return (
    <div className="auth-screen">
      <motion.div className="auth-card" {...card}>
        <div className="logo-wrap"><VulykLogo mode="idle" color="#171617" /></div>
        <h1>{t.auth.title}</h1>
        <p className="sub">{t.auth.subtitle}</p>
        <form onSubmit={submit}>
          <label className="field"><span>{t.auth.email}</span>
            <input className="input" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
          <label className="field"><span>{t.auth.password}</span>
            <input className="input" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          </label>
          <div className="auth-err">{err}</div>
          <button className="btn btn-dark btn-block" disabled={busy}>{busy ? t.common.loading : t.auth.signIn}</button>
        </form>
        <div className="lang-switch">
          {(Object.keys(LANG_NAMES) as Lang[]).map((l) => (
            <button key={l} className={l === lang ? 'on' : ''} onClick={() => setLang(l)}>{LANG_NAMES[l]}</button>
          ))}
        </div>
      </motion.div>
    </div>
  )
}

/** Первый вход: свой пароль (если временный) → PIN из 4 цифр */
export function FirstRun({ profile, hasPin, onDone }: { profile: Profile; hasPin: boolean; onDone: () => void }) {
  const { t } = useI18n()
  const [step, setStep] = useState<'password' | 'pin'>(profile.must_change_password ? 'password' : 'pin')
  const [p1, setP1] = useState('')
  const [p2, setP2] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const [firstPin, setFirstPin] = useState<string | null>(null)
  const [shake, setShake] = useState(0)

  async function savePassword(e: FormEvent) {
    e.preventDefault()
    if (p1.length < 10) return setErr(t.auth.passwordShort)
    if (p1 !== p2) return setErr(t.auth.passwordsDiffer)
    setBusy(true)
    const { error } = await supabase.auth.updateUser({ password: p1 })
    if (!error) await supabase.from('profiles').update({ must_change_password: false }).eq('id', profile.id)
    setBusy(false)
    if (error) return setErr(error.message)
    setErr('')
    if (hasPin) onDone()
    else setStep('pin')
  }

  async function pinEntered(pin: string) {
    if (!firstPin) { setFirstPin(pin); setShake(0); setErr(''); return }
    if (pin !== firstPin) { setFirstPin(null); setErr(t.auth.pinsDiffer); setShake((s) => s + 1); return }
    setBusy(true)
    const { error } = await supabase.rpc('set_initial_pin', { p_pin: pin })
    setBusy(false)
    if (error) { setErr(error.message); setFirstPin(null); setShake((s) => s + 1); return }
    onDone()
  }

  return (
    <div className="auth-screen">
      <AnimatePresence mode="wait">
        {step === 'password' ? (
          <motion.div key="pw" className="auth-card" {...card}>
            <div className="logo-wrap"><VulykLogo mode="idle" color="#171617" /></div>
            <h1>{t.auth.newPasswordTitle}</h1>
            <p className="sub">{t.auth.newPasswordText}</p>
            <form onSubmit={savePassword}>
              <label className="field"><span>{t.auth.newPassword}</span>
                <input className="input" type="password" autoComplete="new-password" value={p1} onChange={(e) => setP1(e.target.value)} />
              </label>
              <label className="field"><span>{t.auth.repeatPassword}</span>
                <input className="input" type="password" autoComplete="new-password" value={p2} onChange={(e) => setP2(e.target.value)} />
              </label>
              <div className="auth-err">{err}</div>
              <button className="btn btn-dark btn-block" disabled={busy}>{t.common.next}</button>
            </form>
          </motion.div>
        ) : (
          <motion.div key={'pin' + (firstPin ? '2' : '1')} className="auth-card" {...card}>
            <div className="logo-wrap"><VulykLogo mode="idle" color="#171617" /></div>
            <h1>{firstPin ? t.auth.repeatPin : t.auth.setPinTitle}</h1>
            <p className="sub">{t.auth.setPinText}</p>
            <PinPad onComplete={pinEntered} busy={busy} error={err} shakeKey={shake} />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}
