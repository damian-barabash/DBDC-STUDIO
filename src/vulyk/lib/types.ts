export type Lang = 'ru' | 'uk' | 'pl' | 'en'
export type Platform = 'tiktok' | 'instagram' | 'facebook' | 'threads'
export const PLATFORMS: Platform[] = ['tiktok', 'instagram', 'facebook', 'threads']

export interface Profile {
  id: string
  email: string
  display_name: string | null
  lang: Lang
  is_owner: boolean
  must_change_password: boolean
  created_at: string
  has_pin?: boolean
}

export interface Group {
  id: string
  name: string
  sort: number
}

export interface Account {
  id: string
  /** ID аккаунта у провайдера (Escendo или Zernio) */
  escendo_id: string
  provider: 'escendo' | 'zernio'
  avatar_url: string | null
  platform: string
  handle: string
  display_name: string | null
  status: string | null
  followers: number | null
  group_id: string | null
  sort: number
  hidden: boolean
  first_seen_at: string
  last_synced_at: string | null
}

export interface MediaItem {
  kind: 'video' | 'photo'
  path: string
  mime: string
  size: number
  w?: number
  h?: number
  /** сжатая копия: видео ≈480p без звука / фото 1080 px */
  preview?: string
  preview_mime?: string
  /** обложка видео (JPEG) */
  poster?: string
  /** оригинал удалён после публикации, path указывает на сжатую копию */
  purged?: boolean
}

export type PostStatus =
  | 'draft' | 'pending_approval' | 'rejected' | 'scheduled' | 'publishing'
  | 'processing' | 'published' | 'partly_published' | 'failed'

export interface Post {
  id: string
  created_by: string | null
  caption: string
  account_captions: Record<string, string>
  media: MediaItem[]
  media_kind: 'text' | 'video' | 'photo' | 'carousel'
  target_account_ids: string[]
  target_group_ids: string[]
  options: { instagram_type?: 'reel' | 'story'; first_comment?: string; tiktok?: TiktokOptions }
  scheduled_at: string | null
  status: PostStatus
  approved_by: string | null
  approved_at: string | null
  reject_reason: string | null
  escendo_post_id: string | null
  zernio_post_id: string | null
  ai_review: AiReview | null
  external: boolean
  published_at: string | null
  created_at: string
  updated_at: string
}

export interface Target {
  id: string
  post_id: string
  account_id: string | null
  platform: string | null
  status: string | null
  error: string | null
  permalink: string | null
  published_at: string | null
  views: number | null
  likes: number | null
  comments: number | null
  shares: number | null
  stats_at: string | null
}

export interface Alert {
  id: string
  kind: 'viral' | 'drop' | 'reconnect' | 'failed' | 'tiktok_inbox'
  account_id: string | null
  post_id: string | null
  payload: Record<string, any>
  read_by: string[]
  created_at: string
}

export interface AuditRow {
  id: number
  actor: string | null
  actor_email: string | null
  action: string
  entity: string | null
  entity_id: string | null
  details: Record<string, any>
  created_at: string
}

export interface AiReview {
  score: number
  verdict: 'good' | 'ok' | 'weak'
  issues: string[]
  suggestion: string
  hashtags: string[]
}

export const CAPTION_LIMITS: Record<Platform, number> = { tiktok: 2200, instagram: 2200, facebook: 2200, threads: 500 }

export interface TiktokOptions {
  allow_comment?: boolean
  allow_duet?: boolean
  allow_stitch?: boolean
  ai_generated?: boolean
}
