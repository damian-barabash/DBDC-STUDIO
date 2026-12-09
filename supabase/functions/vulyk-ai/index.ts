// ИИ для VULYK на Claude Haiku 5.5 (самая дешёвая модель: $0.10 / $0.50 за 1M токенов).
// Экономия: короткие промпты, без размышлений (effort low), жёсткий max_tokens, JSON-схема вместо
// длинных инструкций по формату, кэш ответов на 30 дней по хэшу входа, дневной лимит на админа.
import Anthropic from 'npm:@anthropic-ai/sdk@1.18.0'
import { admin, handle, HttpError, json, requireAdmin } from '../_shared/vulyk.ts'

const MODEL = 'claude-haiku-5-5'
const PRICE_IN = 0.10 / 1e6
const PRICE_OUT = 0.50 / 1e6
const LIMITS: Record<string, number> = { tiktok: 2200, instagram: 2200, facebook: 2200, threads: 500 }

const client = new Anthropic({ apiKey: Deno.env.get('ANTHROPIC_API_KEY') })

const SCHEMAS: Record<string, Record<string, unknown>> = {
  review: {
    type: 'object',
    additionalProperties: false,
    required: ['score', 'verdict', 'issues', 'suggestion', 'hashtags'],
    properties: {
      score: { type: 'integer' },
      verdict: { type: 'string', enum: ['good', 'ok', 'weak'] },
      issues: { type: 'array', items: { type: 'string' } },
      suggestion: { type: 'string' },
      hashtags: { type: 'array', items: { type: 'string' } },
    },
  },
  adapt: {
    type: 'object',
    additionalProperties: false,
    required: ['captions'],
    properties: {
      captions: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['platform', 'caption'],
          properties: { platform: { type: 'string' }, caption: { type: 'string' } },
        },
      },
    },
  },
  ideas: {
    type: 'object',
    additionalProperties: false,
    required: ['ideas'],
    properties: {
      ideas: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['title', 'caption', 'hashtags'],
          properties: {
            title: { type: 'string' },
            caption: { type: 'string' },
            hashtags: { type: 'array', items: { type: 'string' } },
          },
        },
      },
    },
  },
}

const LANG_NAME: Record<string, string> = { ru: 'Russian', uk: 'Ukrainian', pl: 'Polish', en: 'English' }

Deno.serve(handle(async (req) => {
  const db = admin()
  const { user } = await requireAdmin(req, db)
  const b = await req.json()
  const kind = String(b.kind)
  if (!SCHEMAS[kind]) throw new HttpError(400, 'bad_kind')

  const { data: settings } = await db.from('settings').select('key,value').in('key', ['brand_context', 'ai_daily_limit'])
  const brand = String(settings?.find((s) => s.key === 'brand_context')?.value ?? '').slice(0, 600)
  const limit = Number(settings?.find((s) => s.key === 'ai_daily_limit')?.value ?? 80)

  const caption = String(b.caption ?? '').slice(0, 2200)
  const platforms = [...new Set<string>((b.platforms ?? []).map((p: string) => String(p).toLowerCase()))].filter((p) => LIMITS[p]).sort()
  const uiLang = LANG_NAME[b.lang] ?? 'Russian'

  let system: string
  let prompt: string
  let maxTokens: number
  if (kind === 'review') {
    if (caption.trim().length < 3) throw new HttpError(400, 'caption_empty')
    system = `You review social media captions for a brand. Brand: ${brand}\nScore 0-100 how relevant, clear and engaging the caption is for the brand and platforms. List up to 4 short concrete issues. "suggestion" = improved caption in the caption's own language, same meaning, ready to post (empty string if score>=85). Up to 6 hashtags without #. Write issues in ${uiLang}.`
    prompt = `Platforms: ${platforms.join(', ') || 'any'}\nMedia: ${b.media_kind ?? 'none'}\nCaption:\n${caption}`
    maxTokens = 900
  } else if (kind === 'adapt') {
    if (caption.trim().length < 3) throw new HttpError(400, 'caption_empty')
    if (!platforms.length) throw new HttpError(400, 'no_platforms')
    system = `You adapt one caption for each social platform. Brand: ${brand}\nKeep the caption's language and meaning. Fit each platform's style and hard length limit (chars): ${platforms.map((p) => `${p} ${LIMITS[p]}`).join(', ')}. TikTok/Instagram: hook in first line, hashtags at the end. Threads: short, conversational. Facebook: complete sentences, few hashtags. Return one item per platform.`
    prompt = caption
    maxTokens = 400 + platforms.length * 450
  } else {
    const topic = String(b.topic ?? '').slice(0, 300)
    const { data: top } = await db.from('post_targets').select('views,posts(caption)').not('views', 'is', null).order('views', { ascending: false }).limit(5)
    const best = (top ?? []).map((t: any) => `- (${t.views} views) ${String(t.posts?.caption ?? '').slice(0, 160)}`).join('\n')
    system = `You suggest social media post ideas for a brand. Brand: ${brand}\nWrite in ${uiLang}. 5 ideas, each: short title, ready caption (max 400 chars), up to 5 hashtags without #.`
    prompt = `Topic: ${topic || 'any, based on the brand'}\nPlatforms: ${platforms.join(', ') || 'tiktok, instagram, facebook, threads'}${best ? `\nBest past posts:\n${best}` : ''}`
    maxTokens = 1400
  }

  // Кэш: одинаковый вход → тот же ответ без вызова модели
  const hash = await sha256(JSON.stringify({ kind, MODEL, system, prompt }))
  const { data: cached } = await db.from('ai_cache').select('result,created_at').eq('hash', hash).maybeSingle()
  if (cached && Date.now() - new Date(cached.created_at).getTime() < 30 * 864e5) {
    await db.from('ai_usage').insert({ user_id: user.id, kind, model: MODEL, cached: true })
    return json(req, { ok: true, cached: true, result: cached.result })
  }

  // Дневной лимит вызовов на админа (кэш не считается)
  const dayStart = new Date(); dayStart.setUTCHours(0, 0, 0, 0)
  const { count } = await db.from('ai_usage').select('id', { count: 'exact', head: true })
    .eq('user_id', user.id).eq('cached', false).gte('created_at', dayStart.toISOString())
  if ((count ?? 0) >= limit) throw new HttpError(429, 'ai_daily_limit', { limit })

  let response: Anthropic.Message
  try {
    response = await client.messages.create({
      model: MODEL,
      max_tokens: maxTokens,
      thinking: { type: 'disabled' },
      output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMAS[kind] } },
      system,
      messages: [{ role: 'user', content: prompt }],
    } as any)
  } catch (e) {
    if (e instanceof Anthropic.RateLimitError) throw new HttpError(429, 'ai_busy')
    if (e instanceof Anthropic.AuthenticationError) throw new HttpError(500, 'ai_key_invalid')
    if (e instanceof Anthropic.APIError) throw new HttpError(502, 'ai_error', { message: e.message })
    throw e
  }

  const usage = response.usage
  const cost = usage.input_tokens * PRICE_IN + usage.output_tokens * PRICE_OUT
  await db.from('ai_usage').insert({
    user_id: user.id, kind, model: MODEL,
    input_tokens: usage.input_tokens, output_tokens: usage.output_tokens, cost_usd: cost,
  })

  if (response.stop_reason === 'refusal') throw new HttpError(422, 'ai_refused')
  if (response.stop_reason === 'max_tokens') throw new HttpError(502, 'ai_truncated')
  const text = response.content.find((c) => c.type === 'text')
  if (!text || text.type !== 'text') throw new HttpError(502, 'ai_empty')
  let result: any
  try { result = JSON.parse(text.text) } catch { throw new HttpError(502, 'ai_bad_json') }

  // Жёстко обрезаем подписи под лимиты площадок
  if (kind === 'adapt') {
    result.captions = (result.captions ?? []).filter((c: any) => LIMITS[c.platform?.toLowerCase()])
      .map((c: any) => ({ platform: c.platform.toLowerCase(), caption: String(c.caption).slice(0, LIMITS[c.platform.toLowerCase()]) }))
  }
  if (kind === 'review') result.score = Math.max(0, Math.min(100, Number(result.score) || 0))

  await db.from('ai_cache').upsert({ hash, kind, result })
  return json(req, { ok: true, cached: false, result, usage: { in: usage.input_tokens, out: usage.output_tokens, cost } })
}))

async function sha256(s: string) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
  return Array.from(new Uint8Array(buf), (x) => x.toString(16).padStart(2, '0')).join('')
}
