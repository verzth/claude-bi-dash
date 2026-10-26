#!/usr/bin/env node
// stream-bridge: connects to a realtime source and prints dash/v1 JSON lines on stdout,
// one line per update (at most one per --throttle-ms). bi-dash runs it as a `stream` source.
//
//   node stream-bridge.mjs [--transform file.mjs] [--arg k=v ...] [--throttle-ms 1000] <source>
//
// <source> is one of:
//   --ws <url> [--header 'K: V' ...] [--send '<json>' ...]   WebSocket (Node's built-in client)
//   --grpc -- <grpcurl args...>                             gRPC server stream via grpcurl
//   --cmd -- <command args...>                              any command printing JSON (NDJSON or concatenated)
//   --stdin                                                 JSON messages on stdin
//
// A transform module may export (all optional):
//   init(ctx)            async; before connecting (e.g. fetch history over REST)
//   url(ctx)             the WebSocket URL, when --ws is not given
//   subscribe(ctx)       messages to send after the socket opens
//   onMessage(msg, ctx)  update ctx.state; return true (or nothing) to mark it changed
//   render(ctx)          the widgets to print now
// Without a transform, messages that already hold a `widgets` array pass through.
// ctx = { args, state, fetchJson(url), log(text) }. Nothing here prints secrets.

import { spawn } from 'node:child_process'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const argv = process.argv.slice(2)
const opts = { headers: {}, send: [], args: {}, throttleMs: 1000, rest: [] }
for (let i = 0; i < argv.length; i++) {
  const a = argv[i]
  if (a === '--') { opts.rest = argv.slice(i + 1); break }
  else if (a === '--ws') opts.ws = argv[++i]
  else if (a === '--grpc') opts.mode = 'grpc'
  else if (a === '--cmd') opts.mode = 'cmd'
  else if (a === '--stdin') opts.mode = 'stdin'
  else if (a === '--transform') opts.transform = argv[++i]
  else if (a === '--throttle-ms') {
    const ms = Number(argv[++i])
    opts.throttleMs = Number.isFinite(ms) ? Math.max(100, ms) : 1000 // 0 -> the 100 ms floor
  }
  else if (a === '--header') { const [k, ...v] = argv[++i].split(':'); opts.headers[k.trim()] = v.join(':').trim() }
  else if (a === '--send') opts.send.push(argv[++i])
  else if (a === '--arg') { const [k, ...v] = argv[++i].split('='); opts.args[k] = v.join('=') }
  else fail(`unknown argument: ${a}`)
}
if (opts.ws) opts.mode = 'ws'

function fail(msg) {
  emit([{ type: 'note', status: 'bad', text: `stream-bridge: ${msg}` }])
  process.exit(2)
}

// ---------- output ----------
process.stdout.on('error', () => process.exit(0)) // the pane went away
function emit(widgets) {
  process.stdout.write(`${JSON.stringify({ schema: 'dash/v1', live: true, generatedAt: Date.now(), widgets })}\n`)
}

const ctx = {
  args: opts.args,
  state: {},
  log: text => process.stderr.write(`${text}\n`),
  fetchJson: async url => {
    const res = await fetch(url, { signal: AbortSignal.timeout(15_000) })
    if (!res.ok) throw new Error(`HTTP ${res.status} ${url.split('?')[0]}`)
    return res.json()
  },
}

let transform = {}
let passthrough = []
let dirty = false
let status = null // a note shown above the widgets while disconnected

function render() {
  const widgets = transform.render ? transform.render(ctx) : passthrough
  return status ? [status, ...widgets] : widgets
}

function onMessage(msg) {
  if (transform.onMessage) {
    if (transform.onMessage(msg, ctx) !== false) dirty = true
  } else if (msg && Array.isArray(msg.widgets)) {
    passthrough = msg.widgets
    dirty = true
  }
}

setInterval(() => {
  if (!dirty) return
  dirty = false
  try { emit(render()) } catch (e) { emit([{ type: 'note', status: 'bad', text: `render failed: ${e.message}` }]) }
}, opts.throttleMs)

// ---------- reconnect ----------
let backoff = 1000
function retry(reason, connect) {
  const wait = backoff
  backoff = Math.min(backoff * 2, 30_000)
  status = { type: 'note', status: 'warn', text: `Disconnected (${reason}). Reconnecting in ${Math.round(wait / 1000)} s.` }
  dirty = true
  setTimeout(connect, wait)
}
function connected() {
  backoff = 1000
  if (status) { status = null; dirty = true }
}

// ---------- JSON object splitter (grpcurl prints pretty JSON, one object per message) ----------
function jsonSplitter(handle) {
  let buf = ''
  let depth = 0
  let inStr = false
  let esc = false
  let start = -1
  return chunk => {
    for (const ch of chunk) {
      buf += ch
      if (inStr) {
        if (esc) esc = false
        else if (ch === '\\') esc = true
        else if (ch === '"') inStr = false
        continue
      }
      if (ch === '"') inStr = true
      else if (ch === '{' || ch === '[') { if (depth++ === 0) start = buf.length - 1 }
      else if ((ch === '}' || ch === ']') && depth > 0 && --depth === 0) {
        const text = buf.slice(start)
        buf = ''
        try { handle(JSON.parse(text)) } catch { /* not JSON: skip */ }
      }
    }
    if (depth === 0 && buf.length > 1_000_000) buf = ''
  }
}

// ---------- sources ----------
function connectWs() {
  const url = opts.ws ?? transform.url?.(ctx)
  if (!url) fail('needs --ws <url> or transform.url()')
  let ws
  try {
    ws = Object.keys(opts.headers).length ? new WebSocket(url, { headers: opts.headers }) : new WebSocket(url)
  } catch (e) {
    return retry(e.message, connectWs)
  }
  let alive = Date.now()
  const watchdog = setInterval(() => {
    if (Date.now() - alive > 60_000) { ws.close(); } // silent for a minute: reconnect
  }, 10_000)
  ws.onopen = () => {
    connected()
    for (const m of [...opts.send, ...(transform.subscribe?.(ctx) ?? []).map(x => (typeof x === 'string' ? x : JSON.stringify(x)))]) ws.send(m)
  }
  ws.onmessage = ev => {
    alive = Date.now()
    const text = typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString()
    let msg
    try { msg = JSON.parse(text) } catch { msg = text }
    onMessage(msg)
  }
  ws.onerror = () => {} // onclose follows
  ws.onclose = ev => {
    clearInterval(watchdog)
    retry(`ws ${ev.code || 'closed'}`, connectWs)
  }
}

function connectProcess(cmd, args, label) {
  const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] })
  let err = ''
  let gotAny = false
  const feed = jsonSplitter(msg => { if (!gotAny) { gotAny = true; connected() } onMessage(msg) })
  child.stdout.setEncoding('utf8').on('data', feed)
  child.stderr.setEncoding('utf8').on('data', d => { err = (err + d).slice(-300) })
  child.on('error', e => retry(`${label}: ${e.message}`, () => connectProcess(cmd, args, label)))
  child.on('exit', code => {
    const why = err.trim().split('\n').pop() || `exited ${code}`
    retry(`${label}: ${why.slice(0, 120)}`, () => connectProcess(cmd, args, label))
  })
  for (const sig of ['SIGTERM', 'SIGINT']) process.once(sig, () => { child.kill(); process.exit(0) })
}

// ---------- main ----------
if (opts.transform) {
  try {
    transform = await import(pathToFileURL(resolve(opts.transform)).href)
  } catch (e) {
    fail(`could not load transform: ${e.message}`)
  }
}

status = { type: 'note', status: 'info', text: 'Connecting…' }
emit([status]) // render() waits for init: the transform's state is not ready yet
if (transform.init) {
  for (;;) {
    try { await transform.init(ctx); break } catch (e) {
      emit([{ type: 'note', status: 'warn', text: `init failed (${e.message}), retrying in 5 s` }])
      await new Promise(r => setTimeout(r, 5000))
    }
  }
  dirty = true
}

if (opts.mode === 'ws') connectWs()
else if (opts.mode === 'grpc') {
  if (!opts.rest.length) fail('grpcurl arguments required after --grpc --')
  connectProcess('grpcurl', ['-format', 'json', ...opts.rest], 'grpc')
} else if (opts.mode === 'cmd') {
  if (!opts.rest.length) fail('command required after --cmd --')
  connectProcess(opts.rest[0], opts.rest.slice(1), opts.rest[0])
} else if (opts.mode === 'stdin') {
  connected()
  process.stdin.setEncoding('utf8').on('data', jsonSplitter(onMessage)).on('end', () => setTimeout(() => process.exit(0), opts.throttleMs + 50))
} else if (transform.url) {
  opts.mode = 'ws'
  connectWs()
} else fail('choose a source: --ws, --grpc, --cmd or --stdin')
