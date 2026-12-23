// Isolated data-directory fixtures and Excel workbook generators for browser E2E.
// The repository's data/ directory is only ever READ (copied) — never opened for writing.
import {
  cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync,
} from 'node:fs'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { createRequire } from 'node:module'
import { DatabaseSync } from 'node:sqlite'
import { QA_TMP_DIR, ROOT } from './config.mjs'

const require = createRequire(resolve(ROOT, 'package.json'))
const XLSX = require('xlsx')

/**
 * E2E baseline data source (read-only, copied per profile):
 *   - default: repository `data/` (legacy runs only; live data is NOT the old v2 baseline anymore)
 *   - override: `QA_LEGACY_DATA_DIR` → an isolated baseline directory (auth-platform.db + audit-archives/),
 *     typically `.qa/tmp/e2e-baseline-source` rebuilt from `data/backups/pre-migration-v2-*.db`.
 * `snapshotOriginalData()`, `prepareIsolatedData()` and `DATA-01` all use this single source.
 */
export const LEGACY_DATA_DIR = process.env.QA_LEGACY_DATA_DIR ? resolve(process.env.QA_LEGACY_DATA_DIR) : resolve(ROOT, 'data')

/** sha256 + size/mtime snapshot of the repository's original data files (read-only proof). */
export function snapshotOriginalData() {
  const out = {}
  const add = (file) => {
    if (!existsSync(file)) return
    const buf = readFileSync(file)
    out[file.replaceAll('\\', '/')] = {
      size: buf.length,
      sha256: createHash('sha256').update(buf).digest('hex'),
    }
  }
  for (const name of ['auth-platform.db', 'auth-platform.db-wal', 'auth-platform.db-shm']) {
    add(resolve(LEGACY_DATA_DIR, name))
  }
  const archives = resolve(LEGACY_DATA_DIR, 'audit-archives')
  if (existsSync(archives)) {
    for (const name of readdirSync(archives)) {
      const file = resolve(archives, name)
      if (statSync(file).isFile() && (name.endsWith('.db') || name.endsWith('.db-wal') || name.endsWith('.db-shm'))) add(file)
    }
  }
  return out
}

export function compareSnapshots(before, after) {
  const changed = []
  const keys = new Set([...Object.keys(before), ...Object.keys(after)])
  for (const key of keys) {
    const a = before[key]
    const b = after[key]
    if (!a || !b) changed.push({ file: key, change: !a ? 'created' : 'deleted' })
    else if (a.sha256 !== b.sha256 || a.size !== b.size) changed.push({ file: key, change: 'modified', beforeSize: a.size, afterSize: b.size })
  }
  return { unchanged: changed.length === 0, changed }
}

/**
 * Prepare an isolated data directory under .qa/tmp/<runId>/<name>/data.
 * @param {object} opts
 * @param {string} opts.runId
 * @param {string} opts.name
 * @param {'legacy'|'empty'} [opts.source='legacy']  legacy = copy of data/ (plus archives/wal); empty = brand new DB
 */
export function prepareIsolatedData({ runId, name, source = 'legacy' }) {
  const base = resolve(QA_TMP_DIR, runId, name)
  const dataDir = resolve(base, 'data')
  rmSync(base, { recursive: true, force: true })
  mkdirSync(dataDir, { recursive: true })
  const copied = []
  if (source === 'legacy') {
    for (const file of ['auth-platform.db', 'auth-platform.db-wal', 'auth-platform.db-shm']) {
      const from = resolve(LEGACY_DATA_DIR, file)
      if (existsSync(from)) {
        cpSync(from, resolve(dataDir, file))
        copied.push(file)
      }
    }
    const archives = resolve(LEGACY_DATA_DIR, 'audit-archives')
    if (existsSync(archives)) {
      cpSync(archives, resolve(dataDir, 'audit-archives'), { recursive: true })
      copied.push('audit-archives/')
    }
    if (!copied.includes('auth-platform.db')) throw new Error(`Legacy data DB not found at ${LEGACY_DATA_DIR}/auth-platform.db`)
  }
  return {
    base, dataDir, runId, name, source, copied,
    cleanup: () => { try { rmSync(base, { recursive: true, force: true }) } catch { /* ignore */ } },
  }
}

/** Read-only sample lookup from an isolated copy of the legacy DB (before the app migrates it). */
export function pickLegacySamples(dataDir) {
  const dbPath = resolve(dataDir, 'auth-platform.db')
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    const available = db.prepare("SELECT id, pid, did, license FROM auth_codes WHERE status='available' AND pid != '' AND did != '' ORDER BY id LIMIT 1").get() || null
    const assigned = db.prepare("SELECT id, pid, did, license FROM auth_codes WHERE status='assigned' AND pid != '' AND did != '' ORDER BY id DESC LIMIT 1").get() || null
    const counts = db.prepare('SELECT status, COUNT(*) AS c FROM auth_codes GROUP BY status').all()
    const pids = db.prepare('SELECT pid, COUNT(*) AS c FROM auth_codes GROUP BY pid ORDER BY c DESC, pid ASC').all()
    const actions = db.prepare('SELECT action, COUNT(*) AS c FROM audit_logs GROUP BY action ORDER BY c DESC').all()
    const importedLogs = db.prepare("SELECT COUNT(*) AS c FROM audit_logs WHERE action='imported'").get()?.c ?? 0
    const auditTotal = db.prepare('SELECT COUNT(*) AS c FROM audit_logs').get()?.c ?? 0
    return {
      available: available ? { ...available } : null,
      assigned: assigned ? { ...assigned } : null,
      counts: Object.fromEntries(counts.map((r) => [r.status, r.c])),
      pids: pids.map((r) => ({ ...r })),
      actions: actions.map((r) => ({ ...r })),
      importedLogs,
      auditTotal,
    }
  } finally {
    db.close()
  }
}

/**
 * Build .xlsx buffers from row objects (headers inferred from the first row / explicit header list).
 * Returns a Buffer; `headers` can force column order or produce an empty sheet.
 */
export function makeWorkbook(rows, { headers = null, sheetName = 'codes' } = {}) {
  const book = XLSX.utils.book_new()
  let sheet
  if (headers && (rows == null || rows.length === 0)) {
    sheet = XLSX.utils.aoa_to_sheet([headers])
  } else {
    sheet = XLSX.utils.json_to_sheet(rows, headers ? { header: headers } : undefined)
  }
  XLSX.utils.book_append_sheet(book, sheet, sheetName)
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' })
}

export function readWorkbook(bufferOrPath) {
  const source = Buffer.isBuffer(bufferOrPath) ? bufferOrPath : readFileSync(bufferOrPath)
  const book = XLSX.read(source, { type: 'buffer' })
  const sheetName = book.SheetNames[0]
  const sheet = book.Sheets[sheetName]
  const rows = XLSX.utils.sheet_to_json(sheet, { defval: '' })
  const headers = rows.length ? Object.keys(rows[0]) : []
  return { sheetNames: book.SheetNames, sheetName, headers, rows }
}

/**
 * Generate deterministic test workbooks in <qaTmpDir>/<runId>/fixtures/.
 * Expected import outcome (per current shared contract):
 *  - mergeA: 5 rows → 2 inserted, 3 skipped (file dupe, existing available, existing assigned)
 *  - mergeB (same batch): 2 rows → 1 inserted, 1 skipped (existing available)
 *  - pagination: 32 rows → 30 inserted, 2 skipped (file dupe + existing assigned)
 *  - noPid: did/license only, requires the page-level default PID
 *  - badMissingLicense: missing required column
 *  - badEmpty: header only / no data rows
 *  - badCorrupt: random bytes named .xlsx
 *  - badText: plain text named .txt
 */
export function buildImportFixtures({ runId, dataDir }) {
  const dir = resolve(QA_TMP_DIR, runId, 'fixtures')
  mkdirSync(dir, { recursive: true })
  const samples = pickLegacySamples(dataDir)
  if (!samples.available || !samples.assigned) throw new Error('Legacy fixture is missing an available/assigned sample record')

  const BATCH_MERGE = 'QA-E2E-合并批次'
  const BATCH_PAGE = 'QA-E2E-分页批次'
  const QA_PID = 'QA_E2E_PID'
  const QA_DEFAULT_PID = 'QA_E2E_DEFAULT_PID'
  const availableDid = String(samples.available.did)
  const availablePid = String(samples.available.pid)
  const assignedDid = String(samples.assigned.did)
  const assignedPid = String(samples.assigned.pid)

  const mergeA = [
    { pid: QA_PID, did: 'QA-DID-001', license: 'QA-LIC-001', model: 'QA-M1' },
    { pid: QA_PID, did: 'QA-DID-002', license: 'QA-LIC-002', model: 'QA-M2' },
    { pid: QA_PID, did: 'QA-DID-001', license: 'QA-LIC-FILE-DUP', model: 'QA-M1' },
    { pid: availablePid, did: availableDid, license: 'QA-LIC-DUP-AVAILABLE' },
    { pid: assignedPid, did: assignedDid, license: 'QA-LIC-DUP-ASSIGNED' },
  ]
  const mergeB = [
    { pid: QA_PID, did: 'QA-DID-003', license: 'QA-LIC-003', model: 'QA-M3' },
    { pid: QA_PID, did: 'QA-DID-002', license: 'QA-LIC-002-AGAIN', model: 'QA-M2' },
  ]
  const pageRows = []
  for (let i = 1; i <= 30; i += 1) {
    pageRows.push({ pid: QA_PID, did: `QA-PAGE-DID-${String(i).padStart(3, '0')}`, license: `QA-PAGE-LIC-${String(i).padStart(3, '0')}`, model: 'QA-PAGE' })
  }
  pageRows.push({ pid: QA_PID, did: `QA-PAGE-DID-001`, license: 'QA-PAGE-FILE-DUP', model: 'QA-PAGE' })
  pageRows.push({ pid: assignedPid, did: assignedDid, license: 'QA-PAGE-ASSIGNED-DUP' })

  const noPid = [
    { did: 'QA-NOPID-DID-001', license: 'QA-NOPID-LIC-001', model: 'QA-NOPID' },
    { did: 'QA-NOPID-DID-002', license: 'QA-NOPID-LIC-002', model: 'QA-NOPID' },
  ]
  // Dedicated file for IMP-10 (replace-file preview): 1 brand-new DID + 1 in-file duplicate.
  // Never imported, so it stays valid regardless of earlier imports in the import-write profile.
  const replaceRows = [
    { pid: QA_PID, did: 'QA-REPLACE-DID-001', license: 'QA-REPLACE-LIC-001', model: 'QA-REPLACE' },
    { pid: QA_PID, did: 'QA-REPLACE-DID-001', license: 'QA-REPLACE-LIC-002', model: 'QA-REPLACE' },
  ]

  const files = {}
  const put = (key, filename, buffer, meta = {}) => {
    const file = resolve(dir, filename)
    writeFileSync(file, buffer)
    files[key] = { path: file, filename, ...meta }
  }
  put('mergeA', 'import-merge-a.xlsx', makeWorkbook(mergeA), {
    kind: 'xlsx', expected: { totalRows: 5, validCount: 2, duplicateCount: 3 }, rows: mergeA,
  })
  put('mergeB', 'import-merge-b.xlsx', makeWorkbook(mergeB), {
    kind: 'xlsx', expected: { totalRows: 2, validCount: 1, duplicateCount: 1 }, rows: mergeB,
  })
  put('pagination', 'import-pagination.xlsx', makeWorkbook(pageRows), {
    kind: 'xlsx', expected: { totalRows: 32, validCount: 30, duplicateCount: 2 }, rows: pageRows,
  })
  put('replace', 'import-replace.xlsx', makeWorkbook(replaceRows), {
    kind: 'xlsx', expected: { totalRows: 2, validCount: 1, duplicateCount: 1 }, rows: replaceRows,
  })
  put('noPid', 'import-no-pid.xlsx', makeWorkbook(noPid), {
    kind: 'xlsx', expected: { totalRows: 2, validCount: 2, duplicateCount: 0 }, rows: noPid,
  })
  put('badMissingLicense', 'bad-missing-license.xlsx', makeWorkbook([{ pid: QA_PID, did: 'QA-BAD-DID-001' }]), { kind: 'xlsx' })
  put('badEmpty', 'bad-empty.xlsx', makeWorkbook([], { headers: ['pid', 'did', 'license'] }), { kind: 'xlsx' })
  put('badRowValues', 'bad-row-values.xlsx', makeWorkbook([
    { pid: QA_PID, did: 'QA-BAD-DID-001', license: '' },
    { pid: '', did: 'QA-BAD-DID-002', license: 'QA-BAD-LIC-002' },
  ]), { kind: 'xlsx', note: '第 2 行 license 为空；第 3 行 PID 为空 → 整单校验失败并给出 error list' })
  put('badCorrupt', 'bad-corrupt.xlsx', Buffer.from('this is not a real xlsx workbook\n'.repeat(10), 'utf8'), { kind: 'xlsx' })
  // Deliberately not a table (no commas/newlines): server preview must reject it; never a valid import.
  put('badText', 'bad-notes.txt', Buffer.from('这不是一个有效的授权码工作簿', 'utf8'), { kind: 'txt' })

  return {
    dir,
    files,
    batch: { merge: BATCH_MERGE, page: BATCH_PAGE },
    pids: { qa: QA_PID, defaultPid: QA_DEFAULT_PID },
    legacy: {
      available: { pid: availablePid, did: availableDid },
      assigned: { pid: assignedPid, did: assignedDid },
    },
    samples,
    expected: {
      mergeAggregate: {
        batchKey: BATCH_MERGE,
        runCount: 2,
        totalRows: 7,
        insertedCount: 3,
        skippedCount: 4,
        errorCount: 0,
      },
      page: { totalRows: 32, insertedCount: 30, skippedCount: 2, errorCount: 0 },
    },
  }
}

/** Make a local HTTP/HTTPS proxy-free "network offline" hook is handled in specs via page.route(). */
export { XLSX }
