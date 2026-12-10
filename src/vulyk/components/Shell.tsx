import { useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react'
import { NavLink, useLocation, useNavigate } from 'react-router-dom'
import { AnimatePresence, motion } from 'motion/react'
import { useI18n, type I18n } from '../i18n'
import { useStore, type Store } from '../lib/store'
import { supabase } from '../lib/supabase'
import type { Account, Alert, Group } from '../lib/types'
import { I, Plat } from './Icons'
import { VulykLogo } from './Logo'
import { Popover, initials, useToast } from './ui'
import { usePin } from './Pin'
import { ApiError } from '../lib/api'

export function alertText(a: Alert, s: Store, i: I18n) {
  const acc = a.account_id ? s.accountById.get(a.account_id) : undefined
  const handle = acc ? `${acc.handle}` : a.payload.handle ?? '—'
  switch (a.kind) {
    case 'viral': return i.fill(i.t.alerts.viral, { views: i.compact(a.payload.views), x: Math.round(a.payload.views / Math.max(1, a.payload.median)) })
    case 'drop': return i.fill(i.t.alerts.drop, { handle, cur: i.compact(a.payload.current), prev: i.compact(a.payload.previous) })
    case 'reconnect': return i.fill(i.t.alerts.reconnect, { handle })
    case 'failed': return i.fill(i.t.alerts.failed, { handle, error: a.payload.error ?? '—' })
    case 'tiktok_inbox': return i.fill(i.t.alerts.tiktok_inbox, { handle })
  }
}

export function errText(e: unknown, i: I18n) {
  if (e instanceof ApiError) {
    const s = i.t.errors[e.code]
    if (s) return i.fill(s, { message: e.data.message ?? '' })
    return e.data.message ?? e.code
  }
  const msg = (e as Error)?.message ?? ''
  if (/forbidden/i.test(msg)) return i.t.errors.forbidden
  return msg || i.t.common.error
}

const collapsedKey = 'vulyk.collapsed'
function loadCollapsed(): Set<string> {
  try { return new Set(JSON.parse(localStorage.getItem(collapsedKey) ?? '[]')) } catch { return new Set() }
}

function Sidebar({ open, onNavigate }: { open: boolean; onNavigate: () => void }) {
  const i18n = useI18n()
  const { t } = i18n
  const store = useStore()
  const { groups, visibleAccounts, me } = store
  const nav = useNavigate()
  const loc = useLocation()
  const toast = useToast()
  const pin = usePin()
  const [collapsed, setCollapsed] = useState(loadCollapsed)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [dropTarget, setDropTarget] = useState<string | null>(null)
  const [pending, setPending] = useState(0)
  const addRef = useRef<HTMLButtonElement>(null)
  const [addOpen, setAddOpen] = useState(false)
  const userRef = useRef<HTMLButtonElement>(null)
  const [userOpen, setUserOpen] = useState(false)
  const drag = useRef<{ kind: 'acc' | 'group'; id: string } | null>(null)

  useEffect(() => {
    const load = () => supabase.from('posts').select('id', { count: 'exact', head: true }).eq('status', 'pending_approval').then(({ count }) => setPending(count ?? 0))
    load()
    const id = setInterval(load, 60_000)
    return () => clearInterval(id)
  }, [loc.pathname])

  const toggle = (id: string) => {
    const next = new Set(collapsed)
    next.has(id) ? next.delete(id) : next.add(id)
    setCollapsed(next)
    try { localStorage.setItem(collapsedKey, JSON.stringify([...next])) } catch { /* noop */ }
  }

  const sections = useMemo(() => {
    const list: { group: Group | null; accounts: Account[] }[] = groups.map((g) => ({ group: g, accounts: visibleAccounts.filter((a) => a.group_id === g.id).sort((a, b) => a.sort - b.sort) }))
    const loose = visibleAccounts.filter((a) => !a.group_id || !groups.some((g) => g.id === a.group_id)).sort((a, b) => a.sort - b.sort)
    if (loose.length || !groups.length) list.push({ group: null, accounts: loose })
    return list
  }, [groups, visibleAccounts])

  async function createGroup() {
    setAddOpen(false)
    const sort = (groups.at(-1)?.sort ?? 0) + 1
    const { data, error } = await supabase.from('groups').insert({ name: t.nav.newGroup, sort }).select('*').single()
    if (error) return toast(errText(error, i18n), 'err')
    store.setGroups([...groups, data])
    setRenaming(data.id)
  }

  async function renameGroup(g: Group, name: string) {
    setRenaming(null)
    const n = name.trim()
    if (!n || n === g.name) return
    store.setGroups(groups.map((x) => (x.id === g.id ? { ...x, name: n } : x)))
    const { error } = await supabase.from('groups').update({ name: n.slice(0, 60) }).eq('id', g.id)
    if (error) { toast(errText(error, i18n), 'err'); store.reload(['groups']) }
  }

  async function deleteGroup(g: Group) {
    try {
      await pin('delete_group', { group_id: g.id })
      store.reload(['groups', 'accounts'])
    } catch (e) { if (!(e instanceof ApiError && e.code === 'cancelled')) toast(errText(e, i18n), 'err') }
  }

  // Перетаскивание: аккаунт → группа/позиция, группа → позиция
  function onDragStart(e: DragEvent, kind: 'acc' | 'group', id: string) {
    drag.current = { kind, id }
    e.dataTransfer.effectAllowed = 'move'
    e.dataTransfer.setData('text/plain', id)
  }
  async function dropOnGroup(groupId: string | null, beforeAccId?: string) {
    const d = drag.current
    setDropTarget(null)
    drag.current = null
    if (!d) return
    if (d.kind === 'group') {
      if (!groupId || d.id === groupId) return
      const order = groups.filter((g) => g.id !== d.id)
      const idx = order.findIndex((g) => g.id === groupId)
      order.splice(idx, 0, groups.find((g) => g.id === d.id)!)
      const next = order.map((g, i) => ({ ...g, sort: i + 1 }))
      store.setGroups(next)
      await Promise.all(next.filter((g) => groups.find((o) => o.id === g.id)?.sort !== g.sort).map((g) => supabase.from('groups').update({ sort: g.sort }).eq('id', g.id)))
      return
    }
    const moving = store.accounts.find((a) => a.id === d.id)
    if (!moving) return
    const siblings = store.accounts.filter((a) => (a.group_id ?? null) === groupId && a.id !== d.id).sort((a, b) => a.sort - b.sort)
    const pos = beforeAccId ? Math.max(0, siblings.findIndex((a) => a.id === beforeAccId)) : siblings.length
    siblings.splice(pos, 0, { ...moving, group_id: groupId })
    const changed = siblings.map((a, i) => ({ ...a, sort: i + 1 }))
    const nextAll = store.accounts.map((a) => changed.find((c) => c.id === a.id) ?? a)
    store.setAccounts(nextAll)
    const results = await Promise.all(changed.filter((c) => {
      const o = store.accounts.find((a) => a.id === c.id)!
      return o.sort !== c.sort || (o.group_id ?? null) !== c.group_id
    }).map((c) => supabase.from('accounts').update({ sort: c.sort, group_id: c.group_id }).eq('id', c.id)))
    if (results.some((r) => r.error)) { toast(t.common.error, 'err'); store.reload(['accounts']) }
  }

  const links = [
    { to: '/', icon: I.grid, label: t.nav.dashboard, end: true },
    { to: '/inbox', icon: I.inbox, label: t.nav.inbox, badge: store.inboxUnread },
    { to: '/posts', icon: I.stack, label: t.nav.posts, badge: pending },
    { to: '/calendar', icon: I.calendar, label: t.nav.calendar },
    { to: '/reports', icon: I.chart, label: t.nav.reports },
    { to: '/journal', icon: I.log, label: t.nav.journal },
    { to: '/settings', icon: I.settings, label: t.nav.settings },
  ]
  const name = me.display_name || me.email

  return (
    <aside className={`sidebar${open ? ' open' : ''}`}>
      <div className="brand">
        <span className="brand-mark vlogo-btn"><VulykLogo mode="idle" color="#fff" /></span>
        VULYK
      </div>
      <button className="btn-new" onClick={() => { nav('/compose'); onNavigate() }}>
        <span className="btn-plus"><I.plus /></span>{t.nav.newPost}
      </button>
      <nav className="nav">
        {links.map((l) => (
          <NavLink key={l.to} to={l.to} end={l.end} onClick={onNavigate}>
            {({ isActive }) => (
              <>
                {isActive && <motion.span layoutId="nav-pill" className="nav-pill" transition={{ type: 'spring', stiffness: 480, damping: 38 }} />}
                <l.icon />
                <span>{l.label}</span>
                {!!l.badge && <span className="badge">{l.badge}</span>}
              </>
            )}
          </NavLink>
        ))}
      </nav>

      <div className="side-section">
        <span>{t.nav.accounts}</span>
        <button ref={addRef} className="icon-btn" style={{ width: 26, height: 26 }} onClick={() => setAddOpen((v) => !v)} aria-label={t.common.add}><I.plus style={{ width: 15, height: 15 }} /></button>
        <Popover anchor={addRef} open={addOpen} onClose={() => setAddOpen(false)} width={220}>
          <button className="pop-item" onClick={createGroup}><I.stack />{t.nav.newGroup}</button>
          <button className="pop-item" onClick={() => { setAddOpen(false); nav('/settings?tab=accounts'); onNavigate() }}><I.link />{t.nav.connect}</button>
        </Popover>
      </div>
      <div className="side-scroll">
        {sections.map(({ group, accounts }) => {
          const gid = group?.id ?? 'none'
          const isOpen = !collapsed.has(gid)
          return (
            <div key={gid}>
              <div
                className={`group-head${isOpen ? ' open' : ''}${dropTarget === gid ? ' drop' : ''}`}
                draggable={!!group && renaming !== gid}
                onDragStart={(e) => group && onDragStart(e, 'group', group.id)}
                onDragOver={(e) => { e.preventDefault(); setDropTarget(gid) }}
                onDragLeave={() => setDropTarget((x) => (x === gid ? null : x))}
                onDrop={(e) => { e.preventDefault(); dropOnGroup(group?.id ?? null) }}
                onClick={() => renaming !== gid && toggle(gid)}
                onDoubleClick={() => group && setRenaming(gid)}
              >
                <I.chevron className="ico chev" />
                {renaming === gid && group ? (
                  <input autoFocus defaultValue={group.name} onClick={(e) => e.stopPropagation()}
                    onBlur={(e) => renameGroup(group, e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setRenaming(null) }} />
                ) : (
                  <span className="ellipsis">{group?.name ?? t.nav.noGroup}</span>
                )}
                <span className="count">{accounts.length}</span>
                {group && renaming !== gid && <GroupMenu onRename={() => setRenaming(gid)} onDelete={() => deleteGroup(group)} />}
              </div>
              <AnimatePresence initial={false}>
                {isOpen && (
                  <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }}
                    transition={{ type: 'spring', stiffness: 400, damping: 38 }} style={{ overflow: 'hidden' }}>
                    {accounts.map((a) => (
                      <NavLink key={a.id} to={`/account/${a.id}`} onClick={onNavigate} draggable
                        onDragStart={(e) => onDragStart(e, 'acc', a.id)}
                        onDragOver={(e) => { e.preventDefault(); setDropTarget(a.id) }}
                        onDragLeave={() => setDropTarget((x) => (x === a.id ? null : x))}
                        onDrop={(e) => { e.preventDefault(); e.stopPropagation(); dropOnGroup(a.group_id && groups.some((g) => g.id === a.group_id) ? a.group_id : null, a.id) }}
                        className={({ isActive }) => `acc-row${isActive ? ' active' : ''}${dropTarget === a.id ? ' drop' : ''}`}>
                        <Plat platform={a.platform} />
                        <span className="handle">{a.display_name || a.handle}</span>
                        {/reconnect|disconnected/i.test(a.status ?? '') && <span className="dot-warn" />}
                      </NavLink>
                    ))}
                    {!accounts.length && !group && (
                      <button className="side-add" onClick={() => { nav('/settings?tab=accounts'); onNavigate() }}><I.plus style={{ width: 15, height: 15 }} />{t.nav.connect}</button>
                    )}
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          )
        })}
      </div>

      <button ref={userRef} className="side-user" onClick={() => setUserOpen((v) => !v)}>
        <span className="avatar sm">{initials(name)}</span>
        <span className="who" style={{ textAlign: 'left' }}><b>{name}</b><span>{me.email}</span></span>
        <I.dots style={{ width: 18, height: 18, color: 'var(--muted)' }} />
      </button>
      <Popover anchor={userRef} open={userOpen} onClose={() => setUserOpen(false)} width={220}>
        <button className="pop-item" onClick={() => { setUserOpen(false); nav('/settings?tab=profile'); onNavigate() }}><I.users />{t.topbar.profile}</button>
        <div className="pop-sep" />
        <button className="pop-item danger" onClick={() => supabase.auth.signOut()}><I.logout />{t.auth.signOut}</button>
      </Popover>
    </aside>
  )
}

function GroupMenu({ onRename, onDelete }: { onRename: () => void; onDelete: () => void }) {
  const { t } = useI18n()
  const ref = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  return (
    <>
      <button ref={ref} className="icon-btn" style={{ width: 22, height: 22, borderRadius: 7 }} onClick={(e) => { e.stopPropagation(); setOpen((v) => !v) }} aria-label="menu">
        <I.dots style={{ width: 15, height: 15 }} />
      </button>
      <Popover anchor={ref} open={open} onClose={() => setOpen(false)} width={200}>
        <button className="pop-item" onClick={(e) => { e.stopPropagation(); setOpen(false); onRename() }}><I.pencil />{t.nav.rename}</button>
        <button className="pop-item danger" onClick={(e) => { e.stopPropagation(); setOpen(false); onDelete() }}><I.trash />{t.nav.deleteGroup}</button>
      </Popover>
    </>
  )
}

function Topbar({ crumb, onMenu }: { crumb: string; onMenu: () => void }) {
  const i18n = useI18n()
  const { t } = i18n
  const store = useStore()
  const nav = useNavigate()
  const bellRef = useRef<HTMLButtonElement>(null)
  const [bell, setBell] = useState(false)
  const searchRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const [q, setQ] = useState('')
  const [posts, setPosts] = useState<{ id: string; caption: string }[]>([])
  const unread = store.alerts.filter((a) => !a.read_by.includes(store.me.id))

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); inputRef.current?.focus() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  useEffect(() => {
    if (q.trim().length < 2) { setPosts([]); return }
    const id = setTimeout(() => {
      supabase.from('posts').select('id,caption').ilike('caption', `%${q.trim().replace(/[%_]/g, '')}%`).order('created_at', { ascending: false }).limit(6)
        .then(({ data }) => setPosts(data ?? []))
    }, 220)
    return () => clearTimeout(id)
  }, [q])
  const accHits = q.trim().length >= 1 ? store.visibleAccounts.filter((a) => (a.handle + ' ' + (a.display_name ?? '')).toLowerCase().includes(q.trim().toLowerCase())).slice(0, 6) : []

  async function markAll() {
    const ids = unread.map((a) => a.id)
    if (ids.length) await supabase.rpc('mark_alerts_read', { p_ids: ids })
    store.reload(['alerts'])
  }

  return (
    <header className="topbar">
      <button className="icon-btn menu-btn" onClick={onMenu} aria-label="menu"><I.menu /></button>
      <div className="crumbs">
        <span className="sq hide-sm" />
        <span className="hide-sm">{t.nav.workspace}</span>
        <span className="hide-sm">/</span>
        <span className="hide-sm">VULYK</span>
        <span className="hide-sm">/</span>
        <b>{crumb}</b>
      </div>
      <div className="top-actions">
        <div className="searchbox" ref={searchRef}>
          <I.search style={{ width: 16, height: 16 }} />
          <input ref={inputRef} value={q} onChange={(e) => setQ(e.target.value)} placeholder={t.common.search} aria-label={t.common.search} />
          <span className="kbd">⌘ K</span>
        </div>
        <Popover anchor={searchRef} open={!!(accHits.length || posts.length)} onClose={() => setQ('')} width={300}>
          {accHits.map((a) => (
            <button key={a.id} className="pop-item" onClick={() => { setQ(''); nav(`/account/${a.id}`) }}><Plat platform={a.platform} />{a.display_name || a.handle}</button>
          ))}
          {!!posts.length && accHits.length > 0 && <div className="pop-sep" />}
          {posts.map((p) => (
            <button key={p.id} className="pop-item" onClick={() => { setQ(''); nav(`/post/${p.id}`) }}><I.file /><span className="ellipsis">{p.caption || '—'}</span></button>
          ))}
        </Popover>
        <button ref={bellRef} className="icon-btn boxed" onClick={() => setBell((v) => !v)} aria-label={t.topbar.alerts}>
          <I.bell />
          <AnimatePresence>{unread.length > 0 && (
            <motion.span className="notif-dot" initial={{ scale: 0 }} animate={{ scale: 1 }} exit={{ scale: 0 }}>{unread.length > 9 ? '9+' : unread.length}</motion.span>
          )}</AnimatePresence>
        </button>
        <Popover anchor={bellRef} open={bell} onClose={() => setBell(false)} align="end" width={360}>
          <div className="hstack" style={{ justifyContent: 'space-between', padding: '6px 8px 4px' }}>
            <b style={{ fontSize: 13 }}>{t.topbar.alerts}</b>
            {unread.length > 0 && <button className="btn btn-ghost btn-xs" onClick={markAll}>{t.topbar.markRead}</button>}
          </div>
          {!store.alerts.length && <div className="pop-title" style={{ padding: 14 }}>{t.topbar.noAlerts}</div>}
          {store.alerts.slice(0, 15).map((a) => (
            <button key={a.id} className="pop-item" style={{ alignItems: 'flex-start' }}
              onClick={() => { setBell(false); supabase.rpc('mark_alerts_read', { p_ids: [a.id] }).then(() => store.reload(['alerts'])); if (a.post_id) nav(`/post/${a.post_id}`); else if (a.account_id) nav(`/account/${a.account_id}`) }}>
              <span className="kpi-ico" style={{ flexShrink: 0 }}>{a.kind === 'viral' ? <I.flame /> : a.kind === 'drop' ? <I.arrowDown /> : <I.alert />}</span>
              <span style={{ flex: 1, minWidth: 0 }}>
                <span style={{ display: 'block', fontWeight: a.read_by.includes(store.me.id) ? 400 : 560, whiteSpace: 'normal' }}>{alertText(a, store, i18n)}</span>
                <span className="muted small">{i18n.rel(a.created_at)}</span>
              </span>
            </button>
          ))}
        </Popover>
        <button className="avatar" onClick={() => nav('/settings?tab=profile')} aria-label={t.topbar.profile}>{initials(store.me.display_name || store.me.email)}</button>
      </div>
    </header>
  )
}

export function Shell({ crumb, children }: { crumb: string; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const loc = useLocation()
  useEffect(() => { setOpen(false) }, [loc.pathname, loc.search])
  return (
    <div className="app">
      <Sidebar open={open} onNavigate={() => setOpen(false)} />
      <AnimatePresence>{open && <motion.div className="overlay" style={{ zIndex: 65 }} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={() => setOpen(false)} />}</AnimatePresence>
      <div className="main">
        <Topbar crumb={crumb} onMenu={() => setOpen(true)} />
        <div className="content" id="content">
          <AnimatePresence mode="wait">
            <motion.div key={loc.pathname} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6, transition: { duration: 0.12 } }}
              transition={{ type: 'spring', stiffness: 380, damping: 34 }}>
              {children}
            </motion.div>
          </AnimatePresence>
        </div>
      </div>
    </div>
  )
}
