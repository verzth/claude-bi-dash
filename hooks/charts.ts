// Pure SVG builders. The surface draws SVG as an image (or a script-less frame
// when interactive), so it cannot follow the host theme: colors are mid-tones
// that read on both light and dark backgrounds.

import type { Status } from '../types'

const COLOR: Record<Status, string> = {
  ok: '#22a06b',
  warn: '#d97706',
  bad: '#dc2626',
  info: '#3b82f6',
}
const MUTED = '#8a8f98'
const TRACK = 'rgba(138,143,152,0.25)'
const FONT = 'font-family="system-ui, -apple-system, sans-serif"'

export const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

export function fmt(v: number, unit = ''): string {
  if (unit === '$') return `$${Math.abs(v) < 1 && v !== 0 ? v.toFixed(3) : v.toFixed(2)}`
  const n = Math.abs(v) >= 1000 ? v.toLocaleString('en-US', { maximumFractionDigits: 0 }) : `${+v.toFixed(2)}`
  return unit ? `${n}${unit === '%' ? '' : ' '}${unit}` : n
}

/** Semicircle gauge, 0–100. */
export function gaugeSvg(percent: number | null, status: Status = 'info'): string {
  const p = percent === null ? 0 : Math.max(0, Math.min(100, percent))
  const len = Math.PI * 50
  const label = percent === null ? '?' : `${Math.round(p)}%`
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 70" width="120" height="70" ${FONT}>` +
    `<path d="M10 62 A50 50 0 0 1 110 62" fill="none" stroke="${TRACK}" stroke-width="10" stroke-linecap="round"/>` +
    `<path d="M10 62 A50 50 0 0 1 110 62" fill="none" stroke="${COLOR[status]}" stroke-width="10" stroke-linecap="round" stroke-dasharray="${((len * p) / 100).toFixed(1)} ${len.toFixed(1)}"/>` +
    `<text x="60" y="58" text-anchor="middle" font-size="18" font-weight="600" fill="${COLOR[status]}">${label}</text>` +
    `</svg>`
  )
}

/** Horizontal bars, one row per item, sorted as given. */
export function barSvg(items: { label: string; value: number }[], unit: string, width: number): string {
  const rows = items.slice(0, 12)
  const rowH = 24
  const labelW = Math.min(150, Math.round(width * 0.38))
  const valueW = 70
  const barW = Math.max(40, width - labelW - valueW - 12)
  const max = Math.max(...rows.map(r => r.value), 0) || 1
  const h = rows.length * rowH + 4
  const body = rows
    .map((r, i) => {
      const y = i * rowH + 4
      const w = Math.max(r.value > 0 ? 2 : 0, (r.value / max) * barW)
      return (
        `<g><title>${esc(r.label)}: ${esc(fmt(r.value, unit))}</title>` +
        `<text x="${labelW - 6}" y="${y + 14}" text-anchor="end" font-size="11" fill="${MUTED}">${esc(r.label.slice(0, 24))}</text>` +
        `<rect x="${labelW}" y="${y + 3}" width="${barW}" height="14" rx="3" fill="${TRACK}"/>` +
        `<rect x="${labelW}" y="${y + 3}" width="${w.toFixed(1)}" height="14" rx="3" fill="${COLOR.info}"/>` +
        `<text x="${labelW + barW + 6}" y="${y + 14}" font-size="11" fill="${MUTED}">${esc(fmt(r.value, unit))}</text></g>`
      )
    })
    .join('')
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${h}" width="${width}" height="${h}" ${FONT}>${body}</svg>`
}

/** Line with area fill; hover a point for its value. */
export function lineSvg(points: { label: string; value: number }[], unit: string, width: number): string {
  const h = 150
  const pad = { l: 46, r: 10, t: 12, b: 24 }
  const w = width - pad.l - pad.r
  const ih = h - pad.t - pad.b
  const max = Math.max(...points.map(p => p.value), 0) || 1
  const step = points.length > 1 ? w / (points.length - 1) : 0
  const xy = points.map((p, i) => [pad.l + i * step, pad.t + ih - (p.value / max) * ih] as const)
  const line = xy.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ')
  const lastX = xy[xy.length - 1]?.[0]
  const area =
    lastX !== undefined ? `M${pad.l},${pad.t + ih} L${line.replace(/ /g, ' L')} L${lastX.toFixed(1)},${pad.t + ih} Z` : ''
  const ticks = [0, Math.floor((points.length - 1) / 2), points.length - 1]
    .filter((v, i, a) => v >= 0 && a.indexOf(v) === i)
    .map(i => {
      const x = xy[i]?.[0] ?? pad.l
      return `<text x="${x.toFixed(1)}" y="${h - 6}" text-anchor="middle" font-size="10" fill="${MUTED}">${esc(points[i]?.label ?? '')}</text>`
    })
    .join('')
  const dots = points
    .map((p, i) => {
      const [x, y] = xy[i] ?? [pad.l, pad.t + ih]
      return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${points.length > 40 ? 2 : 3}" fill="${COLOR.info}"><title>${esc(p.label)}: ${esc(fmt(p.value, unit))}</title></circle>`
    })
    .join('')
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${h}" width="${width}" height="${h}" ${FONT}>` +
    `<line x1="${pad.l}" y1="${pad.t}" x2="${pad.l + w}" y2="${pad.t}" stroke="${TRACK}"/>` +
    `<line x1="${pad.l}" y1="${pad.t + ih}" x2="${pad.l + w}" y2="${pad.t + ih}" stroke="${TRACK}"/>` +
    `<text x="${pad.l - 6}" y="${pad.t + 4}" text-anchor="end" font-size="10" fill="${MUTED}">${esc(fmt(max, unit))}</text>` +
    `<text x="${pad.l - 6}" y="${pad.t + ih + 4}" text-anchor="end" font-size="10" fill="${MUTED}">${esc(fmt(0, unit))}</text>` +
    (area ? `<path d="${area}" fill="${COLOR.info}" fill-opacity="0.15"/>` : '') +
    `<polyline points="${line}" fill="none" stroke="${COLOR.info}" stroke-width="2" stroke-linejoin="round"/>` +
    dots +
    ticks +
    `</svg>`
  )
}

/** Text fallbacks for the terminal, which draws no Svg. */
export function textBar(percent: number | null, cells = 20): string {
  if (percent === null) return '?'
  const p = Math.max(0, Math.min(100, percent))
  const full = Math.round((p / 100) * cells)
  return `${'█'.repeat(full)}${'░'.repeat(cells - full)} ${Math.round(p)}%`
}

export function sparkline(values: number[]): string {
  const blocks = '▁▂▃▄▅▆▇█'
  const min = Math.min(...values)
  const span = Math.max(...values) - min || 1
  return values.map(v => blocks[Math.min(7, Math.floor(((v - min) / span) * 7.999))]).join('')
}

const UP = '#22a06b'
const DOWN = '#dc2626'
const OVERLAY = ['#f59e0b', '#3b82f6', '#a855f7', '#14b8a6']

/** Price with sensible decimals for its size. */
export function px(p: number): string {
  const d = p >= 1000 ? 2 : p >= 1 ? 3 : 5
  return p.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })
}

/** Candlesticks with line overlays (e.g. EMAs), a legend and the last price marked. */
export function candlesSvg(
  candles: { label: string; o: number; h: number; l: number; c: number }[],
  overlays: { name: string; values: (number | null)[]; color?: string }[],
  width: number,
): string {
  const h = 210
  const pad = { l: 8, r: 62, t: 22, b: 20 }
  const w = width - pad.l - pad.r
  const ih = h - pad.t - pad.b
  const n = candles.length
  if (n === 0) return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="40"></svg>`
  const lows = candles.map(c => c.l)
  const highs = candles.map(c => c.h)
  for (const o of overlays) for (const v of o.values) if (v != null) (lows.push(v), highs.push(v))
  let lo = Math.min(...lows)
  let hi = Math.max(...highs)
  const margin = (hi - lo) * 0.04 || hi * 0.001 || 1
  lo -= margin
  hi += margin
  const y = (v: number) => pad.t + ((hi - v) / (hi - lo)) * ih
  const step = w / n
  const bw = Math.max(1, Math.min(10, step * 0.65))
  const x = (i: number) => pad.l + step * i + step / 2

  const bodies = candles
    .map((c, i) => {
      const color = c.c >= c.o ? UP : DOWN
      const top = y(Math.max(c.o, c.c))
      const bh = Math.max(1, Math.abs(y(c.o) - y(c.c)))
      return (
        `<g><title>${esc(c.label)} O ${px(c.o)} H ${px(c.h)} L ${px(c.l)} C ${px(c.c)}</title>` +
        `<line x1="${x(i).toFixed(1)}" y1="${y(c.h).toFixed(1)}" x2="${x(i).toFixed(1)}" y2="${y(c.l).toFixed(1)}" stroke="${color}" stroke-width="1"/>` +
        `<rect x="${(x(i) - bw / 2).toFixed(1)}" y="${top.toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" fill="${color}"/></g>`
      )
    })
    .join('')

  const lines = overlays
    .map((o, k) => {
      const color = o.color ?? OVERLAY[k % OVERLAY.length]
      const pts = o.values
        .map((v, i) => (v == null ? null : `${x(i).toFixed(1)},${y(v).toFixed(1)}`))
        .filter((p): p is string => p !== null)
        .join(' ')
      return pts ? `<polyline points="${pts}" fill="none" stroke="${color}" stroke-width="1.5" stroke-linejoin="round" opacity="0.95"/>` : ''
    })
    .join('')

  let lx = pad.l
  const legend = overlays
    .map((o, k) => {
      const color = o.color ?? OVERLAY[k % OVERLAY.length]
      const last = [...o.values].reverse().find(v => v != null)
      const text = `${o.name} ${last != null ? px(last) : '–'}`
      const out = `<rect x="${lx}" y="6" width="10" height="3" fill="${color}"/><text x="${lx + 14}" y="11" font-size="10" fill="${MUTED}">${esc(text)}</text>`
      lx += 22 + text.length * 5.6
      return out
    })
    .join('')

  const lastC = candles[n - 1]
  const lastY = lastC ? y(lastC.c) : pad.t
  const lastColor = lastC && lastC.c >= lastC.o ? UP : DOWN
  const ticks = [hi - margin, (hi + lo) / 2, lo + margin]
    .map(v => `<text x="${width - pad.r + 6}" y="${(y(v) + 3).toFixed(1)}" font-size="10" fill="${MUTED}">${esc(px(v))}</text>`)
    .join('')
  const xLabels = [0, Math.floor(n / 2), n - 1]
    .filter((v, i, a) => a.indexOf(v) === i)
    .map(i => `<text x="${x(i).toFixed(1)}" y="${h - 5}" text-anchor="middle" font-size="10" fill="${MUTED}">${esc(candles[i]?.label ?? '')}</text>`)
    .join('')

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${h}" width="${width}" height="${h}" ${FONT}>` +
    `<line x1="${pad.l}" y1="${pad.t + ih}" x2="${pad.l + w}" y2="${pad.t + ih}" stroke="${TRACK}"/>` +
    ticks +
    bodies +
    lines +
    (lastC
      ? `<line x1="${pad.l}" y1="${lastY.toFixed(1)}" x2="${pad.l + w}" y2="${lastY.toFixed(1)}" stroke="${lastColor}" stroke-dasharray="3 3" opacity="0.7"/>` +
        `<rect x="${width - pad.r + 2}" y="${(lastY - 8).toFixed(1)}" width="${pad.r - 4}" height="16" rx="3" fill="${lastColor}"/>` +
        `<text x="${width - pad.r + 6}" y="${(lastY + 4).toFixed(1)}" font-size="10" font-weight="600" fill="#ffffff">${esc(px(lastC.c))}</text>`
      : '') +
    legend +
    xLabels +
    `</svg>`
  )
}

/** Bid/ask ladder; bar length is the cumulative size from the best price outwards. */
export function orderbookSvg(bids: [number, number][], asks: [number, number][], width: number): string {
  const rows = Math.min(10, Math.max(bids.length, asks.length))
  const rowH = 16
  const head = 18
  const h = head + rows * rowH + 18
  const half = Math.floor(width / 2) - 2
  const cum = (side: [number, number][]) => side.slice(0, rows).reduce<number[]>((a, [, q], i) => [...a, (a[i - 1] ?? 0) + q], [])
  const cb = cum(bids)
  const ca = cum(asks)
  const max = Math.max(cb[cb.length - 1] ?? 0, ca[ca.length - 1] ?? 0) || 1
  const qty = (q: number) => (q >= 1000 ? q.toLocaleString('en-US', { maximumFractionDigits: 0 }) : q.toFixed(q >= 10 ? 2 : 4))

  let body = ''
  for (let i = 0; i < rows; i++) {
    const yTop = head + i * rowH
    const b = bids[i]
    const a = asks[i]
    if (b) {
      const bw = ((cb[i] ?? 0) / max) * half
      body +=
        `<rect x="${(half - bw).toFixed(1)}" y="${yTop + 1}" width="${bw.toFixed(1)}" height="${rowH - 2}" fill="${UP}" opacity="0.18"/>` +
        `<text x="6" y="${yTop + 12}" font-size="11" fill="${MUTED}">${esc(qty(b[1]))}</text>` +
        `<text x="${half - 6}" y="${yTop + 12}" text-anchor="end" font-size="11" font-weight="600" fill="${UP}">${esc(px(b[0]))}</text>`
    }
    if (a) {
      const aw = ((ca[i] ?? 0) / max) * half
      const x0 = width - half
      body +=
        `<rect x="${x0}" y="${yTop + 1}" width="${aw.toFixed(1)}" height="${rowH - 2}" fill="${DOWN}" opacity="0.18"/>` +
        `<text x="${x0 + 6}" y="${yTop + 12}" font-size="11" font-weight="600" fill="${DOWN}">${esc(px(a[0]))}</text>` +
        `<text x="${width - 6}" y="${yTop + 12}" text-anchor="end" font-size="11" fill="${MUTED}">${esc(qty(a[1]))}</text>`
    }
  }
  const bestBid = bids[0]?.[0]
  const bestAsk = asks[0]?.[0]
  const spread =
    bestBid != null && bestAsk != null
      ? `spread ${px(bestAsk - bestBid)} (${(((bestAsk - bestBid) / bestAsk) * 100).toFixed(3)}%)`
      : ''
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${h}" width="${width}" height="${h}" ${FONT}>` +
    `<text x="6" y="12" font-size="10" fill="${MUTED}">Size</text>` +
    `<text x="${half - 6}" y="12" text-anchor="end" font-size="10" fill="${MUTED}">Bid</text>` +
    `<text x="${width - half + 6}" y="12" font-size="10" fill="${MUTED}">Ask</text>` +
    `<text x="${width - 6}" y="12" text-anchor="end" font-size="10" fill="${MUTED}">Size</text>` +
    body +
    `<text x="${width / 2}" y="${h - 4}" text-anchor="middle" font-size="10" fill="${MUTED}">${esc(spread)}</text>` +
    `</svg>`
  )
}
