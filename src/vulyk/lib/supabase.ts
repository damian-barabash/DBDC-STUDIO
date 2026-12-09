import { createClient } from '@supabase/supabase-js'

// Публичные значения (адрес проекта и publishable-ключ видны в любом браузере — это нормально;
// доступ к данным режут RLS-политики, а важные действия — Edge Functions с PIN).
export const SUPABASE_URL = 'https://ynyhdcdfjgnkjzbjbfmx.supabase.co'
export const SUPABASE_KEY = 'sb_publishable_9I-43wSvyE9HjNdcdhLAjQ_PHHDLhHo'

export const supabase = createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, storageKey: 'vulyk.auth' },
})

export const MEDIA_BUCKET = 'vulyk-media'
