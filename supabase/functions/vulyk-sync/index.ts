// Синхронизация с Escendo. Вызывается по расписанию (pg_cron, заголовок x-cron-secret)
// или из панели кнопкой «Обновить» (JWT админа).
import { admin, audit, handle, HttpError, json, requireAdmin } from '../_shared/vulyk.ts'
import { syncAll } from '../_shared/sync.ts'
import { metaTick, pollInbox } from '../_shared/meta.ts'

Deno.serve(handle(async (req) => {
  const db = admin()
  const cron = req.headers.get('x-cron-secret')
  let actor: { id: string; email: string } | null = null
  if (cron) {
    if (cron !== Deno.env.get('VULYK_CRON_SECRET')) throw new HttpError(401, 'bad_cron')
  } else {
    const a = await requireAdmin(req, db)
    actor = { id: a.user.id, email: a.email }
    // защита от частых ручных обновлений: не чаще раза в 60 секунд
    const { data } = await db.from('settings').select('value').eq('key', 'last_sync').maybeSingle()
    const at = data?.value?.at ? new Date(data.value.at).getTime() : 0
    if (Date.now() - at < 60_000) return json(req, { ok: true, skipped: true, last_sync: data?.value })
  }
  // режимы cron: tick — очередь публикаций Meta (раз в минуту), inbox — опрос комментариев и сообщений
  let mode = ''
  try { mode = String((await req.clone().json())?.mode ?? '') } catch { /* пустое тело */ }
  if (cron && mode === 'tick') return json(req, { ok: true, sent: await metaTick(db) })
  if (cron && mode === 'inbox') return json(req, { ok: true, items: await pollInbox(db) })
  const r = await syncAll(db)
  if (actor) await audit(db, actor, 'sync.manual', null, null, r)
  return json(req, { ok: true, ...r })
}))
