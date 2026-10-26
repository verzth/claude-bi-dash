#!/usr/bin/env node
// Price history demo for bi-dash: a polled `process` source (prints dash/v1 once, then exits).
// Daily candles with EMA 7/20/100 and period changes, from Binance public market data (no API key).
//
//   node examples/crypto-history.mjs --symbols BTCUSDT,ETHUSDT,SOLUSDT --interval 1d --show 90
//
// `--sample` adds a note saying the data is a fixed snapshot; demo/price-history.json is made with:
//   node examples/crypto-history.mjs --sample > demo/price-history.json
//
// Unlike examples/crypto-binance.mjs (a live stream), this runs only when the dashboard refreshes.

const REST = 'https://data-api.binance.vision/api/v3'
const EMAS = [
  [7, '#f59e0b'],
  [20, '#3b82f6'],
  [100, '#a855f7'],
]
const HISTORY = 500 // enough candles for EMA100 to converge before the visible window

function args(argv) {
  const out = { symbols: 'BTCUSDT,ETHUSDT,SOLUSDT', interval: '1d', show: '90', sample: false }
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--sample') out.sample = true
    const m = /^--(symbols|interval|show)$/.exec(argv[i])
    if (m && argv[i + 1] !== undefined) out[m[1]] = argv[++i]
  }
  return out
}

function ema(closes, n) {
  const out = new Array(closes.length).fill(null)
  if (closes.length < n) return out
  const k = 2 / (n + 1)
  let prev = closes.slice(0, n).reduce((a, b) => a + b, 0) / n
  out[n - 1] = prev
  for (let i = n; i < closes.length; i++) {
    prev = closes[i] * k + prev * (1 - k)
    out[i] = prev
  }
  return out
}

const decimals = p => (p >= 1000 ? 2 : p >= 1 ? 3 : 5)
const price = p => p.toLocaleString('en-US', { minimumFractionDigits: decimals(p), maximumFractionDigits: decimals(p) })
const pct = (a, b) => ((a - b) / b) * 100
const signed = v => `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`
const day = t => new Date(t).toLocaleDateString('en-GB', { day: '2-digit', month: 'short' })

async function klines(symbol, interval) {
  const res = await fetch(`${REST}/klines?symbol=${symbol}&interval=${interval}&limit=${HISTORY}`, {
    signal: AbortSignal.timeout(15_000),
  })
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${symbol}`)
  return (await res.json()).map(r => ({ t: r[0], o: +r[1], h: +r[2], l: +r[3], c: +r[4] }))
}

/** The last 30 candles, newest first: what the CSV / XLSX export buttons save. */
function recentTable(group, candles, count = 30) {
  const rows = []
  for (let i = candles.length - 1; i >= Math.max(1, candles.length - count); i--) {
    const c = candles[i]
    const prev = candles[i - 1].c
    const round = v => Number(v.toFixed(decimals(v)))
    rows.push([day(c.t), round(c.o), round(c.h), round(c.l), round(c.c), Number(pct(c.c, prev).toFixed(2))])
  }
  return {
    type: 'table', group, title: `Last ${rows.length} candles`,
    columns: ['Date', 'Open', 'High', 'Low', 'Close', 'Change %'], rows,
  }
}

async function main() {
  const a = args(process.argv.slice(2))
  const show = Math.max(20, Math.min(180, Number(a.show) || 90))
  const symbols = a.symbols.split(',').map(s => s.trim().toUpperCase()).filter(Boolean)
  const widgets = []
  if (a.sample) {
    const when = new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
    widgets.push({
      type: 'note', status: 'info',
      text: `Sample data: a fixed snapshot of Binance public market data taken ${when}. It never updates.`,
    })
  }

  for (const sym of symbols) {
    const group = sym.replace(/USDT$/, '/USDT')
    let candles
    try {
      candles = await klines(sym, a.interval)
    } catch (err) {
      widgets.push({ type: 'note', group, status: 'bad', text: `Could not load ${sym}: ${err.message}` })
      continue
    }
    if (candles.length < 2) continue
    const closes = candles.map(c => c.c)
    const last = closes[closes.length - 1]
    const at = back => closes[Math.max(0, closes.length - 1 - back)]
    const lines = EMAS.map(([n, color]) => ({ n, color, values: ema(closes, n) }))
    const [e7, e20, e100] = lines.map(l => l.values[l.values.length - 1])
    const from = Math.max(0, candles.length - show)
    const visible = candles.slice(from)

    widgets.push({
      type: 'kpi', group, title: 'Last close', value: `$${price(last)}`,
      status: last >= at(1) ? 'ok' : 'bad', alert: false,
      sub: `1 candle ${signed(pct(last, at(1)))} · 30 candles ${signed(pct(last, at(30)))}`,
    })
    if (e7 != null && e20 != null && e100 != null) {
      const up = e7 > e20 && e20 > e100
      const down = e7 < e20 && e20 < e100
      widgets.push({
        type: 'kpi', group, title: 'EMA trend', value: up ? 'Up' : down ? 'Down' : 'Mixed',
        status: up ? 'ok' : down ? 'bad' : 'warn', alert: false,
        sub: `price ${last >= e100 ? 'above' : 'below'} EMA100`,
      })
    }
    const highs = visible.map(c => c.h)
    const lows = visible.map(c => c.l)
    widgets.push({
      type: 'kpi', group, title: `Range (${visible.length} candles)`,
      value: `$${price(Math.min(...lows))} – $${price(Math.max(...highs))}`, status: 'info',
    })
    widgets.push({
      type: 'candles', group, title: `${a.interval} · last ${visible.length} · EMA 7/20/100`,
      candles: visible.map(c => ({ label: day(c.t), o: c.o, h: c.h, l: c.l, c: c.c })),
      overlays: lines.map(l => ({ name: `EMA${l.n}`, color: l.color, values: l.values.slice(from) })),
    })
    widgets.push(recentTable(group, candles))
  }

  process.stdout.write(`${JSON.stringify({ schema: 'dash/v1', generatedAt: Date.now(), widgets })}\n`)
}

main().catch(err => {
  // Still valid dash/v1, so the pane shows the reason instead of "Source failed".
  process.stdout.write(`${JSON.stringify({ schema: 'dash/v1', widgets: [{ type: 'note', status: 'bad', text: `crypto-history: ${err.message}` }] })}\n`)
})
