import { useEffect, useMemo, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { motion } from 'motion/react'
import { supabase } from '../lib/supabase'
import { useI18n } from '../i18n'
import { useStore } from '../lib/store'
import { daily, delta, er, inRange, periodFor, prevPeriod, sum, type Metric, type Period } from '../lib/metrics'
import { ActivityChart, GrowthChart } from '../components/Charts'
import { Delta, PeriodPicker, Thumb } from '../components/bits'
import { I, Plat } from '../components/Icons'
import { CountUp, stagger, useToast } from '../components/ui'
import { loadTargets, type TargetRow } from './Dashboard'
import { errText } from '../components/Shell'

type SortKey = 'published_at' | Metric | 'er'

export default function AccountPage() {
  const { id } = useParams()
  const i18n = useI18n()
  const { t, compact, dateTime, num } = i18n
  const store = useStore()
  const nav = useNavigate()
  const toast = useToast()
  const acc = id ? store.accountById.get(id) : undefined
  const [period, setPeriod] = useState<Period>(() => periodFor('30'))
  const [rows, setRows] = useState<TargetRow[] | null>(null)
  const [snaps, setSnaps] = useState<{ day: string; followers: number }[]>([])
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'published_at', dir: -1 })

  useEffect(() => {
    if (!id) return
    setRows(null)
    loadTargets(id).then(setRows)
    supabase.from('account_snapshots').select('day,followers').eq('account_id', id).order('day').limit(400).then(({ data }) => setSnaps((data ?? []) as any))
  }, [id])

  const cur = useMemo(() => (rows ?? []).filter((x) => inRange(x, period)), [rows, period])
  const prev = useMemo(() => (rows ?? []).filter((x) => inRange(x, prevPeriod(period))), [rows, period])
  const activity = useMemo(() => {
    const v = daily(rows ?? [], period, 'views'), l = daily(rows ?? [], period, 'likes')
    return v.map((d, i) => ({ day: d.day, bar: d.value, line: l[i].value }))
  }, [rows, period])

  const sorted = useMemo(() => {
    const val = (x: TargetRow) => (sort.key === 'published_at' ? new Date(x.published_at ?? 0).getTime() : sort.key === 'er' ? er(x) ?? -1 : x[sort.key] ?? -1)
    return [...cur].sort((a, b) => (val(a) - val(b)) * sort.dir)
  }, [cur, sort])

  if (!acc) return <div className="card"><p className="muted">{t.common.noData}</p></div>

  const statusText = /reconnect/i.test(acc.status ?? '') ? t.account.reconnect : acc.status === 'disconnected' ? t.account.disconnected : t.account.ok
  const metrics: { key: Metric; label: string; icon: keyof typeof I }[] = [
    { key: 'views', label: t.dash.views, icon: 'eye' },
    { key: 'likes', label: t.dash.likes, icon: 'heart' },
    { key: 'comments', label: t.dash.comments, icon: 'comment' },
    { key: 'shares', label: t.dash.shares, icon: 'share' },
  ]

  async function setGroup(groupId: string) {
    const { error } = await supabase.from('accounts').update({ group_id: groupId || null }).eq('id', acc!.id)
    if (error) toast(errText(error, i18n), 'err')
    else { store.reload(['accounts']); toast(t.common.saved) }
  }

  const th = (key: SortKey, label: string, numCol = true) => (
    <th className={`sort${numCol ? ' num' : ''}`} onClick={() => setSort((s) => ({ key, dir: s.key === key ? (-s.dir as 1 | -1) : -1 }))}>
      {label}{sort.key === key && (sort.dir < 0 ? ' ↓' : ' ↑')}
    </th>
  )

  return (
    <motion.div variants={stagger.container} initial="hidden" animate="show">
      <motion.div className="page-head" variants={stagger.item}>
        <div className="hstack" style={{ gap: 14, alignItems: 'center' }}>
          <Plat platform={acc.platform} size="lg" />
          <div>
            <h1>{acc.display_name || acc.handle}</h1>
            <p className="hstack" style={{ gap: 8, marginTop: 4 }}>
              <span>@{acc.handle.replace(/^@/, '')}</span>
              <span className={`pill${statusText === t.account.ok ? '' : ' warn'}`}><span className="d" />{statusText}</span>
              <span className="pill">{compact(acc.followers)} · {t.dash.followers.toLowerCase()}</span>
            </p>
          </div>
        </div>
        <div className="page-actions">
          <select className="select" style={{ width: 190, height: 40 }} value={acc.group_id ?? ''} onChange={(e) => setGroup(e.target.value)} aria-label={t.account.group}>
            <option value="">{t.nav.noGroup}</option>
            {store.groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
          </select>
          <PeriodPicker value={period} onChange={setPeriod} />
          <button className="btn btn-dark" onClick={() => nav(`/compose?account=${acc.id}`)}><I.plus />{t.nav.newPost}</button>
        </div>
      </motion.div>

      <div className="grid kpis" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))' }}>
        {metrics.map((m) => {
          const C = I[m.icon]
          return (
            <motion.div key={m.key} className="card kpi" variants={stagger.item}>
              <div className="kpi-top">{m.label}<span className="kpi-ico"><C /></span></div>
              <div className="kpi-val"><CountUp value={sum(cur, m.key)} format={compact} /></div>
              <div className="kpi-delta"><Delta value={delta(sum(cur, m.key), sum(prev, m.key))} />{t.dash.vsPrev}</div>
            </motion.div>
          )
        })}
        <motion.div className="card kpi" variants={stagger.item}>
          <div className="kpi-top">{t.dash.posts}<span className="kpi-ico"><I.stack /></span></div>
          <div className="kpi-val"><CountUp value={cur.length} format={num} /></div>
          <div className="kpi-delta"><Delta value={delta(cur.length, prev.length)} />{t.dash.vsPrev}</div>
        </motion.div>
      </div>

      <div className="grid row-2-1 mt">
        <motion.div className="card" variants={stagger.item}>
          <div className="card-head"><div><h3><I.chart />{t.dash.activity}</h3><p>{t.dash.activitySub}</p></div></div>
          <ActivityChart data={activity} barLabel={t.dash.views} lineLabel={t.dash.likes} />
        </motion.div>
        <motion.div className="card" variants={stagger.item}>
          <div className="card-head"><div><h3><I.users />{t.dash.followers}</h3></div></div>
          {snaps.length > 1
            ? <GrowthChart series={[{ label: t.dash.followers, points: snaps.map((s) => ({ at: new Date(s.day), v: s.followers ?? 0 })) }]} />
            : <p className="muted">{t.common.noData}</p>}
        </motion.div>
      </div>

      <motion.div className="card mt" variants={stagger.item}>
        <div className="card-head"><div><h3><I.stack />{t.account.allPosts}</h3></div></div>
        {rows === null ? <p className="muted">{t.common.loading}</p> : !sorted.length ? <p className="muted">{t.account.noPosts}</p> : (
          <div className="table-wrap">
            <table className="tbl">
              <thead>
                <tr>
                  <th>{t.account.post}</th>
                  {th('published_at', t.account.date, false)}
                  {th('views', t.dash.views)}
                  {th('likes', t.dash.likes)}
                  {th('comments', t.dash.comments)}
                  {th('shares', t.dash.shares)}
                  {th('er', t.account.er)}
                  <th />
                </tr>
              </thead>
              <tbody>
                {sorted.map((x) => {
                  const e = er(x)
                  return (
                    <tr key={x.id} className="click" onClick={() => nav(`/post/${x.post_id}`)}>
                      <td><span className="post-cell"><Thumb media={x.posts?.media} kind={x.posts?.media_kind} /><span className="ellipsis">{x.posts?.caption || '—'}</span></span></td>
                      <td style={{ whiteSpace: 'nowrap' }}>{x.published_at ? dateTime(x.published_at) : '—'}</td>
                      <td className="num">{compact(x.views)}</td>
                      <td className="num">{compact(x.likes)}</td>
                      <td className="num">{compact(x.comments)}</td>
                      <td className="num">{compact(x.shares)}</td>
                      <td className="num">{e == null ? '—' : `${e.toFixed(1)}%`}</td>
                      <td className="num">{x.permalink && <a className="icon-btn" style={{ width: 30, height: 30 }} href={x.permalink} target="_blank" rel="noreferrer noopener" onClick={(ev) => ev.stopPropagation()} aria-label="open"><I.external style={{ width: 15, height: 15 }} /></a>}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </motion.div>
    </motion.div>
  )
}
