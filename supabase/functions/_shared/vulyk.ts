// Общие помощники Edge Functions VULYK
import { createClient, type SupabaseClient, type User } from 'npm:@supabase/supabase-js@2.120.0'

export const ESCENDO = 'https://app.escendo.co/api/v1'

const ALLOWED_ORIGINS = ['https://dbdcstudio.pl', 'https://www.dbdcstudio.pl', 'http://localhost:5173', 'http://localhost:4173']

export function cors(req: Request): Record<string, string> {
  const origin = req.headers.get('origin') ?? ''
  return {
    'Access-Control-Allow-Origin': ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0],
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-secret',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    Vary: 'Origin',
  }
}

export function json(req: Request, body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors(req), 'Content-Type': 'application/json' },
  })
}

export class HttpError extends Error {
  constructor(public status: number, public code: string, public extra: Record<string, unknown> = {}) {
    super(code)
  }
}

export function admin(): SupabaseClient {
  return createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
}

/** Пользователь из JWT + проверка, что он админ VULYK */
export async function requireAdmin(req: Request, db: SupabaseClient): Promise<{ user: User; email: string }> {
  const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
  if (!token) throw new HttpError(401, 'no_auth')
  const { data, error } = await db.auth.getUser(token)
  if (error || !data.user) throw new HttpError(401, 'bad_auth')
  const { data: prof, error: pErr } = await db.from('profiles').select('id,email').eq('id', data.user.id).maybeSingle()
  if (pErr) throw new HttpError(500, 'profile_lookup_failed', { message: pErr.message })
  if (!prof) throw new HttpError(403, 'not_admin')
  return { user: data.user, email: prof.email }
}

export async function audit(
  db: SupabaseClient,
  actor: { id: string; email: string } | null,
  action: string,
  entity: string | null,
  entityId: string | null,
  details: Record<string, unknown> = {},
) {
  await db.from('audit_log').insert({
    actor: actor?.id ?? null,
    actor_email: actor?.email ?? 'system',
    action,
    entity,
    entity_id: entityId,
    details,
  })
}

/** Запрос к Escendo с повтором при 429/5xx */
export async function escendo<T = any>(path: string, init: RequestInit = {}, attempt = 0): Promise<T> {
  const key = Deno.env.get('ESCENDO_API_KEY')
  if (!key) throw new HttpError(500, 'escendo_key_missing')
  const res = await fetch(ESCENDO + path, {
    ...init,
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', ...(init.headers ?? {}) },
  })
  if ((res.status === 429 || res.status >= 500) && attempt < 2) {
    const wait = Math.min(Number(res.headers.get('Retry-After') ?? 2), 8)
    await new Promise((r) => setTimeout(r, wait * 1000))
    return escendo<T>(path, init, attempt + 1)
  }
  const text = await res.text()
  let body: any = {}
  try { body = text ? JSON.parse(text) : {} } catch { body = { error: text.slice(0, 300) } }
  if (!res.ok) throw new HttpError(res.status === 404 ? 404 : 502, 'escendo_error', { message: body.error ?? `HTTP ${res.status}` })
  return body as T
}

export function handle(fn: (req: Request) => Promise<Response>) {
  return async (req: Request) => {
    if (req.method === 'OPTIONS') return new Response('ok', { headers: cors(req) })
    try {
      return await fn(req)
    } catch (e) {
      if (e instanceof HttpError) return json(req, { error: e.code, ...e.extra }, e.status)
      console.error(e)
      return json(req, { error: 'internal', message: String((e as Error)?.message ?? e) }, 500)
    }
  }
}

/** Статус Escendo → наш статус поста */
export function mapPostStatus(s: string | undefined): string {
  switch ((s ?? '').toLowerCase()) {
    case 'draft': return 'scheduled'
    case 'scheduled': return 'scheduled'
    case 'publishing': return 'publishing'
    case 'published': return 'published'
    case 'partly published': case 'partly_published': return 'partly_published'
    case 'failed': return 'failed'
    default: return 'processing'
  }
}

export function isoWithOffset(d: string | Date): string {
  return new Date(d).toISOString().replace(/\.\d{3}Z$/, '+00:00').replace(/Z$/, '+00:00')
}
