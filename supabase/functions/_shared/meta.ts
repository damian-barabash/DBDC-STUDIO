// Своё Meta-приложение VULYK DBDC: Facebook-страницы, Instagram (через страницу или «единый вход» без страницы) и Threads.
// Секреты: META_APP_ID/SECRET, META_IG_CONFIG_ID (конфигурация «API setup with Unified login»), THREADS_APP_ID/SECRET, VULYK_TOKEN_KEY.
// Instagram через единый вход (meta.kind = 'ig_unified'): токен системного пользователя бизнеса, запросы — graph.facebook.com/{ig-id}.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.120.0'
import { HttpError } from './vulyk.ts'
import { recomputePostStatus } from './zernio.ts'

export const GRAPH_V = 'v27.0' // v28.0: oauth/access_token отвечает «unknown error» (проверено 2026-12-10)
export const FB = `https://graph.facebook.com/${GRAPH_V}`
export const TH = 'https://graph.threads.net/v1.0'
export const OAUTH_REDIRECT = 'https://ynyhdcdfjgnkjzbjbfmx.supabase.co/functions/v1/vulyk-meta-oauth'

export const FB_SCOPES = [
  'pages_show_list', 'pages_read_engagement', 'pages_read_user_content', 'pages_manage_posts',
  'pages_manage_engagement', 'pages_manage_metadata', 'read_insights', 'business_management', 'pages_messaging',
  'instagram_basic', 'instagram_content_publish', 'instagram_manage_comments', 'instagram_manage_insights', 'instagram_manage_messages',
]
export const TH_SCOPES = ['threads_basic', 'threads_content_publish', 'threads_read_replies', 'threads_manage_replies', 'threads_manage_insights', 'threads_delete']

const env = (k: string) => {
  const v = Deno.env.get(k)
  if (!v) throw new HttpError(500, 'meta_not_configured', { message: k })
  return v
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const nowIso = () => new Date().toISOString()

/* ───────────── Шифрование токенов ───────────── */
let keyCache: CryptoKey | null = null
async function tokenKey() {
  if (keyCache) return keyCache
  const raw = Uint8Array.from(atob(env('VULYK_TOKEN_KEY')), (c) => c.charCodeAt(0))
  keyCache = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt'])
  return keyCache
}
const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u))
export async function encrypt(text: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await tokenKey(), new TextEncoder().encode(text)))
  const out = new Uint8Array(iv.length + ct.length)
  out.set(iv); out.set(ct, iv.length)
  return b64(out)
}
export async function decrypt(enc: string) {
  const all = Uint8Array.from(atob(enc), (c) => c.charCodeAt(0))
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: all.slice(0, 12) }, await tokenKey(), all.slice(12))
  return new TextDecoder().decode(pt)
}

/* ───────────── Запросы к Graph API ───────────── */
export class MetaError extends HttpError {
  constructor(public mcode: number | null, message: string, public sub: number | null = null) {
    super(502, 'meta_error', { message, mcode })
  }
  get tokenDead() { return this.mcode === 190 || this.mcode === 102 || (this.mcode === 10 && /permission/i.test(String(this.extra.message))) }
}

type Params = Record<string, string | number | boolean | undefined | null>

export async function graph<T = any>(base: string, path: string, opts: { method?: string; token?: string; params?: Params } = {}, attempt = 0): Promise<T> {
  const method = opts.method ?? 'GET'
  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(opts.params ?? {})) if (v !== undefined && v !== null) qs.set(k, String(v))
  if (opts.token) qs.set('access_token', opts.token)
  const url = method === 'GET' || method === 'DELETE' ? `${base}${path}${path.includes('?') ? '&' : '?'}${qs}` : `${base}${path}`
  const res = await fetch(url, {
    method,
    ...(method === 'GET' || method === 'DELETE' ? {} : { body: qs, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }),
  })
  const text = await res.text()
  let body: any = {}
  try { body = text ? JSON.parse(text) : {} } catch { body = { error: { message: text.slice(0, 300) } } }
  if (!res.ok || body?.error) {
    const e = body?.error ?? {}
    // временные ошибки и лимиты — короткий повтор
    if ((res.status >= 500 || e.is_transient || [1, 2, 4, 17, 32, 613].includes(e.code)) && attempt < 2) {
      await sleep(1500 * (attempt + 1))
      return graph<T>(base, path, opts, attempt + 1)
    }
    throw new MetaError(e.code ?? res.status, e.error_user_msg || e.message || `HTTP ${res.status}`, e.error_subcode ?? null)
  }
  return body as T
}
export const fb = <T = any>(path: string, opts: { method?: string; token?: string; params?: Params } = {}) => graph<T>(FB, path, opts)
export const th = <T = any>(path: string, opts: { method?: string; token?: string; params?: Params } = {}) => graph<T>(TH, path, opts)
type Call = typeof fb
/** Instagram без Facebook-страницы (единый вход): сообщения и вебхуки — от id самого Instagram, а не страницы */
export const igDirect = (acc: { platform: string; meta?: Record<string, any> | null }) => acc.platform === 'instagram' && acc.meta?.kind === 'ig_unified'
export const callFor = (acc: { platform: string; meta?: Record<string, any> | null }): Call => (acc.platform === 'threads' ? th : fb)

/* ───────────── Аккаунты и токены ───────────── */
export type MetaAcc = { id: string; escendo_id: string; platform: string; handle: string; display_name?: string | null; meta: Record<string, any>; status?: string | null }

export async function tokenFor(db: SupabaseClient, accountId: string): Promise<string> {
  const { data } = await db.from('account_tokens').select('token_enc').eq('account_id', accountId).maybeSingle()
  if (!data) throw new HttpError(400, 'needs_reconnect', { accounts: [accountId] })
  return decrypt(data.token_enc)
}

async function saveToken(db: SupabaseClient, accountId: string, token: string, expiresAt: string | null) {
  await db.from('account_tokens').upsert({ account_id: accountId, token_enc: await encrypt(token), expires_at: expiresAt, refreshed_at: nowIso() })
}

const today = () => new Date().toISOString().slice(0, 10)

/** Помечает аккаунт «переподключить» и создаёт алерт (раз в день) */
export async function markReconnect(db: SupabaseClient, acc: { id: string; handle: string; platform: string }, why: string) {
  await db.from('accounts').update({ status: 'reconnect' }).eq('id', acc.id)
  await db.from('alerts').upsert({ kind: 'reconnect', dedupe_key: `reconnect:${acc.id}:${today()}`, account_id: acc.id, payload: { handle: acc.handle, platform: acc.platform, reason: why.slice(0, 200) } }, { onConflict: 'dedupe_key', ignoreDuplicates: true })
}

async function upsertMetaAccount(db: SupabaseClient, row: { escendo_id: string; platform: string; handle: string; display_name: string | null; avatar_url: string | null; followers: number | null; meta: Record<string, any> }, actorEmail: string | null) {
  const { data: existing } = await db.from('accounts').select('id').eq('escendo_id', row.escendo_id).eq('provider', 'meta').maybeSingle()
  const base = { ...row, provider: 'meta', status: 'ok', last_synced_at: nowIso() }
  if (existing) {
    await db.from('accounts').update(base).eq('id', existing.id)
    return { id: existing.id as string, isNew: false }
  }
  const { data: maxSort } = await db.from('accounts').select('sort').order('sort', { ascending: false }).limit(1).maybeSingle()
  const { data: ins, error } = await db.from('accounts').insert({ ...base, sort: (maxSort?.sort ?? 0) + 1 }).select('id').single()
  if (error) throw new HttpError(500, 'account_insert_failed', { message: error.message })
  await db.from('audit_log').insert({ actor_email: actorEmail ?? 'system', action: 'account.connected', entity: 'accounts', entity_id: ins.id, details: { platform: row.platform, handle: row.handle, via: 'meta' } })
  return { id: ins.id as string, isNew: true }
}

/* ───────────── OAuth ───────────── */
export function authUrl(kind: 'facebook' | 'instagram' | 'threads', state: string) {
  if (kind === 'instagram') {
    // единый вход: человек входит через Instagram или Facebook, выбирает бизнес-портфолио и аккаунт Instagram
    const q = new URLSearchParams({ client_id: env('META_APP_ID'), config_id: env('META_IG_CONFIG_ID'), redirect_uri: OAUTH_REDIRECT, state, response_type: 'code', override_default_response_type: 'true', prompt: 'login' })
    return `https://www.facebook.com/${GRAPH_V}/dialog/oauth?${q}`
  }
  if (kind === 'facebook') {
    const q = new URLSearchParams({ client_id: env('META_APP_ID'), redirect_uri: OAUTH_REDIRECT, state, response_type: 'code', scope: FB_SCOPES.join(',') })
    return `https://www.facebook.com/${GRAPH_V}/dialog/oauth?${q}`
  }
  const q = new URLSearchParams({ client_id: env('THREADS_APP_ID'), redirect_uri: OAUTH_REDIRECT, state, response_type: 'code', scope: TH_SCOPES.join(',') })
  return `https://threads.net/oauth/authorize?${q}`
}

/** Facebook: код → долгий токен пользователя → страницы (их токены бессрочные) + связанные Instagram */
export async function finishFacebook(db: SupabaseClient, code: string, actorEmail: string | null) {
  const short = await fb<{ access_token: string }>('/oauth/access_token', { params: { client_id: env('META_APP_ID'), client_secret: env('META_APP_SECRET'), redirect_uri: OAUTH_REDIRECT, code } })
  const long = await fb<{ access_token: string }>('/oauth/access_token', { params: { grant_type: 'fb_exchange_token', client_id: env('META_APP_ID'), client_secret: env('META_APP_SECRET'), fb_exchange_token: short.access_token } })
  const pages: any[] = []
  let next: string | null = `/me/accounts?fields=id,name,username,access_token,picture.type(large){url},followers_count,fan_count,instagram_business_account{id,username,name,profile_picture_url,followers_count}&limit=50`
  while (next) {
    const r: any = await fb(next, { token: long.access_token })
    pages.push(...(r.data ?? []))
    next = r.paging?.next ? r.paging.next.replace(FB, '') : null
    if (pages.length > 200) break
  }
  const out: { platform: string; handle: string; isNew: boolean }[] = []
  for (const p of pages) {
    const page = await upsertMetaAccount(db, {
      escendo_id: p.id, platform: 'facebook', handle: p.username || p.name, display_name: p.name,
      avatar_url: p.picture?.data?.url ?? null, followers: p.followers_count ?? p.fan_count ?? null, meta: { kind: 'page' },
    }, actorEmail)
    await saveToken(db, page.id, p.access_token, null)
    out.push({ platform: 'facebook', handle: p.name, isNew: page.isNew })
    // вебхуки страницы (комментарии, сообщения); без этого Meta не шлёт события по странице и её Instagram
    try { await fb(`/${p.id}/subscribed_apps`, { method: 'POST', token: p.access_token, params: { subscribed_fields: 'feed,messages' } }) } catch (e) { console.error('subscribed_apps', p.id, e) }
    const ig = p.instagram_business_account
    if (ig?.id) {
      const acc = await upsertMetaAccount(db, {
        escendo_id: ig.id, platform: 'instagram', handle: ig.username, display_name: ig.name ?? ig.username,
        avatar_url: ig.profile_picture_url ?? null, followers: ig.followers_count ?? null, meta: { page_id: p.id, page_name: p.name },
      }, actorEmail)
      await saveToken(db, acc.id, p.access_token, null)
      out.push({ platform: 'instagram', handle: ig.username, isNew: acc.isNew })
    }
  }
  return out
}

/** Threads: код → короткий токен → долгий (60 дней) → профиль */
export async function finishThreads(db: SupabaseClient, code: string, actorEmail: string | null) {
  const short = await th<{ access_token: string; user_id: string }>('/oauth/access_token', {
    method: 'POST', params: { client_id: env('THREADS_APP_ID'), client_secret: env('THREADS_APP_SECRET'), grant_type: 'authorization_code', redirect_uri: OAUTH_REDIRECT, code },
  })
  const long = await graph<{ access_token: string; expires_in: number }>('https://graph.threads.net', '/access_token', { params: { grant_type: 'th_exchange_token', client_secret: env('THREADS_APP_SECRET'), access_token: short.access_token } })
  const me = await th<{ id: string; username: string; name?: string; threads_profile_picture_url?: string }>('/me', { token: long.access_token, params: { fields: 'id,username,name,threads_profile_picture_url' } })
  const followers = await threadsFollowers(me.id, long.access_token)
  const acc = await upsertMetaAccount(db, {
    escendo_id: me.id, platform: 'threads', handle: me.username, display_name: me.name || me.username,
    avatar_url: me.threads_profile_picture_url ?? null, followers, meta: {},
  }, actorEmail)
  await saveToken(db, acc.id, long.access_token, new Date(Date.now() + (long.expires_in ?? 5184000) * 1000).toISOString())
  return [{ platform: 'threads', handle: me.username, isNew: acc.isNew }]
}

/** Instagram через единый вход: код → токен системного пользователя бизнеса → выбранные аккаунты Instagram */
export async function finishInstagram(db: SupabaseClient, code: string, actorEmail: string | null) {
  // шаги подписаны, чтобы по ошибке было видно, где именно Meta отказала
  const stage = async <T>(name: string, fn: () => Promise<T>): Promise<T> => {
    try { return await fn() } catch (e) {
      if (e instanceof MetaError) throw new MetaError(e.mcode, `${name}: ${e.extra.message} (code ${e.mcode}${e.sub ? '/' + e.sub : ''})`, e.sub)
      throw e
    }
  }
  // обмен кода: без авто-повторов (код одноразовый), полный ответ Meta сохраняем для диагностики
  const tries: string[] = []
  const exchange = async (base: string, withRedirect: boolean) => {
    const q = new URLSearchParams({ client_id: env('META_APP_ID'), client_secret: env('META_APP_SECRET'), code, ...(withRedirect ? { redirect_uri: OAUTH_REDIRECT } : {}) })
    const res = await fetch(`${base}/oauth/access_token?${q}`)
    const body: any = await res.json().catch(() => ({}))
    if (res.ok && body.access_token) return body as { access_token: string; expires_in?: number }
    const e = body.error ?? {}
    tries.push(`${base.split('/').pop()}${withRedirect ? '+redirect' : ''}: ${e.message ?? res.status} [type ${e.type ?? '-'}, code ${e.code ?? '-'}/${e.error_subcode ?? '-'}, trace ${e.fbtrace_id ?? '-'}]`)
    return null
  }
  let tok: { access_token: string; expires_in?: number } | null = null
  for (const [base, red] of [[FB, true], [FB, false]] as const) {
    tok = await exchange(base, red)
    if (tok) break
  }
  if (!tok) throw new MetaError(1, `token: ${tries.join(' | ')}`.slice(0, 900))
  const token = tok.access_token
  const expires = tok.expires_in ? new Date(Date.now() + tok.expires_in * 1000).toISOString() : null
  let business: string | null = null
  try { business = (await fb<any>('/me', { token, params: { fields: 'client_business_id' } })).client_business_id ?? null } catch { /* не обязательно */ }
  const list = await stage('accounts', async () => {
    try { return await fb<any>('/me/assigned_instagram_accounts', { token, params: { fields: 'id,username' } }) } catch (e) {
      console.warn('assigned_instagram_accounts v28 failed, retry v27', e instanceof MetaError ? e.extra.message : e)
      return await graph<any>('https://graph.facebook.com/v27.0', '/me/assigned_instagram_accounts', { token })
    }
  })
  if (!(list.data ?? []).length) throw new HttpError(400, 'meta_error', { message: 'no Instagram account selected' })
  const out: { platform: string; handle: string; isNew: boolean }[] = []
  for (const x of list.data) {
    let p: any = { username: x.username }
    try { p = await fb<any>(`/${x.id}`, { token, params: { fields: 'username,name,profile_picture_url,followers_count' } }) } catch (e) { console.warn('ig profile', e) }
    const acc = await upsertMetaAccount(db, {
      escendo_id: String(x.id), platform: 'instagram', handle: p.username ?? x.username, display_name: p.name || p.username || x.username,
      avatar_url: p.profile_picture_url ?? null, followers: p.followers_count ?? null, meta: { kind: 'ig_unified', business_id: business },
    }, actorEmail)
    await saveToken(db, acc.id, token, expires)
    // без подписки Meta не шлёт вебхуки по этому аккаунту
    try { await fb(`/${x.id}/subscribed_apps`, { method: 'POST', token, params: { subscribed_fields: 'messages,comments,mentions' } }) } catch (e) { console.error('ig subscribed_apps', x.id, e) }
    out.push({ platform: 'instagram', handle: p.username ?? x.username, isNew: acc.isNew })
  }
  return out
}

async function threadsFollowers(uid: string, token: string): Promise<number | null> {
  try {
    const r = await th<any>(`/${uid}/threads_insights`, { token, params: { metric: 'followers_count' } })
    return r.data?.[0]?.total_value?.value ?? null
  } catch { return null }
}

/** Отключение: отписка от вебхуков страницы, токен удаляется, история остаётся */
export async function disconnectMeta(db: SupabaseClient, acc: MetaAcc) {
  try {
    const token = await tokenFor(db, acc.id)
    if (acc.platform === 'facebook') await fb(`/${acc.escendo_id}/subscribed_apps`, { method: 'DELETE', token })
    else if (igDirect(acc)) await fb(`/${acc.escendo_id}/subscribed_apps`, { method: 'DELETE', token })
  } catch (e) { console.error('disconnect', e) }
  await db.from('account_tokens').delete().eq('account_id', acc.id)
  await db.from('accounts').update({ status: 'disconnected' }).eq('id', acc.id)
  // запланированные в этот аккаунт публикации отменяются
  await db.from('post_targets').update({ status: 'failed', error: 'account disconnected' }).eq('account_id', acc.id).in('status', ['queued', 'processing'])
}

/* ───────────── Синхронизация аккаунтов (подписчики, аватары, продление токенов) ───────────── */
export async function syncMetaAccounts(db: SupabaseClient) {
  const { data: accs } = await db.from('accounts').select('id,escendo_id,platform,handle,meta,status').eq('provider', 'meta').neq('status', 'disconnected')
  let n = 0
  for (const a of (accs ?? []) as MetaAcc[]) {
    try {
      const token = await tokenFor(db, a.id)
      let patch: Record<string, unknown> = {}
      if (a.platform === 'facebook') {
        const p = await fb<any>(`/${a.escendo_id}`, { token, params: { fields: 'name,username,followers_count,fan_count,picture.type(large){url}' } })
        patch = { handle: p.username || p.name, display_name: p.name, followers: p.followers_count ?? p.fan_count ?? null, avatar_url: p.picture?.data?.url ?? null }
      } else if (a.platform === 'instagram') {
        const p = await fb<any>(`/${a.escendo_id}`, { token, params: { fields: 'username,name,followers_count,profile_picture_url' } })
        patch = { handle: p.username, display_name: p.name ?? p.username, followers: p.followers_count ?? null, avatar_url: p.profile_picture_url ?? null }
      } else if (a.platform === 'threads') {
        await refreshLongToken(db, a)
        const t2 = await tokenFor(db, a.id)
        const p = await th<any>('/me', { token: t2, params: { fields: 'username,name,threads_profile_picture_url' } })
        patch = { handle: p.username, display_name: p.name || p.username, avatar_url: p.threads_profile_picture_url ?? null, followers: await threadsFollowers(a.escendo_id, t2) }
      }
      await db.from('accounts').update({ ...patch, status: 'ok', last_synced_at: nowIso() }).eq('id', a.id)
      if (patch.followers != null) await db.from('account_snapshots').upsert({ account_id: a.id, day: today(), followers: patch.followers })
      n++
    } catch (e) {
      if (e instanceof MetaError && e.tokenDead) await markReconnect(db, a, String(e.extra.message))
      else if (e instanceof HttpError && e.code === 'needs_reconnect') await markReconnect(db, a, 'no token')
      else console.error('meta account sync', a.handle, e)
    }
  }
  return n
}

/** Долгий токен Threads живёт 60 дней: продлеваем, когда осталось меньше 20 */
async function refreshLongToken(db: SupabaseClient, a: MetaAcc) {
  const { data } = await db.from('account_tokens').select('token_enc,expires_at,refreshed_at').eq('account_id', a.id).maybeSingle()
  if (!data?.expires_at) return
  const left = new Date(data.expires_at).getTime() - Date.now()
  const age = Date.now() - new Date(data.refreshed_at).getTime()
  if (left > 20 * 864e5 || age < 864e5) return
  const r = await graph<{ access_token: string; expires_in: number }>('https://graph.threads.net', '/refresh_access_token', { params: { grant_type: 'th_refresh_token', access_token: await decrypt(data.token_enc) } })
  await saveToken(db, a.id, r.access_token, new Date(Date.now() + (r.expires_in ?? 5184000) * 1000).toISOString())
}

/* ───────────── Публикация ───────────── */
type Target = { id: string; post_id: string; account_id: string; status: string | null; ext_state: Record<string, any> | null; ext_target_id: string | null }

/** Ставит цели Meta в очередь; дальше их отправляет metaTick (сразу или в момент публикации) */
export async function queueMetaTargets(db: SupabaseClient, post: any, accs: MetaAcc[]) {
  const due = post.scheduled_at && new Date(post.scheduled_at).getTime() > Date.now() + 60_000 ? post.scheduled_at : nowIso()
  for (const a of accs) {
    validateForPlatform(post, a.platform)
    await db.from('post_targets').upsert({
      post_id: post.id, account_id: a.id, platform: a.platform, status: 'queued', error: null,
      ext_state: { tries: 0 }, next_try_at: due, ext_target_id: null, permalink: null, published_at: null,
    }, { onConflict: 'post_id,account_id' })
  }
  await db.from('posts').update({ meta_sent: true }).eq('id', post.id)
}

function validateForPlatform(post: any, platform: string) {
  const mk = post.media_kind
  if (platform === 'instagram' && mk === 'text') throw new HttpError(400, 'media_required')
  const photos = (post.media ?? []).filter((m: any) => m.kind === 'photo').length
  if (platform === 'instagram' && photos > 10) throw new HttpError(400, 'too_many_photos', { max: 10 })
  if (platform === 'threads' && photos > 20) throw new HttpError(400, 'too_many_photos', { max: 20 })
}

/** Отправляет все цели Meta, которым пора; работает не дольше budgetMs */
export async function metaTick(db: SupabaseClient, budgetMs = 110_000, onlyPost?: string) {
  const started = Date.now()
  let done = 0
  for (let round = 0; round < 40; round++) {
    let q = db.from('post_targets').select('id,post_id,account_id,status,ext_state,ext_target_id')
      .not('ext_state', 'is', null).in('status', ['queued', 'processing']).lte('next_try_at', nowIso()).order('next_try_at').limit(10)
    if (onlyPost) q = q.eq('post_id', onlyPost)
    const { data } = await q
    if (!data?.length) break
    for (const t of data as Target[]) {
      if (Date.now() - started > budgetMs) return done
      await stepTarget(db, t)
      done++
    }
    if (onlyPost) {
      // для «опубликовать сейчас» ждём короткую обработку фото/текста, видео дообрабатывается cron'ом
      const { data: left } = await db.from('post_targets').select('next_try_at').eq('post_id', onlyPost).in('status', ['queued', 'processing']).not('ext_state', 'is', null)
      const soon = (left ?? []).filter((x) => new Date(x.next_try_at).getTime() - Date.now() < 8000)
      if (!soon.length || Date.now() - started > 25_000) break
      await sleep(Math.max(500, Math.min(...soon.map((x) => new Date(x.next_try_at).getTime() - Date.now()))))
    }
  }
  return done
}

async function stepTarget(db: SupabaseClient, t: Target) {
  const state = { ...(t.ext_state ?? {}) }
  const { data: acc } = await db.from('accounts').select('id,escendo_id,platform,handle,meta,status').eq('id', t.account_id).maybeSingle()
  const { data: post } = await db.from('posts').select('*').eq('id', t.post_id).maybeSingle()
  const save = async (patch: Record<string, unknown>) => {
    await db.from('post_targets').update(patch).eq('id', t.id)
    await recompute(db, t.post_id)
  }
  if (!acc || !post) return save({ status: 'failed', error: 'post or account missing', ext_state: state })
  if (acc.status === 'disconnected') return save({ status: 'failed', error: 'account disconnected', ext_state: state })
  try {
    const token = await tokenFor(db, acc.id)
    const r = acc.platform === 'facebook' ? await stepFacebook(db, post, acc, token, state)
      : acc.platform === 'instagram' ? await stepContainer('ig', db, post, acc, token, state)
      : await stepContainer('threads', db, post, acc, token, state)
    if (r.published) {
      await save({ status: 'published', error: null, ext_state: r.state, ext_target_id: r.published.id, permalink: r.published.permalink ?? null, published_at: nowIso(), next_try_at: null })
      await firstComment(acc, token, post, r.published.id).catch((e) => console.error('first comment', e))
      await db.from('audit_log').insert({ actor_email: 'system', action: 'post.target_published', entity: 'posts', entity_id: post.id, details: { platform: acc.platform, handle: acc.handle, id: r.published.id } })
    } else {
      await save({ status: 'processing', ext_state: r.state, next_try_at: new Date(Date.now() + r.waitMs).toISOString() })
    }
  } catch (e) {
    const msg = e instanceof HttpError ? String(e.extra?.message ?? e.code) : String((e as Error)?.message ?? e)
    const tries = (state.tries ?? 0) + 1
    const dead = (e instanceof MetaError && e.tokenDead) || (e instanceof HttpError && e.code === 'needs_reconnect')
    if (dead) await markReconnect(db, acc, msg)
    // временная ошибка — ещё 3 попытки с паузой; постоянная — сразу ошибка
    const permanent = dead || !(e instanceof MetaError) || ![1, 2, 4, 17, 32, 613, -1].includes(e.mcode ?? 0)
    if (!permanent && tries < 4) {
      await save({ status: t.status, ext_state: { ...state, tries }, error: msg, next_try_at: new Date(Date.now() + tries * 60_000).toISOString() })
    } else {
      await save({ status: 'failed', error: msg, ext_state: { ...state, tries }, next_try_at: null })
      await db.from('alerts').upsert({ kind: 'failed', dedupe_key: `failed:${t.id}`, account_id: acc.id, post_id: post.id, payload: { error: msg, handle: acc.handle } }, { onConflict: 'dedupe_key', ignoreDuplicates: true })
    }
  }
}

/** Ссылки на медиа для площадки: подписанные URL на сутки (Meta скачивает файл сама) */
async function mediaUrls(db: SupabaseClient, post: any): Promise<{ kind: 'video' | 'photo'; url: string }[]> {
  const media: any[] = (post.media ?? []).filter((m: any) => (post.media_kind === 'video' ? m.kind === 'video' : m.kind === 'photo'))
  if (media.some((m) => m.purged)) throw new HttpError(400, 'no_media')
  const out = []
  for (const m of media) {
    const { data, error } = await db.storage.from('vulyk-media').createSignedUrl(m.path, 86400)
    if (error || !data) throw new HttpError(500, 'signed_url_failed')
    out.push({ kind: m.kind, url: data.signedUrl })
  }
  return out
}

/** Обложка Reels: своя картинка → cover_url, кадр из видео → thumb_offset (мс) */
async function reelCover(db: SupabaseClient, post: any): Promise<Params> {
  const c = post.options?.cover
  if (!c) return {}
  if (c.mode === 'image' && c.path) {
    const { data } = await db.storage.from('vulyk-media').createSignedUrl(c.path, 86400)
    if (data?.signedUrl) return { cover_url: data.signedUrl }
  }
  if (typeof c.offset_ms === 'number' && c.offset_ms > 0) return { thumb_offset: Math.round(c.offset_ms) }
  return {}
}

function captionFor(post: any, acc: MetaAcc) {
  const c = post.account_captions?.[acc.id]
  return typeof c === 'string' && c.trim() ? c : (post.caption ?? '')
}

type Step = { published?: { id: string; permalink?: string | null }; state: Record<string, any>; waitMs: number }

async function stepFacebook(db: SupabaseClient, post: any, acc: MetaAcc, token: string, state: Record<string, any>): Promise<Step> {
  const page = acc.escendo_id
  const message = captionFor(post, acc)
  let id: string
  if (post.media_kind === 'text' || !(post.media ?? []).length) {
    id = (await fb<{ id: string }>(`/${page}/feed`, { method: 'POST', token, params: { message } })).id
  } else if (post.media_kind === 'video') {
    const [v] = await mediaUrls(db, post)
    const r = await fb<{ id: string }>(`/${page}/videos`, { method: 'POST', token, params: { file_url: v.url, description: message } })
    id = r.id
    try { const vv = await fb<any>(`/${r.id}`, { token, params: { fields: 'permalink_url,post_id' } }); state.post_id = vv.post_id ?? null; state.permalink = vv.permalink_url ? `https://www.facebook.com${vv.permalink_url}` : null } catch { /* обработка видео */ }
  } else {
    const photos = await mediaUrls(db, post)
    if (photos.length === 1) {
      const r = await fb<{ id: string; post_id?: string }>(`/${page}/photos`, { method: 'POST', token, params: { url: photos[0].url, message } })
      id = r.post_id ?? r.id
    } else {
      const ids: string[] = state.photo_ids ?? []
      for (const p of photos.slice(ids.length)) {
        ids.push((await fb<{ id: string }>(`/${page}/photos`, { method: 'POST', token, params: { url: p.url, published: false } })).id)
        state.photo_ids = ids
      }
      const params: Params = { message }
      ids.forEach((pid, i) => { params[`attached_media[${i}]`] = JSON.stringify({ media_fbid: pid }) })
      id = (await fb<{ id: string }>(`/${page}/feed`, { method: 'POST', token, params })).id
    }
  }
  let permalink: string | null = state.permalink ?? null
  if (!permalink) { try { permalink = (await fb<any>(`/${id}`, { token, params: { fields: 'permalink_url' } })).permalink_url ?? null } catch { /* нет поля у видео */ } }
  return { published: { id, permalink: permalink ?? `https://www.facebook.com/${id}` }, state, waitMs: 0 }
}

/** Instagram и Threads: контейнер → дождаться обработки → опубликовать */
async function stepContainer(kind: 'ig' | 'threads', db: SupabaseClient, post: any, acc: MetaAcc, token: string, state: Record<string, any>): Promise<Step> {
  const call = callFor(acc)
  const uid = acc.escendo_id
  const text = captionFor(post, acc)
  const isVideo = post.media_kind === 'video'

  if (!state.container) {
    const media = post.media_kind === 'text' ? [] : await mediaUrls(db, post)
    if (kind === 'ig') {
      if (!media.length) throw new HttpError(400, 'media_required')
      if (media.length === 1) {
        const m = media[0]
        const story = post.options?.instagram_type === 'story'
        const params: Params = m.kind === 'video'
          ? { media_type: story ? 'STORIES' : 'REELS', video_url: m.url, ...(story ? {} : { caption: text, share_to_feed: true, ...(await reelCover(db, post)) }) }
          : { image_url: m.url, caption: text }
        state.container = (await call<{ id: string }>(`/${uid}/media`, { method: 'POST', token, params })).id
      } else {
        const kids: string[] = state.children ?? []
        for (const m of media.slice(kids.length)) {
          kids.push((await call<{ id: string }>(`/${uid}/media`, { method: 'POST', token, params: { image_url: m.url, is_carousel_item: true } })).id)
          state.children = kids
        }
        state.container = (await call<{ id: string }>(`/${uid}/media`, { method: 'POST', token, params: { media_type: 'CAROUSEL', children: kids.join(','), caption: text } })).id
      }
    } else {
      if (!media.length) {
        state.container = (await th<{ id: string }>(`/${uid}/threads`, { method: 'POST', token, params: { media_type: 'TEXT', text } })).id
      } else if (media.length === 1) {
        const m = media[0]
        state.container = (await th<{ id: string }>(`/${uid}/threads`, { method: 'POST', token, params: m.kind === 'video' ? { media_type: 'VIDEO', video_url: m.url, text } : { media_type: 'IMAGE', image_url: m.url, text } })).id
      } else {
        const kids: string[] = state.children ?? []
        for (const m of media.slice(kids.length)) {
          kids.push((await th<{ id: string }>(`/${uid}/threads`, { method: 'POST', token, params: { media_type: 'IMAGE', image_url: m.url, is_carousel_item: true } })).id)
          state.children = kids
        }
        state.container = (await th<{ id: string }>(`/${uid}/threads`, { method: 'POST', token, params: { media_type: 'CAROUSEL', children: kids.join(','), text } })).id
      }
    }
    state.created_at = nowIso()
    return { state, waitMs: isVideo ? 20_000 : 3_000 }
  }

  // готов ли контейнер
  const st = await call<any>(`/${state.container}`, { token, params: { fields: kind === 'ig' ? 'status_code,status' : 'status,error_message' } })
  const code = String(kind === 'ig' ? st.status_code : st.status).toUpperCase()
  if (code === 'ERROR' || code === 'EXPIRED') throw new HttpError(400, 'meta_media_error', { message: st.error_message || st.status || code })
  if (code === 'IN_PROGRESS' || (code !== 'FINISHED' && code !== 'PUBLISHED')) {
    const age = Date.now() - new Date(state.created_at ?? Date.now()).getTime()
    if (age > 60 * 60_000) throw new HttpError(400, 'meta_media_error', { message: 'processing timeout' })
    return { state, waitMs: isVideo ? 30_000 : 4_000 }
  }
  const pub = kind === 'ig'
    ? await call<{ id: string }>(`/${uid}/media_publish`, { method: 'POST', token, params: { creation_id: state.container } })
    : await th<{ id: string }>(`/${uid}/threads_publish`, { method: 'POST', token, params: { creation_id: state.container } })
  let permalink: string | null = null
  try { permalink = (await call<any>(`/${pub.id}`, { token, params: { fields: 'permalink' } })).permalink ?? null } catch { /* stories без ссылки */ }
  return { published: { id: pub.id, permalink }, state, waitMs: 0 }
}

async function firstComment(acc: MetaAcc, token: string, post: any, mediaId: string) {
  const text = String(post.options?.first_comment ?? '').trim()
  if (!text || post.options?.instagram_type === 'story') return
  if (acc.platform === 'instagram') await callFor(acc)(`/${mediaId}/comments`, { method: 'POST', token, params: { message: text } })
  else if (acc.platform === 'facebook') await fb(`/${mediaId}/comments`, { method: 'POST', token, params: { message: text } })
  else if (acc.platform === 'threads') await threadsReply(acc.escendo_id, token, mediaId, text)
}

async function threadsReply(uid: string, token: string, replyTo: string, text: string) {
  const c = await th<{ id: string }>(`/${uid}/threads`, { method: 'POST', token, params: { media_type: 'TEXT', text, reply_to_id: replyTo } })
  for (let i = 0; i < 6; i++) {
    try { return await th<{ id: string }>(`/${uid}/threads_publish`, { method: 'POST', token, params: { creation_id: c.id } }) } catch (e) {
      if (i === 5) throw e
      await sleep(2500)
    }
  }
  throw new HttpError(502, 'meta_error')
}

/** Итоговый статус поста по всем целям (общий для всех провайдеров) */
export async function recompute(db: SupabaseClient, postId: string) {
  await recomputePostStatus(db, postId)
}

/** Удаление опубликованного: Facebook и Threads — через API, Instagram API удалять не умеет */
export async function deleteMetaTargets(db: SupabaseClient, postId: string) {
  const { data: tg } = await db.from('post_targets').select('id,account_id,ext_target_id,status,platform').eq('post_id', postId).not('ext_state', 'is', null)
  const left: string[] = []
  for (const t of tg ?? []) {
    if (!t.ext_target_id) continue
    try {
      const token = await tokenFor(db, t.account_id)
      if (t.platform === 'facebook') await fb(`/${t.ext_target_id}`, { method: 'DELETE', token })
      else if (t.platform === 'threads') await th(`/${t.ext_target_id}`, { method: 'DELETE', token })
      else left.push(t.platform)
    } catch (e) { console.error('meta delete', e); left.push(t.platform) }
  }
  return left
}

/** Повтор целей с ошибкой */
export async function retryMetaTargets(db: SupabaseClient, postId: string) {
  const { data } = await db.from('post_targets').select('id,status').eq('post_id', postId).not('ext_state', 'is', null)
  const failed = (data ?? []).filter((t) => t.status === 'failed')
  for (const t of failed) await db.from('post_targets').update({ status: 'queued', error: null, ext_state: { tries: 0 }, next_try_at: nowIso() }).eq('id', t.id)
  return failed.length
}

/* ───────────── Статистика опубликованного ───────────── */
async function metricsFor(platform: string, id: string, token: string, call: Call = fb) {
  const out: { views: number | null; likes: number | null; comments: number | null; shares: number | null } = { views: null, likes: null, comments: null, shares: null }
  if (platform === 'instagram') {
    const m = await call<any>(`/${id}`, { token, params: { fields: 'like_count,comments_count' } })
    out.likes = m.like_count ?? null; out.comments = m.comments_count ?? null
    try {
      const ins = await call<any>(`/${id}/insights`, { token, params: { metric: 'views,shares' } })
      for (const d of ins.data ?? []) { const v = d.values?.[0]?.value ?? d.total_value?.value; if (d.name === 'views') out.views = v; if (d.name === 'shares') out.shares = v }
    } catch { /* у некоторых типов метрик нет */ }
  } else if (platform === 'facebook') {
    const m = await fb<any>(`/${id}`, { token, params: { fields: 'reactions.summary(total_count).limit(0),comments.summary(total_count).limit(0),shares' } })
    out.likes = m.reactions?.summary?.total_count ?? null; out.comments = m.comments?.summary?.total_count ?? null; out.shares = m.shares?.count ?? 0
    for (const metric of ['post_media_view', 'post_impressions']) {
      try {
        const ins = await fb<any>(`/${id}/insights`, { token, params: { metric } })
        const v = ins.data?.[0]?.values?.[0]?.value
        if (typeof v === 'number') { out.views = v; break }
      } catch { /* метрика недоступна в этой версии */ }
    }
  } else if (platform === 'threads') {
    const ins = await th<any>(`/${id}/insights`, { token, params: { metric: 'views,likes,replies,reposts,quotes,shares' } })
    const g = (n: string) => { const d = (ins.data ?? []).find((x: any) => x.name === n); return d?.values?.[0]?.value ?? d?.total_value?.value ?? null }
    out.views = g('views'); out.likes = g('likes'); out.comments = g('replies')
    out.shares = (g('reposts') ?? 0) + (g('quotes') ?? 0) + (g('shares') ?? 0)
  }
  return out
}

export async function syncMetaMetrics(db: SupabaseClient) {
  const since = new Date(Date.now() - 60 * 864e5).toISOString()
  const { data: tg } = await db.from('post_targets').select('id,account_id,platform,ext_target_id,views,likes').not('ext_state', 'is', null)
    .eq('status', 'published').gte('published_at', since).not('ext_target_id', 'is', null).limit(300)
  const tokens = new Map<string, string>()
  const ids = [...new Set((tg ?? []).map((t) => t.account_id))]
  const { data: accs } = ids.length ? await db.from('accounts').select('id,platform,meta').in('id', ids) : { data: [] }
  const accMap = new Map((accs ?? []).map((a: any) => [a.id, a]))
  let n = 0
  for (const t of tg ?? []) {
    try {
      if (!tokens.has(t.account_id)) tokens.set(t.account_id, await tokenFor(db, t.account_id))
      const a = accMap.get(t.account_id)
      const m = await metricsFor(t.platform, t.ext_target_id!, tokens.get(t.account_id)!, a ? callFor(a) : fb)
      await db.from('post_targets').update({ ...m, stats_at: nowIso() }).eq('id', t.id)
      if (m.views != null && (m.views !== t.views || m.likes !== t.likes)) {
        await db.from('metric_snapshots').insert({ target_id: t.id, ...m })
      }
      n++
    } catch (e) { if (!(e instanceof HttpError && e.code === 'needs_reconnect')) console.error('meta metrics', t.id, String((e as Error)?.message ?? e)) }
  }
  return n
}

/* ───────────── Инбокс ───────────── */
export type InboxRow = {
  account_id: string; platform: string; kind: 'comment' | 'dm' | 'mention'; ext_id: string; parent_ext_id?: string | null
  thread_key: string; post_ext_id?: string | null; post_text?: string | null; post_permalink?: string | null; post_thumb?: string | null
  author_id?: string | null; author_name?: string | null; author_avatar?: string | null; text?: string | null
  attachments?: unknown[]; permalink?: string | null; from_me?: boolean; hidden?: boolean; deleted?: boolean; created_at: string
}

export async function saveInbox(db: SupabaseClient, rows: InboxRow[]) {
  if (!rows.length) return 0
  // одинаковый набор полей у всех строк (иначе пакетный upsert подставит null в NOT NULL);
  // «прочитано», «удалено» и дату получения не трогаем
  const clean = rows.map((r) => ({
    account_id: r.account_id, platform: r.platform, kind: r.kind, ext_id: r.ext_id, parent_ext_id: r.parent_ext_id ?? null,
    thread_key: r.thread_key, post_ext_id: r.post_ext_id ?? null, post_text: r.post_text ?? null, post_permalink: r.post_permalink ?? null,
    post_thumb: r.post_thumb ?? null, author_id: r.author_id ?? null, author_name: r.author_name ?? null, author_avatar: r.author_avatar ?? null,
    text: r.text ?? '', attachments: r.attachments ?? [], permalink: r.permalink ?? null, from_me: !!r.from_me, hidden: !!r.hidden, created_at: r.created_at,
  }))
  for (let i = 0; i < clean.length; i += 200) {
    const { error } = await db.from('inbox_items').upsert(clean.slice(i, i + 200), { onConflict: 'account_id,ext_id' })
    if (error) console.error('inbox upsert', error.message)
  }
  return rows.length
}

const ts = (v: string | number | undefined | null) => {
  if (v == null) return nowIso()
  const d = typeof v === 'number' ? new Date(v < 1e12 ? v * 1000 : v) : new Date(String(v).replace(/\+0000$/, 'Z'))
  if (isNaN(d.getTime())) return nowIso()
  // время из будущего (сбитые часы или тестовое событие) не должно поднимать диалог наверх навсегда
  return d.getTime() > Date.now() + 60_000 ? nowIso() : d.toISOString()
}
export { ts as metaTime }

const cut = (s: string | null | undefined, n = 240) => (s ?? '').slice(0, n) || null

/** Опрос комментариев и сообщений по всем аккаунтам Meta + импорт постов, сделанных не через VULYK */
export async function pollInbox(db: SupabaseClient, onlyAccount?: string) {
  let q = db.from('accounts').select('id,escendo_id,platform,handle,meta,status').eq('provider', 'meta').neq('status', 'disconnected')
  if (onlyAccount) q = q.eq('id', onlyAccount)
  const { data: accs } = await q
  let n = 0
  for (const a of (accs ?? []) as MetaAcc[]) {
    try {
      const token = await tokenFor(db, a.id)
      if (a.platform === 'facebook') n += await pollFacebook(db, a, token)
      else if (a.platform === 'instagram') n += await pollInstagram(db, a, token)
      else if (a.platform === 'threads') n += await pollThreads(db, a, token)
    } catch (e) {
      if (e instanceof MetaError && e.tokenDead) await markReconnect(db, a, String(e.extra.message))
      else console.error('poll', a.platform, a.handle, String((e as Error)?.message ?? e))
    }
  }
  await db.from('settings').upsert({ key: 'last_inbox_poll', value: { at: nowIso(), items: n } })
  return n
}

/** Пост площадки, которого нет в VULYK, заводим как «внешний» — для статистики и привязки комментариев */
async function importExternal(db: SupabaseClient, a: MetaAcc, m: { id: string; text: string | null; permalink: string | null; at: string; kind: string; alt?: string | null }) {
  const ids = [m.id, ...(m.alt ? [m.alt] : [])]
  const { data: hit } = await db.from('post_targets').select('id').in('ext_target_id', ids).limit(1)
  if (hit?.length) return
  const { data: hit2 } = await db.from('post_targets').select('id').eq('account_id', a.id).filter('ext_state->>post_id', 'in', `(${ids.map((x) => `"${x}"`).join(',')})`).limit(1)
  if (hit2?.length) return
  if (new Date(m.at).getTime() < Date.now() - 90 * 864e5) return
  const { data: p } = await db.from('posts').insert({ caption: m.text ?? '', external: true, status: 'published', published_at: m.at, created_at: m.at, media_kind: m.kind, meta_sent: true }).select('id').single()
  if (!p) return
  await db.from('post_targets').insert({ post_id: p.id, account_id: a.id, platform: a.platform, status: 'published', ext_target_id: m.id, permalink: m.permalink, published_at: m.at, ext_state: { external: true } })
}

const mk = (t: string | undefined) => /VIDEO|REEL/i.test(t ?? '') ? 'video' : /CAROUSEL|ALBUM/i.test(t ?? '') ? 'carousel' : /IMAGE|PHOTO/i.test(t ?? '') ? 'photo' : 'text'

async function pollFacebook(db: SupabaseClient, a: MetaAcc, token: string) {
  const page = a.escendo_id
  const rows: InboxRow[] = []
  const cf = 'id,message,created_time,from{id,name,picture{url}},attachment,is_hidden,permalink_url'
  const feed = await fb<any>(`/${page}/feed`, { token, params: { fields: `id,message,permalink_url,created_time,full_picture,status_type,comments.limit(50).order(reverse_chronological){${cf},comments.limit(25){${cf}}}`, limit: 15 } })
  for (const p of feed.data ?? []) {
    await importExternal(db, a, { id: p.id, text: p.message ?? null, permalink: p.permalink_url ?? null, at: ts(p.created_time), kind: p.full_picture ? (/video/i.test(p.status_type ?? '') ? 'video' : 'photo') : 'text' })
    const base = { account_id: a.id, platform: 'facebook', kind: 'comment' as const, thread_key: `post:${p.id}`, post_ext_id: p.id, post_text: cut(p.message), post_permalink: p.permalink_url ?? null, post_thumb: p.full_picture ?? null }
    const add = (c: any, parent: string | null) => rows.push({
      ...base, ext_id: c.id, parent_ext_id: parent, author_id: c.from?.id ?? null, author_name: c.from?.name ?? null, author_avatar: c.from?.picture?.data?.url ?? null,
      text: c.message ?? '', attachments: c.attachment ? [{ type: c.attachment.type, url: c.attachment.media?.image?.src ?? c.attachment.url ?? null }] : [],
      permalink: c.permalink_url ?? null, from_me: c.from?.id === page, hidden: !!c.is_hidden, created_at: ts(c.created_time),
    })
    for (const c of p.comments?.data ?? []) {
      add(c, null)
      for (const r of c.comments?.data ?? []) add(r, c.id)
    }
  }
  rows.push(...(await pollConversations(a, token, page, 'messenger')))
  return saveInbox(db, rows)
}

async function pollInstagram(db: SupabaseClient, a: MetaAcc, token: string) {
  const ig = a.escendo_id
  const rows: InboxRow[] = []
  const call = callFor(a)
  const media = await call<any>(`/${ig}/media`, { token, params: { fields: 'id,caption,permalink,timestamp,media_type,media_url,thumbnail_url,comments_count', limit: 15 } })
  for (const m of media.data ?? []) {
    await importExternal(db, a, { id: m.id, text: m.caption ?? null, permalink: m.permalink ?? null, at: ts(m.timestamp), kind: mk(m.media_type) })
    if (!m.comments_count) continue
    const base = { account_id: a.id, platform: 'instagram', kind: 'comment' as const, thread_key: `post:${m.id}`, post_ext_id: m.id, post_text: cut(m.caption), post_permalink: m.permalink ?? null, post_thumb: m.thumbnail_url ?? m.media_url ?? null }
    const cs = await call<any>(`/${m.id}/comments`, { token, params: { fields: 'id,text,timestamp,username,from{id,username},hidden,replies{id,text,timestamp,username,from{id,username},hidden}', limit: 50 } })
    const add = (c: any, parent: string | null) => rows.push({
      ...base, ext_id: c.id, parent_ext_id: parent, author_id: c.from?.id ?? null, author_name: c.username ?? c.from?.username ?? null,
      text: c.text ?? '', from_me: c.from?.id === ig || c.username === a.handle, hidden: !!c.hidden, created_at: ts(c.timestamp),
    })
    for (const c of cs.data ?? []) {
      add(c, null)
      for (const r of c.replies?.data ?? []) add(r, c.id)
    }
  }
  if (igDirect(a)) rows.push(...(await pollConversations(a, token, ig, 'instagram')))
  else if (a.meta?.page_id) rows.push(...(await pollConversations(a, token, a.meta.page_id, 'instagram')))
  return saveInbox(db, rows)
}

/** Личные сообщения страницы (Messenger) или связанного Instagram */
async function pollConversations(a: MetaAcc, token: string, pageId: string, platform: 'messenger' | 'instagram', call: Call = fb): Promise<InboxRow[]> {
  const rows: InboxRow[] = []
  let conv: any
  try {
    conv = await call<any>(`/${pageId}/conversations`, { token, params: { platform, fields: 'id,updated_time,participants,messages.limit(20){id,message,from,to,created_time,attachments{image_data,video_data,file_url,name}}', limit: 20 } })
  } catch (e) {
    // нет прав на сообщения — инбокс работает только с комментариями
    if (e instanceof MetaError && !e.tokenDead) { console.warn('conversations', platform, e.extra.message); return rows }
    throw e
  }
  const me = platform === 'instagram' ? a.escendo_id : pageId
  for (const c of conv.data ?? []) {
    const other = (c.participants?.data ?? []).find((p: any) => p.id !== me && p.id !== pageId) ?? {}
    for (const m of c.messages?.data ?? []) {
      const fromMe = m.from?.id === me || m.from?.id === pageId
      rows.push({
        account_id: a.id, platform: a.platform, kind: 'dm', ext_id: m.id, thread_key: `dm:${other.id ?? c.id}`,
        author_id: m.from?.id ?? null, author_name: fromMe ? a.handle : (other.username ?? other.name ?? m.from?.username ?? m.from?.name ?? null),
        text: m.message ?? '', attachments: (m.attachments?.data ?? []).map((x: any) => ({ type: x.video_data ? 'video' : x.image_data ? 'image' : 'file', url: x.image_data?.url ?? x.video_data?.url ?? x.file_url ?? null, name: x.name ?? null })),
        from_me: fromMe, created_at: ts(m.created_time),
      })
    }
  }
  return rows
}

async function pollThreads(db: SupabaseClient, a: MetaAcc, token: string) {
  const uid = a.escendo_id
  const rows: InboxRow[] = []
  const list = await th<any>(`/${uid}/threads`, { token, params: { fields: 'id,text,permalink,timestamp,media_type,media_url,thumbnail_url,is_reply', limit: 15 } })
  for (const p of list.data ?? []) {
    if (p.is_reply) continue
    await importExternal(db, a, { id: p.id, text: p.text ?? null, permalink: p.permalink ?? null, at: ts(p.timestamp), kind: mk(p.media_type) })
    if (Date.now() - new Date(ts(p.timestamp)).getTime() > 30 * 864e5) continue
    const conv = await th<any>(`/${p.id}/conversation`, { token, params: { fields: 'id,text,username,timestamp,permalink,replied_to,hide_status,media_type,media_url', reverse: false, limit: 100 } })
    for (const r of conv.data ?? []) {
      rows.push({
        account_id: a.id, platform: 'threads', kind: 'comment', ext_id: r.id, parent_ext_id: r.replied_to?.id && r.replied_to.id !== p.id ? r.replied_to.id : null,
        thread_key: `post:${p.id}`, post_ext_id: p.id, post_text: cut(p.text), post_permalink: p.permalink ?? null, post_thumb: p.thumbnail_url ?? (p.media_type === 'IMAGE' ? p.media_url : null) ?? null,
        author_name: r.username ?? null, text: r.text ?? '', permalink: r.permalink ?? null, from_me: r.username === a.handle,
        hidden: /HIDDEN/i.test(r.hide_status ?? '') && !/NOT_HUSHED|UNHUSHED/i.test(r.hide_status ?? ''), created_at: ts(r.timestamp),
        attachments: r.media_url ? [{ type: /VIDEO/.test(r.media_type ?? '') ? 'video' : 'image', url: r.media_url }] : [],
      })
    }
  }
  return saveInbox(db, rows)
}

/** Имя и аватар собеседника в личке (вебхук даёт только id) */
export async function lookupContact(platform: string, id: string, token: string, call: Call = fb): Promise<{ name: string | null; avatar: string | null }> {
  try {
    const p = await call<any>(`/${id}`, { token, params: { fields: platform === 'instagram' ? 'name,username,profile_pic' : 'name,first_name,last_name,profile_pic' } })
    return { name: p.username ?? p.name ?? ([p.first_name, p.last_name].filter(Boolean).join(' ') || null), avatar: p.profile_pic ?? null }
  } catch { return { name: null, avatar: null } }
}

/** Ответ из панели: комментарий или личное сообщение */
export async function sendReply(db: SupabaseClient, item: any, text: string, actor: { id: string }) {
  const { data: acc } = await db.from('accounts').select('id,escendo_id,platform,handle,meta,status').eq('id', item.account_id).maybeSingle()
  if (!acc) throw new HttpError(404, 'account_not_found')
  const token = await tokenFor(db, acc.id)
  let newId: string
  if (item.kind === 'dm') {
    if (acc.platform === 'threads') throw new HttpError(400, 'unsupported_platform')
    const other = String(item.thread_key).replace(/^dm:/, '')
    const pageId = acc.platform === 'instagram' && !igDirect(acc) ? acc.meta?.page_id : acc.escendo_id
    const r = await callFor(acc)<{ message_id: string }>(`/${pageId}/messages`, { method: 'POST', token, params: { recipient: JSON.stringify({ id: other }), message: JSON.stringify({ text }), messaging_type: 'RESPONSE' } })
    newId = r.message_id
  } else {
    // ответ идёт в ветку верхнего комментария (Facebook и Instagram держат только 2 уровня)
    const target = item.parent_ext_id ?? item.ext_id
    if (acc.platform === 'facebook') newId = (await fb<{ id: string }>(`/${target}/comments`, { method: 'POST', token, params: { message: text } })).id
    else if (acc.platform === 'instagram') newId = (await callFor(acc)<{ id: string }>(`/${target}/replies`, { method: 'POST', token, params: { message: text } })).id
    else newId = (await threadsReply(acc.escendo_id, token, item.ext_id, text)).id
  }
  const row = {
    account_id: acc.id, platform: acc.platform, kind: item.kind, ext_id: newId, thread_key: item.thread_key,
    parent_ext_id: item.kind === 'dm' ? null : acc.platform === 'threads' ? item.ext_id : (item.parent_ext_id ?? item.ext_id),
    post_ext_id: item.post_ext_id, post_text: item.post_text, post_permalink: item.post_permalink, post_thumb: item.post_thumb,
    author_id: acc.escendo_id, author_name: acc.handle, text, from_me: true,
    sent_by: actor.id, created_at: nowIso(), read_by: [actor.id],
  }
  await db.from('inbox_items').upsert(row, { onConflict: 'account_id,ext_id' })
  return newId
}

/** Скрыть / показать / удалить комментарий на площадке */
export async function moderate(db: SupabaseClient, item: any, op: 'hide' | 'unhide' | 'delete') {
  const { data: acc } = await db.from('accounts').select('id,escendo_id,platform,meta').eq('id', item.account_id).maybeSingle()
  if (!acc) throw new HttpError(404, 'account_not_found')
  const token = await tokenFor(db, acc.id)
  if (item.kind === 'dm') throw new HttpError(400, 'unsupported_platform')
  if (op === 'delete') {
    if (acc.platform === 'threads') {
      if (!item.from_me) throw new HttpError(400, 'threads_cannot_delete')
      await th(`/${item.ext_id}`, { method: 'DELETE', token })
    } else await callFor(acc)(`/${item.ext_id}`, { method: 'DELETE', token })
    await db.from('inbox_items').update({ deleted: true }).eq('id', item.id)
    return
  }
  const hide = op === 'hide'
  if (acc.platform === 'facebook') await fb(`/${item.ext_id}`, { method: 'POST', token, params: { is_hidden: hide } })
  else if (acc.platform === 'instagram') await callFor(acc)(`/${item.ext_id}`, { method: 'POST', token, params: { hide } })
  else await th(`/${item.ext_id}/manage_reply`, { method: 'POST', token, params: { hide } })
  await db.from('inbox_items').update({ hidden: hide }).eq('id', item.id)
}
