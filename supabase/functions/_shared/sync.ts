// Синхронизация с Escendo: аккаунты, посты, статистика, алерты
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.120.0'
import { escendo, mapPostStatus } from './vulyk.ts'
import { recomputePostStatus, syncZernioAccounts, syncZernioPosts } from './zernio.ts'
import { pollInbox, syncMetaAccounts, syncMetaMetrics } from './meta.ts'

type EAccount = { id: string; platform: string; handle: string; status?: string; followers?: number | null; project_id?: string | null }
type ETarget = {
  target_id?: string; account_id?: string; account?: string; platform?: string; status?: string; error?: string | null
  permalink?: string | null; published_at?: string | null; views?: number | null; likes?: number | null
  comments?: number | null; shares?: number | null; stats_at?: string | null
}
export type EPost = { id: string; caption?: string; scheduled_at?: string; created_at?: string; status?: string; targets?: ETarget[] }

const today = () => new Date().toISOString().slice(0, 10)

export async function syncAccounts(db: SupabaseClient) {
  const { accounts } = await escendo<{ accounts: EAccount[] }>('/accounts')
  const now = new Date().toISOString()
  const seen: string[] = []
  for (const a of accounts ?? []) {
    seen.push(a.id)
    const { data: existing } = await db.from('accounts').select('id,status').eq('escendo_id', a.id).eq('provider', 'escendo').maybeSingle()
    const row = {
      escendo_id: a.id,
      platform: (a.platform ?? '').toLowerCase(),
      handle: a.handle,
      status: a.status ?? 'ok',
      followers: a.followers ?? null,
      last_synced_at: now,
    }
    let id = existing?.id as string | undefined
    if (existing) {
      await db.from('accounts').update(row).eq('id', existing.id)
    } else {
      const { data: maxSort } = await db.from('accounts').select('sort').order('sort', { ascending: false }).limit(1).maybeSingle()
      const { data: ins } = await db.from('accounts').insert({ ...row, sort: (maxSort?.sort ?? 0) + 1 }).select('id').single()
      id = ins?.id
      await db.from('audit_log').insert({ actor_email: 'system', action: 'account.connected', entity: 'accounts', entity_id: id, details: { platform: row.platform, handle: a.handle } })
    }
    if (id && a.followers != null) {
      await db.from('account_snapshots').upsert({ account_id: id, day: today(), followers: a.followers })
    }
    if (id && /reconnect/i.test(a.status ?? '')) {
      await db.from('alerts').upsert({ kind: 'reconnect', dedupe_key: `reconnect:${id}:${today()}`, account_id: id, payload: { handle: a.handle, platform: row.platform } }, { onConflict: 'dedupe_key', ignoreDuplicates: true })
    }
  }
  // Пропавшие из Escendo аккаунты помечаем как отключённые (история постов остаётся)
  const { data: all } = await db.from('accounts').select('id,escendo_id,status').eq('provider', 'escendo')
  for (const r of all ?? []) {
    if (!seen.includes(r.escendo_id) && r.status !== 'disconnected') {
      await db.from('accounts').update({ status: 'disconnected' }).eq('id', r.id)
    }
  }
  return (accounts ?? []).length
}

/** Записывает пост Escendo в нашу базу (наш пост или «внешний», созданный прямо в Escendo) */
export async function upsertEscendoPost(db: SupabaseClient, p: EPost, ourPostId?: string) {
  let postId = ourPostId
  if (!postId) {
    const { data } = await db.from('posts').select('id').eq('escendo_post_id', p.id).maybeSingle()
    postId = data?.id
  }
  const { data: mixedRow } = postId ? await db.from('posts').select('zernio_post_id,meta_sent').eq('id', postId).maybeSingle() : { data: null }
  const mixed = mixedRow && (mixedRow.zernio_post_id || mixedRow.meta_sent) ? { zernio_post_id: mixedRow.zernio_post_id ?? 'meta' } : null
  const status = mapPostStatus(p.status)
  const publishedAts = (p.targets ?? []).map((t) => t.published_at).filter(Boolean) as string[]
  const published_at = publishedAts.length ? publishedAts.sort()[0] : null

  if (!postId) {
    const { data } = await db.from('posts').insert({
      caption: p.caption ?? '',
      escendo_post_id: p.id,
      external: true,
      status,
      scheduled_at: p.scheduled_at ?? null,
      published_at,
      created_at: p.created_at ?? new Date().toISOString(),
      media_kind: 'video',
    }).select('id').single()
    postId = data!.id
  } else {
    await db.from('posts').update({ escendo_post_id: p.id, scheduled_at: p.scheduled_at ?? null, ...(mixed?.zernio_post_id ? {} : { status, published_at }) }).eq('id', postId)
  }

  const { data: accs } = await db.from('accounts').select('id,escendo_id,handle,platform').eq('provider', 'escendo')
  const byEsc = new Map((accs ?? []).map((a) => [a.escendo_id, a]))

  for (const t of p.targets ?? []) {
    const acc = t.account_id ? byEsc.get(t.account_id) : undefined
    const { data: tgt } = await db.from('post_targets').upsert({
      post_id: postId,
      account_id: acc?.id ?? null,
      escendo_target_id: t.target_id ?? null,
      platform: (t.platform ?? acc?.platform ?? '').toLowerCase(),
      status: t.status ?? null,
      error: t.error ?? null,
      permalink: t.permalink ?? null,
      published_at: t.published_at ?? null,
      views: t.views ?? null, likes: t.likes ?? null, comments: t.comments ?? null, shares: t.shares ?? null,
      stats_at: t.stats_at ?? null,
    }, { onConflict: 'post_id,account_id' }).select('id,views,likes,comments,shares').single()

    if (tgt && t.views != null) {
      const { data: last } = await db.from('metric_snapshots').select('views,likes').eq('target_id', tgt.id).order('taken_at', { ascending: false }).limit(1).maybeSingle()
      if (!last || last.views !== t.views || last.likes !== t.likes) {
        await db.from('metric_snapshots').insert({ target_id: tgt.id, views: t.views, likes: t.likes, comments: t.comments, shares: t.shares })
      }
    }
    if (tgt && /fail/i.test(t.status ?? '')) {
      await db.from('alerts').upsert({ kind: 'failed', dedupe_key: `failed:${tgt.id}`, account_id: acc?.id ?? null, post_id: postId, payload: { error: t.error ?? null, handle: acc?.handle ?? t.account } }, { onConflict: 'dedupe_key', ignoreDuplicates: true })
    }
    const plat = (t.platform ?? acc?.platform ?? '').toLowerCase()
    if (tgt && plat === 'tiktok' && /inbox|processing/i.test(t.status ?? '') ) {
      await db.from('alerts').upsert({ kind: 'tiktok_inbox', dedupe_key: `tiktok_inbox:${tgt.id}`, account_id: acc?.id ?? null, post_id: postId, payload: { handle: acc?.handle ?? t.account } }, { onConflict: 'dedupe_key', ignoreDuplicates: true })
    }
  }
  // пост ушёл и в Escendo, и в Zernio — статус считаем по всем целям
  if (mixed?.zernio_post_id) await recomputePostStatus(db, postId!)
  return postId
}

export async function syncPosts(db: SupabaseClient) {
  const lists = await Promise.all([
    escendo<{ posts: EPost[] }>('/posts?limit=100'),
    escendo<{ posts: EPost[] }>('/posts?status=scheduled&limit=100'),
  ])
  const seen = new Set<string>()
  let n = 0
  for (const l of lists) {
    for (const p of l.posts ?? []) {
      if (seen.has(p.id)) continue
      seen.add(p.id)
      await upsertEscendoPost(db, p)
      n++
    }
  }
  return n
}

const median = (xs: number[]) => {
  if (!xs.length) return 0
  const s = [...xs].sort((a, b) => a - b)
  const m = Math.floor(s.length / 2)
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

/** Алерты «пост залетел» и «просели показы» */
export async function computeAlerts(db: SupabaseClient) {
  const since = new Date(Date.now() - 60 * 864e5).toISOString()
  const { data: tg } = await db.from('post_targets').select('id,post_id,account_id,views,published_at').gte('published_at', since).not('views', 'is', null)
  const byAcc = new Map<string, typeof tg>()
  for (const t of tg ?? []) {
    if (!t.account_id) continue
    if (!byAcc.has(t.account_id)) byAcc.set(t.account_id, [])
    byAcc.get(t.account_id)!.push(t)
  }
  const week = Math.floor(Date.now() / (7 * 864e5))
  for (const [acc, list] of byAcc) {
    // Залетевший пост: ≥3× медианы остальных постов аккаунта и ≥500 просмотров
    for (const t of list!) {
      const others = list!.filter((o) => o.id !== t.id).map((o) => o.views ?? 0)
      if (others.length < 4) continue
      const med = median(others)
      if ((t.views ?? 0) >= 500 && (t.views ?? 0) >= 3 * Math.max(med, 1)) {
        await db.from('alerts').upsert({ kind: 'viral', dedupe_key: `viral:${t.id}`, account_id: acc, post_id: t.post_id, payload: { views: t.views, median: med } }, { onConflict: 'dedupe_key', ignoreDuplicates: true })
      }
    }
    // Просадка: просмотры постов последних 7 дней < 50% от предыдущих 7 дней
    const now = Date.now()
    const sum = (from: number, to: number) => list!.filter((t) => {
      const d = new Date(t.published_at!).getTime()
      return d >= now - from * 864e5 && d < now - to * 864e5
    }).reduce((s, t) => s + (t.views ?? 0), 0)
    const cur = sum(7, 0), prev = sum(14, 7)
    if (prev >= 1000 && cur < prev * 0.5) {
      await db.from('alerts').upsert({ kind: 'drop', dedupe_key: `drop:${acc}:${week}`, account_id: acc, payload: { current: cur, previous: prev } }, { onConflict: 'dedupe_key', ignoreDuplicates: true })
    }
  }
}

export async function syncAll(db: SupabaseClient) {
  // каждый провайдер отдельно: сбой одного не останавливает другой
  const safe = async (name: string, f: () => Promise<number>) => { try { return await f() } catch (e) { console.error(name, e); return 0 } }
  const accounts = (await safe('escendo accounts', () => syncAccounts(db))) + (await safe('zernio accounts', () => syncZernioAccounts(db)))
    + (await safe('meta accounts', () => syncMetaAccounts(db)))
  const posts = (await safe('escendo posts', () => syncPosts(db))) + (await safe('zernio posts', () => syncZernioPosts(db)))
  await safe('meta inbox', () => pollInbox(db))
  await safe('meta metrics', () => syncMetaMetrics(db))
  await computeAlerts(db)
  await purgeMedia(db).catch((e) => console.error('purgeMedia', e))
  await db.from('settings').upsert({ key: 'last_sync', value: { at: new Date().toISOString(), accounts, posts } })
  return { accounts, posts }
}

/**
 * Экономия места: оригиналы видео/фото нужны только пока Escendo их не забрал.
 * - пост опубликован везде → оригиналы удаляем, остаются сжатые превью (preview) и обложки (poster);
 * - пост завис с ошибкой/частично больше 14 дней → тоже удаляем (повторять уже поздно);
 * - файлы старше 3 дней, на которые не ссылается ни один пост (удалённые черновики, брошенные загрузки), удаляем.
 * Оригинал без сжатой копии не трогаем, чтобы пост не остался без картинки.
 */
export async function purgeMedia(db: SupabaseClient) {
  const old = new Date(Date.now() - 14 * 864e5).toISOString()
  const { data: posts } = await db.from('posts').select('id,status,media,updated_at')
    .or(`status.eq.published,and(status.in.(failed,partly_published),updated_at.lt.${old})`)
    .neq('media', '[]').limit(200)
  for (const p of posts ?? []) {
    const media: any[] = p.media ?? []
    const remove: string[] = []
    const next = media.map((m) => {
      if (m.purged || !m.path) return m
      const keep = m.kind === 'video' ? (m.preview ?? m.poster) : m.preview
      if (!keep) return m
      remove.push(m.path)
      return { ...m, original: m.path, path: keep, purged: true, mime: m.kind === 'video' && m.preview ? (m.preview_mime ?? 'video/webm') : 'image/jpeg' }
    })
    if (!remove.length) continue
    const { error } = await db.storage.from('vulyk-media').remove(remove)
    if (error) { console.error('purge remove', error.message); continue }
    await db.from('posts').update({ media: next }).eq('id', p.id)
  }
  const { data: orphans } = await db.rpc('vulyk_media_orphans')
  const names = (orphans ?? []).map((o: { name: string }) => o.name)
  for (let i = 0; i < names.length; i += 100) await db.storage.from('vulyk-media').remove(names.slice(i, i + 100))
}
