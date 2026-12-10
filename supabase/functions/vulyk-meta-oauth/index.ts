// Возврат после входа через Facebook, Instagram или Threads. Сюда Meta присылает ?code&state (или ?error).
// Ссылку на вход выдаёт vulyk-admin (connect_account, с PIN) — она же создаёт одноразовый state.
import { admin } from '../_shared/vulyk.ts'
import { finishFacebook, finishInstagram, finishThreads, pollInbox } from '../_shared/meta.ts'

const FALLBACK = 'https://dbdcstudio.pl/vulyk/'

function back(base: string, params: Record<string, string>) {
  const q = new URLSearchParams({ tab: 'accounts', ...params })
  return new Response(null, { status: 302, headers: { Location: `${base.split('#')[0]}#/settings?${q}` } })
}

Deno.serve(async (req) => {
  if (req.method !== 'GET') return new Response('method not allowed', { status: 405 })
  const url = new URL(req.url)
  const state = url.searchParams.get('state') ?? ''
  const db = admin()

  // Meta может вызвать адрес и без state (проверка адреса, деавторизация) — отвечаем мирно
  if (!state) return new Response('ok', { status: 200 })

  const { data: st } = await db.from('oauth_states').select('*').eq('state', state).maybeSingle()
  if (!st || st.used_at || Date.now() - new Date(st.created_at).getTime() > 15 * 60_000) {
    return back(st?.return_url ?? FALLBACK, { meta: 'error', reason: 'expired' })
  }
  await db.from('oauth_states').update({ used_at: new Date().toISOString() }).eq('state', state)

  const err = url.searchParams.get('error') || url.searchParams.get('error_reason')
  const code = url.searchParams.get('code')
  if (err || !code) {
    const reason = url.searchParams.get('error_description') || err || 'no_code'
    await db.from('audit_log').insert({ actor: st.admin_id, actor_email: st.admin_email, action: 'account.connect_failed', entity: 'accounts', details: { via: st.kind, reason } })
    return back(st.return_url, { meta: 'error', reason: reason.slice(0, 200) })
  }

  try {
    const res = st.kind === 'threads' ? await finishThreads(db, code, st.admin_email)
      : st.kind === 'instagram' ? await finishInstagram(db, code, st.admin_email)
      : await finishFacebook(db, code, st.admin_email)
    await db.from('audit_log').insert({ actor: st.admin_id, actor_email: st.admin_email, action: 'account.connect_finished', entity: 'accounts', details: { via: st.kind, accounts: res.map((r) => `${r.platform}:${r.handle}`) } })
    // первые комментарии и сообщения подтягиваем в фоне, чтобы инбокс не был пустым
    // @ts-ignore EdgeRuntime есть в Supabase Edge Functions
    EdgeRuntime.waitUntil(pollInbox(db).catch((e) => console.error('first poll', e)))
    return back(st.return_url, { meta: 'ok', n: String(res.length), added: String(res.filter((r) => r.isNew).length) })
  } catch (e) {
    console.error('oauth finish', e)
    const full = String((e as any)?.extra?.message ?? (e as Error)?.message ?? e).slice(0, 1000)
    await db.from('audit_log').insert({ actor: st.admin_id, actor_email: st.admin_email, action: 'account.connect_failed', entity: 'accounts', details: { via: st.kind, reason: full } })
    return back(st.return_url, { meta: 'error', reason: full.slice(0, 200) })
  }
})
