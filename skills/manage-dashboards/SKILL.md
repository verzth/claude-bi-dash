---
name: manage-dashboards
description: >-
  Manage dashboards in the bi-dash pane (a Claude Code plugin): add, change or remove dashboards;
  write data sources (script, URL, file, MCP) that emit dash/v1 JSON; build realtime sources
  (WebSocket, gRPC server stream, any command that keeps printing JSON) through stream-bridge; set
  auto-reload and reload-on-open; debug "Source failed" / "Stream stopped" errors; add MCP adapters.
  Use when the user asks to "make a dashboard", "add X to the dashboard pane", for a "realtime /
  live / websocket / grpc dashboard", a Metabase/Grafana/database dashboard in the pane, "why is my
  dashboard empty/red", "change the refresh interval", or mentions bi-dash, /dash, dashboards.json,
  dash/v1 or stream-bridge.
---

# Managing bi-dash dashboards

The bi-dash pane **knows nothing about data**. It only draws `dash/v1` JSON. Each dashboard in the
config points to one or more **sources**, and each source produces a list of widgets.

Token-saving principle: Claude spends tokens **once**, when it writes the sources and the config.
After that the plugin runs every refresh without a model. So numbers must be computed by a
deterministic script or query, **never** made up by the model.

## Locations

| What | Where |
|---|---|
| Dashboard config | `~/.claude/bi-dash/dashboards.json` (written with defaults on first run, see below) |
| Source scripts (suggested) | `~/.claude/bi-dash/sources/<name>.py` |
| Script template | `templates/dash_source.py` in this skill's folder |
| Realtime bridge | `{PLUGIN}/bridges/stream-bridge.mjs` (WebSocket / gRPC / command / stdin) |
| Example transform | `{PLUGIN}/examples/crypto-binance.mjs` (BTC/ETH/SOL: price, order book, candles + EMA 7/20/100) |
| Your own transforms (suggested) | `~/.claude/bi-dash/streams/<name>.mjs` |
| Plugin source | the plugin folder (`hooks/`, `bridges/`, `examples/`, `types/index.d.ts`) |

`{PLUGIN}` is the plugin folder. Find it with `claude plugin list`: for a folder install it prints
"Read from:" followed by the folder; for a marketplace install it is the plugin cache folder.

**First run.** If `dashboards.json` does not exist, the plugin writes `{"dashboards": []}`: nothing runs and
nothing connects to the network until a dashboard is added. The file is never overwritten once it exists.

**Demos.** `{PLUGIN}/demo/dashboards.json` holds ready-made entries; copy one into the user's config as written
(keep `{PLUGIN}`, keep existing entries, never add one twice). The empty list in the pane also offers them as buttons.

| id | What | Source |
|---|---|---|
| `demo-price-history` | Daily BTC/ETH/SOL candles with EMA 7/20/100, fixed sample data | `file` → `{PLUGIN}/demo/price-history.json` (offline) |
| `demo-price-live` | Live BTC/ETH/SOL price, EMA trend, 1m candles, order book | `stream` → bridge + `examples/crypto-binance.mjs` |

For a history dashboard that fetches fresh daily candles, use a `process` source running
`node {PLUGIN}/examples/crypto-history.mjs` (one-shot; `--symbols`, `--interval`, `--show`).

## Workflow for adding a dashboard

1. **Ask if anything is unclear**: what data, which metrics, and how fresh it must be. Do not guess queries for important data.
2. **Write the source.** Usually a script that prints `dash/v1` to stdout. Start from
   `templates/dash_source.py` and save it in `~/.claude/bi-dash/sources/`.
3. **Run the script on its own** before touching the config:
   ```bash
   python3 -I ~/.claude/bi-dash/sources/<name>.py | python3 -m json.tool | head -50
   ```
   Make sure the exit code is 0, it finishes in under 30 seconds, and the numbers match the real
   source (check one or two).
4. **Add an entry** to `dashboards.json` (schema below). Validate with
   `python3 -m json.tool ~/.claude/bi-dash/dashboards.json`. Do not delete other entries.
5. **Reload**: click **↻ Reload** on the dashboard list page (re-reads the config and reloads every
   polled dashboard), or run `/dash reload`.
6. Ask the user to open the dashboard from the list and confirm it looks right.

## `dashboards.json` schema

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

- `id`: unique, lowercase letters and hyphens. The user's auto-reload choices are stored per `id`, so do not rename the `id` of a dashboard that is already in use.
- `refreshSec`: initial auto-reload interval while the dashboard is open. `0` = off, default `300`.
  The user's choice in the pane overrides this value.
- `refreshOnOpen`: reload every time the dashboard is opened. Default `true`. The user's choice in the pane also overrides this value.
- `sources`: run in order, and their widgets are concatenated. A failing source becomes a red note
  "Source failed: …" while the other sources are still drawn.
- `{HOME}` in `argv`, `cwd`, `path` and `url` is replaced with the home directory; `{PLUGIN}` is replaced with
  the plugin folder (for `bridges/` and `examples/`). There is no shell, so `~`, pipes and globs do not work.

### Source kinds

| `kind` | Fields | Expected output |
|---|---|---|
| `process` | `argv` (array), `cwd?`, `timeoutMs?` (default 30000) | stdout = `dash/v1` JSON, exit code 0 |
| `http` | `url`, `headers?` | body = `dash/v1` JSON, status 2xx |
| `file` | `path` | file contents = `dash/v1` JSON |
| `mcp` | `server`, `tool`, `args?`, `adapter?` | without adapter: the tool's text result = `dash/v1`; with adapter: the tool's JSON is converted by the adapter |
| `stream` | `argv`, `cwd?` | a long-running process that prints **one `dash/v1` JSON line per update** (see "Realtime sources") |

**Secrets**: never put tokens or passwords in `dashboards.json` (`headers` are stored as-is).
Let the script read secrets from a file outside the repo, an environment variable, or your secret manager,
and never print them to the output.

## `dash/v1` format

```json
{ "schema": "dash/v1", "generatedAt": 1792976321265, "widgets": [ ... ] }
```

Every widget may have `group` (section title; sections appear in order of first occurrence),
`title`, `sub` (small text underneath) and `status`.

| `type` | Required fields | Rendering |
|---|---|---|
| `kpi` | `value` (string, already formatted: `"$186.44"`, `"1,204"`) | big number card |
| `gauge` | `percent` (0-100 or `null`) | half circle (text bar in the terminal) |
| `bar` | `items: [{label, value}]`, `unit?` (`"$"`, `"%"`, etc.) | horizontal bars, at most 12 items |
| `line` | `points: [{label, value}]`, `unit?` | line + area, x-axis labels at start/middle/end |
| `table` | `columns: string[]`, `rows: (string\|number)[][]` | text table, 20 rows shown; **⤓ CSV** / **⤓ XLSX** export every row. Keep numbers as numbers so they stay numeric in XLSX |
| `note` | `text` | one line colored by status |
| `candles` | `candles: [{label, o, h, l, c}]`, `overlays?: [{name, values: (number\|null)[], color?}]` | candlesticks + overlay lines (e.g. EMA) and a last-price line; a sparkline in the terminal |
| `orderbook` | `bids: [[price, qty]]`, `asks: [[price, qty]]` (best first) | 10 levels per side with cumulative depth bars + spread |

`overlays[].values` is aligned with `candles` (same length); `null` = no value yet (e.g. the first 99 candles of an EMA100).

Wide charts (`bar`, `line`, `candles`, `orderbook`) are drawn as **images that stretch to the pane width**.
There is no hover tooltip, so any number the reader needs must be written on the chart or in another
widget: the last value appears in the legend and price label, and anything else can go in `sub` or a `kpi`.

`status`: `ok` (green), `warn` (yellow), `bad` (red, counted in the "● N red" counter on the list page
and on the Dashboard button), `info` (neutral). Use `bad` only for things that need action.
If everything is red the counter means nothing. For red that is a **state, not an alarm**
(price down, bearish trend), add `"alert": false`: the widget stays red but is not counted.

Cards (`kpi`, `gauge`) in the same group are laid out side by side and wrap to new rows. Charts and tables stack below them.

## Rules for source scripts

- **Deterministic and read-only**: SELECT/GET only. Never write, delete or trigger actions.
  The script runs repeatedly without supervision.
- **Fast**: under 30 seconds. Do heavy aggregation in the database or BI tool, not in the script.
- **Fail politely**: catch errors and emit a `note` widget with status `bad` and a short message
  (the template already does this). Never print a stack trace that could contain secrets.
- **Clear units and formats**: `kpi.value` is an already-formatted string; `bar`/`line` use raw numbers + `unit`.
- **State where the data comes from** in `sub` when useful (e.g. "estimate", "data from 5 min ago"), so the user knows how fresh it is.
- Python: run with `python3 -I` and use only the standard library where possible, so nothing depends on a virtualenv.

## MCP sources and adapters

An `mcp` source can only call MCP servers that are **connected in the Claude session**. Most MCP tools
(Metabase, Postgres, etc.) do not return `dash/v1`, so there are two options:

1. **Recommended**: a `process` script that calls the API/database directly and emits `dash/v1`.
   It keeps working while the MCP server is disconnected and can be tested in a shell.
2. **Adapter**: add a function to `ADAPTERS` in `hooks/sources.ts` in the plugin source, then use
   `"adapter": "<name>"` in the config. The existing adapter is `claude-usage` (for
   `ccd_session_mgmt` / `get_usage`). After changing code, follow "Changing the plugin" below.

## Realtime sources (`stream`)

A `stream` source is a **long-running** process that prints one `dash/v1` JSON line on every update.
The pane draws the last line. Rules:

- The process runs only **while the pane is open and that dashboard is being viewed**. Going back to the list or
  closing the pane stops it, so no connection is left hanging in the background.
- If the process exits, the pane shows "Stream stopped (…). Retrying in N s." and starts it again (1 s delay, doubling up to 30 s).
- The header shows **● live** while the last line arrived less than 10 seconds ago.
- A dashboard that contains only streams has no Refresh button and no auto-reload setting. `stream` sources
  and regular sources can be mixed in one dashboard; widget order follows the order of `sources`.
- Do not send more than about 1 update per second. The pane redraws on every line.

### stream-bridge

`{PLUGIN}/bridges/stream-bridge.mjs` (Node 24, no dependencies) turns a realtime source into that format,
with automatic reconnect and throttling (`--throttle-ms`, default 1000, minimum 100):

```bash
# WebSocket (headers and subscribe messages are optional)
node stream-bridge.mjs --transform t.mjs --ws wss://host/stream [--header 'Authorization: Bearer …'] [--send '{"op":"subscribe"}']
# gRPC server stream (needs grpcurl; run with -format json)
node stream-bridge.mjs --transform t.mjs --grpc -- -plaintext localhost:50051 pkg.Service/Watch
# Any command that keeps printing JSON (NDJSON or concatenated pretty-printed JSON)
node stream-bridge.mjs --transform t.mjs --cmd -- kubectl get pods -w -o json
# JSON messages on stdin
some-producer | node stream-bridge.mjs --transform t.mjs --stdin
```

Without `--transform`, messages that already contain `widgets` are passed through unchanged. A **transform** is an ESM module:

| Export | When | What it does |
|---|---|---|
| `init(ctx)` | once before connecting (async; retried every 5 s on failure) | fetch history with `ctx.fetchJson(url)` |
| `url(ctx)` | before each WS connection | the WebSocket URL (overrides `--ws`) |
| `subscribe(ctx)` | after the WS connects | the message(s) to send (object/array/string) |
| `onMessage(msg, ctx)` | every JSON message | update `ctx.state`; return `false` if nothing changed |
| `render(ctx)` | at most once per throttle interval, if something changed | array of widgets |

`ctx = { args, state, fetchJson, log }`; `args` comes from `--arg k=v`. `log` writes to stderr (the last stderr
line is shown in the "Stream stopped" note). Compute numbers in the transform deterministically.

Example config (the `demo-price-live` entry from `{PLUGIN}/demo/dashboards.json`, with the optional arguments):

```json
{ "id": "demo-price-live", "title": "Demo · Live prices (BTC/ETH/SOL)", "sources": [{ "kind": "stream", "argv": [
  "node", "{PLUGIN}/bridges/stream-bridge.mjs", "--transform", "{PLUGIN}/examples/crypto-binance.mjs",
  "--arg", "symbols=BTCUSDT,ETHUSDT,SOLUSDT", "--arg", "interval=1m", "--arg", "show=60" ] }] }
```

Test a transform in a shell before adding it to the config. It should print a JSON line every few seconds
(stop with Ctrl-C):

```bash
node <plugin-folder>/bridges/stream-bridge.mjs --transform ~/.claude/bi-dash/streams/<name>.mjs --ws <url> | head -3 | cut -c1-300
```

Secrets (WS/gRPC tokens) are read by the transform from a file or environment variable, not written in `dashboards.json`.

## Auto-reload

- Applies to polled sources (`process`, `http`, `file`, `mcp`); `stream` is always live.
- Runs only **while the pane is open and that dashboard is the one being viewed**. The list page loads nothing,
  except when the user presses **↻ Reload**.
- The check runs every 15 seconds, so the smallest sensible interval is 30 seconds.
- A dashboard that has never been loaded is loaded once when opened, even if both auto-reload and reload-on-open are off.
- The pane settings (Auto-reload: Off / 30 s / 1 min / 5 min / 15 min / 1 h, and Reload on open: ON/OFF) are saved in the plugin
  store, apply per `id`, and persist across sessions. To go back to the config's values, pick the same values the config has.
- Do not set a short interval for expensive sources (heavy queries, paid APIs). The pane does not rate-limit them.

## Troubleshooting

| Symptom | Common cause | Check |
|---|---|---|
| Note "Source failed: … exited with code 1: …" | script error | run its argv in a shell |
| `not dash/v1: no "widgets" key` | output is not JSON or has no `widgets` key | `… \| python3 -m json.tool` |
| "HTTP 4xx/5xx" | wrong URL or auth | `curl -s -o /dev/null -w '%{http_code}' <url>` |
| MCP error / unknown adapter | server not connected in this session / wrong adapter name | MCP list in the session; names in `ADAPTERS` |
| Pane shows a config error | broken JSON or empty `dashboards` | `python3 -m json.tool ~/.claude/bi-dash/dashboards.json` |
| Pane does not appear in Desktop | the slash command is not forwarded | click the **Dashboard** button above the prompt |
| No charts in the terminal | the terminal cannot draw SVG | expected: gauge becomes a text bar, line/candles become a sparkline, orderbook becomes text |
| "Connecting stream…" never goes away | the process has not printed a `dash/v1` line yet (if `ps aux \| grep stream-bridge` is empty, the process never started) | run its argv in a shell and read stdout/stderr; make sure the plugin is up to date |
| Chart is narrower than the pane | the Svg is drawn with `isInteractive` (Desktop gives it a fixed width) | do not use `isInteractive` for wide charts |
| "Stream stopped (…). Retrying in N s." keeps repeating | the process keeps exiting (wrong URL, `node`/`grpcurl` not on PATH, transform error) | the text in parentheses is the last stderr line |
| "Stream failed: …" | the stream process could not be started or read | run its argv in a shell and read the error |
| "● N red" always on because a price fell | market widgets have status `bad` | add `"alert": false` |

The bridge itself prints a note above the widgets: "Connecting…" while it opens the connection, and
"Disconnected (…). Reconnecting in N s." while it retries after a drop.

## Export

- **⤓ PDF** in the dashboard header saves the whole dashboard; **⤓ CSV** and **⤓ XLSX** on each table save that table
  with every row. Everything goes to `~/Downloads/bi-dash/`, and the saved path shows under the title with **Show file**.
- PDF needs a Chrome, Chromium, Edge or Brave; without one the page is saved as `.html` (print it from a browser).
  `BI_DASH_BROWSER` picks the executable. XLSX and PDF run `bridges/export.mjs`, so `node` 18+ must be on `PATH`.
- If a user wants data exported, prefer a `table` widget with full rows over many KPI cards: only tables get CSV/XLSX.

## Changing the plugin (code)

The source is the plugin folder (see "Locations"). After changing code:

```bash
cd <plugin-folder> && claude plugin validate . && claude plugin test . && node --test tests/bridge/export.spec.mjs
```

Optionally type-check with `tsc -p .` as well.

Rules when changing the pane code:

- **Do not rely on `isPlaced` from `$.ui.open`** to decide whether the pane is open. A pane that opens
  automatically can answer `isPlaced: false` and still appear later without any notification, which leaves
  streams that never start. Use the `ui.render` hook of the Pane instead: if it is running, the pane is open.
- **An `Svg` with `isInteractive` has a fixed size in Desktop**, whereas a plain Svg (image) stretches to fill the pane.
  `chartW` only sets the proportions and the text size.
- In tests, a mock hook may only call `$.noun` values that the plugin's own modules also call (for example, not
  `$.clock`). The mocked `process.spawn` result has the shape `{ value: { code, signal } }`. Mounting `AbovePrompt`
  needs a mocked `ui.render` hook that returns an element (not `null`). A mocked `process.run` gets
  `{ argv, init }`; the export's stdin is `e.init.stdin`.

Then bump `version` in `.claude-plugin/plugin.json` and `marketplace.json`, publish the change to your
marketplace, and update the installed copy:

```bash
claude plugin marketplace update ai-plugins
claude plugin update bi-dash@ai-plugins
```

Run `/reload-plugins` in sessions that are already open.
For visual changes, ask the user to check in Desktop: how it looks cannot be verified from tests alone.
