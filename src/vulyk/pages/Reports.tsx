import { useEffect, useMemo, useState } from 'react'
import { motion } from 'motion/react'
import { useI18n } from '../i18n'
import { useStore } from '../lib/store'
import { delta, er, inRange, periodFor, prevPeriod, sum, type Period } from '../lib/metrics'
import { Delta, PeriodPicker } from '../components/bits'
import { I, Plat } from '../components/Icons'
import { downloadFile, stagger } from '../components/ui'
import { loadTargets, type TargetRow } from './Dashboard'

export default function Reports() {
  const { t, compact, num, dateTime, date } = useI18n()
  const store = useStore()
  const [period, setPeriod] = useState<Period>(() => periodFor('30'))
  const [scope, setScope] = useState('all') // all | g:<id> | a:<id>
  const [rows, setRows] = useState<TargetRow[] | null>(null)

  useEffect(() => { loadTargets().then(setRows) }, [])

  const accounts = useMemo(() => {
    if (scope.startsWith('a:')) return store.visibleAccounts.filter((a) => a.id === scope.slice(2))
    if (scope.startsWith('g:')) return store.visibleAccounts.filter((a) => a.group_id === scope.slice(2))
    return store.visibleAccounts
  }, [scope, store.visibleAccounts])
  const ids = new Set(accounts.map((a) => a.id))
  const scoped = (rows ?? []).filter((x) => x.account_id && ids.has(x.account_id))
  const cur = scoped.filter((x) => inRange(x, period))
  const prev = scoped.filter((x) => inRange(x, prevPeriod(period)))

  const perAccount = accounts.map((a) => {
    const c = cur.filter((x) => x.account_id === a.id)
    const v = sum(c, 'views')
    return {
      a, posts: c.length, views: v, likes: sum(c, 'likes'), comments: sum(c, 'comments'), shares: sum(c, 'shares'),
      er: v ? ((sum(c, 'likes') + sum(c, 'comments') + sum(c, 'shares')) / v) * 100 : null,
    }
  }).sort((x, y) => y.views - x.views)

  const totals = (['views', 'likes', 'comments', 'shares'] as const).map((k) => ({ k, v: sum(cur, k), d: delta(sum(cur, k), sum(prev, k)) }))
  const periodText = `${date(period.from, { day: 'numeric', month: 'short', year: 'numeric' })} — ${date(period.to, { day: 'numeric', month: 'short', year: 'numeric' })}`

  function csv() {
    const esc = (v: unknown) => { const s = v == null ? '' : String(v); return /[",;\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s }
    const head = ['date', 'platform', 'account', 'caption', 'views', 'likes', 'comments', 'shares', 'er_pct', 'url']
    const lines = [...cur].sort((a, b) => new Date(a.published_at!).getTime() - new Date(b.published_at!).getTime()).map((x) => {
      const acc = store.accountById.get(x.account_id!)
      const e = er(x)
      return [x.published_at, x.platform, acc?.handle, (x.posts?.caption ?? '').replace(/\s+/g, ' ').slice(0, 300), x.views, x.likes, x.comments, x.shares, e == null ? '' : e.toFixed(2), x.permalink].map(esc).join(';')
    })
    downloadFile(`vulyk-report-${period.from.toISOString().slice(0, 10)}_${period.to.toISOString().slice(0, 10)}.csv`, [head.join(';'), ...lines].join('\n'))
  }

  return (
    <motion.div variants={stagger.container} initial="hidden" animate="show">
      <motion.div className="page-head" variants={stagger.item}>
        <div><h1>{t.reports.title}</h1><p>{t.reports.subtitle}</p><p className="small">{periodText}</p></div>
        <div className="page-actions no-print">
          <select className="select" style={{ width: 210, height: 40 }} value={scope} onChange={(e) => setScope(e.target.value)} aria-label={t.reports.scope}>
            <option value="all">{t.reports.allAccounts}</option>
            {store.groups.length > 0 && <optgroup label={t.compose.groups}>{store.groups.map((g) => <option key={g.id} value={`g:${g.id}`}>{g.name}</option>)}</optgroup>}
            <optgroup label={t.nav.accounts}>{store.visibleAccounts.map((a) => <option key={a.id} value={`a:${a.id}`}>{t.platform[a.platform]} · {a.handle}</option>)}</optgroup>
          </select>
          <PeriodPicker value={period} onChange={setPeriod} />
          <button className="btn btn-light" onClick={csv} disabled={!cur.length}><I.download />{t.reports.csv}</button>
          <button className="btn btn-dark" onClick={() => window.print()}><I.printer />{t.reports.pdf}</button>
        </div>
      </motion.div>

      <div className="grid kpis" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))' }}>
        {totals.map(({ k, v, d }) => (
          <motion.div key={k} className="card kpi" variants={stagger.item}>
            <div className="kpi-top">{t.dash[k]}</div>
            <div className="kpi-val">{compact(v)}</div>
            <div className="kpi-delta"><Delta value={d} />{t.dash.vsPrev}</div>
          </motion.div>
        ))}
        <motion.div className="card kpi" variants={stagger.item}>
          <div className="kpi-top">{t.dash.posts}</div>
          <div className="kpi-val">{num(cur.length)}</div>
          <div className="kpi-delta"><Delta value={delta(cur.length, prev.length)} />{t.dash.vsPrev}</div>
        </motion.div>
      </div>

      <motion.div className="card mt" variants={stagger.item}>
        <div className="card-head"><div><h3><I.users />{t.reports.byAccount}</h3></div></div>
        {rows === null ? <p className="muted">{t.common.loading}</p> : !perAccount.length ? <p className="muted">{t.common.noData}</p> : (
          <div className="table-wrap">
            <table className="tbl">
              <thead><tr><th>{t.nav.accounts}</th><th className="num">{t.dash.followers}</th><th className="num">{t.dash.posts}</th><th className="num">{t.dash.views}</th><th className="num">{t.dash.likes}</th><th className="num">{t.dash.comments}</th><th className="num">{t.dash.shares}</th><th className="num">ER</th></tr></thead>
              <tbody>
                {perAccount.map((r) => (
                  <tr key={r.a.id}>
                    <td><span className="hstack" style={{ gap: 8, flexWrap: 'nowrap' }}><Plat platform={r.a.platform} />{r.a.handle}</span></td>
                    <td className="num">{compact(r.a.followers)}</td>
                    <td className="num">{r.posts}</td>
                    <td className="num">{compact(r.views)}</td>
                    <td className="num">{compact(r.likes)}</td>
                    <td className="num">{compact(r.comments)}</td>
                    <td className="num">{compact(r.shares)}</td>
                    <td className="num">{r.er == null ? '—' : `${r.er.toFixed(1)}%`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </motion.div>

      <motion.div className="card mt" variants={stagger.item}>
        <div className="card-head"><div><h3><I.stack />{t.reports.postsTable}</h3></div></div>
        {!cur.length ? <p className="muted">{t.common.noData}</p> : (
          <div className="table-wrap">
            <table className="tbl">
              <thead><tr><th>{t.account.date}</th><th>{t.nav.accounts}</th><th>{t.account.post}</th><th className="num">{t.dash.views}</th><th className="num">{t.dash.likes}</th><th className="num">{t.dash.comments}</th><th className="num">ER</th></tr></thead>
              <tbody>
                {[...cur].sort((a, b) => (b.views ?? 0) - (a.views ?? 0)).slice(0, 200).map((x) => {
                  const e = er(x)
                  return (
                    <tr key={x.id}>
                      <td style={{ whiteSpace: 'nowrap' }}>{dateTime(x.published_at!)}</td>
                      <td style={{ whiteSpace: 'nowrap' }}>{store.accountById.get(x.account_id!)?.handle}</td>
                      <td><span className="ellipsis" style={{ display: 'block', maxWidth: 360 }}>{x.posts?.caption || '—'}</span></td>
                      <td className="num">{compact(x.views)}</td>
                      <td className="num">{compact(x.likes)}</td>
                      <td className="num">{compact(x.comments)}</td>
                      <td className="num">{e == null ? '—' : `${e.toFixed(1)}%`}</td>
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
