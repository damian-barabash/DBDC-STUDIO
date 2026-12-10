import { useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { motion } from 'motion/react'
import { supabase } from '../lib/supabase'
import { ApiError } from '../lib/api'
import { useI18n } from '../i18n'
import { useStore } from '../lib/store'
import { signedUrl } from '../lib/media'
import { er, toLocalInput } from '../lib/metrics'
import type { MediaItem, Post, Target } from '../lib/types'
import { GrowthChart } from '../components/Charts'
import { FormatBadge, StatusPill, STORY_TTL, igFormat, storyEnded } from '../components/bits'
import { I, Plat } from '../components/Icons'
import { Modal, stagger, useConfirm, useToast } from '../components/ui'
import { usePin } from '../components/Pin'
import { errText } from '../components/Shell'

function MediaView({ items }: { items: MediaItem[] }) {
  const [urls, setUrls] = useState<(string | null)[]>([])
  const [idx, setIdx] = useState(0)
  const [posters, setPosters] = useState<(string | null)[]>([])
  const { t } = useI18n()
  useEffect(() => {
    Promise.all(items.map((m) => signedUrl(m.path))).then(setUrls)
    Promise.all(items.map((m) => (m.poster ? signedUrl(m.poster) : Promise.resolve(null)))).then(setPosters)
  }, [items])
  if (!items.length) return null
  const m = items[idx], u = urls[idx]
  const isImg = m.kind === 'photo' || m.mime.startsWith('image/')
  return (
    <div style={{ position: 'relative', borderRadius: 14, overflow: 'hidden', background: 'var(--sunken)', aspectRatio: m.w && m.h ? `${m.w}/${m.h}` : '4/5', maxHeight: 560, margin: '0 auto' }}>
      {u && (!isImg
        ? <video src={u} poster={posters[idx] ?? undefined} controls playsInline style={{ width: '100%', height: '100%', objectFit: 'contain', background: '#000' }} />
        : <motion.img key={u} src={u} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} initial={{ opacity: 0 }} animate={{ opacity: 1 }} />)}
      {items.length > 1 && (
        <>
          <button className="icon-btn" style={{ position: 'absolute', left: 8, top: '50%', marginTop: -19, background: '#fff' }} onClick={() => setIdx((i) => (i - 1 + items.length) % items.length)} aria-label="prev"><I.left /></button>
          <button className="icon-btn" style={{ position: 'absolute', right: 8, top: '50%', marginTop: -19, background: '#fff' }} onClick={() => setIdx((i) => (i + 1) % items.length)} aria-label="next"><I.right /></button>
          <span className="pill dark" style={{ position: 'absolute', bottom: 10, left: '50%', transform: 'translateX(-50%)' }}>{idx + 1} / {items.length}</span>
        </>
      )}
      {m.purged && <span className="pill" title={t.posts.purged} style={{ position: 'absolute', top: 10, left: 10, background: 'rgba(255,255,255,.9)' }}><I.info /> {t.posts.purgedShort}</span>}
    </div>
  )
}

export default function PostPage() {
  const { id } = useParams()
  const i18n = useI18n()
  const { t, compact, dateTime, fill } = i18n
  const store = useStore()
  const nav = useNavigate()
  const toast = useToast()
  const pin = usePin()
  const confirm = useConfirm()
  const [post, setPost] = useState<Post | null | undefined>(undefined)
  const [targets, setTargets] = useState<Target[]>([])
  const [snaps, setSnaps] = useState<{ target_id: string; taken_at: string; views: number | null }[]>([])
  const [rejectOpen, setRejectOpen] = useState(false)
  const [reason, setReason] = useState('')
  const [moveOpen, setMoveOpen] = useState(false)
  const [when, setWhen] = useState('')
  const [busy, setBusy] = useState(false)

  const load = async () => {
    if (!id) return
    const [{ data: p }, { data: ts }] = await Promise.all([
      supabase.from('posts').select('*').eq('id', id).maybeSingle(),
      supabase.from('post_targets').select('*').eq('post_id', id),
    ])
    setPost((p as Post) ?? null)
    setTargets((ts ?? []) as Target[])
    const ids = (ts ?? []).map((x) => x.id)
    if (ids.length) {
      const { data: ms } = await supabase.from('metric_snapshots').select('target_id,taken_at,views').in('target_id', ids).order('taken_at').limit(2000)
      setSnaps(ms ?? [])
    }
  }
  useEffect(() => { load() }, [id]) // eslint-disable-line react-hooks/exhaustive-deps

  if (post === undefined) return <div className="card"><p className="muted">{t.common.loading}</p></div>
  if (!post) return <div className="card"><p className="muted">{t.common.noData}</p></div>

  const author = post.created_by ? store.adminById.get(post.created_by) : undefined
  const approver = post.approved_by ? store.adminById.get(post.approved_by) : undefined
  const editable = ['draft', 'pending_approval', 'rejected'].includes(post.status)
  const sent = !!post.escendo_post_id || !!post.zernio_post_id || !!post.meta_sent
  const approval = store.settings.approval_required === true
  const totals = (['views', 'likes', 'comments', 'shares'] as const).map((k) => ({ k, v: targets.reduce((s, x) => s + (x[k] ?? 0), 0) }))
  // предупреждение про «Входящие» — только для TikTok через Escendo (Zernio публикует сразу)
  const inboxTiktok = (id: string | null) => { const a = id ? store.accountById.get(id) : undefined; return a?.platform === 'tiktok' && a.provider !== 'zernio' }
  const hasTiktok = targets.some((x) => inboxTiktok(x.account_id)) || post.target_account_ids.some(inboxTiktok)
  const fmt = igFormat(post, [...targets.map((x) => x.platform ?? ''), ...post.target_account_ids.map((id) => store.accountById.get(id)?.platform ?? '')])

  async function act(action: string, payload: Record<string, unknown>, ok?: string, after?: () => void) {
    setBusy(true)
    try {
      await pin(action, { post_id: post!.id, ...payload })
      if (ok) toast(ok)
      after ? after() : await load()
    } catch (e) {
      if (!(e instanceof ApiError && e.code === 'cancelled')) toast(errText(e, i18n), 'err')
    }
    setBusy(false)
  }

  async function toApproval() {
    const { error } = await supabase.from('posts').update({ status: 'pending_approval' }).eq('id', post!.id)
    if (error) toast(errText(error, i18n), 'err')
    else { toast(t.compose.sentToApproval); load() }
  }

  const growth = targets.filter((x) => snaps.some((s) => s.target_id === x.id)).map((x) => ({
    label: `${t.platform[x.platform ?? ''] ?? x.platform} · ${store.accountById.get(x.account_id ?? '')?.handle ?? ''}`,
    points: snaps.filter((s) => s.target_id === x.id).map((s) => ({ at: new Date(s.taken_at), v: s.views ?? 0 })),
  }))

  return (
    <motion.div variants={stagger.container} initial="hidden" animate="show">
      <motion.div className="page-head" variants={stagger.item}>
        <div>
          <button className="btn btn-ghost btn-sm" style={{ marginLeft: -10, marginBottom: 6 }} onClick={() => nav(-1)}><I.left />{t.common.back}</button>
          <h1 className="hstack" style={{ gap: 12 }}>{t.posts.open} <FormatBadge format={fmt} />{fmt === 'story' && post.status === 'published' && storyEnded(post) ? <span className="pill st st-draft"><span className="d" />{t.posts.storyEnded}</span> : <StatusPill status={post.status} />}</h1>
          <p>
            {post.external ? t.posts.external : `${t.posts.author}: ${author?.display_name || author?.email || '—'}`}
            {approver && ` · ${t.posts.approvedBy}: ${approver.display_name || approver.email}`}
            {' · '}{post.published_at ? dateTime(post.published_at) : post.scheduled_at ? dateTime(post.scheduled_at) : dateTime(post.created_at)}
          </p>
        </div>
        <div className="page-actions">
          {editable && <button className="btn btn-light" onClick={() => nav(`/compose/${post.id}`)}><I.pencil />{t.posts.editDraft}</button>}
          {post.status === 'draft' && approval && <button className="btn btn-light" onClick={toApproval} disabled={busy}>{t.compose.toApproval}</button>}
          {post.status === 'pending_approval' && <button className="btn btn-light" onClick={() => setRejectOpen(true)} disabled={busy}><I.x />{t.posts.reject}</button>}
          {editable && (!approval || post.status === 'pending_approval') && (
            <button className="btn btn-dark" disabled={busy} onClick={() => act('publish_post', {}, post.scheduled_at ? t.posts.scheduledOk : t.posts.sentOk)}>
              <I.check />{approval ? t.posts.approve : post.scheduled_at ? t.compose.scheduleBtn : t.compose.publish}
            </button>
          )}
          {post.status === 'scheduled' && <button className="btn btn-light" disabled={busy} onClick={() => { setWhen(toLocalInput(new Date(post.scheduled_at ?? Date.now() + 3600e3))); setMoveOpen(true) }}><I.clock />{t.posts.reschedule}</button>}
          {sent && ['failed', 'partly_published'].includes(post.status) && <button className="btn btn-light" disabled={busy} onClick={() => act('retry_post', {}, t.common.done)}><I.retry />{t.posts.retry}</button>}
          {(editable || sent) && <button className="btn btn-danger" disabled={busy} onClick={async () => {
            if (!(await confirm(t.posts.deleteConfirm, { danger: true, ok: t.common.delete }))) return
            if (sent) {
              setBusy(true)
              try {
                const r = await pin<{ left_on_platform?: string[] }>('delete_post', { post_id: post.id })
                const left = [...new Set(r.left_on_platform ?? [])]
                toast(left.length ? fill(t.posts.deletedLeft, { platforms: left.map((x) => t.platform[x] ?? x).join(', ') }) : t.common.done)
                nav('/posts')
              } catch (e) { if (!(e instanceof ApiError && e.code === 'cancelled')) toast(errText(e, i18n), 'err') }
              setBusy(false)
            }
            else supabase.from('posts').delete().eq('id', post.id).then(({ error }) => { if (error) toast(errText(error, i18n), 'err'); else nav('/posts') })
          }}><I.trash />{t.common.delete}</button>}
        </div>
      </motion.div>

      {post.status === 'rejected' && post.reject_reason && <motion.div className="warn-line" variants={stagger.item} style={{ marginBottom: 14 }}><I.info />{fill(t.posts.rejected, { reason: post.reject_reason })}</motion.div>}
      {fmt === 'story' && post.published_at && (() => {
        const ended = storyEnded(post)
        const end = new Date(new Date(post.published_at).getTime() + STORY_TTL)
        const link = targets.find((x) => x.platform === 'instagram')?.permalink
        return (
          <motion.div className={`story-banner${ended ? ' ended' : ''}`} variants={stagger.item}>
            <span className="story-ico">{ended ? <I.clock /> : <span className="live-dot" />}</span>
            <div style={{ flex: 1, minWidth: 0 }}>
              <b>{ended ? t.posts.storyEnded : fill(t.posts.storyLive, { time: i18n.rel(end.toISOString()) })}</b>
              <p>{ended ? t.posts.storyEndedText : t.posts.storyLiveText}</p>
            </div>
            <a className="btn btn-light btn-sm" href={ended ? 'https://www.instagram.com/archive/stories/' : (link ?? 'https://www.instagram.com/')} target="_blank" rel="noreferrer noopener"><I.external />{ended ? t.posts.openArchive : t.posts.openStory}</a>
          </motion.div>
        )
      })()}
      {hasTiktok && <motion.div className="warn-line" variants={stagger.item} style={{ marginBottom: 14 }}><I.info />{t.posts.tiktokInbox}</motion.div>}

      <div className="grid row-2-1">
        <div className="stack">
          <motion.div className="card" variants={stagger.item}>
            <div className={`grid post-body${post.media.length ? ' has-media' : ''}`}>
              {post.media.length > 0 && <MediaView items={post.media} />}
              <div style={{ minWidth: 0 }}>
                <div className="muted small" style={{ marginBottom: 6 }}>{t.posts.caption}</div>
                <div style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{post.caption || <span className="muted">—</span>}</div>
                {Object.keys(post.account_captions ?? {}).length > 0 && (
                  <>
                    <div className="divider" />
                    <div className="muted small" style={{ marginBottom: 8 }}>{t.posts.perPlatform}</div>
                    <div className="stack" style={{ gap: 10 }}>
                      {Object.entries(post.account_captions).map(([accId, c]) => {
                        const a = store.accountById.get(accId)
                        return <div key={accId} className="ai-box"><div className="hstack small" style={{ marginBottom: 6 }}>{a && <Plat platform={a.platform} />}<b>{a?.handle ?? accId}</b></div><div style={{ whiteSpace: 'pre-wrap', fontSize: 13 }}>{c}</div></div>
                      })}
                    </div>
                  </>
                )}
                {post.options?.first_comment && <><div className="divider" /><div className="muted small">{t.compose.firstComment}</div><div>{post.options.first_comment}</div></>}
              </div>
            </div>
          </motion.div>

          <motion.div className="card" variants={stagger.item}>
            <div className="card-head"><div><h3><I.chart />{t.posts.growth}</h3></div></div>
            {growth.length ? <GrowthChart series={growth} /> : <p className="muted">{t.common.noData}</p>}
          </motion.div>
        </div>

        <div className="stack">
          <motion.div className="card" variants={stagger.item}>
            <div className="card-head"><div><h3><I.stack />{t.posts.stats}</h3></div></div>
            <div className="grid" style={{ gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              {totals.map(({ k, v }) => (
                <div key={k} className="ai-box"><div className="muted small">{t.dash[k]}</div><div className="kpi-val" style={{ fontSize: 24, marginTop: 6 }}>{compact(v)}</div></div>
              ))}
            </div>
          </motion.div>
          <motion.div className="card" variants={stagger.item}>
            <div className="card-head"><div><h3><I.globe />{t.posts.targets}</h3></div></div>
            <div className="list">
              {(targets.length ? targets : post.target_account_ids.map((a) => ({ id: a, account_id: a } as Target))).map((x) => {
                const a = x.account_id ? store.accountById.get(x.account_id) : undefined
                const e = x.views != null ? er(x) : null
                return (
                  <div key={x.id} className="list-row" style={{ alignItems: 'flex-start' }}>
                    <Plat platform={a?.platform ?? x.platform ?? ''} />
                    <span className="main-col">
                      <b>{a?.handle ?? '—'}</b>
                      <span className="hstack" style={{ gap: 10 }}>
                        {x.status && <StatusPill status={x.status} />}
                        {x.views != null && <span>{compact(x.views)} · {compact(x.likes)} ♥ · {compact(x.comments)} 💬{e != null && ` · ER ${e.toFixed(1)}%`}</span>}
                      </span>
                      {x.error && <span style={{ color: 'var(--danger)', display: 'block', marginTop: 4 }}>{x.error}</span>}
                    </span>
                    {x.permalink && <a className="icon-btn" style={{ width: 30, height: 30 }} href={x.permalink} target="_blank" rel="noreferrer noopener" aria-label="open"><I.external style={{ width: 15, height: 15 }} /></a>}
                  </div>
                )
              })}
              {post.target_group_ids.map((g) => <div key={g} className="list-row"><span className="plat light"><I.stack /></span><span className="main-col"><b>{store.groups.find((x) => x.id === g)?.name ?? '—'}</b></span></div>)}
            </div>
          </motion.div>
        </div>
      </div>

      <Modal open={rejectOpen} onClose={() => setRejectOpen(false)} label={t.posts.reject}>
        <h2>{t.posts.reject}</h2>
        <label className="field" style={{ marginTop: 12 }}><span>{t.posts.rejectReason}</span>
          <textarea className="textarea" style={{ minHeight: 90 }} value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
        </label>
        <div className="modal-foot">
          <button className="btn btn-ghost" onClick={() => setRejectOpen(false)}>{t.common.cancel}</button>
          <button className="btn btn-dark" onClick={() => { setRejectOpen(false); act('reject_post', { reason }, t.common.done) }}>{t.posts.reject}</button>
        </div>
      </Modal>
      <Modal open={moveOpen} onClose={() => setMoveOpen(false)} label={t.posts.reschedule}>
        <h2>{t.posts.reschedule}</h2>
        <label className="field" style={{ marginTop: 12 }}><span>{t.posts.newTime}</span>
          <input type="datetime-local" className="input" value={when} min={toLocalInput(new Date())} onChange={(e) => setWhen(e.target.value)} />
        </label>
        <div className="modal-foot">
          <button className="btn btn-ghost" onClick={() => setMoveOpen(false)}>{t.common.cancel}</button>
          <button className="btn btn-dark" disabled={!when || new Date(when).getTime() < Date.now()} onClick={() => { setMoveOpen(false); act('reschedule_post', { when: new Date(when).toISOString() }, t.calendar.moved) }}>{t.common.save}</button>
        </div>
      </Modal>
    </motion.div>
  )
}
