// Важные действия VULYK. Каждый вызов несёт PIN: 10 ошибок подряд → блокировка на 3 часа.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.120.0'
import { admin, audit, escendo, handle, HttpError, isoWithOffset, json, requireAdmin } from '../_shared/vulyk.ts'
import { upsertEscendoPost, type EPost } from '../_shared/sync.ts'
import { createConnection, disconnectAccount, recomputePostStatus, sendToZernio, upsertZernioPost, zernio } from '../_shared/zernio.ts'
import { authUrl, deleteMetaTargets, disconnectMeta, metaTick, moderate, queueMetaTargets, retryMetaTargets, type MetaAcc } from '../_shared/meta.ts'

const ALLOWED_RETURN = ['https://dbdcstudio.pl', 'https://www.dbdcstudio.pl', 'http://localhost:5173', 'http://localhost:4173']

type Actor = { id: string; email: string }
type Body = { action: string; pin: string; [k: string]: any }

Deno.serve(handle(async (req) => {
  const db = admin()
  const a = await requireAdmin(req, db)
  const actor: Actor = { id: a.user.id, email: a.email }
  const body = (await req.json()) as Body

  // PIN
  const { data: pin, error: pinErr } = await db.rpc('check_pin', { p_uid: actor.id, p_pin: String(body.pin ?? '') })
  if (pinErr) throw pinErr
  if (!pin?.ok) {
    if (pin?.reason === 'wrong') await audit(db, actor, 'pin.wrong', null, null, { action: body.action, left: pin.left })
    throw new HttpError(403, 'pin_' + (pin?.reason ?? 'wrong'), { left: pin?.left, locked_until: pin?.locked_until })
  }

  const fn = ACTIONS[body.action]
  if (!fn) throw new HttpError(400, 'unknown_action')
  const result = await fn(db, actor, body)
  return json(req, { ok: true, ...result })
}))

const ACTIONS: Record<string, (db: SupabaseClient, actor: Actor, b: Body) => Promise<Record<string, unknown>>> = {
  // Просто проверка PIN (для действий, которые клиент делает сам после подтверждения)
  async verify() { return {} },

  async change_pin(db, actor, b) {
    if (!/^\d{4}$/.test(b.new_pin ?? '')) throw new HttpError(400, 'pin_format')
    await db.rpc('set_pin_hash', { p_uid: actor.id, p_pin: b.new_pin })
    await audit(db, actor, 'pin.changed', 'profiles', actor.id)
    return {}
  },

  async add_admin(db, actor, b) {
    const email = String(b.email ?? '').trim().toLowerCase()
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new HttpError(400, 'email_format')
    const password = tempPassword()
    const { data, error } = await db.auth.admin.createUser({ email, password, email_confirm: true })
    if (error) throw new HttpError(400, 'create_user_failed', { message: error.message })
    await db.from('profiles').insert({
      id: data.user!.id, email, display_name: (b.display_name ?? '').trim() || null,
      lang: ['ru', 'uk', 'pl', 'en'].includes(b.lang) ? b.lang : 'ru', must_change_password: true,
    })
    await audit(db, actor, 'admin.added', 'profiles', data.user!.id, { email })
    return { user_id: data.user!.id, temp_password: password }
  },

  async remove_admin(db, actor, b) {
    if (b.user_id === actor.id) throw new HttpError(400, 'cannot_remove_self')
    const { data: target } = await db.from('profiles').select('email,is_owner').eq('id', b.user_id).maybeSingle()
    if (!target) throw new HttpError(404, 'not_found')
    const { data: me } = await db.from('profiles').select('is_owner').eq('id', actor.id).single()
    if (target.is_owner && !me?.is_owner) throw new HttpError(403, 'owner_protected')
    await db.auth.admin.deleteUser(b.user_id)
    await audit(db, actor, 'admin.removed', 'profiles', b.user_id, { email: target.email })
    return {}
  },

  async reset_admin_pin(db, actor, b) {
    if (b.user_id === actor.id) throw new HttpError(400, 'use_change_pin')
    await db.rpc('set_pin_hash', { p_uid: b.user_id, p_pin: null })
    await audit(db, actor, 'admin.pin_reset', 'profiles', b.user_id)
    return {}
  },

  async reset_admin_password(db, actor, b) {
    const password = tempPassword()
    const { error } = await db.auth.admin.updateUserById(b.user_id, { password })
    if (error) throw new HttpError(400, 'update_failed', { message: error.message })
    await db.from('profiles').update({ must_change_password: true }).eq('id', b.user_id)
    await audit(db, actor, 'admin.password_reset', 'profiles', b.user_id)
    return { temp_password: password }
  },

  async update_setting(db, actor, b) {
    const allowed = ['approval_required', 'brand_context', 'ai_daily_limit']
    if (!allowed.includes(b.key)) throw new HttpError(400, 'bad_key')
    const { data: old } = await db.from('settings').select('value').eq('key', b.key).maybeSingle()
    await db.from('settings').upsert({ key: b.key, value: b.value, updated_at: new Date().toISOString() })
    await audit(db, actor, 'settings.updated', 'settings', b.key, { from: old?.value ?? null, to: b.value })
    return {}
  },

  async set_account_hidden(db, actor, b) {
    await db.from('accounts').update({ hidden: !!b.hidden }).eq('id', b.account_id)
    await audit(db, actor, b.hidden ? 'account.hidden' : 'account.shown', 'accounts', b.account_id)
    return {}
  },

  async delete_group(db, actor, b) {
    const { data: g } = await db.from('groups').select('name').eq('id', b.group_id).maybeSingle()
    await db.from('groups').delete().eq('id', b.group_id)
    await audit(db, actor, 'group.deleted', 'groups', b.group_id, { name: g?.name })
    return {}
  },

  // Публикация без согласования (если оно выключено) или одобрение поста на согласовании
  async publish_post(db, actor, b) {
    const post = await loadPost(db, b.post_id)
    const { data: s } = await db.from('settings').select('value').eq('key', 'approval_required').maybeSingle()
    const approvalRequired = s?.value === true
    if (approvalRequired) {
      if (post.status !== 'pending_approval') throw new HttpError(400, 'needs_approval')
      const { count } = await db.from('profiles').select('id', { count: 'exact', head: true })
      if (post.created_by === actor.id && (count ?? 1) > 1) throw new HttpError(403, 'cannot_approve_own')
    } else if (!['draft', 'pending_approval', 'rejected'].includes(post.status)) {
      throw new HttpError(400, 'already_sent')
    }
    const targets = await resolveTargets(db, post)
    const esc = targets.filter((x) => x.provider === 'escendo'), zer = targets.filter((x) => x.provider === 'zernio')
    const met = targets.filter((x) => x.provider === 'meta')
    let ep: EPost | null = null, zpId: string | null = null
    if (esc.length) {
      ep = await sendToEscendo(db, post, esc)
      await upsertEscendoPost(db, ep, post.id)
    }
    if (zer.length) {
      try {
        const zp = await sendToZernio(db, post, zer)
        zpId = zp.id
        await upsertZernioPost(db, zp, post.id)
      } catch (e) {
        if (!ep) throw e
        // Escendo уже принял пост — TikTok помечаем ошибкой, его можно повторить
        await markFailed(db, post.id, zer, e)
      }
    }
    if (met.length) {
      try {
        await queueMetaTargets(db, post, met as unknown as MetaAcc[])
        await recomputePostStatus(db, post.id)
      } catch (e) {
        if (!ep && !zpId) throw e
        await markFailed(db, post.id, met, e)
      }
    }
    await db.from('posts').update({ approved_by: actor.id, approved_at: new Date().toISOString(), reject_reason: null }).eq('id', post.id)
    // «Опубликовать сейчас»: фото и текст уходят в Meta сразу, видео дообрабатывается по расписанию
    if (met.length && !(post.scheduled_at && new Date(post.scheduled_at).getTime() > Date.now() + 60_000)) {
      await metaTick(db, 25_000, post.id)
    }
    await audit(db, actor, approvalRequired ? 'post.approved' : 'post.published', 'posts', post.id, {
      escendo_post_id: ep?.id ?? null, zernio_post_id: zpId, when: post.scheduled_at ?? 'now', accounts: targets.map((t) => `${t.platform}:${t.handle}`),
    })
    return { escendo_post_id: ep?.id ?? null, zernio_post_id: zpId, meta: met.length }
  },

  // Подключение аккаунта через Zernio (TikTok): ссылка на вход в TikTok
  async connect_account(db, actor, b) {
    const platform = String(b.platform ?? '')
    const ret = String(b.return_url ?? '')
    if (!ALLOWED_RETURN.some((o) => ret.startsWith(o + '/'))) throw new HttpError(400, 'bad_return_url')
    // Facebook-страницы + их Instagram, Threads — своё приложение Meta
    if (platform === 'facebook' || platform === 'instagram' || platform === 'threads') {
      const state = crypto.randomUUID().replace(/-/g, '') + crypto.randomUUID().replace(/-/g, '')
      await db.from('oauth_states').insert({ state, kind: platform, admin_id: actor.id, admin_email: actor.email, return_url: ret })
      await audit(db, actor, 'account.connect_started', null, null, { platform, via: 'meta' })
      return { url: authUrl(platform, state) }
    }
    if (platform !== 'tiktok') throw new HttpError(400, 'unsupported_platform')
    const c = await createConnection(platform, ret)
    await audit(db, actor, 'account.connect_started', null, null, { platform, via: 'zernio' })
    return { url: c.url }
  },

  async disconnect_account(db, actor, b) {
    const { data: acc } = await db.from('accounts').select('id,escendo_id,provider,platform,handle,meta').eq('id', b.account_id).maybeSingle()
    if (!acc) throw new HttpError(404, 'account_not_found')
    if (acc.provider === 'meta') {
      await disconnectMeta(db, acc as MetaAcc)
      await audit(db, actor, 'account.disconnected', 'accounts', acc.id, { platform: acc.platform, handle: acc.handle, via: 'meta' })
      return {}
    }
    if (acc.provider !== 'zernio') throw new HttpError(400, 'unsupported_platform')
    await disconnectAccount(acc.escendo_id)
    await db.from('accounts').update({ status: 'disconnected' }).eq('id', acc.id)
    await audit(db, actor, 'account.disconnected', 'accounts', acc.id, { platform: acc.platform, handle: acc.handle })
    return {}
  },

  // Инбокс: скрыть / показать / удалить комментарий на площадке
  async inbox_moderate(db, actor, b) {
    const op = String(b.op ?? '')
    if (!['hide', 'unhide', 'delete'].includes(op)) throw new HttpError(400, 'bad_op')
    const { data: item } = await db.from('inbox_items').select('*').eq('id', b.item_id).maybeSingle()
    if (!item) throw new HttpError(404, 'not_found')
    await moderate(db, item, op as 'hide' | 'unhide' | 'delete')
    await audit(db, actor, `inbox.${op}`, 'inbox_items', item.id, { platform: item.platform, author: item.author_name, text: String(item.text ?? '').slice(0, 200) })
    return {}
  },

  async reject_post(db, actor, b) {
    const post = await loadPost(db, b.post_id)
    if (post.status !== 'pending_approval') throw new HttpError(400, 'not_pending')
    await db.from('posts').update({ status: 'rejected', reject_reason: String(b.reason ?? '').slice(0, 500) || null }).eq('id', post.id)
    await audit(db, actor, 'post.rejected', 'posts', post.id, { reason: b.reason ?? null })
    return {}
  },

  async reschedule_post(db, actor, b) {
    const post = await loadPost(db, b.post_id)
    const when = new Date(b.when)
    if (isNaN(when.getTime()) || when.getTime() < Date.now() + 60_000) throw new HttpError(400, 'bad_time')
    if (post.escendo_post_id) {
      const ep = await escendo<EPost>(`/posts/${post.escendo_post_id}`, { method: 'PATCH', body: JSON.stringify({ when: isoWithOffset(when) }) })
      await upsertEscendoPost(db, ep, post.id)
    }
    if (post.zernio_post_id) {
      const zp = await zernio(`/posts/${post.zernio_post_id}`, { method: 'PATCH', body: JSON.stringify({ scheduledFor: when.toISOString() }), idem: crypto.randomUUID() })
      if (zp?.id) await upsertZernioPost(db, zp, post.id)
    }
    await db.from('post_targets').update({ next_try_at: when.toISOString() }).eq('post_id', post.id).eq('status', 'queued').not('ext_state', 'is', null)
    await db.from('posts').update({ scheduled_at: when.toISOString() }).eq('id', post.id)
    await audit(db, actor, 'post.rescheduled', 'posts', post.id, { from: post.scheduled_at, to: when.toISOString() })
    return {}
  },

  async retry_post(db, actor, b) {
    const post = await loadPost(db, b.post_id)
    if (!post.escendo_post_id && !post.zernio_post_id && !post.meta_sent && !['failed', 'partly_published'].includes(post.status)) throw new HttpError(400, 'not_sent')
    let retried = 0
    if (post.meta_sent) {
      const n = await retryMetaTargets(db, post.id)
      if (n) { retried += n; await recomputePostStatus(db, post.id); await metaTick(db, 25_000, post.id) }
    }
    if (post.escendo_post_id) {
      const r = await escendo<{ retried: number; post: EPost }>(`/posts/${post.escendo_post_id}/retry`, { method: 'POST' })
      await upsertEscendoPost(db, r.post, post.id)
      retried += r.retried ?? 0
    }
    // Zernio: заново отправляем только аккаунты с ошибкой
    const { data: failed } = await db.from('post_targets').select('account_id,status').eq('post_id', post.id)
    const failedIds = new Set((failed ?? []).filter((t) => /fail|cancel/i.test(t.status ?? '')).map((t) => t.account_id))
    const { data: zaccs } = await db.from('accounts').select('id,escendo_id,platform,handle,provider').eq('provider', 'zernio')
    const zer = (zaccs ?? []).filter((a) => failedIds.has(a.id))
    if (zer.length) {
      if (post.zernio_post_id) { try { await zernio(`/posts/${post.zernio_post_id}`, { method: 'DELETE' }) } catch { /* опубликованный или уже удалён */ } }
      const zp = await sendToZernio(db, post, zer, `-r${Date.now()}`)
      await upsertZernioPost(db, zp, post.id)
      retried += zer.length
    }
    await audit(db, actor, 'post.retried', 'posts', post.id, { retried })
    return { retried }
  },

  async delete_post(db, actor, b) {
    const post = await loadPost(db, b.post_id)
    if (post.escendo_post_id) {
      try { await escendo(`/posts/${post.escendo_post_id}`, { method: 'DELETE' }) } catch (e) {
        if (!(e instanceof HttpError && e.status === 404)) throw e
      }
    }
    if (post.zernio_post_id) {
      // опубликованное в TikTok остаётся (Zernio не удаляет опубликованное этим вызовом)
      try { await zernio(`/posts/${post.zernio_post_id}`, { method: 'DELETE' }) } catch (e) {
        if (!(e instanceof HttpError && [400, 404, 409].includes(e.status))) console.error('zernio delete', e)
      }
    }
    const left = post.meta_sent ? await deleteMetaTargets(db, post.id) : []
    const paths = (post.media ?? []).flatMap((m: any) => [m.path, m.preview, m.poster]).filter(Boolean)
    if (paths.length) await db.storage.from('vulyk-media').remove(paths)
    await db.from('posts').delete().eq('id', post.id)
    await audit(db, actor, 'post.deleted', 'posts', post.id, { caption: String(post.caption ?? '').slice(0, 120), escendo_post_id: post.escendo_post_id, left_on_platform: left })
    return { left_on_platform: left }
  },
}

async function loadPost(db: SupabaseClient, id: string) {
  const { data } = await db.from('posts').select('*').eq('id', id).maybeSingle()
  if (!data) throw new HttpError(404, 'post_not_found')
  return data
}

function tempPassword() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'
  const bytes = crypto.getRandomValues(new Uint8Array(14))
  return Array.from(bytes, (x) => alphabet[x % alphabet.length]).join('') + '!7'
}

/** Отправка поста в Escendo: медиа → загрузки, аккаунты → id Escendo */
type Acc = { id: string; escendo_id: string; platform: string; handle: string; provider: string; status: string | null; meta?: Record<string, any> }

/** Аккаунты поста: выбранные напрямую + из выбранных групп (без скрытых и отключённых) */
async function resolveTargets(db: SupabaseClient, post: any): Promise<Acc[]> {
  const { data: accs } = await db.from('accounts').select('id,escendo_id,platform,handle,provider,group_id,hidden,status,meta')
  const ids = new Set<string>(post.target_account_ids ?? [])
  for (const acc of accs ?? []) if (acc.group_id && (post.target_group_ids ?? []).includes(acc.group_id)) ids.add(acc.id)
  const targets = (accs ?? []).filter((x) => ids.has(x.id) && !x.hidden && x.status !== 'disconnected')
  if (!targets.length) throw new HttpError(400, 'no_accounts')
  const bad = targets.filter((x) => /reconnect/i.test(x.status ?? ''))
  if (bad.length) throw new HttpError(400, 'needs_reconnect', { accounts: bad.map((x) => x.id) })
  return targets as Acc[]
}

async function markFailed(db: SupabaseClient, postId: string, accs: Acc[], e: unknown) {
  const msg = e instanceof HttpError ? String(e.extra?.message ?? e.code) : String((e as Error)?.message ?? e)
  for (const a of accs) {
    const { data: tgt } = await db.from('post_targets').upsert({ post_id: postId, account_id: a.id, platform: a.platform, status: 'failed', error: msg }, { onConflict: 'post_id,account_id' }).select('id').single()
    if (tgt) await db.from('alerts').upsert({ kind: 'failed', dedupe_key: `failed:${tgt.id}`, account_id: a.id, post_id: postId, payload: { error: msg, handle: a.handle } }, { onConflict: 'dedupe_key', ignoreDuplicates: true })
  }
  await recomputePostStatus(db, postId)
}

async function sendToEscendo(db: SupabaseClient, post: any, targets: Acc[]): Promise<EPost> {
  const media: any[] = post.media ?? []
  const payload: Record<string, unknown> = {
    accounts: targets.map((x) => x.escendo_id),
    caption: post.caption ?? '',
    when: post.scheduled_at && new Date(post.scheduled_at).getTime() > Date.now() + 60_000 ? isoWithOffset(post.scheduled_at) : 'now',
  }
  const capts: Record<string, string> = {}
  for (const [accId, c] of Object.entries(post.account_captions ?? {})) {
    const acc = targets.find((x) => x.id === accId)
    if (acc && typeof c === 'string' && c.trim()) capts[acc.escendo_id] = c
  }
  if (Object.keys(capts).length) payload.account_captions = capts
  if (post.options?.first_comment) payload.first_comment = post.options.first_comment
  if (targets.some((x) => x.platform === 'instagram') && post.media_kind === 'video') {
    payload.instagram = { type: post.options?.instagram_type === 'story' ? 'story' : 'reel', shareToFeed: true }
  }

  if (post.media_kind === 'video') {
    const v = media.find((m) => m.kind === 'video')
    if (!v) throw new HttpError(400, 'no_media')
    if (v.purged) throw new HttpError(400, 'no_media')
    // Escendo скачивает файл сам: ссылка живёт минимум 7 дней и минимум до времени публикации + 3 дня
    const until = post.scheduled_at ? new Date(post.scheduled_at).getTime() + 3 * 864e5 : 0
    const ttl = Math.ceil(Math.max(7 * 864e5, until - Date.now()) / 1000)
    const { data, error } = await db.storage.from('vulyk-media').createSignedUrl(v.path, ttl)
    if (error || !data) throw new HttpError(500, 'signed_url_failed')
    payload.video_url = data.signedUrl
  } else if (post.media_kind === 'photo' || post.media_kind === 'carousel') {
    const ids: string[] = []
    for (const m of media.filter((x) => x.kind === 'photo')) {
      if (m.purged) throw new HttpError(400, 'no_media')
      ids.push(await uploadPhoto(db, m.path))
    }
    if (!ids.length) throw new HttpError(400, 'no_media')
    payload.photo_upload_ids = ids
  } else if (targets.some((x) => ['tiktok', 'instagram'].includes(x.platform))) {
    throw new HttpError(400, 'media_required')
  }

  const ep = await escendo<EPost>('/posts', { method: 'POST', body: JSON.stringify(payload) })
  return ep
}

async function uploadPhoto(db: SupabaseClient, path: string): Promise<string> {
  const up = await escendo<{ upload_id: string; upload_page?: string; curl?: string }>('/uploads', { method: 'POST', body: JSON.stringify({ file_type: 'jpg' }) })
  const url = extractPutUrl(up.curl ?? '', up.upload_page)
  if (!url) throw new HttpError(502, 'upload_url_missing')
  const { data: file, error } = await db.storage.from('vulyk-media').download(path)
  if (error || !file) throw new HttpError(500, 'media_download_failed')
  const res = await fetch(url, { method: 'PUT', body: file, headers: { 'Content-Type': 'image/jpeg' } })
  if (!res.ok) throw new HttpError(502, 'upload_failed', { message: `HTTP ${res.status}` })
  return up.upload_id
}

function extractPutUrl(curl: string, page?: string): string | null {
  const urls = curl.match(/https:\/\/[^\s'"]+/g) ?? []
  const u = urls.find((x) => x !== page) ?? urls[0]
  return u ?? null
}
