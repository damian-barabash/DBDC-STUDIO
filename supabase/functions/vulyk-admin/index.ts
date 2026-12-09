// Важные действия VULYK. Каждый вызов несёт PIN: 10 ошибок подряд → блокировка на 3 часа.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.120.0'
import { admin, audit, escendo, handle, HttpError, isoWithOffset, json, requireAdmin } from '../_shared/vulyk.ts'
import { upsertEscendoPost, type EPost } from '../_shared/sync.ts'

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
    const ep = await sendToEscendo(db, post)
    await db.from('posts').update({ approved_by: actor.id, approved_at: new Date().toISOString(), reject_reason: null }).eq('id', post.id)
    await upsertEscendoPost(db, ep, post.id)
    await audit(db, actor, approvalRequired ? 'post.approved' : 'post.published', 'posts', post.id, {
      escendo_post_id: ep.id, when: post.scheduled_at ?? 'now', accounts: (ep.targets ?? []).map((t) => t.account),
    })
    return { escendo_post_id: ep.id, status: ep.status }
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
    await db.from('posts').update({ scheduled_at: when.toISOString() }).eq('id', post.id)
    await audit(db, actor, 'post.rescheduled', 'posts', post.id, { from: post.scheduled_at, to: when.toISOString() })
    return {}
  },

  async retry_post(db, actor, b) {
    const post = await loadPost(db, b.post_id)
    if (!post.escendo_post_id) throw new HttpError(400, 'not_sent')
    const r = await escendo<{ retried: number; post: EPost }>(`/posts/${post.escendo_post_id}/retry`, { method: 'POST' })
    await upsertEscendoPost(db, r.post, post.id)
    await audit(db, actor, 'post.retried', 'posts', post.id, { retried: r.retried })
    return { retried: r.retried }
  },

  async delete_post(db, actor, b) {
    const post = await loadPost(db, b.post_id)
    if (post.escendo_post_id) {
      try { await escendo(`/posts/${post.escendo_post_id}`, { method: 'DELETE' }) } catch (e) {
        if (!(e instanceof HttpError && e.status === 404)) throw e
      }
    }
    const paths = (post.media ?? []).flatMap((m: any) => [m.path, m.preview, m.poster]).filter(Boolean)
    if (paths.length) await db.storage.from('vulyk-media').remove(paths)
    await db.from('posts').delete().eq('id', post.id)
    await audit(db, actor, 'post.deleted', 'posts', post.id, { caption: String(post.caption ?? '').slice(0, 120), escendo_post_id: post.escendo_post_id })
    return {}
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
async function sendToEscendo(db: SupabaseClient, post: any): Promise<EPost> {
  // Аккаунты: выбранные напрямую + из выбранных групп (без скрытых и отключённых)
  const { data: accs } = await db.from('accounts').select('id,escendo_id,platform,group_id,hidden,status')
  const ids = new Set<string>(post.target_account_ids ?? [])
  for (const acc of accs ?? []) if (acc.group_id && (post.target_group_ids ?? []).includes(acc.group_id)) ids.add(acc.id)
  const targets = (accs ?? []).filter((x) => ids.has(x.id) && !x.hidden && x.status !== 'disconnected')
  if (!targets.length) throw new HttpError(400, 'no_accounts')
  const bad = targets.filter((x) => /reconnect/i.test(x.status ?? ''))
  if (bad.length) throw new HttpError(400, 'needs_reconnect', { accounts: bad.map((x) => x.id) })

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
