import { createContext, useContext, useMemo, type ReactNode } from 'react'
import type { Lang } from '../lib/types'
import { ru, type Dict } from './ru'
import { uk } from './uk'
import { pl } from './pl'
import { en } from './en'

export const DICTS: Record<Lang, Dict> = { ru, uk, pl, en }
export const LANG_NAMES: Record<Lang, string> = { ru: 'Русский', uk: 'Українська', pl: 'Polski', en: 'English' }

/** Подстановка {name} в строку */
export function fill(s: string, vars: Record<string, string | number> = {}) {
  return s.replace(/\{(\w+)\}/g, (_, k) => (vars[k] ?? `{${k}}`).toString())
}

export interface I18n {
  lang: Lang
  t: Dict
  fill: typeof fill
  num: (n: number | null | undefined) => string
  compact: (n: number | null | undefined) => string
  pct: (n: number) => string
  date: (d: string | Date, opts?: Intl.DateTimeFormatOptions) => string
  time: (d: string | Date) => string
  dateTime: (d: string | Date) => string
  rel: (d: string | Date) => string
}

const Ctx = createContext<I18n | null>(null)

export function makeI18n(lang: Lang): I18n {
  const t = DICTS[lang]
  const loc = t.locale
  const nf = new Intl.NumberFormat(loc)
  const cf = new Intl.NumberFormat(loc, { notation: 'compact', maximumFractionDigits: 1 })
  const rtf = new Intl.RelativeTimeFormat(loc, { numeric: 'auto' })
  return {
    lang,
    t,
    fill,
    num: (n) => (n == null ? '—' : nf.format(n)),
    compact: (n) => (n == null ? '—' : n < 10000 ? nf.format(n) : cf.format(n)),
    pct: (n) => `${n > 0 ? '+' : ''}${Math.round(n)}%`,
    date: (d, opts = { day: 'numeric', month: 'short' }) => new Date(d).toLocaleDateString(loc, opts),
    time: (d) => new Date(d).toLocaleTimeString(loc, { hour: '2-digit', minute: '2-digit' }),
    dateTime: (d) => new Date(d).toLocaleString(loc, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }),
    rel: (d) => {
      const diff = (new Date(d).getTime() - Date.now()) / 1000
      if (!Number.isFinite(diff)) return '—'
      const abs = Math.abs(diff)
      if (abs < 60) return rtf.format(Math.round(diff), 'second')
      if (abs < 3600) return rtf.format(Math.round(diff / 60), 'minute')
      if (abs < 86400) return rtf.format(Math.round(diff / 3600), 'hour')
      return rtf.format(Math.round(diff / 86400), 'day')
    },
  }
}

export function I18nProvider({ lang, children }: { lang: Lang; children: ReactNode }) {
  const value = useMemo(() => makeI18n(lang), [lang])
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export function useI18n(): I18n {
  const v = useContext(Ctx)
  if (!v) throw new Error('I18nProvider missing')
  return v
}

export function detectLang(): Lang {
  try {
    const saved = localStorage.getItem('vulyk.lang') as Lang | null
    if (saved && saved in DICTS) return saved
  } catch { /* storage off */ }
  return 'ru'
}
