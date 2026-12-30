import { randomBytes, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { buildApp, type AppOptions } from '../server/app.js'
import type { AppConfig } from '../server/config.js'
import { Database } from '../server/db/database.js'
import { MIGRATIONS } from '../server/db/migrations.js'
import { AuthCodeRepository } from '../server/repositories/auth-code-repository.js'
import { listUserTables, quickCheckFile, readSchemaVersionFromFile, schemaTableMap, sha256File, summarizeFile, vacuumIntoFile } from '../server/services/snapshot-utils.js'
import { extractTarGz } from '../server/services/tar-gzip.js'
import type { MirrorSnapshotMeta, SnapshotManifest, SnapshotSummary } from '../shared/data-link.js'
import { createLegacyDatabase, seedLegacyDatabase } from './helpers/fixtures.js'
import {
  buildRawPackage,
  buildSnapshotPackage,
  createArchiveDatabase,
  jsonResponse,
  type BuiltSnapshotPackage,
  type BuildSnapshotOptions,
} from './helpers/data-link.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/

const SOURCE_ARCHIVES = [
  { file: 'audit-2026-07.db', rows: 2 },
  { file: 'audit-2026-08.db', rows: 3 },
]
const SOURCE_SUMMARY: SnapshotSummary = { totalCodes: 3, availableCodes: 2, assignedCodes: 1, pidCount: 2, auditCount: 4, importBatchCount: 1 }

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 80 })
})

function tempDir(prefix = 'auth-mirror-test-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

function baseConfig(dir: string, overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    appName: 'test', host: '127.0.0.1', port: 8080, adminUser: 'admin', adminPassword: 'secret', operationPassword: 'operation-secret',
    dataDir: dir, databasePath: join(dir, 'auth-platform.db'), publicDir: join(dir, 'public'), timeZone: 'Asia/Shanghai', deploymentMode: 'mirror', ...overrides,
  }
}

async function login(app: Awaited<ReturnType<typeof buildApp>>, config: AppConfig): Promise<string> {
  const response = await app.inject({ method: 'POST', url: '/api/admin/login', payload: { username: config.adminUser, password: config.adminPassword } })
  expect(response.statusCode).toBe(200)
  return response.headers['set-cookie'] as string
}

/** Seeds a current-schema (v4) source database with codes/pid metadata/counter/import ledger/audit rows and monthly archives. */
function seedLatestSource(sourceDir: string, options: { archives?: boolean } = {}) {
  const db = new Database(join(sourceDir, 'auth-platform.db'), { dataDir: sourceDir })
  const repo = new AuthCodeRepository(db)
  repo.create({ pid: 'P1', did: 'D1', license: 'L1', payload: { model: 'alpha' }, sourceBatch: 'B1' })
  repo.create({ pid: 'P1', did: 'D2', license: 'L2', payload: { model: 'alpha' }, sourceBatch: 'B1' })
  repo.create({ pid: 'P2', did: 'D3', license: 'L3', payload: { model: 'beta' }, sourceBatch: 'B2' })
  db.raw.prepare("UPDATE auth_codes SET status='assigned',assigned_mac='AA:BB:CC:DD:EE:02',assigned_at='2026-12-02 10:00:00' WHERE did='D2'").run()
  db.raw.prepare("INSERT INTO pid_metadata(pid,remark,updated_at) VALUES('P1','产品一','2026-12-01 09:00:00')").run()
  db.raw.prepare("INSERT INTO pid_distribution_controls(pid,active,updated_at) VALUES('P1',0,'2026-12-02 09:00:00')").run()
  db.raw.prepare("INSERT INTO production_counters(pid,count,target_count,note,active,started_at,updated_at) VALUES('P1',5,10,'备注',1,'2026-12-02 08:00:00','2026-12-02 08:00:00')").run()
  const batch = db.raw.prepare(`INSERT INTO import_batches(batch_key,source_batch,file_name,status,legacy,run_count,total_rows,valid_count,inserted_count,skipped_count,duplicate_count,error_count,duration_ms,actor,first_imported_at,last_imported_at,created_at,updated_at)
    VALUES('batch:B1','B1','codes.xlsx','completed',0,1,3,3,3,0,0,0,12,'admin','2026-12-01 09:00:00','2026-12-01 09:00:00','2026-12-01 09:00:00','2026-12-01 09:00:00')`).run()
  const batchId = Number(batch.lastInsertRowid)
  const run = db.raw.prepare("INSERT INTO import_batch_runs(batch_id,run_key,file_name,total_rows,valid_count,inserted_count,actor,created_at) VALUES(?,?,?,?,?,?,?,?)")
    .run(batchId, 'run-1', 'codes.xlsx', 3, 3, 3, 'admin', '2026-12-01 09:00:00')
  const runId = Number(run.lastInsertRowid)
  const insertRow = db.raw.prepare('INSERT INTO import_batch_rows(batch_id,run_id,row_number,pid,did,license,outcome,reason_code,reason,record_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
  insertRow.run(batchId, runId, 1, 'P1', 'D1', 'L1', 'inserted', '', '', 1, '2026-12-01 09:00:00')
  insertRow.run(batchId, runId, 2, 'P1', 'D2', 'L2', 'inserted', '', '', 2, '2026-12-01 09:00:00')
  const insertAudit = db.raw.prepare('INSERT INTO audit_logs(action,entity_type,entity_id,pid,mac,did,client_ip,message,snapshot_json,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
  insertAudit.run('assigned', 'auth_code', 2, 'P1', 'AA:BB:CC:DD:EE:02', 'D2', '127.0.0.1', '授权码分配成功', null, '2026-12-02 10:00:00')
  insertAudit.run('updated', 'pid', null, 'P1', null, null, '127.0.0.1', '停止 PID 授权码分发', JSON.stringify({ distributionActive: false }), '2026-12-02 09:00:00')
  insertAudit.run('imported', 'import_batch', batchId, 'P1', null, null, '127.0.0.1', 'Excel 导入 3 条', JSON.stringify({ batchId }), '2026-12-01 09:00:00')
  insertAudit.run('deleted', 'auth_code', null, 'P9', null, null, '127.0.0.1', '删除授权码', null, '2026-12-03 09:00:00')
  if (options.archives !== false) {
    createArchiveDatabase(join(sourceDir, 'audit-archives', 'audit-2026-07.db'), [
      { createdAt: '2026-07-01 09:00:00', pid: 'P1', did: 'D1', message: '七月归档一' },
      { createdAt: '2026-07-02 09:00:00', pid: 'P1', did: 'D2', message: '七月归档二' },
    ])
    createArchiveDatabase(join(sourceDir, 'audit-archives', 'audit-2026-08.db'), [
      { createdAt: '2026-08-01 09:00:00', pid: 'P1', did: 'D1', message: '八月归档一' },
      { createdAt: '2026-08-02 09:00:00', pid: 'P1', did: 'D2', message: '八月归档二' },
      { createdAt: '2026-08-03 09:00:00', pid: 'P2', did: 'D3', message: '八月归档三' },
    ])
  }
  return { db, repo, batchId, runId, summary: SOURCE_SUMMARY }
}

function buildSourcePackage(sourceDir: string, overrides: Partial<BuildSnapshotOptions> = {}): BuiltSnapshotPackage {
  const workDir = tempDir('auth-mirror-pkg-work-')
  return buildSnapshotPackage({
    workDir,
    databasePath: join(sourceDir, 'auth-platform.db'),
    archiveDir: join(sourceDir, 'audit-archives'),
    snapshotId: randomUUID(),
    generatedAt: '2026-12-29T10:00:00.000Z',
    ...overrides,
  })
}

/** Seeds the mirror target with recognizable local data + an old archive that must disappear after import. */
function seedMirrorTarget(dir: string) {
  const db = new Database(join(dir, 'auth-platform.db'), { dataDir: dir })
  const repo = new AuthCodeRepository(db)
  repo.create({ pid: 'P9', did: 'D9', license: 'L9', payload: {}, sourceBatch: 'OLD' })
  db.raw.prepare("INSERT INTO audit_logs(action,entity_type,entity_id,pid,message,created_at) VALUES('created','auth_code',1,'P9','本地旧数据','2026-01-01 00:00:00')").run()
  db.raw.prepare("INSERT INTO pid_metadata(pid,remark,updated_at) VALUES('P9','旧备注','2026-01-01 00:00:00')").run()
  createArchiveDatabase(join(dir, 'audit-archives', 'audit-2026-01.db'), [{ createdAt: '2026-01-05 09:00:00', pid: 'P9', did: 'D9', message: '旧归档' }])
  return { db, repo }
}

function previewRequest(app: Awaited<ReturnType<typeof buildApp>>, cookie: string, buffer: Buffer) {
  return app.inject({ method: 'POST', url: '/api/admin/mirror/preview', headers: { cookie, 'content-type': 'application/gzip' }, payload: buffer })
}
function importRequest(app: Awaited<ReturnType<typeof buildApp>>, cookie: string, previewId: unknown) {
  return app.inject({ method: 'POST', url: '/api/admin/mirror/import', headers: { cookie }, payload: { previewId } })
}
function mirrorStatus(app: Awaited<ReturnType<typeof buildApp>>, cookie: string) {
  return app.inject({ method: 'GET', url: '/api/admin/mirror/status', headers: { cookie } })
}
function activeArchives(dir: string): string[] {
  const archiveDir = join(dir, 'audit-archives')
  return existsSync(archiveDir) ? readdirSync(archiveDir).sort() : []
}
function backupEntries(dir: string): string[] {
  const backupDir = join(dir, 'backups')
  return existsSync(backupDir) ? readdirSync(backupDir).filter((name) => name.startsWith('pre-mirror-import-')).sort() : []
}
function stagingEntries(dir: string): string[] {
  const staging = join(dir, 'mirror-staging')
  return existsSync(staging) ? readdirSync(staging).sort() : []
}
function leftoverTempFiles(dir: string): string[] {
  return readdirSync(dir).filter((name) => name.startsWith('.mirror-state-') || name.startsWith('.mirror-import-') || name.startsWith('.data-upload-'))
}
function metaEntry(index: number, overrides: Partial<MirrorSnapshotMeta> = {}): MirrorSnapshotMeta {
  return {
    snapshotId: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    generatedAt: '2026-12-01T00:00:00.000Z',
    importedAt: new Date(Date.UTC(2026, 11, 1, 0, index)).toISOString(),
    appVersion: '2.2.0', schemaVersion: 4, mainSha256: 'a'.repeat(64), mainBytes: 128, archiveCount: 1,
    summary: { totalCodes: index, availableCodes: 0, assignedCodes: 0, pidCount: 0, auditCount: 0, importBatchCount: 0 },
    ...overrides,
  }
}

interface Harness {
  targetDir: string
  sourceDir: string
  app: Awaited<ReturnType<typeof buildApp>>
  db: Database
  config: AppConfig
  cookie: string
  pkg: BuiltSnapshotPackage
}
async function setupHarness(options: { appOptions?: AppOptions; preState?: unknown; packageOverrides?: Partial<BuildSnapshotOptions>; configOverrides?: Partial<AppConfig>; seedTarget?: boolean } = {}): Promise<Harness> {
  const sourceDir = tempDir('auth-mirror-source-')
  const source = seedLatestSource(sourceDir)
  source.db.close()
  const pkg = buildSourcePackage(sourceDir, options.packageOverrides)
  const targetDir = tempDir('auth-mirror-target-')
  if (options.preState !== undefined) writeFileSync(join(targetDir, 'mirror-state.json'), JSON.stringify(options.preState, null, 2))
  const target = options.seedTarget === false ? { db: new Database(join(targetDir, 'auth-platform.db'), { dataDir: targetDir }), repo: null } : seedMirrorTarget(targetDir)
  const config = baseConfig(targetDir, options.configOverrides)
  const app = await buildApp(config, target.db, options.appOptions ?? {})
  const cookie = await login(app, config)
  return { targetDir, sourceDir, app, db: target.db, config, cookie, pkg }
}

describe('mirror import — preview, full import and post-import reads', () => {
  it('previews and imports a full package: backs up, replaces DB data in place, swaps archives, records state and keeps reads working', async () => {
    const h = await setupHarness()
    try {
      const { app, cookie, targetDir, db, pkg } = h
      const session = await app.inject({ method: 'GET', url: '/api/admin/session', headers: { cookie } })
      expect(session.json().data).toMatchObject({ deploymentMode: 'mirror', distributionEnabled: false })

      const preview = await previewRequest(app, cookie, pkg.buffer)
      expect(preview.statusCode).toBe(200)
      const previewData = preview.json().data
      expect(previewData.previewId).toMatch(UUID)
      expect(previewData.expiresAt).toMatch(ISO)
      expect(Date.parse(previewData.expiresAt)).toBeGreaterThan(Date.now())
      expect(previewData.warnings).toContain('将清除本地全部数据')
      expect(previewData.current).toBeNull()
      expect(previewData.incoming).toEqual({
        snapshotId: pkg.manifest.snapshotId, generatedAt: pkg.manifest.generatedAt, appVersion: pkg.manifest.appVersion,
        schemaVersion: 4, mainSha256: pkg.manifest.mainDatabase.sha256, mainBytes: pkg.manifest.mainDatabase.bytes,
        archiveCount: 2, archives: pkg.manifest.archiveSet, summary: SOURCE_SUMMARY,
      })
      // Preview only staged files: local data and archives are untouched.
      const stagingDir = join(targetDir, 'mirror-staging', previewData.previewId)
      expect(existsSync(join(stagingDir, 'main.db'))).toBe(true)
      expect(readdirSync(join(stagingDir, 'archives')).sort()).toEqual(SOURCE_ARCHIVES.map((item) => item.file))
      expect(activeArchives(targetDir)).toEqual(['audit-2026-01.db'])
      expect((db.raw.prepare("SELECT COUNT(*) count FROM auth_codes WHERE pid='P9'").get() as { count: number }).count).toBe(1)
      expect((db.raw.prepare("SELECT COUNT(*) count FROM auth_codes WHERE pid='P1'").get() as { count: number }).count).toBe(0)
      expect(stagingEntries(targetDir)).toEqual([previewData.previewId])

      const imported = await importRequest(app, cookie, previewData.previewId)
      expect(imported.statusCode).toBe(200)
      const importData = imported.json().data
      expect(importData.current).toMatchObject({
        snapshotId: pkg.manifest.snapshotId, generatedAt: '2026-12-29T10:00:00.000Z', appVersion: '2.2.0', schemaVersion: 4,
        mainSha256: pkg.manifest.mainDatabase.sha256, mainBytes: pkg.manifest.mainDatabase.bytes, archiveCount: 2, summary: SOURCE_SUMMARY,
      })
      expect(importData.current.importedAt).toMatch(ISO)
      expect(importData.history).toEqual([importData.current])

      // Database contents replaced, old data gone.
      const codes = db.raw.prepare('SELECT pid,did,license,status,assigned_mac,source_batch FROM auth_codes ORDER BY id').all() as Record<string, unknown>[]
      expect(codes).toEqual([
        { pid: 'P1', did: 'D1', license: 'L1', status: 'available', assigned_mac: null, source_batch: 'B1' },
        { pid: 'P1', did: 'D2', license: 'L2', status: 'assigned', assigned_mac: 'AA:BB:CC:DD:EE:02', source_batch: 'B1' },
        { pid: 'P2', did: 'D3', license: 'L3', status: 'available', assigned_mac: null, source_batch: 'B2' },
      ])
      expect(db.raw.prepare('SELECT pid,remark FROM pid_metadata ORDER BY pid').all()).toEqual([{ pid: 'P1', remark: '产品一' }])
      expect(db.raw.prepare('SELECT pid,count,target_count,note,active FROM production_counters').all()).toEqual([{ pid: 'P1', count: 5, target_count: 10, note: '备注', active: 1 }])
      expect(db.raw.prepare('SELECT pid,active FROM pid_distribution_controls').all()).toEqual([{ pid: 'P1', active: 0 }])
      expect(db.raw.prepare('SELECT COUNT(*) count FROM audit_logs').get()).toEqual({ count: 4 })
      expect(db.raw.prepare('SELECT COUNT(*) count FROM import_batches').get()).toEqual({ count: 1 })
      expect(db.raw.prepare('SELECT COUNT(*) count FROM import_batch_runs').get()).toEqual({ count: 1 })
      expect(db.raw.prepare('SELECT COUNT(*) count FROM import_batch_rows').get()).toEqual({ count: 2 })
      expect(db.raw.prepare("SELECT value FROM schema_meta WHERE key='schema_version'").get()).toEqual({ value: '4' })
      expect((db.raw.prepare("SELECT COUNT(*) count FROM schema_migrations WHERE status='applied'").get() as { count: number }).count).toBe(4)
      expect(quickCheckFile(join(targetDir, 'auth-platform.db'))).toBe('ok')
      // Foreign keys are re-enabled and the data passes the FK check.
      expect(db.raw.prepare('PRAGMA foreign_keys').get()).toEqual({ foreign_keys: 1 })
      expect(db.raw.prepare('PRAGMA foreign_key_check').all()).toEqual([])
      expect(() => db.raw.prepare("INSERT INTO import_batch_rows(batch_id,run_id,row_number,pid,did,outcome,reason,created_at) VALUES(99,99,1,'X','Y','inserted','','2026-12-01 00:00:00')").run()).toThrow(/FOREIGN KEY constraint failed/)
      // SQLite sequences follow the imported data.
      expect(db.raw.prepare("SELECT seq FROM sqlite_sequence WHERE name='auth_codes'").get()).toEqual({ seq: 3 })

      // Active archive directory contains only the new archives (no old file, no WAL/SHM sidecars).
      expect(activeArchives(targetDir)).toEqual(['audit-2026-07.db', 'audit-2026-08.db'])
      expect(existsSync(join(targetDir, 'audit-archives', 'audit-2026-01.db'))).toBe(false)
      for (const file of SOURCE_ARCHIVES) {
        const path = join(targetDir, 'audit-archives', file.file)
        expect(quickCheckFile(path)).toBe('ok')
        const archiveDb = new DatabaseSync(path, { readOnly: true })
        try { expect(archiveDb.prepare('SELECT COUNT(*) count FROM audit_logs').get()).toEqual({ count: file.rows }) } finally { archiveDb.close() }
      }

      // Backups: pre-import main snapshot and archive copy.
      const backups = backupEntries(targetDir)
      const dbBackups = backups.filter((name) => name.endsWith('.db'))
      expect(dbBackups).toHaveLength(1)
      const stamp = dbBackups[0]!.replace(/\.db$/, '')
      expect(backups).toContain(`${stamp}-archives`)
      const backupDb = new DatabaseSync(join(targetDir, 'backups', dbBackups[0]!), { readOnly: true })
      try {
        expect(backupDb.prepare("SELECT did FROM auth_codes WHERE pid='P9'").get()).toEqual({ did: 'D9' })
        expect(backupDb.prepare("SELECT COUNT(*) count FROM auth_codes WHERE pid='P1'").get()).toEqual({ count: 0 })
      } finally { backupDb.close() }
      expect(readdirSync(join(targetDir, 'backups', `${stamp}-archives`))).toEqual(['audit-2026-01.db'])

      // Mirror state + cleanup.
      const state = JSON.parse(readFileSync(join(targetDir, 'mirror-state.json'), 'utf8'))
      expect(Object.keys(state).sort()).toEqual(['current', 'history'])
      expect(state.current).toEqual(importData.current)
      expect(state.history).toEqual([importData.current])
      expect(stagingEntries(targetDir)).toEqual([])
      expect(leftoverTempFiles(targetDir)).toEqual([])

      // Existing read APIs keep working with the same session (no restart / no re-login).
      const codesApi = await app.inject({ method: 'GET', url: '/api/admin/codes?page=1&pageSize=20', headers: { cookie } })
      expect(codesApi.statusCode).toBe(200)
      expect(codesApi.json().data.total).toBe(3)
      expect(codesApi.json().data.items.map((item: { did: string }) => item.did)).toEqual(['D3', 'D2', 'D1'])
      const pidsApi = await app.inject({ method: 'GET', url: '/api/admin/pids?page=1&pageSize=20', headers: { cookie } })
      expect(pidsApi.statusCode).toBe(200)
      expect(pidsApi.json().data.items.map((item: { pid: string }) => item.pid)).toEqual(['P1', 'P2'])
      expect(pidsApi.json().data.items[0]).toMatchObject({ pid: 'P1', totalCodes: 2, availableCodes: 1, assignedCodes: 1, remark: '产品一', distributionActive: 0 })
      const overview = await app.inject({ method: 'GET', url: '/api/admin/overview', headers: { cookie } })
      expect(overview.statusCode).toBe(200)
      expect(overview.json().data.summary).toMatchObject({ totalCodes: 3, pidCount: 2, availableCodes: 2, assignedCodes: 1, distributionRequests: 1 })
      expect(overview.json().data.activeProductionCounters).toHaveLength(1)
      const allocations = await app.inject({ method: 'GET', url: '/api/admin/records/allocations?page=1&pageSize=20', headers: { cookie } })
      expect(allocations.statusCode).toBe(200)
      expect(allocations.json().data.items.map((item: { did: string }) => item.did)).toEqual(['D2'])
      const logs = await app.inject({ method: 'GET', url: '/api/admin/records/logs?page=1&pageSize=20', headers: { cookie } })
      expect(logs.statusCode).toBe(200)
      expect(logs.json().data.total).toBe(4)
      const archiveList = await app.inject({ method: 'GET', url: '/api/admin/records/log-archives', headers: { cookie } })
      expect(archiveList.statusCode).toBe(200)
      expect(archiveList.json().data.items.map((item: { file: string; count: number }) => [item.file, item.count])).toEqual([['audit-2026-08.db', 3], ['audit-2026-07.db', 2]])
      const archivedLogs = await app.inject({ method: 'GET', url: '/api/admin/records/logs?archive=audit-2026-08.db&page=1&pageSize=20', headers: { cookie } })
      expect(archivedLogs.statusCode).toBe(200)
      expect(archivedLogs.json().data.total).toBe(3)
      const batches = await app.inject({ method: 'GET', url: '/api/admin/import-batches?page=1&pageSize=20', headers: { cookie } })
      expect(batches.statusCode).toBe(200)
      expect(batches.json().data.total).toBe(1)
      expect(batches.json().data.items[0]).toMatchObject({ sourceBatch: 'B1', insertedCount: 3 })
      const batchRows = await app.inject({ method: 'GET', url: '/api/admin/import-batches/1/rows?page=1&pageSize=50', headers: { cookie } })
      expect(batchRows.statusCode).toBe(200)
      expect(batchRows.json().data.items).toHaveLength(2)
      // New inventory writes use the imported sequence and keep working.
      const created = await app.inject({ method: 'POST', url: '/api/admin/codes', headers: { cookie }, payload: { pid: 'P3', did: 'D4', license: 'L4', payload: {} } })
      expect(created.statusCode).toBe(200)
      expect(created.json().data.id).toBe(4)
      // The import ledger sequence follows the imported batches as well.
      expect(Number(db.raw.prepare("INSERT INTO import_batches(batch_key,source_batch) VALUES('batch:NEW','NEW')").run().lastInsertRowid)).toBe(2)
      const status = await mirrorStatus(app, cookie)
      expect(status.json()).toEqual({ success: true, data: { mirrorMode: true, current: importData.current, history: importData.history } })
      const sessionAfter = await app.inject({ method: 'GET', url: '/api/admin/session', headers: { cookie } })
      expect(sessionAfter.statusCode).toBe(200)
    } finally {
      await h.app.close()
    }
  })
})

describe('mirror import — cloud remark tables', () => {
  it('replaces cloud remarks and their sync meta with the snapshot values and exposes them through status, PID and export APIs', async () => {
    const sourceDir = tempDir('auth-mirror-cloud-source-')
    const source = seedLatestSource(sourceDir)
    source.db.raw.prepare("INSERT INTO cloud_pid_remarks(pid,remark,updated_at) VALUES('P1','云端产品一','2026-12-20 01:02:03')").run()
    source.db.raw.prepare("INSERT INTO cloud_pid_remarks(pid,remark,updated_at) VALUES('P2','云端产品二','2026-12-20 01:02:04')").run()
    source.db.raw.prepare(`UPDATE cloud_pid_remarks_meta SET version='snapshot-version',last_attempt_at='2026-12-20T01:02:03.000Z',last_success_at='2026-12-20T01:02:04.000Z',last_error=NULL,item_count=2,updated_at='2026-12-20T01:02:04.000Z' WHERE id=1`).run()
    source.db.close()
    const pkg = buildSourcePackage(sourceDir)
    const targetDir = tempDir('auth-mirror-cloud-target-')
    const target = seedMirrorTarget(targetDir)
    target.db.raw.prepare("INSERT INTO cloud_pid_remarks(pid,remark,updated_at) VALUES('P9','旧云端备注','2026-01-01 00:00:00')").run()
    target.db.raw.prepare("UPDATE cloud_pid_remarks_meta SET version='old-version',last_success_at='2026-01-01T00:00:00.000Z',item_count=1 WHERE id=1").run()
    const config = baseConfig(targetDir)
    const app = await buildApp(config, target.db)
    try {
      const cookie = await login(app, config)
      // Status reads the database meta live, even when pulling is not configured on this instance.
      const statusBefore = await app.inject({ method: 'GET', url: '/api/admin/device-remarks/status', headers: { cookie } })
      expect(statusBefore.json().data).toMatchObject({
        configured: false, url: null, intervalMinutes: 30, running: false,
        version: 'old-version', count: 1, lastSuccessAt: '2026-01-01T00:00:00.000Z', nextScheduledAt: null,
      })
      const preview = await previewRequest(app, cookie, pkg.buffer)
      expect(preview.statusCode).toBe(200)
      expect(preview.json().data.warnings.join(' ')).not.toMatch(/schema v/)
      const imported = await importRequest(app, cookie, preview.json().data.previewId)
      expect(imported.statusCode).toBe(200)
      expect(target.db.raw.prepare('SELECT pid,remark,updated_at FROM cloud_pid_remarks ORDER BY pid').all()).toEqual([
        { pid: 'P1', remark: '云端产品一', updated_at: '2026-12-20 01:02:03' },
        { pid: 'P2', remark: '云端产品二', updated_at: '2026-12-20 01:02:04' },
      ])
      expect(target.db.raw.prepare('SELECT version,last_attempt_at,last_success_at,last_error,item_count,updated_at FROM cloud_pid_remarks_meta WHERE id=1').get()).toEqual({
        version: 'snapshot-version', last_attempt_at: '2026-12-20T01:02:03.000Z', last_success_at: '2026-12-20T01:02:04.000Z',
        last_error: null, item_count: 2, updated_at: '2026-12-20T01:02:04.000Z',
      })
      const statusAfter = await app.inject({ method: 'GET', url: '/api/admin/device-remarks/status', headers: { cookie } })
      expect(statusAfter.json().data).toMatchObject({
        configured: false, url: null, intervalMinutes: 30, running: false,
        version: 'snapshot-version', count: 2, lastAttemptAt: '2026-12-20T01:02:03.000Z',
        lastSuccessAt: '2026-12-20T01:02:04.000Z', lastError: null, nextScheduledAt: null,
      })
      // Cloud remarks shadow the imported local remarks ('产品一') in PID list/export reads.
      const pids = await app.inject({ method: 'GET', url: '/api/admin/pids?page=1&pageSize=20', headers: { cookie } })
      expect(pids.json().data.items.find((item: { pid: string }) => item.pid === 'P1')).toMatchObject({
        remark: '云端产品一', remarkSource: 'cloud', remarkUpdatedAt: '2026-12-20 01:02:03',
      })
      const exported = await app.inject({ method: 'GET', url: '/api/admin/exports/pid-remarks', headers: { cookie } })
      expect(JSON.parse(exported.body)).toEqual([
        { pid: 'P1', remark: '云端产品一' },
        { pid: 'P2', remark: '云端产品二' },
      ])
    } finally {
      await app.close()
    }
  })
})

describe('mirror import — package validation', () => {
  it('rejects missing/extra archives, hash/size/row mismatches and schema mismatches without touching local data', async () => {
    const h = await setupHarness()
    try {
      const { app, cookie, targetDir, db } = h
      const before = {
        codes: db.raw.prepare('SELECT COUNT(*) count FROM auth_codes').get(),
        audit: db.raw.prepare('SELECT COUNT(*) count FROM audit_logs').get(),
        archives: activeArchives(targetDir),
        state: existsSync(join(targetDir, 'mirror-state.json')),
      }
      const cases: { name: string; buffer: Buffer; pattern: RegExp }[] = []
      // Missing an archive listed in the manifest.
      cases.push({ name: 'missing-archive', buffer: buildSourcePackage(h.sourceDir, { omitEntries: ['archives/audit-2026-07.db'] }).buffer, pattern: /缺少清单引用的归档/ })
      // An archive entry that is not listed in the manifest.
      cases.push({
        name: 'extra-archive',
        buffer: buildSourcePackage(h.sourceDir, {
          extraEntries: [{ name: 'archives/audit-2026-09.db', data: readFileSync(join(h.sourceDir, 'audit-archives', 'audit-2026-07.db')) }],
        }).buffer,
        pattern: /清单外的归档/,
      })
      // Hash mismatch on an archive.
      cases.push({
        name: 'archive-hash',
        buffer: buildSourcePackage(h.sourceDir, { transformManifest: (manifest) => { manifest.archiveSet[0]!.sha256 = '0'.repeat(64) } }).buffer,
        pattern: /归档 .* 哈希与清单不一致/,
      })
      // Size mismatch on an archive.
      cases.push({
        name: 'archive-bytes',
        buffer: buildSourcePackage(h.sourceDir, { transformManifest: (manifest) => { manifest.archiveSet[0]!.bytes = 1 } }).buffer,
        pattern: /归档 .* 大小与清单不一致/,
      })
      // Row count mismatch on an archive.
      cases.push({
        name: 'archive-rows',
        buffer: buildSourcePackage(h.sourceDir, { transformManifest: (manifest) => { manifest.archiveSet[0]!.rows = 999 } }).buffer,
        pattern: /归档 .* 行数与清单不一致/,
      })
      // Main hash mismatch.
      cases.push({
        name: 'main-hash',
        buffer: buildSourcePackage(h.sourceDir, { transformManifest: (manifest) => { manifest.mainDatabase.sha256 = 'f'.repeat(64) } }).buffer,
        pattern: /main\.db 哈希与清单不一致/,
      })
      // Manifest schema version disagrees with the database's schema_meta.
      cases.push({
        name: 'schema-mismatch',
        buffer: buildSourcePackage(h.sourceDir, { transformManifest: (manifest) => { manifest.schemaVersion = 2 } }).buffer,
        pattern: /主库 schema 版本.*与清单.*不一致/,
        // The manifest is v2 while data is v4; preview compares DB version with manifest before migrating.
      })
      // Schema drift: a table that the local database does not have.
      const driftDbPath = join(tempDir('auth-mirror-drift-'), 'auth-platform.db')
      vacuumIntoFile(join(h.sourceDir, 'auth-platform.db'), driftDbPath)
      const driftDb = new DatabaseSync(driftDbPath)
      driftDb.exec('CREATE TABLE extra_table (id INTEGER PRIMARY KEY, note TEXT)')
      driftDb.close()
      cases.push({
        name: 'schema-drift',
        buffer: buildSourcePackage(h.sourceDir, { databasePath: driftDbPath, archiveDir: undefined }).buffer,
        pattern: /结构不一致/,
      })

      for (const item of cases) {
        const response = await previewRequest(app, cookie, item.buffer)
        expect(response.statusCode, item.name).toBe(400)
        expect(response.json().success, item.name).toBe(false)
        expect(response.json().message, item.name).toMatch(item.pattern)
        expect(stagingEntries(targetDir), item.name).toEqual([])
        expect(activeArchives(targetDir), item.name).toEqual(before.archives)
        expect(db.raw.prepare('SELECT COUNT(*) count FROM auth_codes').get(), item.name).toEqual(before.codes)
        expect(db.raw.prepare('SELECT COUNT(*) count FROM audit_logs').get(), item.name).toEqual(before.audit)
        expect(existsSync(join(targetDir, 'mirror-state.json')), item.name).toBe(before.state)
      }
      expect(leftoverTempFiles(targetDir)).toEqual([])
    } finally {
      await h.app.close()
    }
  })

  it('rejects broken manifests, missing files, corrupt SQLite data, higher schema versions and unsafe tar entries with 400', async () => {
    const h = await setupHarness()
    try {
      const { app, cookie, targetDir, db, sourceDir } = h
      const beforeCodes = db.raw.prepare('SELECT COUNT(*) count FROM auth_codes').get()
      // Missing manifest / main.db.
      for (const [omit, pattern] of [['manifest.json', /缺少 manifest\.json/], ['main.db', /缺少 main\.db/]] as const) {
        const response = await previewRequest(app, cookie, buildSourcePackage(sourceDir, { omitEntries: [omit] }).buffer)
        expect(response.statusCode, omit).toBe(400)
        expect(response.json().message, omit).toMatch(pattern)
      }
      // Invalid manifest JSON / wrong format / wrong formatVersion / bad fields.
      const invalidManifests: [string, RegExp][] = [
        [{ manifestText: '{broken' }, /manifest\.json 不是有效的 JSON/],
        [{ transformManifest: (manifest) => { (manifest as { format: string }).format = 'other' } }, /format 必须为 macauth\.snapshot/],
        [{ transformManifest: (manifest) => { (manifest as { formatVersion: number }).formatVersion = 2 } }, /仅支持 formatVersion 1/],
        [{ transformManifest: (manifest) => { manifest.snapshotId = '' } }, /snapshotId/],
        [{ transformManifest: (manifest) => { manifest.generatedAt = 'not-a-date' } }, /generatedAt/],
        [{ transformManifest: (manifest) => { manifest.uploadIntervalMinutes = 0 } }, /uploadIntervalMinutes/],
        [{ transformManifest: (manifest) => { (manifest.mainDatabase as { fileName: string }).fileName = 'other.db' } }, /fileName/],
        [{ transformManifest: (manifest) => { manifest.mainDatabase.sha256 = 'ABC' } }, /sha256/],
        [{ transformManifest: (manifest) => { manifest.archiveSet[0]!.file = 'audit-bad.db' } }, /归档文件名不合法/],
        [{ transformManifest: (manifest) => { manifest.archiveSet.push({ ...manifest.archiveSet[0]! }) } }, /归档文件重复/],
        [{ transformManifest: (manifest) => { manifest.archiveSet[0]!.rows = -1 } }, /rows 无效/],
      ]
      for (const [options, pattern] of invalidManifests) {
        const response = await previewRequest(app, cookie, buildSourcePackage(sourceDir, options as Partial<BuildSnapshotOptions>).buffer)
        expect(response.statusCode, String(pattern)).toBe(400)
        expect(response.json().message, String(pattern)).toMatch(pattern)
      }
      // Higher schema version (both manifest and DB claim v5): explicit upgrade instruction.
      const highDir = tempDir('auth-mirror-high-')
      vacuumIntoFile(join(sourceDir, 'auth-platform.db'), join(highDir, 'auth-platform.db'))
      const highDb = new DatabaseSync(join(highDir, 'auth-platform.db'))
      highDb.exec("UPDATE schema_meta SET value='5' WHERE key='schema_version'")
      highDb.close()
      const high = await previewRequest(app, cookie, buildSourcePackage(sourceDir, { databasePath: join(highDir, 'auth-platform.db'), archiveDir: undefined }).buffer)
      expect(high.statusCode).toBe(400)
      expect(high.json().message).toMatch(/高于当前程序支持的最高版本/)
      expect(high.json().message).toMatch(/升级/)
      expect(high.json().message).toContain('v5')

      // Garbage main.db with matching hash → rejected as invalid SQLite (400, not 500).
      const garbageMain = Buffer.from('this is definitely not a sqlite database')
      const garbage = await previewRequest(app, cookie, buildSourcePackage(sourceDir, { mainDataOverride: garbageMain, schemaVersionOverride: 4, archiveDir: undefined }).buffer)
      expect(garbage.statusCode).toBe(400)
      expect(garbage.json().message).toMatch(/main\.db/)

      // Missing core table with consistent schema_meta/manifest.
      const coreDir = tempDir('auth-mirror-core-')
      const corePath = join(coreDir, 'auth-platform.db')
      const coreDb = new DatabaseSync(corePath)
      coreDb.exec(`PRAGMA journal_mode=WAL;
        CREATE TABLE audit_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, action TEXT NOT NULL, entity_type TEXT NOT NULL, message TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
        CREATE TABLE schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        INSERT INTO schema_meta(key,value) VALUES('schema_version','3');`)
      coreDb.close()
      const missingCore = await previewRequest(app, cookie, buildSourcePackage(sourceDir, { databasePath: corePath, archiveDir: undefined }).buffer)
      expect(missingCore.statusCode).toBe(400)
      expect(missingCore.json().message).toMatch(/缺少核心表/)

      // Corrupt archive whose hash/bytes/rows match the manifest (quick_check failure → 400).
      const corruptArchive = Buffer.from('not a sqlite archive at all')
      const corrupt = await previewRequest(app, cookie, buildSourcePackage(sourceDir, { archiveDataOverrides: { 'audit-2026-07.db': corruptArchive }, archiveRowsOverrides: { 'audit-2026-07.db': 2 } }).buffer)
      expect(corrupt.statusCode).toBe(400)
      expect(corrupt.json().message).toMatch(/归档 audit-2026-07\.db/)

      // Unsafe tar entries / duplicate entries / symlink entries never reach SQLite and leave no files outside staging.
      const validEntries = await extractTarGz({ buffer: h.pkg.buffer }, join(tempDir('auth-mirror-entries-'), 'out'))
      const manifestData = readFileSync(validEntries.files.find((file) => file.name === 'manifest.json')!.path)
      const mainData = readFileSync(validEntries.files.find((file) => file.name === 'main.db')!.path)
      const traversal = buildRawPackage([
        { name: 'manifest.json', data: manifestData },
        { name: 'main.db', data: mainData },
        { name: '../outside.txt', data: Buffer.from('evil') },
      ])
      await expectPreviewRejected(app, cookie, traversal, 400, /路径|不安全|不允许/)
      const duplicate = buildRawPackage([
        { name: 'manifest.json', data: manifestData },
        { name: 'manifest.json', data: manifestData },
        { name: 'main.db', data: mainData },
      ])
      await expectPreviewRejected(app, cookie, duplicate, 400, /重复条目/)
      const symlink = buildRawPackage([
        { name: 'manifest.json', data: manifestData },
        { name: 'main.db', data: mainData },
        { name: 'link', type: '2', linkname: '/etc/passwd' },
      ])
      await expectPreviewRejected(app, cookie, symlink, 400, /不支持的 tar 条目类型/)

      // Bad gzip / empty body / wrong content type.
      await expectPreviewRejected(app, cookie, Buffer.from('not gzip at all'), 400, /gzip|数据包/)
      const empty = await app.inject({ method: 'POST', url: '/api/admin/mirror/preview', headers: { cookie, 'content-type': 'application/gzip' }, payload: Buffer.alloc(0) })
      expect(empty.statusCode).toBe(400)
      expect(empty.json().message).toMatch(/为空/)
      const wrongType = await app.inject({ method: 'POST', url: '/api/admin/mirror/preview', headers: { cookie, 'content-type': 'application/json' }, payload: { hello: 'world' } })
      expect(wrongType.statusCode).toBe(400)
      expect(wrongType.json().message).toMatch(/application\/gzip/)
      // Manifest-only parse failure does not leak staged files either.
      expect(stagingEntries(targetDir)).toEqual([])
      expect(existsSync(join(targetDir, 'outside.txt'))).toBe(false)
      expect(db.raw.prepare('SELECT COUNT(*) count FROM auth_codes').get()).toEqual(beforeCodes)
      expect(activeArchives(targetDir)).toEqual(['audit-2026-01.db'])
      expect(leftoverTempFiles(targetDir)).toEqual([])
    } finally {
      await h.app.close()
    }
  })

  async function expectPreviewRejected(app: Awaited<ReturnType<typeof buildApp>>, cookie: string, buffer: Buffer, status: number, pattern: RegExp) {
    const response = await previewRequest(app, cookie, buffer)
    expect(response.statusCode).toBe(status)
    expect(response.json().success).toBe(false)
    expect(response.json().message).toMatch(pattern)
  }

  it('rejects oversized packages with 413 and accepts a >2 MiB package through the streaming gzip parser', async () => {
    const sourceDir = tempDir('auth-mirror-limit-source-')
    seedLatestSource(sourceDir).db.close()
    const pkg = buildSourcePackage(sourceDir)
    // Tight limits on a dedicated mirror instance: compressed and decompressed ceilings both return 413.
    for (const limits of [
      { maxCompressedBytes: pkg.buffer.length - 1 },
      { maxDecompressedBytes: 1024 },
    ]) {
      const targetDir = tempDir('auth-mirror-limit-target-')
      const target = seedMirrorTarget(targetDir)
      const config = baseConfig(targetDir)
      const app = await buildApp(config, target.db, { mirror: { limits } })
      try {
        const cookie = await login(app, config)
        const response = await previewRequest(app, cookie, pkg.buffer)
        expect(response.statusCode).toBe(413)
        expect(response.json().success).toBe(false)
        expect(response.json().message).toMatch(/上限|过大/)
        expect(stagingEntries(targetDir)).toEqual([])
        expect((target.db.raw.prepare('SELECT COUNT(*) count FROM auth_codes').get() as { count: number }).count).toBe(1)
      } finally {
        await app.close()
      }
    }

    // A package larger than the 2 MiB JSON body limit still previews (raw gzip body is streamed to disk).
    const bigDir = tempDir('auth-mirror-big-source-')
    const bigDb = new Database(join(bigDir, 'auth-platform.db'), { dataDir: bigDir })
    const repo = new AuthCodeRepository(bigDb)
    repo.create({ pid: 'BIG', did: 'BD', license: 'BL', payload: {}, sourceBatch: 'BIG' })
    const blob = randomBytes(2_200_000).toString('base64')
    bigDb.raw.prepare("INSERT INTO audit_logs(action,entity_type,message,snapshot_json,created_at) VALUES('updated','auth_code','大快照',?,'2026-12-01 00:00:00')").run(blob)
    const bigPkg = buildSnapshotPackage({ workDir: tempDir('auth-mirror-big-work-'), liveDatabase: bigDb.raw, archiveDir: join(bigDir, 'audit-archives'), generatedAt: '2026-12-29T10:00:00.000Z' })
    bigDb.close()
    expect(bigPkg.buffer.length).toBeGreaterThan(2 * 1024 * 1024)
    const bigTargetDir = tempDir('auth-mirror-big-target-')
    const bigTarget = seedMirrorTarget(bigTargetDir)
    const bigConfig = baseConfig(bigTargetDir)
    const bigApp = await buildApp(bigConfig, bigTarget.db)
    try {
      const cookie = await login(bigApp, bigConfig)
      const response = await previewRequest(bigApp, cookie, bigPkg.buffer)
      expect(response.statusCode).toBe(200)
      expect(response.json().data.incoming.archiveCount).toBe(0)
      expect(response.json().data.incoming.summary.totalCodes).toBe(1)
      expect(response.json().data.current).toBeNull()
    } finally {
      await bigApp.close()
    }
  })

  it('rejects a package whose extra table drifts from the local schema', async () => {
    const h = await setupHarness()
    try {
      const { app, cookie, targetDir, db, sourceDir } = h
      const driftDir = tempDir('auth-mirror-drift-table-')
      const driftPath = join(driftDir, 'auth-platform.db')
      vacuumIntoFile(join(sourceDir, 'auth-platform.db'), driftPath)
      const drift = new DatabaseSync(driftPath)
      drift.exec('CREATE TABLE unexpected_table (id INTEGER PRIMARY KEY)')
      drift.close()
      const driftPkg = buildSourcePackage(sourceDir, { databasePath: driftPath })
      const response = await previewRequest(app, cookie, driftPkg.buffer)
      expect(response.statusCode).toBe(400)
      expect(response.json().message).toMatch(/结构不一致/)
      expect(response.json().message).toContain('unexpected_table')
      expect(db.raw.prepare('SELECT COUNT(*) count FROM auth_codes').get()).toEqual({ count: 1 })
      expect(activeArchives(targetDir)).toEqual(['audit-2026-01.db'])
    } finally {
      await h.app.close()
    }
  })
})

describe('mirror import — old schema migration', () => {
  it('migrates a v2 staged copy to v4 (backfilling the import ledger and creating the cloud remark schema) without touching the live database', async () => {
    const sourceDir = tempDir('auth-mirror-legacy-source-')
    const legacy = createLegacyDatabase(join(sourceDir, 'auth-platform.db'), { schemaMeta: '2', counterColumns: true })
    seedLegacyDatabase(legacy, {
      codes: [
        { id: 1, pid: 'L1', did: 'LD1', license: 'LL1', sourceBatch: 'LEG-A', status: 'available' },
        { id: 2, pid: 'L1', did: 'LD2', license: 'LL2', sourceBatch: 'LEG-A', status: 'assigned', assignedMac: 'AA:BB:CC:DD:EE:11', assignedAt: '2026-09-01 10:30:00' },
        { id: 3, pid: 'L2', did: 'LD3', license: 'LL3', sourceBatch: 'LEG-B', status: 'available' },
      ],
      imported: [
        { id: 1, entityId: 1, pid: 'L1', did: 'LD1', createdAt: '2026-09-01 10:00:00' },
        { id: 2, entityId: 2, pid: 'L1', did: 'LD2', createdAt: '2026-09-01 10:01:00' },
        { id: 3, entityId: 3, pid: 'L2', did: 'LD3', createdAt: '2026-09-02 10:00:00' },
      ],
      otherAudit: [{ id: 4, action: 'assigned', entityId: 2, pid: 'L1', did: 'LD2', message: '授权码分配成功', createdAt: '2026-09-02 11:00:00' }],
      counter: { pid: 'L1', count: 4, targetCount: 9, note: '旧计数' },
    })
    createArchiveDatabase(join(sourceDir, 'audit-archives', 'audit-2026-06.db'), [{ createdAt: '2026-06-01 09:00:00', pid: 'L1', did: 'LD1', message: '六月归档' }])
    expect(readSchemaVersionFromFile(join(sourceDir, 'auth-platform.db'))).toBe(2)
    const pkg = buildSnapshotPackage({
      workDir: tempDir('auth-mirror-legacy-work-'),
      liveDatabase: legacy,
      archiveDir: join(sourceDir, 'audit-archives'),
      generatedAt: '2026-12-28T08:00:00.000Z',
    })
    legacy.close()
    expect(pkg.manifest.schemaVersion).toBe(2)

    const targetDir = tempDir('auth-mirror-legacy-target-')
    const target = seedMirrorTarget(targetDir)
    const config = baseConfig(targetDir)
    const app = await buildApp(config, target.db)
    try {
      const cookie = await login(app, config)
      const preview = await previewRequest(app, cookie, pkg.buffer)
      expect(preview.statusCode).toBe(200)
      const data = preview.json().data
      expect(data.incoming.schemaVersion).toBe(2)
      expect(data.incoming.archiveCount).toBe(1)
      // Incoming summary reflects the v2 package as received (no import_batches table → 0 per contract §4.2);
      // the imported/current summary reflects the migrated local data (legacy batches backfilled → 2).
      expect(data.incoming.summary).toEqual({ totalCodes: 3, availableCodes: 2, assignedCodes: 1, pidCount: 2, auditCount: 4, importBatchCount: 0 })
      expect(data.warnings[0]).toBe('将清除本地全部数据')
      expect(data.warnings.join(' ')).toMatch(/schema v2.*v4/)
      // The staged copy (not the live DB) was migrated to latest.
      const stagedMain = join(targetDir, 'mirror-staging', data.previewId, 'main.db')
      expect(readSchemaVersionFromFile(stagedMain)).toBe(4)
      expect(quickCheckFile(stagedMain)).toBe('ok')
      const stagedDb = new DatabaseSync(stagedMain, { readOnly: true })
      try {
        expect(stagedDb.prepare("SELECT COUNT(*) count FROM import_batches WHERE legacy=1").get()).toEqual({ count: 2 })
        expect(stagedDb.prepare('SELECT COUNT(*) count FROM import_batch_rows').get()).toEqual({ count: 3 })
        expect(stagedDb.prepare('SELECT COUNT(*) count FROM cloud_pid_remarks').get()).toEqual({ count: 0 })
        expect(stagedDb.prepare('SELECT id,item_count FROM cloud_pid_remarks_meta').all()).toEqual([{ id: 1, item_count: 0 }])
        expect(stagedDb.prepare("SELECT name FROM sqlite_master WHERE type='view' AND name='effective_pid_remarks'").get()).toEqual({ name: 'effective_pid_remarks' })
        expect(stagedDb.prepare("SELECT version,status FROM schema_migrations ORDER BY version").all()).toEqual([
          { version: 1, status: 'applied' }, { version: 2, status: 'applied' }, { version: 3, status: 'applied' }, { version: 4, status: 'applied' },
        ])
      } finally { stagedDb.close() }
      // Live database untouched by preview.
      expect(readSchemaVersionFromFile(join(targetDir, 'auth-platform.db'))).toBe(4)
      expect(target.db.raw.prepare("SELECT did FROM auth_codes").all()).toEqual([{ did: 'D9' }])
      expect(activeArchives(targetDir)).toEqual(['audit-2026-01.db'])

      const imported = await importRequest(app, cookie, data.previewId)
      expect(imported.statusCode).toBe(200)
      const current = imported.json().data.current
      expect(current).toMatchObject({ snapshotId: pkg.manifest.snapshotId, schemaVersion: 2, archiveCount: 1, summary: { totalCodes: 3, availableCodes: 2, assignedCodes: 1, pidCount: 2, auditCount: 4, importBatchCount: 2 } })
      expect(target.db.raw.prepare('SELECT pid,remark FROM pid_metadata').all()).toEqual([])
      expect(target.db.raw.prepare('SELECT pid,count,target_count,note,active FROM production_counters').all()).toEqual([{ pid: 'L1', count: 4, target_count: 9, note: '旧计数', active: 1 }])
      expect(target.db.raw.prepare('SELECT COUNT(*) count FROM auth_codes').get()).toEqual({ count: 3 })
      expect(target.db.raw.prepare("SELECT COUNT(*) count FROM import_batches WHERE legacy=1").get()).toEqual({ count: 2 })
      expect(target.db.raw.prepare('SELECT COUNT(*) count FROM import_batch_runs').get()).toEqual({ count: 2 })
      expect(target.db.raw.prepare('SELECT COUNT(*) count FROM import_batch_rows').get()).toEqual({ count: 3 })
      expect(target.db.raw.prepare("SELECT value FROM schema_meta WHERE key='schema_version'").get()).toEqual({ value: '4' })
      expect(target.db.raw.prepare("SELECT version FROM schema_migrations WHERE status='applied' ORDER BY version").all()).toEqual([{ version: 1 }, { version: 2 }, { version: 3 }, { version: 4 }])
      expect(target.db.raw.prepare('SELECT COUNT(*) count FROM cloud_pid_remarks').get()).toEqual({ count: 0 })
      expect(target.db.raw.prepare('SELECT id,version,item_count FROM cloud_pid_remarks_meta').all()).toEqual([{ id: 1, version: null, item_count: 0 }])
      expect(target.db.raw.prepare('PRAGMA foreign_keys').get()).toEqual({ foreign_keys: 1 })
      expect(readSchemaVersionFromFile(join(targetDir, 'auth-platform.db'))).toBe(4)
      expect(activeArchives(targetDir)).toEqual(['audit-2026-06.db'])

      // Imported legacy data is directly usable through the current read APIs.
      const batches = await app.inject({ method: 'GET', url: '/api/admin/import-batches?page=1&pageSize=20', headers: { cookie } })
      expect(batches.statusCode).toBe(200)
      expect(batches.json().data.total).toBe(2)
      expect(batches.json().data.items.every((item: { legacy: boolean }) => item.legacy === true)).toBe(true)
      const logs = await app.inject({ method: 'GET', url: '/api/admin/records/logs?page=1&pageSize=20', headers: { cookie } })
      expect(logs.statusCode).toBe(200)
      expect(logs.json().data.total).toBe(3)
      const archived = await app.inject({ method: 'GET', url: '/api/admin/records/log-archives', headers: { cookie } })
      expect(archived.json().data.items.map((item: { file: string; count: number }) => [item.file, item.count])).toEqual([['audit-2026-06.db', 1]])
      const codes = await app.inject({ method: 'GET', url: '/api/admin/codes?page=1&pageSize=20', headers: { cookie } })
      expect(codes.json().data.total).toBe(3)
    } finally {
      await app.close()
    }
  })

  it('also upgrades a v1 snapshot on the staged copy (v2 counter columns + v3 import ledger + v4 cloud remarks)', async () => {
    const sourceDir = tempDir('auth-mirror-v1-source-')
    const legacy = createLegacyDatabase(join(sourceDir, 'auth-platform.db'), { schemaMeta: '1', counterColumns: false })
    seedLegacyDatabase(legacy, {
      codes: [
        { id: 1, pid: 'V1', did: 'VD1', license: 'VL1', sourceBatch: 'V1-B', status: 'available' },
        { id: 2, pid: 'V1', did: 'VD2', license: 'VL2', sourceBatch: 'V1-B', status: 'assigned', assignedMac: 'AA:BB:CC:DD:EE:21', assignedAt: '2026-08-01 10:00:00' },
      ],
      imported: [
        { id: 1, entityId: 1, pid: 'V1', did: 'VD1', createdAt: '2026-08-01 09:00:00' },
        { id: 2, entityId: 2, pid: 'V1', did: 'VD2', createdAt: '2026-08-01 09:01:00' },
      ],
      otherAudit: [{ id: 3, action: 'assigned', entityId: 2, pid: 'V1', did: 'VD2', message: '授权码分配成功', createdAt: '2026-08-01 10:00:00' }],
    })
    expect(readSchemaVersionFromFile(join(sourceDir, 'auth-platform.db'))).toBe(1)
    const pkg = buildSnapshotPackage({ workDir: tempDir('auth-mirror-v1-work-'), liveDatabase: legacy, archiveDir: join(sourceDir, 'audit-archives'), generatedAt: '2026-12-28T08:00:00.000Z' })
    legacy.close()
    expect(pkg.manifest.schemaVersion).toBe(1)

    const targetDir = tempDir('auth-mirror-v1-target-')
    const target = seedMirrorTarget(targetDir)
    const config = baseConfig(targetDir)
    const app = await buildApp(config, target.db)
    try {
      const cookie = await login(app, config)
      const preview = await previewRequest(app, cookie, pkg.buffer)
      expect(preview.statusCode).toBe(200)
      const data = preview.json().data
      const incomingSummary = { totalCodes: 2, availableCodes: 1, assignedCodes: 1, pidCount: 1, auditCount: 3, importBatchCount: 0 }
      const currentSummary = { totalCodes: 2, availableCodes: 1, assignedCodes: 1, pidCount: 1, auditCount: 3, importBatchCount: 1 }
      expect(data.incoming.schemaVersion).toBe(1)
      expect(data.incoming.summary).toEqual(incomingSummary)
      expect(data.warnings.join(' ')).toMatch(/schema v1.*v4/)
      const imported = await importRequest(app, cookie, data.previewId)
      expect(imported.statusCode).toBe(200)
      expect(imported.json().data.current).toMatchObject({ schemaVersion: 1, summary: currentSummary })
      const columns = (target.db.raw.prepare('PRAGMA table_info(production_counters)').all() as { name: string }[]).map((column) => column.name)
      expect(columns).toContain('target_count')
      expect(columns).toContain('note')
      expect(target.db.raw.prepare('SELECT COUNT(*) count FROM import_batches WHERE legacy=1').get()).toEqual({ count: 1 })
      expect(target.db.raw.prepare("SELECT value FROM schema_meta WHERE key='schema_version'").get()).toEqual({ value: '4' })
      expect(target.db.raw.prepare("SELECT version FROM schema_migrations WHERE status='applied' ORDER BY version").all()).toEqual([{ version: 1 }, { version: 2 }, { version: 3 }, { version: 4 }])
      expect(target.db.raw.prepare('SELECT COUNT(*) count FROM cloud_pid_remarks').get()).toEqual({ count: 0 })
      expect(readSchemaVersionFromFile(join(targetDir, 'auth-platform.db'))).toBe(4)
      expect(activeArchives(targetDir)).toEqual([])
    } finally {
      await app.close()
    }
  })

  it('previews and imports a v3 package without cloud remark tables (CORE_TABLES stays legacy-only) and creates the v4 schema on the staged copy', async () => {
    const sourceDir = tempDir('auth-mirror-v3-source-')
    const dbPath = join(sourceDir, 'auth-platform.db')
    const raw = createLegacyDatabase(dbPath, { schemaMeta: '2', counterColumns: true })
    seedLegacyDatabase(raw, {
      codes: [{ id: 1, pid: 'V3', did: 'V3D1', license: 'V3L1', sourceBatch: 'V3-B', status: 'available' }],
      imported: [{ id: 1, entityId: 1, pid: 'V3', did: 'V3D1', createdAt: '2026-09-01 10:00:00' }],
      otherAudit: [{ id: 2, action: 'assigned', entityId: 1, pid: 'V3', did: 'V3D1', message: 'V3 分配', createdAt: '2026-09-02 10:00:00' }],
    })
    MIGRATIONS.find((migration) => migration.version === 3)!.up(raw)
    raw.prepare("UPDATE schema_meta SET value='3' WHERE key='schema_version'").run()
    // A genuine v3 database has no v4 objects at all.
    expect(listUserTables(raw)).not.toContain('cloud_pid_remarks')
    expect(raw.prepare("SELECT name FROM sqlite_master WHERE type='view' AND name='effective_pid_remarks'").get()).toBeUndefined()
    raw.close()
    expect(readSchemaVersionFromFile(dbPath)).toBe(3)
    const pkg = buildSnapshotPackage({ workDir: tempDir('auth-mirror-v3-work-'), databasePath: dbPath, archiveDir: undefined, generatedAt: '2026-12-28T08:00:00.000Z' })
    expect(pkg.manifest.schemaVersion).toBe(3)

    const targetDir = tempDir('auth-mirror-v3-target-')
    const target = seedMirrorTarget(targetDir)
    const config = baseConfig(targetDir)
    const app = await buildApp(config, target.db)
    try {
      const cookie = await login(app, config)
      const preview = await previewRequest(app, cookie, pkg.buffer)
      expect(preview.statusCode).toBe(200)
      const data = preview.json().data
      expect(data.incoming.schemaVersion).toBe(3)
      expect(data.incoming.summary).toEqual({ totalCodes: 1, availableCodes: 1, assignedCodes: 0, pidCount: 1, auditCount: 2, importBatchCount: 1 })
      expect(data.warnings[0]).toBe('将清除本地全部数据')
      expect(data.warnings.join(' ')).toMatch(/schema v3 已升级到 v4/)
      const stagedMain = join(targetDir, 'mirror-staging', data.previewId, 'main.db')
      expect(readSchemaVersionFromFile(stagedMain)).toBe(4)
      const stagedDb = new DatabaseSync(stagedMain, { readOnly: true })
      try {
        expect(listUserTables(stagedDb)).toEqual(expect.arrayContaining(['cloud_pid_remarks', 'cloud_pid_remarks_meta']))
        expect(stagedDb.prepare('SELECT id,version,item_count FROM cloud_pid_remarks_meta').all()).toEqual([{ id: 1, version: null, item_count: 0 }])
        expect(stagedDb.prepare("SELECT name FROM sqlite_master WHERE type='view' AND name='effective_pid_remarks'").get()).toEqual({ name: 'effective_pid_remarks' })
      } finally { stagedDb.close() }
      // Preview never touches the live target.
      expect(readSchemaVersionFromFile(join(targetDir, 'auth-platform.db'))).toBe(4)
      expect(target.db.raw.prepare('SELECT did FROM auth_codes').all()).toEqual([{ did: 'D9' }])

      const imported = await importRequest(app, cookie, data.previewId)
      expect(imported.statusCode).toBe(200)
      expect(imported.json().data.current).toMatchObject({
        snapshotId: pkg.manifest.snapshotId, schemaVersion: 3,
        summary: { totalCodes: 1, availableCodes: 1, assignedCodes: 0, pidCount: 1, auditCount: 2, importBatchCount: 1 },
      })
      expect(target.db.raw.prepare("SELECT value FROM schema_meta WHERE key='schema_version'").get()).toEqual({ value: '4' })
      expect(target.db.raw.prepare('SELECT COUNT(*) count FROM cloud_pid_remarks').get()).toEqual({ count: 0 })
      expect(target.db.raw.prepare('SELECT id,version,item_count FROM cloud_pid_remarks_meta').all()).toEqual([{ id: 1, version: null, item_count: 0 }])
      expect(target.db.raw.prepare('SELECT pid,did FROM auth_codes').all()).toEqual([{ pid: 'V3', did: 'V3D1' }])
      expect(target.db.raw.prepare('SELECT COUNT(*) count FROM import_batches WHERE legacy=1').get()).toEqual({ count: 1 })
    } finally {
      await app.close()
    }
  })
})

describe('mirror import — backups, rollback, single flight and history', () => {
  it('aborts before touching data when the pre-import backup fails, keeps the preview and succeeds after fixing backups', async () => {
    const h = await setupHarness()
    try {
      const { app, cookie, targetDir, db } = h
      const preview = await previewRequest(app, cookie, h.pkg.buffer)
      expect(preview.statusCode).toBe(200)
      const previewId = preview.json().data.previewId
      // Sabotage the backup directory: a file where the backups directory must be.
      rmSync(join(targetDir, 'backups'), { recursive: true, force: true })
      writeFileSync(join(targetDir, 'backups'), 'not a directory')
      const failed = await importRequest(app, cookie, previewId)
      expect(failed.statusCode).toBe(500)
      expect(failed.json().success).toBe(false)
      expect(failed.json().message).toMatch(/备份/)
      // Nothing current was changed and the preview is still usable.
      expect(db.raw.prepare('SELECT did FROM auth_codes').all()).toEqual([{ did: 'D9' }])
      expect(activeArchives(targetDir)).toEqual(['audit-2026-01.db'])
      expect(existsSync(join(targetDir, 'mirror-state.json'))).toBe(false)
      expect(existsSync(join(targetDir, 'mirror-staging', previewId))).toBe(true)
      expect(leftoverTempFiles(targetDir)).toEqual([])
      expect(db.raw.prepare('PRAGMA foreign_keys').get()).toEqual({ foreign_keys: 1 })

      rmSync(join(targetDir, 'backups'), { force: true })
      mkdirSync(join(targetDir, 'backups'), { recursive: true })
      const retried = await importRequest(app, cookie, previewId)
      expect(retried.statusCode).toBe(200)
      expect(retried.json().data.current).toMatchObject({ snapshotId: h.pkg.manifest.snapshotId, summary: SOURCE_SUMMARY })
      expect(backupEntries(targetDir).filter((name) => name.endsWith('.db'))).toHaveLength(1)
      expect(db.raw.prepare("SELECT COUNT(*) count FROM auth_codes WHERE pid='P1'").get()).toEqual({ count: 2 })
    } finally {
      await h.app.close()
    }
  })

  it('rolls back database, archive directory and mirror state when the commit window fails, then imports cleanly on retry', async () => {
    const prior = metaEntry(7)
    const preState = { current: prior, history: [prior] }
    let failureArmed = true
    const h = await setupHarness({
      preState,
      appOptions: { mirror: { hooks: { afterArchiveSwap: () => { if (failureArmed) throw new Error('注入的提交失败') } } } },
    })
    try {
      const { app, cookie, targetDir, db } = h
      const preStateRaw = readFileSync(join(targetDir, 'mirror-state.json'), 'utf8')
      const preview = await previewRequest(app, cookie, h.pkg.buffer)
      expect(preview.statusCode).toBe(200)
      const previewData = preview.json().data
      expect(previewData.current).toEqual(prior)
      expect(previewData.warnings).toContain('将清除本地全部数据')

      const failed = await importRequest(app, cookie, previewData.previewId)
      expect(failed.statusCode).toBe(500)
      expect(failed.json().message).toContain('注入的提交失败')
      // Database rolled back completely (including sequence).
      expect(db.raw.prepare('SELECT did FROM auth_codes').all()).toEqual([{ did: 'D9' }])
      expect(db.raw.prepare('SELECT COUNT(*) count FROM audit_logs').get()).toEqual({ count: 1 })
      expect(db.raw.prepare('SELECT COUNT(*) count FROM import_batches').get()).toEqual({ count: 0 })
      expect(db.raw.prepare("SELECT seq FROM sqlite_sequence WHERE name='auth_codes'").get()).toEqual({ seq: 1 })
      expect(db.raw.prepare('PRAGMA foreign_keys').get()).toEqual({ foreign_keys: 1 })
      expect(db.raw.prepare('PRAGMA foreign_key_check').all()).toEqual([])
      // Old active archive restored; new archive files are gone from the active directory.
      expect(activeArchives(targetDir)).toEqual(['audit-2026-01.db'])
      expect(existsSync(join(targetDir, 'audit-archives', 'audit-2026-08.db'))).toBe(false)
      // Mirror state restored byte-for-byte.
      expect(readFileSync(join(targetDir, 'mirror-state.json'), 'utf8')).toBe(preStateRaw)
      // Backups kept; staging kept for retry; no temp leftovers.
      expect(backupEntries(targetDir).filter((name) => name.endsWith('.db'))).toHaveLength(1)
      expect(existsSync(join(targetDir, 'mirror-staging', previewData.previewId))).toBe(true)
      expect(leftoverTempFiles(targetDir)).toEqual([])

      // Retry with the injected failure disarmed succeeds (using the retained preview).
      failureArmed = false
      const retried = await importRequest(app, cookie, previewData.previewId)
      expect(retried.statusCode).toBe(200)
      const data = retried.json().data
      expect(data.current).toMatchObject({ snapshotId: h.pkg.manifest.snapshotId, summary: SOURCE_SUMMARY })
      expect(data.history.map((item: MirrorSnapshotMeta) => item.snapshotId)).toEqual([h.pkg.manifest.snapshotId, prior.snapshotId])
      expect(db.raw.prepare('SELECT COUNT(*) count FROM auth_codes').get()).toEqual({ count: 3 })
      expect(activeArchives(targetDir)).toEqual(['audit-2026-07.db', 'audit-2026-08.db'])
      expect(stagingEntries(targetDir)).toEqual([])
      expect(backupEntries(targetDir).filter((name) => name.endsWith('.db'))).toHaveLength(2)
    } finally {
      await h.app.close()
    }
  })

  it('rejects a concurrent import with 409 while the first import is inside its commit window', async () => {
    let release!: () => void
    let entered!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const enteredPromise = new Promise<void>((resolve) => { entered = resolve })
    const h = await setupHarness({
      appOptions: { mirror: { hooks: { beforeCommit: async () => { entered(); await gate } } } },
    })
    try {
      const { app, cookie, targetDir } = h
      const preview = await previewRequest(app, cookie, h.pkg.buffer)
      expect(preview.statusCode).toBe(200)
      const previewId = preview.json().data.previewId
      const first = importRequest(app, cookie, previewId)
      await enteredPromise
      const second = await importRequest(app, cookie, previewId)
      expect(second.statusCode).toBe(409)
      expect(second.json()).toEqual({ success: false, message: '导入正在进行中' })
      release()
      const finished = await first
      expect(finished.statusCode).toBe(200)
      const again = await importRequest(app, cookie, previewId)
      expect(again.statusCode).toBe(404)
      expect(activeArchives(targetDir)).toEqual(['audit-2026-07.db', 'audit-2026-08.db'])
    } finally {
      release()
      await h.app.close()
    }
  })

  it('rolls back when the incoming data fails the foreign-key check', async () => {
    const sourceDir = tempDir('auth-mirror-fk-source-')
    const source = seedLatestSource(sourceDir)
    source.db.raw.exec('PRAGMA foreign_keys=OFF')
    source.db.raw.prepare("INSERT INTO import_batch_rows(batch_id,run_id,row_number,pid,did,outcome,reason,created_at) VALUES(999,999,1,'X','Y','inserted','','2026-12-01 00:00:00')").run()
    const pkg = buildSnapshotPackage({ workDir: tempDir('auth-mirror-fk-work-'), liveDatabase: source.db.raw, archiveDir: join(sourceDir, 'audit-archives'), generatedAt: '2026-12-29T10:00:00.000Z' })
    source.db.close()
    const targetDir = tempDir('auth-mirror-fk-target-')
    const target = seedMirrorTarget(targetDir)
    const config = baseConfig(targetDir)
    const app = await buildApp(config, target.db)
    try {
      const cookie = await login(app, config)
      const preview = await previewRequest(app, cookie, pkg.buffer)
      expect(preview.statusCode).toBe(200)
      const previewId = preview.json().data.previewId
      const response = await importRequest(app, cookie, previewId)
      expect(response.statusCode).toBe(500)
      expect(response.json().message).toMatch(/外键/)
      expect(target.db.raw.prepare('SELECT did FROM auth_codes').all()).toEqual([{ did: 'D9' }])
      expect(target.db.raw.prepare('SELECT COUNT(*) count FROM import_batches').get()).toEqual({ count: 0 })
      expect(activeArchives(targetDir)).toEqual(['audit-2026-01.db'])
      expect(existsSync(join(targetDir, 'mirror-state.json'))).toBe(false)
      expect(existsSync(join(targetDir, 'mirror-staging', previewId))).toBe(true)
      expect(target.db.raw.prepare('PRAGMA foreign_keys').get()).toEqual({ foreign_keys: 1 })
      expect(backupEntries(targetDir).filter((name) => name.endsWith('.db'))).toHaveLength(1)
      expect(leftoverTempFiles(targetDir)).toEqual([])
    } finally {
      await app.close()
    }
  })

  it('keeps the 30 most recent imports in history, newest first and including the current snapshot', async () => {
    const oldHistory = Array.from({ length: 30 }, (_, index) => metaEntry(index + 1))
    const h = await setupHarness({ preState: { current: oldHistory[0], history: oldHistory } })
    try {
      const { app, cookie, targetDir, db } = h
      const preview = await previewRequest(app, cookie, h.pkg.buffer)
      expect(preview.statusCode).toBe(200)
      const imported = await importRequest(app, cookie, preview.json().data.previewId)
      expect(imported.statusCode).toBe(200)
      const data = imported.json().data
      expect(data.history).toHaveLength(30)
      expect(data.history[0]).toEqual(data.current)
      expect(data.history[0].snapshotId).toBe(h.pkg.manifest.snapshotId)
      expect(data.history.slice(1, 30).map((item: MirrorSnapshotMeta) => item.snapshotId)).toEqual(oldHistory.slice(0, 29).map((item) => item.snapshotId))
      expect(data.history.some((item: MirrorSnapshotMeta) => item.snapshotId === oldHistory[29]!.snapshotId)).toBe(false)
      const state = JSON.parse(readFileSync(join(targetDir, 'mirror-state.json'), 'utf8'))
      expect(state.history).toEqual(data.history)
      expect(state.current).toEqual(data.current)
      const status = await mirrorStatus(app, cookie)
      expect(status.json().data).toEqual({ mirrorMode: true, current: data.current, history: data.history })
      expect(db.raw.prepare('PRAGMA foreign_keys').get()).toEqual({ foreign_keys: 1 })
      expect(leftoverTempFiles(targetDir)).toEqual([])
    } finally {
      await h.app.close()
    }
  })
})

describe('mirror import — expiry, cleanup and empty archive set', () => {
  it('expires previews, cleans expired staging on the next preview and returns 404 for missing/unknown preview ids', async () => {
    const sourceDir = tempDir('auth-mirror-expiry-source-')
    seedLatestSource(sourceDir).db.close()
    const pkg = buildSourcePackage(sourceDir)
    const targetDir = tempDir('auth-mirror-expiry-target-')
    const target = seedMirrorTarget(targetDir)
    let clock = Date.parse('2026-12-30T05:35:00.000Z')
    const config = baseConfig(targetDir)
    const app = await buildApp(config, target.db, { now: () => new Date(clock) })
    try {
      const cookie = await login(app, config)
      // Missing / malformed previewId.
      const missing = await app.inject({ method: 'POST', url: '/api/admin/mirror/import', headers: { cookie }, payload: {} })
      expect(missing.statusCode).toBe(400)
      expect(missing.json().message).toMatch(/previewId/)
      const malformed = await importRequest(app, cookie, '../../etc/passwd')
      expect(malformed.statusCode).toBe(404)
      const unknown = await importRequest(app, cookie, '11111111-2222-4333-8444-555555555555')
      expect(unknown.statusCode).toBe(404)

      const first = await previewRequest(app, cookie, pkg.buffer)
      expect(first.statusCode).toBe(200)
      const firstData = first.json().data
      expect(firstData.expiresAt).toBe('2026-12-30T06:05:00.000Z')
      expect(existsSync(join(targetDir, 'mirror-staging', firstData.previewId))).toBe(true)

      // Advance beyond the 30 minute TTL: a new preview purges the old staging directory.
      clock += 31 * 60 * 1000
      const second = await previewRequest(app, cookie, pkg.buffer)
      expect(second.statusCode).toBe(200)
      const secondData = second.json().data
      expect(secondData.expiresAt).toBe('2026-12-30T06:36:00.000Z')
      expect(existsSync(join(targetDir, 'mirror-staging', firstData.previewId))).toBe(false)
      const expiredImport = await importRequest(app, cookie, firstData.previewId)
      expect(expiredImport.statusCode).toBe(404)
      expect(expiredImport.json().message).toMatch(/不存在或已过期/)

      // The fresh preview imports with the frozen clock's importedAt.
      const imported = await importRequest(app, cookie, secondData.previewId)
      expect(imported.statusCode).toBe(200)
      expect(imported.json().data.current.importedAt).toBe('2026-12-30T06:06:00.000Z')
      expect(stagingEntries(targetDir)).toEqual([])
      expect(activeArchives(targetDir)).toEqual(['audit-2026-07.db', 'audit-2026-08.db'])
    } finally {
      await app.close()
    }
  })

  it('replaces the active archive directory with an empty one when the incoming snapshot has no archives', async () => {
    const sourceDir = tempDir('auth-mirror-noarchive-source-')
    seedLatestSource(sourceDir, { archives: false }).db.close()
    const pkg = buildSourcePackage(sourceDir, { archiveDir: undefined })
    const targetDir = tempDir('auth-mirror-noarchive-target-')
    const target = seedMirrorTarget(targetDir)
    const config = baseConfig(targetDir)
    const app = await buildApp(config, target.db)
    try {
      const cookie = await login(app, config)
      const preview = await previewRequest(app, cookie, pkg.buffer)
      expect(preview.statusCode).toBe(200)
      expect(preview.json().data.incoming.archiveCount).toBe(0)
      expect(preview.json().data.incoming.archives).toEqual([])
      const imported = await importRequest(app, cookie, preview.json().data.previewId)
      expect(imported.statusCode).toBe(200)
      expect(imported.json().data.current.archiveCount).toBe(0)
      expect(existsSync(join(targetDir, 'audit-archives'))).toBe(true)
      expect(activeArchives(targetDir)).toEqual([])
      expect(readdirSync(join(targetDir, 'audit-archives')).some((file) => file.endsWith('-wal') || file.endsWith('-shm'))).toBe(false)
      const backups = backupEntries(targetDir)
      const archivesBackup = backups.find((name) => name.endsWith('-archives'))
      expect(archivesBackup).toBeDefined()
      expect(readdirSync(join(targetDir, 'backups', archivesBackup!))).toEqual(['audit-2026-01.db'])
      const archivesApi = await app.inject({ method: 'GET', url: '/api/admin/records/log-archives', headers: { cookie } })
      expect(archivesApi.json().data.items).toEqual([])
    } finally {
      await app.close()
    }
  })

  it('rejects tampered staging files before backup or data changes', async () => {
    const h = await setupHarness()
    try {
      const { app, cookie, targetDir, db } = h
      const preview = await previewRequest(app, cookie, h.pkg.buffer)
      expect(preview.statusCode).toBe(200)
      const previewId = preview.json().data.previewId
      const stagedMain = join(targetDir, 'mirror-staging', previewId, 'main.db')
      writeFileSync(stagedMain, Buffer.from('tampered'))
      const response = await importRequest(app, cookie, previewId)
      expect(response.statusCode).toBe(400)
      expect(response.json().message).toMatch(/暂存主库已损坏/)
      expect(backupEntries(targetDir)).toEqual([])
      expect(db.raw.prepare('SELECT did FROM auth_codes').all()).toEqual([{ did: 'D9' }])
      expect(activeArchives(targetDir)).toEqual(['audit-2026-01.db'])
      expect(existsSync(join(targetDir, 'mirror-state.json'))).toBe(false)
    } finally {
      await h.app.close()
    }
  })
})
