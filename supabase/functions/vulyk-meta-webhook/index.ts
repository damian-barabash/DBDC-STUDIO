// Вебхуки Meta: Facebook-страницы (комментарии, Messenger), Instagram (комментарии, упоминания, Direct) и Threads (ответы).
// Подпись X-Hub-Signature-256 проверяется секретом приложения; события пишутся в inbox_items.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.120.0'
import { admin } from '../_shared/vulyk.ts'
import { callFor, lookupContact, metaTime, saveInbox, tokenFor, type InboxRow } from '../_shared/meta.ts'

const enc = new TextEncoder()

async function validSignature(raw: string, header: string | null): Promise<boolean> {
  const secrets = [Deno.env.get('META_APP_SECRET'), Deno.env.get('THREADS_APP_SECRET')].filter(Boolean) as string[]
  if (!header?.startsWith('sha256=') || !secrets.length) return false
  const sig = header.slice(7)
  for (const s of secrets) {
    const key = await crypto.subtle.importKey('raw', enc.encode(s), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
    const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(raw)))
    const hex = Array.from(mac, (b) => b.toString(16).padStart(2, '0')).join('')
    if (hex.length === sig.length && hex === sig) return true
  }
  return false
}

type Acc = { id: string; escendo_id: string; platform: string; handle: string; meta: Record<string, any> }

async function accountBy(db: SupabaseClient, platform: string, extId: string): Promise<Acc | null> {
  const { data } = await db.from('accounts').select('id,escendo_id,platform,handle,meta').eq('provider', 'meta').eq('platform', platform).eq('escendo_id', extId).maybeSingle()
  return data as Acc | null
}

/** Подпись поста для карточки диалога: берём из уже сохранённых комментариев или из post_targets */
async function postInfo(db: SupabaseClient, accountId: string, postId: string) {
  const { data } = await db.from('inbox_items').select('post_text,post_permalink,post_thumb').eq('account_id', accountId).eq('post_ext_id', postId).not('post_text', 'is', null).limit(1).maybeSingle()
  if (data) return data
  const { data: t } = await db.from('post_targets').select('permalink,posts(caption)').eq('ext_target_id', postId).limit(1).maybeSingle()
  return t ? { post_text: ((t as any).posts?.caption ?? '').slice(0, 240) || null, post_permalink: t.permalink, post_thumb: null } : { post_text: null, post_permalink: null, post_thumb: null }
}

async function dmRow(db: SupabaseClient, acc: Acc, m: any, meIds: string[]): Promise<InboxRow | null> {
  const msg = m.message
  if (!msg?.mid) return null
  if (msg.is_deleted) { await db.from('inbox_items').update({ deleted: true }).eq('account_id', acc.id).eq('ext_id', msg.mid); return null }
  const fromMe = !!msg.is_echo || meIds.includes(m.sender?.id)
  const other = fromMe ? m.recipient?.id : m.sender?.id
  if (!other) return null
  // имя собеседника: из прошлых сообщений, иначе спрашиваем у площадки
  const { data: known } = await db.from('inbox_items').select('author_name,author_avatar').eq('account_id', acc.id).eq('thread_key', `dm:${other}`).eq('from_me', false).not('author_name', 'is', null).limit(1).maybeSingle()
  let contact = known ? { name: known.author_name, avatar: known.author_avatar } : null
  if (!contact) { try { contact = await lookupContact(acc.platform, other, await tokenFor(db, acc.id), callFor(acc)) } catch { contact = { name: null, avatar: null } } }
  return {
    account_id: acc.id, platform: acc.platform, kind: 'dm', ext_id: msg.mid, thread_key: `dm:${other}`,
    author_id: fromMe ? acc.escendo_id : other, author_name: fromMe ? acc.handle : contact?.name ?? null, author_avatar: fromMe ? null : contact?.avatar ?? null,
    text: msg.text ?? '', attachments: (msg.attachments ?? []).map((x: any) => ({ type: x.type, url: x.payload?.url ?? null })),
    from_me: fromMe, created_at: metaTime(m.timestamp),
  }
}

async function handlePage(db: SupabaseClient, entry: any): Promise<InboxRow[]> {
  const acc = await accountBy(db, 'facebook', String(entry.id))
  if (!acc) return []
  const rows: InboxRow[] = []
  for (const ch of entry.changes ?? []) {
    const v = ch.value ?? {}
    if (ch.field !== 'feed' || v.item !== 'comment' || !v.comment_id) continue
    if (v.verb === 'remove') { await db.from('inbox_items').update({ deleted: true }).eq('account_id', acc.id).eq('ext_id', v.comment_id); continue }
    if (v.verb === 'hide' || v.verb === 'unhide') { await db.from('inbox_items').update({ hidden: v.verb === 'hide' }).eq('account_id', acc.id).eq('ext_id', v.comment_id); continue }
    const info = await postInfo(db, acc.id, v.post_id)
    rows.push({
      account_id: acc.id, platform: 'facebook', kind: 'comment', ext_id: v.comment_id,
      parent_ext_id: v.parent_id && v.parent_id !== v.post_id ? v.parent_id : null,
      thread_key: `post:${v.post_id}`, post_ext_id: v.post_id, ...info,
      author_id: v.from?.id ?? null, author_name: v.from?.name ?? null, text: v.message ?? '',
      attachments: v.photo ? [{ type: 'image', url: v.photo }] : [], from_me: v.from?.id === acc.escendo_id, created_at: metaTime(v.created_time),
    })
  }
  for (const m of entry.messaging ?? []) {
    const r = await dmRow(db, acc, m, [acc.escendo_id])
    if (r) rows.push(r)
  }
  return rows
}

async function handleInstagram(db: SupabaseClient, entry: any): Promise<InboxRow[]> {
  const acc = await accountBy(db, 'instagram', String(entry.id))
  if (!acc) return []
  const rows: InboxRow[] = []
  for (const ch of entry.changes ?? []) {
    const v = ch.value ?? {}
    if (ch.field === 'comments' && v.id) {
      const postId = v.media?.id
      const info = postId ? await postInfo(db, acc.id, postId) : {}
      rows.push({
        account_id: acc.id, platform: 'instagram', kind: 'comment', ext_id: v.id, parent_ext_id: v.parent_id ?? null,
        thread_key: `post:${postId ?? v.id}`, post_ext_id: postId ?? null, ...info,
        author_id: v.from?.id ?? null, author_name: v.from?.username ?? null, text: v.text ?? '',
        from_me: v.from?.id === acc.escendo_id || v.from?.username === acc.handle, created_at: metaTime(entry.time),
      })
    } else if (ch.field === 'mentions' && (v.comment_id || v.media_id)) {
      rows.push({
        account_id: acc.id, platform: 'instagram', kind: 'mention', ext_id: `mention:${v.comment_id ?? v.media_id}`,
        thread_key: `mention:${v.media_id ?? v.comment_id}`, post_ext_id: v.media_id ?? null, text: '', created_at: metaTime(entry.time),
      })
    }
  }
  for (const m of entry.messaging ?? []) {
    const r = await dmRow(db, acc, m, [acc.escendo_id, acc.meta?.page_id].filter(Boolean))
    if (r) rows.push(r)
  }
  return rows
}

async function handleThreads(db: SupabaseClient, ev: any): Promise<InboxRow[]> {
  const val = ev.values?.value ?? ev.value
  const field = ev.values?.field ?? ev.field
  if (!val) return []
  if (field === 'delete') { await db.from('inbox_items').update({ deleted: true }).eq('platform', 'threads').eq('ext_id', String(val.id)); return [] }
  if (field !== 'replies' && field !== 'mentions') return []
  const owner = val.root_post?.owner_id ?? (field === 'mentions' ? ev.target_id : null)
  let acc = owner ? await accountBy(db, 'threads', String(owner)) : null
  // у Threads бывает два разных id одного пользователя — запасной поиск по имени владельца поста
  const ownerName = val.root_post?.username ?? null
  if (!acc && ownerName) {
    const { data } = await db.from('accounts').select('id,escendo_id,platform,handle,meta').eq('provider', 'meta').eq('platform', 'threads').eq('handle', ownerName).neq('status', 'disconnected').maybeSingle()
    acc = data as Acc | null
  }
  if (!acc) return []
  const root = val.root_post?.id ?? val.id
  const info = await postInfo(db, acc.id, root)
  return [{
    account_id: acc.id, platform: 'threads', kind: field === 'mentions' ? 'mention' : 'comment', ext_id: String(val.id),
    parent_ext_id: val.replied_to?.id && val.replied_to.id !== root ? val.replied_to.id : null,
    thread_key: field === 'mentions' ? `mention:${val.id}` : `post:${root}`, post_ext_id: root, ...info,
    author_name: val.username ?? null, author_avatar: val.profile_picture_url ?? null, text: val.text ?? '', permalink: val.permalink ?? null,
    from_me: val.username === acc.handle, created_at: metaTime(val.timestamp),
  }]
}

Deno.serve(async (req) => {
  const url = new URL(req.url)
  if (req.method === 'GET') {
    const ok = url.searchParams.get('hub.mode') === 'subscribe' && url.searchParams.get('hub.verify_token') === Deno.env.get('META_VERIFY_TOKEN')
    return ok ? new Response(url.searchParams.get('hub.challenge') ?? '', { status: 200 }) : new Response('forbidden', { status: 403 })
  }
  if (req.method !== 'POST') return new Response('method not allowed', { status: 405 })
  const raw = await req.text()
  if (!(await validSignature(raw, req.headers.get('x-hub-signature-256')))) return new Response('bad signature', { status: 401 })
  let body: any
  try { body = JSON.parse(raw) } catch { return new Response('bad json', { status: 400 }) }

  const db = admin()
  // Meta ждёт ответ быстро — обработку не держим дольше нужного, ошибки только в лог
  try {
    const rows: InboxRow[] = []
    if (body.object === 'page') for (const e of body.entry ?? []) rows.push(...(await handlePage(db, e)))
    else if (body.object === 'instagram') for (const e of body.entry ?? []) rows.push(...(await handleInstagram(db, e)))
    else if (body.app_id || body.topic || Array.isArray(body)) for (const ev of Array.isArray(body) ? body : [body]) rows.push(...(await handleThreads(db, ev)))
    await saveInbox(db, rows)
    console.log('meta webhook', body.object ?? body.topic, rows.length)
  } catch (e) {
    console.error('webhook', e)
  }
  return new Response('ok', { status: 200 })
})
