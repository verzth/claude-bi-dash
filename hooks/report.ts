// Export builders: a CSV per table, and the whole dashboard as one printable HTML page
// (bridges/export.mjs turns that page into a PDF). Pure functions, no engine calls.

import type { Status, TableWidget, Widget } from '../types'
import { barSvg, candlesSvg, esc, gaugeSvg, lineSvg, orderbookSvg } from './charts'

const PAGE_CHART_W = 720 // about the printable width of A4, so chart text keeps its size

const STATUS_HEX: Record<Status, string> = { ok: '#15803d', warn: '#b45309', bad: '#b91c1c', info: '#111827' }

/** A cell a spreadsheet would read as a formula is prefixed with ', so opening the file runs nothing. */
function csvCell(v: string | number | null | undefined): string {
  if (v == null) return ''
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : ''
  let s = String(v)
  if (/^[=+@\t\r]/.test(s) || /^-[^\d.]/.test(s)) s = `'${s}`
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

/** RFC 4180 CSV with a UTF-8 BOM, so Excel reads non-ASCII text correctly. */
export function tableCsv(w: Pick<TableWidget, 'columns' | 'rows'>): string {
  const lines = [w.columns, ...w.rows].map(r => r.map(csvCell).join(','))
  return `﻿${lines.join('\r\n')}\r\n`
}

/** File-name safe, lower case, at most 40 characters. */
export function slug(s: string): string {
  return (
    s
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^\w\s-]/g, '')
      .trim()
      .replace(/[\s_-]+/g, '-')
      .slice(0, 40)
      .replace(/-+$/, '') || 'export'
  )
}

/** Local time as 20261026-0930, for file names. */
export function fileStamp(ms: number): string {
  const d = new Date(ms)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`
}

/** Widgets grouped in order of first appearance, as the pane draws them. */
export function groupWidgets(widgets: Widget[]): { name: string; items: Widget[] }[] {
  const groups: { name: string; items: Widget[] }[] = []
  for (const w of widgets) {
    const name = w.group ?? ''
    let g = groups.find(x => x.name === name)
    if (!g) {
      g = { name, items: [] }
      groups.push(g)
    }
    g.items.push(w)
  }
  return groups
}

const CSS = `
  @page { size: A4; margin: 14mm 12mm; }
  * { box-sizing: border-box; }
  html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body { margin: 0; padding: 0; font: 13px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; color: #111827; background: #fff; }
  header { display: flex; justify-content: space-between; align-items: baseline; gap: 16px; border-bottom: 1px solid #e5e7eb; padding-bottom: 10px; margin-bottom: 18px; }
  h1 { font-size: 20px; margin: 0; }
  h2 { font-size: 15px; margin: 22px 0 10px; }
  .meta { color: #6b7280; font-size: 12px; white-space: nowrap; }
  .cards { display: flex; flex-wrap: wrap; gap: 10px; margin-bottom: 12px; }
  .card { border: 1px solid #e5e7eb; border-radius: 8px; padding: 8px 12px; min-width: 150px; break-inside: avoid; }
  .card .t { color: #6b7280; font-size: 11px; }
  .card .v { font-size: 18px; font-weight: 600; font-variant-numeric: tabular-nums; }
  .card .s { color: #6b7280; font-size: 11px; }
  .block { margin: 0 0 16px; break-inside: avoid; }
  .block.tbl { break-inside: auto; }
  thead { display: table-header-group; }
  .block .t { color: #6b7280; font-size: 12px; margin-bottom: 4px; }
  .block svg { width: 100%; height: auto; display: block; }
  table { border-collapse: collapse; width: 100%; font-size: 12px; font-variant-numeric: tabular-nums; }
  th, td { border-bottom: 1px solid #e5e7eb; padding: 4px 8px; text-align: left; }
  th { background: #f9fafb; font-weight: 600; }
  tr { break-inside: avoid; }
  td.n, th.n { text-align: right; }
  .note { font-size: 12px; margin: 0 0 8px; }
`

function cardHtml(w: Widget): string {
  const color = STATUS_HEX[w.status ?? 'info']
  const value =
    w.type === 'gauge'
      ? `${gaugeSvg(w.percent, w.status)}`
      : `<div class="v" style="color:${color}">${esc(w.type === 'kpi' ? w.value : '')}</div>`
  return `<div class="card"><div class="t">${esc(w.title ?? '')}</div>${value}${w.sub ? `<div class="s">${esc(w.sub)}</div>` : ''}</div>`
}

function blockHtml(w: Widget): string {
  const title = w.title ? `<div class="t">${esc(w.title)}</div>` : ''
  switch (w.type) {
    case 'bar':
      return `<div class="block">${title}${barSvg(w.items, w.unit ?? '', PAGE_CHART_W)}</div>`
    case 'line':
      return `<div class="block">${title}${lineSvg(w.points, w.unit ?? '', PAGE_CHART_W)}</div>`
    case 'candles':
      return `<div class="block">${title}${candlesSvg(w.candles, w.overlays ?? [], PAGE_CHART_W)}</div>`
    case 'orderbook':
      return `<div class="block">${title}${orderbookSvg(w.bids, w.asks, PAGE_CHART_W)}</div>`
    case 'table': {
      const numeric = w.columns.map((_, c) => w.rows.length > 0 && w.rows.every(r => typeof r[c] === 'number' || r[c] == null))
      const head = w.columns.map((c, ci) => `<th${numeric[ci] ? ' class="n"' : ''}>${esc(String(c))}</th>`).join('')
      const body = w.rows
        .map(r => `<tr>${r.map(v => (typeof v === 'number' ? `<td class="n">${v}</td>` : `<td>${esc(String(v ?? ''))}</td>`)).join('')}</tr>`)
        .join('')
      return `<div class="block tbl">${title}<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`
    }
    case 'note':
      return `<p class="note" style="color:${STATUS_HEX[w.status ?? 'info']}">● ${esc(w.text)}</p>`
    default:
      return ''
  }
}

/** The whole dashboard as a standalone, light, A4-friendly page. Tables carry every row. */
export function dashboardHtml(title: string, widgets: Widget[], generatedAt: number): string {
  const when = new Date(generatedAt).toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
  const sections = groupWidgets(widgets)
    .map(g => {
      const cards = g.items.filter(w => w.type === 'kpi' || w.type === 'gauge')
      const rest = g.items.filter(w => w.type !== 'kpi' && w.type !== 'gauge')
      return (
        `<section>${g.name ? `<h2>${esc(g.name)}</h2>` : ''}` +
        (cards.length ? `<div class="cards">${cards.map(cardHtml).join('')}</div>` : '') +
        rest.map(blockHtml).join('') +
        `</section>`
      )
    })
    .join('')
  return (
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title>` +
    `<style>${CSS}</style></head><body>` +
    `<header><h1>${esc(title)}</h1><div class="meta">Exported ${esc(when)} · bi-dash</div></header>` +
    `${sections || '<p class="note">No data on this dashboard yet.</p>'}</body></html>\n`
  )
}
