// Вебхуки Meta (Instagram / Facebook / Threads). Пока только подтверждение адреса
// и проверка подписи; разбор комментариев и сообщений появится вместе с вкладкой «Инбокс».
const enc = new TextEncoder()

async function validSignature(raw: string, header: string | null): Promise<boolean> {
  const secrets = [Deno.env.get('META_APP_SECRET'), Deno.env.get('IG_APP_SECRET'), Deno.env.get('THREADS_APP_SECRET')].filter(Boolean) as string[]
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

Deno.serve(async (req) => {
  const url = new URL(req.url)
  if (req.method === 'GET') {
    const ok = url.searchParams.get('hub.mode') === 'subscribe' && url.searchParams.get('hub.verify_token') === Deno.env.get('META_VERIFY_TOKEN')
    return ok ? new Response(url.searchParams.get('hub.challenge') ?? '', { status: 200 }) : new Response('forbidden', { status: 403 })
  }
  if (req.method === 'POST') {
    const raw = await req.text()
    if (!(await validSignature(raw, req.headers.get('x-hub-signature-256')))) return new Response('bad signature', { status: 401 })
    try { const b = JSON.parse(raw); console.log('meta webhook', b.object, (b.entry ?? []).length) } catch { /* ignore */ }
    return new Response('ok', { status: 200 })
  }
  return new Response('method not allowed', { status: 405 })
})
