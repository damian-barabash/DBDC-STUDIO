// ВРЕМЕННАЯ самопроверка Meta-интеграции (удалить после проверки). Доступ только с x-cron-secret.
import { admin, HttpError } from '../_shared/vulyk.ts'
import { FB, MetaError, fb, th, tokenFor, syncMetaAccounts, pollInbox, metaTick, queueMetaTargets, syncMetaMetrics, deleteMetaTargets, sendReply, moderate, type MetaAcc } from '../_shared/meta.ts'

const safe = async (name: string, fn: () => Promise<unknown>) => {
  try { return { [name]: await fn() } } catch (e) {
    return { [name]: { ERROR: e instanceof MetaError ? `${e.extra.message} (code ${e.mcode}/${e.sub})` : e instanceof HttpError ? `${e.code} ${JSON.stringify(e.extra)}` : String((e as Error)?.message ?? e) } }
  }
}

Deno.serve(async (req) => {
  if (req.headers.get('x-cron-secret') !== Deno.env.get('VULYK_CRON_SECRET')) return new Response('no', { status: 401 })
  const db = admin()
  const body = await req.json().catch(() => ({}))
  const { data: accs } = await db.from('accounts').select('id,escendo_id,platform,handle,meta,status').eq('provider', 'meta')
  const out: Record<string, unknown> = {}

  if (body.mode === 'diag') {
    const appToken = `${Deno.env.get('META_APP_ID')}|${Deno.env.get('META_APP_SECRET')}`
    for (const a of (accs ?? []) as MetaAcc[]) {
      const token = await tokenFor(db, a.id)
      const r: Record<string, unknown> = {}
      if (a.platform === 'instagram') {
        Object.assign(r, await safe('debug_token', async () => { const d = (await fb<any>('/debug_token', { token: appToken, params: { input_token: token } })).data; return { type: d.type, valid: d.is_valid, expires: d.expires_at, scopes: d.scopes, granular: d.granular_scopes } }))
        Object.assign(r, await safe('profile', () => fb(`/${a.escendo_id}`, { token, params: { fields: 'username,name,followers_count,media_count' } })))
        Object.assign(r, await safe('subscribed_apps', () => fb(`/${a.escendo_id}/subscribed_apps`, { token })))
        Object.assign(r, await safe('media', async () => (await fb<any>(`/${a.escendo_id}/media`, { token, params: { fields: 'id,caption,comments_count', limit: 3 } })).data))
        Object.assign(r, await safe('conversations', async () => (await fb<any>(`/${a.escendo_id}/conversations`, { token, params: { platform: 'instagram', limit: 3 } })).data))
        Object.assign(r, await safe('publish_limit', () => fb(`/${a.escendo_id}/content_publishing_limit`, { token, params: { fields: 'quota_usage,config' } })))
      } else if (a.platform === 'threads') {
        Object.assign(r, await safe('me', () => th('/me', { token, params: { fields: 'id,username,name' } })))
        Object.assign(r, await safe('threads', async () => (await th<any>('/me/threads', { token, params: { fields: 'id,text', limit: 3 } })).data))
        Object.assign(r, await safe('insights', () => th(`/${a.escendo_id}/threads_insights`, { token, params: { metric: 'followers_count' } })))
        Object.assign(r, await safe('publish_limit', () => th(`/${a.escendo_id}/threads_publishing_limit`, { token, params: { fields: 'quota_usage,config' } })))
      }
      out[`${a.platform}:${a.handle}`] = r
    }
    Object.assign(out, await safe('syncMetaAccounts', () => syncMetaAccounts(db)))
    Object.assign(out, await safe('pollInbox', () => pollInbox(db)))
    Object.assign(out, await safe('syncMetaMetrics', () => syncMetaMetrics(db)))
  }

  if (body.mode === 'publish') {
    const ids: string[] = body.account_ids
    const { data: post, error } = await db.from('posts').insert({
      caption: body.caption, media: body.media, media_kind: body.media_kind, target_account_ids: ids, status: 'scheduled',
      scheduled_at: body.scheduled_at ?? null, options: body.options ?? {},
    }).select('*').single()
    if (error) return Response.json({ insert_error: error.message })
    const targets = (accs ?? []).filter((a) => ids.includes(a.id)) as MetaAcc[]
    Object.assign(out, await safe('queue', () => queueMetaTargets(db, post, targets)))
    if (!body.scheduled_at) Object.assign(out, await safe('tick', () => metaTick(db, 60_000, post.id)))
    out.post_id = post.id
  }

  if (body.mode === 'reply') {
    const { data: items } = await db.from('inbox_items').select('*').eq('deleted', false).eq('kind', 'comment').order('created_at')
    const { data: anyAdmin } = await db.from('profiles').select('id').limit(1).single()
    for (const it of items ?? []) {
      if (out[it.platform]) continue
      out[it.platform] = await safe('reply', () => sendReply(db, it, 'Odpowiedź z inboksu VULYK — test', { id: anyAdmin!.id }))
    }
  }
  if (body.mode === 'moderate') Object.assign(out, await safe('moderate', async () => { const { data: it } = await db.from('inbox_items').select('*').eq('id', body.item_id).single(); await moderate(db, it, body.op); return 'ok' }))
  if (body.mode === 'raw') {
    const a = (accs ?? []).find((x) => x.platform === body.platform)!
    const token = await tokenFor(db, a.id)
    Object.assign(out, await safe('raw', () => (body.platform === 'threads' ? th : fb)(body.path.replace('{id}', a.escendo_id), { token, params: body.params ?? {} })))
  }
  if (body.mode === 'tick') Object.assign(out, await safe('tick', () => metaTick(db, 60_000)))
  if (body.mode === 'delete') Object.assign(out, await safe('delete', () => deleteMetaTargets(db, body.post_id)))
  if (body.post_id || out.post_id) {
    const pid = (body.post_id ?? out.post_id) as string
    const { data: p } = await db.from('posts').select('status,published_at').eq('id', pid).single()
    const { data: t } = await db.from('post_targets').select('platform,status,error,permalink,ext_target_id,next_try_at,views,likes,comments').eq('post_id', pid)
    out.post = p; out.targets = t
  }
  return Response.json(out)
})
