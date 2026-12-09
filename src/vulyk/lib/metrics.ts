// Расчёты аналитики на клиенте по таблицам post_targets / account_snapshots
import type { Target } from './types'

export type Period = { key: '7' | '30' | '90' | 'custom'; from: Date; to: Date }
export type Metric = 'views' | 'likes' | 'comments' | 'shares'
export const METRICS: Metric[] = ['views', 'likes', 'comments', 'shares']

export function periodFor(key: '7' | '30' | '90'): Period {
  const to = endOfDay(new Date())
  const from = startOfDay(new Date(to.getTime() - (Number(key) - 1) * 864e5))
  return { key, from, to }
}
export function startOfDay(d: Date) { const x = new Date(d); x.setHours(0, 0, 0, 0); return x }
export function endOfDay(d: Date) { const x = new Date(d); x.setHours(23, 59, 59, 999); return x }
export function prevPeriod(p: Period): { from: Date; to: Date } {
  const len = p.to.getTime() - p.from.getTime()
  return { from: new Date(p.from.getTime() - len - 1), to: new Date(p.from.getTime() - 1) }
}
export function days(p: { from: Date; to: Date }): Date[] {
  const out: Date[] = []
  for (let d = startOfDay(p.from); d <= p.to; d = new Date(d.getTime() + 864e5)) out.push(d)
  return out
}
export const dayKey = (d: Date | string) => {
  const x = new Date(d)
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`
}

export function inRange(t: Target, r: { from: Date; to: Date }) {
  if (!t.published_at) return false
  const d = new Date(t.published_at).getTime()
  return d >= r.from.getTime() && d <= r.to.getTime()
}

export function sum(ts: Target[], m: Metric) { return ts.reduce((s, t) => s + (t[m] ?? 0), 0) }

export function delta(cur: number, prev: number) {
  if (!prev) return cur ? 100 : 0
  return ((cur - prev) / prev) * 100
}

/** Значения по дням для метрики */
export function daily(ts: Target[], r: { from: Date; to: Date }, m: Metric) {
  const map = new Map<string, number>()
  for (const t of ts) if (inRange(t, r)) map.set(dayKey(t.published_at!), (map.get(dayKey(t.published_at!)) ?? 0) + (t[m] ?? 0))
  return days(r).map((d) => ({ day: d, value: map.get(dayKey(d)) ?? 0 }))
}

export function er(t: { views: number | null; likes: number | null; comments: number | null; shares: number | null }) {
  if (!t.views) return null
  return (((t.likes ?? 0) + (t.comments ?? 0) + (t.shares ?? 0)) / t.views) * 100
}

/** Тепловая карта: 7 дней недели × 8 слотов по 3 часа, средние просмотры на пост */
export function heatmap(ts: Target[]) {
  const acc = Array.from({ length: 7 }, () => Array.from({ length: 8 }, () => ({ s: 0, n: 0 })))
  for (const t of ts) {
    if (!t.published_at || t.views == null) continue
    const d = new Date(t.published_at)
    const dow = (d.getDay() + 6) % 7
    const slot = Math.floor(d.getHours() / 3)
    acc[dow][slot].s += t.views
    acc[dow][slot].n += 1
  }
  const grid = acc.map((row) => row.map((c) => (c.n ? c.s / c.n : null)))
  let best: { dow: number; slot: number; v: number } | null = null
  grid.forEach((row, dow) => row.forEach((v, slot) => {
    if (v != null && (!best || v > best.v)) best = { dow, slot, v }
  }))
  const max = Math.max(1, ...grid.flat().map((v) => v ?? 0))
  return { grid, best: best as { dow: number; slot: number; v: number } | null, max }
}

/** Ближайшее будущее время в лучшем слоте */
export function nextBestSlot(best: { dow: number; slot: number } | null): Date | null {
  if (!best) return null
  const now = new Date()
  for (let i = 0; i < 8; i++) {
    const d = new Date(now.getTime() + i * 864e5)
    if ((d.getDay() + 6) % 7 === best.dow) {
      d.setHours(best.slot * 3 + 1, 0, 0, 0)
      if (d.getTime() > now.getTime() + 15 * 60_000) return d
    }
  }
  return null
}

export function toLocalInput(d: Date) {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}
