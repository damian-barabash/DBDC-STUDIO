import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { motion } from 'motion/react'
import { supabase } from '../lib/supabase'
import { syncNow } from '../lib/api'
import { useI18n } from '../i18n'
import { useStore } from '../lib/store'
import type { AuditRow, MediaItem, Post, Target } from '../lib/types'
import { PLATFORMS } from '../lib/types'
import { daily, delta, heatmap, inRange, periodFor, prevPeriod, sum, type Metric, type Period } from '../lib/metrics'
import { ActivityChart, Donut, DONUT_SHADES, Heatmap, Sparkbars } from '../components/Charts'
import { Delta, PeriodPicker, Thumb } from '../components/bits'
import { I, Plat } from '../components/Icons'
import { VulykLogo } from '../components/Logo'
import { CountUp, stagger, useToast } from '../components/ui'
import { errText } from '../components/Shell'

export type TargetRow = Target & { posts: { caption: string; media: MediaItem[]; media_kind: string } | null }

/** Цели публикаций за последние ~200 дней (хватает на период + прошлый период + тепловую карту) */
export async function loadTargets(accountId?: string): Promise<TargetRow[]> {
  const since = new Date(Date.now() - 200 * 864e5).toISOString()
  let q = supabase.from('post_targets').select('*, posts(caption,media,media_kind)').gte('published_at', since).order('published_at', { ascending: false }).limit(3000)
  if (accountId) q = q.eq('account_id', accountId)
  const { data } = await q
  return (data ?? []) as TargetRow[]
}

export function Dashboard() {
  const i18n = useI18n()
  const { t, compact, fill, rel, dateTime, time } = i18n
  const store = useStore()
  const nav = useNavigate()
  const toast = useToast()
  const [period, setPeriod] = useState<Period>(() => periodFor('30'))
  const [targets, setTargets] = useState<TargetRow[] | null>(null)
  const [upcoming, setUpcoming] = useState<Post[]>([])
  const [events, setEvents] = useState<AuditRow[]>([])
  const [followersPrev, setFollowersPrev] = useState<number | null>(null)
  const [syncing, setSyncing] = useState(false)

  const load = () => {
    loadTargets().then(setTargets)
    supabase.from('posts').select('*').eq('status', 'scheduled').gte('scheduled_at', new Date().toISOString()).order('scheduled_at').limit(5).then(({ data }) => setUpcoming((data ?? []) as Post[]))
    supabase.from('audit_log').select('*').order('created_at', { ascending: false }).limit(6).then(({ data }) => setEvents((data ?? []) as AuditRow[]))
  }
  useEffect(load, [])

  useEffect(() => {
    const day = period.from.toISOString().slice(0, 10)
    supabase.from('account_snapshots').select('account_id,day,followers').lte('day', day).order('day', { ascending: false }).limit(500)
      .then(({ data }) => {
        const seen = new Set<string>()
        let s = 0, any = false
        for (const r of data ?? []) if (!seen.has(r.account_id)) { seen.add(r.account_id); s += r.followers ?? 0; any = true }
        setFollowersPrev(any ? s : null)
      })
  }, [period.from])

  const visibleIds = useMemo(() => new Set(store.visibleAccounts.map((a) => a.id)), [store.visibleAccounts])
  const ts = useMemo(() => (targets ?? []).filter((x) => !x.account_id || visibleIds.has(x.account_id)), [targets, visibleIds])
  const cur = useMemo(() => ts.filter((x) => inRange(x, period)), [ts, period])
  const prev = useMemo(() => ts.filter((x) => inRange(x, prevPeriod(period))), [ts, period])
  const followers = store.visibleAccounts.reduce((s, a) => s + (a.followers ?? 0), 0)

  const kpis: { key: Metric | 'followers'; label: string; icon: keyof typeof I; value: number; prev: number | null; spark: number[] }[] = [
    { key: 'views', label: t.dash.views, icon: 'eye', value: sum(cur, 'views'), prev: sum(prev, 'views'), spark: daily(ts, period, 'views').map((d) => d.value) },
    { key: 'likes', label: t.dash.likes, icon: 'heart', value: sum(cur, 'likes'), prev: sum(prev, 'likes'), spark: daily(ts, period, 'likes').map((d) => d.value) },
    { key: 'comments', label: t.dash.comments, icon: 'comment', value: sum(cur, 'comments'), prev: sum(prev, 'comments'), spark: daily(ts, period, 'comments').map((d) => d.value) },
    { key: 'shares', label: t.dash.shares, icon: 'share', value: sum(cur, 'shares'), prev: sum(prev, 'shares'), spark: daily(ts, period, 'shares').map((d) => d.value) },
    { key: 'followers', label: t.dash.followers, icon: 'users', value: followers, prev: followersPrev, spark: [] },
  ]

  const activity = useMemo(() => {
    const v = daily(ts, period, 'views'), l = daily(ts, period, 'likes')
    return v.map((d, i) => ({ day: d.day, bar: d.value, line: l[i].value }))
  }, [ts, period])

  const byPlatform = PLATFORMS.map((p) => ({ label: t.platform[p], platform: p, value: sum(cur.filter((x) => x.platform === p), 'views') }))
  const totalViews = byPlatform.reduce((s, p) => s + p.value, 0)
  const heat = useMemo(() => heatmap(ts.filter((x) => inRange(x, periodFor('90')))), [ts])
  const top = [...cur].filter((x) => x.views != null).sort((a, b) => (b.views ?? 0) - (a.views ?? 0)).slice(0, 5)

  const h = new Date().getHours()
  const greet = h < 5 ? t.dash.greeting.night : h < 12 ? t.dash.greeting.morning : h < 18 ? t.dash.greeting.day : t.dash.greeting.evening
  const name = store.me.display_name || store.me.email.split('@')[0]
  const lastSync = store.settings.last_sync?.at as string | undefined

  async function refresh() {
    setSyncing(true)
    try {
      await syncNow()
      await store.reload(['accounts', 'alerts', 'settings'])
      load()
    } catch (e) { toast(errText(e, i18n), 'err') }
    setSyncing(false)
  }

  const slotLabel = (b: { dow: number; slot: number }) => `${t.days[b.dow]} ${String(b.slot * 3).padStart(2, '0')}:00–${String(b.slot * 3 + 3).padStart(2, '0')}:00`

  if (!store.accounts.length && targets !== null) {
    return (
      <>
        <div className="page-head"><div><div className="hello">{greet}, {name}</div><h1>{t.dash.title}</h1></div></div>
        <motion.div className="card" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }}>
          <div className="empty">
            <div className="logo-wrap"><VulykLogo mode="idle" color="#171617" /></div>
            <b>{t.dash.emptyTitle}</b>
            <p>{t.dash.emptyText}</p>
            <div className="hstack" style={{ justifyContent: 'center', marginTop: 8 }}>
              {PLATFORMS.map((p) => <Plat key={p} platform={p} size="lg" light />)}
            </div>
            <button className="btn btn-dark" style={{ marginTop: 10 }} onClick={() => nav('/settings?tab=accounts')}><I.link />{t.nav.connect}</button>
          </div>
        </motion.div>
      </>
    )
  }

  return (
    <motion.div variants={stagger.container} initial="hidden" animate="show">
      <motion.div className="page-head" variants={stagger.item}>
        <div>
          <div className="hello">{greet}, {name}</div>
          <h1>{t.dash.title}</h1>
          <p>{lastSync ? fill(t.dash.lastSync, { time: rel(lastSync) }) : t.dash.subtitle}</p>
        </div>
        <div className="page-actions">
          <PeriodPicker value={period} onChange={setPeriod} />
          <button className="btn btn-light" onClick={refresh} disabled={syncing}>
            <motion.span animate={syncing ? { rotate: 360 } : { rotate: 0 }} transition={syncing ? { repeat: Infinity, duration: 0.9, ease: 'linear' } : {}} style={{ display: 'grid' }}><I.retry /></motion.span>
            {t.common.refresh}
          </button>
          <button className="btn btn-dark" onClick={() => nav('/compose')}><I.plus />{t.nav.newPost}</button>
        </div>
      </motion.div>

      <div className="grid kpis">
        {kpis.map((k) => (
          <motion.div key={k.key} className="card kpi" variants={stagger.item}>
            <div className="kpi-top">{k.label}<span className="kpi-ico">{(() => { const C = I[k.icon]; return <C /> })()}</span></div>
            <div className="kpi-mid">
              <div className="kpi-val"><CountUp value={k.value} format={compact} /></div>
              {k.spark.length > 0 && <Sparkbars values={k.spark} />}
            </div>
            <div className="kpi-delta">{k.prev != null ? <><Delta value={delta(k.value, k.prev)} />{t.dash.vsPrev}</> : <span>{store.visibleAccounts.length} · {t.nav.accounts.toLowerCase()}</span>}</div>
          </motion.div>
        ))}
      </div>

      <div className="grid row-2-1 mt">
        <motion.div className="card" variants={stagger.item}>
          <div className="card-head">
            <div><h3><I.chart />{t.dash.activity}</h3><p>{t.dash.activitySub}</p></div>
            <div className="legend"><span><i style={{ background: '#151515' }} />{t.dash.views}</span><span><i style={{ background: '#9a9894' }} />{t.dash.likes}</span></div>
          </div>
          <ActivityChart data={activity} barLabel={t.dash.views} lineLabel={t.dash.likes} />
        </motion.div>
        <motion.div className="card" variants={stagger.item}>
          <div className="card-head"><div><h3><I.globe />{t.dash.byPlatform}</h3><p>{t.dash.byPlatformSub}</p></div></div>
          <div className="donut-wrap">
            <Donut parts={byPlatform} center={compact(totalViews)} sub={t.dash.views} />
            <div className="donut-legend">
              {byPlatform.map((p, i) => (
                <div className="lrow" key={p.platform}>
                  <i style={{ background: DONUT_SHADES[i] }} />
                  <span>{p.label}</span>
                  <b>{compact(p.value)}</b>
                  <em>{totalViews ? Math.round((p.value / totalViews) * 100) : 0}%</em>
                </div>
              ))}
            </div>
          </div>
        </motion.div>
      </div>

      <div className="grid row-2-1 mt">
        <motion.div className="card" variants={stagger.item}>
          <div className="card-head">
            <div><h3><I.flame />{t.dash.topPosts}</h3></div>
            <button className="btn btn-ghost btn-sm" onClick={() => nav('/posts?tab=published')}>{t.common.viewAll}<I.right /></button>
          </div>
          {!top.length ? <p className="muted">{t.common.noData}</p> : (
            <div className="list">
              {top.map((x) => {
                const acc = x.account_id ? store.accountById.get(x.account_id) : undefined
                return (
                  <div key={x.id} className="list-row click" onClick={() => nav(`/post/${x.post_id}`)}>
                    <span className="post-cell" style={{ minWidth: 0, flex: 1 }}>
                      <Thumb media={x.posts?.media} kind={x.posts?.media_kind} />
                      <span className="main-col"><b>{x.posts?.caption || '—'}</b><span className="hstack" style={{ gap: 6 }}>{acc && <Plat platform={acc.platform} />}{acc?.handle} · {dateTime(x.published_at!)}</span></span>
                    </span>
                    <span className="hstack small" style={{ gap: 14, flexWrap: 'nowrap' }}>
                      <span className="hstack" style={{ gap: 4 }}><I.eye style={{ width: 14, height: 14 }} />{compact(x.views)}</span>
                      <span className="hstack" style={{ gap: 4 }}><I.heart style={{ width: 14, height: 14 }} />{compact(x.likes)}</span>
                    </span>
                  </div>
                )
              })}
            </div>
          )}
        </motion.div>
        <motion.div className="card" variants={stagger.item}>
          <div className="card-head"><div><h3><I.clock />{t.dash.bestTime}</h3><p>{t.dash.bestTimeSub}</p></div></div>
          <Heatmap grid={heat.grid} max={heat.max} best={heat.best} />
          {heat.best && <p className="small" style={{ marginTop: 12 }}><span className="pill dark">{fill(t.dash.bestSlot, { slot: slotLabel(heat.best) })}</span></p>}
        </motion.div>
      </div>

      <div className="grid row-1-1 mt">
        <motion.div className="card" variants={stagger.item}>
          <div className="card-head">
            <div><h3><I.calendar />{t.dash.upcoming}</h3></div>
            <button className="btn btn-ghost btn-sm" onClick={() => nav('/calendar')}>{t.common.viewAll}<I.right /></button>
          </div>
          {!upcoming.length ? <p className="muted">{t.common.noData}</p> : (
            <div className="list">
              {upcoming.map((p) => (
                <div key={p.id} className="list-row click" onClick={() => nav(`/post/${p.id}`)}>
                  <div className="timeline-date">{i18n.date(p.scheduled_at!)}<span>{time(p.scheduled_at!)}</span></div>
                  <span className="tl-dot" />
                  <span className="main-col"><b>{p.caption || '—'}</b><span>{p.target_account_ids.map((id) => store.accountById.get(id)?.handle).filter(Boolean).join(', ')}</span></span>
                </div>
              ))}
            </div>
          )}
        </motion.div>
        <motion.div className="card" variants={stagger.item}>
          <div className="card-head">
            <div><h3><I.log />{t.dash.events}</h3></div>
            <button className="btn btn-ghost btn-sm" onClick={() => nav('/journal')}>{t.common.viewAll}<I.right /></button>
          </div>
          {!events.length ? <p className="muted">{t.common.noData}</p> : (
            <div className="list">
              {events.map((e) => (
                <div key={e.id} className="list-row">
                  <span className="avatar sm light">{(e.actor_email ?? 'S')[0].toUpperCase()}</span>
                  <span className="main-col"><b>{t.journal.actions[e.action] ?? e.action}</b><span>{e.actor_email ?? t.journal.system} · {rel(e.created_at)}</span></span>
                </div>
              ))}
            </div>
          )}
        </motion.div>
      </div>

      <motion.div className="grid row-3 mt" variants={stagger.item} style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))' }}>
        {PLATFORMS.map((p) => {
          const accs = store.visibleAccounts.filter((a) => a.platform === p)
          const pv = cur.filter((x) => x.platform === p)
          return (
            <div key={p} className="card">
              <div className="hstack" style={{ justifyContent: 'space-between' }}>
                <span className="hstack"><Plat platform={p} size="lg" /><b>{t.platform[p]}</b></span>
                <span className="pill">{accs.length}</span>
              </div>
              <div className="hstack" style={{ marginTop: 14, gap: 18 }}>
                <span><span className="muted small">{t.dash.views}</span><br /><b style={{ fontSize: 18 }}>{compact(sum(pv, 'views'))}</b></span>
                <span><span className="muted small">{t.dash.posts}</span><br /><b style={{ fontSize: 18 }}>{pv.length}</b></span>
                <span><span className="muted small">{t.dash.followers}</span><br /><b style={{ fontSize: 18 }}>{compact(accs.reduce((s, a) => s + (a.followers ?? 0), 0))}</b></span>
              </div>
            </div>
          )
        })}
      </motion.div>
    </motion.div>
  )
}
