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

## Features

- **Dashboard list** as the home page, with a red-alert counter per dashboard and a **↻ Reload** button.
- **Eight widget types**: `kpi`, `gauge`, `bar`, `line`, `table`, `note`, `candles` (with overlays such as EMAs) and `orderbook`.
- **Five source kinds**: `process`, `http`, `file`, `mcp` (polled) and `stream` (realtime).
- **Auto-reload** per dashboard (Off, 30 s, 1 min, 5 min, 15 min, 1 h) and **Reload on open**, remembered across sessions.
- **Realtime streams** that run only while their dashboard is on screen, reconnect with backoff, and show a **● live** badge.
- **stream-bridge**: a dependency-free Node script that turns WebSocket, gRPC (via `grpcurl`) or any JSON-printing command into dash/v1, with a small transform API.
- **Example included**: BTC/ETH/SOL from Binance public market data, with price, EMA trend, 1-minute candles with EMA 7/20/100, and a 10-level order book.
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
2. On first run the plugin writes `~/.claude/bi-dash/dashboards.json` with two dashboards:
   - **Crypto realtime (BTC/ETH/SOL)**: a live `stream` source using the bundled bridge and example.
   - **Claude plan usage**: your Claude plan windows and extra-usage state (Claude Code Desktop only; elsewhere it shows "Source failed").
3. Click a dashboard to open it, **← All dashboards** to go back.
4. To add your own, ask Claude, for example *"add a dashboard with yesterday's signups from our Postgres"*.
   The bundled skill walks it through writing a source, testing it, and adding the config entry.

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

```json
{ "id": "crypto", "title": "Crypto realtime (BTC/ETH/SOL)", "sources": [{ "kind": "stream", "argv": [
  "node", "{PLUGIN}/bridges/stream-bridge.mjs", "--transform", "{PLUGIN}/examples/crypto-binance.mjs",
  "--arg", "symbols=BTCUSDT,ETHUSDT,SOLUSDT", "--arg", "interval=1m", "--arg", "show=60" ] }] }
```

## Using the pane

| Where | What |
|---|---|
| Above the prompt | **Dashboard** button, and `● N red` when any widget needs attention |
| Dashboard list | one card per dashboard ("updated HH:MM" or "realtime", source count, interval, red count) and **↻ Reload**, which re-reads the config and refreshes every polled dashboard |
| Inside a dashboard | **← All dashboards**, **↻ Refresh**, **Auto-reload** and **Reload on open** (for polled sources), **● live** (for streams) |
| Commands | `/dash` opens the pane, `/dash reload` re-reads the config |

Auto-reload only runs while the pane is open and that dashboard is on screen; the check runs every 15 seconds,
so 30 seconds is the shortest useful interval. A dashboard that was never loaded is loaded once when opened,
even with both reload options off.

On Desktop the pane opens by itself at session start unless you closed it last time.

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
| No charts in the terminal | the terminal does not draw SVG | expected: gauges become text bars, lines and candles become sparklines |

## Development

```
.claude-plugin/       plugin.json and marketplace.json
hooks/register.tsx    the pane, band, command and stream lifecycle
hooks/sources.ts      config loading, source runners, adapters, default config
hooks/charts.ts       SVG and text renderers
types/index.d.ts      the dash/v1 types and the plugin's state contract
bridges/              stream-bridge.mjs
examples/             transforms (crypto-binance.mjs)
skills/               the bundled manage-dashboards skill
tests/                plugin tests (claude plugin test)
```

```bash
claude plugin validate .
```

```bash
claude plugin test .
```

```bash
tsc -p .
```

`tsc` needs `.claude-plugin/types/`, which Claude Code writes the first time it loads the plugin from this folder
(it is git-ignored). After a change, bump `version` in both `.claude-plugin/plugin.json` and
`.claude-plugin/marketplace.json`, run `claude plugin update bi-dash@ai-plugins`, then `/reload-plugins`.

## License

[MIT](LICENSE)
