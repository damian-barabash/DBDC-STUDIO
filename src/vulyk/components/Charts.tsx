import { useEffect, useMemo, useRef, useState } from 'react'
import { motion } from 'motion/react'
import { useI18n } from '../i18n'

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  const [w, setW] = useState(600)
  useEffect(() => {
    if (!ref.current) return
    const ro = new ResizeObserver(([e]) => setW(e.contentRect.width))
    ro.observe(ref.current)
    return () => ro.disconnect()
  }, [])
  return [ref, w] as const
}

function niceMax(v: number) {
  if (v <= 4) return 4
  const p = Math.pow(10, Math.floor(Math.log10(v)))
  const n = v / p
  const step = n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10
  return step * p
}

/** Столбцы (просмотры) + линия (лайки), подсказка при наведении — как в референсе */
export function ActivityChart({ data, barLabel, lineLabel, prevLabel }: {
  data: { day: Date; bar: number; line: number; prev?: number }[]
  barLabel: string
  lineLabel: string
  prevLabel?: string
}) {
  const { compact, date } = useI18n()
  const [ref, w] = useWidth<HTMLDivElement>()
  const [hover, setHover] = useState<number | null>(null)
  const h = 230, padL = 34, padB = 26, padT = 10
  const iw = Math.max(10, w - padL), ih = h - padB - padT
  const maxBar = niceMax(Math.max(1, ...data.map((d) => Math.max(d.bar, d.prev ?? 0))))
  const n = data.length
  const slot = iw / Math.max(n, 1)
  const bw = Math.max(3, Math.min(26, slot * 0.56))
  const x = (i: number) => padL + slot * i + slot / 2
  const yBar = (v: number) => padT + ih - (v / maxBar) * ih
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * maxBar)
  const labelEvery = Math.ceil(n / 7)
  const hv = hover != null ? data[hover] : null

  return (
    <div className="chart" ref={ref} onMouseLeave={() => setHover(null)}>
      <svg width={w} height={h} role="img" aria-label={barLabel}>
        <defs>
          <pattern id="stripes" width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(0)">
            <rect width="4" height="4" fill="#ebe9e5" />
          </pattern>
        </defs>
        {ticks.map((tv, i) => (
          <g key={i}>
            <line className="gridline" x1={padL} x2={w} y1={yBar(tv)} y2={yBar(tv)} strokeDasharray={i ? '0' : '0'} opacity={i ? 0.7 : 1} />
            <text className="axis" x={0} y={yBar(tv) + 4}>{compact(tv)}</text>
          </g>
        ))}
        {data.map((d, i) => {
          const bh = Math.max(d.bar ? 3 : 0, padT + ih - yBar(d.bar))
          // серый столбец за чёрным — тот же день прошлого периода (как idle-часть в референсе)
          const ph = d.prev ? Math.max(3, padT + ih - yBar(d.prev)) : 0
          const dim = hover != null && hover !== i
          return (
            <g key={i} onMouseEnter={() => setHover(i)}>
              <rect x={padL + slot * i} y={padT} width={slot} height={ih} fill="transparent" />
              {ph > 0 && (
                <motion.rect x={x(i) - bw / 2} width={bw} rx={Math.min(4, bw / 2)} y={padT + ih - ph} height={ph} fill="#dcdbd6"
                  initial={{ scaleY: 0 }} animate={{ scaleY: 1, opacity: dim ? 0.5 : 1 }}
                  style={{ transformOrigin: `0px ${padT + ih}px`, transformBox: 'view-box' }}
                  transition={{ type: 'spring', stiffness: 220, damping: 28, delay: hover == null ? 0.05 + i * 0.012 : 0 }} />
              )}
              <motion.rect
                x={x(i) - bw / 2} width={bw} rx={Math.min(4, bw / 2)}
                y={padT + ih - bh} height={bh}
                fill="#161616"
                initial={{ scaleY: 0 }} animate={{ scaleY: 1, opacity: dim ? 0.35 : 1 }}
                style={{ transformOrigin: `0px ${padT + ih}px`, transformBox: 'view-box' }}
                transition={{ type: 'spring', stiffness: 260, damping: 28, delay: hover == null ? i * 0.012 : 0 }}
              />
              {i % labelEvery === 0 && <text className="axis" x={x(i)} y={h - 6} textAnchor="middle">{date(d.day)}</text>}
            </g>
          )
        })}
        {hv && (
          <g pointerEvents="none">
            <line x1={x(hover!)} x2={x(hover!)} y1={padT} y2={yBar(Math.max(hv.bar, hv.prev ?? 0)) - 14} stroke="#161616" strokeDasharray="3 3" strokeWidth={1} />
            <circle cx={x(hover!)} cy={yBar(Math.max(hv.bar, hv.prev ?? 0)) - 10} r={4} fill="#fff" stroke="#161616" strokeWidth={1.8} />
          </g>
        )}
      </svg>
      {hv && (
        <div className="tooltip" style={{ left: Math.max(0, Math.min(x(hover!) - 70, w - 160)), top: Math.max(0, yBar(Math.max(hv.bar, hv.prev ?? 0)) - 100) }}>
          <div className="tt-title">{date(hv.day, { day: 'numeric', month: 'short', year: 'numeric' })}</div>
          <div className="tt-row"><i style={{ background: '#fff' }} />{barLabel}<b>{compact(hv.bar)}</b></div>
          {hv.prev != null && prevLabel && <div className="tt-row"><i style={{ background: '#8a8984' }} />{prevLabel}<b>{compact(hv.prev)}</b></div>}
          <div className="tt-row"><i style={{ background: 'transparent', boxShadow: 'inset 0 0 0 1.5px #8a8984' }} />{lineLabel}<b>{compact(hv.line)}</b></div>
        </div>
      )}
    </div>
  )
}

/** Кольцо с градиентом от чёрного к серому */
export function Donut({ parts, center, sub }: { parts: { label: string; value: number }[]; center: string; sub: string }) {
  const total = parts.reduce((s, p) => s + p.value, 0)
  const r = 60, c = 2 * Math.PI * r
  const shades = DONUT_SHADES
  let acc = 0
  return (
    <svg width={160} height={160} viewBox="0 0 160 160" role="img" aria-label={sub} style={{ flexShrink: 0 }}>
      <circle cx={80} cy={80} r={r} fill="none" stroke="#e9e8e4" strokeWidth={22} />
      {total > 0 && parts.map((p, i) => {
        const len = (p.value / total) * c
        const el = (
          <motion.circle key={p.label} cx={80} cy={80} r={r} fill="none" stroke={shades[i % shades.length]} strokeWidth={22}
            strokeDasharray={`${len} ${c - len}`} transform="rotate(-90 80 80)"
            initial={{ strokeDashoffset: -acc + len }} animate={{ strokeDashoffset: -acc }}
            transition={{ duration: 0.9, ease: [0.22, 1, 0.36, 1], delay: i * 0.08 }} />
        )
        acc += len
        return el
      })}
      <text x={80} y={80} textAnchor="middle" fontSize={24} fontWeight={650} fill="#141414" letterSpacing="-0.03em">{center}</text>
      <text x={80} y={100} textAnchor="middle" fontSize={12} fill="#858480">{sub}</text>
    </svg>
  )
}
export const DONUT_SHADES = ['#161616', '#55544f', '#97958f', '#c9c7c1', '#e2e0dc']

/** Узкие столбики-спарклайн в KPI */
export function Sparkbars({ values }: { values: number[] }) {
  const max = Math.max(1, ...values)
  const v = values.slice(-24)
  return (
    <div className="sparkbars" aria-hidden>
      {v.map((x, i) => (
        <motion.i key={i} className={x ? '' : 'dim'} style={{ height: `${Math.max(14, (x / max) * 100)}%` }}
          initial={{ scaleY: 0 }} animate={{ scaleY: 1 }} transition={{ delay: 0.15 + i * 0.015, type: 'spring', stiffness: 300, damping: 26 }} />
      ))}
    </div>
  )
}

/** Тепловая карта «лучшее время» */
export function Heatmap({ grid, max, best }: { grid: (number | null)[][]; max: number; best: { dow: number; slot: number } | null }) {
  const { t, compact } = useI18n()
  const hours = ['0', '3', '6', '9', '12', '15', '18', '21']
  return (
    <div className="heat">
      <span />
      {hours.map((h) => <span key={h} className="hlab">{h}</span>)}
      {grid.map((row, d) => (
        <RowCells key={d} label={t.days[d]} row={row} max={max} bestSlot={best?.dow === d ? best.slot : -1} compact={compact} />
      ))}
    </div>
  )
}
function RowCells({ label, row, max, bestSlot, compact }: { label: string; row: (number | null)[]; max: number; bestSlot: number; compact: (n: number) => string }) {
  return (
    <>
      <span className="lab">{label}</span>
      {row.map((v, s) => {
        const a = v == null ? 0 : 0.12 + (v / max) * 0.88
        return (
          <motion.span key={s} className="cell" title={v == null ? '' : compact(Math.round(v))}
            style={{ background: v == null ? undefined : `rgba(21,21,21,${a.toFixed(2)})`, outline: s === bestSlot ? '2px solid #151515' : undefined, outlineOffset: 1 }}
            initial={{ opacity: 0, scale: 0.6 }} animate={{ opacity: 1, scale: 1 }} transition={{ delay: s * 0.02 }} />
        )
      })}
    </>
  )
}

/** Линии роста просмотров поста по снимкам */
export function GrowthChart({ series }: { series: { label: string; points: { at: Date; v: number }[] }[] }) {
  const { compact, dateTime } = useI18n()
  const [ref, w] = useWidth<HTMLDivElement>()
  const h = 200, padL = 40, padB = 22, padT = 10
  const all = series.flatMap((s) => s.points)
  const t0 = Math.min(...all.map((p) => p.at.getTime())), t1 = Math.max(...all.map((p) => p.at.getTime()))
  const maxV = niceMax(Math.max(1, ...all.map((p) => p.v)))
  const x = (t: number) => padL + ((t - t0) / Math.max(1, t1 - t0)) * (w - padL - 8)
  const y = (v: number) => padT + (h - padB - padT) * (1 - v / maxV)
  const shades = ['#151515', '#6d6b67', '#a3a19c', '#c9c7c2']
  const paths = useMemo(() => series.map((s) => s.points.map((p, i) => `${i ? 'L' : 'M'}${x(p.at.getTime()).toFixed(1)},${y(p.v).toFixed(1)}`).join(' ')), [series, w]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!all.length) return null
  return (
    <div className="chart" ref={ref}>
      <svg width={w} height={h}>
        {[0, 0.5, 1].map((f) => (
          <g key={f}>
            <line className="gridline" x1={padL} x2={w} y1={y(f * maxV)} y2={y(f * maxV)} />
            <text className="axis" x={0} y={y(f * maxV) + 4}>{compact(f * maxV)}</text>
          </g>
        ))}
        <text className="axis" x={padL} y={h - 4}>{dateTime(new Date(t0))}</text>
        <text className="axis" x={w - 4} y={h - 4} textAnchor="end">{dateTime(new Date(t1))}</text>
        {paths.map((d, i) => (
          <motion.path key={i} d={d} fill="none" stroke={shades[i % shades.length]} strokeWidth={2}
            initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 1, delay: i * 0.1 }} />
        ))}
      </svg>
      <div className="legend" style={{ marginTop: 6, flexWrap: 'wrap' }}>
        {series.map((s, i) => <span key={s.label}><i style={{ background: shades[i % shades.length] }} />{s.label}</span>)}
      </div>
    </div>
  )
}

/** Кольцо оценки ИИ */
export function ScoreRing({ score }: { score: number }) {
  const r = 23, c = 2 * Math.PI * r
  return (
    <div className="score-ring">
      <svg width={54} height={54} viewBox="0 0 54 54">
        <circle cx={27} cy={27} r={r} fill="none" stroke="#e6e4e0" strokeWidth={5} />
        <motion.circle cx={27} cy={27} r={r} fill="none" stroke="#151515" strokeWidth={5} strokeLinecap="round"
          strokeDasharray={c} transform="rotate(-90 27 27)"
          initial={{ strokeDashoffset: c }} animate={{ strokeDashoffset: c * (1 - score / 100) }} transition={{ duration: 0.9, ease: [0.22, 1, 0.36, 1] }} />
      </svg>
      <b>{score}</b>
    </div>
  )
}
