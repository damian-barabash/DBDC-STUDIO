import { lazy, Suspense, useEffect, useState } from 'react'
import { Route, Routes, useLocation } from 'react-router-dom'
import type { Session } from '@supabase/supabase-js'
import { supabase } from './lib/supabase'
import type { Lang, Profile } from './lib/types'
import { detectLang, I18nProvider, useI18n } from './i18n'
import { StoreProvider, useStore } from './lib/store'
import { Preloader, VulykLogo } from './components/Logo'
import { ConfirmProvider, ToastProvider } from './components/ui'
import { PinProvider } from './components/Pin'
import { Shell } from './components/Shell'
import { Login, FirstRun } from './pages/Auth'
import { Dashboard } from './pages/Dashboard'

const AccountPage = lazy(() => import('./pages/Account'))
const PostPage = lazy(() => import('./pages/Post'))
const Compose = lazy(() => import('./pages/Compose'))
const Posts = lazy(() => import('./pages/Posts'))
const Calendar = lazy(() => import('./pages/Calendar'))
const Reports = lazy(() => import('./pages/Reports'))
const Journal = lazy(() => import('./pages/Journal'))
const Settings = lazy(() => import('./pages/Settings'))
const Inbox = lazy(() => import('./pages/Inbox'))

const MIN_INTRO = 1500 // прелоадер успевает показать анимацию логотипа целиком

export function App() {
  const [session, setSession] = useState<Session | null | undefined>(undefined)
  const [profile, setProfile] = useState<Profile | null | undefined>(undefined)
  const [hasPin, setHasPin] = useState(false)
  const [introDone, setIntroDone] = useState(false)
  const [lang, setLang] = useState<Lang>(detectLang)

  useEffect(() => {
    const timer = setTimeout(() => setIntroDone(true), MIN_INTRO)
    supabase.auth.getSession().then(({ data }) => setSession(data.session))
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => setSession(s))
    return () => { clearTimeout(timer); sub.subscription.unsubscribe() }
  }, [])

  const loadProfile = async (uid: string) => {
    const [{ data: p }, { data: pinState }] = await Promise.all([
      supabase.from('profiles').select('id,email,display_name,lang,is_owner,must_change_password,created_at').eq('id', uid).maybeSingle(),
      supabase.rpc('my_pin_state'),
    ])
    setProfile((p as Profile) ?? null)
    setHasPin(!!pinState?.has_pin)
    if (p?.lang) { setLang(p.lang); try { localStorage.setItem('vulyk.lang', p.lang) } catch { /* noop */ } }
  }

  useEffect(() => {
    if (session === undefined) return
    if (!session) { setProfile(null); return }
    loadProfile(session.user.id)
  }, [session?.user.id]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { document.documentElement.lang = lang }, [lang])

  const loading = !introDone || session === undefined || (session && profile === undefined)

  return (
    <I18nProvider lang={lang}>
      <ToastProvider>
        {loading ? <Preloader /> : !session ? (
          <Login lang={lang} setLang={(l) => { setLang(l); try { localStorage.setItem('vulyk.lang', l) } catch { /* noop */ } }} />
        ) : !profile ? (
          <NotAdmin />
        ) : profile.must_change_password || !hasPin ? (
          <FirstRun profile={profile} hasPin={hasPin} onDone={() => loadProfile(profile.id)} />
        ) : (
          <StoreProvider me={profile}>
            <LangSync setLang={setLang} />
            <PinProvider>
              <ConfirmGate />
            </PinProvider>
          </StoreProvider>
        )}
      </ToastProvider>
    </I18nProvider>
  )
}

function LangSync({ setLang }: { setLang: (l: Lang) => void }) {
  const { me } = useStore()
  useEffect(() => { setLang(me.lang); try { localStorage.setItem('vulyk.lang', me.lang) } catch { /* noop */ } }, [me.lang, setLang])
  return null
}

function ConfirmGate() {
  const { t } = useI18n()
  return <ConfirmProvider labels={{ ok: t.common.confirm, cancel: t.common.cancel }}><Panel /></ConfirmProvider>
}

function NotAdmin() {
  const { t } = useI18n()
  return (
    <div className="auth-screen">
      <div className="auth-card" style={{ textAlign: 'center' }}>
        <div className="logo-wrap"><VulykLogo mode="idle" color="#171617" /></div>
        <p className="sub">{t.errors.forbidden}</p>
        <button className="btn btn-dark btn-block" onClick={() => supabase.auth.signOut()}>{t.auth.signOut}</button>
      </div>
    </div>
  )
}

function Panel() {
  const { t } = useI18n()
  const { accountById } = useStore()
  const loc = useLocation()
  const p = loc.pathname
  const crumb =
    p === '/' ? t.nav.dashboard
      : p.startsWith('/account/') ? (accountById.get(p.split('/')[2])?.handle ?? t.nav.accounts)
      : p.startsWith('/post/') ? t.posts.open
      : p.startsWith('/inbox') ? t.nav.inbox
      : p.startsWith('/compose') ? t.compose.title
      : p.startsWith('/posts') ? t.nav.posts
      : p.startsWith('/calendar') ? t.nav.calendar
      : p.startsWith('/reports') ? t.nav.reports
      : p.startsWith('/journal') ? t.nav.journal
      : p.startsWith('/settings') ? t.nav.settings : ''
  return (
    <Shell crumb={crumb}>
      <Suspense fallback={<PageLoader />}>
        <Routes location={loc}>
          <Route path="/" element={<Dashboard />} />
          <Route path="/account/:id" element={<AccountPage />} />
          <Route path="/post/:id" element={<PostPage />} />
          <Route path="/compose" element={<Compose />} />
          <Route path="/compose/:id" element={<Compose />} />
          <Route path="/inbox" element={<Inbox />} />
          <Route path="/posts" element={<Posts />} />
          <Route path="/calendar" element={<Calendar />} />
          <Route path="/reports" element={<Reports />} />
          <Route path="/journal" element={<Journal />} />
          <Route path="/settings" element={<Settings />} />
          <Route path="*" element={<Dashboard />} />
        </Routes>
      </Suspense>
    </Shell>
  )
}

export function PageLoader() {
  return (
    <div style={{ display: 'grid', placeItems: 'center', minHeight: '50vh' }}>
      <div style={{ width: 54, height: 54 }}><VulykLogo mode="intro" loop color="#171617" /></div>
    </div>
  )
}
