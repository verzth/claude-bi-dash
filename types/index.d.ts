// dash/v1: the one data format the pane draws. Any source (script, URL, file,
// MCP tool, live stream) produces { schema: "dash/v1", widgets: Widget[] }; the pane
// knows nothing about where the numbers come from.

export type Status = 'ok' | 'warn' | 'bad' | 'info'

// alert: false keeps a `bad` widget red without counting it as an alarm ("● N red"),
// for things like a falling price that are a state, not something to act on.
export type Base = { group?: string; title?: string; status?: Status; sub?: string; alert?: boolean }

export type KpiWidget = Base & { type: 'kpi'; value: string }
export type GaugeWidget = Base & { type: 'gauge'; percent: number | null }
export type BarWidget = Base & { type: 'bar'; unit?: string; items: { label: string; value: number }[] }
export type LineWidget = Base & { type: 'line'; unit?: string; points: { label: string; value: number }[] }
export type TableWidget = Base & { type: 'table'; columns: string[]; rows: (string | number)[][] }
export type NoteWidget = Base & { type: 'note'; text: string }
export type Candle = { label: string; o: number; h: number; l: number; c: number }
export type Overlay = { name: string; values: (number | null)[]; color?: string }
export type CandlesWidget = Base & { type: 'candles'; candles: Candle[]; overlays?: Overlay[] }
export type OrderbookWidget = Base & { type: 'orderbook'; bids: [number, number][]; asks: [number, number][] }

export type Widget =
  | KpiWidget
  | GaugeWidget
  | BarWidget
  | LineWidget
  | TableWidget
  | NoteWidget
  | CandlesWidget
  | OrderbookWidget

export type Source =
  | { kind: 'process'; argv: string[]; cwd?: string; timeoutMs?: number }
  | { kind: 'http'; url: string; headers?: Record<string, string> }
  | { kind: 'file'; path: string }
  | { kind: 'mcp'; server: string; tool: string; args?: Record<string, unknown>; adapter?: string }
  // A long-running process printing one dash/v1 JSON line per update (e.g. bridges/stream-bridge.mjs).
  // Runs only while its dashboard is on screen.
  | { kind: 'stream'; argv: string[]; cwd?: string }

// refreshSec: auto-reload interval for the polled sources while the dashboard is open (0 = off, default 300).
// refreshOnOpen: reload the polled sources every time the dashboard is opened (default true).
export type Dashboard = { id: string; title: string; refreshSec?: number; refreshOnOpen?: boolean; sources: Source[] }

// What the person picked in the pane; overrides the config's defaults, kept across sessions.
export type Prefs = { refreshSec?: number; refreshOnOpen?: boolean }

export type DashConfig = { dashboards: Dashboard[] }

// parts[i]: the widgets of sources[i] at the last poll (empty for a stream source).
export type Snapshot = { widgets: Widget[]; parts?: Widget[][]; fetchedAt: number; errors: string[] }

// The latest line of a running stream source.
export type LivePart = { widgets: Widget[]; at: number }

// The last export of a dashboard, shown under its title.
export type ExportState = { state: 'busy' | 'ok' | 'error'; text: string; path?: string; note?: string }

declare module 'claude-code' {
  interface PluginState {
    'bi-dash': {
      config: DashConfig | null
      configError: string | null
      active: string
      snapshots: Record<string, Snapshot>
      busy: string[]
      prefs: Record<string, Prefs>
      // dashboard id -> source index -> latest stream line
      live: Record<string, Record<string, LivePart>>
      // dashboard id -> its last export
      exports: Record<string, ExportState>
    }
  }
}
