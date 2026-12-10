import { FunctionsHttpError } from '@supabase/supabase-js'
import { supabase } from './supabase'

export class ApiError extends Error {
  constructor(public code: string, public data: Record<string, any> = {}) {
    super(code)
  }
}

async function call<T>(fn: string, body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke(fn, { body })
  if (error) {
    if (error instanceof FunctionsHttpError) {
      let payload: any = {}
      try { payload = await error.context.json() } catch { /* not json */ }
      throw new ApiError(payload.error ?? 'http_error', payload)
    }
    throw new ApiError('network', { message: error.message })
  }
  return data as T
}

/** Важное действие с PIN (vulyk-admin) */
export function adminAction<T = Record<string, any>>(action: string, pin: string, payload: Record<string, unknown> = {}) {
  return call<T & { ok: true }>('vulyk-admin', { action, pin, ...payload })
}

export function aiCall<T>(kind: 'review' | 'adapt' | 'ideas', payload: Record<string, unknown>) {
  return call<{ ok: true; cached: boolean; result: T; usage?: { in: number; out: number; cost: number } }>('vulyk-ai', { kind, ...payload })
}

export function syncNow() {
  return call<{ ok: true; skipped?: boolean; accounts?: number; posts?: number }>('vulyk-sync', {})
}

export function inboxReply(itemId: string, text: string) {
  return call<{ ok: true; id: string }>('vulyk-inbox', { action: 'reply', item_id: itemId, text })
}

export function inboxRefresh() {
  return call<{ ok: true; skipped?: boolean; items?: number }>('vulyk-inbox', { action: 'refresh' })
}
