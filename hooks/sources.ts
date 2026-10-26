// Loads a dashboard's sources into dash/v1 widgets. Nothing here is specific to
// one dashboard: a source is a process, URL, file or MCP tool whose output is
// dash/v1 JSON, or an MCP tool with a named adapter that turns its own JSON
// into widgets.

import type { EngineInterface } from 'claude-code'

import type { Dashboard, DashConfig, Source, Status, Widget } from '../types'

export const CONFIG_DIR = '{HOME}/.claude/bi-dash'
export const CONFIG_PATH = `${CONFIG_DIR}/dashboards.json`

// Written on first run. Empty on purpose: nothing runs and nothing connects to the network until
// a dashboard is added (see the README's Copy Prompt snippets for the demos).
export const DEFAULT_CONFIG: DashConfig = { dashboards: [] }

/** `{HOME}` -> the home directory, `{PLUGIN}` -> this plugin's folder (bridges/, examples/). */
export async function expand($: EngineInterface, s: string): Promise<string> {
  let out = s
  if (out.includes('{HOME}')) out = out.replaceAll('{HOME}', (await $.env.get('HOME')) ?? '')
  if (out.includes('{PLUGIN}')) out = out.replaceAll('{PLUGIN}', $.plugin.root)
  return out
}

export function parseDash(text: string): Widget[] {
  const data = JSON.parse(text) as { schema?: string; widgets?: unknown }
  if (!Array.isArray(data.widgets)) throw new Error('not dash/v1: no "widgets" key')
  return data.widgets as Widget[]
}

const pctStatus = (p: number): Status => (p >= 90 ? 'bad' : p >= 70 ? 'warn' : 'ok')

// Named adapters: the only place that knows a particular tool's JSON shape.
const ADAPTERS: Record<string, (data: any) => Widget[]> = {
  'claude-usage': data => {
    const plan = data?.plan ?? {}
    if (plan.status === 'not_applicable') {
      return [{ type: 'note', group: 'Claude', status: 'bad', text: 'Claude is on an API key/gateway: billed per token.' }]
    }
    if (plan.status !== 'ok') {
      return [{ type: 'note', group: 'Claude', status: 'info', text: `Claude quota unavailable (${plan.status ?? '?'}).` }]
    }
    const out: Widget[] = (plan.windows ?? []).map((w: any) => ({
      type: 'gauge',
      group: 'Claude',
      title: `Claude ${w.label}`,
      percent: typeof w.percentUsed === 'number' ? w.percentUsed : null,
      status: typeof w.percentUsed === 'number' ? pctStatus(w.percentUsed) : 'info',
      sub: w.resetsIn ? `resets in ${w.resetsIn}` : undefined,
    }))
    out.push({
      type: 'kpi',
      group: 'Claude',
      title: 'Extra usage',
      value: plan.extraUsage?.enabled ? 'ON' : 'off',
      status: plan.extraUsage?.enabled ? 'warn' : 'ok',
      sub: plan.extraUsage?.enabled ? 'over quota = billed' : `plan ${plan.plan ?? '?'} · stops when used up`,
    })
    return out
  },
}

async function loadSource($: EngineInterface, src: Source): Promise<Widget[]> {
  switch (src.kind) {
    case 'process': {
      const argv = await Promise.all(src.argv.map(a => expand($, a)))
      const cwd = src.cwd ? await expand($, src.cwd) : undefined
      const run = await $.process.run(argv, { cwd, timeoutMs: src.timeoutMs ?? 30_000 })
      if (run.exitCode !== 0) throw new Error(`${argv[0]} exited with code ${run.exitCode}: ${run.stderr.slice(0, 200)}`)
      return parseDash(run.stdout)
    }
    case 'http': {
      const res = await $.http.fetch(await expand($, src.url), { headers: src.headers })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return parseDash(res.text)
    }
    case 'file':
      return parseDash(await $.fs.read(await expand($, src.path)))
    case 'stream':
      return [] // runs on its own while the dashboard is on screen (see register.tsx)
    case 'mcp': {
      const result = await $.mcp.call(src.server, src.tool, src.args)
      const text = result.content.map(b => b.text ?? '').join('')
      if (result.isError) throw new Error(text.slice(0, 200) || 'MCP error')
      if (!src.adapter || src.adapter === 'json') return parseDash(text)
      const adapter = ADAPTERS[src.adapter]
      if (!adapter) throw new Error(`unknown adapter: ${src.adapter}`)
      return adapter(JSON.parse(text))
    }
  }
}

export const label = (src: Source) =>
  src.kind === 'mcp'
    ? `${src.server}/${src.tool}`
    : src.kind === 'process' || src.kind === 'stream'
      ? src.argv.join(' ').slice(0, 60)
      : src.kind === 'http'
        ? src.url
        : src.path

/** Every polled source in order, one part each; a failing source becomes a note, the rest still draw. */
export async function loadDashboard($: EngineInterface, dash: Dashboard) {
  const parts: Widget[][] = []
  const errors: string[] = []
  for (const src of dash.sources) {
    try {
      parts.push(await loadSource($, src))
    } catch (err) {
      const msg = `${label(src)}: ${err instanceof Error ? err.message : String(err)}`
      errors.push(msg)
      parts.push([{ type: 'note', status: 'bad', text: `Source failed: ${msg}` }])
    }
  }
  return { parts, widgets: parts.flat(), errors }
}

/** The demo dashboards shipped in the plugin folder (demo/dashboards.json). */
export async function loadDemos($: EngineInterface): Promise<Dashboard[]> {
  try {
    const data = JSON.parse(await $.fs.read(`${$.plugin.root}/demo/dashboards.json`)) as DashConfig
    return Array.isArray(data.dashboards) ? data.dashboards : []
  } catch {
    return []
  }
}

/** Adds one demo to the person's config, keeping every existing entry. */
export async function addDemo($: EngineInterface, id: string): Promise<string | null> {
  const demo = (await loadDemos($)).find(d => d.id === id)
  if (!demo) return `unknown demo: ${id}`
  const { config, error } = await loadConfig($)
  if (!config) return error
  if (config.dashboards.some(d => d.id === id)) return null
  const next: DashConfig = { ...config, dashboards: [...config.dashboards, demo] }
  await $.fs.write(await expand($, CONFIG_PATH), `${JSON.stringify(next, null, 2)}\n`)
  return null
}

export async function loadConfig($: EngineInterface): Promise<{ config: DashConfig | null; error: string | null }> {
  const path = await expand($, CONFIG_PATH)
  try {
    if (!(await $.fs.exists(path))) {
      await $.fs.write(path, `${JSON.stringify(DEFAULT_CONFIG, null, 2)}\n`)
      return { config: DEFAULT_CONFIG, error: null }
    }
    const config = JSON.parse(await $.fs.read(path)) as DashConfig
    if (!Array.isArray(config.dashboards)) {
      return { config: null, error: `${path}: "dashboards" must be a list` }
    }
    return { config, error: null }
  } catch (err) {
    return { config: null, error: `${path}: ${err instanceof Error ? err.message : String(err)}` }
  }
}
