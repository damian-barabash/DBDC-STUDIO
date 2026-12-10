import { useEffect, useRef, useState } from 'react'
import { motion } from 'motion/react'
import { useI18n } from '../i18n'
import { mediaPath, signedUrl, toJpeg, uploadWithProgress } from '../lib/media'
import type { ReelCover } from '../lib/types'
import { I } from './Icons'
import { Segmented, useToast } from './ui'

/**
 * Обложка Reels: кадр из видео (ползунок) или своя картинка.
 * Кадр сохраняем и как время (thumb_offset для Instagram), и как JPEG — для превью в VULYK.
 */
export function CoverPicker({ videoSrc, uid, value, onChange }: {
  videoSrc: string
  uid: string
  value: ReelCover | null
  onChange: (c: ReelCover | null) => void
}) {
  const { t } = useI18n()
  const toast = useToast()
  const videoRef = useRef<HTMLVideoElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const [mode, setMode] = useState<'frame' | 'image'>(value?.mode ?? 'frame')
  const [dur, setDur] = useState(0)
  const [pos, setPos] = useState((value?.offset_ms ?? 0) / 1000)
  const [busy, setBusy] = useState(false)
  const [imgUrl, setImgUrl] = useState<string | null>(null)
  const saveTimer = useRef<ReturnType<typeof setTimeout>>(undefined)

  useEffect(() => {
    if (value?.mode === 'image' && value.path) signedUrl(value.path).then(setImgUrl)
  }, [value?.mode, value?.path])

  function seek(s: number) {
    setPos(s)
    if (videoRef.current) videoRef.current.currentTime = s
    // сохраняем кадр после остановки ползунка
    clearTimeout(saveTimer.current)
    saveTimer.current = setTimeout(() => captureFrame(s), 450)
  }

  async function captureFrame(s: number) {
    const v = videoRef.current
    if (!v || !v.videoWidth) return
    try {
      if (Math.abs(v.currentTime - s) > 0.05) await new Promise<void>((r) => { v.currentTime = s; v.addEventListener('seeked', () => r(), { once: true }) })
      const scale = Math.min(1, 1080 / Math.max(v.videoWidth, v.videoHeight))
      const c = document.createElement('canvas')
      c.width = Math.round(v.videoWidth * scale); c.height = Math.round(v.videoHeight * scale)
      c.getContext('2d')!.drawImage(v, 0, 0, c.width, c.height)
      const blob = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/jpeg', 0.86))
      if (!blob) return
      setBusy(true)
      const path = mediaPath(uid, 'jpg')
      await uploadWithProgress(blob, path, 'image/jpeg', () => {})
      onChange({ mode: 'frame', offset_ms: Math.round(s * 1000), path })
    } catch {
      // кадр не снять (CORS и т.п.) — Instagram всё равно получит время кадра
      onChange({ mode: 'frame', offset_ms: Math.round(s * 1000) })
    } finally { setBusy(false) }
  }

  async function pickImage(f: File | undefined) {
    if (!f) return
    setBusy(true)
    try {
      const { blob } = await toJpeg(f)
      const path = mediaPath(uid, 'jpg')
      await uploadWithProgress(blob, path, 'image/jpeg', () => {})
      onChange({ mode: 'image', path })
      setImgUrl(URL.createObjectURL(blob))
    } catch { toast(t.compose.coverFailed, 'err') }
    setBusy(false)
  }

  const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}.${Math.floor((s % 1) * 10)}`

  return (
    <div className="cover-pick">
      <div className="hstack" style={{ justifyContent: 'space-between', gap: 8 }}>
        <span className="cover-title"><I.image />{t.compose.cover}</span>
        <Segmented id="cover" value={mode} onChange={(m) => { setMode(m); if (m === 'frame') onChange(value?.mode === 'frame' ? value : null) }}
          options={[{ value: 'frame', label: t.compose.coverFrame }, { value: 'image', label: t.compose.coverImage }]} />
      </div>
      <div className="cover-body">
        <div className="cover-preview">
          {mode === 'frame' ? (
            <video ref={videoRef} src={videoSrc} muted playsInline preload="auto" crossOrigin="anonymous"
              onLoadedMetadata={(e) => { setDur(e.currentTarget.duration || 0); e.currentTarget.currentTime = pos }} />
          ) : imgUrl ? <img src={imgUrl} alt="" /> : (
            <button className="cover-empty" onClick={() => fileRef.current?.click()}><I.upload /><span>{t.compose.coverUpload}</span></button>
          )}
          {busy && <motion.span className="cover-busy" initial={{ opacity: 0 }} animate={{ opacity: 1 }}><motion.span animate={{ rotate: 360 }} transition={{ repeat: Infinity, duration: 0.9, ease: 'linear' }} style={{ display: 'grid' }}><I.retry /></motion.span></motion.span>}
          {value && !busy && <span className="cover-ok"><I.check /></span>}
        </div>
        <div className="cover-ctrl">
          {mode === 'frame' ? (
            <>
              <input type="range" className="range" min={0} max={Math.max(0.1, dur)} step={0.1} value={pos}
                onChange={(e) => seek(Number(e.target.value))} aria-label={t.compose.coverFrame} disabled={!dur} />
              <div className="muted small" style={{ display: 'flex', justifyContent: 'space-between' }}><span>{fmt(pos)}</span><span>{dur ? fmt(dur) : '—'}</span></div>
              <p className="muted small" style={{ margin: 0 }}>{t.compose.coverFrameHint}</p>
            </>
          ) : (
            <>
              <button className="btn btn-light btn-sm" onClick={() => fileRef.current?.click()} disabled={busy}><I.upload />{imgUrl ? t.compose.coverReplace : t.compose.coverUpload}</button>
              <p className="muted small" style={{ margin: 0 }}>{t.compose.coverImageHint}</p>
            </>
          )}
          {value && <button className="btn btn-ghost btn-sm" style={{ alignSelf: 'flex-start' }} onClick={() => { onChange(null); setImgUrl(null) }}><I.x />{t.compose.coverReset}</button>}
          <p className="muted small" style={{ margin: 0 }}>{t.compose.coverNote}</p>
        </div>
      </div>
      <input ref={fileRef} type="file" hidden accept="image/*" onChange={(e) => { pickImage(e.target.files?.[0]); e.target.value = '' }} />
    </div>
  )
}
