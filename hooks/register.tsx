import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Dashboard, ExportState, LivePart, Prefs, Snapshot, Source, Status, TableWidget, Widget } from '../types'
import { barSvg, candlesSvg, fmt, gaugeSvg, lineSvg, orderbookSvg, px as price, sparkline, textBar } from './charts'
import { band, syncBandBar } from './band'
import { dashboardHtml, fileStamp, groupWidgets, slug, tableCsv } from './report'
import { addDemo, CONFIG_PATH, expand, label, loadConfig, loadDashboard, loadDemos, parseDash } from './sources'

const PANE = 'bi-dash'
const TICK_MS = 15_000 // how often the timer checks; the shortest interval offered is 30 s
const LIVE_FRESH_MS = 10_000 // a stream line newer than this counts as live
const HOME = '' // `active` empty = the list of dashboards
const EXPORT_DIR = '{HOME}/Downloads/bi-dash'
const TABLE_ROWS_SHOWN = 20
const INTERVALS: [number, string][] = [
  [0, 'Off'],
  [30, '30 s'],
  [60, '1 min'],
  [300, '5 min'],
  [900, '15 min'],
  [3600, '1 h'],
]

const config = atom({ plugin: 'bi-dash', key: 'config' } as const, null)
const configError = atom({ plugin: 'bi-dash', key: 'configError' } as const, null)
const active = atom({ plugin: 'bi-dash', key: 'active' } as const, HOME)
const snapshots = atom({ plugin: 'bi-dash', key: 'snapshots' } as const, {})
const busy = atom({ plugin: 'bi-dash', key: 'busy' } as const, [])
const prefs = atom({ plugin: 'bi-dash', key: 'prefs' } as const, {})
const live = atom({ plugin: 'bi-dash', key: 'live' } as const, {})
const exportStates = atom({ plugin: 'bi-dash', key: 'exports' } as const, {})

const STATUS_COLOR: Record<Status, string> = { ok: 'success', warn: 'warning', bad: 'error', info: 'text' }

const isAlarm = (w: Widget) => w.status === 'bad' && w.alert !== false
const clockText = (ms: number) => new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
const hasPoll = (dash: Dashboard) => dash.sources.some(s => s.kind !== 'stream')
const hasStream = (dash: Dashboard) => dash.sources.some(s => s.kind === 'stream')

/** The person's pick first, then the config's default, then the built-in default. */
function settings(dash: Dashboard, all: Record<string, Prefs>) {
  const own = all[dash.id] ?? {}
  return {
    refreshSec: Math.max(0, own.refreshSec ?? dash.refreshSec ?? 300),
    refreshOnOpen: own.refreshOnOpen ?? dash.refreshOnOpen ?? true,
  }
}

function intervalText(sec: number): string {
  if (sec <= 0) return 'auto-reload off'
  const known = INTERVALS.find(([s]) => s === sec)
  const text = known ? known[1] : sec < 60 ? `${sec} s` : `${Math.round(sec / 60)} min`
  return `auto every ${text}`
}

/** Polled parts and stream lines, in the order the sources are listed. */
function composeWidgets(dash: Dashboard, snap: Snapshot | undefined, liveParts: Record<string, LivePart> | undefined) {
  const parts = snap?.parts
  const out: Widget[] = parts ? [] : [...(snap?.widgets ?? [])] // a snapshot saved before parts existed
  dash.sources.forEach((src, i) => {
    if (src.kind === 'stream') {
      out.push(...(liveParts?.[String(i)]?.widgets ?? [{ type: 'note', status: 'info', text: 'Connecting stream…' }]))
    } else if (parts) {
      out.push(...(parts[i] ?? []))
    }
  })
  return out
}

async function setPref($: EngineInterface, id: string, patch: Prefs) {
  const all = await update($, prefs, map => ({ ...map, [id]: { ...map[id], ...patch } }))
  await $.store.set('prefs', all)
}

// The demos shipped in the plugin folder, offered on an empty dashboard list.
let demos: Dashboard[] = []

/** The empty list's "Add … demo" buttons: append the demo to the config, then show it in the list. */
async function addDemoDashboard($: EngineInterface, id: string) {
  const error = await addDemo($, id)
  if (error) {
    await update($, configError, () => error)
    return
  }
  await reloadConfig($)
  const dash = (await read($, config))?.dashboards.find(d => d.id === id)
  if (dash && hasPoll(dash)) await refresh($, id)
}

async function reloadConfig($: EngineInterface) {
  demos = await loadDemos($)
  const { config: cfg, error } = await loadConfig($)
  await update($, config, () => cfg)
  await update($, configError, () => error)
  const current = await read($, active)
  if (current !== HOME && !cfg?.dashboards.some(d => d.id === current)) {
    await update($, active, () => HOME)
  }
  await syncStreams($)
}

async function refresh($: EngineInterface, id: string) {
  const cfg = await read($, config)
  const dash = cfg?.dashboards.find(d => d.id === id)
  if (!dash || (await read($, busy)).includes(id)) return
  await update($, busy, list => [...list, id])
  try {
    const { parts, widgets, errors } = await loadDashboard($, dash)
    const snap: Snapshot = { parts, widgets, errors, fetchedAt: await $.clock.now() }
    const all = await update($, snapshots, map => ({ ...map, [id]: snap }))
    await $.store.set('snapshots', all)
  } finally {
    await update($, busy, list => list.filter(x => x !== id))
  }
}

/** The home page's Reload: read the config again, then poll every dashboard once. */
async function reloadAll($: EngineInterface) {
  await reloadConfig($)
  for (const dash of (await read($, config))?.dashboards ?? []) {
    if (hasPoll(dash)) await refresh($, dash.id)
  }
}

async function refreshIfStale($: EngineInterface) {
  const id = await read($, active)
  if (id === HOME) return
  const dash = (await read($, config))?.dashboards.find(d => d.id === id)
  if (!dash || !hasPoll(dash)) return
  const snap = (await read($, snapshots))[id]
  if (!snap) return refresh($, id) // never loaded: load once even with auto-reload off
  const { refreshSec } = settings(dash, await read($, prefs))
  if (refreshSec <= 0) return
  const age = (await $.clock.now()) - snap.fetchedAt
  if (age >= refreshSec * 1000) await refresh($, id)
}

/** Opening a dashboard: reload it when its setting says so, else only when stale. */
async function showActive($: EngineInterface) {
  await syncStreams($)
  const id = await read($, active)
  const dash = (await read($, config))?.dashboards.find(d => d.id === id)
  if (!dash || !hasPoll(dash)) return
  if (settings(dash, await read($, prefs)).refreshOnOpen) await refresh($, id)
  else await refreshIfStale($)
}

async function navigate($: EngineInterface, id: string) {
  await update($, active, () => id)
  await showActive($)
}

// ---------- export: PDF of the whole dashboard, CSV / XLSX per table ----------

type ExportKind = 'pdf' | 'csv' | 'xlsx'

async function setExport($: EngineInterface, dashId: string, state: ExportState) {
  await update($, exportStates, map => ({ ...map, [dashId]: state }))
}

/** Runs bridges/export.mjs, which answers with one JSON line. */
async function runExportBridge($: EngineInterface, request: Record<string, unknown>) {
  const run = await $.process.run(['node', `${$.plugin.root}/bridges/export.mjs`], {
    stdin: JSON.stringify(request),
    timeoutMs: 90_000,
  })
  const line = run.stdout.trim().split('\n').pop() ?? ''
  let res: { ok?: boolean; path?: string; note?: string; error?: string }
  try {
    res = JSON.parse(line)
  } catch {
    const why = run.stderr.trim().split('\n').pop() || `exit code ${run.exitCode}`
    throw new Error(`export script failed (${why.slice(0, 160)})`)
  }
  if (!res.ok || !res.path) throw new Error(res.error ?? 'export script gave no file')
  return { path: res.path, note: res.note }
}

/** Saves to ~/Downloads/bi-dash/, then says where on the pane and in a toast. */
async function exportDashboard($: EngineInterface, dash: Dashboard, kind: ExportKind, table?: { w: TableWidget; n: number }) {
  if ((await read($, exportStates))[dash.id]?.state === 'busy') return
  await setExport($, dash.id, { state: 'busy', text: `Exporting ${kind.toUpperCase()}…` })
  try {
    const dir = await expand($, EXPORT_DIR)
    const now = await $.clock.now()
    const what = table ? `-${slug(table.w.title ?? `table-${table.n + 1}`)}` : ''
    const base = `${dir}/${slug(dash.id)}${what}-${fileStamp(now)}`
    let saved: { path: string; note?: string }
    if (kind === 'csv' && table) {
      saved = { path: `${base}.csv` }
      await $.fs.write(saved.path, tableCsv(table.w))
    } else if (kind === 'xlsx' && table) {
      saved = await runExportBridge($, {
        format: 'xlsx',
        out: `${base}.xlsx`,
        sheet: table.w.title ?? 'Table',
        columns: table.w.columns,
        rows: table.w.rows,
      })
    } else {
      const widgets = composeWidgets(dash, (await read($, snapshots))[dash.id], (await read($, live))[dash.id])
      saved = await runExportBridge($, { format: 'pdf', out: `${base}.pdf`, html: dashboardHtml(dash.title, widgets, now) })
    }
    const home = (await $.env.get('HOME')) ?? ''
    const shown = home && saved.path.startsWith(home) ? `~${saved.path.slice(home.length)}` : saved.path
    await setExport($, dash.id, { state: 'ok', text: `Saved ${shown}`, path: saved.path, note: saved.note })
    $.ui.toast(saved.note ? `Saved ${shown} (HTML: no PDF converter found)` : `Saved ${shown}`)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    await setExport($, dash.id, { state: 'error', text: `Export failed: ${msg.slice(0, 200)}` })
  }
}

/** Shows the saved file in Finder / Explorer / the file manager. */
async function revealExport($: EngineInterface, path: string) {
  await runExportBridge($, { format: 'reveal', path }).catch(err =>
    $.ui.toast(`Could not open the folder: ${err instanceof Error ? err.message : String(err)}`),
  )
}

// ---------- streams: run only while their dashboard is on screen ----------

// Module variables start over on a reload (which also kills the old children).
let isOpen = false
let timer: { cancel: () => void } | undefined
const running = new Map<string, { stop: () => void }>()

async function setLive($: EngineInterface, dashId: string, index: number, widgets: Widget[]) {
  const at = await $.clock.now()
  await update($, live, map => ({ ...map, [dashId]: { ...map[dashId], [String(index)]: { widgets, at } } }))
}

async function syncStreams($: EngineInterface) {
  const id = await read($, active)
  const dash = isOpen ? (await read($, config))?.dashboards.find(d => d.id === id) : undefined
  const wanted = new Map<string, { dash: Dashboard; index: number; src: Extract<Source, { kind: 'stream' }> }>()
  dash?.sources.forEach((src, index) => {
    if (src.kind === 'stream') wanted.set(`${dash.id}:${index}`, { dash, index, src })
  })
  for (const [key, run] of running) {
    if (!wanted.has(key)) {
      run.stop()
      running.delete(key)
    }
  }
  for (const [key, w] of wanted) if (!running.has(key)) startStream($, key, w.dash.id, w.index, w.src)
}

function startStream($: EngineInterface, key: string, dashId: string, index: number, src: Extract<Source, { kind: 'stream' }>) {
  let stopped = false
  let current: ReturnType<EngineInterface['process']['spawn']> | undefined
  let backoff = 1000

  const attempt = async () => {
    if (stopped) return
    let tail = ''
    try {
      const argv = await Promise.all(src.argv.map(a => expand($, a)))
      const cwd = src.cwd ? await expand($, src.cwd) : undefined
      const stream = $.process.spawn({ argv, cwd })
      current = stream
      let buf = ''
      for await (const chunk of stream) {
        if (stopped) break
        if (chunk.stream === 'stderr') {
          tail = (tail + chunk.text).slice(-300)
          continue
        }
        buf += chunk.text
        let nl = buf.indexOf('\n')
        while (nl >= 0) {
          const line = buf.slice(0, nl).trim()
          buf = buf.slice(nl + 1)
          nl = buf.indexOf('\n')
          if (!line) continue
          try {
            await setLive($, dashId, index, parseDash(line))
            backoff = 1000
          } catch {
            // a line that is not dash/v1 is skipped
          }
        }
        if (buf.length > 4_000_000) buf = ''
      }
      if (stopped) return
      const why = tail.trim().split('\n').pop() || 'process exited'
      await setLive($, dashId, index, [
        { type: 'note', status: 'warn', text: `Stream stopped (${why.slice(0, 120)}). Retrying in ${backoff / 1000} s.` },
      ])
    } catch (err) {
      if (stopped) return
      const msg = err instanceof Error ? err.message : String(err)
      await setLive($, dashId, index, [{ type: 'note', status: 'bad', text: `Stream failed: ${label(src)}: ${msg.slice(0, 160)}` }])
    }
    const wait = backoff
    backoff = Math.min(backoff * 2, 30_000)
    $.clock.after(wait, () => void attempt())
  }

  running.set(key, {
    stop: () => {
      stopped = true
      // Ending the stream ends the loop, which kills the child.
      void Promise.resolve(current?.return(undefined as never)).catch(() => undefined)
    },
  })
  void attempt()
}

// ---------- pane ----------

async function openPane($: EngineInterface) {
  const placed = await $.ui.open({ id: PANE, title: 'Dashboard', columns: 72, rows: 40 })
  isOpen = placed.isPlaced
  await $.store.set('open', true)
  if (isOpen) await showActive($)
}

// The Desktop surface attaches after session.start: open there, unless the person closed it last time.
async function autoOpen($: EngineInterface) {
  if ((await $.store.get('open')) === false) return
  await openPane($).catch(err => $.ui.log(`bi-dash: ${err instanceof Error ? err.message : String(err)}`))
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await $.command.register({ name: 'dash', description: 'Open the BI dashboard pane (args: reload)', immediate: true })
    const saved = (await $.store.get('snapshots')) as Record<string, Snapshot> | undefined
    if (saved) await update($, snapshots, () => saved)
    const savedPrefs = (await $.store.get('prefs')) as Record<string, Prefs> | undefined
    if (savedPrefs) await update($, prefs, () => savedPrefs)
    await update($, active, () => HOME)
    await reloadConfig($)

    timer?.cancel()
    timer = $.clock.every(TICK_MS, () => {
      if (isOpen) void refreshIfStale($)
    })
    if (e.isInteractive && e.surface) await autoOpen($)

    return started
  })

  on('session.attach', { surface: 'desktop' }, async ($, e, next) => {
    const attached = await next(e)
    $.clock.after(50, () => void autoOpen($))
    return attached
  })

  // A button above the prompt: Desktop does not always forward a mod's slash command.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const previous = await next(e)
    if (e.props.hasSurvey) return previous
    await syncBandBar($)
    const { Box, Button, Text } = $.ui.resolve(e)
    const polled = Object.values(await read($, snapshots)).flatMap(s => s.widgets)
    const streamed = Object.values(await read($, live)).flatMap(d => Object.values(d).flatMap(p => p.widgets))
    const bad = [...polled, ...streamed].filter(isAlarm).length
    // One row of buttons shared with the other mods, their lines in a list under it (hooks/band.ts).
    return band(
      Box as unknown as (p: Record<string, unknown>) => unknown,
      previous,
      [<Button key="open-dash" label="Dashboard" onPress={() => void openPane($)} />],
      bad ? [<Text color="error">{`Dashboard · ● ${bad} red`}</Text>] : [],
    ) as ReturnType<typeof Box>
  })

  on('command.run', { command: 'dash' }, async ($, e) => {
    if (e.args.trim() === 'reload') {
      await reloadConfig($)
      const err = await read($, configError)
      if (err) return { text: `Could not read the config: ${err}` }
      await refreshIfStale($)
      return { text: 'Dashboard config reloaded.' }
    }
    await openPane($)
    return { text: 'Dashboard pane opened.' }
  })

  // Never holds the close: the store write and the stream stop run on their own.
  on('ui.close', ($, e, next) => {
    if (e.id === PANE) {
      isOpen = false
      void syncStreams($).catch(() => undefined)
      if (e.origin.kind === 'person') void $.store.set('open', false).catch(() => undefined)
    }
    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const table = $.ui.resolve(e)
    const { Box, Text, Button } = table
    // The terminal's table still answers `Svg` but draws nothing for it: check the surface.
    const Svg = e.surface !== 'terminal' && 'Svg' in table ? table.Svg : undefined
    const Select = 'Select' in table ? table.Select : undefined // mobile has none
    // Drawn means open. An open nobody asked for (the automatic one at start) can answer
    // isPlaced: false and be drawn later without telling us, which left streams unstarted.
    if (!isOpen) {
      isOpen = true
      $.clock.after(1, () => void showActive($))
    }

    const allPrefs = await read($, prefs)
    const cfg = await read($, config)
    const err = await read($, configError)
    const id = await read($, active)
    const allSnaps = await read($, snapshots)
    const allLive = await read($, live)
    const busyIds = await read($, busy)
    const allExports = await read($, exportStates)
    const now = await $.clock.now()
    // Wide charts are drawn as images, which the surface stretches to the pane's width; this
    // only sets their proportions and text size (about 10 px per column on Desktop).
    const chartW = Math.max(320, Math.min(1400, e.props.bodyColumns * 10))

    if (!cfg) {
      return (
        <Box flexDirection="column" gap="sm">
          <Text color="error">{err ?? 'No dashboards yet.'}</Text>
          <Text dimColor size="footnote">{`Fix ${CONFIG_PATH.replace('{HOME}', '~')}, then press Reload`}</Text>
          <Button key="reload-all" label="↻ Reload" onPress={() => void reloadAll($)} />
        </Box>
      )
    }

    const footer = <Text dimColor size="footnote">{`Config: ${CONFIG_PATH.replace('{HOME}', '~')}`}</Text>

    // ---------- Home: the list of dashboards ----------
    const dash = cfg.dashboards.find(d => d.id === id)
    if (id === HOME || !dash) {
      const anyBusy = busyIds.length > 0
      return (
        <Box flexDirection="column" gap="md">
          <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap="sm">
            <Text weight="semibold" size="heading">Dashboard</Text>
            <Box flexDirection="row" gap="sm" alignItems="center">
              {anyBusy ? <Text dimColor size="footnote">loading…</Text> : null}
              <Button key="reload-all" label="↻ Reload" onPress={() => void reloadAll($)} />
            </Box>
          </Box>
          {err ? <Text color="error" size="footnote">{err}</Text> : null}
          {cfg.dashboards.length === 0 ? (
            <Box key="empty" flexDirection="column" gap="sm">
              <Text>No dashboards yet.</Text>
              <Text dimColor size="footnote">
                Ask Claude to add one (the bi-dash:manage-dashboards skill knows the format), or start with a demo:
              </Text>
              <Box flexDirection="row" flexWrap="wrap" gap="sm">
                {demos.map(d => (
                  <Button key={`add-${d.id}`} label={`＋ ${d.title.replace(/^Demo · /, '')}`} onPress={() => void addDemoDashboard($, d.id)} />
                ))}
              </Box>
            </Box>
          ) : null}
          {cfg.dashboards.map(d => {
            const snap = allSnaps[d.id]
            const bad = composeWidgets(d, snap, allLive[d.id]).filter(isAlarm).length
            const polled = hasPoll(d)
              ? busyIds.includes(d.id)
                ? 'loading…'
                : snap
                  ? `updated ${clockText(snap.fetchedAt)}`
                  : 'never loaded'
              : null
            const parts = [
              polled,
              hasStream(d) ? 'realtime' : null,
              `${d.sources.length} ${d.sources.length === 1 ? 'source' : 'sources'}`,
              hasPoll(d) ? intervalText(settings(d, allPrefs).refreshSec) : null,
            ].filter(Boolean)
            return (
              <Box
                key={`home-${d.id}`}
                flexDirection="row"
                justifyContent="space-between"
                alignItems="center"
                borderStyle="round"
                borderDimColor
                paddingX={1}
                gap="sm"
              >
                <Box flexDirection="column" flexShrink={1}>
                  <Button key={`open-${d.id}`} label={d.title} plain onPress={() => void navigate($, d.id)} />
                  <Text dimColor size="footnote">{parts.join(' · ')}</Text>
                  {bad ? <Text color="error" size="footnote">{`● ${bad} red`}</Text> : null}
                </Box>
                <Button key={`go-${d.id}`} label="Open →" onPress={() => void navigate($, d.id)} />
              </Box>
            )
          })}
          {footer}
        </Box>
      )
    }

    // ---------- One dashboard ----------
    const snap = allSnaps[dash.id]
    const isBusy = busyIds.includes(dash.id)
    const set = settings(dash, allPrefs)
    const poll = hasPoll(dash)
    const liveParts = allLive[dash.id]
    const lastLive = Math.max(0, ...Object.values(liveParts ?? {}).map(p => p.at))
    const isLive = hasStream(dash) && now - lastLive < LIVE_FRESH_MS
    const nextAt = snap && set.refreshSec > 0 ? ` · next ${clockText(snap.fetchedAt + set.refreshSec * 1000)}` : ''
    const intervalOptions = INTERVALS.some(([s]) => s === set.refreshSec)
      ? INTERVALS
      : [...INTERVALS, [set.refreshSec, intervalText(set.refreshSec).replace('auto every ', '')] as [number, string]]

    const card = (w: Widget, i: number) => {
      const color = STATUS_COLOR[w.status ?? 'info']
      return (
        <Box key={`c${i}`} flexDirection="column" borderStyle="round" borderDimColor paddingX={1} minWidth={20}>
          <Text dimColor size="caption">{w.title ?? ''}</Text>
          {w.type === 'gauge' ? (
            Svg ? (
              <Svg source={gaugeSvg(w.percent, w.status)} alt={`${w.title}: ${w.percent ?? '?'}%`} width={120} height={70} />
            ) : (
              <Text color={color}>{textBar(w.percent, 12)}</Text>
            )
          ) : (
            <Text color={color} size="heading" weight="semibold" tabular>
              {w.type === 'kpi' ? w.value : ''}
            </Text>
          )}
          {w.sub ? <Text dimColor size="footnote">{w.sub}</Text> : null}
        </Box>
      )
    }

    const block = (w: Widget, i: number) => {
      const caption = <Text dimColor size="caption">{w.title ?? ''}</Text>
      switch (w.type) {
        case 'bar':
          return (
            <Box key={`b${i}`} flexDirection="column">
              {caption}
              {Svg ? (
                <Svg source={barSvg(w.items, w.unit ?? '', chartW)} alt={w.title ?? 'bar chart'} />
              ) : (
                w.items.slice(0, 8).map(it => <Text>{`${it.label}  ${fmt(it.value, w.unit)}`}</Text>)
              )}
            </Box>
          )
        case 'line':
          return (
            <Box key={`l${i}`} flexDirection="column">
              {caption}
              {Svg ? (
                <Svg source={lineSvg(w.points, w.unit ?? '', chartW)} alt={w.title ?? 'line chart'} />
              ) : (
                <Text>{sparkline(w.points.map(p => p.value))}</Text>
              )}
            </Box>
          )
        case 'candles': {
          const last = w.candles[w.candles.length - 1]
          return (
            <Box key={`k${i}`} flexDirection="column">
              {caption}
              {Svg ? (
                <Svg
                  source={candlesSvg(w.candles, w.overlays ?? [], chartW)}
                  alt={`${w.title ?? 'candles'}: close ${last ? price(last.c) : '?'}`}
                />
              ) : (
                <Box flexDirection="column">
                  <Text>{sparkline(w.candles.map(c => c.c))}</Text>
                  <Text dimColor size="footnote">
                    {(w.overlays ?? [])
                      .map(o => {
                        const v = [...o.values].reverse().find(x => x != null)
                        return `${o.name} ${v != null ? price(v) : '–'}`
                      })
                      .join(' · ')}
                  </Text>
                </Box>
              )}
            </Box>
          )
        }
        case 'orderbook':
          return (
            <Box key={`o${i}`} flexDirection="column">
              {caption}
              {Svg ? (
                <Svg source={orderbookSvg(w.bids, w.asks, chartW)} alt={`${w.title ?? 'orderbook'}`} />
              ) : (
                w.bids.slice(0, 5).map((b, r) => {
                  const a = w.asks[r]
                  return <Text mono>{`${price(b[0]).padStart(12)} ${String(b[1]).padEnd(10)} │ ${a ? `${price(a[0])} ${a[1]}` : ''}`}</Text>
                })
              )}
            </Box>
          )
        case 'table': {
          const n = tableNo.get(w) ?? i
          const hidden = w.rows.length - TABLE_ROWS_SHOWN
          return (
            <Box key={`t${n}`} flexDirection="column">
              <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap="sm">
                {caption}
                <Box flexDirection="row" gap="sm">
                  <Button key={`csv-${n}`} label="⤓ CSV" onPress={() => void exportDashboard($, dash, 'csv', { w, n })} />
                  <Button key={`xlsx-${n}`} label="⤓ XLSX" onPress={() => void exportDashboard($, dash, 'xlsx', { w, n })} />
                </Box>
              </Box>
              <Text weight="semibold" mono>{w.columns.join('  │  ')}</Text>
              {w.rows.slice(0, TABLE_ROWS_SHOWN).map(r => <Text mono>{r.map(String).join('  │  ')}</Text>)}
              {hidden > 0 ? <Text dimColor size="footnote">{`+${hidden} more rows (the export has them all)`}</Text> : null}
            </Box>
          )
        }
        case 'note':
          return (
            <Text key={`n${i}`} color={STATUS_COLOR[w.status ?? 'info']} size="footnote">
              {`● ${w.text}`}
            </Text>
          )
        default:
          return null
      }
    }

    // Groups in order of first appearance; cards (kpi, gauge) wrap in a row.
    const shown = composeWidgets(dash, snap, liveParts)
    const groups = groupWidgets(shown)
    // Tables numbered across the whole dashboard, so each export button has its own key.
    const tableNo = new Map<Widget, number>()
    shown.filter(w => w.type === 'table').forEach((w, n) => tableNo.set(w, n))
    const exported = allExports[dash.id]

    const status = [
      isLive ? null : hasStream(dash) ? 'stream connecting…' : null,
      poll ? (isBusy ? 'loading…' : snap ? `updated ${clockText(snap.fetchedAt)}` : 'not loaded yet') : null,
    ].filter(Boolean)

    return (
      <Box flexDirection="column" gap="md">
        <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap="sm">
          <Button key="back" label="← All dashboards" plain onPress={() => void navigate($, HOME)} />
          <Box flexDirection="row" gap="sm" alignItems="center">
            {isLive ? <Text color="success" size="footnote">● live</Text> : null}
            {status.length ? <Text dimColor size="footnote">{status.join(' · ')}</Text> : null}
            {poll ? <Button key="refresh" label="↻ Refresh" onPress={() => void refresh($, dash.id)} /> : null}
            <Button key="export-pdf" label="⤓ PDF" onPress={() => void exportDashboard($, dash, 'pdf')} />
          </Box>
        </Box>
        <Text weight="semibold" size="heading">{dash.title}</Text>
        {exported ? (
          <Box key="export-status" flexDirection="row" flexWrap="wrap" alignItems="center" columnGap={1} rowGap={1}>
            <Text
              color={exported.state === 'error' ? 'error' : exported.state === 'ok' ? 'success' : undefined}
              dimColor={exported.state === 'busy'}
              size="footnote"
            >
              {exported.text}
            </Text>
            {exported.state === 'ok' && exported.path ? (
              <Button key="export-reveal" label="Show file" plain onPress={() => void revealExport($, exported.path ?? '')} />
            ) : null}
            {exported.note ? <Text dimColor size="footnote">{exported.note}</Text> : null}
          </Box>
        ) : null}

        {poll ? (
          <Box key="reload-settings" flexDirection="row" flexWrap="wrap" alignItems="center" columnGap={1} rowGap={1}>
            {Select ? (
              <Select
                key="interval"
                label="Auto-reload"
                options={intervalOptions.map(([s, text]) => ({ value: String(s), label: text }))}
                value={String(set.refreshSec)}
                onSelect={value => void setPref($, dash.id, { refreshSec: Number(value) })}
              />
            ) : (
              <Text dimColor size="footnote">{intervalText(set.refreshSec)}</Text>
            )}
            <Button
              key="on-open"
              label={`Reload on open: ${set.refreshOnOpen ? 'ON' : 'OFF'}`}
              onPress={() => void setPref($, dash.id, { refreshOnOpen: !set.refreshOnOpen })}
            />
            <Text dimColor size="footnote">{`${intervalText(set.refreshSec)}${nextAt}`}</Text>
          </Box>
        ) : null}

        {poll && !snap && !isBusy ? <Text dimColor>Press Refresh to load data.</Text> : null}

        {groups.map((g, gi) => {
          const cards = g.items.filter(w => w.type === 'kpi' || w.type === 'gauge')
          const rest = g.items.filter(w => w.type !== 'kpi' && w.type !== 'gauge')
          return (
            <Box key={`g${gi}`} flexDirection="column" gap="sm">
              {g.name ? <Text weight="semibold">{g.name}</Text> : null}
              {cards.length ? (
                <Box flexDirection="row" flexWrap="wrap" gap="sm">
                  {cards.map(card)}
                </Box>
              ) : null}
              {rest.map(block)}
            </Box>
          )
        })}

        {footer}
      </Box>
    )
  })
}
