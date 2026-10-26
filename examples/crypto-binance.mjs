// Transform for stream-bridge: Binance public market data (no API key).
// Price + 24h change, EMA trend, 1m candles with EMA 7/20/100, and a 10-level order book.
//
//   node bridges/stream-bridge.mjs --transform examples/crypto-binance.mjs \
//     --arg symbols=BTCUSDT,ETHUSDT,SOLUSDT --arg interval=1m --arg show=60
//
// Numbers come straight from the exchange; EMAs are computed here from candles of history
// (1000 candles, the REST maximum) plus the live kline stream, so even EMA100 has converged
// (the seed's weight is below 1e-8) and matches charting tools that use full history.

const REST = 'https://data-api.binance.vision/api/v3'
const WS = 'wss://stream.binance.com:9443/stream'
const EMAS = [
  [7, '#f59e0b'],
  [20, '#3b82f6'],
  [100, '#a855f7'],
]
const HISTORY = 1000

const symbols = ctx => (ctx.args.symbols ?? 'BTCUSDT,ETHUSDT,SOLUSDT').split(',').map(s => s.trim().toUpperCase()).filter(Boolean)
const interval = ctx => ctx.args.interval ?? '1m'

export async function init(ctx) {
  ctx.state.markets = {}
  for (const sym of symbols(ctx)) {
    const rows = await ctx.fetchJson(`${REST}/klines?symbol=${sym}&interval=${interval(ctx)}&limit=${HISTORY}`)
    ctx.state.markets[sym] = {
      candles: rows.map(r => ({ t: r[0], o: +r[1], h: +r[2], l: +r[3], c: +r[4] })),
      ticker: null,
      book: null,
    }
  }
}

export function url(ctx) {
  const streams = symbols(ctx).flatMap(s => {
    const x = s.toLowerCase()
    return [`${x}@kline_${interval(ctx)}`, `${x}@miniTicker`, `${x}@depth10@1000ms`]
  })
  return `${WS}?streams=${streams.join('/')}`
}

export function onMessage(msg, ctx) {
  const stream = msg?.stream
  const data = msg?.data
  if (!stream || !data) return false
  const sym = stream.split('@')[0].toUpperCase()
  const m = ctx.state.markets?.[sym]
  if (!m) return false
  if (data.e === 'kline') {
    const k = data.k
    const candle = { t: k.t, o: +k.o, h: +k.h, l: +k.l, c: +k.c }
    const last = m.candles[m.candles.length - 1]
    if (last && last.t === candle.t) m.candles[m.candles.length - 1] = candle
    else if (!last || candle.t > last.t) {
      m.candles.push(candle)
      if (m.candles.length > HISTORY + 100) m.candles.shift()
    }
  } else if (data.e === '24hrMiniTicker') {
    m.ticker = { last: +data.c, open: +data.o, high: +data.h, low: +data.l, quoteVol: +data.q }
  } else if (stream.includes('@depth')) {
    m.book = {
      bids: (data.bids ?? []).map(([p, q]) => [+p, +q]),
      asks: (data.asks ?? []).map(([p, q]) => [+p, +q]),
    }
  } else return false
  return true
}

/** EMA over closes, seeded with the SMA of the first `n`; null until then. */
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
const compact = v => (v >= 1e9 ? `${(v / 1e9).toFixed(2)}B` : v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `${(v / 1e3).toFixed(1)}K` : v.toFixed(0))
const hhmm = t => new Date(t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })

export function render(ctx) {
  const show = Math.max(20, Math.min(120, Number(ctx.args.show) || 60))
  const out = []
  for (const sym of symbols(ctx)) {
    const m = ctx.state.markets?.[sym]
    if (!m || !m.candles.length) continue
    const group = sym.replace(/USDT$/, '/USDT')
    const closes = m.candles.map(c => c.c)
    const last = m.ticker?.last ?? closes[closes.length - 1]
    const lines = EMAS.map(([n, color]) => ({ n, color, values: ema(closes, n) }))
    const now = lines.map(l => l.values[l.values.length - 1])

    if (m.ticker) {
      const chg = ((m.ticker.last - m.ticker.open) / m.ticker.open) * 100
      out.push({
        type: 'kpi', group, title: 'Price', value: `$${price(last)}`,
        status: chg >= 0 ? 'ok' : 'bad', alert: false, // market direction, not an alarm
        sub: `24h ${chg >= 0 ? '+' : ''}${chg.toFixed(2)}% · vol $${compact(m.ticker.quoteVol)}`,
      })
    } else {
      out.push({ type: 'kpi', group, title: 'Price', value: `$${price(last)}`, status: 'info', sub: 'waiting for ticker…' })
    }

    const [e7, e20, e100] = now
    if (e7 != null && e20 != null && e100 != null) {
      const up = e7 > e20 && e20 > e100
      const down = e7 < e20 && e20 < e100
      out.push({
        type: 'kpi', group, title: 'EMA trend',
        value: up ? 'Up' : down ? 'Down' : 'Mixed',
        status: up ? 'ok' : down ? 'bad' : 'warn', alert: false,
        sub: `price ${last >= e100 ? 'above' : 'below'} EMA100`,
      })
    }

    const from = Math.max(0, m.candles.length - show)
    out.push({
      type: 'candles', group, title: `${interval(ctx)} · EMA 7/20/100`,
      candles: m.candles.slice(from).map(c => ({ label: hhmm(c.t), o: c.o, h: c.h, l: c.l, c: c.c })),
      overlays: lines.map(l => ({ name: `EMA${l.n}`, color: l.color, values: l.values.slice(from) })),
    })

    if (m.book) {
      out.push({ type: 'orderbook', group, title: 'Order book (10 levels)', bids: m.book.bids, asks: m.book.asks })
    }
  }
  return out
}
