import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { AnimatePresence, motion } from 'motion/react'
import { supabase } from '../lib/supabase'
import { ApiError, syncNow } from '../lib/api'
import { LANG_NAMES, useI18n } from '../i18n'
import { useStore } from '../lib/store'
import { PLATFORMS, type Account, type Lang } from '../lib/types'
import { I, Plat } from '../components/Icons'
import { Modal, Switch, initials, stagger, useConfirm, useToast } from '../components/ui'
import { PinPad, usePin } from '../components/Pin'
import { errText } from '../components/Shell'

const ESCENDO_APP = 'https://app.escendo.co'
const TABS = ['profile', 'admins', 'accounts', 'publishing', 'ai', 'security'] as const
type Tab = (typeof TABS)[number]

function useAction() {
  const i18n = useI18n()
  const toast = useToast()
  const pin = usePin()
  return useCallback(async <T,>(action: string, payload: Record<string, unknown> = {}, ok?: string): Promise<T | null> => {
    try {
      const r = await pin<T>(action, payload)
      if (ok) toast(ok)
      return r
    } catch (e) {
      if (!(e instanceof ApiError && e.code === 'cancelled')) toast(errText(e, i18n), 'err')
      return null
    }
  }, [pin, toast, i18n])
}

export default function Settings() {
  const { t } = useI18n()
  const [params, setParams] = useSearchParams()
  const tab: Tab = (TABS as readonly string[]).includes(params.get('tab') ?? '') ? (params.get('tab') as Tab) : 'profile'
  return (
    <motion.div variants={stagger.container} initial="hidden" animate="show">
      <motion.div className="page-head" variants={stagger.item}><div><h1>{t.settings.title}</h1></div></motion.div>
      <motion.div className="tabs-line" variants={stagger.item}>
        <div className="segmented">
          {TABS.map((k) => (
            <button key={k} className={tab === k ? 'on' : ''} onClick={() => setParams({ tab: k })}>
              {tab === k && <motion.span layoutId="seg-settings" className="seg-pill" transition={{ type: 'spring', stiffness: 500, damping: 38 }} />}
              {t.settings.tabs[k]}
            </button>
          ))}
        </div>
      </motion.div>
      <AnimatePresence mode="wait">
        <motion.div key={tab} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6, transition: { duration: 0.1 } }}>
          {tab === 'profile' && <Profile />}
          {tab === 'admins' && <Admins />}
          {tab === 'accounts' && <Accounts />}
          {tab === 'publishing' && <Publishing />}
          {tab === 'ai' && <Ai />}
          {tab === 'security' && <Security />}
        </motion.div>
      </AnimatePresence>
    </motion.div>
  )
}

/* ───────────── Профиль ───────────── */
function Profile() {
  const i18n = useI18n()
  const { t } = i18n
  const store = useStore()
  const toast = useToast()
  const run = useAction()
  const [name, setName] = useState(store.me.display_name ?? '')
  const [p1, setP1] = useState('')
  const [p2, setP2] = useState('')
  const [pinOpen, setPinOpen] = useState(false)
  const [first, setFirst] = useState<string | null>(null)
  const [pinErr, setPinErr] = useState('')
  const [shake, setShake] = useState(0)

  async function saveProfile(patch: { display_name?: string | null; lang?: Lang }) {
    const { error } = await supabase.from('profiles').update(patch).eq('id', store.me.id)
    if (error) toast(errText(error, i18n), 'err')
    else { await store.reload(['me', 'admins']); toast(t.common.saved) }
  }
  async function changePassword() {
    if (p1.length < 10) return toast(t.auth.passwordShort, 'err')
    if (p1 !== p2) return toast(t.auth.passwordsDiffer, 'err')
    if (!(await run('verify'))) return
    const { error } = await supabase.auth.updateUser({ password: p1 })
    if (error) return toast(error.message, 'err')
    setP1(''); setP2('')
    toast(t.settings.passwordChanged)
  }
  async function newPinEntered(pin: string) {
    if (!first) { setFirst(pin); setPinErr(''); return }
    if (pin !== first) { setFirst(null); setPinErr(t.auth.pinsDiffer); setShake((s) => s + 1); return }
    setPinOpen(false)
    setFirst(null)
    await run('change_pin', { new_pin: pin }, t.settings.pinChanged)
  }

  return (
    <div className="grid row-1-1">
      <div className="card">
        <div className="card-head"><div><h3><I.users />{t.topbar.profile}</h3></div></div>
        <div className="hstack" style={{ marginBottom: 16 }}>
          <span className="avatar">{initials(store.me.display_name || store.me.email)}</span>
          <div><b>{store.me.display_name || store.me.email}</b><div className="muted small">{store.me.email}</div></div>
        </div>
        <div className="stack">
          <label className="field"><span>{t.settings.name}</span>
            <div className="hstack" style={{ flexWrap: 'nowrap' }}>
              <input className="input" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
              <button className="btn btn-light" disabled={name === (store.me.display_name ?? '')} onClick={() => saveProfile({ display_name: name.trim() || null })}>{t.common.save}</button>
            </div>
          </label>
          <label className="field"><span>{t.settings.language}</span>
            <select className="select" value={store.me.lang} onChange={(e) => saveProfile({ lang: e.target.value as Lang })}>
              {(Object.keys(LANG_NAMES) as Lang[]).map((l) => <option key={l} value={l}>{LANG_NAMES[l]}</option>)}
            </select>
          </label>
        </div>
      </div>
      <div className="stack">
        <div className="card">
          <div className="card-head"><div><h3><I.key />{t.settings.changePassword}</h3></div></div>
          <div className="stack" style={{ gap: 10 }}>
            <input className="input" type="password" autoComplete="new-password" placeholder={t.auth.newPassword} value={p1} onChange={(e) => setP1(e.target.value)} />
            <input className="input" type="password" autoComplete="new-password" placeholder={t.auth.repeatPassword} value={p2} onChange={(e) => setP2(e.target.value)} />
            <div><button className="btn btn-dark" disabled={!p1 || !p2} onClick={changePassword}><I.lock />{t.settings.changePassword}</button></div>
          </div>
        </div>
        <div className="card">
          <div className="set-row" style={{ paddingTop: 0 }}>
            <div><b>{t.settings.changePin}</b><div className="muted small">{t.auth.setPinText}</div></div>
            <button className="btn btn-light" onClick={() => { setFirst(null); setPinErr(''); setPinOpen(true) }}><I.lock />{t.settings.changePin}</button>
          </div>
        </div>
      </div>
      <Modal open={pinOpen} onClose={() => setPinOpen(false)} label={t.settings.newPin}>
        <h2 style={{ textAlign: 'center' }}>{first ? t.auth.repeatPin : t.settings.newPin}</h2>
        <p className="sub" style={{ textAlign: 'center' }}>{t.auth.setPinText}</p>
        <PinPad key={first ? 'b' : 'a'} onComplete={newPinEntered} error={pinErr} shakeKey={shake} />
      </Modal>
    </div>
  )
}

/* ───────────── Админы ───────────── */
function Admins() {
  const { t, fill, date } = useI18n()
  const store = useStore()
  const run = useAction()
  const confirm = useConfirm()
  const toast = useToast()
  const [open, setOpen] = useState(false)
  const [email, setEmail] = useState('')
  const [name, setName] = useState('')
  const [lang, setLang] = useState<Lang>('ru')
  const [secret, setSecret] = useState<{ email: string; password: string } | null>(null)

  async function add() {
    setOpen(false)
    const r = await run<{ temp_password: string }>('add_admin', { email, display_name: name, lang })
    if (r) { setSecret({ email, password: r.temp_password }); setEmail(''); setName(''); store.reload(['admins']) }
  }
  async function resetPassword(id: string, mail: string) {
    const r = await run<{ temp_password: string }>('reset_admin_password', { user_id: id })
    if (r) setSecret({ email: mail, password: r.temp_password })
  }

  return (
    <div className="card">
      <div className="card-head">
        <div><h3><I.users />{t.settings.admins}</h3></div>
        <button className="btn btn-dark btn-sm" onClick={() => setOpen(true)}><I.plus />{t.settings.addAdmin}</button>
      </div>
      <div className="list">
        {store.admins.map((a) => (
          <div key={a.id} className="list-row">
            <span className="avatar sm">{initials(a.display_name || a.email)}</span>
            <span className="main-col">
              <b>{a.display_name || a.email} {a.id === store.me.id && <span className="pill" style={{ marginLeft: 6 }}>{t.settings.you}</span>} {a.is_owner && <span className="pill dark" style={{ marginLeft: 4 }}>{t.settings.owner}</span>}</b>
              <span>{a.email} · {date(a.created_at, { day: 'numeric', month: 'short', year: 'numeric' })}{a.has_pin === false && ` · ${t.settings.noPinYet}`}</span>
            </span>
            {a.id !== store.me.id && (
              <span className="hstack" style={{ gap: 6 }}>
                <button className="btn btn-ghost btn-xs" onClick={() => run('reset_admin_pin', { user_id: a.id }, t.common.done).then(() => store.reload(['admins']))}>{t.settings.resetPin}</button>
                <button className="btn btn-ghost btn-xs" onClick={() => resetPassword(a.id, a.email)}>{t.settings.resetPassword}</button>
                {!a.is_owner && <button className="btn btn-danger btn-xs" onClick={async () => {
                  if (await confirm(fill(t.settings.removeConfirm, { email: a.email }), { danger: true, ok: t.common.delete })) {
                    if (await run('remove_admin', { user_id: a.id }, t.common.done)) store.reload(['admins'])
                  }
                }}>{t.common.delete}</button>}
              </span>
            )}
          </div>
        ))}
      </div>

      <Modal open={open} onClose={() => setOpen(false)} label={t.settings.addAdmin}>
        <h2>{t.settings.addAdmin}</h2>
        <div className="stack" style={{ marginTop: 14 }}>
          <label className="field"><span>{t.settings.adminEmail}</span><input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} /></label>
          <label className="field"><span>{t.settings.name}</span><input className="input" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} /></label>
          <label className="field"><span>{t.settings.language}</span>
            <select className="select" value={lang} onChange={(e) => setLang(e.target.value as Lang)}>
              {(Object.keys(LANG_NAMES) as Lang[]).map((l) => <option key={l} value={l}>{LANG_NAMES[l]}</option>)}
            </select>
          </label>
        </div>
        <div className="modal-foot">
          <button className="btn btn-ghost" onClick={() => setOpen(false)}>{t.common.cancel}</button>
          <button className="btn btn-dark" disabled={!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)} onClick={add}>{t.common.add}</button>
        </div>
      </Modal>
      <Modal open={!!secret} onClose={() => setSecret(null)} label={t.settings.tempPassword}>
        <h2>{t.settings.tempPassword}</h2>
        <p className="sub">{t.settings.tempPasswordText}</p>
        <div className="muted small" style={{ marginBottom: 6 }}>{secret?.email}</div>
        <div className="secret-box">
          <span className="mono" style={{ flex: 1, wordBreak: 'break-all' }}>{secret?.password}</span>
          <button className="btn btn-light btn-xs" onClick={() => { navigator.clipboard.writeText(secret?.password ?? ''); toast(t.common.copied) }}>{t.common.copy}</button>
        </div>
        <div className="modal-foot"><button className="btn btn-dark" onClick={() => setSecret(null)}>{t.common.done}</button></div>
      </Modal>
    </div>
  )
}

/* ───────────── Аккаунты и группы ───────────── */
function Accounts() {
  const i18n = useI18n()
  const { t, fill, compact, rel } = i18n
  const store = useStore()
  const toast = useToast()
  const run = useAction()
  const confirm = useConfirm()
  const nav = useNavigate()
  const [checking, setChecking] = useState(false)
  const [waiting, setWaiting] = useState(false)
  const [ttUrl, setTtUrl] = useState<string | null>(null)
  const [ttBusy, setTtBusy] = useState(false)
  const [newName, setNewName] = useState('')
  const [metaBusy, setMetaBusy] = useState<string | null>(null)
  const [params, setParams] = useSearchParams()
  const known = useRef(new Set(store.accounts.map((a) => a.id)))

  const check = useCallback(async (silent = false) => {
    setChecking(true)
    try {
      await syncNow()
      await store.reload(['accounts', 'alerts', 'settings'])
    } catch (e) { if (!silent) toast(errText(e, i18n), 'err') }
    setChecking(false)
  }, [store, toast, i18n])

  // После перехода в Escendo: проверяем при возвращении во вкладку и раз в 20 секунд
  useEffect(() => {
    if (!waiting) return
    const onFocus = () => check(true)
    window.addEventListener('focus', onFocus)
    const id = setInterval(() => !document.hidden && check(true), 20_000)
    const stop = setTimeout(() => setWaiting(false), 10 * 60_000)
    return () => { window.removeEventListener('focus', onFocus); clearInterval(id); clearTimeout(stop) }
  }, [waiting, check])

  const fresh = store.accounts.filter((a) => !known.current.has(a.id) || Date.now() - new Date(a.first_seen_at).getTime() < 24 * 3600e3)
  useEffect(() => {
    const n = store.accounts.filter((a) => !known.current.has(a.id)).length
    if (n && waiting) { toast(fill(t.settings.found, { n })); setWaiting(false) }
  }, [store.accounts]) // eslint-disable-line react-hooks/exhaustive-deps

  // Возврат после входа через Meta: ?meta=ok|error
  useEffect(() => {
    const m = params.get('meta')
    if (!m) return
    if (m === 'ok') {
      toast(fill(t.settings.metaConnected, { n: params.get('n') ?? '0', added: params.get('added') ?? '0' }))
      store.reload(['accounts', 'inbox'])
    } else {
      toast(fill(t.settings.metaFailed, { reason: params.get('reason') === 'expired' ? t.settings.metaExpired : (params.get('reason') ?? '') }), 'err')
    }
    setParams({ tab: 'accounts' }, { replace: true })
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // Своё приложение Meta: после PIN уходим на страницу входа Facebook / Threads, назад вернёт сервер
  async function connectMeta(platform: 'facebook' | 'threads') {
    setMetaBusy(platform)
    const r = await run<{ url: string }>('connect_account', { platform, return_url: location.origin + location.pathname })
    if (r?.url) location.href = r.url
    else setMetaBusy(null)
  }

  // TikTok через Zernio: получаем ссылку входа (после PIN) и даём открыть её кликом — так браузер не блокирует окно
  async function connectTiktok() {
    setTtBusy(true)
    const r = await run<{ url: string }>('connect_account', { platform: 'tiktok', return_url: location.origin + location.pathname })
    setTtBusy(false)
    if (r?.url) setTtUrl(r.url)
  }
  async function disconnect(a: Account) {
    if (!(await confirm(fill(t.settings.disconnectConfirm, { handle: a.handle }), { danger: true, ok: t.settings.disconnect }))) return
    if (await run('disconnect_account', { account_id: a.id }, t.common.done)) store.reload(['accounts'])
  }

  async function setGroup(accId: string, groupId: string) {
    const { error } = await supabase.from('accounts').update({ group_id: groupId || null }).eq('id', accId)
    if (error) toast(errText(error, i18n), 'err')
    else store.reload(['accounts'])
  }
  async function addGroup() {
    const name = newName.trim()
    if (!name) return
    const { error } = await supabase.from('groups').insert({ name: name.slice(0, 60), sort: (store.groups.at(-1)?.sort ?? 0) + 1 })
    if (error) return toast(errText(error, i18n), 'err')
    setNewName('')
    store.reload(['groups'])
  }
  async function rename(id: string, name: string) {
    const g = store.groups.find((x) => x.id === id)
    if (!g || !name.trim() || name.trim() === g.name) return
    const { error } = await supabase.from('groups').update({ name: name.trim().slice(0, 60) }).eq('id', id)
    if (error) toast(errText(error, i18n), 'err')
    else store.reload(['groups'])
  }

  return (
    <div className="stack">
      <div className="card">
        <div className="card-head">
          <div><h3><I.link />{t.settings.metaTitle}</h3><p>{t.settings.metaText}</p></div>
        </div>
        <div className="grid row-1-1" style={{ gap: 10 }}>
          <div className="ai-box meta-card">
            <div className="hstack" style={{ gap: 6 }}><Plat platform="facebook" /><Plat platform="instagram" /><b style={{ marginLeft: 4 }}>{t.settings.metaFbTitle}</b></div>
            <p className="muted small">{t.settings.metaFbText}</p>
            <button className="btn btn-dark" disabled={!!metaBusy} onClick={() => connectMeta('facebook')}>
              {metaBusy === 'facebook' ? <motion.span animate={{ rotate: 360 }} transition={{ repeat: Infinity, duration: 0.9, ease: 'linear' }} style={{ display: 'grid' }}><I.retry /></motion.span> : <I.link />}{t.settings.metaFbBtn}
            </button>
          </div>
          <div className="ai-box meta-card">
            <div className="hstack" style={{ gap: 6 }}><Plat platform="threads" /><b style={{ marginLeft: 4 }}>{t.settings.metaThTitle}</b></div>
            <p className="muted small">{t.settings.metaThText}</p>
            <button className="btn btn-dark" disabled={!!metaBusy} onClick={() => connectMeta('threads')}>
              {metaBusy === 'threads' ? <motion.span animate={{ rotate: 360 }} transition={{ repeat: Infinity, duration: 0.9, ease: 'linear' }} style={{ display: 'grid' }}><I.retry /></motion.span> : <I.link />}{t.settings.metaThBtn}
            </button>
          </div>
        </div>
        <div className="warn-line" style={{ marginTop: 10 }}><I.info />{t.settings.metaTesters}</div>
      </div>

      <div className="card">
        <div className="card-head">
          <div><h3><I.link />{t.settings.connectTitle}</h3><p>{t.settings.connectText}</p></div>
        </div>
        <div className="ai-box hstack" style={{ justifyContent: 'space-between', marginBottom: 14 }}>
          <span className="hstack" style={{ flexWrap: 'nowrap', alignItems: 'flex-start', flex: '1 1 320px' }}>
            <Plat platform="tiktok" /><span style={{ fontSize: 13 }}>{t.settings.tiktokVia}</span>
          </span>
          {ttUrl ? (
            <a className="btn btn-dark" href={ttUrl} target="_blank" rel="noreferrer noopener" onClick={() => { setWaiting(true); setTtUrl(null) }}><I.external />{t.settings.tiktokLogin}</a>
          ) : (
            <button className="btn btn-dark" disabled={ttBusy} onClick={connectTiktok}><I.link />{t.settings.connectTiktok}</button>
          )}
        </div>
        <div className="steps">
          {[t.settings.step1, t.settings.step2, t.settings.step3].map((s, i) => (
            <motion.div key={i} className="step" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.07 }}>
              <span className="step-n">{i + 1}</span><span>{s}</span>
            </motion.div>
          ))}
        </div>
        <div className="hstack">
          <a className="btn btn-dark" href={ESCENDO_APP} target="_blank" rel="noreferrer noopener" onClick={() => setWaiting(true)}><I.external />{t.settings.openEscendo}</a>
          <button className="btn btn-light" onClick={() => check()} disabled={checking}>
            <motion.span animate={checking ? { rotate: 360 } : { rotate: 0 }} transition={checking ? { repeat: Infinity, duration: 0.9, ease: 'linear' } : {}} style={{ display: 'grid' }}><I.retry /></motion.span>{t.settings.checkNow}
          </button>
          {waiting && <span className="pill"><motion.span className="d" animate={{ opacity: [1, 0.2, 1] }} transition={{ repeat: Infinity, duration: 1.2 }} />{t.settings.waiting}</span>}
          {store.settings.last_sync?.at && <span className="muted small">{fill(t.dash.lastSync, { time: rel(store.settings.last_sync.at) })}</span>}
        </div>
        <div className="divider" />
        <div className="muted small" style={{ marginBottom: 10, fontWeight: 550 }}>{t.settings.requirements}</div>
        <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 10 }}>
          {PLATFORMS.map((p) => (
            <div key={p} className="ai-box hstack" style={{ alignItems: 'flex-start', flexWrap: 'nowrap' }}>
              <Plat platform={p} />
              <span style={{ fontSize: 13 }}><b>{t.platform[p]}</b><br /><span className="muted">{t.settings.req[p]}</span></span>
            </div>
          ))}
        </div>
      </div>

      <div className="grid row-2-1">
        <div className="card">
          <div className="card-head"><div><h3><I.globe />{t.settings.accountsList}</h3></div></div>
          {!store.accounts.length ? <p className="muted">{t.compose.noAccounts}</p> : (
            <div className="table-wrap">
              <table className="tbl">
                <thead><tr><th>{t.nav.accounts}</th><th>{t.account.status}</th><th className="num">{t.dash.followers}</th><th>{t.account.group}</th><th /></tr></thead>
                <tbody>
                  {store.accounts.map((a) => {
                    const warn = /reconnect/i.test(a.status ?? '') || a.status === 'disconnected'
                    return (
                      <tr key={a.id} style={a.hidden ? { opacity: 0.55 } : undefined}>
                        <td>
                          <button className="hstack" style={{ gap: 8, flexWrap: 'nowrap' }} onClick={() => nav(`/account/${a.id}`)}>
                            <Plat platform={a.platform} />{a.display_name || a.handle}
                            <span className="muted small">{a.provider === 'meta' ? 'Meta' : a.provider === 'zernio' ? 'Zernio' : 'Escendo'}</span>
                            {fresh.includes(a) && <span className="pill dark">{t.settings.newAccount}</span>}
                            {a.hidden && <span className="pill">{t.settings.hidden}</span>}
                          </button>
                        </td>
                        <td><span className={`pill${warn ? ' warn' : ''}`}><span className="d" />{/reconnect/i.test(a.status ?? '') ? t.account.reconnect : a.status === 'disconnected' ? t.account.disconnected : t.account.ok}</span></td>
                        <td className="num">{compact(a.followers)}</td>
                        <td>
                          <select className="select" style={{ height: 32, minWidth: 150, fontSize: 13 }} value={a.group_id ?? ''} onChange={(e) => setGroup(a.id, e.target.value)}>
                            <option value="">{t.nav.noGroup}</option>
                            {store.groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
                          </select>
                        </td>
                        <td className="num">
                          <button className="btn btn-ghost btn-xs" onClick={async () => { if (await run('set_account_hidden', { account_id: a.id, hidden: !a.hidden }, t.common.done)) store.reload(['accounts']) }}>
                            {a.hidden ? t.settings.show : t.settings.hide}
                          </button>
                          {(a.provider === 'zernio' || a.provider === 'meta') && a.status !== 'disconnected' && (
                            <button className="btn btn-ghost btn-xs" onClick={() => disconnect(a)}>{t.settings.disconnect}</button>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
        <div className="card">
          <div className="card-head"><div><h3><I.stack />{t.settings.groups}</h3><p>{t.nav.dragHint}</p></div></div>
          <div className="hstack" style={{ flexWrap: 'nowrap', marginBottom: 10 }}>
            <input className="input" placeholder={t.settings.groupName} value={newName} maxLength={60} onChange={(e) => setNewName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && addGroup()} />
            <button className="btn btn-dark" disabled={!newName.trim()} onClick={addGroup}><I.plus /></button>
          </div>
          <div className="list">
            <AnimatePresence initial={false}>
              {store.groups.map((g) => (
                <motion.div key={g.id} className="list-row" layout initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }}>
                  <input className="input sunken" style={{ height: 34 }} defaultValue={g.name} maxLength={60} onBlur={(e) => rename(g.id, e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />
                  <span className="muted small" style={{ whiteSpace: 'nowrap' }}>{store.accounts.filter((a) => a.group_id === g.id).length}</span>
                  <button className="icon-btn" style={{ width: 32, height: 32 }} aria-label={t.nav.deleteGroup} onClick={async () => {
                    if (await confirm(`${t.nav.deleteGroup}: ${g.name}?`, { danger: true, ok: t.common.delete })) {
                      if (await run('delete_group', { group_id: g.id }, t.common.done)) store.reload(['groups', 'accounts'])
                    }
                  }}><I.trash style={{ width: 16, height: 16 }} /></button>
                </motion.div>
              ))}
            </AnimatePresence>
          </div>
        </div>
      </div>
    </div>
  )
}

/* ───────────── Публикация ───────────── */
function Publishing() {
  const { t } = useI18n()
  const store = useStore()
  const run = useAction()
  const on = store.settings.approval_required === true
  return (
    <div className="card" style={{ maxWidth: 720 }}>
      <div className="card-head"><div><h3><I.shield />{t.settings.approvalTitle}</h3><p>{t.settings.approvalText}</p></div></div>
      <div className="set-row" style={{ borderTop: 0, paddingTop: 0 }}>
        <b>{on ? t.settings.approvalOn : t.settings.approvalOff}</b>
        <Switch on={on} label={t.settings.approvalTitle} onChange={async (v) => { if (await run('update_setting', { key: 'approval_required', value: v }, t.common.saved)) store.reload(['settings']) }} />
      </div>
    </div>
  )
}

/* ───────────── ИИ ───────────── */
function Ai() {
  const { t, num } = useI18n()
  const store = useStore()
  const run = useAction()
  const [brand, setBrand] = useState<string>(store.settings.brand_context ?? '')
  const [limit, setLimit] = useState<number>(Number(store.settings.ai_daily_limit ?? 80))
  const [usage, setUsage] = useState<{ calls: number; cached: number; tokens: number; cost: number } | null>(null)

  useEffect(() => {
    const from = new Date(); from.setDate(1); from.setHours(0, 0, 0, 0)
    supabase.from('ai_usage').select('cached,input_tokens,output_tokens,cost_usd').gte('created_at', from.toISOString()).limit(5000).then(({ data }) => {
      const d = data ?? []
      setUsage({
        calls: d.length, cached: d.filter((x) => x.cached).length,
        tokens: d.reduce((s, x) => s + x.input_tokens + x.output_tokens, 0),
        cost: d.reduce((s, x) => s + Number(x.cost_usd), 0),
      })
    })
  }, [])

  return (
    <div className="grid row-2-1">
      <div className="card">
        <div className="card-head"><div><h3><I.sparkle />{t.settings.brandTitle}</h3><p>{t.settings.brandText}</p></div></div>
        <textarea className="textarea" value={brand} maxLength={1500} onChange={(e) => setBrand(e.target.value)} />
        <div className="hstack" style={{ justifyContent: 'space-between', marginTop: 10 }}>
          <span className="muted small">{brand.length} / 1500</span>
          <button className="btn btn-dark" disabled={brand === (store.settings.brand_context ?? '')} onClick={async () => { if (await run('update_setting', { key: 'brand_context', value: brand }, t.common.saved)) store.reload(['settings']) }}>{t.common.save}</button>
        </div>
        <div className="divider" />
        <label className="field"><span>{t.settings.aiLimit}</span>
          <div className="hstack" style={{ flexWrap: 'nowrap' }}>
            <input className="input" type="number" min={0} max={1000} value={limit} onChange={(e) => setLimit(Math.max(0, Math.min(1000, Number(e.target.value) || 0)))} style={{ maxWidth: 140 }} />
            <button className="btn btn-light" disabled={limit === Number(store.settings.ai_daily_limit ?? 80)} onClick={async () => { if (await run('update_setting', { key: 'ai_daily_limit', value: limit }, t.common.saved)) store.reload(['settings']) }}>{t.common.save}</button>
          </div>
        </label>
      </div>
      <div className="card">
        <div className="card-head"><div><h3><I.chart />{t.settings.aiUsage}</h3><p>{t.settings.aiModel}</p></div></div>
        {usage && (
          <div className="grid" style={{ gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <div className="ai-box"><div className="muted small">{t.settings.aiCalls}</div><div className="kpi-val" style={{ fontSize: 22, marginTop: 6 }}>{num(usage.calls)}</div></div>
            <div className="ai-box"><div className="muted small">{t.settings.aiCachedCalls}</div><div className="kpi-val" style={{ fontSize: 22, marginTop: 6 }}>{num(usage.cached)}</div></div>
            <div className="ai-box"><div className="muted small">{t.settings.aiTokens}</div><div className="kpi-val" style={{ fontSize: 22, marginTop: 6 }}>{num(usage.tokens)}</div></div>
            <div className="ai-box"><div className="muted small">{t.settings.aiCost}</div><div className="kpi-val" style={{ fontSize: 22, marginTop: 6 }}>${usage.cost.toFixed(4)}</div></div>
          </div>
        )}
      </div>
    </div>
  )
}

/* ───────────── Безопасность ───────────── */
function Security() {
  const { t, fill, time } = useI18n()
  const [state, setState] = useState<{ has_pin: boolean; locked_until: string | null; failed: number } | null>(null)
  useEffect(() => { supabase.rpc('my_pin_state').then(({ data }) => setState(data)) }, [])
  const links: [string, string][] = [
    [t.settings.revoke.escendo, ESCENDO_APP],
    [t.settings.revoke.facebook, 'https://www.facebook.com/settings?tab=business_tools'],
    [t.settings.revoke.instagram, 'https://www.instagram.com/accounts/manage_access/'],
    [t.settings.revoke.threads, 'https://www.threads.net/settings'],
    [t.settings.revoke.tiktok, 'https://www.tiktok.com/setting'],
  ]
  return (
    <div className="grid row-1-1">
      <div className="card">
        <div className="card-head"><div><h3><I.lock />{t.settings.pinState}</h3></div></div>
        {state && (
          <p>{state.locked_until ? <span className="pill warn"><span className="d" />{fill(t.settings.pinLocked, { time: time(state.locked_until) })}</span> : <span className="pill dark"><span className="d" />{t.settings.pinOk}</span>}</p>
        )}
        <div className="divider" />
        <button className="btn btn-danger" onClick={() => supabase.auth.signOut({ scope: 'global' })}><I.logout />{t.settings.signOutAll}</button>
      </div>
      <div className="card">
        <div className="card-head"><div><h3><I.shield />{t.settings.emergencyTitle}</h3><p>{t.settings.emergencyText}</p></div></div>
        <div className="list">
          {links.map(([label, href]) => (
            <a key={href} className="list-row click" href={href} target="_blank" rel="noreferrer noopener">
              <span className="main-col"><b>{label}</b></span><I.external style={{ width: 16, height: 16, color: 'var(--muted)' }} />
            </a>
          ))}
        </div>
      </div>
    </div>
  )
}
