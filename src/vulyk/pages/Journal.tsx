import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { motion } from 'motion/react'
import { supabase } from '../lib/supabase'
import { useI18n } from '../i18n'
import { useStore } from '../lib/store'
import type { AuditRow } from '../lib/types'
import { I } from '../components/Icons'
import { initials, stagger } from '../components/ui'

const PAGE = 60

function details(r: AuditRow): string {
  const d = r.details ?? {}
  const parts: string[] = []
  for (const [k, v] of Object.entries(d)) {
    if (v == null || k === 'escendo_post_id' || k === 'zernio_post_id') continue
    if (Array.isArray(v)) parts.push(`${k}: ${v.length}`)
    else if (typeof v === 'object') parts.push(`${k}: ${JSON.stringify(v).slice(0, 80)}`)
    else parts.push(`${k}: ${String(v).slice(0, 80)}`)
  }
  return parts.join(' · ')
}

export default function Journal() {
  const { t, dateTime } = useI18n()
  const store = useStore()
  const nav = useNavigate()
  const [rows, setRows] = useState<AuditRow[] | null>(null)
  const [actor, setActor] = useState('')
  const [limit, setLimit] = useState(PAGE)

  useEffect(() => {
    let q = supabase.from('audit_log').select('*').order('created_at', { ascending: false }).limit(limit)
    if (actor === 'system') q = q.is('actor', null)
    else if (actor) q = q.eq('actor', actor)
    q.then(({ data }) => setRows((data ?? []) as AuditRow[]))
  }, [actor, limit])

  const link = (r: AuditRow) => (r.entity === 'posts' && r.entity_id ? `/post/${r.entity_id}` : r.entity === 'accounts' && r.entity_id ? `/account/${r.entity_id}` : null)

  return (
    <motion.div variants={stagger.container} initial="hidden" animate="show">
      <motion.div className="page-head" variants={stagger.item}>
        <div><h1>{t.journal.title}</h1><p>{t.journal.subtitle}</p></div>
        <div className="page-actions">
          <select className="select" style={{ width: 220, height: 40 }} value={actor} onChange={(e) => { setRows(null); setActor(e.target.value) }} aria-label={t.journal.actor}>
            <option value="">{t.journal.allActors}</option>
            {store.admins.map((a) => <option key={a.id} value={a.id}>{a.display_name || a.email}</option>)}
            <option value="system">{t.journal.system}</option>
          </select>
        </div>
      </motion.div>

      <motion.div className="card" variants={stagger.item}>
        {rows === null ? <p className="muted">{t.common.loading}</p> : !rows.length ? <p className="muted">{t.common.noData}</p> : (
          <div className="table-wrap">
            <table className="tbl cards journal-tbl">
              <thead><tr><th>{t.journal.when}</th><th>{t.journal.actor}</th><th>{t.journal.action}</th><th>{t.journal.details}</th></tr></thead>
              <tbody>
                {rows.map((r, i) => {
                  const to = link(r)
                  return (
                    <motion.tr key={r.id} className={to ? 'click' : ''} onClick={() => to && nav(to)} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: Math.min(i, 15) * 0.015 }}>
                      <td style={{ whiteSpace: 'nowrap' }} className="muted">{dateTime(r.created_at)}</td>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        <span className="hstack" style={{ gap: 8, flexWrap: 'nowrap' }}>
                          <span className="avatar sm light">{r.actor_email ? initials(r.actor_email) : <I.settings style={{ width: 13, height: 13 }} />}</span>
                          {r.actor_email ?? t.journal.system}
                        </span>
                      </td>
                      <td>{t.journal.actions[r.action] ?? r.action}</td>
                      <td className="muted small"><span className="ellipsis" style={{ display: 'block', maxWidth: 380 }}>{details(r)}</span></td>
                    </motion.tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
        {rows && rows.length >= limit && <div style={{ textAlign: 'center', marginTop: 12 }}><button className="btn btn-light btn-sm" onClick={() => setLimit((l) => l + PAGE)}>{t.journal.more}</button></div>}
      </motion.div>
    </motion.div>
  )
}
