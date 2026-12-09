// Zernio (api.zernio.com/v2): TikTok с прямой публикацией. Ключ — секрет ZERNIO_API_KEY.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.120.0'
import { HttpError } from './vulyk.ts'

export const ZERNIO = 'https://api.zernio.com/v2'

/** Запрос к Zernio с повтором при 429/503. Для записей передавайте idem — ключ идемпотентности. */
export async function zernio<T = any>(path: string, init: RequestInit & { idem?: string } = {}, attempt = 0): Promise<T> {
  const key = Deno.env.get('ZERNIO_API_KEY')
  if (!key) throw new HttpError(500, 'zernio_key_missing')
  const { idem, ...rest } = init
  const res = await fetch(ZERNIO + path, {
    ...rest,
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      ...(idem ? { 'Idempotency-Key': idem } : {}),
      ...(rest.headers ?? {}),
    },
  })
  if ((res.status === 429 || res.status === 503) && attempt < 2) {
    const wait = Math.min(Number(res.headers.get('Retry-After') ?? 2), 8)
    await new Promise((r) => setTimeout(r, wait * 1000))
    return zernio<T>(path, init, attempt + 1)
  }
  const text = await res.text()
  let body: any = {}
  try { body = text ? JSON.parse(text) : {} } catch { body = { error: { message: text.slice(0, 300) } } }
  if (!res.ok) {
    const e = body?.error ?? {}
    throw new HttpError(res.status === 404 ? 404 : res.status === 409 ? 409 : 502, 'zernio_error', {
      message: e.message ?? `HTTP ${res.status}`, zcode: e.code ?? null,
    })
  }
  return body as T
}

type ZAccount = { id: string; platform: string; username: string; displayName?: string | null; profilePicture?: string | null; status: string; platformStatus?: string }
type ZLeg = {
  id: string; accountId: string; platform: string; status: string; scheduledFor?: string | null; publishedAt?: string | null
  platformPostId?: string | null; platformPostUrl?: string | null; error?: any
}
export type ZPost = { id: string; status: string; externalId?: string | null; content?: string | null; scheduledFor?: string | null; createdAt?: string; mediaItems?: { type: string }[]; platforms?: ZLeg[] }

const today = () => new Date().toISOString().slice(0, 10)

async function defaultProfileId(): Promise<string> {
  const r = await zernio<{ data: { id: string; isDefault?: boolean }[] }>('/profiles')
  const p = r.data?.find((x) => x.isDefault) ?? r.data?.[0]
  if (p) return p.id
  const c = await zernio<{ id: string }>('/profiles', { method: 'POST', body: JSON.stringify({ name: 'VULYK' }), idem: 'vulyk-profile' })
  return c.id
}

/** Ссылка на вход в TikTok (через Zernio) для подключения аккаунта */
export async function createConnection(platform: string, redirectUrl: string) {
  const profileId = await defaultProfileId()
  const c = await zernio<{ id: string; authUrl?: string; status: string }>('/connections', {
    method: 'POST', idem: crypto.randomUUID(),
    body: JSON.stringify({ platform, profileId, redirectUrl }),
  })
  if (!c.authUrl) throw new HttpError(502, 'zernio_error', { message: 'no authUrl' })
  return { id: c.id, url: c.authUrl }
}

export async function disconnectAccount(extId: string) {
  try {
    await zernio(`/accounts/${extId}`, { method: 'DELETE', idem: crypto.randomUUID() })
  } catch (e) {
    if (!(e instanceof HttpError && e.status === 404)) throw e
  }
}

export async function syncZernioAccounts(db: SupabaseClient) {
  const list: ZAccount[] = []
  let cursor: string | null = null
  do {
    const r: { data: ZAccount[]; pagination?: { nextCursor?: string | null } } =
      await zernio(`/accounts?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`)
    list.push(...(r.data ?? []))
    cursor = r.pagination?.nextCursor ?? null
  } while (cursor)

  // Подписчики: одно значение в день (Zernio снимает в 02:00 UTC)
  const followers = new Map<string, number>()
  const live = list.filter((a) => a.status === 'connected')
  for (let i = 0; i < live.length; i += 25) {
    try {
      const ids = live.slice(i, i + 25).map((a) => a.id).join(',')
      const m = await zernio<{ data: { accountId: string | null; metrics: Record<string, number | null> }[] }>(
        `/metrics/accounts?accountId=${ids}&metrics=followers&granularity=total`)
      for (const row of m.data ?? []) if (row.accountId && row.metrics?.followers != null) followers.set(row.accountId, row.metrics.followers)
    } catch (e) { console.error('zernio followers', e) }
  }

  const now = new Date().toISOString()
  const seen: string[] = []
  for (const a of list) {
    seen.push(a.id)
    const status = a.status === 'connected' ? (a.platformStatus === 'restricted' ? 'restricted' : 'ok') : a.status === 'parked' ? 'reconnect' : 'disconnected'
    const row: Record<string, unknown> = {
      escendo_id: a.id, provider: 'zernio', platform: (a.platform ?? '').toLowerCase(), handle: a.username,
      display_name: a.displayName ?? null, avatar_url: a.profilePicture ?? null, status, last_synced_at: now,
    }
    if (followers.has(a.id)) row.followers = followers.get(a.id)
    const { data: existing } = await db.from('accounts').select('id').eq('escendo_id', a.id).maybeSingle()
    let id = existing?.id as string | undefined
    if (existing) {
      await db.from('accounts').update(row).eq('id', existing.id)
    } else {
      if (status === 'disconnected') continue
      const { data: maxSort } = await db.from('accounts').select('sort').order('sort', { ascending: false }).limit(1).maybeSingle()
      const { data: ins } = await db.from('accounts').insert({ ...row, sort: (maxSort?.sort ?? 0) + 1 }).select('id').single()
      id = ins?.id
      await db.from('audit_log').insert({ actor_email: 'system', action: 'account.connected', entity: 'accounts', entity_id: id, details: { platform: row.platform, handle: a.username, via: 'zernio' } })
    }
    if (id && followers.has(a.id)) await db.from('account_snapshots').upsert({ account_id: id, day: today(), followers: followers.get(a.id) })
    if (id && status === 'reconnect') {
      await db.from('alerts').upsert({ kind: 'reconnect', dedupe_key: `reconnect:${id}:${today()}`, account_id: id, payload: { handle: a.username, platform: row.platform } }, { onConflict: 'dedupe_key', ignoreDuplicates: true })
    }
  }
  const { data: ours } = await db.from('accounts').select('id,escendo_id,status').eq('provider', 'zernio')
  for (const r of ours ?? []) {
    if (!seen.includes(r.escendo_id) && r.status !== 'disconnected') await db.from('accounts').update({ status: 'disconnected' }).eq('id', r.id)
  }
  return list.length
}

/** Статус ветки Zernio → строка статуса цели (как у Escendo: published / failed / scheduled / processing) */
function legStatus(leg: ZLeg, postStatus: string) {
  switch (leg.status) {
    case 'published': return 'published'
    case 'failed': return 'failed'
    case 'cancelled': return 'cancelled'
    default: return postStatus === 'scheduled' ? 'scheduled' : 'processing'
  }
}

function legError(e: any): string | null {
  if (!e) return null
  if (typeof e === 'string') return e
  return e.errorMessage ?? e.message ?? JSON.stringify(e).slice(0, 300)
}

/** Записывает пост Zernio в нашу базу (наш или созданный прямо в Zernio) */
export async function upsertZernioPost(db: SupabaseClient, zp: ZPost, ourPostId?: string) {
  let postId = ourPostId
  if (!postId) {
    const { data } = await db.from('posts').select('id').eq('zernio_post_id', zp.id).maybeSingle()
    postId = data?.id
    // наш пост, ответ на создание которого ещё не записан
    if (!postId && zp.externalId && /^[0-9a-f-]{36}$/.test(zp.externalId)) {
      const { data: own } = await db.from('posts').select('id').eq('id', zp.externalId).maybeSingle()
      postId = own?.id
    }
  }
  const legs = zp.platforms ?? []
  if (!postId) {
    if (['draft', 'cancelled'].includes(zp.status)) return null
    const kind = zp.mediaItems?.some((m) => m.type === 'video') ? 'video' : zp.mediaItems?.length ? 'photo' : 'text'
    const { data } = await db.from('posts').insert({
      caption: zp.content ?? '', zernio_post_id: zp.id, external: true, status: 'processing',
      scheduled_at: zp.scheduledFor ?? null, created_at: zp.createdAt ?? new Date().toISOString(), media_kind: kind,
    }).select('id').single()
    postId = data!.id
  } else {
    await db.from('posts').update({ zernio_post_id: zp.id }).eq('id', postId)
  }

  const { data: accs } = await db.from('accounts').select('id,escendo_id,handle,platform').eq('provider', 'zernio')
  const byExt = new Map((accs ?? []).map((a) => [a.escendo_id, a]))
  for (const leg of legs) {
    const acc = byExt.get(leg.accountId)
    const status = legStatus(leg, zp.status)
    const { data: tgt } = await db.from('post_targets').upsert({
      post_id: postId, account_id: acc?.id ?? null, ext_target_id: leg.id, platform: (leg.platform ?? acc?.platform ?? '').toLowerCase(),
      status, error: legError(leg.error), permalink: leg.platformPostUrl ?? null, published_at: leg.publishedAt ?? null,
    }, { onConflict: 'post_id,account_id' }).select('id').single()
    if (tgt && status === 'failed') {
      await db.from('alerts').upsert({ kind: 'failed', dedupe_key: `failed:${tgt.id}`, account_id: acc?.id ?? null, post_id: postId, payload: { error: legError(leg.error), handle: acc?.handle ?? null } }, { onConflict: 'dedupe_key', ignoreDuplicates: true })
    }
  }
  await recomputePostStatus(db, postId!)
  return postId
}

/** Итоговый статус поста по всем его целям (Escendo + Zernio) */
export async function recomputePostStatus(db: SupabaseClient, postId: string) {
  const { data: post } = await db.from('posts').select('status,scheduled_at').eq('id', postId).maybeSingle()
  const { data: tg } = await db.from('post_targets').select('status,published_at').eq('post_id', postId)
  const st = (tg ?? []).map((t) => {
    const s = (t.status ?? '').toLowerCase()
    if (/^(published|posted|live)$/.test(s)) return 'published'
    if (/fail|error|cancel/.test(s)) return 'failed'
    if (/schedul|queue|draft/.test(s)) return 'scheduled'
    return 'processing'
  })
  if (!st.length) return
  const n = (k: string) => st.filter((x) => x === k).length
  let status: string
  if (n('published') === st.length) status = 'published'
  else if (n('failed') === st.length) status = 'failed'
  else if (n('failed') && n('published') && n('failed') + n('published') === st.length) status = 'partly_published'
  else if (n('scheduled') && !n('processing') && !n('published')) status = 'scheduled'
  else status = 'publishing'
  const pubs = (tg ?? []).map((t) => t.published_at).filter(Boolean).sort() as string[]
  if (post && (post.status !== status || pubs.length)) {
    await db.from('posts').update({ status, published_at: pubs[0] ?? null }).eq('id', postId)
  }
}

/** Публикация в аккаунты Zernio (TikTok — сразу публично, без «Входящих») */
export async function sendToZernio(db: SupabaseClient, post: any, targets: { id: string; escendo_id: string; platform: string }[], idemSuffix = '') {
  const media: any[] = post.media ?? []
  if (post.media_kind === 'text' || !media.length) throw new HttpError(400, 'media_required')
  if (media.some((m) => m.purged)) throw new HttpError(400, 'no_media')
  const until = post.scheduled_at ? new Date(post.scheduled_at).getTime() + 3 * 864e5 : 0
  const ttl = Math.ceil(Math.max(7 * 864e5, until - Date.now()) / 1000)
  const items = []
  for (const m of media.filter((x) => (post.media_kind === 'video' ? x.kind === 'video' : x.kind === 'photo'))) {
    const { data, error } = await db.storage.from('vulyk-media').createSignedUrl(m.path, ttl)
    if (error || !data) throw new HttpError(500, 'signed_url_failed')
    items.push({ type: m.kind === 'video' ? 'video' : 'image', url: data.signedUrl, mimeType: m.mime, ...(m.w ? { width: m.w, height: m.h } : {}) })
  }
  if (!items.length) throw new HttpError(400, 'no_media')

  const tt = post.options?.tiktok ?? {}
  const future = post.scheduled_at && new Date(post.scheduled_at).getTime() > Date.now() + 60_000
  const body: Record<string, unknown> = {
    content: post.caption ?? '',
    mediaItems: items,
    externalId: post.id,
    platforms: targets.map((a) => {
      const custom = post.account_captions?.[a.id]
      return {
        platform: a.platform,
        accountId: a.escendo_id,
        ...(typeof custom === 'string' && custom.trim() ? { customContent: custom } : {}),
        ...(a.platform === 'tiktok' ? {
          platformOptions: {
            privacyLevel: 'PUBLIC_TO_EVERYONE',
            allowComment: tt.allow_comment !== false,
            ...(post.media_kind === 'video' ? { allowDuet: tt.allow_duet !== false, allowStitch: tt.allow_stitch !== false } : {}),
            contentPreviewConfirmed: true,
            expressConsentGiven: true,
            ...(tt.ai_generated ? { videoMadeWithAi: true } : {}),
          },
        } : {}),
      }
    }),
    ...(future ? { scheduledFor: new Date(post.scheduled_at).toISOString() } : { publishNow: true }),
  }
  return await zernio<ZPost>('/posts', { method: 'POST', body: JSON.stringify(body), idem: `vulyk-${post.id}${idemSuffix}` })
}

/** Посты Zernio (последние 100) + статистика по аккаунтам */
export async function syncZernioPosts(db: SupabaseClient) {
  const r = await zernio<{ data: ZPost[] }>('/posts?limit=100&sort=created-desc')
  let n = 0
  for (const p of r.data ?? []) { if (await upsertZernioPost(db, p)) n++ }

  const { data: accs } = await db.from('accounts').select('id,escendo_id').eq('provider', 'zernio').neq('status', 'disconnected')
  const byExt = new Map((accs ?? []).map((a) => [a.escendo_id, a.id]))
  const ids = [...byExt.keys()]
  for (let i = 0; i < ids.length; i += 25) {
    try {
      const m = await zernio<{ data: { postId: string | null; accountId: string; metrics: Record<string, number | null>; platformPostUrl?: string | null; lastSyncedAt?: string | null }[] }>(
        `/metrics/posts?accountId=${ids.slice(i, i + 25).join(',')}&metrics=views,likes,comments,shares&limit=100`)
      for (const row of m.data ?? []) {
        if (!row.postId) continue
        const { data: post } = await db.from('posts').select('id').eq('zernio_post_id', row.postId).maybeSingle()
        const accId = byExt.get(row.accountId)
        if (!post || !accId) continue
        const v = { views: row.metrics?.views ?? null, likes: row.metrics?.likes ?? null, comments: row.metrics?.comments ?? null, shares: row.metrics?.shares ?? null }
        const { data: tgt } = await db.from('post_targets').update({ ...v, stats_at: row.lastSyncedAt ?? new Date().toISOString(), ...(row.platformPostUrl ? { permalink: row.platformPostUrl } : {}) })
          .eq('post_id', post.id).eq('account_id', accId).select('id').maybeSingle()
        if (tgt && v.views != null) {
          const { data: last } = await db.from('metric_snapshots').select('views,likes').eq('target_id', tgt.id).order('taken_at', { ascending: false }).limit(1).maybeSingle()
          if (!last || last.views !== v.views || last.likes !== v.likes) await db.from('metric_snapshots').insert({ target_id: tgt.id, ...v })
        }
      }
    } catch (e) { console.error('zernio metrics', e) }
  }
  return n
}
