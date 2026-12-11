import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { AnimatePresence, motion } from 'motion/react'
import { supabase } from '../lib/supabase'
import { aiCall, ApiError } from '../lib/api'
import { useI18n } from '../i18n'
import { useStore } from '../lib/store'
import { CAPTION_LIMITS, PLATFORMS, type AiReview, type MediaItem, type Platform, type Post, type TiktokOptions, type ReelCover } from '../lib/types'
import { MAX_PHOTOS, MAX_VIDEO, isImage, isVideo, kindOf, makeExtras, mediaPath, signedUrl, toJpeg, uploadWithProgress, videoMeta } from '../lib/media'
import { heatmap, nextBestSlot, toLocalInput } from '../lib/metrics'
import { ScoreRing } from '../components/Charts'
import { I, Plat } from '../components/Icons'
import { Segmented, Switch, stagger, useToast } from '../components/ui'
import { usePin } from '../components/Pin'
import { CoverPicker } from '../components/CoverPicker'
import { errText } from '../components/Shell'
import { loadTargets } from './Dashboard'

type Tile = MediaItem & { key: string; src: string; progress: number | null; compress?: number | null }

export default function Compose() {
  const { id } = useParams()
  const [params] = useSearchParams()
  const i18n = useI18n()
  const { t, fill, dateTime } = i18n
  const store = useStore()
  const nav = useNavigate()
  const toast = useToast()
  const pin = usePin()
  const fileRef = useRef<HTMLInputElement>(null)

  const [postId, setPostId] = useState<string | null>(id ?? null)
  const [loaded, setLoaded] = useState(!id)
  const [tiles, setTiles] = useState<Tile[]>([])
  const [caption, setCaption] = useState('')
  const [perAcc, setPerAcc] = useState<Record<string, string>>({})
  const [tab, setTab] = useState<string>('general')
  const [accIds, setAccIds] = useState<string[]>(() => (params.get('account') ? [params.get('account')!] : []))
  const [groupIds, setGroupIds] = useState<string[]>([])
  const [mode, setMode] = useState<'now' | 'schedule'>(params.get('date') ? 'schedule' : 'now')
  const [when, setWhen] = useState(() => {
    const d = params.get('date')
    if (d) { const x = new Date(d + 'T10:00'); return toLocalInput(x.getTime() > Date.now() ? x : new Date(Date.now() + 3600e3)) }
    return toLocalInput(new Date(Date.now() + 3600e3))
  })
  const [igType, setIgType] = useState<'reel' | 'story'>('reel')
  const [firstComment, setFirstComment] = useState('')
  const [cover, setCover] = useState<ReelCover | null>(null)
  const [tt, setTt] = useState<TiktokOptions>({ allow_comment: true, allow_duet: true, allow_stitch: true, ai_generated: false })
  const [review, setReview] = useState<AiReview | null>(null)
  const [reviewCached, setReviewCached] = useState(false)
  const [ideas, setIdeas] = useState<{ title: string; caption: string; hashtags: string[] }[]>([])
  const [topic, setTopic] = useState('')
  const [aiBusy, setAiBusy] = useState<string | null>(null)
  // Язык ответа ИИ: 'auto' = как в исходном тексте; выбор запоминается в браузере
  const [aiLang, setAiLang] = useState<string>(() => { try { return localStorage.getItem('vulyk.aiLang') || 'auto' } catch { return 'auto' } })
  const [aiLangOther, setAiLangOther] = useState<string>(() => { try { return localStorage.getItem('vulyk.aiLangOther') || '' } catch { return '' } })
  useEffect(() => { try { localStorage.setItem('vulyk.aiLang', aiLang); localStorage.setItem('vulyk.aiLangOther', aiLangOther) } catch { /* private mode */ } }, [aiLang, aiLangOther])
  const outLang = aiLang === 'other' ? (aiLangOther.trim() || 'auto') : aiLang
  const [aiTab, setAiTab] = useState<'check' | 'ideas'>('check')
  const [busy, setBusy] = useState(false)
  const [over, setOver] = useState(false)
  const [best, setBest] = useState<{ dow: number; slot: number } | null>(null)

  // Загрузка черновика для редактирования
  useEffect(() => {
    if (!id) return
    supabase.from('posts').select('*').eq('id', id).maybeSingle().then(async ({ data }) => {
      const p = data as Post | null
      if (!p || !['draft', 'pending_approval', 'rejected'].includes(p.status)) { nav(`/post/${id}`, { replace: true }); return }
      setCaption(p.caption)
      setPerAcc(p.account_captions ?? {})
      setAccIds(p.target_account_ids)
      setGroupIds(p.target_group_ids)
      if (p.scheduled_at) { setMode('schedule'); setWhen(toLocalInput(new Date(p.scheduled_at))) }
      setIgType(p.options?.instagram_type ?? 'reel')
      setFirstComment(p.options?.first_comment ?? '')
      setCover(p.options?.cover ?? null)
      if (p.options?.tiktok) setTt((x) => ({ ...x, ...p.options.tiktok }))
      setReview(p.ai_review)
      const urls = await Promise.all(p.media.map((m) => signedUrl(m.path)))
      setTiles(p.media.map((m, i) => ({ ...m, key: m.path, src: urls[i] ?? '', progress: null })))
      setLoaded(true)
    })
  }, [id]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { loadTargets().then((ts) => setBest(heatmap(ts.filter((x) => x.published_at && Date.now() - new Date(x.published_at).getTime() < 90 * 864e5)).best)) }, [])

  // Итоговый список аккаунтов: выбранные + из выбранных групп
  const effective = useMemo(() => {
    const set = new Set(accIds)
    for (const a of store.visibleAccounts) if (a.group_id && groupIds.includes(a.group_id)) set.add(a.id)
    return store.visibleAccounts.filter((a) => set.has(a.id))
  }, [accIds, groupIds, store.visibleAccounts])
  const platforms = [...new Set(effective.map((a) => a.platform as Platform))]
  const zTiktok = effective.some((a) => a.platform === 'tiktok' && a.provider === 'zernio')
  // выбранная обложка Reels становится и превью видео в VULYK
  const media: MediaItem[] = tiles.map(({ key: _k, src: _s, progress: _p, compress: _c, ...m }) =>
    m.kind === 'video' && cover?.path && igType === 'reel' ? { ...m, poster: cover.path } : m)
  const mk = kindOf(media)
  const uploading = tiles.some((x) => x.progress !== null || x.compress != null)

  const warnings: string[] = []
  if (platforms.includes('tiktok') && mk !== 'video') warnings.push(t.compose.warnTiktokVideo)
  if (platforms.includes('instagram') && mk === 'text') warnings.push(t.compose.warnIgMedia)
  if (platforms.includes('tiktok') && mk === 'video') warnings.push(t.compose.warnTiktokInbox)
  if (mode === 'schedule' && new Date(when).getTime() < Date.now() + 60_000) warnings.push(t.compose.warnTime)
  const capFor = (accId: string) => perAcc[accId]?.trim() ? perAcc[accId] : caption
  const overLimit = effective.filter((a) => capFor(a.id).length > (CAPTION_LIMITS[a.platform as Platform] ?? 2200))
  const blocking = (platforms.includes('tiktok') && mk !== 'video') || (platforms.includes('instagram') && mk === 'text') || overLimit.length > 0 || (mode === 'schedule' && new Date(when).getTime() < Date.now() + 60_000)

  /* ───── Медиа ───── */
  async function addFiles(files: FileList | File[]) {
    const list = Array.from(files)
    if (!list.length) return
    const hasVideo = tiles.some((x) => x.kind === 'video')
    const vids = list.filter(isVideo), imgs = list.filter(isImage)
    if (vids.length + imgs.length < list.length) toast(t.compose.badType, 'err')
    if ((vids.length && (imgs.length || tiles.some((x) => x.kind === 'photo'))) || (imgs.length && hasVideo)) return toast(t.compose.mixed, 'err')
    if (vids.length > 1 || (vids.length && hasVideo)) return toast(t.compose.oneVideo, 'err')
    if (vids.some((f) => f.size > MAX_VIDEO)) return toast(t.compose.tooBig, 'err')
    const room = MAX_PHOTOS - tiles.length
    for (const f of [...vids, ...imgs.slice(0, room)]) {
      const key = crypto.randomUUID()
      const video = isVideo(f)
      const tile: Tile = { key, kind: video ? 'video' : 'photo', path: '', mime: video ? (f.type || 'video/mp4') : 'image/jpeg', size: f.size, src: URL.createObjectURL(f), progress: 0, compress: video ? 0 : null }
      setTiles((x) => [...x, tile])
      try {
        let blob: Blob = f, w = 0, h = 0
        if (video) ({ w, h } = await videoMeta(f))
        else ({ blob, w, h } = await toJpeg(f))
        const ext = video ? (f.name.split('.').pop() ?? 'mp4').toLowerCase() : 'jpg'
        const path = mediaPath(store.me.id, ext)
        const patch = (v: Partial<Tile>) => setTiles((x) => x.map((y) => (y.key === key ? { ...y, ...v } : y)))
        // Сжатые копии делаем параллельно с загрузкой оригинала: после публикации оригинал удаляется,
        // а для просмотра остаются они (видео ≈480p без звука + обложка, фото ≈1080 px)
        const extras = makeExtras(f, blob, video, (c) => patch({ compress: c })).catch(() => ({} as Partial<MediaItem>))
        await uploadWithProgress(blob, path, tile.mime, (p) => patch({ progress: p }))
        patch({ path, size: blob.size, w, h, progress: null })
        patch({ ...(await extras), compress: null })
      } catch (e) {
        setTiles((x) => x.filter((y) => y.key !== key))
        toast((e as Error).message === 'too_big' ? t.compose.tooBig : errText(e, i18n), 'err')
      }
    }
  }
  function removeTile(k: string) {
    const tile = tiles.find((x) => x.key === k)
    setTiles((x) => x.filter((y) => y.key !== k))
    // Файл, ещё не сохранённый в посте, удаляем из хранилища сразу
    const files = [tile?.path, tile?.preview, tile?.poster].filter(Boolean) as string[]
    if (files.length && !postId) supabase.storage.from('vulyk-media').remove(files)
  }
  function onDrop(e: DragEvent) {
    e.preventDefault()
    setOver(false)
    if (e.dataTransfer.files?.length) addFiles(e.dataTransfer.files)
  }

  /* ───── ИИ ───── */
  async function ai<T>(kind: 'review' | 'adapt' | 'ideas', payload: Record<string, unknown>) {
    setAiBusy(kind)
    try {
      return await aiCall<T>(kind, { lang: i18n.lang, out_lang: outLang, platforms, media_kind: mk, ...payload })
    } catch (e) {
      if (e instanceof ApiError && e.code === 'ai_daily_limit') toast(fill(t.compose.aiLimit, { n: e.data.limit ?? '' }), 'err')
      else toast(errText(e, i18n), 'err')
      return null
    } finally { setAiBusy(null) }
  }
  async function doReview() {
    if (!caption.trim()) return toast(t.compose.aiNeedText, 'err')
    const r = await ai<AiReview>('review', { caption })
    if (r) { setReview(r.result); setReviewCached(r.cached) }
  }
  async function doAdapt() {
    if (!caption.trim()) return toast(t.compose.aiNeedText, 'err')
    if (!effective.length) return toast(t.compose.aiNeedTargets, 'err')
    if (aiLang === 'other' && !aiLangOther.trim()) return toast(t.compose.aiLangNeed, 'err')
    const r = await ai<{ language?: string; captions: { platform: string; caption: string }[] }>('adapt', { caption })
    if (!r) return
    if (r.result.language) toast(fill(t.compose.aiLangDone, { lang: r.result.language }))
    const next = { ...perAcc }
    for (const c of r.result.captions) for (const a of effective.filter((x) => x.platform === c.platform)) next[a.id] = c.caption
    setPerAcc(next)
    const firstAcc = effective.find((a) => r.result.captions.some((c) => c.platform === a.platform))
    if (firstAcc) setTab(firstAcc.id)
  }
  async function doIdeas() {
    const r = await ai<{ ideas: { title: string; caption: string; hashtags: string[] }[] }>('ideas', { topic })
    if (r) setIdeas(r.result.ideas)
  }

  /* ───── Сохранение и отправка ───── */
  async function save(status: 'draft' | 'pending_approval'): Promise<string | null> {
    const effIds = new Set(effective.map((a) => a.id))
    const accountCaptions = Object.fromEntries(Object.entries(perAcc).filter(([k, v]) => effIds.has(k) && v.trim() && v !== caption))
    const row = {
      caption, account_captions: accountCaptions, media, media_kind: mk,
      target_account_ids: accIds, target_group_ids: groupIds,
      options: { ...(platforms.includes('instagram') && mk === 'video' ? { instagram_type: igType } : {}), ...(zTiktok ? { tiktok: tt } : {}), ...(firstComment.trim() ? { first_comment: firstComment.trim() } : {}), ...(platforms.includes('instagram') && mk === 'video' && igType === 'reel' && cover ? { cover } : {}) },
      scheduled_at: mode === 'schedule' ? new Date(when).toISOString() : null,
      ai_review: review, status,
    }
    const q = postId ? supabase.from('posts').update(row).eq('id', postId).select('id').single() : supabase.from('posts').insert(row).select('id').single()
    const { data, error } = await q
    if (error) { toast(errText(error, i18n), 'err'); return null }
    setPostId(data.id)
    return data.id
  }

  const approval = store.settings.approval_required === true
  async function submit(kind: 'draft' | 'approval' | 'publish') {
    if (uploading) return
    setBusy(true)
    try {
      if (kind === 'draft') { if (await save('draft')) toast(t.compose.draftSaved); return }
      if (!effective.length) return toast(t.errors.no_accounts, 'err')
      if (!caption.trim() && mk === 'text') return toast(t.errors.caption_empty, 'err')
      if (kind === 'approval') {
        const pid = await save('pending_approval')
        if (pid) { toast(t.compose.sentToApproval); nav(`/post/${pid}`) }
        return
      }
      const pid = await save('draft')
      if (!pid) return
      try {
        await pin('publish_post', { post_id: pid })
        toast(mode === 'schedule' ? t.posts.scheduledOk : t.posts.sentOk)
        nav(`/post/${pid}`)
      } catch (e) {
        if (!(e instanceof ApiError && e.code === 'cancelled')) toast(errText(e, i18n), 'err')
      }
    } finally { setBusy(false) }
  }

  if (!loaded) return <div className="card"><p className="muted">{t.common.loading}</p></div>

  const bestDate = nextBestSlot(best)
  const groupsWithAccs = store.groups.filter((g) => store.visibleAccounts.some((a) => a.group_id === g.id))
  const toggle = (arr: string[], v: string) => (arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v])
  const tabAcc = tab !== 'general' ? effective.find((a) => a.id === tab) : undefined
  const curText = tabAcc ? perAcc[tabAcc.id] ?? caption : caption

  const langPicker = (
    <div className="hstack ai-lang" style={{ marginTop: 10, gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
      <span className="muted small">{t.compose.aiLang}</span>
      <select className="select sm" style={{ flex: '0 1 190px' }} value={aiLang} onChange={(e) => setAiLang(e.target.value)}>
        <option value="auto">{t.compose.aiLangAuto}</option>
        <option value="en">English</option>
        <option value="pl">Polski</option>
        <option value="uk">Українська</option>
        <option value="ru">Русский</option>
        <option value="other">{t.compose.aiLangOther}</option>
      </select>
      {aiLang === 'other' && (
        <input className="input" style={{ flex: '1 1 160px', height: 32, fontSize: 12.5 }} placeholder={t.compose.aiLangOtherPh} value={aiLangOther} maxLength={40} onChange={(e) => setAiLangOther(e.target.value)} />
      )}
    </div>
  )

  return (
    <motion.div variants={stagger.container} initial="hidden" animate="show">
      <motion.div className="page-head" variants={stagger.item}>
        <div><h1>{id ? t.compose.editTitle : t.compose.title}</h1></div>
      </motion.div>

      <div className="compose">
        <div className="stack">
          {/* Медиа */}
          <motion.div className="card" variants={stagger.item}>
            <div className="card-head"><div><h3><I.image />{t.compose.media}</h3></div></div>
            <div className={`dropzone${over ? ' over' : ''}`} onDragOver={(e) => { e.preventDefault(); setOver(true) }} onDragLeave={() => setOver(false)} onDrop={onDrop}>
              <I.upload />
              <b style={{ color: 'var(--ink)' }}>{t.compose.drop}</b>
              <span className="small">{t.compose.dropHint}</span>
              <button className="btn btn-light btn-sm" style={{ marginTop: 6 }} onClick={() => fileRef.current?.click()}>{t.compose.choose}</button>
              <input ref={fileRef} type="file" hidden multiple accept="video/mp4,video/quicktime,video/webm,image/*" onChange={(e) => { if (e.target.files) addFiles(e.target.files); e.target.value = '' }} />
            </div>
            {tiles.length > 0 && (
              <motion.div className="media-grid" layout>
                <AnimatePresence>
                  {tiles.map((x, i) => (
                    <motion.div key={x.key} className="media-tile" layout initial={{ opacity: 0, scale: 0.8 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.8 }}>
                      {x.kind === 'video' ? <video src={x.src} muted playsInline preload="metadata" /> : <img src={x.src} alt="" />}
                      {tiles.length > 1 && <span className="idx">{i + 1}</span>}
                      {(x.progress !== null || x.compress != null) && (() => {
                        const up = x.progress !== null
                        const p = Math.max(0, Math.min(100, Math.round((up ? x.progress : x.compress) ?? 0)))
                        return (
                          <span className="tile-busy" aria-live="polite" aria-label={fill(up ? t.compose.uploading : t.compose.compressing, { p })}>
                            <span className="ring" style={{ ['--p' as string]: p }}><b>{p}<small>%</small></b></span>
                            <span className="lbl">{up ? t.compose.uploadingShort : t.compose.compressingShort}</span>
                          </span>
                        )
                      })()}
                      <button className="rm" onClick={() => removeTile(x.key)} aria-label={t.common.delete}><I.x /></button>
                    </motion.div>
                  ))}
                </AnimatePresence>
              </motion.div>
            )}
          </motion.div>

          {/* Текст */}
          <motion.div className="card" variants={stagger.item}>
            <div className="card-head"><div><h3><I.text />{t.compose.caption}</h3></div></div>
            {effective.length > 0 && (
              <div className="caption-tabs">
                <button className={`chip-toggle${tab === 'general' ? ' on' : ''}`} onClick={() => setTab('general')}>{t.compose.general}</button>
                {effective.map((a) => (
                  <button key={a.id} className={`chip-toggle${tab === a.id ? ' on' : ''}`} onClick={() => setTab(a.id)}>
                    <Plat platform={a.platform} light={tab !== a.id} />{a.handle}{perAcc[a.id]?.trim() && perAcc[a.id] !== caption ? ' •' : ''}
                  </button>
                ))}
              </div>
            )}
            <textarea className="textarea" placeholder={t.compose.captionPh} value={curText} maxLength={2200}
              onChange={(e) => (tabAcc ? setPerAcc({ ...perAcc, [tabAcc.id]: e.target.value }) : setCaption(e.target.value))} />
            <div className="counter">
              {(platforms.length ? platforms : PLATFORMS).map((p) => {
                const len = tabAcc ? curText.length : Math.max(caption.length, ...effective.filter((a) => a.platform === p).map((a) => capFor(a.id).length))
                const max = CAPTION_LIMITS[p]
                return <span key={p} className={len > max ? 'over' : ''}>{t.platform[p]} {fill(t.compose.chars, { n: len, max })}</span>
              })}
            </div>
            {overLimit.length > 0 && <div className="warn-line" style={{ marginTop: 10 }}><I.alert />{overLimit.map((a) => fill(t.compose.over, { platform: `${t.platform[a.platform]} ${a.handle}` })).join(' · ')}</div>}
          </motion.div>

          {/* ИИ */}
          <motion.div className="card" variants={stagger.item}>
            <div className="card-head">
              <div><h3><I.sparkle />{t.compose.ai}</h3></div>
              <Segmented id="ai" value={aiTab} onChange={setAiTab} options={[{ value: 'check', label: t.compose.aiCheck }, { value: 'ideas', label: t.compose.aiIdeas }]} />
            </div>
            <AnimatePresence mode="wait">
              {aiTab === 'check' ? (
                <motion.div key="check" initial={{ opacity: 0, x: -10 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: 10 }}>
                  <div className="hstack">
                    <button className="btn btn-dark btn-sm" disabled={!!aiBusy} onClick={doReview}><I.sparkle />{aiBusy === 'review' ? t.common.loading : t.compose.aiCheck}</button>
                    <button className="btn btn-light btn-sm" disabled={!!aiBusy} onClick={doAdapt}>{aiBusy === 'adapt' ? t.common.loading : t.compose.aiAdapt}</button>
                  </div>
                  {langPicker}
                  <AnimatePresence>
                    {review && (
                      <motion.div className="ai-box" style={{ marginTop: 12 }} initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }}>
                        <div className="hstack" style={{ alignItems: 'center', gap: 14 }}>
                          <ScoreRing score={review.score} />
                          <div>
                            <div className="muted small">{t.compose.aiScore}</div>
                            <b>{t.compose.aiVerdict[review.verdict]}</b>
                            {reviewCached && <div className="muted small">{t.compose.aiCached}</div>}
                          </div>
                        </div>
                        {review.issues.length > 0 && <ul style={{ margin: '12px 0 0', paddingLeft: 18, fontSize: 13 }}>{review.issues.map((x, i) => <li key={i} style={{ marginBottom: 4 }}>{x}</li>)}</ul>}
                        {review.suggestion && (
                          <>
                            <div className="muted small" style={{ marginTop: 12 }}>{t.compose.aiSuggestion}</div>
                            <div style={{ whiteSpace: 'pre-wrap', fontSize: 13, background: '#fff', borderRadius: 10, padding: 10, marginTop: 6 }}>{review.suggestion}</div>
                            <button className="btn btn-light btn-xs" style={{ marginTop: 8 }} onClick={() => { setCaption(review.suggestion); setTab('general') }}>{t.compose.aiApply}</button>
                          </>
                        )}
                        {review.hashtags.length > 0 && (
                          <div className="hstack" style={{ marginTop: 12, gap: 6 }}>
                            {review.hashtags.map((h) => <span key={h} className="pill outline">{h.startsWith('#') ? h : '#' + h}</span>)}
                            <button className="btn btn-ghost btn-xs" onClick={() => setCaption((c) => c.trimEnd() + '\n\n' + review.hashtags.map((h) => (h.startsWith('#') ? h : '#' + h)).join(' '))}>{t.compose.aiAddTags}</button>
                          </div>
                        )}
                      </motion.div>
                    )}
                  </AnimatePresence>
                </motion.div>
              ) : (
                <motion.div key="ideas" initial={{ opacity: 0, x: 10 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -10 }}>
                  <div className="hstack" style={{ flexWrap: 'nowrap' }}>
                    <input className="input" placeholder={t.compose.aiTopic} value={topic} maxLength={300} onChange={(e) => setTopic(e.target.value)} />
                    <button className="btn btn-dark" disabled={!!aiBusy} onClick={doIdeas}><I.sparkle />{aiBusy === 'ideas' ? t.common.loading : t.compose.aiGenerate}</button>
                  </div>
                  {langPicker}
                  <div className="stack" style={{ gap: 8, marginTop: 12 }}>
                    {ideas.map((x, i) => (
                      <motion.div key={i} className="ai-box" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.05 }}>
                        <b>{x.title}</b>
                        <div style={{ whiteSpace: 'pre-wrap', fontSize: 13, margin: '6px 0' }}>{x.caption}</div>
                        <div className="hstack" style={{ gap: 6 }}>
                          {x.hashtags.map((h) => <span key={h} className="pill outline">{h.startsWith('#') ? h : '#' + h}</span>)}
                          <button className="btn btn-light btn-xs" style={{ marginLeft: 'auto' }} onClick={() => { setCaption(x.caption + (x.hashtags.length ? '\n\n' + x.hashtags.map((h) => (h.startsWith('#') ? h : '#' + h)).join(' ') : '')); setTab('general'); setAiTab('check') }}>{t.compose.aiUse}</button>
                        </div>
                      </motion.div>
                    ))}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </motion.div>
        </div>

        <div className="stack">
          {/* Каналы */}
          <motion.div className="card" variants={stagger.item}>
            <div className="card-head">
              <div><h3><I.globe />{t.compose.targets}</h3>{effective.length > 0 && <p>{fill(t.compose.selected, { n: effective.length })}</p>}</div>
            </div>
            {!store.visibleAccounts.length ? (
              <div className="empty" style={{ padding: 16 }}>
                <p>{t.compose.noAccounts}</p>
                <button className="btn btn-dark btn-sm" onClick={() => nav('/settings?tab=accounts')}>{t.compose.connectFirst}</button>
              </div>
            ) : (
              <>
                {groupsWithAccs.length > 0 && (
                  <div className="target-group" style={{ marginTop: 0 }}>
                    <div className="tg-head"><I.stack style={{ width: 14, height: 14 }} />{t.compose.groups}</div>
                    <div className="target-list">
                      {groupsWithAccs.map((g) => (
                        <button key={g.id} className={`chip-toggle${groupIds.includes(g.id) ? ' on' : ''}`} onClick={() => setGroupIds(toggle(groupIds, g.id))}>
                          <span className="tick">{groupIds.includes(g.id) && <I.check style={{ width: 12, height: 12 }} />}</span>{g.name}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                {PLATFORMS.filter((p) => store.visibleAccounts.some((a) => a.platform === p)).map((p) => (
                  <div key={p} className="target-group">
                    <div className="tg-head"><Plat platform={p} light />{t.platform[p]}</div>
                    <div className="target-list">
                      {store.visibleAccounts.filter((a) => a.platform === p).map((a) => {
                        const viaGroup = !!a.group_id && groupIds.includes(a.group_id)
                        const on = accIds.includes(a.id) || viaGroup
                        const warn = /reconnect/i.test(a.status ?? '')
                        return (
                          <button key={a.id} className={`chip-toggle${on ? ' on' : ''}`} disabled={viaGroup} title={warn ? t.account.reconnect : undefined}
                            onClick={() => setAccIds(toggle(accIds, a.id))} style={viaGroup ? { opacity: 0.75 } : undefined}>
                            <span className="tick">{on && <I.check style={{ width: 12, height: 12 }} />}</span>{a.handle}{warn && ' ⚠'}
                          </button>
                        )
                      })}
                    </div>
                  </div>
                ))}
              </>
            )}
          </motion.div>

          {/* Время */}
          <motion.div className="card" variants={stagger.item}>
            <div className="card-head">
              <div><h3><I.clock />{t.compose.when}</h3></div>
              <Segmented id="when" value={mode} onChange={setMode} options={[{ value: 'now', label: t.compose.now }, { value: 'schedule', label: t.compose.schedule }]} />
            </div>
            <AnimatePresence initial={false}>
              {mode === 'schedule' && (
                <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} style={{ overflow: 'hidden' }}>
                  <input type="datetime-local" className="input" value={when} min={toLocalInput(new Date())} onChange={(e) => setWhen(e.target.value)} />
                  {bestDate && (
                    <button className="btn btn-ghost btn-xs" style={{ marginTop: 8 }} onClick={() => setWhen(toLocalInput(bestDate))}>
                      <I.flame style={{ width: 14, height: 14 }} />{fill(t.compose.bestHint, { slot: dateTime(bestDate) })}
                    </button>
                  )}
                </motion.div>
              )}
            </AnimatePresence>
          </motion.div>

          {/* Параметры */}
          {(platforms.includes('instagram') || platforms.includes('facebook') || platforms.includes('threads')) && (
            <motion.div className="card" variants={stagger.item}>
              <div className="card-head"><div><h3><I.settings />{t.compose.options}</h3></div></div>
              {platforms.includes('instagram') && mk === 'video' && (
                <div className="field" style={{ marginBottom: 12 }}>
                  <span>{t.compose.igType}</span>
                  <Segmented id="ig" value={igType} onChange={setIgType} options={[{ value: 'reel', label: t.compose.reel }, { value: 'story', label: t.compose.story }]} />
                </div>
              )}
              {platforms.includes('instagram') && mk === 'video' && igType === 'reel' && tiles[0]?.src && tiles[0].progress === null && (
                <div style={{ marginBottom: 12 }}>
                  <CoverPicker videoSrc={tiles[0].src} uid={store.me.id} value={cover} onChange={setCover} />
                </div>
              )}
              <label className="field">
                <span>{t.compose.firstComment}</span>
                <input className="input" maxLength={500} placeholder={t.compose.firstCommentPh} value={firstComment} onChange={(e) => setFirstComment(e.target.value)} />
              </label>
            </motion.div>
          )}

          {zTiktok && (
            <motion.div className="card" variants={stagger.item}>
              <div className="card-head"><div><h3><Plat platform="tiktok" />{t.compose.ttTitle}</h3><p>{t.compose.ttPublic}</p></div></div>
              <div className="stack" style={{ gap: 10 }}>
                <div className="hstack" style={{ justifyContent: 'space-between', flexWrap: 'nowrap' }}><span style={{ fontSize: 13 }}>{t.compose.ttComments}</span><Switch on={tt.allow_comment !== false} onChange={(v) => setTt((x) => ({ ...x, allow_comment: v }))} label={t.compose.ttComments} /></div>
                {mk === 'video' && <div className="hstack" style={{ justifyContent: 'space-between', flexWrap: 'nowrap' }}><span style={{ fontSize: 13 }}>{t.compose.ttDuet}</span><Switch on={tt.allow_duet !== false} onChange={(v) => setTt((x) => ({ ...x, allow_duet: v }))} label={t.compose.ttDuet} /></div>}
                {mk === 'video' && <div className="hstack" style={{ justifyContent: 'space-between', flexWrap: 'nowrap' }}><span style={{ fontSize: 13 }}>{t.compose.ttStitch}</span><Switch on={tt.allow_stitch !== false} onChange={(v) => setTt((x) => ({ ...x, allow_stitch: v }))} label={t.compose.ttStitch} /></div>}
                <div className="hstack" style={{ justifyContent: 'space-between', flexWrap: 'nowrap' }}><span style={{ fontSize: 13 }}>{t.compose.ttAi}</span><Switch on={!!tt.ai_generated} onChange={(v) => setTt((x) => ({ ...x, ai_generated: v }))} label={t.compose.ttAi} /></div>
              </div>
              <div className="muted small" style={{ marginTop: 12 }}>
                <a href="https://www.tiktok.com/legal/page/global/music-usage-confirmation/en" target="_blank" rel="noreferrer noopener" style={{ textDecoration: 'underline' }}>{t.compose.ttConsent}</a>
              </div>
            </motion.div>
          )}

          {warnings.length > 0 && (
            <motion.div className="stack" style={{ gap: 6 }} variants={stagger.item}>
              {warnings.map((w) => <div key={w} className="warn-line"><I.info />{w}</div>)}
            </motion.div>
          )}

          <div className="sticky-actions">
            <button className="btn btn-light" disabled={busy || uploading} onClick={() => submit('draft')}>{t.compose.saveDraft}</button>
            {approval ? (
              <button className="btn btn-dark" disabled={busy || uploading || blocking || !effective.length} onClick={() => submit('approval')}>{t.compose.toApproval}</button>
            ) : (
              <button className="btn btn-dark" disabled={busy || uploading || blocking || !effective.length} onClick={() => submit('publish')}>
                <I.check />{mode === 'schedule' ? t.compose.scheduleBtn : t.compose.publish}
              </button>
            )}
          </div>
        </div>
      </div>
    </motion.div>
  )
}
