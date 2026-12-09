import { MEDIA_BUCKET, SUPABASE_URL, SUPABASE_KEY, supabase } from './supabase'
import type { MediaItem } from './types'

export const MAX_VIDEO = 50 * 1024 * 1024 // лимит файла Supabase Storage на бесплатном плане
export const MAX_PHOTO = 8 * 1024 * 1024 // лимит Escendo для фото
export const MAX_PHOTOS = 20
const VIDEO_TYPES = ['video/mp4', 'video/quicktime', 'video/webm']
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'image/gif']

export const isVideo = (f: File) => VIDEO_TYPES.includes(f.type) || /\.(mp4|mov|webm)$/i.test(f.name)
export const isImage = (f: File) => IMAGE_TYPES.includes(f.type) || /\.(jpe?g|png|webp|heic|heif)$/i.test(f.name)

/** Подписанные ссылки на приватные файлы, кэш на 50 минут */
const cache = new Map<string, { url: Promise<string | null>; at: number }>()
export function signedUrl(path: string): Promise<string | null> {
  const hit = cache.get(path)
  if (hit && Date.now() - hit.at < 50 * 60_000) return hit.url
  const url = supabase.storage.from(MEDIA_BUCKET).createSignedUrl(path, 3600).then(({ data }) => data?.signedUrl ?? null)
  cache.set(path, { url, at: Date.now() })
  return url
}

/** Фото → JPEG (Escendo принимает только JPG до 8 МБ), длинная сторона до 3000 px */
export async function toJpeg(file: File): Promise<{ blob: Blob; w: number; h: number }> {
  const bmp = await createImageBitmap(file).catch(() => null)
  if (!bmp) throw new Error('bad_image')
  const scale = Math.min(1, 3000 / Math.max(bmp.width, bmp.height))
  const w = Math.round(bmp.width * scale), h = Math.round(bmp.height * scale)
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, w, h)
  ctx.drawImage(bmp, 0, 0, w, h)
  bmp.close()
  for (const q of [0.9, 0.82, 0.72, 0.6]) {
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', q))
    if (blob && blob.size <= MAX_PHOTO) return { blob, w, h }
  }
  throw new Error('too_big')
}

export function videoMeta(file: File): Promise<{ w: number; h: number; duration: number }> {
  return new Promise((resolve) => {
    const v = document.createElement('video')
    v.preload = 'metadata'
    v.onloadedmetadata = () => { resolve({ w: v.videoWidth, h: v.videoHeight, duration: v.duration }); URL.revokeObjectURL(v.src) }
    v.onerror = () => resolve({ w: 0, h: 0, duration: 0 })
    v.src = URL.createObjectURL(file)
  })
}

/** Загрузка в Storage через XHR — чтобы показывать прогресс */
export async function uploadWithProgress(blob: Blob, path: string, mime: string, onProgress: (p: number) => void): Promise<void> {
  const { data } = await supabase.auth.getSession()
  const token = data.session?.access_token
  if (!token) throw new Error('no_session')
  await new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', `${SUPABASE_URL}/storage/v1/object/${MEDIA_BUCKET}/${path}`)
    xhr.setRequestHeader('Authorization', `Bearer ${token}`)
    xhr.setRequestHeader('apikey', SUPABASE_KEY)
    xhr.setRequestHeader('Content-Type', mime)
    xhr.setRequestHeader('x-upsert', 'false')
    xhr.setRequestHeader('cache-control', '3600')
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(Math.round((e.loaded / e.total) * 100))
    xhr.onload = () => (xhr.status < 300 ? resolve() : reject(new Error(`upload_${xhr.status}`)))
    xhr.onerror = () => reject(new Error('network'))
    xhr.send(blob)
  })
}

export function mediaPath(uid: string, ext: string) {
  const d = new Date()
  return `${uid}/${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}/${crypto.randomUUID()}.${ext}`
}

export function kindOf(media: MediaItem[]): 'text' | 'video' | 'photo' | 'carousel' {
  if (!media.length) return 'text'
  if (media[0].kind === 'video') return 'video'
  return media.length > 1 ? 'carousel' : 'photo'
}

const once = (el: EventTarget, ev: string) => new Promise<void>((r) => el.addEventListener(ev, () => r(), { once: true }))

function canvasFor(w: number, h: number, maxSide: number) {
  const scale = Math.min(1, maxSide / Math.max(w, h))
  const c = document.createElement('canvas')
  c.width = Math.max(2, Math.round((w * scale) / 2) * 2)
  c.height = Math.max(2, Math.round((h * scale) / 2) * 2)
  return c
}
const toJpegBlob = (c: HTMLCanvasElement, q: number) => new Promise<Blob | null>((r) => c.toBlob(r, 'image/jpeg', q))

/** Уменьшенная копия фото для превью после публикации (≈1080 px, ~150 КБ) */
export async function photoPreview(blob: Blob): Promise<Blob | null> {
  const bmp = await createImageBitmap(blob).catch(() => null)
  if (!bmp) return null
  const c = canvasFor(bmp.width, bmp.height, 1080)
  c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height)
  bmp.close()
  return toJpegBlob(c, 0.72)
}

/** Обложка видео: кадр на 0,5 с, 720 px, JPEG */
export async function videoPoster(file: File): Promise<Blob | null> {
  const v = document.createElement('video')
  v.muted = true; v.playsInline = true; v.preload = 'auto'
  v.src = URL.createObjectURL(file)
  try {
    await once(v, 'loadedmetadata')
    v.currentTime = Math.min(0.5, (v.duration || 1) / 2)
    await once(v, 'seeked')
    const c = canvasFor(v.videoWidth, v.videoHeight, 720)
    c.getContext('2d')!.drawImage(v, 0, 0, c.width, c.height)
    return await toJpegBlob(c, 0.78)
  } catch { return null } finally { URL.revokeObjectURL(v.src) }
}

/**
 * Сжатое превью видео: короткая сторона 480 px, ~0,6 Мбит/с, без звука.
 * Кодируется в браузере в реальном времени (столько же, сколько длится ролик), пока вкладка открыта.
 * Минута видео → примерно 4–5 МБ вместо десятков.
 */
export async function videoPreviewClip(file: File, onProgress: (p: number) => void): Promise<{ blob: Blob; mime: string } | null> {
  if (typeof MediaRecorder === 'undefined') return null
  const mimeFull = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm', 'video/mp4'].find((m) => MediaRecorder.isTypeSupported(m))
  if (!mimeFull) return null
  const v = document.createElement('video')
  v.muted = true; v.playsInline = true; v.preload = 'auto'
  v.src = URL.createObjectURL(file)
  try {
    await once(v, 'loadedmetadata')
    if (!v.duration || v.duration > 600) return null
    const short = Math.min(v.videoWidth, v.videoHeight)
    const c = canvasFor(v.videoWidth, v.videoHeight, Math.max(v.videoWidth, v.videoHeight) * Math.min(1, 480 / short))
    const ctx = c.getContext('2d')!
    const stream = c.captureStream(30)
    const rec = new MediaRecorder(stream, { mimeType: mimeFull, videoBitsPerSecond: 600_000 })
    const chunks: Blob[] = []
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data)
    const stopped = once(rec, 'stop')
    rec.start(1000)
    let done = false
    const draw = () => {
      if (done) return
      ctx.drawImage(v, 0, 0, c.width, c.height)
      onProgress(Math.min(99, Math.round((v.currentTime / v.duration) * 100)))
      if ('requestVideoFrameCallback' in v) (v as any).requestVideoFrameCallback(draw)
      else requestAnimationFrame(draw)
    }
    await v.play()
    draw()
    await once(v, 'ended')
    done = true
    rec.stop()
    await stopped
    stream.getTracks().forEach((t) => t.stop())
    const mime = mimeFull.split(';')[0]
    return { blob: new Blob(chunks, { type: mime }), mime }
  } catch { return null } finally { URL.revokeObjectURL(v.src) }
}

/** Загружает сжатые копии (без прогресса в UI для мелких файлов) и возвращает поля для MediaItem */
export async function makeExtras(file: File, blob: Blob, video: boolean, onProgress: (p: number) => void): Promise<Partial<MediaItem>> {
  const { data } = await supabase.auth.getUser()
  const uid = data.user?.id ?? 'anon'
  const put = async (b: Blob, ext: string, mime: string) => {
    const path = mediaPath(uid, ext).replace(/(\.[a-z0-9]+)$/, `.preview$1`)
    const { error } = await supabase.storage.from('vulyk-media').upload(path, b, { contentType: mime, upsert: false })
    if (error) throw error
    return path
  }
  if (!video) {
    const small = await photoPreview(blob)
    return small ? { preview: await put(small, 'jpg', 'image/jpeg') } : {}
  }
  const out: Partial<MediaItem> = {}
  const poster = await videoPoster(file)
  if (poster) out.poster = await put(poster, 'jpg', 'image/jpeg')
  const clip = await videoPreviewClip(file, onProgress)
  if (clip && clip.blob.size > 0 && clip.blob.size < file.size) {
    out.preview = await put(clip.blob, clip.mime === 'video/mp4' ? 'mp4' : 'webm', clip.mime)
    out.preview_mime = clip.mime
  }
  return out
}
