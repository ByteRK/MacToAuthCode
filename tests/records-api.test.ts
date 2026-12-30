import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import * as XLSX from 'xlsx'
import { buildApp } from '../server/app.js'
import type { AppConfig } from '../server/config.js'
import { Database } from '../server/db/database.js'
import { toLocalTimestamp, utcTimestamp } from '../server/domain/time.js'
import { AuthCodeRepository } from '../server/repositories/auth-code-repository.js'
import { AuditArchiveService } from '../server/services/audit-archive-service.js'
import { AuditService } from '../server/services/audit-service.js'
import { formatDuration, formatExportCell } from '../server/services/export-service.js'
import { RECORD_RESOURCES, recordSchemaResponse } from '../shared/record-config.js'
import { multipartBody, workbook } from './helpers/fixtures.js'

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) })
function tempDir(prefix = 'auth-records-test-') {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}
function configFor(dir: string, timeZone = 'Asia/Shanghai'): AppConfig {
  return { appName: 'test', host: '127.0.0.1', port: 8080, adminUser: 'admin', adminPassword: 'secret', operationPassword: 'operation-secret', dataDir: dir, databasePath: join(dir, 'db.sqlite'), publicDir: join(dir, 'public'), timeZone, importEnvironmentEnabled: true }
}
async function login(app: Awaited<ReturnType<typeof buildApp>>, config: AppConfig) {
  const response = await app.inject({ method: 'POST', url: '/api/admin/login', payload: { username: config.adminUser, password: config.adminPassword } })
  return response.headers['set-cookie'] as string
}
function readWorkbook(buffer: Buffer): { headers: string[]; rows: string[][] } {
  const book = XLSX.read(buffer, { type: 'buffer' })
  const matrix = XLSX.utils.sheet_to_json<unknown[]>(book.Sheets[book.SheetNames[0]], { header: 1, defval: '' })
  return { headers: (matrix[0] ?? []).map(String), rows: matrix.slice(1).map((row) => row.map((cell) => cell === null || cell === undefined ? '' : String(cell))) }
}
function objectRows(buffer: Buffer): Record<string, string>[] {
  const { headers, rows } = readWorkbook(buffer)
  return rows.map((row) => Object.fromEntries(headers.map((header, index) => [header, row[index] ?? ''])))
}
function ago(days: number, offsetSeconds = 0): string {
  return utcTimestamp(new Date(Date.now() - days * 86_400_000 + offsetSeconds * 1000))
}
function sha(path: string) { return createHash('sha256').update(readFileSync(path)).digest('hex') }
const sortKeyCheck = (items: { createdAt: string; numericId: number; key: string }[], direction: 'asc' | 'desc') => {
  const compare = (a: { createdAt: string; numericId: number; key: string }, b: { createdAt: string; numericId: number; key: string }) => {
    let order = a.createdAt.localeCompare(b.createdAt)
    if (order === 0) order = a.numericId - b.numericId
    if (order === 0) order = a.key.localeCompare(b.key)
    return direction === 'asc' ? order : -order
  }
  for (let index = 1; index < items.length; index++) {
    if (compare(items[index - 1], items[index]) > 0) throw new Error(`sort order violated at ${index}: ${JSON.stringify([items[index - 1], items[index]])}`)
  }
}

describe('records API — allocations, facets, schema and session', () => {
  async function setup() {
    const dir = tempDir()
    const config = configFor(dir)
    const db = new Database(config.databasePath, { dataDir: dir })
    const repo = new AuthCodeRepository(db)
    // P1: A1/A2 assigned, A3 available; P2: B1 assigned, B2 available; P3: C1 available only.
    repo.create({ pid: 'P1', did: 'DID-A1', license: 'LIC-A1', payload: { model: 'alpha', note: 'SPECIAL-PAYLOAD' }, sourceBatch: 'BATCH-A' })
    repo.create({ pid: 'P1', did: 'DID-A2', license: 'LIC-A2', payload: { model: 'alpha' }, sourceBatch: 'BATCH-A' })
    repo.create({ pid: 'P1', did: 'DID-A3', license: 'LIC-A3', payload: { model: 'alpha' }, sourceBatch: 'BATCH-A' })
    repo.create({ pid: 'P2', did: 'DID-B1', license: 'LIC-B1', payload: { model: 'beta' }, sourceBatch: 'BATCH-B' })
    repo.create({ pid: 'P2', did: 'DID-B2', license: 'LIC-B2', payload: { model: 'beta' }, sourceBatch: 'BATCH-B' })
    repo.create({ pid: 'P3', did: 'DID-C1', license: 'LIC-C1', payload: { model: 'gamma' }, sourceBatch: 'BATCH-C' })
    db.raw.prepare("UPDATE auth_codes SET status='assigned',assigned_mac=?,assigned_at=? WHERE did='DID-A1'").run('00:00:00:00:00:01', '2026-12-01 10:00:00')
    db.raw.prepare("UPDATE auth_codes SET status='assigned',assigned_mac=?,assigned_at=? WHERE did='DID-A2'").run('00:00:00:00:00:02', '2026-12-02 10:00:00')
    db.raw.prepare("UPDATE auth_codes SET status='assigned',assigned_mac=?,assigned_at=? WHERE did='DID-B1'").run('00:00:00:00:00:03', '2026-12-03 10:00:00')
    db.raw.prepare("INSERT INTO pid_metadata(pid,remark,updated_at) VALUES('P1','产品一',CURRENT_TIMESTAMP)").run()
    const app = await buildApp(config, db)
    const cookie = await login(app, config)
    return { dir, config, db, app, cookie, headers: { cookie } }
  }

  it('requires admin auth on every new endpoint and exposes schema/session', async () => {
    const { app, headers } = await setup()
    try {
      for (const url of [
        '/api/admin/record-schema',
        '/api/admin/records/allocations',
        '/api/admin/records/allocations/facets',
        '/api/admin/records/logs',
        '/api/admin/records/log-archives',
        '/api/admin/records/logs/archive-import-rows?archive=audit-2026-08.db&date=2026-08-26&message=x',
        '/api/admin/import-batches',
        '/api/admin/import-batches/1',
        '/api/admin/import-batches/1/rows',
        '/api/admin/imports/template',
        '/api/admin/exports/allocations',
        '/api/admin/exports/assigned',
        '/api/admin/exports/logs',
        '/api/admin/exports/pid-remarks',
      ]) {
        const response = await app.inject({ method: 'GET', url })
        expect(response.statusCode, url).toBe(401)
        expect(response.json()).toEqual({ success: false, message: '未登录或登录已失效' })
      }
      for (const url of ['/api/admin/imports/preview', '/api/admin/imports']) {
        // Same unauthenticated multipart shape the browser sends: auth must win before any parsing/validation.
        const multipart = multipartBody({ sourceBatch: 'QA-UNAUTH', defaultPid: '' })
        const response = await app.inject({ method: 'POST', url, headers: multipart.headers, payload: multipart.payload })
        expect(response.statusCode, url).toBe(401)
        expect(response.json()).toEqual({ success: false, message: '未登录或登录已失效' })
      }
      const session = await app.inject({ method: 'GET', url: '/api/admin/session', headers })
      expect(session.json()).toEqual({ success: true, data: { username: 'admin', permissions: ['*'], importEnvironmentEnabled: true, deploymentMode: 'normal', distributionEnabled: true } })

      const schema = await app.inject({ method: 'GET', url: '/api/admin/record-schema', headers })
      expect(schema.statusCode).toBe(200)
      expect(schema.json()).toEqual({ success: true, data: recordSchemaResponse() })
      expect(schema.json().data.resources.allocations.exportFields).toEqual(RECORD_RESOURCES.allocations.exportFields)

      // The old compatibility endpoints are gone: an authenticated request must get 404, never an old payload.
      const removedEndpoints: [string, string][] = [
        ['GET', '/api/admin/allocations'],
        ['GET', '/api/admin/logs'],
        ['GET', '/api/admin/log-archives'],
        ['GET', '/api/admin/pids/remarks/export'],
        ['POST', '/api/admin/import/preview'],
        ['POST', '/api/admin/import'],
        ['GET', '/api/admin/export/template'],
        ['GET', '/api/admin/export/assigned'],
        ['GET', '/api/admin/export/logs'],
      ]
      for (const [method, url] of removedEndpoints) {
        const response = await app.inject({ method: method as 'GET' | 'POST', url, headers })
        expect(response.statusCode, `${method} ${url}`).toBe(404)
        expect(response.json().success).not.toBe(true)
      }
    } finally { await app.close() }
  })

  it('lists only assigned records with exact filters, multi-field search, whitelisted sorting and correct pagination', async () => {
    const { app, headers } = await setup()
    try {
      const get = async (query: string) => {
        const response = await app.inject({ method: 'GET', url: `/api/admin/records/allocations?${query}`, headers })
        return { status: response.statusCode, body: response.json() }
      }
      // Default: assigned only, assigned_at DESC, id DESC, pidRemark attached.
      const defaults = await get('page=1&pageSize=20')
      expect(defaults.status).toBe(200)
      expect(defaults.body.success).toBe(true)
      expect(defaults.body.data).toMatchObject({ total: 3, page: 1, pageSize: 20 })
      expect(defaults.body.data.items.map((item: { did: string }) => item.did)).toEqual(['DID-B1', 'DID-A2', 'DID-A1'])
      expect(defaults.body.data.items[0]).toMatchObject({ pid: 'P2', pidRemark: '', status: 'assigned', assignedMac: '00:00:00:00:00:03', sourceBatch: 'BATCH-B' })
      expect(defaults.body.data.items[1]).toMatchObject({ pid: 'P1', pidRemark: '产品一', assignedAt: '2026-12-02 10:00:00', payload: { model: 'alpha', did: 'DID-A2', license: 'LIC-A2' } })
      for (const item of defaults.body.data.items) expect(item.status).toBe('assigned')

      // Pagination.
      const page1 = await get('page=1&pageSize=2')
      expect(page1.body.data).toMatchObject({ total: 3, page: 1, pageSize: 2 })
      expect(page1.body.data.items.map((item: { did: string }) => item.did)).toEqual(['DID-B1', 'DID-A2'])
      const page2 = await get('page=2&pageSize=2')
      expect(page2.body.data).toMatchObject({ total: 3, page: 2, pageSize: 2 })
      expect(page2.body.data.items.map((item: { did: string }) => item.did)).toEqual(['DID-A1'])
      const page5 = await get('page=5&pageSize=2')
      expect(page5.body.data).toMatchObject({ total: 3, page: 5, pageSize: 2 })
      expect(page5.body.data.items).toEqual([])
      expect((await get('page=-2&pageSize=2')).body.data.page).toBe(1)
      expect((await get('page=0&pageSize=0')).body.data).toMatchObject({ page: 1, pageSize: 20 })
      expect((await get('page=1&pageSize=999')).body.data.pageSize).toBe(100)
      expect((await get('page=abc&pageSize=xyz')).body.data).toMatchObject({ page: 1, pageSize: 20 })
      // snake_case query aliases were removed: page_size must not shrink the page.
      expect((await get('page_size=1')).body.data).toMatchObject({ page: 1, pageSize: 20, total: 3 })

      // Sorting: whitelist, ties broken by id in the same direction.
      expect((await get('sortBy=pid&sortDir=asc')).body.data.items.map((item: { id: number }) => item.id)).toEqual([1, 2, 4])
      expect((await get('sortBy=pid&sortDir=desc')).body.data.items.map((item: { id: number }) => item.id)).toEqual([4, 2, 1])
      expect((await get('sortBy=did&sortDir=asc')).body.data.items.map((item: { did: string }) => item.did)).toEqual(['DID-A1', 'DID-A2', 'DID-B1'])
      expect((await get('sortBy=did&sortDir=desc')).body.data.items.map((item: { did: string }) => item.did)).toEqual(['DID-B1', 'DID-A2', 'DID-A1'])
      expect((await get('sortBy=sourceBatch&sortDir=asc')).body.data.items.map((item: { sourceBatch: string }) => item.sourceBatch)).toEqual(['BATCH-A', 'BATCH-A', 'BATCH-B'])
      expect((await get('sortBy=assignedAt&sortDir=asc')).body.data.items.map((item: { did: string }) => item.did)).toEqual(['DID-A1', 'DID-A2', 'DID-B1'])
      expect((await get('sortBy=createdAt&sortDir=asc')).body.data.items.map((item: { id: number }) => item.id)).toEqual([1, 2, 4])
      expect((await get('sortBy=createdAt&sortDir=desc')).body.data.items.map((item: { id: number }) => item.id)).toEqual([4, 2, 1])

      // Exact pid / sourceBatch filters (unassigned PID returns nothing; partial sourceBatch is not a match).
      expect((await get('pid=P1')).body.data).toMatchObject({ total: 2 })
      expect((await get('pid=P2')).body.data.items.map((item: { did: string }) => item.did)).toEqual(['DID-B1'])
      expect((await get('pid=P3')).body.data).toMatchObject({ total: 0, items: [] })
      expect((await get('sourceBatch=BATCH-A')).body.data.items.map((item: { did: string }) => item.did)).toEqual(['DID-A2', 'DID-A1'])
      expect((await get('sourceBatch=BATCH-B')).body.data).toMatchObject({ total: 1 })
      expect((await get('sourceBatch=BATCH')).body.data).toMatchObject({ total: 0 })

      // Search covers pid, did, assigned_mac, payload_json and source_batch.
      expect((await get('search=SPECIAL-PAYLOAD')).body.data.items.map((item: { did: string }) => item.did)).toEqual(['DID-A1'])
      expect((await get('search=00:00:00:00:00:03')).body.data.items.map((item: { did: string }) => item.did)).toEqual(['DID-B1'])
      expect((await get('search=DID-A2')).body.data.items.map((item: { did: string }) => item.did)).toEqual(['DID-A2'])
      expect((await get('search=P2')).body.data.items.map((item: { did: string }) => item.did)).toEqual(['DID-B1'])
      expect((await get('search=BATCH-A')).body.data).toMatchObject({ total: 2 })
      expect((await get('search=alpha&pid=P1&sourceBatch=BATCH-A')).body.data).toMatchObject({ total: 2 })
      expect((await get('search=gamma')).body.data).toMatchObject({ total: 0 })
      expect((await get('search=100%')).body.data).toMatchObject({ total: 0 })

      // Invalid sort parameters are explicit 400 errors in the {success:false,message} envelope.
      for (const query of ['sortBy=id', 'sortBy=created_at', 'sortBy=concat', 'sortDir=up', 'sortDir=sideways']) {
        const invalid = await get(query)
        expect(invalid.status, query).toBe(400)
        expect(invalid.body).toMatchObject({ success: false })
        expect(typeof invalid.body.message).toBe('string')
        expect(invalid.body.message.length).toBeGreaterThan(0)
      }
    } finally { await app.close() }
  })

  it('returns facets with all PIDs/remarks and assigned-only batch counts', async () => {
    const { app, headers } = await setup()
    try {
      const response = await app.inject({ method: 'GET', url: '/api/admin/records/allocations/facets', headers })
      expect(response.statusCode).toBe(200)
      expect(response.json().success).toBe(true)
      const data = response.json().data
      expect(data.batches).toEqual([
        { sourceBatch: 'BATCH-A', count: 2 },
        { sourceBatch: 'BATCH-B', count: 1 },
      ])
      expect(data.pids.map((item: { pid: string }) => item.pid)).toEqual(['P1', 'P2', 'P3'])
      expect(data.pids.find((item: { pid: string }) => item.pid === 'P1')).toEqual({ pid: 'P1', remark: '产品一' })
      // P3 has only unassigned codes: it is not counted as a batch facet.
      expect(data.batches.some((item: { sourceBatch: string }) => item.sourceBatch === 'BATCH-C')).toBe(false)
    } finally { await app.close() }
  })
})

describe('config-driven export cell formats', () => {
  it('formats datetime/json/actionLabel/batchStatus/number/duration and text cells without losing empty values', () => {
    const field = (format: string) => ({ key: 'value', label: '值', format: format as never })
    // Stored UTC → configured display zone (Asia/Shanghai is UTC+8, crossing midnight).
    expect(formatExportCell('2026-12-23 16:00:00', field('datetime'), 'Asia/Shanghai')).toBe('2026-12-24 00:00:00')
    expect(formatExportCell('2026-12-23 16:00:00', field('datetime'), 'UTC')).toBe('2026-12-23 16:00:00')
    expect(formatExportCell(null, field('datetime'), 'Asia/Shanghai')).toBe('')
    expect(formatExportCell({ a: 1, b: 'x' }, field('json'), 'Asia/Shanghai')).toBe('{"a":1,"b":"x"}')
    expect(formatExportCell('{"raw":true}', field('json'), 'Asia/Shanghai')).toBe('{"raw":true}')
    expect(formatExportCell(null, field('json'), 'Asia/Shanghai')).toBe('')
    expect(formatExportCell('imported', field('actionLabel'), 'Asia/Shanghai')).toBe('导入批次')
    expect(formatExportCell('assigned', field('actionLabel'), 'Asia/Shanghai')).toBe('新分配')
    expect(formatExportCell('future_action', field('actionLabel'), 'Asia/Shanghai')).toBe('future_action')
    expect(formatExportCell('completed', field('batchStatus'), 'Asia/Shanghai')).toBe('已完成')
    expect(formatExportCell('partial', field('batchStatus'), 'Asia/Shanghai')).toBe('部分完成')
    expect(formatExportCell('failed', field('batchStatus'), 'Asia/Shanghai')).toBe('失败')
    expect(formatExportCell('legacy', field('batchStatus'), 'Asia/Shanghai')).toBe('历史导入')
    expect(formatExportCell('31', field('number'), 'Asia/Shanghai')).toBe(31)
    expect(formatExportCell(0, field('number'), 'Asia/Shanghai')).toBe(0)
    expect(formatExportCell('', field('number'), 'Asia/Shanghai')).toBe('')
    expect(formatExportCell(null, field('number'), 'Asia/Shanghai')).toBe('')
    expect(formatDuration(0)).toBe('0 ms')
    expect(formatDuration(123)).toBe('123 ms')
    expect(formatDuration(1234)).toBe('1.23 s')
    expect(formatDuration(null)).toBe('')
    expect(formatDuration('not-a-number')).toBe('not-a-number')
    expect(formatExportCell('文本', field('text'), 'Asia/Shanghai')).toBe('文本')
    expect(formatExportCell(null, field('text'), 'Asia/Shanghai')).toBe('')
  })
})

describe('records API — live logs, import batches and config-driven exports', () => {
  async function setup() {
    const dir = tempDir()
    const config = configFor(dir)
    const db = new Database(config.databasePath, { dataDir: dir })
    const app = await buildApp(config, db)
    const cookie = await login(app, config)
    const headers = { cookie }
    const post = async (url: string, payload: unknown) => app.inject({ method: 'POST', url, headers, payload: payload as never })
    const importFile = async (buffer: Buffer, fields: Record<string, string>, fileName: string) => {
      const multipart = multipartBody(fields, { name: fileName, buffer })
      return app.inject({ method: 'POST', url: '/api/admin/imports', headers: { ...headers, ...multipart.headers }, payload: multipart.payload })
    }

    // Regular admin audit events created through public APIs (created x2, updated x1, assigned x2).
    await post('/api/admin/codes', { pid: 'P1', did: 'P1-D1', license: 'L-P1-1', payload: { m: 'x' } })
    await post('/api/admin/codes', { pid: 'P2', did: 'P2-D2', license: 'L-P2-1', payload: { m: 'y' } })
    await app.inject({ method: 'PUT', url: '/api/admin/pids/P1/remark', headers, payload: { remark: '产品一' } })
    await app.inject({ method: 'POST', url: '/api/device/authorize', payload: { mac: '00:00:00:00:00:01', pid: 'P1' } })
    await app.inject({ method: 'POST', url: '/api/device/authorize', payload: { mac: '00:00:00:00:00:02', pid: 'P2' } })

    // Direct legacy-style audit rows with controlled timestamps, including one old raw imported row.
    const insertAudit = (action: string, entityType: string, pid: string | null, mac: string | null, did: string | null, message: string, snapshot: unknown, createdAt: string, clientIp: string | null = null) =>
      Number(db.raw.prepare('INSERT INTO audit_logs(action,entity_type,entity_id,pid,mac,did,client_ip,message,snapshot_json,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
        .run(action, entityType, null, pid, mac, did, clientIp, message, snapshot === null ? null : JSON.stringify(snapshot), createdAt).lastInsertRowid)
    const deletedAuditId = insertAudit('deleted', 'auth_code', 'P1', '00:00:00:00:00:09', 'D-OLD', '历史删除记录', { before: 1 }, ago(4))
    const updatedAuditId = insertAudit('updated', 'pid', 'P2', null, null, '历史备注更新', { after: 'x' }, ago(3))
    const exhaustedAuditId = insertAudit('exhausted', 'auth_code', 'P9', 'AA:AA:AA:AA:AA:AA', null, '授权码库存不足', null, ago(2), '10.0.0.9')
    const rawImportedAuditId = insertAudit('imported', 'auth_code', 'P1', null, 'D-OLD-IMP', '旧导入事件', null, ago(1))

    // Imports through the real multipart route (file name + actor + client IP come from the request).
    const first = workbook(Array.from({ length: 30 }, (_, index) => ({ pid: 'IMP-A', did: `IMP-A-${index}`, license: `LIC-IMP-${index}` })))
    const import1 = await importFile(first, { sourceBatch: 'MERGE-LOG' }, 'first.xlsx')
    expect(import1.statusCode).toBe(200)
    const second = workbook([
      { pid: 'IMP-A', did: 'IMP-A-30', license: 'LIC-IMP-30' },
      { pid: 'IMP-A', did: 'IMP-A-0', license: 'DUP' },
    ])
    const import2 = await importFile(second, { sourceBatch: 'MERGE-LOG', runKey: 'log-run-2' }, 'second.xlsx')
    expect(import2.statusCode).toBe(200)
    const third = workbook(Array.from({ length: 4 }, (_, index) => ({ pid: 'OTHER-PID', did: `OTHER-D-${index}`, license: `OTHER-L-${index}` })))
    const import3 = await importFile(third, { sourceBatch: 'OTHER' }, 'other.xlsx')
    expect(import3.statusCode).toBe(200)
    const bad = workbook([
      { pid: 'FAIL', did: 'F1', license: '' },
      { pid: 'FAIL', did: '', license: 'L' },
    ])
    const import4 = await importFile(bad, { sourceBatch: 'FAIL-IMP' }, 'bad.xlsx')
    expect(import4.statusCode).toBe(400)
    expect(import4.json()).toMatchObject({ success: false, message: '导入校验失败', errors: ['第 2 行：license 不能为空', '第 3 行：did 不能为空'] })

    const batches = (await app.inject({ method: 'GET', url: '/api/admin/import-batches?page=1&pageSize=20', headers })).json().data.items as { id: number; sourceBatch: string; status: string; insertedCount: number; skippedCount: number; errorCount: number; fileName: string; runCount: number; lastImportedAt: string; createdAt: string }[]
    const batchBySource = Object.fromEntries(batches.map((batch) => [batch.sourceBatch, batch])) as Record<string, typeof batches[number]>
    return { dir, config, db, app, cookie, headers, importFile, batches, batchBySource, auditIds: { deletedAuditId, updatedAuditId, exhaustedAuditId, rawImportedAuditId } }
  }

  it('aggregates imported rows into one row per batch with accurate totals and raw audit fields', async () => {
    const { app, db, headers, batchBySource, auditIds } = await setup()
    try {
      const response = await app.inject({ method: 'GET', url: '/api/admin/records/logs', headers })
      expect(response.statusCode).toBe(200)
      const page = response.json().data
      expect(page).toMatchObject({ page: 1, pageSize: 20, total: 11 })
      expect(page.refreshedAt).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)
      expect(page.items).toHaveLength(11)
      const kinds = page.items.filter((item: { kind: string }) => item.kind === 'import_batch')
      const audits = page.items.filter((item: { kind: string }) => item.kind === 'audit')
      expect(kinds).toHaveLength(3)
      expect(audits).toHaveLength(8)

      // One cumulative row per business batch; raw audit imported rows never appear.
      const merge = page.items.find((item: { key: string }) => item.key === `batch:${batchBySource['MERGE-LOG'].id}`)
      expect(merge).toMatchObject({
        kind: 'import_batch', action: 'imported', entityType: 'import_batch', entityId: batchBySource['MERGE-LOG'].id,
        pid: null, pidRemark: '', mac: null, did: null, clientIp: '127.0.0.1', snapshotJson: null,
        createdAt: batchBySource['MERGE-LOG'].lastImportedAt, sourceBatch: 'MERGE-LOG',
        message: '导入「MERGE-LOG」新增 31 · 跳过 1 · 失败 0',
      })
      expect(merge.batch).toMatchObject({
        id: batchBySource['MERGE-LOG'].id, batchKey: 'batch:MERGE-LOG', sourceBatch: 'MERGE-LOG', fileName: 'first.xlsx, second.xlsx',
        status: 'completed', legacy: false, runCount: 2, totalRows: 32, validCount: 31, insertedCount: 31, skippedCount: 1,
        duplicateCount: 1, errorCount: 0, actor: 'admin', clientIp: '127.0.0.1',
      })
      const failed = page.items.find((item: { sourceBatch: string | null }) => item.sourceBatch === 'FAIL-IMP')
      expect(failed).toMatchObject({ kind: 'import_batch', message: '导入「FAIL-IMP」新增 0 · 跳过 0 · 失败 2', entityId: batchBySource['FAIL-IMP'].id })
      expect(failed.batch).toMatchObject({ status: 'failed', totalRows: 2, insertedCount: 0, errorCount: 2, skippedCount: 0, runCount: 1 })
      expect(page.items.some((item: { message: string }) => item.message.includes('旧导入事件'))).toBe(false)
      expect(audits.every((item: { action: string }) => item.action !== 'imported')).toBe(true)
      // Raw imported audit rows (legacy raw + 4 per-run summaries) are not in the page but remain in audit_logs.
      expect((db.raw.prepare("SELECT COUNT(*) count FROM audit_logs WHERE action='imported'").get() as { count: number }).count).toBe(5)

      // Ordinary audit rows keep pidRemark/snapshot/entity fields.
      const deleted = page.items.find((item: { key: string }) => item.key === `audit:${auditIds.deletedAuditId}`)
      expect(deleted).toMatchObject({
        kind: 'audit', action: 'deleted', entityType: 'auth_code', entityId: null, pid: 'P1', pidRemark: '产品一', mac: '00:00:00:00:00:09',
        did: 'D-OLD', clientIp: null, message: '历史删除记录', snapshotJson: '{"before":1}', batch: null, numericId: auditIds.deletedAuditId,
      })
      const exhausted = page.items.find((item: { key: string }) => item.key === `audit:${auditIds.exhaustedAuditId}`)
      expect(exhausted).toMatchObject({ pid: 'P9', mac: 'AA:AA:AA:AA:AA:AA', clientIp: '10.0.0.9', message: '授权码库存不足', snapshotJson: null })
      expect(audits.find((item: { key: string }) => item.key === `audit:${auditIds.updatedAuditId}`)).toMatchObject({ action: 'updated', entityType: 'pid', pid: 'P2', message: '历史备注更新' })

      // The removed raw endpoint cannot be used to bypass the aggregation (authenticated request => 404).
      const removed = await app.inject({ method: 'GET', url: '/api/admin/logs?limit=100', headers })
      expect(removed.statusCode).toBe(404)
      expect(removed.json().success).not.toBe(true)
    } finally { await app.close() }
  })

  it('filters actions with imported semantics and searches audit fields, batch fields and batch rows', async () => {
    const { app, headers, batchBySource, auditIds } = await setup()
    try {
      const logs = async (query: string) => {
        const response = await app.inject({ method: 'GET', url: `/api/admin/records/logs?${query}`, headers })
        expect(response.statusCode, query).toBe(200)
        return response.json().data as { total: number; items: { key: string; kind: string; action: string; pid: string | null; sourceBatch: string | null; message: string; entityId: number | null; entityType: string }[] }
      }
      // actions filter: imported only joins the batch branch when explicitly included or when no filter is set.
      const onlyImported = await logs('actions=imported')
      expect(onlyImported.total).toBe(3)
      expect(onlyImported.items.every((item) => item.kind === 'import_batch' && item.action === 'imported')).toBe(true)
      expect(onlyImported.items.map((item) => item.sourceBatch).sort()).toEqual(['FAIL-IMP', 'MERGE-LOG', 'OTHER'])
      const onlyDeleted = await logs('actions=deleted')
      expect(onlyDeleted.total).toBe(1)
      expect(onlyDeleted.items[0]).toMatchObject({ kind: 'audit', action: 'deleted', key: `audit:${auditIds.deletedAuditId}` })
      const createdOnly = await logs('actions=created')
      expect(createdOnly.total).toBe(2)
      expect(createdOnly.items.every((item) => item.kind === 'audit' && item.action === 'created')).toBe(true)
      expect((await logs('actions=created,updated')).items.map((item) => item.action).sort()).toEqual(['created', 'created', 'updated', 'updated'])
      expect((await logs('actions=imported,deleted')).total).toBe(4)
      const mixed = await logs('actions=created,imported')
      expect(mixed.total).toBe(5)
      expect(mixed.items.filter((item) => item.kind === 'import_batch')).toHaveLength(3)
      expect(mixed.items.filter((item) => item.kind === 'audit')).toHaveLength(2)
      expect((await logs('actions=all')).total).toBe(11)
      // The singular `action` alias was removed: it is ignored (no filter) rather than selecting one action.
      expect((await logs('action=deleted')).total).toBe(11)
      expect((await logs('action=deleted')).items.map((item) => item.key)).toEqual((await logs('')).items.map((item) => item.key))
      expect((await logs('actions=does_not_exist')).total).toBe(0)

      // Search on audit: pid / mac / did / message / remark.
      const byRemark = await logs(`search=${encodeURIComponent('产品一')}`)
      expect(byRemark.total).toBe(4) // created(P1) + updated remark + assigned(P1) + deleted(P1)
      expect(byRemark.items.every((item) => item.kind === 'audit' && item.pid === 'P1')).toBe(true)
      expect((await logs('search=AA:AA:AA:AA:AA:AA')).items.map((item) => item.key)).toEqual([`audit:${auditIds.exhaustedAuditId}`])
      expect((await logs('search=D-OLD')).items.map((item) => item.key)).toEqual([`audit:${auditIds.deletedAuditId}`])
      expect((await logs('search=' + encodeURIComponent('库存不足'))).items.map((item) => item.key)).toEqual([`audit:${auditIds.exhaustedAuditId}`])
      expect((await logs('search=P2')).total).toBe(3) // created P2 + assigned P2 + updated pid remark P2
      expect((await logs('search=P2&actions=updated')).items.map((item) => item.key)).toEqual([`audit:${auditIds.updatedAuditId}`])
      expect((await logs('search=' + encodeURIComponent('旧导入事件'))).total).toBe(0)

      // Search on batches: source_batch / file_name / actor / rows pid + did.
      expect((await logs('search=MERGE-LOG')).items.map((item) => item.key)).toEqual([`batch:${batchBySource['MERGE-LOG'].id}`])
      expect((await logs('search=first.xlsx')).items.map((item) => item.key)).toEqual([`batch:${batchBySource['MERGE-LOG'].id}`])
      expect((await logs('search=other.xlsx')).items.map((item) => item.key)).toEqual([`batch:${batchBySource['OTHER'].id}`])
      expect((await logs('search=admin&actions=imported')).total).toBe(3) // every batch was imported by actor=admin
      // Row-level search finds the batch even though no per-row audit event exists.
      const byRowDid = await logs(`search=${encodeURIComponent('IMP-A-30')}`)
      expect(byRowDid.total).toBe(1)
      expect(byRowDid.items[0]).toMatchObject({ key: `batch:${batchBySource['MERGE-LOG'].id}`, kind: 'import_batch' })
      const byRowPid = await logs('search=OTHER-PID')
      expect(byRowPid.total).toBe(1)
      expect(byRowPid.items[0]).toMatchObject({ key: `batch:${batchBySource['OTHER'].id}` })
      // Search is applied per branch: a created-only filter cannot match a batch name through the audit branch.
      expect((await logs('search=MERGE-LOG&actions=created')).total).toBe(0)
      // Pagination + search total.
      const searchedPage = await logs('search=admin&actions=imported&page=2&pageSize=2')
      expect(searchedPage.total).toBe(3)
      expect(searchedPage.items).toHaveLength(1)
    } finally { await app.close() }
  })

  it('sorts and paginates live logs in SQL: deterministic comparator, page slices and asc/desc symmetry', async () => {
    const { app, headers } = await setup()
    try {
      const logs = async (query: string) => (await app.inject({ method: 'GET', url: `/api/admin/records/logs?${query}`, headers })).json().data as { total: number; page: number; pageSize: number; items: { createdAt: string; numericId: number; key: string }[] }
      const allDesc = await logs('page=1&pageSize=100')
      expect(allDesc.total).toBe(11)
      expect(allDesc.items).toHaveLength(11)
      sortKeyCheck(allDesc.items, 'desc')
      const allAsc = await logs('page=1&pageSize=100&sortDir=asc')
      expect(allAsc.items.map((item) => item.key)).toEqual([...allDesc.items.map((item) => item.key)].reverse())
      sortKeyCheck(allAsc.items, 'asc')
      // Earliest row is the old deleted audit record (direct row created 4 days ago).
      expect(allAsc.items[0]).toMatchObject({ kind: 'audit', action: 'deleted' })
      // Latest rows are the current imports/events (batch summaries included).
      expect(allDesc.items.some((item) => item.key.startsWith('batch:'))).toBe(true)

      // Paging must be exact slices of the same total order (no client-side truncation).
      for (const direction of ['desc', 'asc'] as const) {
        const full = (direction === 'desc' ? allDesc : allAsc).items.map((item) => item.key)
        const collected: string[] = []
        let expectedTotal = 11
        for (let page = 1; page <= 4; page++) {
          const slice = await logs(`page=${page}&pageSize=4&sortDir=${direction}`)
          expect(slice.total).toBe(expectedTotal)
          expect(slice.page).toBe(page)
          expect(slice.pageSize).toBe(4)
          expect(slice.items.length).toBe(page < 3 ? 4 : page === 3 ? 3 : 0)
          collected.push(...slice.items.map((item) => item.key))
          if (page === 4) expect(slice.items).toEqual([])
        }
        expect(collected).toEqual(full)
      }
      // Clamp pageSize (max 100) and default 20 / page >= 1.
      expect(await logs('page=1&pageSize=999')).toMatchObject({ pageSize: 100, total: 11 })
      expect(await logs('page=1&pageSize=0')).toMatchObject({ pageSize: 20, total: 11 })
      // The removed snake_case alias is ignored: only pageSize is read.
      expect(await logs('page=1&page_size=1')).toMatchObject({ pageSize: 20, total: 11 })
      expect(await logs('page=-4&pageSize=5')).toMatchObject({ page: 1 })
      // Invalid sortDir is a 400 error in the standard envelope.
      const invalid = await app.inject({ method: 'GET', url: '/api/admin/records/logs?sortDir=up', headers })
      expect(invalid.statusCode).toBe(400)
      expect(invalid.json()).toMatchObject({ success: false })
    } finally { await app.close() }
  })

  it('serves import-batch list/detail/rows with lazy filters, paging, search and 400/404 errors', async () => {
    const { app, headers, batchBySource } = await setup()
    try {
      const get = async (url: string) => { const response = await app.inject({ method: 'GET', url, headers }); return { status: response.statusCode, body: response.json() } }
      const mergeId = batchBySource['MERGE-LOG'].id, otherId = batchBySource['OTHER'].id, failId = batchBySource['FAIL-IMP'].id

      const list = await get('/api/admin/import-batches?page=1&pageSize=20')
      expect(list.status).toBe(200)
      expect(list.body.data.total).toBe(3)
      expect(list.body.data.items.map((item: { sourceBatch: string }) => item.sourceBatch).sort()).toEqual(['FAIL-IMP', 'MERGE-LOG', 'OTHER'])
      expect((await get('/api/admin/import-batches?search=MERGE')).body.data).toMatchObject({ total: 1 })
      expect((await get('/api/admin/import-batches?search=IMP-A-30')).body.data.items[0]).toMatchObject({ id: mergeId, sourceBatch: 'MERGE-LOG' })
      expect((await get('/api/admin/import-batches?search=OTHER-PID')).body.data.items.map((item: { id: number }) => item.id)).toEqual([otherId])
      expect((await get('/api/admin/import-batches?status=failed')).body.data.items.map((item: { id: number }) => item.id)).toEqual([failId])
      expect((await get('/api/admin/import-batches?status=completed')).body.data.total).toBe(2)
      expect((await get('/api/admin/import-batches?status=all')).body.data.total).toBe(3)
      expect((await get('/api/admin/import-batches?status=weird')).status).toBe(400)
      const listPage = await get('/api/admin/import-batches?page=1&pageSize=1')
      expect(listPage.body.data).toMatchObject({ total: 3, page: 1, pageSize: 1 })
      expect(listPage.body.data.items).toHaveLength(1)
      expect((await get('/api/admin/import-batches?page=2&pageSize=1')).body.data.items).toHaveLength(1)

      const detail = await get(`/api/admin/import-batches/${mergeId}`)
      expect(detail.status).toBe(200)
      expect(detail.body.data.batch).toMatchObject({ id: mergeId, sourceBatch: 'MERGE-LOG', runCount: 2, insertedCount: 31, skippedCount: 1, totalRows: 32, fileName: 'first.xlsx, second.xlsx', actor: 'admin' })
      expect(detail.body.data.runs).toHaveLength(2)
      expect(detail.body.data.runs[0]).toMatchObject({ batchId: mergeId, fileName: 'first.xlsx', runKey: null, insertedCount: 30, totalRows: 30, skippedCount: 0, legacyAuditLogId: null })
      expect(detail.body.data.runs[1]).toMatchObject({ batchId: mergeId, fileName: 'second.xlsx', runKey: 'log-run-2', insertedCount: 1, totalRows: 2, skippedCount: 1 })
      expect(detail.body.data.runs[0].auditLogId).not.toBeNull()
      expect(detail.body.data.runs[1].auditLogId).not.toBeNull()
      expect((await get(`/api/admin/import-batches/${failId}`)).body.data.runs[0]).toMatchObject({ errorCount: 2, insertedCount: 0, totalRows: 2 })
      expect((await get('/api/admin/import-batches/9999')).status).toBe(404)
      expect((await get('/api/admin/import-batches/9999')).body).toMatchObject({ success: false })
      expect(String((await get('/api/admin/import-batches/9999')).body.message)).toContain('9999')
      expect((await get('/api/admin/import-batches/abc')).status).toBe(400)
      expect((await get('/api/admin/import-batches/0')).status).toBe(400)

      // Rows: default 50 (max 200), outcome filter, search, lazy pages.
      const rowsAll = await get(`/api/admin/import-batches/${mergeId}/rows`)
      expect(rowsAll.status).toBe(200)
      expect(rowsAll.body.data).toMatchObject({ total: 32, page: 1, pageSize: 50 })
      expect(rowsAll.body.data.items).toHaveLength(32)
      const rowsInserted = await get(`/api/admin/import-batches/${mergeId}/rows?outcome=inserted&page=1&pageSize=100`)
      expect(rowsInserted.body.data).toMatchObject({ total: 31, pageSize: 100 })
      const rowsSkipped = await get(`/api/admin/import-batches/${mergeId}/rows?outcome=skipped`)
      expect(rowsSkipped.body.data.total).toBe(1)
      expect(rowsSkipped.body.data.items[0]).toMatchObject({ rowNumber: 3, outcome: 'skipped', pid: 'IMP-A', did: 'IMP-A-0', reason: '未分配', reasonCode: 'duplicate_available', runId: detail.body.data.runs[1].id })
      expect(rowsSkipped.body.data.items[0].recordId).toEqual(expect.any(Number))
      expect((await get(`/api/admin/import-batches/${mergeId}/rows?outcome=error`)).body.data).toMatchObject({ total: 0, items: [] })
      expect((await get(`/api/admin/import-batches/${mergeId}/rows?outcome=bogus`)).status).toBe(400)
      const searchRow = await get(`/api/admin/import-batches/${mergeId}/rows?search=IMP-A-30`)
      expect(searchRow.body.data.total).toBe(1)
      expect(searchRow.body.data.items[0]).toMatchObject({ outcome: 'inserted', pid: 'IMP-A', did: 'IMP-A-30', rowNumber: 2, runId: detail.body.data.runs[1].id })
      const page4 = await get(`/api/admin/import-batches/${mergeId}/rows?page=4&pageSize=10`)
      expect(page4.body.data).toMatchObject({ total: 32, page: 4, pageSize: 10 })
      expect(page4.body.data.items).toHaveLength(2)
      expect((await get(`/api/admin/import-batches/${mergeId}/rows?page=1&pageSize=999`)).body.data.pageSize).toBe(200)
      const failedRows = await get(`/api/admin/import-batches/${failId}/rows?outcome=error`)
      expect(failedRows.body.data.total).toBe(2)
      expect(failedRows.body.data.items.map((row: { reason: string }) => row.reason)).toEqual(['license 不能为空', 'did 不能为空'])
      expect((await get('/api/admin/import-batches/9999/rows')).status).toBe(404)
      expect((await get('/api/admin/import-batches/abc/rows')).status).toBe(400)
    } finally { await app.close() }
  })

  it('exports allocations and aggregated logs from shared config fields as XLSX, and keeps legacy export aliases', async () => {
    const { app, db, headers, batchBySource } = await setup()
    try {
      // ---------- allocations export ----------
      const exportAlloc = await app.inject({ method: 'GET', url: '/api/admin/exports/allocations?pid=P1&sortBy=assignedAt&sortDir=asc', headers })
      expect(exportAlloc.statusCode).toBe(200)
      expect(exportAlloc.headers['content-type']).toContain('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      expect(exportAlloc.headers['content-disposition']).toMatch(/^attachment; filename="allocations-\d{8}_\d{4}\.xlsx"$/)
      const allocationFields = RECORD_RESOURCES.allocations.exportFields
      const allocBook = readWorkbook(exportAlloc.rawPayload)
      expect(allocBook.headers).toEqual(allocationFields.map((field) => field.label))
      // Live setup assigns P1-D1 and P2-D2 only; the imported IMP-A/OTHER rows are still available.
      expect(allocBook.rows).toHaveLength(1)
      expect(allocBook.rows.map((row) => row[allocBook.headers.indexOf('DID')])).toEqual(['P1-D1'])
      // Assigned/locale conversion: stored UTC timestamp becomes Asia/Shanghai display time.
      const exported = objectRows(exportAlloc.rawPayload)[0]
      const storedAssignedAt = (db.raw.prepare("SELECT assigned_at FROM auth_codes WHERE did='P1-D1'").get() as { assigned_at: string }).assigned_at
      expect(exported['PID']).toBe('P1')
      expect(exported['产品备注']).toBe('产品一')
      expect(exported['DID']).toBe('P1-D1')
      expect(exported['来源批次']).toBe('')
      expect(exported['分配时间']).toBe(toLocalTimestamp(storedAssignedAt, 'Asia/Shanghai'))
      expect(exported['创建时间']).not.toBe('')
      expect(JSON.parse(exported['完整载荷'])).toEqual({ m: 'x', did: 'P1-D1', license: 'L-P1-1' })
      // ids subset + search + filters. (ids=3 is an available imported row, hence excluded by status='assigned'.)
      const p1Ids = (db.raw.prepare("SELECT id FROM auth_codes WHERE pid='P1' AND status='assigned' ORDER BY id").all() as { id: number }[]).map((row) => row.id)
      const selected = await app.inject({ method: 'GET', url: `/api/admin/exports/allocations?ids=${p1Ids[0]}`, headers })
      expect(selected.statusCode).toBe(200)
      expect(readWorkbook(selected.rawPayload).rows).toHaveLength(1)
      expect(objectRows(selected.rawPayload)[0]['DID']).toBe('P1-D1')
      const selectedAll = await app.inject({ method: 'GET', url: `/api/admin/exports/allocations?ids=1,2,3`, headers })
      expect(readWorkbook(selectedAll.rawPayload).rows).toHaveLength(2)
      expect(objectRows(selectedAll.rawPayload).map((row) => row['DID']).sort()).toEqual(['P1-D1', 'P2-D2'])
      const mismatched = await app.inject({ method: 'GET', url: `/api/admin/exports/allocations?ids=1,2&pid=P2`, headers })
      expect(mismatched.statusCode).toBe(200)
      expect(readWorkbook(mismatched.rawPayload).rows).toHaveLength(1)
      expect(objectRows(mismatched.rawPayload)[0]['DID']).toBe('P2-D2')
      const searched = await app.inject({ method: 'GET', url: '/api/admin/exports/allocations?search=00:00:00:00:00:02', headers })
      expect(readWorkbook(searched.rawPayload).rows).toHaveLength(1)
      expect(objectRows(searched.rawPayload)[0]['DID']).toBe('P2-D2')
      // Exported columns are configuration-driven: payload JSON is serialized, not a stringified wrapper.
      const allAssigned = objectRows((await app.inject({ method: 'GET', url: '/api/admin/exports/allocations', headers })).rawPayload)
      expect(allAssigned).toHaveLength(2)
      expect(JSON.parse(allAssigned.find((row) => row['DID'] === 'P2-D2')!['完整载荷'])).toEqual({ m: 'y', did: 'P2-D2', license: 'L-P2-1' })
      for (const badIds of ['abc', '1,x', '-1', '0']) {
        const invalid = await app.inject({ method: 'GET', url: `/api/admin/exports/allocations?ids=${badIds}`, headers })
        expect(invalid.statusCode, badIds).toBe(400)
        expect(invalid.json()).toMatchObject({ success: false })
      }
      expect((await app.inject({ method: 'GET', url: '/api/admin/exports/allocations?sortBy=id', headers })).statusCode).toBe(400)

      // ---------- logs export (aggregated) ----------
      const exportLogs = await app.inject({ method: 'GET', url: '/api/admin/exports/logs', headers })
      expect(exportLogs.statusCode).toBe(200)
      expect(exportLogs.headers['content-type']).toContain('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      expect(exportLogs.headers['content-disposition']).toMatch(/^attachment; filename="logs-\d{8}_\d{4}\.xlsx"$/)
      const logFields = RECORD_RESOURCES.logs.exportFields
      const logBook = readWorkbook(exportLogs.rawPayload)
      expect(logBook.headers).toEqual(logFields.map((field) => field.label))
      expect(logBook.rows).toHaveLength(11)
      const logObjects = objectRows(exportLogs.rawPayload)
      // Exactly one aggregated row per batch, never one row per imported license or per run.
      const mergeRow = logObjects.find((row) => row['批次'] === 'MERGE-LOG')!
      expect(mergeRow).toMatchObject({
        '动作': '导入批次', '摘要': '导入「MERGE-LOG」新增 31 · 跳过 1 · 失败 0', '批次状态': '已完成',
        '导入成功数': '31', '跳过数': '1', '失败数': '0', 'PID': '', 'DID': '',
      })
      expect(logObjects.filter((row) => row['批次'] === 'MERGE-LOG')).toHaveLength(1)
      expect(logObjects.filter((row) => row['动作'] === '导入批次')).toHaveLength(3)
      const failRow = logObjects.find((row) => row['批次'] === 'FAIL-IMP')!
      expect(failRow).toMatchObject({ '动作': '导入批次', '批次状态': '失败', '导入成功数': '0', '跳过数': '0', '失败数': '2' })
      expect(logObjects.some((row) => row['摘要'] === '旧导入事件')).toBe(false)
      expect(logObjects.some((row) => row['摘要'] === '导入「MERGE-LOG」新增 30 · 跳过 0 · 失败 0')).toBe(false)
      const deleteRow = logObjects.find((row) => row['动作'] === '删除')!
      expect(deleteRow).toMatchObject({ 'PID': 'P1', '产品备注': '产品一', 'MAC': '00:00:00:00:00:09', 'DID': 'D-OLD', '摘要': '历史删除记录', '批次状态': '', '导入成功数': '' })
      const deletedCreatedAt = (db.raw.prepare("SELECT created_at FROM audit_logs WHERE action='deleted' AND message='历史删除记录'").get() as { created_at: string }).created_at
      expect(deleteRow['时间']).toBe(toLocalTimestamp(deletedCreatedAt, 'Asia/Shanghai'))
      const mergeBatch = batchBySource['MERGE-LOG']
      expect(mergeRow['时间']).toBe(toLocalTimestamp(mergeBatch.lastImportedAt, 'Asia/Shanghai'))
      // Filter params are honoured by the export.
      expect(readWorkbook((await app.inject({ method: 'GET', url: '/api/admin/exports/logs?actions=imported', headers })).rawPayload).rows).toHaveLength(3)
      expect(readWorkbook((await app.inject({ method: 'GET', url: '/api/admin/exports/logs?search=MERGE-LOG', headers })).rawPayload).rows).toHaveLength(1)
      const ascExport = objectRows((await app.inject({ method: 'GET', url: '/api/admin/exports/logs?sortDir=asc', headers })).rawPayload)
      expect(ascExport[0]['动作']).toBe('删除') // oldest direct audit row
      expect(ascExport[0]['摘要']).toBe('历史删除记录')
      expect((await app.inject({ method: 'GET', url: '/api/admin/exports/logs?sortDir=up', headers })).statusCode).toBe(400)

      // The removed `/export/logs` alias must not serve the old raw export; `/exports/logs` is the only route.
      const removedExport = await app.inject({ method: 'GET', url: '/api/admin/export/logs', headers })
      expect(removedExport.statusCode).toBe(404)
      expect(removedExport.json().success).not.toBe(true)
      // The singular `action` alias is ignored by the aggregated export too (all 11 rows, not only deleted).
      expect(objectRows((await app.inject({ method: 'GET', url: '/api/admin/exports/logs?action=deleted', headers })).rawPayload)).toHaveLength(11)
      expect(objectRows((await app.inject({ method: 'GET', url: '/api/admin/exports/logs?actions=deleted', headers })).rawPayload)).toHaveLength(1)

      // ---------- clean aliases: same config-driven workbooks, original file names ----------
      const assignedExport = await app.inject({ method: 'GET', url: '/api/admin/exports/assigned', headers })
      expect(assignedExport.statusCode).toBe(200)
      expect(assignedExport.headers['content-type']).toContain('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      expect(assignedExport.headers['content-disposition']).toBe('attachment; filename="assigned-auth-codes.xlsx"')
      const assignedBook = readWorkbook(assignedExport.rawPayload)
      expect(assignedBook.headers).toEqual(allocationFields.map((field) => field.label))
      expect(assignedBook.rows).toHaveLength(2) // the two device-assigned codes (P1-D1, P2-D2); available imports excluded
      expect(objectRows(assignedExport.rawPayload).map((row) => row['DID']).sort()).toEqual(['P1-D1', 'P2-D2'])

      // PID remarks export moved out of /pids: JSON attachment with the same content type and payload.
      const remarksExport = await app.inject({ method: 'GET', url: '/api/admin/exports/pid-remarks', headers })
      expect(remarksExport.statusCode).toBe(200)
      expect(remarksExport.headers['content-type']).toBe('application/json; charset=utf-8')
      expect(remarksExport.headers['content-disposition']).toBe('attachment; filename="pid-remarks.json"')
      expect(remarksExport.json()).toEqual([{ pid: 'P1', remark: '产品一' }])

      // Template moved under /imports; same workbook, same file name.
      const template = await app.inject({ method: 'GET', url: '/api/admin/imports/template', headers })
      expect(template.statusCode).toBe(200)
      expect(template.headers['content-type']).toContain('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      expect(template.headers['content-disposition']).toBe('attachment; filename="auth-codes-template.xlsx"')
      const templateBook = XLSX.read(template.rawPayload, { type: 'buffer' })
      const templateRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(templateBook.Sheets[templateBook.SheetNames[0]])
      expect(Object.keys(templateRows[0])).toEqual(['pid', 'did', 'license'])
    } finally { await app.close() }
  })

  it('ignores removed query aliases (page_size / singular action) on the cleaned endpoints', async () => {
    const { app, headers } = await setup()
    try {
      // `/api/admin/codes` only reads camelCase pageSize; the removed page_size alias no longer shrinks the page.
      const codes = await app.inject({ method: 'GET', url: '/api/admin/codes?page_size=1', headers })
      expect(codes.statusCode).toBe(200)
      expect(codes.json().data).toMatchObject({ page: 1, pageSize: 20, total: 37 })
      expect(codes.json().data.items).toHaveLength(20)

      // record-routes paging reads pageSize only (import-batches, allocations, logs).
      const batches = await app.inject({ method: 'GET', url: '/api/admin/import-batches?page_size=1', headers })
      expect(batches.json().data).toMatchObject({ page: 1, pageSize: 20, total: 3 })
      expect(batches.json().data.items).toHaveLength(3)
      const allocations = await app.inject({ method: 'GET', url: '/api/admin/records/allocations?page_size=1', headers })
      expect(allocations.json().data).toMatchObject({ page: 1, pageSize: 20, total: 2 })
      const allLogs = await app.inject({ method: 'GET', url: '/api/admin/records/logs?action=deleted', headers })
      expect(allLogs.statusCode).toBe(200)
      expect(allLogs.json().data).toMatchObject({ total: 11, pageSize: 20 })
      const filteredLogs = await app.inject({ method: 'GET', url: '/api/admin/records/logs?actions=deleted', headers })
      expect(filteredLogs.json().data.total).toBe(1)

      // No archive files exist in this live setup: the migrated archive listing is an empty array (not 404).
      const archives = await app.inject({ method: 'GET', url: '/api/admin/records/log-archives', headers })
      expect(archives.statusCode).toBe(200)
      expect(archives.json()).toEqual({ success: true, data: { items: [] } })
    } finally { await app.close() }
  })

  it('serves imports only on /imports with camelCase fields, filename fallback and no snake_case aliases', async () => {
    const { app, db, headers } = await setup()
    try {
      const multipartCall = (url: string, buffer: Buffer, fields: Record<string, string>, fileName: string) => {
        const multipart = multipartBody(fields, { name: fileName, buffer })
        return app.inject({ method: 'POST', url, headers: { ...headers, ...multipart.headers }, payload: multipart.payload })
      }
      const previewCall = (buffer: Buffer, fields: Record<string, string>, fileName: string) => multipartCall('/api/admin/imports/preview', buffer, fields, fileName)
      const importCall = (buffer: Buffer, fields: Record<string, string>, fileName: string) => multipartCall('/api/admin/imports', buffer, fields, fileName)
      const batchList = async (search: string) => (await app.inject({ method: 'GET', url: `/api/admin/import-batches?search=${encodeURIComponent(search)}`, headers })).json().data

      // Clean preview: camelCase sourceBatch, read-only (no batch created), exposes batchKey/existingBatch.
      const one = workbook([{ pid: 'CLEAN', did: 'CLEAN-D1', license: 'CLEAN-L1' }])
      const preview = await previewCall(one, { sourceBatch: 'CLEAN-IMPORT' }, 'clean-a.xlsx')
      expect(preview.statusCode).toBe(200)
      expect(preview.json().data).toMatchObject({
        totalRows: 1, validCount: 1, duplicateCount: 0, sourceBatch: 'CLEAN-IMPORT', batchKey: 'batch:CLEAN-IMPORT',
        environment: 'prod', existingBatch: null, duplicates: [],
      })
      expect((await batchList('CLEAN-IMPORT')).total).toBe(0)

      // Removed snake_case fields are ignored: no default PID -> missing required column; no snake batch is created.
      const noPid = workbook([{ did: 'SNAKE-D1', license: 'SNAKE-L1' }])
      const snakePreview = await previewCall(noPid, { source_batch: 'SNAKE-IGNORED', default_pid: 'SNAKE-PID' }, 'snake.xlsx')
      expect(snakePreview.statusCode).toBe(400)
      expect(snakePreview.json()).toMatchObject({ success: false, message: '导入文件缺少必填列：pid' })
      expect((await batchList('SNAKE-IGNORED')).total).toBe(0)

      // First import: no fileName field -> upload filename; runKey is stored on the run.
      const imported1 = await importCall(one, { sourceBatch: 'CLEAN-IMPORT', runKey: 'clean-run-1' }, 'uploaded-name.xlsx')
      expect(imported1.statusCode).toBe(200)
      const result1 = imported1.json().data
      expect(result1).toMatchObject({ inserted: 1, skipped: 0, sourceBatch: 'CLEAN-IMPORT', batchKey: 'batch:CLEAN-IMPORT', runCount: 1, status: 'completed' })
      let batch = (await batchList('CLEAN-IMPORT')).items[0]
      expect(batch).toMatchObject({ id: result1.batchId, batchKey: 'batch:CLEAN-IMPORT', fileName: 'uploaded-name.xlsx', runCount: 1 })
      let detail = (await app.inject({ method: 'GET', url: `/api/admin/import-batches/${result1.batchId}`, headers })).json().data
      expect(detail.runs).toHaveLength(1)
      expect(detail.runs[0]).toMatchObject({ runKey: 'clean-run-1', fileName: 'uploaded-name.xlsx', insertedCount: 1 })

      // Second import: explicit camelCase fileName wins over the uploaded filename; snake_case file_name is ignored.
      const two = workbook([{ pid: 'CLEAN', did: 'CLEAN-D2', license: 'CLEAN-L2' }])
      const imported2 = await importCall(two, { sourceBatch: 'CLEAN-IMPORT', fileName: 'explicit.xlsx', file_name: 'snake-file.xlsx' }, 'ignored-upload.xlsx')
      expect(imported2.statusCode).toBe(200)
      expect(imported2.json().data).toMatchObject({ inserted: 1, batchId: result1.batchId, runCount: 2 })
      batch = (await batchList('CLEAN-IMPORT')).items[0]
      expect(batch.fileName).toBe('uploaded-name.xlsx, explicit.xlsx')
      expect(batch.fileName).not.toContain('snake-file')

      // Blank fileName falls back to the uploaded filename; snake_case run_key/file_name are ignored.
      const three = workbook([{ pid: 'BLANK', did: 'BLANK-D1', license: 'BLANK-L1' }])
      const imported3 = await importCall(three, { sourceBatch: 'BLANK-NAME', fileName: '   ', file_name: 'snake.xlsx', run_key: 'snake-run' }, 'blank-upload.xlsx')
      expect(imported3.statusCode).toBe(200)
      const blankBatch = (await batchList('BLANK-NAME')).items[0]
      expect(blankBatch).toMatchObject({ sourceBatch: 'BLANK-NAME', fileName: 'blank-upload.xlsx', runCount: 1 })
      const blankDetail = (await app.inject({ method: 'GET', url: `/api/admin/import-batches/${blankBatch.id}`, headers })).json().data
      expect(blankDetail.runs[0]).toMatchObject({ runKey: null, fileName: 'blank-upload.xlsx' })

      // batchKey still isolates an explicitly keyed batch from the default `batch:<sourceBatch>` key.
      const four = workbook([{ pid: 'CUSTOM', did: 'CUSTOM-D1', license: 'CUSTOM-L1' }])
      const imported4 = await importCall(four, { sourceBatch: 'CUSTOM-SOURCE', batchKey: 'custom-key-1' }, 'custom.xlsx')
      expect(imported4.statusCode).toBe(200)
      expect(imported4.json().data).toMatchObject({ batchKey: 'custom-key-1', sourceBatch: 'CUSTOM-SOURCE', inserted: 1 })
      const customBatches = await batchList('CUSTOM-SOURCE')
      expect(customBatches.total).toBe(1)
      expect(customBatches.items[0]).toMatchObject({ batchKey: 'custom-key-1', sourceBatch: 'CUSTOM-SOURCE', fileName: 'custom.xlsx' })

      // camelCase defaultPid is still honoured for workbooks without a pid column (snake default_pid is not).
      const noPid2 = workbook([{ did: 'DP-D1', license: 'DP-L1' }])
      const imported5 = await importCall(noPid2, { sourceBatch: 'DEFAULT-PID', defaultPid: 'PORTABLE-PID' }, 'nopid.xlsx')
      expect(imported5.statusCode).toBe(200)
      expect(imported5.json().data).toMatchObject({ inserted: 1, sourceBatch: 'DEFAULT-PID' })
      expect(db.raw.prepare("SELECT pid FROM auth_codes WHERE did='DP-D1'").get()).toMatchObject({ pid: 'PORTABLE-PID' })
      expect((await batchList('DEFAULT-PID')).total).toBe(1)

      // Import environment: prod is the default, test/dev append `_test`/`_dev` to every final PID.
      const envFile = workbook([{ pid: 'ENV-PID', did: 'ENV-D1', license: 'ENV-L1' }])
      const envPreview = await previewCall(envFile, { sourceBatch: 'ENV-TEST', environment: 'test' }, 'env.xlsx')
      expect(envPreview.statusCode).toBe(200)
      expect(envPreview.json().data).toMatchObject({ environment: 'test', validCount: 1, duplicateCount: 0 })
      const imported6 = await importCall(envFile, { sourceBatch: 'ENV-TEST', environment: 'test', runKey: 'env-run-1' }, 'env.xlsx')
      expect(imported6.statusCode).toBe(200)
      expect(imported6.json().data).toMatchObject({ inserted: 1, sourceBatch: 'ENV-TEST' })
      expect(db.raw.prepare("SELECT pid FROM auth_codes WHERE did='ENV-D1'").get()).toMatchObject({ pid: 'ENV-PID_test' })

      const devFile = workbook([{ pid: 'ENV-PID', did: 'ENV-D2', license: 'ENV-L2' }])
      const imported7 = await importCall(devFile, { sourceBatch: 'ENV-DEV', environment: 'dev' }, 'env-dev.xlsx')
      expect(imported7.statusCode).toBe(200)
      expect(db.raw.prepare("SELECT pid FROM auth_codes WHERE did='ENV-D2'").get()).toMatchObject({ pid: 'ENV-PID_dev' })

      const badEnv = await previewCall(envFile, { sourceBatch: 'ENV-BAD', environment: 'staging' }, 'env-bad.xlsx')
      expect(badEnv.statusCode).toBe(400)
      expect(badEnv.json()).toMatchObject({ success: false, message: '导入环境无效：仅支持 prod（正式环境）、test（测试环境）、dev（开发环境）' })
      expect((await batchList('ENV-BAD')).total).toBe(0)

      // With the config switch off, login/session advertise it and every import is forced to production.
      const offDir = tempDir()
      const offConfig: AppConfig = { ...configFor(offDir), importEnvironmentEnabled: false }
      const offApp = await buildApp(offConfig)
      try {
        const offLogin = await offApp.inject({ method: 'POST', url: '/api/admin/login', payload: { username: offConfig.adminUser, password: offConfig.adminPassword } })
        expect(offLogin.json().data).toMatchObject({ username: 'admin', importEnvironmentEnabled: false })
        const offHeaders = { cookie: offLogin.headers['set-cookie'] as string }
        const offSession = await offApp.inject({ method: 'GET', url: '/api/admin/session', headers: offHeaders })
        expect(offSession.json().data).toMatchObject({ username: 'admin', importEnvironmentEnabled: false })
        const offMultipart = (url: string, fields: Record<string, string>) => {
          const multipart = multipartBody(fields, { name: 'off.xlsx', buffer: envFile })
          return offApp.inject({ method: 'POST', url, headers: { ...offHeaders, ...multipart.headers }, payload: multipart.payload })
        }
        const offPreview = await offMultipart('/api/admin/imports/preview', { sourceBatch: 'ENV-OFF', environment: 'test' })
        expect(offPreview.statusCode).toBe(200)
        expect(offPreview.json().data).toMatchObject({ environment: 'prod', validCount: 1, duplicateCount: 0 })
        const offImport = await offMultipart('/api/admin/imports', { sourceBatch: 'ENV-OFF', environment: 'dev', runKey: 'off-run-1' })
        expect(offImport.statusCode).toBe(200)
        expect(offImport.json().data).toMatchObject({ inserted: 1, skipped: 0, sourceBatch: 'ENV-OFF' })
        const offCodes = await offApp.inject({ method: 'GET', url: '/api/admin/codes?page=1&pageSize=20&pid=ENV-PID', headers: offHeaders })
        expect(offCodes.json().data.items).toHaveLength(1)
        expect(offCodes.json().data.items[0]).toMatchObject({ pid: 'ENV-PID', did: 'ENV-D1' })
      } finally { await offApp.close() }
    } finally { await app.close() }
  })
})

async function createArchiveFixture(dir: string) {
  const source = new Database(join(dir, 'archive-source.db'), { dataDir: dir })
  source.raw.prepare("INSERT INTO pid_metadata(pid,remark,updated_at) VALUES('ARCH-P1','归档产品',CURRENT_TIMESTAMP)").run()
  const insert = source.raw.prepare(`INSERT INTO audit_logs(action,entity_type,entity_id,pid,mac,did,client_ip,message,snapshot_json,created_at)
    VALUES(?,?,?,?,?,?,?,?,?,?)`)
  // 20 old Excel-imported rows on 2026-08-26.
  for (let index = 0; index < 20; index++) insert.run('imported', 'auth_code', 1000 + index, 'ARCH-P2', null, `ARCH-E-${index}`, null, 'Excel 导入授权码', null, '2026-08-26 05:03:35')
  // 120 old CIOT-imported rows with a PID remark.
  for (let index = 0; index < 120; index++) insert.run('imported', 'auth_code', 1 + index, 'ARCH-P1', null, `ARCH-C-${index}`, null, 'CIOT 源导入授权码', null, '2026-08-26 08:05:46')
  // 5 old Excel-imported rows on another date: same message, different date => a third group.
  for (let index = 0; index < 5; index++) insert.run('imported', 'auth_code', 2000 + index, 'ARCH-P2', null, `ARCH-E2-${index}`, null, 'Excel 导入授权码', null, '2026-08-27 05:00:00')
  // New-style archived batch summary: must stay an ordinary audit row.
  insert.run('imported', 'import_batch', 7, null, null, null, null, '导入「NEW-ARCH」新增 9 · 跳过 0 · 失败 0', JSON.stringify({ batchId: 7, batchKey: 'batch:NEW-ARCH', status: 'completed' }), '2026-08-28 06:00:00')
  for (let index = 0; index < 3; index++) insert.run('deleted', 'auth_code', 3000 + index, 'OTHER', `AA:BB:CC:00:00:0${index}`, `DEL-${index}`, null, '删除授权码', JSON.stringify({ id: index }), '2026-08-29 07:00:00')
  for (let index = 0; index < 2; index++) insert.run('created', 'auth_code', 4000 + index, 'ARCH-P1', null, `CR-${index}`, null, '新增授权码', null, '2026-08-29 08:00:00')
  insert.run('assigned', 'auth_code', 5000, 'ARCH-P2', 'AA:BB:CC:DD:EE:FF', 'AS-1', '1.2.3.4', '授权码分配成功', null, '2026-08-29 09:00:00')
  insert.run('production_counter_cancelled', 'production_counter', null, 'ARCH-P2', null, null, null, '取消生产计数', JSON.stringify({ count: 0, targetCount: 1, note: 'ds' }), '2026-08-30 10:00:00')
  const archiveService = new AuditArchiveService(source, dir)
  const archived = archiveService.archive(new Date('2026-12-20T00:00:00Z'))
  source.close()
  expect(archived.archived).toBe(153)
  for (const suffix of ['', '-wal', '-shm']) rmSync(join(dir, `archive-source.db${suffix}`), { force: true })
  return join(dir, 'audit-archives', 'audit-2026-08.db')
}

async function setupArchiveApp(dir: string) {
  const config = configFor(dir)
  const db = new Database(config.databasePath, { dataDir: dir })
  const app = await buildApp(config, db)
  const cookie = await login(app, config)
  return { dir, config, db, app, cookie, headers: { cookie } }
}

describe('records API — read-only audit archives', () => {
  it('aggregates 145 archived imported rows into 3 summaries by (date, message), keeps new-style rows ordinary, and serves pagination/filter/search/sort', async () => {
    const dir = tempDir('auth-records-archive-')
    const archiveFile = await createArchiveFixture(dir)
    const hashBefore = sha(archiveFile)
    const { app, headers } = await setupArchiveApp(dir)
    try {
      const logs = async (query: string) => {
        const response = await app.inject({ method: 'GET', url: `/api/admin/records/logs?archive=audit-2026-08.db${query ? '&' + query : ''}`, headers })
        expect(response.statusCode, query).toBe(200)
        return response.json().data as { total: number; page: number; pageSize: number; refreshedAt: string; items: { key: string; numericId: number; kind: string; action: string; entityType: string; entityId: number | null; createdAt: string; pid: string | null; pidRemark: string; mac: string | null; did: string | null; clientIp: string | null; message: string; sourceBatch: string | null; snapshotJson: string | null; batch: null | { id: number; batchKey: string; sourceBatch: string; fileName: string; status: string; legacy: boolean; runCount: number; totalRows: number; validCount: number; insertedCount: number; skippedCount: number; duplicateCount: number; errorCount: number; durationMs: number; firstImportedAt: string | null; lastImportedAt: string | null; createdAt: string; updatedAt: string; actor: string; clientIp: string | null; archiveFile?: string; archiveDate?: string; archiveMessage?: string } }[] }
      }

      // Default: archived imported rows collapse to 3 summaries; ordinary rows keep their fields; total is exact.
      const page = await logs('')
      expect(page).toMatchObject({ total: 11, page: 1, pageSize: 20 })
      expect(page.refreshedAt).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)
      // Archive listing moved to /records/log-archives and returns the same shape as the old /log-archives.
      const archiveList = await app.inject({ method: 'GET', url: '/api/admin/records/log-archives', headers })
      expect(archiveList.statusCode).toBe(200)
      expect(archiveList.json()).toMatchObject({
        success: true,
        data: { items: [{ file: 'audit-2026-08.db', label: '2026-08 归档', count: 153, oldestAt: '2026-08-26 05:03:35', newestAt: '2026-08-30 10:00:00' }] },
      })
      expect(page.items.map((item) => item.key)).toEqual([
        'archive:audit-2026-08.db:audit:153',
        'archive:audit-2026-08.db:audit:152',
        'archive:audit-2026-08.db:audit:151',
        'archive:audit-2026-08.db:audit:150',
        'archive:audit-2026-08.db:audit:149',
        'archive:audit-2026-08.db:audit:148',
        'archive:audit-2026-08.db:audit:147',
        'archive:audit-2026-08.db:audit:146',
        'archive:audit-2026-08.db:import:2026-08-27:Excel 导入授权码',
        'archive:audit-2026-08.db:import:2026-08-26:CIOT 源导入授权码',
        'archive:audit-2026-08.db:import:2026-08-26:Excel 导入授权码',
      ])
      expect(page.items.filter((item) => item.kind === 'import_batch')).toHaveLength(3)
      expect(page.items.filter((item) => item.kind === 'audit')).toHaveLength(8)
      expect(page.items.some((item) => item.did?.startsWith('ARCH-C-'))).toBe(false) // raw imported rows never flood the page
      const productionRow = page.items[0]
      expect(productionRow).toMatchObject({
        kind: 'audit', action: 'production_counter_cancelled', entityType: 'production_counter', pid: 'ARCH-P2', pidRemark: '',
        message: '取消生产计数', snapshotJson: '{"count":0,"targetCount":1,"note":"ds"}', sourceBatch: null, batch: null,
        numericId: 153, createdAt: '2026-08-30 10:00:00',
      })
      const assignedRow = page.items[1]
      expect(assignedRow).toMatchObject({ kind: 'audit', action: 'assigned', pid: 'ARCH-P2', mac: 'AA:BB:CC:DD:EE:FF', did: 'AS-1', clientIp: '1.2.3.4', entityId: 5000, createdAt: '2026-08-29 09:00:00' })
      const createdRow = page.items.find((item) => item.action === 'created')!
      expect(createdRow).toMatchObject({ kind: 'audit', pid: 'ARCH-P1', pidRemark: '归档产品', message: '新增授权码', batch: null })

      const ciot = page.items.find((item) => item.key.endsWith('import:2026-08-26:CIOT 源导入授权码'))!
      expect(ciot).toMatchObject({
        numericId: 0, kind: 'import_batch', action: 'imported', entityType: 'import_batch', entityId: null,
        createdAt: '2026-08-26 08:05:46', pid: null, pidRemark: '', mac: null, did: null, message: '导入「CIOT 源导入授权码」新增 120 · 跳过 0 · 失败 0（2026-08-26 归档）',
        sourceBatch: 'CIOT 源导入授权码', snapshotJson: null,
      })
      expect(ciot.batch).toMatchObject({
        id: 0, sourceBatch: 'CIOT 源导入授权码', fileName: 'audit-2026-08.db', status: 'completed', legacy: true, runCount: 1,
        totalRows: 120, validCount: 120, insertedCount: 120, skippedCount: 0, duplicateCount: 0, errorCount: 0, durationMs: 0,
        firstImportedAt: '2026-08-26 08:05:46', lastImportedAt: '2026-08-26 08:05:46', createdAt: '2026-08-26 08:05:46',
        archiveFile: 'audit-2026-08.db', archiveDate: '2026-08-26', archiveMessage: 'CIOT 源导入授权码',
      })
      expect(ciot.batch?.batchKey).toMatch(/^archive:audit-2026-08:2026-08-26:[0-9a-f]{10}$/)
      const excel20 = page.items.find((item) => item.key.endsWith('import:2026-08-26:Excel 导入授权码'))!
      expect(excel20.batch).toMatchObject({ totalRows: 20, insertedCount: 20, archiveDate: '2026-08-26', archiveMessage: 'Excel 导入授权码', runCount: 1 })
      const excel5 = page.items.find((item) => item.key.endsWith('import:2026-08-27:Excel 导入授权码'))!
      expect(excel5.batch).toMatchObject({ totalRows: 5, insertedCount: 5, archiveDate: '2026-08-27', archiveMessage: 'Excel 导入授权码', runCount: 1 })
      expect(excel5.batch?.batchKey).not.toBe(excel20.batch?.batchKey)

      // Archived new-style summary rows are ordinary audit rows, not re-aggregated.
      const newSummary = page.items.find((item) => item.key.endsWith(':audit:146'))!
      expect(newSummary).toMatchObject({
        kind: 'audit', action: 'imported', entityType: 'import_batch', entityId: 7, message: '导入「NEW-ARCH」新增 9 · 跳过 0 · 失败 0',
        sourceBatch: null, batch: null, createdAt: '2026-08-28 06:00:00', numericId: 146,
      })
      expect(JSON.parse(newSummary.snapshotJson!)).toMatchObject({ batchId: 7, batchKey: 'batch:NEW-ARCH', status: 'completed' })

      // Actions filter semantics on archives.
      const imported = await logs('actions=imported')
      expect(imported.total).toBe(4)
      expect(imported.items.map((item) => item.kind)).toEqual(['audit', 'import_batch', 'import_batch', 'import_batch'])
      expect(imported.items[0]).toMatchObject({ entityType: 'import_batch', entityId: 7, message: '导入「NEW-ARCH」新增 9 · 跳过 0 · 失败 0', batch: null })
      expect(imported.items.slice(1).map((item) => item.batch?.totalRows)).toEqual([5, 120, 20])
      const deleted = await logs('actions=deleted')
      expect(deleted.total).toBe(3)
      expect(deleted.items.every((item) => item.kind === 'audit' && item.action === 'deleted')).toBe(true)
      const created = await logs('actions=created')
      expect(created.total).toBe(2)
      expect(created.items.every((item) => item.batch === null)).toBe(true)
      expect((await logs('actions=created,imported')).total).toBe(6)
      expect((await logs('actions=all')).total).toBe(11)
      expect((await logs('actions=updated')).total).toBe(0)
      expect((await logs('actions=imported,deleted')).total).toBe(7)

      // Search on archive rows/aggregate groups.
      const byRemark = await logs(`search=${encodeURIComponent('归档产品')}`)
      expect(byRemark.total).toBe(3) // two created rows + the CIOT aggregate group containing ARCH-P1 rows
      expect(byRemark.items.filter((item) => item.kind === 'audit')).toHaveLength(2)
      expect(byRemark.items.find((item) => item.kind === 'import_batch')?.batch?.totalRows).toBe(120)
      const byPid = await logs('search=ARCH-P1')
      expect(byPid.total).toBe(3)
      const byRowDid = await logs('search=ARCH-C-57')
      expect(byRowDid.total).toBe(1)
      expect(byRowDid.items[0].key).toBe('archive:audit-2026-08.db:import:2026-08-26:CIOT 源导入授权码')
      expect((await logs('search=CIOT')).items.map((item) => item.batch?.totalRows)).toEqual([120])
      expect((await logs('search=NEW-ARCH')).items.map((item) => item.kind)).toEqual(['audit'])
      expect((await logs('search=DEL-2')).items.map((item) => item.action)).toEqual(['deleted'])
      expect((await logs('search=AA:BB:CC:DD:EE:FF')).items.map((item) => item.action)).toEqual(['assigned'])
      expect((await logs('search=ARCH-P1&actions=created')).total).toBe(2)
      expect((await logs('search=no-such-value')).total).toBe(0)

      // Sorting + pagination: exact slices of the same total order, asc is the reverse of desc.
      const allDesc = await logs('page=1&pageSize=100')
      sortKeyCheck(allDesc.items, 'desc')
      const allAsc = await logs('page=1&pageSize=100&sortDir=asc')
      sortKeyCheck(allAsc.items, 'asc')
      expect(allAsc.items.map((item) => item.key)).toEqual([...allDesc.items.map((item) => item.key)].reverse())
      expect(allAsc.items[0].key).toBe('archive:audit-2026-08.db:import:2026-08-26:Excel 导入授权码')
      expect(allAsc.items[0].batch?.totalRows).toBe(20)
      const collected: string[] = []
      for (let pageNumber = 1; pageNumber <= 3; pageNumber++) {
        const slice = await logs(`page=${pageNumber}&pageSize=4`)
        expect(slice).toMatchObject({ total: 11, page: pageNumber, pageSize: 4 })
        expect(slice.items).toHaveLength(pageNumber < 3 ? 4 : 3)
        collected.push(...slice.items.map((item) => item.key))
      }
      expect(collected).toEqual(allDesc.items.map((item) => item.key))
      expect(await logs('page=9&pageSize=4')).toMatchObject({ total: 11, page: 9, items: [] })
      expect((await logs('page=1&pageSize=999')).pageSize).toBe(100)
      expect((await logs('actions=imported&page=2&pageSize=2')).items.map((item) => item.batch?.totalRows ?? null)).toEqual([120, 20])

      // Lazy import-row details for a summary group (read-only).
      const rowsUrl = (query: string) => `/api/admin/records/logs/archive-import-rows?archive=audit-2026-08.db&date=2026-08-26&message=${encodeURIComponent('CIOT 源导入授权码')}${query ? '&' + query : ''}`
      const rows1 = await app.inject({ method: 'GET', url: rowsUrl('page=1&pageSize=10'), headers })
      expect(rows1.statusCode).toBe(200)
      const rowsPage1 = rows1.json().data
      expect(rowsPage1).toMatchObject({ total: 120, page: 1, pageSize: 10 })
      expect(rowsPage1.items).toHaveLength(10)
      expect(rowsPage1.items[0]).toMatchObject({
        id: 21, batchId: 0, runId: null, rowNumber: 1, pid: 'ARCH-P1', did: 'ARCH-C-0', outcome: 'inserted',
        reasonCode: 'legacy_archive', reason: '历史归档导入记录', recordId: 1, createdAt: '2026-08-26 08:05:46', license: null, legacyAuditLogId: 21,
      })
      expect(rowsPage1.items.map((row: { rowNumber: number }) => row.rowNumber)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
      expect(rowsPage1.items[9]).toMatchObject({ id: 30, rowNumber: 10, did: 'ARCH-C-9' })
      const rows12 = (await app.inject({ method: 'GET', url: rowsUrl('page=12&pageSize=10'), headers })).json().data
      expect(rows12).toMatchObject({ total: 120, page: 12, pageSize: 10 })
      expect(rows12.items).toHaveLength(10)
      expect(rows12.items.map((row: { rowNumber: number }) => row.rowNumber)).toEqual([111, 112, 113, 114, 115, 116, 117, 118, 119, 120])
      expect(rows12.items[0]).toMatchObject({ id: 131, did: 'ARCH-C-110', outcome: 'inserted', batchId: 0 })
      const rowsSearch = (await app.inject({ method: 'GET', url: rowsUrl('search=ARCH-C-57'), headers })).json().data
      expect(rowsSearch).toMatchObject({ total: 1, page: 1 })
      // Search must not renumber rows: archived batch position stays stable (id 78 is the 58th row).
      expect(rowsSearch.items[0]).toMatchObject({ id: 78, rowNumber: 58, did: 'ARCH-C-57', outcome: 'inserted' })
      const rowsLimit = (await app.inject({ method: 'GET', url: rowsUrl('page=1&pageSize=999'), headers })).json().data
      expect(rowsLimit).toMatchObject({ total: 120, pageSize: 200 })
      expect(rowsLimit.items).toHaveLength(120)
      expect((await app.inject({ method: 'GET', url: rowsUrl('page=99&pageSize=10'), headers })).json().data).toMatchObject({ total: 120, items: [] })

      const excelRows = await app.inject({ method: 'GET', url: `/api/admin/records/logs/archive-import-rows?archive=audit-2026-08.db&date=2026-08-26&message=${encodeURIComponent('Excel 导入授权码')}`, headers })
      expect(excelRows.statusCode).toBe(200)
      expect(excelRows.json().data).toMatchObject({ total: 20, pageSize: 20 })
      expect(excelRows.json().data.items[0]).toMatchObject({ id: 1, batchId: 0, rowNumber: 1, pid: 'ARCH-P2', did: 'ARCH-E-0', outcome: 'inserted', reason: '历史归档导入记录', recordId: 1000 })
      const excel5Rows = await app.inject({ method: 'GET', url: `/api/admin/records/logs/archive-import-rows?archive=audit-2026-08.db&date=2026-08-27&message=${encodeURIComponent('Excel 导入授权码')}`, headers })
      expect(excel5Rows.json().data).toMatchObject({ total: 5 })
      expect(excel5Rows.json().data.items[0]).toMatchObject({ id: 141, rowNumber: 1, did: 'ARCH-E2-0' })
      expect((await app.inject({ method: 'GET', url: `/api/admin/records/logs/archive-import-rows?archive=audit-2026-08.db&date=2026-08-27&message=${encodeURIComponent('CIOT 源导入授权码')}`, headers })).json().data).toMatchObject({ total: 0, items: [] })

      // Archived export: 4 imported rows (3 summaries + 1 ordinary archived summary), time converted, never raw per-row.
      const exported = await app.inject({ method: 'GET', url: '/api/admin/exports/logs?archive=audit-2026-08.db&actions=imported', headers })
      expect(exported.statusCode).toBe(200)
      expect(exported.headers['content-disposition']).toMatch(/^attachment; filename="logs-\d{8}_\d{4}\.xlsx"$/)
      const exportObjects = objectRows(exported.rawPayload)
      expect(exportObjects).toHaveLength(4)
      expect(exportObjects[0]).toMatchObject({ '动作': '导入批次', '批次': '', '摘要': '导入「NEW-ARCH」新增 9 · 跳过 0 · 失败 0', '批次状态': '', '导入成功数': '' })
      const exportedCiot = exportObjects.find((row) => row['批次'] === 'CIOT 源导入授权码')!
      expect(exportedCiot).toMatchObject({ '动作': '导入批次', '批次状态': '已完成', '导入成功数': '120', '跳过数': '0', '失败数': '0', '时间': '2026-08-26 16:05:46' })
      expect(exportedCiot['摘要']).toBe('导入「CIOT 源导入授权码」新增 120 · 跳过 0 · 失败 0（2026-08-26 归档）')
      expect(readWorkbook((await app.inject({ method: 'GET', url: '/api/admin/exports/logs?archive=audit-2026-08.db', headers })).rawPayload).rows).toHaveLength(11)
      const invalidExport = await app.inject({ method: 'GET', url: '/api/admin/exports/logs?archive=../db.sqlite', headers })
      expect(invalidExport.statusCode).toBe(400)
      expect(invalidExport.json()).toMatchObject({ success: false })

      // Invalid archive parameters => 400 envelope; missing/nonexistent rows are handled explicitly.
      for (const url of [
        '/api/admin/records/logs?archive=../db.sqlite',
        '/api/admin/records/logs?archive=audit-2099-01.db',
        '/api/admin/records/logs?archive=sub/audit-2026-08.db',
        '/api/admin/records/logs/archive-import-rows?archive=../db.sqlite&date=2026-08-26&message=x',
        '/api/admin/records/logs/archive-import-rows?archive=audit-2026-08.db&date=2026/08/26&message=x',
        '/api/admin/records/logs/archive-import-rows?archive=audit-2026-08.db&date=2026-08-26',
        '/api/admin/records/logs/archive-import-rows?date=2026-08-26&message=x',
      ]) {
        const response = await app.inject({ method: 'GET', url, headers })
        expect(response.statusCode, url).toBe(400)
        expect(response.json()).toMatchObject({ success: false })
        expect(typeof response.json().message).toBe('string')
      }
      expect(sha(archiveFile)).toBe(hashBefore) // archive DB is strictly read-only
    } finally { await app.close() }
  })

  // The real archive is an untracked local fixture; clean clones/CI skip this snapshot test and
  // rely on the synthetic archive tests above (which cover the same aggregation and safety paths).
  const realArchivePath = join(process.env.AUTH_TEST_DATA_DIR ?? join(process.cwd(), 'data'), 'audit-archives', 'audit-2026-08.db')
  it.skipIf(!existsSync(realArchivePath))('aggregates the real audit-2026-08.db copy: 4309 rows → 2310 with 2 imported summaries (2000 + 1), lazy rows and archive safety', async () => {
    const dir = tempDir('auth-records-real-archive-')
    mkdirSync(join(dir, 'audit-archives'), { recursive: true })
    const archiveFile = join(dir, 'audit-archives', 'audit-2026-08.db')
    copyFileSync(join(process.cwd(), 'data', 'audit-archives', 'audit-2026-08.db'), archiveFile)
    const hashBefore = sha(archiveFile)
    const { app, headers } = await setupArchiveApp(dir)
    try {
      const get = async (url: string) => { const response = await app.inject({ method: 'GET', url, headers }); return { status: response.statusCode, body: response.json() } }
      const all = await get('/api/admin/records/logs?archive=audit-2026-08.db&page=1&pageSize=100')
      expect(all.status).toBe(200)
      expect(all.body.data).toMatchObject({ total: 2310, page: 1, pageSize: 100 })
      expect(all.body.data.items).toHaveLength(100)
      sortKeyCheck(all.body.data.items, 'desc')
      expect(all.body.data.items.filter((item: { kind: string }) => item.kind === 'import_batch')).toHaveLength(0) // first page is newest ordinary rows

      const imported = await get('/api/admin/records/logs?archive=audit-2026-08.db&actions=imported')
      expect(imported.body.data.total).toBe(2)
      expect(imported.body.data.items).toHaveLength(2)
      expect(imported.body.data.items.map((item: { batch: { archiveMessage: string; totalRows: number; runCount: number; legacy: boolean } }) => [item.batch.archiveMessage, item.batch.totalRows, item.batch.runCount, item.batch.legacy])).toEqual([
        ['CIOT 源导入授权码', 2000, 1, true],
        ['Excel 导入授权码', 1, 1, true],
      ])
      const [ciot, excel] = imported.body.data.items
      expect(ciot).toMatchObject({ kind: 'import_batch', action: 'imported', entityType: 'import_batch', entityId: null, numericId: 0, pid: null, sourceBatch: 'CIOT 源导入授权码', createdAt: '2026-08-26 08:05:46', message: '导入「CIOT 源导入授权码」新增 2000 · 跳过 0 · 失败 0（2026-08-26 归档）' })
      expect(ciot.batch).toMatchObject({ id: 0, archiveFile: 'audit-2026-08.db', archiveDate: '2026-08-26', archiveMessage: 'CIOT 源导入授权码', fileName: 'audit-2026-08.db', totalRows: 2000, insertedCount: 2000, status: 'completed', legacy: true })
      expect(excel.batch).toMatchObject({ archiveDate: '2026-08-26', archiveMessage: 'Excel 导入授权码', totalRows: 1, insertedCount: 1, runCount: 1 })
      expect((await get('/api/admin/records/logs?archive=audit-2026-08.db&actions=deleted')).body.data.total).toBe(2002)
      expect((await get('/api/admin/records/logs?archive=audit-2026-08.db&actions=migrated')).body.data.total).toBe(276)
      const searched = await get(`/api/admin/records/logs?archive=audit-2026-08.db&search=${encodeURIComponent('CIOT')}`)
      expect(searched.body.data.total).toBe(1)
      expect(searched.body.data.items[0].batch.totalRows).toBe(2000)

      const rows = await get(`/api/admin/records/logs/archive-import-rows?archive=audit-2026-08.db&date=2026-08-26&message=${encodeURIComponent('CIOT 源导入授权码')}&page=2&pageSize=100`)
      expect(rows.status).toBe(200)
      expect(rows.body.data).toMatchObject({ total: 2000, page: 2, pageSize: 100 })
      expect(rows.body.data.items).toHaveLength(100)
      expect(rows.body.data.items[0]).toMatchObject({ rowNumber: 101, pid: '1234', outcome: 'inserted', reason: '历史归档导入记录', reasonCode: 'legacy_archive', batchId: 0, runId: null })
      expect(rows.body.data.items[99]).toMatchObject({ rowNumber: 200 })
      const searchedRows = await get(`/api/admin/records/logs/archive-import-rows?archive=audit-2026-08.db&date=2026-08-26&message=${encodeURIComponent('CIOT 源导入授权码')}&search=1234`)
      expect(searchedRows.body.data.total).toBe(2000)
      const excelRows = await get(`/api/admin/records/logs/archive-import-rows?archive=audit-2026-08.db&date=2026-08-26&message=${encodeURIComponent('Excel 导入授权码')}`)
      expect(excelRows.body.data.total).toBe(1)
      expect(excelRows.body.data.items[0]).toMatchObject({ pid: 'CBRDzwcm', did: 'sn0gUEoBzwJg', rowNumber: 1, outcome: 'inserted' })
      const exported = await app.inject({ method: 'GET', url: '/api/admin/exports/logs?archive=audit-2026-08.db&actions=imported', headers })
      expect(exported.statusCode).toBe(200)
      const exportedRows = objectRows(exported.rawPayload)
      expect(exportedRows).toHaveLength(2)
      expect(exportedRows[0]).toMatchObject({ '批次': 'CIOT 源导入授权码', '动作': '导入批次', '批次状态': '已完成', '导入成功数': '2000', '时间': '2026-08-26 16:05:46' })
      expect(exportedRows[1]).toMatchObject({ '批次': 'Excel 导入授权码', '导入成功数': '1' })
      expect(sha(archiveFile)).toBe(hashBefore)
    } finally { await app.close() }
  })

  it('reads an older archive schema that lacks optional columns (entity_type/source_id/pid_remark/snapshot_json/... )', async () => {
    const dir = tempDir('auth-records-old-archive-')
    mkdirSync(join(dir, 'audit-archives'), { recursive: true })
    const archiveFile = join(dir, 'audit-archives', 'audit-2026-07.db')
    const raw = new DatabaseSync(archiveFile)
    // Deliberately minimal legacy archive table: no entity_type/entity_id/source_id/pid_remark/mac/client_ip/snapshot_json.
    raw.exec(`CREATE TABLE audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      action TEXT NOT NULL,
      pid TEXT,
      did TEXT,
      message TEXT NOT NULL,
      created_at TEXT NOT NULL
    )`)
    raw.exec(`INSERT INTO audit_logs(action,pid,did,message,created_at) VALUES
      ('imported','OLD-P','OLD-D1','旧版导入','2026-07-10 01:00:00'),
      ('imported','OLD-P','OLD-D2','旧版导入','2026-07-10 01:00:00'),
      ('created','OLD-P','OLD-D3','新增授权码','2026-07-11 02:00:00'),
      ('deleted','OTHER','OLD-D4','删除授权码','2026-07-12 03:00:00')`)
    raw.close()
    const hash = sha(archiveFile)
    const { app, headers } = await setupArchiveApp(dir)
    try {
      const response = await app.inject({ method: 'GET', url: '/api/admin/records/logs?archive=audit-2026-07.db', headers })
      expect(response.statusCode).toBe(200)
      const data = response.json().data
      expect(data.total).toBe(3) // 1 aggregated imported group + created + deleted
      const summary = data.items.find((item: { kind: string }) => item.kind === 'import_batch')
      expect(summary).toMatchObject({
        action: 'imported', entityType: 'import_batch', entityId: null, createdAt: '2026-07-10 01:00:00',
        message: '导入「旧版导入」新增 2 · 跳过 0 · 失败 0（2026-07-10 归档）', sourceBatch: '旧版导入', batch: {
          archiveFile: 'audit-2026-07.db', archiveDate: '2026-07-10', archiveMessage: '旧版导入',
          totalRows: 2, insertedCount: 2, runCount: 1, legacy: true, status: 'completed',
        },
      })
      expect(summary.batch.batchKey).toMatch(/^archive:audit-2026-07:2026-07-10:[0-9a-f]{10}$/)
      const created = data.items.find((item: { action: string }) => item.action === 'created')
      expect(created).toMatchObject({
        kind: 'audit', pid: 'OLD-P', pidRemark: '', did: 'OLD-D3', mac: null, clientIp: null, snapshotJson: null,
        entityType: 'auth_code', entityId: null, message: '新增授权码', batch: null,
      })
      expect(data.items.find((item: { action: string }) => item.action === 'deleted')).toMatchObject({ pid: 'OTHER', did: 'OLD-D4' })
      expect((await app.inject({ method: 'GET', url: '/api/admin/records/logs?archive=audit-2026-07.db&actions=imported', headers })).json().data.total).toBe(1)
      expect((await app.inject({ method: 'GET', url: `/api/admin/records/logs?archive=audit-2026-07.db&search=${encodeURIComponent('旧版')}`, headers })).json().data.total).toBe(1)
      // Searching by a pid inside the legacy group works without the missing optional columns.
      expect((await app.inject({ method: 'GET', url: '/api/admin/records/logs?archive=audit-2026-07.db&search=OLD-D1', headers })).json().data.total).toBe(1)
      const rows = await app.inject({ method: 'GET', url: `/api/admin/records/logs/archive-import-rows?archive=audit-2026-07.db&date=2026-07-10&message=${encodeURIComponent('旧版导入')}&page=1&pageSize=10`, headers })
      expect(rows.statusCode).toBe(200)
      expect(rows.json().data).toMatchObject({ total: 2, page: 1, pageSize: 10 })
      expect(rows.json().data.items[0]).toMatchObject({ id: 1, batchId: 0, runId: null, rowNumber: 1, pid: 'OLD-P', did: 'OLD-D1', outcome: 'inserted', reasonCode: 'legacy_archive', reason: '历史归档导入记录', recordId: null, createdAt: '2026-07-10 01:00:00' })
      expect(rows.json().data.items[1]).toMatchObject({ id: 2, rowNumber: 2, did: 'OLD-D2' })
      expect(sha(archiveFile)).toBe(hash)
    } finally { await app.close() }
  })
})
