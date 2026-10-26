// Tests for bridges/export.mjs. Run: node --test tests/bridge/export.spec.mjs
// (.spec.mjs on purpose: the plugin test runner only picks up *.test.* files.)

import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { findBrowser } from '../../bridges/export.mjs'

const SCRIPT = fileURLToPath(new URL('../../bridges/export.mjs', import.meta.url))

function scratch(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bi-dash-export-test-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function runExport(request, env = {}) {
  const input = typeof request === 'string' ? request : JSON.stringify(request)
  const r = spawnSync(process.execPath, [SCRIPT], { input, encoding: 'utf8', env: { ...process.env, ...env } })
  const lines = r.stdout.split('\n').filter(Boolean)
  assert.equal(lines.length, 1, `expected exactly one stdout line, got: ${JSON.stringify(r.stdout)}`)
  return { code: r.status, out: JSON.parse(lines[0]) }
}

const PY = [
  'import sys, json, zipfile',
  'from xml.dom.minidom import parseString',
  'z = zipfile.ZipFile(sys.argv[1])',
  'assert z.testzip() is None, "zip test failed"',
  'names = z.namelist()',
  'need = ["[Content_Types].xml", "_rels/.rels", "xl/workbook.xml", "xl/_rels/workbook.xml.rels",',
  '        "xl/worksheets/sheet1.xml", "xl/styles.xml", "docProps/core.xml", "docProps/app.xml"]',
  'for n in need: assert n in names, "missing " + n',
  'for n in names: parseString(z.read(n))',
  'print(json.dumps({"names": names, "sheet": z.read("xl/worksheets/sheet1.xml").decode("utf-8"),',
  '                  "workbook": z.read("xl/workbook.xml").decode("utf-8")}))',
].join('\n')

const hasPython = spawnSync('python3', ['-c', 'pass']).status === 0

function inspectXlsx(file) {
  const r = spawnSync('python3', ['-I', '-c', PY, file], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  return JSON.parse(r.stdout)
}

test('xlsx: valid zip with all parts, header, numbers', { skip: !hasPython && 'python3 not found' }, (t) => {
  const out = path.join(scratch(t), 'nested', 'dir', 'data.xlsx')
  const { code, out: res } = runExport({
    format: 'xlsx', out, sheet: 'Top products',
    columns: ['Product', 'Qty', 'Revenue'],
    rows: [['A', 3, 12.5], ['B', 'n/a', null], ['C', true, undefined]],
  })
  assert.equal(code, 0)
  assert.deepEqual(res, { ok: true, kind: 'xlsx', path: out })
  const x = inspectXlsx(out)
  assert.equal(x.names.length, 8)
  for (const h of ['Product', 'Qty', 'Revenue']) assert.ok(x.sheet.includes(`>${h}</t>`), h)
  assert.ok(x.sheet.includes('<v>12.5</v>'))
  assert.ok(x.sheet.includes('<v>3</v>'))
  assert.ok(x.sheet.includes('>true</t>'))
  assert.ok(!x.sheet.includes('r="C3"'), 'null cell must be omitted')
  assert.ok(x.sheet.includes('state="frozen"') && x.sheet.includes('ySplit="1"'))
  assert.ok(x.sheet.includes('<autoFilter ref="A1:C4"/>'))
  assert.ok(x.workbook.includes('name="Top products"'))
})

test('xlsx: more than 26 columns get correct refs', { skip: !hasPython && 'python3 not found' }, (t) => {
  const out = path.join(scratch(t), 'wide.xlsx')
  const columns = Array.from({ length: 30 }, (_, i) => `col${i}`)
  const { code, out: res } = runExport({ format: 'xlsx', out, columns, rows: [columns.map((_, i) => i)] })
  assert.equal(code, 0)
  assert.equal(res.ok, true)
  const x = inspectXlsx(out)
  for (const ref of ['Z1', 'AA1', 'AD1', 'AD2']) assert.ok(x.sheet.includes(`r="${ref}"`), ref)
  assert.ok(x.sheet.includes('<autoFilter ref="A1:AD2"/>'))
})

test('xlsx: special characters do not break the XML', { skip: !hasPython && 'python3 not found' }, (t) => {
  const out = path.join(scratch(t), 'special.xlsx')
  const { out: res } = runExport({
    format: 'xlsx', out, sheet: 'a<b>&"c"',
    columns: ['<&>"\'', 'ctl\u0001x'],
    rows: [['<&>"\'', 'a\u0001b\u0008c\tline\nbreak']],
  })
  assert.equal(res.ok, true)
  const x = inspectXlsx(out)
  assert.ok(x.sheet.includes('&lt;&amp;&gt;&quot;&apos;'))
  assert.ok(!x.sheet.includes('\u0001') && !x.sheet.includes('\u0008'))
  assert.ok(x.sheet.includes('ctlx') && x.sheet.includes('abc'))
})

test('xlsx: sheet name sanitizing', { skip: !hasPython && 'python3 not found' }, (t) => {
  const dir = scratch(t)
  const name = (sheet, file) => {
    const out = path.join(dir, file)
    assert.equal(runExport({ format: 'xlsx', out, sheet, columns: ['a'], rows: [] }).out.ok, true)
    return inspectXlsx(out).workbook
  }
  assert.ok(name('Q1: [Sales]/EU*?\\', 'a.xlsx').includes('name="Q1 SalesEU"'))
  assert.ok(name('x'.repeat(50), 'b.xlsx').includes(`name="${'x'.repeat(31)}"`))
  assert.ok(name('[]:*?', 'c.xlsx').includes('name="Sheet1"'))
  assert.ok(name(undefined, 'd.xlsx').includes('name="Sheet1"'))
})

test('pdf: falls back to HTML when the browser is missing', (t) => {
  const dir = scratch(t)
  const html = '<!doctype html><title>t</title><h1>Hello</h1>'
  const out = path.join(dir, 'sub', 'report.pdf')
  const { code, out: res } = runExport({ format: 'pdf', out, html }, { BI_DASH_BROWSER: '/nonexistent/browser' })
  assert.equal(code, 0)
  assert.equal(res.ok, true)
  assert.equal(res.kind, 'html')
  assert.equal(res.path, path.join(dir, 'sub', 'report.html'))
  assert.match(res.note, /saved the page as HTML/)
  assert.equal(fs.readFileSync(res.path, 'utf8'), html)
  assert.ok(!fs.existsSync(out))
})

const browser = findBrowser()
test('pdf: real conversion with a headless browser', { skip: !browser && 'no Chromium-family browser found' }, (t) => {
  const out = path.join(scratch(t), 'report.pdf')
  const { code, out: res } = runExport({ format: 'pdf', out, html: '<!doctype html><title>t</title><h1>Hello</h1><p>World</p>' })
  assert.equal(code, 0)
  if (res.kind === 'html') t.skip(`browser could not print here: ${res.note}`)
  assert.equal(res.kind, 'pdf')
  assert.equal(res.path, out)
  assert.equal(fs.readFileSync(out).subarray(0, 4).toString('latin1'), '%PDF')
})

test('bad input gives ok:false and exit code 1', (t) => {
  const dir = scratch(t)
  const cases = [
    'not json',
    '[]',
    { format: 'xlsx', rows: [] },
    { format: 'xlsx', out: 'relative/x.xlsx', columns: [], rows: [] },
    { format: 'csv', out: path.join(dir, 'x.csv') },
    { format: 'xlsx', out: path.join(dir, 'x.xlsx'), columns: ['a'], rows: 'nope' },
    { format: 'xlsx', out: path.join(dir, 'x.xlsx'), columns: ['a'], rows: [1] },
    { format: 'pdf', out: path.join(dir, 'x.pdf') },
  ]
  for (const c of cases) {
    const { code, out } = runExport(c)
    assert.equal(code, 1, JSON.stringify(c))
    assert.equal(out.ok, false)
    assert.equal(typeof out.error, 'string')
  }
})
