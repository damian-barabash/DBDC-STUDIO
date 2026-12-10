// Инбокс: ответ на комментарий или сообщение и ручное обновление. Вход — JWT админа, без PIN
// (ответ — ежедневная работа); каждый ответ пишется в журнал. Скрыть/удалить — через vulyk-admin с PIN.
import { admin, audit, handle, HttpError, json, requireAdmin } from '../_shared/vulyk.ts'
import { MetaError, pollInbox, sendReply } from '../_shared/meta.ts'

Deno.serve(handle(async (req) => {
  const db = admin()
  const a = await requireAdmin(req, db)
  const actor = { id: a.user.id, email: a.email }
  const b = await req.json()

  if (b.action === 'reply') {
    const text = String(b.text ?? '').trim()
    if (!text) throw new HttpError(400, 'caption_empty')
    if (text.length > 2000) throw new HttpError(400, 'text_too_long')
    const { data: item } = await db.from('inbox_items').select('*').eq('id', b.item_id).maybeSingle()
    if (!item) throw new HttpError(404, 'not_found')
    try {
      const id = await sendReply(db, item, text, actor)
      await audit(db, actor, 'inbox.replied', 'inbox_items', item.id, { platform: item.platform, kind: item.kind, to: item.author_name, text: text.slice(0, 200) })
      return json(req, { ok: true, id })
    } catch (e) {
      // Messenger и Instagram Direct: отвечать можно только в течение 24 часов после сообщения клиента
      if (e instanceof MetaError && (e.mcode === 10 || e.sub === 2018278 || e.sub === 2534022)) throw new HttpError(400, 'dm_window_closed')
      throw e
    }
  }

  if (b.action === 'refresh') {
    const { data } = await db.from('settings').select('value').eq('key', 'last_inbox_poll').maybeSingle()
    const at = data?.value?.at ? new Date(data.value.at).getTime() : 0
    if (Date.now() - at < 30_000) return json(req, { ok: true, skipped: true })
    const n = await pollInbox(db)
    return json(req, { ok: true, items: n })
  }

  throw new HttpError(400, 'unknown_action')
}))
