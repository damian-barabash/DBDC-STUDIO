import { useEffect, useRef, useState } from 'react'
import { useI18n } from '../i18n'
import { signedUrl } from '../lib/media'
import type { MediaItem, PostStatus } from '../lib/types'
import { endOfDay, periodFor, startOfDay, type Period } from '../lib/metrics'
import { I } from './Icons'
import { Popover } from './ui'

/** Миниатюра поста: фото/первый кадр видео из приватного хранилища */
export function Thumb({ media, kind }: { media?: MediaItem[]; kind?: string }) {
  const first = media?.[0]
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    if (first?.path) signedUrl(first.path).then((u) => live && setUrl(u))
    return () => { live = false }
  }, [first?.path])
  return (
    <span className="thumb">
      {url && first?.kind === 'photo' ? <img src={url} alt="" loading="lazy" />
        : url && first?.kind === 'video' ? <video src={url + '#t=0.5'} muted preload="metadata" playsInline />
        : kind === 'video' ? <I.video /> : kind === 'photo' || kind === 'carousel' ? <I.image /> : <I.text />}
    </span>
  )
}

export function StatusPill({ status }: { status: PostStatus | string }) {
  const { t } = useI18n()
  const cls = status === 'published' ? 'pill dark' : status === 'failed' || status === 'rejected' ? 'pill warn' : status === 'draft' ? 'pill outline' : 'pill'
  return <span className={cls}><span className="d" />{(t.status as Record<string, string>)[status] ?? status}</span>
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
    <b className={neg ? 'neg' : ''}>
      {neg ? <I.arrowDown style={{ width: 12, height: 12 }} /> : <I.arrowUp style={{ width: 12, height: 12 }} />}
      {pct(value)}
    </b>
  )
}
