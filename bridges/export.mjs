#!/usr/bin/env node
// export: writes a dashboard table to .xlsx or a page to .pdf. One JSON request on stdin,
// exactly one JSON line on stdout (exit 0 on ok, 1 on failure). Diagnostics go to stderr.
//
//   echo '{"format":"xlsx","out":"/abs/data.xlsx","sheet":"Sales","columns":["A","B"],"rows":[["x",1]]}' | node export.mjs
//   echo '{"format":"pdf","out":"/abs/page.pdf","html":"<!doctype html>..."}' | node export.mjs
//   echo '{"format":"reveal","path":"/abs/page.pdf"}' | node export.mjs   (shows the file in the file manager)
//
// xlsx: a hand-written Office Open XML zip (one sheet, bold frozen header, filter, column widths).
// pdf:  a headless Chrome/Chromium/Edge/Brave prints the page (set BI_DASH_BROWSER to pick one).
//       Without a browser, or if printing fails, the HTML is saved next to `out` instead.
// Only Node built-ins are used.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { spawn, spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

const MAX_ZIP_BYTES = 3.5 * 1024 * 1024 * 1024
const MAX_ROWS = 1048575 // Excel's limit of 1048576 rows, minus the header
const MAX_COLS = 16384
const PDF_TIMEOUT_MS = 60000

// ---- XML helpers ------------------------------------------------------------------------

// Anything outside the XML 1.0 character set (control chars, lone surrogates, U+FFFE/FFFF).
const INVALID_XML = /[^\t\n\r -퟿-�\u{10000}-\u{10FFFF}]/gu

function xmlText(value) {
  return String(value)
    .replace(INVALID_XML, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function colName(index) { // 0 -> A, 25 -> Z, 26 -> AA
  let n = index + 1
  let s = ''
  while (n > 0) {
    const r = (n - 1) % 26
    s = String.fromCharCode(65 + r) + s
    n = Math.floor((n - 1) / 26)
  }
  return s
}

function sheetName(raw) {
  let name = typeof raw === 'string' ? raw : ''
  name = name.replace(/[[\]:*?/\\]/g, '').replace(INVALID_XML, '')
  name = name.slice(0, 31).replace(/^'+|'+$/g, '').trim()
  return name || 'Sheet1'
}

// ---- cells ------------------------------------------------------------------------------

function cellText(value) {
  if (typeof value === 'string') return value
  if (typeof value === 'object') return JSON.stringify(value)
  return String(value) // booleans, non-finite numbers
}

function cellXml(ref, value, bold) {
  if (value === null || value === undefined) return ''
  if (typeof value === 'number' && Number.isFinite(value)) return `<c r="${ref}"><v>${value}</v></c>`
  const text = cellText(value).slice(0, 32767) // Excel's per-cell limit
  const style = bold ? ' s="1"' : ''
  return `<c r="${ref}" t="inlineStr"${style}><is><t xml:space="preserve">${xmlText(text)}</t></is></c>`
}

function displayLength(value) {
  if (value === null || value === undefined) return 0
  const text = typeof value === 'number' ? String(value) : cellText(value)
  return Array.from(text).length
}

function buildSheet(columns, rows) {
  const width = rows.reduce((n, r) => Math.max(n, r.length), columns.length)
  const widths = []
  for (let c = 0; c < width; c++) {
    let longest = displayLength(columns[c])
    for (const row of rows) longest = Math.max(longest, displayLength(row[c]))
    widths.push(Math.min(60, Math.max(8, longest + 2)))
  }

  const lines = []
  let header = ''
  columns.forEach((value, c) => { header += cellXml(`${colName(c)}1`, value === null || value === undefined ? '' : value, true) })
  lines.push(`<row r="1">${header}</row>`)
  rows.forEach((row, i) => {
    const r = i + 2
    let cells = ''
    row.forEach((value, c) => { cells += cellXml(`${colName(c)}${r}`, value, false) })
    lines.push(`<row r="${r}">${cells}</row>`)
  })

  const lastRef = width > 0 ? `${colName(width - 1)}${rows.length + 1}` : 'A1'
  const cols = width > 0
    ? `<cols>${widths.map((w, c) => `<col min="${c + 1}" max="${c + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>`
    : ''
  const filter = width > 0 ? `<autoFilter ref="A1:${lastRef}"/>` : ''
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
    + '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
    + `<dimension ref="${width > 0 ? `A1:${lastRef}` : 'A1'}"/>`
    + '<sheetViews><sheetView workbookViewId="0">'
    + '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>'
    + '<selection pane="bottomLeft" activeCell="A2" sqref="A2"/>'
    + '</sheetView></sheetViews>'
    + '<sheetFormatPr defaultRowHeight="15"/>'
    + cols
    + `<sheetData>${lines.join('')}</sheetData>`
    + filter
    + '</worksheet>'
}

// ---- zip --------------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function dosDateTime(d) {
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1)
  const date = ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()
  return { time, date }
}

// files: [{ name, data: Buffer }] -> Buffer holding a complete zip archive
function buildZip(files) {
  const { time, date } = dosDateTime(new Date())
  const chunks = []
  const central = []
  let offset = 0
  for (const file of files) {
    const name = Buffer.from(file.name, 'utf8')
    const crc = crc32(file.data)
    const packed = zlib.deflateRawSync(file.data)

    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4) // version needed
    local.writeUInt16LE(0x0800, 6) // flags: UTF-8 names
    local.writeUInt16LE(8, 8) // deflate
    local.writeUInt16LE(time, 10)
    local.writeUInt16LE(date, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(packed.length, 18)
    local.writeUInt32LE(file.data.length, 22)
    local.writeUInt16LE(name.length, 26)
    local.writeUInt16LE(0, 28)
    chunks.push(local, name, packed)

    const entry = Buffer.alloc(46)
    entry.writeUInt32LE(0x02014b50, 0)
    entry.writeUInt16LE(20, 4) // version made by
    entry.writeUInt16LE(20, 6) // version needed
    entry.writeUInt16LE(0x0800, 8)
    entry.writeUInt16LE(8, 10)
    entry.writeUInt16LE(time, 12)
    entry.writeUInt16LE(date, 14)
    entry.writeUInt32LE(crc, 16)
    entry.writeUInt32LE(packed.length, 20)
    entry.writeUInt32LE(file.data.length, 24)
    entry.writeUInt16LE(name.length, 28)
    // extra length, comment length, disk number, internal and external attributes stay 0
    entry.writeUInt32LE(offset, 42)
    central.push(entry, name)

    offset += local.length + name.length + packed.length
    if (offset > MAX_ZIP_BYTES) throw new Error('the workbook is too large')
  }
  const centralSize = central.reduce((n, b) => n + b.length, 0)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(centralSize, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...chunks, ...central, end])
}

// ---- xlsx -------------------------------------------------------------------------------

const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'

function buildXlsx(req) {
  if (!Array.isArray(req.rows)) throw new Error('"rows" must be an array of arrays')
  const columns = req.columns === undefined ? [] : req.columns
  if (!Array.isArray(columns)) throw new Error('"columns" must be an array')
  if (req.rows.some((r) => !Array.isArray(r))) throw new Error('"rows" must be an array of arrays')
  if (req.rows.length > MAX_ROWS) throw new Error(`too many rows (max ${MAX_ROWS})`)
  const width = req.rows.reduce((n, r) => Math.max(n, r.length), columns.length)
  if (width > MAX_COLS) throw new Error(`too many columns (max ${MAX_COLS})`)

  const name = sheetName(req.sheet)
  const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z')
  const parts = {
    '[Content_Types].xml': XML_HEAD
      + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
      + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
      + '<Default Extension="xml" ContentType="application/xml"/>'
      + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
      + '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
      + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
      + '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>'
      + '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>'
      + '</Types>',
    '_rels/.rels': XML_HEAD
      + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
      + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
      + '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>'
      + '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>'
      + '</Relationships>',
    'xl/workbook.xml': XML_HEAD
      + '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
      + `<sheets><sheet name="${xmlText(name)}" sheetId="1" r:id="rId1"/></sheets>`
      + '</workbook>',
    'xl/_rels/workbook.xml.rels': XML_HEAD
      + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
      + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>'
      + '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
      + '</Relationships>',
    'xl/worksheets/sheet1.xml': buildSheet(columns, req.rows),
    'xl/styles.xml': XML_HEAD
      + '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
      + '<fonts count="2">'
      + '<font><sz val="11"/><name val="Calibri"/></font>'
      + '<font><b/><sz val="11"/><name val="Calibri"/></font>'
      + '</fonts>'
      + '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>'
      + '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
      + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
      + '<cellXfs count="2">'
      + '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
      + '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>'
      + '</cellXfs>'
      + '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>'
      + '</styleSheet>',
    'docProps/core.xml': XML_HEAD
      + '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">'
      + `<dc:title>${xmlText(name)}</dc:title>`
      + `<dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created>`
      + `<dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified>`
      + '</cp:coreProperties>',
    'docProps/app.xml': XML_HEAD
      + '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">'
      + '<Application>bi-dash</Application>'
      + '</Properties>',
  }
  return buildZip(Object.entries(parts).map(([n, xml]) => ({ name: n, data: Buffer.from(xml, 'utf8') })))
}

function exportXlsx(req) {
  const zip = buildXlsx(req)
  fs.mkdirSync(path.dirname(req.out), { recursive: true })
  fs.writeFileSync(req.out, zip)
  return { ok: true, kind: 'xlsx', path: req.out }
}

// ---- pdf --------------------------------------------------------------------------------

function onPath(names) {
  const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean)
  for (const name of names) {
    for (const dir of dirs) {
      const file = path.join(dir, name)
      try {
        fs.accessSync(file, fs.constants.X_OK)
        if (fs.statSync(file).isFile()) return file
      } catch { /* keep looking */ }
    }
  }
  return null
}

function firstExecutable(files) {
  for (const file of files) {
    try {
      fs.accessSync(file, fs.constants.X_OK)
      return file
    } catch { /* keep looking */ }
  }
  return null
}

// Returns the path of a Chromium-family browser, or null.
export function findBrowser() {
  if (process.env.BI_DASH_BROWSER) return process.env.BI_DASH_BROWSER
  if (process.platform === 'darwin') {
    const apps = ['Google Chrome', 'Chromium', 'Microsoft Edge', 'Brave Browser']
    const roots = ['/Applications', path.join(os.homedir(), 'Applications')]
    return firstExecutable(roots.flatMap((root) => apps.map((a) => path.join(root, `${a}.app`, 'Contents', 'MacOS', a))))
  }
  if (process.platform === 'win32') {
    const roots = [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean)
    const rels = [['Google', 'Chrome', 'Application', 'chrome.exe'], ['Microsoft', 'Edge', 'Application', 'msedge.exe']]
    return firstExecutable(roots.flatMap((root) => rels.map((rel) => path.join(root, ...rel))))
  }
  return onPath(['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'brave-browser'])
}

function saveHtml(req, note) {
  const { dir, name } = path.parse(req.out)
  const file = path.join(dir, `${name}.html`)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(file, req.html)
  return { ok: true, kind: 'html', path: file, note }
}

function printToPdf(browser, htmlFile, userDir, out) {
  const startedAt = Date.now()
  const r = spawnSync(browser, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    `--user-data-dir=${userDir}`,
    '--no-pdf-header-footer',
    '--run-all-compositor-stages-before-draw',
    '--virtual-time-budget=3000',
    `--print-to-pdf=${out}`,
    pathToFileURL(htmlFile).href,
  ], { timeout: PDF_TIMEOUT_MS, killSignal: 'SIGKILL', stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true })

  if (r.error) {
    if (r.error.code === 'ETIMEDOUT') return 'timed out after 60 s'
    return `could not run the browser: ${r.error.code || r.error.message}`
  }
  const tail = r.stderr ? r.stderr.toString('utf8').trim().split('\n').pop().slice(0, 120) : ''
  let stat
  try { stat = fs.statSync(out) } catch { return `no PDF produced${r.status ? ` (exit ${r.status})` : ''}${tail ? `: ${tail}` : ''}` }
  if (stat.size === 0 || stat.mtimeMs < startedAt - 2000) return 'no PDF produced'
  const head = Buffer.alloc(4)
  const fd = fs.openSync(out, 'r')
  try { fs.readSync(fd, head, 0, 4, 0) } finally { fs.closeSync(fd) }
  if (head.toString('latin1') !== '%PDF') return 'the output is not a PDF'
  return null
}

function exportPdf(req) {
  if (typeof req.html !== 'string') throw new Error('"html" must be a string')
  const browser = findBrowser()
  if (!browser) {
    return saveHtml(req, 'No Chrome, Chromium or Edge found: saved the page as HTML. Open it in a browser and use Print > Save as PDF.')
  }

  const made = [] // the temp dirs this run created, and the only things it removes
  try {
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bi-dash-export-'))
    made.push(workDir)
    const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bi-dash-profile-'))
    made.push(userDir)
    const htmlFile = path.join(workDir, 'page.html')
    fs.writeFileSync(htmlFile, req.html)
    fs.mkdirSync(path.dirname(req.out), { recursive: true })

    const problem = printToPdf(browser, htmlFile, userDir, req.out)
    if (problem) {
      process.stderr.write(`export: ${problem}\n`)
      return saveHtml(req, `PDF conversion failed (${problem}): saved the page as HTML. Open it in a browser and use Print > Save as PDF.`)
    }
    return { ok: true, kind: 'pdf', path: req.out }
  } finally {
    for (const dir of made) {
      try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* best effort */ }
    }
  }
}

// ---- reveal -----------------------------------------------------------------------------

// Shows an exported file in Finder / Explorer / the file manager; does not wait for it.
function reveal(req) {
  if (typeof req.path !== 'string' || !path.isAbsolute(req.path)) throw new Error('"path" must be an absolute path')
  if (!fs.existsSync(req.path)) throw new Error('the file is no longer there')
  const [cmd, args] =
    process.platform === 'darwin'
      ? ['open', ['-R', req.path]]
      : process.platform === 'win32'
        ? ['explorer.exe', [`/select,${req.path}`]]
        : ['xdg-open', [path.dirname(req.path)]]
  const child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true })
  child.on('error', () => { /* no file manager: nothing else to do */ })
  child.unref()
  return { ok: true, kind: 'reveal', path: req.path }
}

// ---- main -------------------------------------------------------------------------------

function run(input) {
  let req
  try { req = JSON.parse(input) } catch { throw new Error('stdin is not valid JSON') }
  if (!req || typeof req !== 'object' || Array.isArray(req)) throw new Error('the request must be a JSON object')
  if (req.format === 'reveal') return reveal(req)
  if (typeof req.out !== 'string' || !req.out) throw new Error('"out" is required')
  if (!path.isAbsolute(req.out)) throw new Error('"out" must be an absolute path')
  if (req.format === 'xlsx') return exportXlsx(req)
  if (req.format === 'pdf') return exportPdf(req)
  throw new Error('"format" must be "xlsx", "pdf" or "reveal"')
}

function readStdin() {
  return new Promise((resolve, reject) => {
    const chunks = []
    process.stdin.on('data', (c) => chunks.push(c))
    process.stdin.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    process.stdin.on('error', reject)
  })
}

async function main() {
  let result
  try {
    result = run(await readStdin())
  } catch (e) {
    result = { ok: false, error: e && e.message ? e.message : String(e) }
  }
  process.stdout.write(`${JSON.stringify(result)}\n`, () => process.exit(result.ok ? 0 : 1))
}

function isEntry() {
  try { return import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href } catch { return false }
}

if (isEntry()) main()
