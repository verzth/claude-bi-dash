<h1 align="center">bi-dash</h1>

<p align="center">
  A BI dashboard pane for Claude Code: KPIs, gauges, charts, tables, live candlesticks and order books, right beside the chat.
  <br />
  Refreshes run without the model, so a dashboard costs no tokens once it is set up.
</p>

---

## What is this?

`bi-dash` is a Claude Code plugin (a *mod*) that opens a **Dashboard** pane next to the conversation.
The pane draws one simple JSON format, `dash/v1`, and knows nothing about where the numbers come from.
Each dashboard lists one or more **sources**: a script, a URL, a file, an MCP tool, or a long-running
**stream** (WebSocket, gRPC server stream, or any command that keeps printing JSON).

```
 sources                                 bi-dash pane
 ───────────────────────────────         ─────────────────────────────
 script  ─┐                              Dashboard list   ↻ Reload
 URL     ─┤  dash/v1 JSON                 └─ Sales  ● 1 red
 file    ─┼────────────────────────────▶  └─ Crypto realtime  ● live
 MCP tool─┤  (polled on a timer)             KPI · gauge · bar · line
 stream  ─┘  (one line per update)           table · candles · order book
```

Claude spends tokens **once**, when it writes a source and its config entry. After that, every refresh
is run by the plugin itself, so the numbers come from deterministic code, not from the model.

<p align="center">
  <img src="docs/screenshots/crypto-live.png" alt="Live crypto dashboard: price KPIs, candlestick chart with EMA 7/20/100 and a 10-level order book" width="480">
</p>

## Features

- **Dashboard list** as the home page, with a red-alert counter per dashboard and a **↻ Reload** button.
- **Eight widget types**: `kpi`, `gauge`, `bar`, `line`, `table`, `note`, `candles` (with overlays such as EMAs) and `orderbook`.
- **Five source kinds**: `process`, `http`, `file`, `mcp` (polled) and `stream` (realtime).
- **Auto-reload** per dashboard (Off, 30 s, 1 min, 5 min, 15 min, 1 h) and **Reload on open**, remembered across sessions.
- **Realtime streams** that run only while their dashboard is on screen, reconnect with backoff, and show a **● live** badge.
- **stream-bridge**: a dependency-free Node script that turns WebSocket, gRPC (via `grpcurl`) or any JSON-printing command into dash/v1, with a small transform API.
- **Two demos included**, added with one click on an empty list: a static price history (daily candles with EMA 7/20/100 and a table of the last 30 candles, from a bundled sample file) and live BTC/ETH/SOL prices (1-minute candles, EMA trend and a 10-level order book from Binance public market data).
- **Export**: the whole dashboard to **PDF** (one button), and any table to **CSV** or **XLSX** (with every row, not only the 20 shown). Files go to `~/Downloads/bi-dash/`.
- **Alert counter** on the **Dashboard** button above the prompt: `● N red`.
- **Bundled skill** `bi-dash:manage-dashboards`, so you can ask Claude to add or fix a dashboard.
- Works on every surface, with fallbacks: SVG charts on Desktop, mobile and VS Code; text bars and sparklines in the terminal.

## Requirements

| Need | For |
|---|---|
| Claude Code with plugin mods support (tested on 2.1.300 CLI and 2.1.308 Desktop) | the pane itself |
| Node.js 22 or newer on `PATH` | `stream` sources through `stream-bridge.mjs` (uses the built-in `WebSocket` and `fetch`) |
| [`grpcurl`](https://github.com/fullstorydev/grpcurl) on `PATH` | gRPC streams only |
| Python 3 | only if you write sources in Python (the bundled template is stdlib-only) |

## Install

### With Claude (Copy Prompt)

Paste one of these into a Claude Code session. Each block is a complete prompt on its own.

**Plugin only**, no dashboards yet:

```text
Install the bi-dash plugin for Claude Code, with no dashboards yet.
1. Run: claude plugin marketplace add https://git.verzth.work/ai/claude-bi-dash.git
2. Run: claude plugin install bi-dash@ai-plugins --scope user
3. Do not create or edit ~/.claude/bi-dash/dashboards.json. The plugin writes an empty one the first time its pane opens.
4. Confirm with `claude plugin list` that bi-dash@ai-plugins is enabled, then tell me to run /reload-plugins and open the pane with the Dashboard button above the prompt (or /dash).
```

**With the price history demo**: daily BTC/ETH/SOL candles with EMA 7/20/100 from a sample file shipped in the plugin. Nothing is downloaded and it never changes:

```text
Install the bi-dash plugin for Claude Code with its price history demo.
1. Run: claude plugin marketplace add https://git.verzth.work/ai/claude-bi-dash.git
2. Run: claude plugin install bi-dash@ai-plugins --scope user
3. Find the installed plugin folder: the "Read from" folder that `claude plugin list` prints for bi-dash@ai-plugins, otherwise ~/.claude/plugins/cache/ai-plugins/bi-dash/<version>/.
4. In that folder, read demo/dashboards.json and take the entry with "id": "demo-price-history".
5. Add that entry, exactly as written, to ~/.claude/bi-dash/dashboards.json. If the file does not exist, create it as {"dashboards": []} first. Keep every existing entry, do not add the demo twice, and leave "{PLUGIN}" as it is (the plugin expands it).
6. Check the file with: python3 -m json.tool ~/.claude/bi-dash/dashboards.json
7. Tell me to run /reload-plugins, open the Dashboard pane and pick "Demo · Price history (sample data)".
```

**With the live price demo**: BTC/ETH/SOL price, EMA trend, 1-minute candles with EMA 7/20/100 and a 10-level order book, streamed from Binance public market data while the dashboard is on screen:

```text
Install the bi-dash plugin for Claude Code with its live price demo.
1. Run: claude plugin marketplace add https://git.verzth.work/ai/claude-bi-dash.git
2. Run: claude plugin install bi-dash@ai-plugins --scope user
3. Run `node --version` and confirm it is 22 or newer. If node is missing or older, stop and tell me.
4. Find the installed plugin folder: the "Read from" folder that `claude plugin list` prints for bi-dash@ai-plugins, otherwise ~/.claude/plugins/cache/ai-plugins/bi-dash/<version>/.
5. In that folder, read demo/dashboards.json and take the entry with "id": "demo-price-live".
6. Add that entry, exactly as written, to ~/.claude/bi-dash/dashboards.json. If the file does not exist, create it as {"dashboards": []} first. Keep every existing entry, do not add the demo twice, and leave "{PLUGIN}" as it is (the plugin expands it).
7. Check the file with: python3 -m json.tool ~/.claude/bi-dash/dashboards.json
8. Tell me to run /reload-plugins, open the Dashboard pane and pick "Demo · Live prices (BTC/ETH/SOL)". It connects to Binance only while that dashboard is open.
```

You can also add either demo later from the pane: an empty dashboard list shows **＋ Price history (sample data)** and **＋ Live prices (BTC/ETH/SOL)** buttons.

### By hand

From the repository, as a marketplace:

```bash
claude plugin marketplace add https://git.verzth.work/ai/claude-bi-dash.git
```

```bash
claude plugin install bi-dash@ai-plugins --scope user
```

Or inside a Claude Code session: `/plugin marketplace add https://git.verzth.work/ai/claude-bi-dash.git`, then `/plugin install bi-dash@ai-plugins`.

From a local clone (handy while developing, the plugin is read straight from the folder):

```bash
git clone https://git.verzth.work/ai/claude-bi-dash.git
```

```bash
claude plugin marketplace add ./claude-bi-dash
```

```bash
claude plugin install bi-dash@ai-plugins --scope user
```

Then run `/reload-plugins` in any open session, or start a new one.

## Quick start

1. Open the pane with the **Dashboard** button above the prompt, or `/dash`.
2. On first run the plugin writes an empty `~/.claude/bi-dash/dashboards.json`. Nothing runs and nothing
   connects to the network until you add a dashboard. The empty list offers the two bundled demos (see [Demos](#demos)).
3. Click a dashboard to open it, **← All dashboards** to go back.
4. To add your own, ask Claude, for example *"add a dashboard with yesterday's signups from our Postgres"*.
   The bundled skill walks it through writing a source, testing it, and adding the config entry.

## Demos

Both demos live in the plugin's `demo/` folder, so they are added by reference instead of being retyped.

| Demo | Entry in `demo/dashboards.json` | Source | Network |
|---|---|---|---|
| Price history (sample data) | `demo-price-history` | `file`: `demo/price-history.json`, a fixed dash/v1 snapshot of daily candles with EMA 7/20/100 and a "Last 30 candles" table (try the export buttons here) | none |
| Live prices (BTC/ETH/SOL) | `demo-price-live` | `stream`: `bridges/stream-bridge.mjs` with `examples/crypto-binance.mjs` | Binance public REST and WebSocket, only while open |

To refresh the sample snapshot, or to make a history dashboard that fetches fresh daily candles on each refresh,
use [`examples/crypto-history.mjs`](examples/crypto-history.mjs):

```bash
node examples/crypto-history.mjs --sample > demo/price-history.json
```

As a polled source: `{ "kind": "process", "argv": ["node", "{PLUGIN}/examples/crypto-history.mjs", "--symbols", "BTCUSDT,ETHUSDT"] }`.

## Configuration

Everything lives in `~/.claude/bi-dash/dashboards.json`:

```json
{
  "dashboards": [
    {
      "id": "sales-daily",
      "title": "Daily sales",
      "refreshSec": 900,
      "refreshOnOpen": true,
      "sources": [
        { "kind": "process", "argv": ["python3", "-I", "{HOME}/.claude/bi-dash/sources/sales_daily.py"] }
      ]
    }
  ]
}
```

| Field | Meaning |
|---|---|
| `id` | Unique, lowercase with dashes. Pane settings are saved per `id`, so keep it stable. |
| `title` | Shown in the list and the header. |
| `refreshSec` | Auto-reload interval while the dashboard is open. `0` = off. Default `300`. |
| `refreshOnOpen` | Reload every time the dashboard is opened. Default `true`. |
| `sources` | Run in order; their widgets are shown in that order. A failing source becomes a red note and the rest still draw. |

`{HOME}` expands to your home directory and `{PLUGIN}` to the plugin's folder (for `bridges/` and `examples/`).
There is no shell: `~`, pipes and globs do not work in `argv`.

After editing the file, press **↻ Reload** on the dashboard list, or run `/dash reload`.

### Sources

| `kind` | Fields | Expected output |
|---|---|---|
| `process` | `argv`, `cwd?`, `timeoutMs?` (default 30000) | stdout is dash/v1 JSON, exit code 0 |
| `http` | `url`, `headers?` | body is dash/v1 JSON, status 2xx |
| `file` | `path` | file content is dash/v1 JSON |
| `mcp` | `server`, `tool`, `args?`, `adapter?` | tool text is dash/v1, or tool JSON converted by a named adapter (built in: `claude-usage`) |
| `stream` | `argv`, `cwd?` | a long-running process printing **one dash/v1 JSON line per update** |

An `mcp` source can only call MCP servers connected to the current Claude Code session.

### The dash/v1 format

```json
{ "schema": "dash/v1", "generatedAt": 1792976321265, "widgets": [ { "type": "kpi", "title": "Revenue", "value": "$186.44" } ] }
```

Every widget may have `group` (section heading; sections keep first-seen order), `title`, `sub` (small text below) and `status`.

| `type` | Required fields | Drawn as |
|---|---|---|
| `kpi` | `value` (pre-formatted string) | big number card |
| `gauge` | `percent` (0–100 or `null`) | half-circle gauge |
| `bar` | `items: [{label, value}]`, `unit?` | horizontal bars, up to 12 |
| `line` | `points: [{label, value}]`, `unit?` | line with area |
| `table` | `columns: string[]`, `rows: (string\|number)[][]` | table, up to 20 rows |
| `note` | `text` | one coloured line |
| `candles` | `candles: [{label, o, h, l, c}]`, `overlays?: [{name, values, color?}]` | candlesticks with overlay lines and a last-price marker |
| `orderbook` | `bids: [[price, size]]`, `asks: [[price, size]]` (best first) | 10 levels per side with cumulative depth bars and the spread |

`status` is `ok` (green), `warn` (amber), `bad` (red) or `info` (neutral). Every `bad` widget counts toward
**● N red** on the list and on the **Dashboard** button. For red that is a state rather than something to act on,
such as a falling price, add `"alert": false`: the widget stays red but is not counted.

Wide charts are drawn as images that stretch to the pane's width, so they have no hover tooltips; put the numbers
people need in a legend, `sub` or a `kpi`.

## Realtime streams

A `stream` source runs only while its dashboard is on screen. Going back to the list or closing the pane stops it,
so nothing keeps a connection open in the background. If the process exits, the pane shows
"Stream stopped (…)" and starts it again after 1 s, backing off up to 30 s.

`bridges/stream-bridge.mjs` connects common realtime sources to that format:

```bash
# WebSocket, with optional headers and a subscribe message
node stream-bridge.mjs --transform my-feed.mjs --ws wss://example.com/stream --header 'Authorization: Bearer …' --send '{"op":"subscribe"}'

# gRPC server stream (runs grpcurl with -format json)
node stream-bridge.mjs --transform my-feed.mjs --grpc -- -plaintext localhost:50051 pkg.Service/Watch

# any command that keeps printing JSON (NDJSON or pretty, concatenated objects)
node stream-bridge.mjs --transform my-feed.mjs --cmd -- kubectl get pods -w -o json
```

Other flags: `--stdin` (read JSON from standard input), `--arg key=value` (passed to the transform), `--throttle-ms`
(at most one update per interval; default 1000, minimum 100). Without `--transform`, messages that already carry
`widgets` are passed through unchanged.

A **transform** is an ES module with any of these exports:

| Export | Called | Purpose |
|---|---|---|
| `init(ctx)` | once before connecting (async; retried every 5 s on failure) | load history, e.g. with `ctx.fetchJson(url)` |
| `url(ctx)` | before each WebSocket connection | the URL to connect to (overrides `--ws`) |
| `subscribe(ctx)` | after the WebSocket connects | message(s) to send |
| `onMessage(msg, ctx)` | for each JSON message | update `ctx.state`; return `false` if nothing changed |
| `render(ctx)` | at most once per throttle interval, when something changed | return the widget array |

`ctx` is `{ args, state, fetchJson, log }`. `log` writes to stderr; its last line appears in the "Stream stopped" note.

The bundled example, [`examples/crypto-binance.mjs`](examples/crypto-binance.mjs), loads 1000 candles of history
so even EMA100 has converged, then follows Binance's public kline, ticker and depth streams. No API key is needed.

Its config entry is `demo-price-live` in [`demo/dashboards.json`](demo/dashboards.json). Optional arguments:
`--arg interval=1m` (candle size) and `--arg show=60` (candles on screen).

## Using the pane

| Where | What |
|---|---|
| Above the prompt | **Dashboard** button, and `● N red` when any widget needs attention |
| Dashboard list | one card per dashboard ("updated HH:MM" or "realtime", source count, interval, red count) and **↻ Reload**, which re-reads the config and refreshes every polled dashboard |
| Inside a dashboard | **← All dashboards**, **↻ Refresh**, **⤓ PDF**, **Auto-reload** and **Reload on open** (for polled sources), **● live** (for streams) |
| On each table | **⤓ CSV** and **⤓ XLSX** |
| Commands | `/dash` opens the pane, `/dash reload` re-reads the config |

Auto-reload only runs while the pane is open and that dashboard is on screen; the check runs every 15 seconds,
so 30 seconds is the shortest useful interval. A dashboard that was never loaded is loaded once when opened,
even with both reload options off.

On Desktop the pane opens by itself at session start unless you closed it last time.

### Exporting

| Button | Saves | How |
|---|---|---|
| **⤓ PDF** (dashboard header) | the whole dashboard as one A4 page set: KPI cards, charts, tables with every row, notes | the plugin builds a light, print-ready HTML page and a headless Chrome, Chromium, Edge or Brave prints it (`bridges/export.mjs`) |
| **⤓ CSV** (table) | that table, every row | written directly; UTF-8 with BOM so Excel reads accents, cells that look like formulas get a leading `'` |
| **⤓ XLSX** (table) | that table, every row, as one sheet | `bridges/export.mjs` writes the workbook itself (bold frozen header, filter, column widths); numbers stay numbers |

Files are named `<dashboard>-[<table>-]YYYYMMDD-HHMM.<ext>` in `~/Downloads/bi-dash/`. The saved path appears under
the dashboard title with a **Show file** button. A live dashboard exports what is on screen at that moment.

Without a Chromium-family browser, **⤓ PDF** saves the page as `.html` instead and says so: open it in any browser
and use Print, Save as PDF. Set `BI_DASH_BROWSER` to the browser's executable to pick one. Export needs `node` on `PATH`,
like the stream demo.

## Managing dashboards with Claude

The bundled skill `bi-dash:manage-dashboards` teaches Claude the config format, the source kinds, the widget format,
the stream bridge and the troubleshooting steps. Typical requests:

- "Make a dashboard of open support tickets by priority, refresh every 5 minutes."
- "Add a live dashboard from our WebSocket feed at wss://…"
- "Why does the sales dashboard say Source failed?"

A starting point for script sources is in
[`skills/manage-dashboards/templates/dash_source.py`](skills/manage-dashboards/templates/dash_source.py).

## Security notes

- Sources run as **you**, with your permissions, every time a dashboard refreshes, unattended. Keep them read-only.
- Do not put tokens or passwords in `dashboards.json`: `headers` and `argv` are stored as written. Let the source
  read secrets from a file outside the repo, an environment variable or your secret manager, and never print them.
- The bridge prints only the widgets your transform returns. Error notes include the last stderr line of a stream,
  so keep secrets out of your logs too.
- The bundled example talks only to Binance's public market-data endpoints.

## Troubleshooting

| Symptom | Likely cause | Check |
|---|---|---|
| "Source failed: … exited with code 1: …" | the script failed | run its `argv` in a shell |
| `not dash/v1: no "widgets" key` | output is not dash/v1 | pipe it through `python3 -m json.tool` |
| "Connecting stream…" never changes | the process prints nothing yet, or never started | run its `argv` in a shell; check that `node` is on `PATH` |
| "Stream stopped (…)" repeating | wrong URL, missing `node`/`grpcurl`, or a transform error | the text in brackets is the last stderr line |
| `● N red` always on | a market-style widget uses `status: "bad"` | add `"alert": false` |
| PDF export saved an `.html` file | no Chrome, Chromium, Edge or Brave found, or it could not print (for example as root in a container) | open the HTML and print it, or set `BI_DASH_BROWSER` |
| "Export failed: export script failed (…)" | `node` is missing or too old (18+) | run `node --version` |
| No charts in the terminal | the terminal does not draw SVG | expected: gauges become text bars, lines and candles become sparklines |

## Development

```
.claude-plugin/       plugin.json and marketplace.json
hooks/register.tsx    the pane, band, command and stream lifecycle
hooks/sources.ts      config loading, source runners, adapters, default config
hooks/charts.ts       SVG and text renderers
hooks/report.ts       export builders: CSV and the printable dashboard page
types/index.d.ts      the dash/v1 types and the plugin's state contract
bridges/              stream-bridge.mjs, export.mjs (XLSX writer, PDF printing, Show file)
examples/             crypto-binance.mjs (stream transform), crypto-history.mjs (one-shot history)
demo/                 dashboards.json (demo entries) and price-history.json (sample snapshot)
skills/               the bundled manage-dashboards skill
tests/                plugin tests (claude plugin test); tests/bridge/ for export.mjs (node --test)
```

```bash
claude plugin validate .
```

```bash
claude plugin test .
```

```bash
node --test tests/bridge/export.spec.mjs
```

```bash
tsc -p .
```

`tsc` needs `.claude-plugin/types/`, which Claude Code writes the first time it loads the plugin from this folder
(it is git-ignored). After a change, bump `version` in both `.claude-plugin/plugin.json` and
`.claude-plugin/marketplace.json`, run `claude plugin update bi-dash@ai-plugins`, then `/reload-plugins`.

## License

[MIT](LICENSE)
