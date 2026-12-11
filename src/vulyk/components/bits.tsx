import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useI18n } from '../i18n'
import { signedUrl } from '../lib/media'
import type { MediaItem, Post, PostStatus } from '../lib/types'
import { endOfDay, periodFor, startOfDay, type Period } from '../lib/metrics'
import { I } from './Icons'
import { Popover } from './ui'

/** Миниатюра поста: фото/первый кадр видео из приватного хранилища */
export function Thumb({ media, kind }: { media?: MediaItem[]; kind?: string }) {
  const first = media?.[0]
  // для превью берём самое лёгкое: обложку видео / сжатое фото, иначе оригинал
  const src = first ? (first.kind === 'video' ? (first.poster ?? first.path) : (first.preview ?? first.path)) : undefined
  const asImg = !!first && (first.kind === 'photo' || !!first.poster || (first.purged && first.mime.startsWith('image/')))
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    if (src) signedUrl(src).then((u) => live && setUrl(u))
    return () => { live = false }
  }, [src])
  return (
    <span className="thumb">
      {url && asImg ? <img src={url} alt="" loading="lazy" />
        : url && first?.kind === 'video' ? <video src={url + '#t=0.5'} muted preload="metadata" playsInline />
        : kind === 'video' ? <I.video /> : kind === 'photo' || kind === 'carousel' ? <I.image /> : <I.text />}
    </span>
  )
}

export function StatusPill({ status }: { status: PostStatus | string }) {
  const { t } = useI18n()
  // тёмные статусы: зелёный — вышло, красный — ошибка/отклонено, жёлтый — в процессе или ждёт
  const tone = status === 'published' ? 'st-ok'
    : status === 'failed' || status === 'rejected' || status === 'error' ? 'st-bad'
    : status === 'draft' || status === 'cancelled' || status === 'deleted' ? 'st-draft'
    : 'st-wait'
  const live = status === 'publishing' || status === 'processing'
  return <span className={`pill st ${tone}${live ? ' live' : ''}`}><span className="d" />{(t.status as Record<string, string>)[status] ?? status}</span>
}

/** Формат Instagram для видео: сторис или Reels (null — не Instagram-видео) */
export function igFormat(post: Pick<Post, 'options' | 'media_kind' | 'target_account_ids'>, platforms: string[]): 'story' | 'reel' | null {
  if (post.media_kind !== 'video' || !platforms.includes('instagram')) return null
  return post.options?.instagram_type === 'story' ? 'story' : 'reel'
}

/** Сторис живёт 24 часа после публикации */
export const STORY_TTL = 24 * 3600e3
export function storyEnded(post: Pick<Post, 'published_at'>) {
  return !!post.published_at && Date.now() - new Date(post.published_at).getTime() > STORY_TTL
}

export function FormatBadge({ format }: { format: 'story' | 'reel' | null }) {
  const { t } = useI18n()
  if (!format) return null
  return <span className={`fmt-badge ${format}`}>{format === 'story' ? <I.clock /> : <I.video />}{format === 'story' ? t.posts.storyBadge : t.posts.reelBadge}</span>
}

/** Выбор периода: 7 / 30 / 90 дней или свой */
export function PeriodPicker({ value, onChange }: { value: Period; onChange: (p: Period) => void }) {
  const { t, date } = useI18n()
  const ref = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const [from, setFrom] = useState(value.from.toISOString().slice(0, 10))
  const [to, setTo] = useState(value.to.toISOString().slice(0, 10))
  const label = value.key === 'custom' ? `${date(value.from)} — ${date(value.to)}` : t.period[`d${value.key}` as 'd7']
  return (
    <>
      <button ref={ref} className="btn btn-light" onClick={() => setOpen((v) => !v)}>
        <I.calendar />{label}<I.chevronDown style={{ width: 14, height: 14 }} />
      </button>
      <Popover anchor={ref} open={open} onClose={() => setOpen(false)} align="end" width={260}>
        {(['7', '30', '90'] as const).map((k) => (
          <button key={k} className={`pop-item${value.key === k ? ' hl' : ''}`} onClick={() => { onChange(periodFor(k)); setOpen(false) }}>
            {t.period[`d${k}` as 'd7']}{value.key === k && <I.check style={{ marginLeft: 'auto', color: 'var(--ink)' }} />}
          </button>
        ))}
        <div className="pop-sep" />
        <div className="pop-title">{t.period.custom}</div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6, padding: '4px 6px 6px' }}>
          <label className="field"><span className="small">{t.period.from}</span><input type="date" className="input" style={{ height: 34, fontSize: 12, padding: '0 8px' }} value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label className="field"><span className="small">{t.period.to}</span><input type="date" className="input" style={{ height: 34, fontSize: 12, padding: '0 8px' }} value={to} onChange={(e) => setTo(e.target.value)} /></label>
        </div>
        <div style={{ padding: '0 6px 6px' }}>
          <button className="btn btn-dark btn-sm btn-block" disabled={!from || !to || from > to}
            onClick={() => { onChange({ key: 'custom', from: startOfDay(new Date(from)), to: endOfDay(new Date(to)) }); setOpen(false) }}>{t.common.apply}</button>
        </div>
      </Popover>
    </>
  )
}

export function Delta({ value }: { value: number }) {
  const { pct } = useI18n()
  const neg = value < 0
  return (
    <span className={`delta${neg ? ' neg' : ''}`}>
      {neg ? <I.arrowDown /> : <I.arrowUp />}
      {pct(value)}
    </span>
  )
}

/** Карточка показателя: иконка в кружке, подпись, значение + плашка изменения, строка-пояснение */
export function Kpi({ icon, label, value, delta, sub }: { icon?: ReactNode; label: string; value: ReactNode; delta?: number | null; sub?: ReactNode }) {
  return (
    <div className="card kpi" style={icon ? undefined : { gridTemplateColumns: 'minmax(0, 1fr)' }}>
      {icon && <span className="kpi-ico">{icon}</span>}
      <div className="kpi-top">{label}</div>
      <div className="kpi-mid"><span className="kpi-val">{value}</span>{delta != null && <Delta value={delta} />}</div>
      {sub && <div className="kpi-delta">{sub}</div>}
    </div>
  )
}
