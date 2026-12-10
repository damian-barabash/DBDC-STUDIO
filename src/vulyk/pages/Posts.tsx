import { useEffect, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { AnimatePresence, motion } from 'motion/react'
import { supabase } from '../lib/supabase'
import { useI18n } from '../i18n'
import { useStore } from '../lib/store'
import type { Post } from '../lib/types'
import { FormatBadge, StatusPill, Thumb, igFormat, storyEnded } from '../components/bits'
import { I, Plat } from '../components/Icons'
import { stagger } from '../components/ui'

const TABS = {
  all: null,
  draft: ['draft', 'rejected'],
  pending: ['pending_approval'],
  scheduled: ['scheduled'],
  published: ['published', 'partly_published', 'publishing', 'processing'],
  failed: ['failed'],
} as const
type TabKey = keyof typeof TABS
const PAGE = 50

export default function Posts() {
  const { t, dateTime } = useI18n()
  const store = useStore()
  const nav = useNavigate()
  const [params, setParams] = useSearchParams()
  const tab = (params.get('tab') as TabKey) in TABS ? (params.get('tab') as TabKey) : 'all'
  const [rows, setRows] = useState<Post[] | null>(null)
  const [limit, setLimit] = useState(PAGE)
  const [counts, setCounts] = useState<Partial<Record<TabKey, number>>>({})

  useEffect(() => {
    let q = supabase.from('posts').select('*').order('created_at', { ascending: false }).limit(limit)
    const st = TABS[tab]
    if (st) q = q.in('status', st as unknown as string[])
    if (tab === 'scheduled') q = supabase.from('posts').select('*').eq('status', 'scheduled').order('scheduled_at').limit(limit)
    q.then(({ data }) => setRows((data ?? []) as Post[]))
  }, [tab, limit])

  useEffect(() => {
    (['draft', 'pending', 'scheduled', 'failed'] as TabKey[]).forEach((k) => {
      supabase.from('posts').select('id', { count: 'exact', head: true }).in('status', TABS[k] as unknown as string[])
        .then(({ count }) => setCounts((c) => ({ ...c, [k]: count ?? 0 })))
    })
  }, [])

  return (
    <motion.div variants={stagger.container} initial="hidden" animate="show">
      <motion.div className="page-head" variants={stagger.item}>
        <div><h1>{t.posts.title}</h1><p>{t.posts.subtitle}</p></div>
        <div className="page-actions"><button className="btn btn-dark" onClick={() => nav('/compose')}><I.plus />{t.nav.newPost}</button></div>
      </motion.div>

      <motion.div className="tabs-line" variants={stagger.item}>
        <div className="segmented">
          {(Object.keys(TABS) as TabKey[]).map((k) => (
            <button key={k} className={tab === k ? 'on' : ''} onClick={() => { setRows(null); setLimit(PAGE); setParams(k === 'all' ? {} : { tab: k }) }}>
              {tab === k && <motion.span layoutId="seg-posts" className="seg-pill" transition={{ type: 'spring', stiffness: 500, damping: 38 }} />}
              {t.posts.tabs[k]}{!!counts[k] && <span className="muted" style={{ marginLeft: 6 }}>{counts[k]}</span>}
            </button>
          ))}
        </div>
      </motion.div>

      <motion.div className="card" variants={stagger.item}>
        {rows === null ? <p className="muted">{t.common.loading}</p> : !rows.length ? (
          <div className="empty"><I.stack style={{ width: 28, height: 28 }} /><b>{t.posts.empty}</b></div>
        ) : (
          <div className="table-wrap">
            <table className="tbl cards posts-tbl">
              <thead>
                <tr><th>{t.account.post}</th><th>{t.posts.targets}</th><th>{t.account.status}</th><th>{t.posts.when}</th><th>{t.posts.author}</th></tr>
              </thead>
              <tbody>
                <AnimatePresence initial={false}>
                  {rows.map((p, i) => {
                    const accs = p.target_account_ids.map((a) => store.accountById.get(a)).filter(Boolean)
                    const author = p.created_by ? store.adminById.get(p.created_by) : undefined
                    const fmt = igFormat(p, accs.map((a) => a!.platform))
                    const ended = fmt === 'story' && p.status === 'published' && storyEnded(p)
                    return (
                      <motion.tr key={p.id} className={`click${ended ? ' story-ended' : ''}`} onClick={() => nav(`/post/${p.id}`)} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: Math.min(i, 12) * 0.02 }}>
                        <td><span className="post-cell"><Thumb media={p.media} kind={p.media_kind} /><FormatBadge format={fmt} /><span className="ellipsis">{p.caption || (fmt === 'story' ? <span className="muted">{t.posts.storyNoText}</span> : '—')}</span></span></td>
                        <td>
                          <span className="hstack" style={{ gap: 4, flexWrap: 'nowrap' }}>
                            {accs.slice(0, 5).map((a) => <Plat key={a!.id} platform={a!.platform} />)}
                            {p.target_group_ids.map((g) => <span key={g} className="pill">{store.groups.find((x) => x.id === g)?.name ?? '—'}</span>)}
                            {accs.length > 5 && <span className="muted small">+{accs.length - 5}</span>}
                          </span>
                        </td>
                        <td>{ended ? <span className="pill st st-draft"><span className="d" />{t.posts.storyEnded}</span> : <StatusPill status={p.status} />}</td>
                        <td style={{ whiteSpace: 'nowrap' }}>{p.published_at ? dateTime(p.published_at) : p.scheduled_at ? dateTime(p.scheduled_at) : <span className="muted">{t.posts.now}</span>}</td>
                        <td className="muted hide-cards" style={{ whiteSpace: 'nowrap' }}>{p.external ? 'Escendo' : author?.display_name || author?.email?.split('@')[0] || '—'}</td>
                      </motion.tr>
                    )
                  })}
                </AnimatePresence>
              </tbody>
            </table>
          </div>
        )}
        {rows && rows.length >= limit && <div style={{ textAlign: 'center', marginTop: 12 }}><button className="btn btn-light btn-sm" onClick={() => setLimit((l) => l + PAGE)}>{t.journal.more}</button></div>}
      </motion.div>
    </motion.div>
  )
}
