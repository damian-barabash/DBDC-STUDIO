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
