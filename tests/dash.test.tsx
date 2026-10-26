import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

const PANE = {
  plugin: 'bi-dash',
  component: 'Pane',
  requestId: 'bi-dash',
  props: {
    title: 'Dashboard',
    isFocused: false,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

const BAND = {
  plugin: 'bi-dash',
  component: 'AbovePrompt',
  props: { hasSurvey: false, isWorking: false, maxRows: 4, bodyColumns: 80, scroll: { offset: 0, bodyRows: 4 }, view: {} },
} as const

const CONFIG = {
  dashboards: [
    {
      id: 'demo',
      title: 'Demo',
      refreshSec: 300,
      sources: [
        { kind: 'process', argv: ['{HOME}/bin/demo', '--dash'] },
        { kind: 'mcp', server: 'usage', tool: 'get_usage', adapter: 'claude-usage' },
        { kind: 'http', url: 'https://example.test/broken.json' },
      ],
    },
    { id: 'second', title: 'Second', sources: [{ kind: 'file', path: '/tmp/x.json' }] },
  ],
}

const PAYLOAD = {
  schema: 'dash/v1',
  widgets: [
    { type: 'kpi', group: 'Costs', title: 'Spend today', value: '$0.42', status: 'ok' },
    { type: 'gauge', group: 'Quota', title: 'Quota 5 h', percent: 93, status: 'bad' },
    { type: 'line', group: 'Costs', title: 'Per day', unit: '$', points: [{ label: '01', value: 1 }, { label: '02', value: 3 }] },
    { type: 'bar', group: 'Costs', title: 'Per model', unit: '$', items: [{ label: 'model-a', value: 0.4 }] },
  ],
}

const USAGE = {
  plan: {
    status: 'ok',
    plan: 'Max',
    windows: [{ label: '5-hour limit', percentUsed: 36, resetsIn: '3h' }],
    extraUsage: { enabled: false },
  },
}

function engine(on: On, cfg: unknown = CONFIG) {
  const clock = mock.clock(on, { now: 1_000_000 })
  mock.store(on)
  mock.env(on, { HOME: '/home/u' })
  const calls = { argv: [] as readonly string[], runs: 0, reads: 0, config: cfg, placed: true }
  on('fs.exists', () => ({ value: true }))
  on('fs.read', () => {
    calls.reads += 1
    return { value: JSON.stringify(calls.config) }
  })
  on('process.run', (_, e) => {
    calls.argv = e.argv
    calls.runs += 1
    return {
      value: { exitCode: 0, stdout: JSON.stringify(PAYLOAD), stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
    }
  })
  on('mcp.call', () => ({ value: { content: [{ type: 'text', text: JSON.stringify(USAGE) }], isError: false } }))
  on('http.fetch', () => ({ value: { status: 500, ok: false, headers: {}, text: '' } }))
  on('command.register', () => ({ value: { command: 'dash' } }))
  on('ui.open', () => ({ value: calls.placed ? { isPlaced: true } : { isPlaced: false, reason: 'waiting for a surface' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  return Object.assign(calls, { clock })
}

test('opens on the list of dashboards, navigates in and back', async ($, on) => {
  const calls = engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  expect(calls.runs, 'the home view loads nothing').toBe(0)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Button', key: 'open-demo' }), 'Demo listed').toBeTruthy()
  expect(await ui.find({ type: 'Button', key: 'open-second' }), 'Second listed').toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /never loaded/ })).toBeTruthy()

  await ui.press({ key: 'go-demo' })
  expect(calls.argv[0]).toBe('/home/u/bin/demo')
  expect((await ui.find({ type: 'Text', text: /\$0\.42/ }))?.text).toBe('$0.42')
  expect((await ui.find({ type: 'Text', text: /Claude 5-hour limit/ }))?.text).toBe('Claude 5-hour limit')
  expect((await ui.findAll({ type: 'Svg' })).length).toBe(4) // 2 gauges, 1 line, 1 bar
  expect(await ui.find({ type: 'Text', text: /Source failed: .*HTTP 500/ }), 'http note').toBeTruthy()

  await ui.press({ key: 'back' })
  expect(await ui.find({ type: 'Button', key: 'go-second' }), 'back on the list').toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /updated/ }), 'Demo shows its last refresh').toBeTruthy()
  // Red: the quota gauge and the failed HTTP source.
  expect(await ui.find({ type: 'Text', text: /● 2 red/ }), 'Demo shows its red count').toBeTruthy()
  expect(calls.runs, 'going back reloads nothing').toBe(1)
  await ui.unmount()

  // The terminal has no Svg: the gauge falls back to a text bar.
  const term = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await term.press({ key: 'go-demo' })
  expect(await term.find({ type: 'Text', text: /93%/ }), 'terminal gauge').toBeTruthy()
  expect((await term.findAll({ type: 'Svg' })).length).toBe(0)
  await term.unmount()
})

test('reloads on open, follows the chosen interval, and both can be turned off', async ($, on) => {
  const calls = engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })

  await ui.press({ key: 'go-demo' })
  expect(calls.runs).toBe(1)
  await ui.press({ key: 'back' })
  await ui.press({ key: 'go-demo' })
  expect(calls.runs, 'reload on open is on by default').toBe(2)

  await ui.press({ key: 'on-open' })
  expect((await ui.find({ type: 'Button', key: 'on-open' }))?.props.label).toBe('Reload on open: OFF')
  await ui.press({ key: 'back' })
  await ui.press({ key: 'go-demo' })
  expect(calls.runs, 'off: a fresh dashboard is not reloaded on open').toBe(2)

  await ui.select({ key: 'interval', value: '30' })
  expect(await ui.find({ type: 'Text', text: /auto every 30 s/ })).toBeTruthy()
  await calls.clock.advance(45_000)
  await calls.clock.settle()
  expect(calls.runs, 'auto-reload after 30 s').toBe(3)

  await ui.select({ key: 'interval', value: '0' })
  await calls.clock.advance(600_000)
  await calls.clock.settle()
  expect(calls.runs, 'auto-reload off').toBe(3)
  expect(await ui.find({ type: 'Text', text: /auto-reload off/ })).toBeTruthy()
  await ui.unmount()
})

test('the band keeps its button in one row with another mod, lines below', async ($, on) => {
  engine(on)
  // Stands for the engine and another mod drawing beneath bi-dash.
  on('ui.render', ($, e) => {
    const { Button } = $.ui.resolve(e)
    return <Button key="other" label="Other mod · 4" onPress={() => undefined} />
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  const row = await band.find({ type: 'Box', key: 'mods-band-buttons' })
  expect(row?.props.flexDirection).toBe('row')
  const labels = ((row as unknown as { children?: { props?: { label?: string } }[] })?.children ?? []).map(c => c.props?.label)
  expect(labels).toEqual(['Other mod · 4', 'Dashboard'])
  await band.unmount()
})

test('a missing config is written empty and the list says so', async ($, on) => {
  mock.clock(on)
  mock.store(on, { open: false })
  mock.env(on, { HOME: '/home/u' })
  let written = ''
  on('fs.exists', () => ({ value: false }))
  on('fs.write', (_, e) => {
    written = e.text
    return { value: undefined }
  })
  on('command.register', () => ({ value: { command: 'dash' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  expect(JSON.parse(written).dashboards).toEqual([]) // nothing runs or connects until asked

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: 'No dashboards yet.' })).toBeTruthy()
  expect(await ui.find({ type: 'Button', key: 'reload-all' })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /must be a list|is empty|dashboards\.json:/ }), 'an empty list is not an error').toBeFalsy()
  await ui.unmount()
})

const LIVE_CONFIG = {
  dashboards: [
    { id: 'crypto', title: 'Crypto', sources: [{ kind: 'stream', argv: ['node', '{PLUGIN}/bridges/stream-bridge.mjs'] }] },
  ],
}

const LIVE_LINE = {
  schema: 'dash/v1',
  live: true,
  widgets: [
    { type: 'kpi', group: 'BTC/USDT', title: 'Price', value: '$80,000.00', status: 'bad', alert: false },
    {
      type: 'candles', group: 'BTC/USDT', title: '1m · EMA 7/20/100',
      candles: [
        { label: '10:00', o: 1, h: 3, l: 0.5, c: 2 },
        { label: '10:01', o: 2, h: 2.5, l: 1, c: 1.5 },
      ],
      overlays: [{ name: 'EMA7', values: [null, 1.8] }],
    },
    { type: 'orderbook', group: 'BTC/USDT', title: 'Orderbook', bids: [[79999, 1.2]], asks: [[80001, 0.8]] },
  ],
}

test('a stream source draws live, is not an alarm when alert is false, and stops on leaving', async ($, on) => {
  const calls = engine(on, LIVE_CONFIG)
  let spawned: readonly string[] = []
  let ended = false
  let release = () => {}
  on('process.spawn', async function* (_$, e) {
    spawned = e.argv
    try {
      for (;;) {
        yield { stream: 'stdout' as const, text: `${JSON.stringify(LIVE_LINE)}\n` }
        await new Promise<void>(resolve => (release = resolve)) // the next update, when the test says so
      }
    } finally {
      ended = true
    }
    return { value: { code: 0, signal: null } }
  })
  on('ui.render', { component: 'AbovePrompt' }, ($, e) => {
    const { Box } = $.ui.resolve(e)
    return <Box key="engine-band" /> // nothing else in the band
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /realtime/ }), 'listed as realtime').toBeTruthy()

  await ui.press({ key: 'go-crypto' })
  await calls.clock.settle()
  expect(spawned[1], '{PLUGIN} is the plugin folder').toMatch(/\/bridges\/stream-bridge\.mjs$/)
  expect(spawned[1]?.startsWith('{PLUGIN}')).toBe(false)
  expect((await ui.find({ type: 'Text', text: /\$80,000\.00/ }))?.text).toBe('$80,000.00')
  expect((await ui.findAll({ type: 'Svg' })).length, 'candles + orderbook').toBe(2)
  for (const svg of await ui.findAll({ type: 'Svg' })) {
    expect(svg.props.isInteractive, 'drawn as an image, which fills the pane width').toBeFalsy()
  }
  expect(await ui.find({ type: 'Text', text: /● live/ }), 'live badge').toBeTruthy()
  expect(await ui.find({ type: 'Button', key: 'refresh' }), 'no Refresh for a stream-only dashboard').toBeFalsy()
  expect(calls.runs, 'nothing polled').toBe(0)

  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect(await band.find({ type: 'Text', text: /red/ }), 'alert: false is not counted').toBeFalsy()
  await band.unmount()

  await ui.press({ key: 'back' })
  release()
  await calls.clock.settle()
  expect(ended, 'the stream stops when its dashboard is left').toBe(true)
  await ui.unmount()
})

test('Reload on the home page reads the config again and polls every dashboard', async ($, on) => {
  const calls = engine(on, { dashboards: [CONFIG.dashboards[0]] })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Button', key: 'open-second' })).toBeFalsy()

  calls.config = CONFIG // the person added a dashboard to the file
  const readsBefore = calls.reads
  await ui.press({ key: 'reload-all' })
  expect(calls.reads).toBeGreaterThan(readsBefore)
  expect(await ui.find({ type: 'Button', key: 'open-second' }), 'new dashboard listed').toBeTruthy()
  expect(calls.runs, 'polled').toBe(1)
  expect(await ui.find({ type: 'Text', text: /updated/ }), 'Demo refreshed').toBeTruthy()
  await ui.unmount()
})

test('a stream starts when the pane is drawn later than it was opened', async ($, on) => {
  const calls = engine(on, LIVE_CONFIG)
  calls.placed = false // Desktop: the automatic open is placed after ui.open answers
  let spawned = 0
  on('process.spawn', async function* () {
    spawned += 1
    yield { stream: 'stdout' as const, text: `${JSON.stringify(LIVE_LINE)}\n` }
    await new Promise<void>(() => undefined) // stays connected
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  expect(spawned, 'nothing runs before the pane is drawn').toBe(0)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'go-crypto' })
  await calls.clock.advance(10)
  await calls.clock.settle()
  expect(spawned).toBe(1)
  expect((await ui.find({ type: 'Text', text: /\$80,000\.00/ }))?.text).toBe('$80,000.00')
  await ui.unmount()
})

test('an empty list offers the bundled demos, and Add puts one in the config', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  mock.store(on)
  mock.env(on, { HOME: '/home/u' })
  const demoCatalog = {
    dashboards: [
      { id: 'demo-price-history', title: 'Demo · Price history (sample data)', refreshOnOpen: false,
        sources: [{ kind: 'file', path: '{PLUGIN}/demo/price-history.json' }] },
      { id: 'demo-price-live', title: 'Demo · Live prices (BTC/ETH/SOL)',
        sources: [{ kind: 'stream', argv: ['node', '{PLUGIN}/bridges/stream-bridge.mjs'] }] },
    ],
  }
  const snapshot = { schema: 'dash/v1', widgets: [{ type: 'kpi', group: 'BTC/USDT', title: 'Last close', value: '$79,878.05' }] }
  let userConfig = JSON.stringify({ dashboards: [] })
  let configWrites = 0
  on('fs.exists', () => ({ value: true }))
  on('fs.read', (_, e) => {
    if (e.path.endsWith('/demo/dashboards.json')) return { value: JSON.stringify(demoCatalog) }
    if (e.path.endsWith('/demo/price-history.json')) return { value: JSON.stringify(snapshot) }
    return { value: userConfig }
  })
  on('fs.write', (_, e) => {
    configWrites += 1
    userConfig = e.text
    return { value: undefined }
  })
  on('command.register', () => ({ value: { command: 'dash' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: 'No dashboards yet.' })).toBeTruthy()
  expect(await ui.find({ type: 'Button', key: 'add-demo-price-live' }), 'both demos offered').toBeTruthy()

  await ui.press({ key: 'add-demo-price-history' })
  expect(configWrites).toBe(1)
  expect(JSON.parse(userConfig).dashboards.map((d: { id: string }) => d.id)).toEqual(['demo-price-history'])
  expect(await ui.find({ type: 'Button', key: 'open-demo-price-history' }), 'listed after Add').toBeTruthy()
  expect(await ui.find({ type: 'Text', text: 'No dashboards yet.' })).toBeFalsy()

  await ui.press({ key: 'go-demo-price-history' })
  expect((await ui.find({ type: 'Text', text: /\$79,878\.05/ }))?.text, 'drawn from the bundled snapshot').toBe('$79,878.05')
  await ui.unmount()
})

test('tables export to CSV and XLSX, the whole dashboard to PDF, all into ~/Downloads/bi-dash', async ($, on) => {
  mock.clock(on, { now: Date.UTC(2026, 9, 26, 2, 30) })
  mock.store(on)
  mock.env(on, { HOME: '/home/u' })
  const cfg = { dashboards: [{ id: 'sales', title: 'Sales', refreshOnOpen: false, sources: [{ kind: 'file', path: '/data/sales.json' }] }] }
  const rows = Array.from({ length: 25 }, (_, i) => [`=item ${i}`, i, 'a "quoted", text'])
  const payload = {
    schema: 'dash/v1',
    widgets: [
      { type: 'kpi', title: 'Orders', value: '25' },
      { type: 'table', title: 'Top items', columns: ['Item', 'Qty', 'Note'], rows },
    ],
  }
  const writes: { path: string; text: string }[] = []
  const requests: Record<string, unknown>[] = []
  const toasts: string[] = []
  on('fs.exists', () => ({ value: true }))
  on('fs.read', (_, e) => ({ value: JSON.stringify(e.path === '/data/sales.json' ? payload : e.path.endsWith('dashboards.json') && e.path.includes('/demo/') ? { dashboards: [] } : cfg) }))
  on('fs.write', (_, e) => {
    writes.push({ path: e.path, text: e.text })
    return { value: undefined }
  })
  on('process.run', (_, e) => {
    expect(e.argv[0]).toBe('node')
    expect(e.argv[1]?.endsWith('/bridges/export.mjs')).toBe(true)
    const req = JSON.parse(e.init?.stdin ?? '{}') as Record<string, unknown>
    requests.push(req)
    const out = req.format === 'reveal' ? req.path : req.out
    return { value: { exitCode: 0, stdout: `${JSON.stringify({ ok: true, kind: req.format, path: out })}\n`, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('ui.toast', (_, e) => {
    toasts.push(e.text)
    return { value: undefined }
  })
  on('command.register', () => ({ value: { command: 'dash' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'go-sales' })
  expect(await ui.find({ type: 'Text', text: /\+5 more rows/ }), 'the pane shows 20 rows and says the export has all').toBeTruthy()

  await ui.press({ key: 'csv-0' })
  const csv = writes.find(w => w.path.endsWith('.csv'))
  expect(csv?.path).toMatch(/^\/home\/u\/Downloads\/bi-dash\/sales-top-items-\d{8}-\d{4}\.csv$/)
  const lines = (csv?.text ?? '').replace(/^﻿/, '').trim().split('\r\n')
  expect(lines.length, 'header + every row').toBe(26)
  expect(lines[1], 'a formula-looking cell is defused, quotes doubled').toBe(`'=item 0,0,"a ""quoted"", text"`)
  expect(await ui.find({ type: 'Text', text: /^Saved ~\/Downloads\/bi-dash\/sales-top-items-/ }), 'saved path shown').toBeTruthy()

  await ui.press({ key: 'xlsx-0' })
  expect(requests[0]).toMatchObject({ format: 'xlsx', sheet: 'Top items', columns: ['Item', 'Qty', 'Note'] })
  expect((requests[0]?.rows as unknown[]).length).toBe(25)

  await ui.press({ key: 'export-pdf' })
  expect(requests[1]?.format).toBe('pdf')
  expect(String(requests[1]?.out)).toMatch(/^\/home\/u\/Downloads\/bi-dash\/sales-\d{8}-\d{4}\.pdf$/)
  const html = String(requests[1]?.html)
  expect(html).toContain('<h1>Sales</h1>')
  expect((html.match(/<tr>/g) ?? []).length, 'the page has every table row').toBe(26)

  await ui.press({ key: 'export-reveal' })
  expect(requests[2]).toMatchObject({ format: 'reveal', path: requests[1]?.out })
  expect(toasts.filter(t => t.startsWith('Saved ')).length).toBe(3)
  await ui.unmount()
})

test('a failed export says why on the pane', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  mock.store(on)
  mock.env(on, { HOME: '/home/u' })
  const cfg = { dashboards: [{ id: 'x', title: 'X', refreshOnOpen: false, sources: [{ kind: 'file', path: '/data/x.json' }] }] }
  on('fs.exists', () => ({ value: true }))
  on('fs.read', (_, e) => ({ value: JSON.stringify(e.path === '/data/x.json' ? { widgets: [{ type: 'kpi', title: 'A', value: '1' }] } : e.path.includes('/demo/') ? { dashboards: [] } : cfg) }))
  on('process.run', () => ({ value: { exitCode: 1, stdout: '{"ok":false,"error":"disk full"}\n', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('command.register', () => ({ value: { command: 'dash' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'go-x' })
  expect(await ui.find({ type: 'Button', key: 'csv-0' }), 'no table, no table buttons').toBeFalsy()
  await ui.press({ key: 'export-pdf' })
  expect(await ui.find({ type: 'Text', text: 'Export failed: disk full' })).toBeTruthy()
  expect(await ui.find({ type: 'Button', key: 'export-reveal' })).toBeFalsy()
  await ui.unmount()
})
