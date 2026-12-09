import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { AnimatePresence, motion } from 'motion/react'
import { supabase } from '../lib/supabase'
import { ApiError } from '../lib/api'
import { useI18n } from '../i18n'
import { useStore } from '../lib/store'
import type { Post } from '../lib/types'
import { dayKey, startOfDay } from '../lib/metrics'
import { I, Plat } from '../components/Icons'
import { stagger, useToast } from '../components/ui'
import { usePin } from '../components/Pin'
import { errText } from '../components/Shell'

export default function Calendar() {
  const i18n = useI18n()
  const { t, time, fill } = i18n
  const store = useStore()
  const nav = useNavigate()
  const toast = useToast()
  const pin = usePin()
  const [month, setMonth] = useState(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1) })
  const [dir, setDir] = useState(0)
  const [posts, setPosts] = useState<Post[]>([])
  const [over, setOver] = useState<string | null>(null)

  const cells = useMemo(() => {
    const start = new Date(month)
    start.setDate(1 - ((month.getDay() + 6) % 7))
    return Array.from({ length: 42 }, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i))
  }, [month])

  const load = () => {
    const from = cells[0].toISOString(), to = new Date(cells[41].getTime() + 864e5).toISOString()
    supabase.from('posts').select('*').or(`and(scheduled_at.gte.${from},scheduled_at.lt.${to}),and(published_at.gte.${from},published_at.lt.${to})`).limit(1000)
      .then(({ data }) => setPosts((data ?? []) as Post[]))
  }
  useEffect(load, [cells]) // eslint-disable-line react-hooks/exhaustive-deps

  const byDay = useMemo(() => {
    const m = new Map<string, Post[]>()
    for (const p of posts) {
      const d = p.published_at ?? p.scheduled_at
      if (!d) continue
      const k = dayKey(d)
      m.set(k, [...(m.get(k) ?? []), p])
    }
    for (const list of m.values()) list.sort((a, b) => new Date(a.published_at ?? a.scheduled_at!).getTime() - new Date(b.published_at ?? b.scheduled_at!).getTime())
    return m
  }, [posts])

  const shift = (n: number) => { setDir(n); setMonth((m) => new Date(m.getFullYear(), m.getMonth() + n, 1)) }
  const today = dayKey(new Date())

  async function drop(day: Date, postId: string) {
    setOver(null)
    const p = posts.find((x) => x.id === postId)
    if (!p?.scheduled_at) return
    const old = new Date(p.scheduled_at)
    const when = new Date(day.getFullYear(), day.getMonth(), day.getDate(), old.getHours(), old.getMinutes())
    if (dayKey(when) === dayKey(old)) return
    if (when.getTime() < Date.now() + 60_000) return toast(t.calendar.movePast, 'err')
    const editable = ['draft', 'pending_approval', 'rejected'].includes(p.status)
    try {
      if (editable) {
        const { error } = await supabase.from('posts').update({ scheduled_at: when.toISOString() }).eq('id', p.id)
        if (error) throw error
      } else {
        await pin('reschedule_post', { post_id: p.id, when: when.toISOString() })
      }
      toast(t.calendar.moved)
      load()
    } catch (e) {
      if (!(e instanceof ApiError && e.code === 'cancelled')) toast(errText(e, i18n), 'err')
    }
  }

  const m = month.toLocaleDateString(t.locale, { month: 'long' })
  const title = `${m.charAt(0).toUpperCase()}${m.slice(1)} ${month.getFullYear()}`

  return (
    <motion.div variants={stagger.container} initial="hidden" animate="show">
      <motion.div className="page-head" variants={stagger.item}>
        <div><h1>{title}</h1><p>{t.calendar.subtitle}</p></div>
        <div className="page-actions">
          <button className="icon-btn" onClick={() => shift(-1)} aria-label="prev"><I.left /></button>
          <button className="btn btn-light btn-sm" onClick={() => { const d = new Date(); setDir(0); setMonth(new Date(d.getFullYear(), d.getMonth(), 1)) }}>{t.common.today}</button>
          <button className="icon-btn" onClick={() => shift(1)} aria-label="next"><I.right /></button>
          <button className="btn btn-dark" onClick={() => nav('/compose')}><I.plus />{t.nav.newPost}</button>
        </div>
      </motion.div>

      <motion.div variants={stagger.item}>
        <div className="cal" style={{ marginBottom: 6 }}>{t.days.map((d) => <div key={d} className="cal-dow">{d}</div>)}</div>
        <AnimatePresence mode="wait" initial={false}>
          <motion.div key={month.toISOString()} className="cal" initial={{ opacity: 0, x: dir * 30 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: dir * -30 }} transition={{ type: 'spring', stiffness: 400, damping: 36 }}>
            {cells.map((d) => {
              const k = dayKey(d)
              const list = byDay.get(k) ?? []
              const past = startOfDay(d).getTime() < startOfDay(new Date()).getTime()
              return (
                <div key={k}
                  className={`cal-day${d.getMonth() !== month.getMonth() ? ' out' : ''}${k === today ? ' today' : ''}${over === k ? ' over' : ''}`}
                  onDragOver={(e) => { if (!past) { e.preventDefault(); setOver(k) } }}
                  onDragLeave={() => setOver((x) => (x === k ? null : x))}
                  onDrop={(e) => { e.preventDefault(); drop(d, e.dataTransfer.getData('text/plain')) }}>
                  <span className="dnum">{d.getDate()}</span>
                  {!past && <button className="add" onClick={() => nav(`/compose?date=${k}`)} aria-label={t.nav.newPost}><I.plus style={{ width: 14, height: 14 }} /></button>}
                  {list.slice(0, 3).map((p) => {
                    const at = p.published_at ?? p.scheduled_at!
                    const acc = store.accountById.get(p.target_account_ids[0])
                    const movable = !!p.scheduled_at && !p.published_at && ['scheduled', 'draft', 'pending_approval', 'rejected'].includes(p.status)
                    return (
                      <div key={p.id}
                        className={`cal-chip${p.status === 'published' ? ' dark' : p.status === 'failed' ? ' fail' : ''}`}
                        draggable={movable}
                        onDragStart={(e) => { e.dataTransfer.setData('text/plain', p.id); e.dataTransfer.effectAllowed = 'move' }}
                        onClick={() => nav(`/post/${p.id}`)} title={p.caption}>
                        {acc && <Plat platform={acc.platform} light={p.status !== 'published'} />}
                        <span className="t">{time(at)}</span>
                        <span className="c">{p.caption || '—'}</span>
                      </div>
                    )
                  })}
                  {list.length > 3 && <span className="muted small" style={{ paddingLeft: 4 }}>{fill(t.calendar.more, { n: list.length - 3 })}</span>}
                </div>
              )
            })}
          </motion.div>
        </AnimatePresence>
      </motion.div>
    </motion.div>
  )
}
