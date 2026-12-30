import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { Database } from '../server/db/database.js'
import { getMigrationStatus, LATEST_SCHEMA_VERSION, MIGRATIONS } from '../server/db/migrations.js'
import { AuthCodeRepository } from '../server/repositories/auth-code-repository.js'
import { AuditArchiveService } from '../server/services/audit-archive-service.js'
import { AuditService } from '../server/services/audit-service.js'
import { ExcelService } from '../server/services/excel-service.js'
import { ImportBatchService } from '../server/services/import-batch-service.js'
import { RecordService } from '../server/services/record-service.js'
import {
  copyRealDatabase, createLegacyDatabase, legacyTablesDigest, listTables, realDataAvailable, seedLegacyDatabase, sha256File, tableDigest, workbook,
  type LegacySeed,
} from './helpers/fixtures.js'

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) })
function tempDir(prefix = 'auth-migration-test-') {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}
function withRaw<T>(path: string, work: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(path)
  try { return work(db) } finally { db.close() }
}

const seed: LegacySeed = {
  codes: [
    { id: 1, pid: 'P1', did: 'D1', license: 'L1', sourceBatch: 'B1' },
    { id: 2, pid: 'P2', did: 'D2', license: 'L2', sourceBatch: 'B1' },
    { id: 3, pid: 'P3', did: 'D3', license: 'L3', sourceBatch: 'B2' },
    { id: 4, pid: 'P4', did: 'D4', license: 'L4', sourceBatch: null },
  ],
  imported: [
    { id: 101, entityId: 1, pid: 'P1', did: 'D1', createdAt: '2026-09-01 10:00:00' },
    { id: 102, entityId: 2, pid: 'P2', did: 'D2', createdAt: '2026-09-01 10:00:05' },
    { id: 103, entityId: 3, pid: 'P3', did: 'D3', createdAt: '2026-09-02 11:00:00' },
    { id: 104, entityId: 999, pid: 'GHOST', did: 'D-GHOST', createdAt: '2026-09-03 12:00:00' },
    { id: 105, entityId: 4, pid: 'P4', did: 'D4', createdAt: '2026-09-03 12:00:00' },
  ],
  otherAudit: [
    { id: 106, action: 'assigned', entityId: 1, pid: 'P1', mac: 'AA:BB:CC:11:22:33', did: 'D1', message: '授权码分配成功', createdAt: '2026-09-04 08:00:00' },
    { id: 107, action: 'updated', entityType: 'pid', pid: 'P1', message: '更新 PID 产品备注', createdAt: '2026-09-04 09:00:00' },
  ],
  counter: { pid: 'P1', count: 2, targetCount: 10, note: '白班' },
}

function createLegacyFixture(dir: string, options: { schemaMeta?: string | null; counterColumns?: boolean } = {}) {
  const path = join(dir, 'auth-platform.db')
  const raw = createLegacyDatabase(path, options)
  seedLegacyDatabase(raw, { ...seed, counter: undefined })
  // v2 rows carry target_count/note; the older v1 table shape only has the original columns.
  if (seed.counter && options.counterColumns !== false) {
    raw.prepare('INSERT INTO production_counters(pid,count,target_count,note,active,started_at,updated_at) VALUES(?,?,?,?,1,?,?)')
      .run(seed.counter.pid, seed.counter.count, seed.counter.targetCount, seed.counter.note, '2026-09-01 08:00:00', '2026-09-01 08:00:00')
  } else if (seed.counter) {
    raw.prepare('INSERT INTO production_counters(pid,count,active,started_at,updated_at) VALUES(?,?,1,?,?)')
      .run(seed.counter.pid, seed.counter.count, '2026-09-01 08:00:00', '2026-09-01 08:00:00')
  }
  const before = legacyTablesDigest(raw)
  raw.close()
  return { path, before }
}

describe('versioned database migrations', () => {
  it('auto-migrates a v2 database to v4, backfills legacy batches, keeps old rows intact and is idempotent', () => {
    const dir = tempDir()
    const { path, before } = createLegacyFixture(dir)
    expect(getMigrationStatus(path, { dataDir: dir })).toMatchObject({ exists: true, schemaVersion: 2, detectedVersion: 2, effectiveVersion: 2, appliedVersions: [] })
    expect(getMigrationStatus(path, { dataDir: dir }).pending.map((item) => item.version)).toEqual([3, 4])

    const database = new Database(path, { dataDir: dir })
    const outcome = database.migration!
    expect(outcome).toMatchObject({ fromVersion: 2, toVersion: 4, applied: [3, 4], seeded: [1, 2] })
    expect(outcome.backupPath).toBeTruthy()
    database.close()

    const backupPath = outcome.backupPath!
    expect(backupPath).toMatch(/pre-migration-v2-\d{8}-\d{6}(-\d+)?\.db$/)
    expect(existsSync(backupPath)).toBe(true)

    withRaw(path, (db) => {
      // schema / ledger
      expect((db.prepare("SELECT value FROM schema_meta WHERE key='schema_version'").get() as { value: string }).value).toBe('4')
      expect(listTables(db)).toEqual(expect.arrayContaining(['schema_migrations', 'import_batches', 'import_batch_runs', 'import_batch_rows', 'cloud_pid_remarks', 'cloud_pid_remarks_meta']))
      expect(db.prepare("SELECT name FROM sqlite_master WHERE type='view' AND name='effective_pid_remarks'").get()).toEqual({ name: 'effective_pid_remarks' })
      const ledger = db.prepare('SELECT version,name,checksum,status,backup_path,error_message FROM schema_migrations ORDER BY version').all() as { version: number; name: string; checksum: string; status: string; backup_path: string | null; error_message: string | null }[]
      expect(ledger.map((row) => [row.version, row.status])).toEqual([[1, 'applied'], [2, 'applied'], [3, 'applied'], [4, 'applied']])
      expect(ledger.map((row) => row.checksum)).toEqual(MIGRATIONS.map((migration) => migration.checksum))
      expect(ledger[0].backup_path).toBeNull()
      expect(ledger[1].backup_path).toBeNull()
      expect(ledger[2].backup_path).toBe(backupPath)
      expect(ledger[3].backup_path).toBe(backupPath)

      // old tables/data untouched (including audit_logs imported rows)
      expect(legacyTablesDigest(db)).toEqual(before)
      expect((db.prepare('SELECT id FROM audit_logs ORDER BY id').all() as { id: number }[]).map((row) => row.id)).toEqual([101, 102, 103, 104, 105, 106, 107])
      expect((db.prepare("SELECT COUNT(*) count FROM audit_logs WHERE action='imported'").get() as { count: number }).count).toBe(5)

      // legacy backfill: B1 (2) + B2 (1) + fallback date/message (2)
      const batches = db.prepare('SELECT id,batch_key,source_batch,legacy,status,run_count,total_rows,valid_count,inserted_count,skipped_count,duplicate_count,error_count,file_name,first_imported_at,last_imported_at FROM import_batches ORDER BY batch_key').all() as Record<string, unknown>[]
      expect(batches).toHaveLength(3)
      const b1 = batches.find((row) => row.batch_key === 'batch:B1')!
      expect(b1).toMatchObject({ source_batch: 'B1', legacy: 1, status: 'completed', run_count: 1, total_rows: 2, valid_count: 2, inserted_count: 2, skipped_count: 0, error_count: 0, file_name: '', first_imported_at: '2026-09-01 10:00:00', last_imported_at: '2026-09-01 10:00:05' })
      const b2 = batches.find((row) => row.batch_key === 'batch:B2')!
      expect(b2).toMatchObject({ source_batch: 'B2', legacy: 1, run_count: 1, inserted_count: 1 })
      const fallback = batches.find((row) => String(row.batch_key).startsWith('legacy:'))!
      expect(String(fallback.batch_key)).toMatch(/^legacy:2026-09-03:[0-9a-f]{12}$/)
      expect(fallback).toMatchObject({ source_batch: '2026-09-03 Excel 导入授权码', legacy: 1, run_count: 1, total_rows: 2, inserted_count: 2, first_imported_at: '2026-09-03 12:00:00' })

      const runs = db.prepare('SELECT * FROM import_batch_runs ORDER BY batch_id').all() as Record<string, unknown>[]
      expect(runs).toHaveLength(3)
      const b1Run = runs.find((run) => run.batch_id === b1.id)!
      expect(b1Run).toMatchObject({ run_key: null, file_name: '', total_rows: 2, valid_count: 2, inserted_count: 2, skipped_count: 0, error_count: 0, audit_log_id: null, legacy_audit_log_id: 101, created_at: '2026-09-01 10:00:00' })

      const rows = db.prepare('SELECT * FROM import_batch_rows ORDER BY batch_id, row_number').all() as Record<string, unknown>[]
      expect(rows).toHaveLength(5)
      expect(rows.every((row) => row.outcome === 'inserted' && row.reason === '历史导入记录' && row.run_id !== null)).toBe(true)
      expect(rows.map((row) => row.legacy_audit_log_id).sort((a, b) => Number(a) - Number(b))).toEqual([101, 102, 103, 104, 105])
      const importedRow = withRaw(path, (db) => db.prepare('SELECT * FROM import_batch_rows WHERE legacy_audit_log_id=101').get()) as Record<string, unknown>
      expect(importedRow).toMatchObject({ batch_id: b1.id, run_id: b1Run.id, row_number: 1, pid: 'P1', did: 'D1', outcome: 'inserted', record_id: 1, created_at: '2026-09-01 10:00:00', license: 'L1' })
      const fallbackRows = withRaw(path, (db) => db.prepare('SELECT * FROM import_batch_rows WHERE batch_id=? ORDER BY row_number').all(fallback.id)) as Record<string, unknown>[]
      expect(fallbackRows.map((row) => [row.row_number, row.record_id, row.legacy_audit_log_id])).toEqual([[1, 999, 104], [2, 4, 105]])
      // No summary audit row is appended by the backfill.
      expect((db.prepare("SELECT COUNT(*) count FROM audit_logs WHERE entity_type='import_batch'").get() as { count: number }).count).toBe(0)
    })

    // Backup is a consistent pre-migration snapshot (old schema, old rows, no import tables).
    withRaw(backupPath, (db) => {
      expect((db.prepare("SELECT value FROM schema_meta WHERE key='schema_version'").get() as { value: string }).value).toBe('2')
      expect(listTables(db)).not.toContain('import_batches')
      expect(legacyTablesDigest(db)).toEqual(before)
    })

    // Migration log append-only text file records backup + success.
    const log = readFileSync(join(dir, 'migration.log'), 'utf8')
    expect(log).toContain('pre-migration backup created from=v2 pending=[v3,v4]')
    expect(log).toContain(`migration applied v3 import-ledger`)
    expect(log).toContain(`migration applied v4 cloud-pid-remarks`)
    expect(log).toContain(backupPath)

    // Re-open: no pending migration, no extra backup, no duplicate backfill.
    const backupCount = readdirSync(join(dir, 'backups')).length
    const second = new Database(path, { dataDir: dir })
    expect(second.migration).toMatchObject({ fromVersion: 4, toVersion: 4, applied: [], seeded: [], backupPath: null })
    second.close()
    expect(readdirSync(join(dir, 'backups')).length).toBe(backupCount)

    withRaw(path, (db) => {
      expect((db.prepare('SELECT COUNT(*) count FROM import_batches').get() as { count: number }).count).toBe(3)
      expect((db.prepare('SELECT COUNT(*) count FROM import_batch_runs').get() as { count: number }).count).toBe(3)
      expect((db.prepare('SELECT COUNT(*) count FROM import_batch_rows').get() as { count: number }).count).toBe(5)
      expect((db.prepare('SELECT COUNT(*) count FROM schema_migrations').get() as { count: number }).count).toBe(4)
      expect(legacyTablesDigest(db)).toEqual(before)
    })

    const status = getMigrationStatus(path, { dataDir: dir })
    expect(status).toMatchObject({ schemaVersion: LATEST_SCHEMA_VERSION, detectedVersion: 4, effectiveVersion: 4, appliedVersions: [1, 2, 3, 4], pending: [], checksumErrors: [], backups: [backupPath.split('\\').pop()!.split('/').pop()!] })
  })

  it('upgrades a v3 database to v4: adds the cloud remark tables, the effective view and a meta row while preserving old data', () => {
    const dir = tempDir()
    const { path, before } = createLegacyFixture(dir)
    // Turn the legacy v2 fixture into a realistic v3 database: import ledger present, schema_meta = 3, no ledger rows yet.
    withRaw(path, (db) => {
      MIGRATIONS.find((migration) => migration.version === 3)!.up(db)
      db.prepare("UPDATE schema_meta SET value='3' WHERE key='schema_version'").run()
    })
    expect(getMigrationStatus(path, { dataDir: dir })).toMatchObject({
      schemaVersion: 3, detectedVersion: 3, effectiveVersion: 3, appliedVersions: [],
      pending: [{ version: 4, name: 'cloud-pid-remarks' }],
    })

    const database = new Database(path, { dataDir: dir })
    const outcome = database.migration!
    expect(outcome).toMatchObject({ fromVersion: 3, toVersion: 4, applied: [4], seeded: [1, 2, 3] })
    expect(outcome.backupPath).toMatch(/pre-migration-v3-\d{8}-\d{6}(-\d+)?\.db$/)
    database.close()

    withRaw(path, (db) => {
      expect((db.prepare("SELECT value FROM schema_meta WHERE key='schema_version'").get() as { value: string }).value).toBe('4')
      expect(listTables(db)).toEqual(expect.arrayContaining(['cloud_pid_remarks', 'cloud_pid_remarks_meta']))
      expect(db.prepare("SELECT name FROM sqlite_master WHERE type='view' AND name='effective_pid_remarks'").get()).toEqual({ name: 'effective_pid_remarks' })
      expect(db.prepare('SELECT id,version,last_attempt_at,last_success_at,last_error,item_count,updated_at FROM cloud_pid_remarks_meta').all()).toEqual([
        { id: 1, version: null, last_attempt_at: null, last_success_at: null, last_error: null, item_count: 0, updated_at: null },
      ])
      expect((db.prepare('SELECT COUNT(*) count FROM cloud_pid_remarks').get() as { count: number }).count).toBe(0)
      // Existing data (including backfilled import batches) is untouched.
      expect(legacyTablesDigest(db)).toEqual(before)
      expect((db.prepare('SELECT COUNT(*) count FROM import_batches').get() as { count: number }).count).toBe(3)
      expect((db.prepare('SELECT COUNT(*) count FROM import_batch_rows').get() as { count: number }).count).toBe(5)
      const ledger = db.prepare('SELECT version,status,backup_path FROM schema_migrations ORDER BY version').all() as { version: number; status: string; backup_path: string | null }[]
      expect(ledger.map((row) => [row.version, row.status])).toEqual([[1, 'applied'], [2, 'applied'], [3, 'applied'], [4, 'applied']])
      expect(ledger.slice(0, 3).every((row) => row.backup_path === null)).toBe(true)
      expect(ledger[3].backup_path).toBe(outcome.backupPath)

      // View semantics: cloud wins, local remains as fallback when no cloud row exists.
      db.prepare("INSERT INTO pid_metadata(pid,remark,updated_at) VALUES('VIEW-LOCAL','本地备注','2026-12-01 00:00:00')").run()
      db.prepare("INSERT INTO pid_metadata(pid,remark,updated_at) VALUES('VIEW-SHARED','被云端覆盖','2026-12-01 00:00:00')").run()
      db.prepare("INSERT INTO cloud_pid_remarks(pid,remark,updated_at) VALUES('VIEW-SHARED','云端备注','2026-12-02 00:00:00')").run()
      db.prepare("INSERT INTO cloud_pid_remarks(pid,remark,updated_at) VALUES('VIEW-CLOUD','仅云端','2026-12-02 00:00:00')").run()
      expect(db.prepare("SELECT pid,remark,source FROM effective_pid_remarks WHERE pid IN ('VIEW-LOCAL','VIEW-SHARED','VIEW-CLOUD') ORDER BY pid").all()).toEqual([
        { pid: 'VIEW-CLOUD', remark: '仅云端', source: 'cloud' },
        { pid: 'VIEW-LOCAL', remark: '本地备注', source: 'local' },
        { pid: 'VIEW-SHARED', remark: '云端备注', source: 'cloud' },
      ])
      expect(db.prepare("SELECT COUNT(*) count FROM effective_pid_remarks WHERE pid='VIEW-SHARED'").get()).toEqual({ count: 1 })
    })

    // Backup is the pre-migration v3 snapshot (no v4 tables/view).
    withRaw(outcome.backupPath!, (db) => {
      expect((db.prepare("SELECT value FROM schema_meta WHERE key='schema_version'").get() as { value: string }).value).toBe('3')
      expect(listTables(db)).not.toContain('cloud_pid_remarks')
      expect(db.prepare("SELECT name FROM sqlite_master WHERE type='view' AND name='effective_pid_remarks'").get()).toBeUndefined()
      expect(legacyTablesDigest(db)).toEqual(before)
    })
    const log = readFileSync(join(dir, 'migration.log'), 'utf8')
    expect(log).toContain('pre-migration backup created from=v3 pending=[v4]')
    expect(log).toContain('migration applied v4 cloud-pid-remarks')

    // Re-opening is a no-op: no pending migration, no extra backup.
    const backupCount = readdirSync(join(dir, 'backups')).length
    const second = new Database(path, { dataDir: dir })
    expect(second.migration).toMatchObject({ fromVersion: 4, toVersion: 4, applied: [], seeded: [], backupPath: null })
    second.close()
    expect(readdirSync(join(dir, 'backups')).length).toBe(backupCount)
    const status = getMigrationStatus(path, { dataDir: dir })
    expect(status).toMatchObject({ schemaVersion: 4, detectedVersion: 4, effectiveVersion: 4, appliedVersions: [1, 2, 3, 4], pending: [], checksumErrors: [] })
  })

  it('refuses to open when an applied migration checksum was tampered with', () => {
    const dir = tempDir()
    const { path } = createLegacyFixture(dir)
    const first = new Database(path, { dataDir: dir })
    first.close()
    withRaw(path, (db) => { db.prepare("UPDATE schema_migrations SET checksum='tampered-checksum' WHERE version=3 AND status='applied'").run() })

    expect(() => new Database(path, { dataDir: dir })).toThrow(/校验失败|checksum/)
    expect(() => new Database(path, { dataDir: dir })).toThrow(/v3/)
    withRaw(path, (db) => {
      expect((db.prepare("SELECT COUNT(*) count FROM schema_migrations WHERE version=3 AND status='failed'").get() as { count: number }).count).toBe(0)
      expect((db.prepare('SELECT COUNT(*) count FROM import_batches').get() as { count: number }).count).toBe(3)
    })
    expect(readFileSync(join(dir, 'migration.log'), 'utf8')).toContain('checksum mismatch v3')
    expect(getMigrationStatus(path, { dataDir: dir }).checksumErrors.length).toBe(1)
  })

  it('rolls back DDL/DML when a migration fails, records the failed attempt, and retries cleanly later', () => {
    const dir = tempDir()
    const { path, before } = createLegacyFixture(dir)

    expect(() => new Database(path, { dataDir: dir, migrationFailureAt: 3 })).toThrow(/数据库迁移失败：v3 import-ledger：注入的迁移失败/)

    withRaw(path, (db) => {
      // Old structure & data unchanged; no import tables leaked from the rolled-back migration.
      expect((db.prepare("SELECT value FROM schema_meta WHERE key='schema_version'").get() as { value: string }).value).toBe('2')
      expect(listTables(db)).not.toContain('import_batches')
      expect(listTables(db)).not.toContain('import_batch_rows')
      expect(legacyTablesDigest(db)).toEqual(before)
      const ledger = db.prepare('SELECT version,status,error_message,applied_at,backup_path FROM schema_migrations ORDER BY id').all() as Record<string, unknown>[]
      expect(ledger.map((row) => [row.version, row.status])).toEqual([[1, 'applied'], [2, 'applied'], [3, 'failed']])
      expect(String(ledger[2].error_message)).toContain('注入的迁移失败')
      expect(ledger[2].applied_at).toBeNull()
      expect(String(ledger[2].backup_path)).toContain('pre-migration-v2-')
    })
    const logAfterFailure = readFileSync(join(dir, 'migration.log'), 'utf8')
    expect(logAfterFailure).toContain('ERROR migration failed v3 import-ledger')
    expect(logAfterFailure).toContain('注入的迁移失败')
    const backupsAfterFailure = readdirSync(join(dir, 'backups'))
    expect(backupsAfterFailure).toHaveLength(1)
    withRaw(join(dir, 'backups', backupsAfterFailure[0]), (db) => expect(listTables(db)).not.toContain('import_batches'))

    // Retry succeeds; the failed attempt stays in the ledger as history next to the applied row.
    const retry = new Database(path, { dataDir: dir })
    expect(retry.migration).toMatchObject({ fromVersion: 2, toVersion: 4, applied: [3, 4], seeded: [] })
    retry.close()
    withRaw(path, (db) => {
      expect((db.prepare("SELECT value FROM schema_meta WHERE key='schema_version'").get() as { value: string }).value).toBe('4')
      expect(legacyTablesDigest(db)).toEqual(before)
      expect((db.prepare('SELECT COUNT(*) count FROM import_batches').get() as { count: number }).count).toBe(3)
      const ledger = db.prepare('SELECT version,status FROM schema_migrations ORDER BY id').all() as { version: number; status: string }[]
      expect(ledger.map((row) => [row.version, row.status])).toEqual([[1, 'applied'], [2, 'applied'], [3, 'failed'], [3, 'applied'], [4, 'applied']])
    })
  })

  it('aborts before any schema change when the pre-migration backup fails, records it, and can run again', () => {
    const dir = tempDir()
    const { path, before } = createLegacyFixture(dir)

    expect(() => new Database(path, { dataDir: dir, migrationHooks: { backupWriter: () => { throw new Error('模拟磁盘已满') } } }))
      .toThrow(/数据库迁移前备份失败.*模拟磁盘已满/)

    withRaw(path, (db) => {
      expect((db.prepare("SELECT value FROM schema_meta WHERE key='schema_version'").get() as { value: string }).value).toBe('2')
      expect(listTables(db)).not.toContain('import_batches')
      expect(legacyTablesDigest(db)).toEqual(before)
      const failed = db.prepare("SELECT version,status,error_message,backup_path FROM schema_migrations WHERE status='failed'").all() as Record<string, unknown>[]
      expect(failed).toHaveLength(1)
      expect(failed[0]).toMatchObject({ version: 3, status: 'failed', backup_path: null })
      expect(String(failed[0].error_message)).toContain('迁移前备份失败')
    })
    expect(existsSync(join(dir, 'backups')) ? readdirSync(join(dir, 'backups')).filter((file) => file.endsWith('.db')) : []).toEqual([])
    const log = readFileSync(join(dir, 'migration.log'), 'utf8')
    expect(log).toContain('ERROR migration backup failed from=v2 pending=v3')
    expect(log).not.toContain('migration applied v3')

    // After fixing the environment, the next open migrates and backfills normally.
    const retry = new Database(path, { dataDir: dir })
    expect(retry.migration).toMatchObject({ fromVersion: 2, toVersion: 4, applied: [3, 4] })
    expect(retry.migration!.backupPath).toBeTruthy()
    retry.close()
    withRaw(path, (db) => {
      expect(legacyTablesDigest(db)).toEqual(before)
      expect((db.prepare('SELECT COUNT(*) count FROM import_batches').get() as { count: number }).count).toBe(3)
      expect((db.prepare('SELECT COUNT(*) count FROM import_batch_rows').get() as { count: number }).count).toBe(5)
    })
  })

  it('creates a fresh v4 database through v1 → v2 → v3 → v4 without backups and reopens without migrating again', () => {
    const dir = tempDir()
    const path = join(dir, 'fresh.db')
    const database = new Database(path, { dataDir: dir })
    expect(database.migration).toMatchObject({ fromVersion: 0, toVersion: 4, applied: [1, 2, 3, 4], seeded: [], backupPath: null })
    database.close()

    expect(existsSync(join(dir, 'backups'))).toBe(false)
    expect(existsSync(join(dir, 'migration.log'))).toBe(true)
    expect(readFileSync(join(dir, 'migration.log'), 'utf8')).toContain('migration applied v3 import-ledger')
    expect(readFileSync(join(dir, 'migration.log'), 'utf8')).toContain('migration applied v4 cloud-pid-remarks')

    withRaw(path, (db) => {
      expect((db.prepare("SELECT value FROM schema_meta WHERE key='schema_version'").get() as { value: string }).value).toBe('4')
      expect(listTables(db)).toEqual(expect.arrayContaining(['auth_codes', 'audit_logs', 'pid_metadata', 'pid_distribution_controls', 'production_counters', 'schema_migrations', 'import_batches', 'import_batch_runs', 'import_batch_rows', 'cloud_pid_remarks', 'cloud_pid_remarks_meta']))
      expect(db.prepare("SELECT name FROM sqlite_master WHERE type='view' AND name='effective_pid_remarks'").get()).toEqual({ name: 'effective_pid_remarks' })
      expect(db.prepare('SELECT id,version,last_attempt_at,last_success_at,last_error,item_count,updated_at FROM cloud_pid_remarks_meta').all()).toEqual([
        { id: 1, version: null, last_attempt_at: null, last_success_at: null, last_error: null, item_count: 0, updated_at: null },
      ])
      expect((db.prepare('SELECT COUNT(*) count FROM cloud_pid_remarks').get() as { count: number }).count).toBe(0)
      expect((db.prepare('PRAGMA table_info(production_counters)').all() as { name: string }[]).map((column) => column.name)).toEqual(expect.arrayContaining(['target_count', 'note']))
      expect((db.prepare('SELECT COUNT(*) count FROM import_batches').get() as { count: number }).count).toBe(0)
      const ledger = db.prepare('SELECT version,status,checksum FROM schema_migrations ORDER BY version').all() as { version: number; status: string; checksum: string }[]
      expect(ledger.map((row) => [row.version, row.status])).toEqual([[1, 'applied'], [2, 'applied'], [3, 'applied'], [4, 'applied']])
      expect(ledger.map((row) => row.checksum)).toEqual(MIGRATIONS.map((migration) => migration.checksum))
      // v1 defaults match the historical schema; v2 added working columns.
      db.prepare("INSERT INTO production_counters(pid,count,target_count,note,active) VALUES('P1',0,5,'测试',0)").run()
      db.prepare("INSERT INTO pid_distribution_controls(pid) VALUES('P1')").run()
      expect(db.prepare("SELECT target_count,note FROM production_counters WHERE pid='P1'").get()).toMatchObject({ target_count: 5, note: '测试' })
      expect(db.prepare("SELECT active FROM pid_distribution_controls WHERE pid='P1'").get()).toMatchObject({ active: 1 })
    })

    const second = new Database(path, { dataDir: dir })
    expect(second.migration).toMatchObject({ fromVersion: 4, toVersion: 4, applied: [], seeded: [], backupPath: null })
    second.close()
    expect(existsSync(join(dir, 'backups'))).toBe(false)
  })

  it('recognises a legacy structure without schema_meta (both v2-like and v1-like) and migrates it with a backup', () => {
    // Case 1: old structure without schema_meta but with v2 counter columns.
    const dirA = tempDir()
    const pathA = join(dirA, 'auth-platform.db')
    const rawA = createLegacyDatabase(pathA, { schemaMeta: null, counterColumns: true })
    seedLegacyDatabase(rawA, seed)
    const beforeA = legacyTablesDigest(rawA)
    rawA.close()
    const migratedA = new Database(pathA, { dataDir: dirA })
    expect(migratedA.migration).toMatchObject({ fromVersion: 2, toVersion: 4, applied: [3, 4], seeded: [1, 2] })
    expect(migratedA.migration!.backupPath).toMatch(/pre-migration-v2-/)
    migratedA.close()
    withRaw(pathA, (db) => {
      expect((db.prepare("SELECT value FROM schema_meta WHERE key='schema_version'").get() as { value: string }).value).toBe('4')
      expect(legacyTablesDigest(db)).toEqual(beforeA)
      expect((db.prepare('SELECT COUNT(*) count FROM import_batches').get() as { count: number }).count).toBe(3)
    })

    // Case 2: older structure without schema_meta and without target_count/note → runs v2 then v3.
    const dirB = tempDir()
    const pathB = join(dirB, 'auth-platform.db')
    const rawB = createLegacyDatabase(pathB, { schemaMeta: null, counterColumns: false })
    seedLegacyDatabase(rawB, { ...seed, counter: undefined })
    rawB.exec("INSERT INTO production_counters(pid,count,active,started_at,updated_at) VALUES('OLD',3,1,'2026-09-01 08:00:00','2026-09-01 08:00:00')")
    const beforeB = legacyTablesDigest(rawB)
    rawB.close()
    const migratedB = new Database(pathB, { dataDir: dirB })
    expect(migratedB.migration).toMatchObject({ fromVersion: 1, toVersion: 4, applied: [2, 3, 4], seeded: [1] })
    expect(migratedB.migration!.backupPath).toMatch(/pre-migration-v1-/)
    migratedB.close()
    withRaw(pathB, (db) => {
      expect((db.prepare("SELECT value FROM schema_meta WHERE key='schema_version'").get() as { value: string }).value).toBe('4')
      expect((db.prepare('PRAGMA table_info(production_counters)').all() as { name: string }[]).map((column) => column.name)).toEqual(expect.arrayContaining(['target_count', 'note']))
      // Existing counter row keeps its old values and gains documented defaults for the new columns.
      expect(db.prepare("SELECT pid,count,target_count,note,active,started_at,updated_at FROM production_counters WHERE pid='OLD'").get())
        .toMatchObject({ pid: 'OLD', count: 3, target_count: 1, note: '', active: 1, started_at: '2026-09-01 08:00:00', updated_at: '2026-09-01 08:00:00' })
      const afterB = legacyTablesDigest(db)
      for (const table of ['auth_codes', 'audit_logs', 'pid_metadata', 'pid_distribution_controls']) expect(afterB[table], table).toEqual(beforeB[table])
      expect((db.prepare('SELECT COUNT(*) count FROM import_batches').get() as { count: number }).count).toBe(3)
      const ledger = db.prepare('SELECT version,status FROM schema_migrations ORDER BY version').all() as { version: number; status: string }[]
      expect(ledger.map((row) => [row.version, row.status])).toEqual([[1, 'applied'], [2, 'applied'], [3, 'applied'], [4, 'applied']])
    })
  })

  // A clean clone / CI checkout does not contain the untracked data/ directory. The synthetic tests
  // above cover migration semantics; this snapshot-specific test runs where a real data copy exists.
  it.skipIf(!realDataAvailable())('preserves a copy of the live real data set (legacy rows, 2 legacy batches / 22 rows) and merges a later live import', () => {
    const dir = tempDir('auth-real-migration-')
    const originalHashes = ['auth-platform.db', 'auth-platform.db-wal', 'auth-platform.db-shm', 'audit-archives/audit-2026-08.db']
      .filter((name) => existsSync(join(process.cwd(), 'data', name)))
      .map((name) => ({ name, hash: sha256File(join(process.cwd(), 'data', name)) }))
    copyRealDatabase(dir, { archive: true })
    const path = join(dir, 'auth-platform.db')

    // The repository data set is live: the delivered app may already have migrated it and the
    // operator may have used it (e.g. started/cancelled a production counter). Derive the live
    // counts from the copied snapshot instead of pinning a historical count, while still asserting
    // the legacy baseline (297 auth codes, 22 old imported rows, 2 legacy batches) is intact.
    const sourceStatus = getMigrationStatus(path, { dataDir: dir })
    const sourceVersion = sourceStatus.effectiveVersion
    const alreadyMigrated = sourceVersion === LATEST_SCHEMA_VERSION
    const before = withRaw(path, (db) => {
      const authCount = (db.prepare('SELECT COUNT(*) count FROM auth_codes').get() as { count: number }).count
      const auditCount = (db.prepare('SELECT COUNT(*) count FROM audit_logs').get() as { count: number }).count
      const assignedCount = (db.prepare("SELECT COUNT(*) count FROM auth_codes WHERE status='assigned'").get() as { count: number }).count
      expect(authCount).toBeGreaterThanOrEqual(297)
      expect(assignedCount).toBeGreaterThanOrEqual(91)
      expect(auditCount).toBeGreaterThanOrEqual(31)
      return { authCount, auditCount, assignedCount, digest: legacyTablesDigest(db) }
    })

    const database = new Database(path, { dataDir: dir })
    if (alreadyMigrated) {
      expect(database.migration).toMatchObject({ fromVersion: 4, toVersion: 4, applied: [], seeded: [], backupPath: null })
    } else {
      const pendingVersions = MIGRATIONS.filter((migration) => migration.version > sourceVersion).map((migration) => migration.version)
      const seededVersions = MIGRATIONS
        .filter((migration) => migration.version <= sourceVersion && !sourceStatus.appliedVersions.includes(migration.version))
        .map((migration) => migration.version)
      expect(database.migration).toMatchObject({ fromVersion: sourceVersion, toVersion: LATEST_SCHEMA_VERSION, applied: pendingVersions, seeded: seededVersions })
    }
    database.close()

    withRaw(path, (db) => {
      // Old data equivalent (ordered row digests) and counts unchanged.
      expect(legacyTablesDigest(db)).toEqual(before.digest)
      expect((db.prepare('SELECT COUNT(*) count FROM auth_codes').get() as { count: number }).count).toBe(before.authCount)
      expect((db.prepare('SELECT COUNT(*) count FROM audit_logs').get() as { count: number }).count).toBe(before.auditCount)
      const importedIds = (db.prepare("SELECT id FROM audit_logs WHERE action='imported' AND entity_type='auth_code' ORDER BY id").all() as { id: number }[]).map((row) => row.id)
      expect(importedIds).toHaveLength(22)
      expect(importedIds[0]).toBe(4310)
      expect(importedIds[21]).toBe(4331)

      const batches = db.prepare('SELECT id,batch_key,source_batch,legacy,status,run_count,total_rows,valid_count,inserted_count,skipped_count,error_count,first_imported_at,last_imported_at FROM import_batches ORDER BY id').all() as Record<string, unknown>[]
      const legacy = batches.filter((row) => row.legacy === 1)
      expect(legacy.map((row) => row.source_batch)).toEqual(expect.arrayContaining(['20261009_0948', '20261015_1225']))
      const legacySmall = legacy.find((row) => row.source_batch === '20261009_0948')!
      const legacyLarge = legacy.find((row) => row.source_batch === '20261015_1225')!
      expect(legacySmall).toMatchObject({ batch_key: 'batch:20261009_0948', status: 'completed', first_imported_at: '2026-10-09 01:48:25' })
      expect(legacyLarge).toMatchObject({ batch_key: 'batch:20261015_1225', status: 'completed', first_imported_at: '2026-10-15 04:25:55' })
      expect(Number(legacySmall.total_rows)).toBeGreaterThanOrEqual(2)
      expect(Number(legacyLarge.total_rows)).toBeGreaterThanOrEqual(20)
      expect(Number(legacyLarge.inserted_count)).toBeGreaterThanOrEqual(20)
      expect(Number(legacyLarge.skipped_count)).toBeGreaterThanOrEqual(0)
      for (const row of [legacySmall, legacyLarge]) {
        const rowCount = (db.prepare('SELECT COUNT(*) count FROM import_batch_rows WHERE batch_id=?').get(row.id) as { count: number }).count
        expect(rowCount).toBe(Number(row.total_rows))
        expect((db.prepare('SELECT COUNT(*) count FROM import_batch_runs WHERE batch_id=?').get(row.id) as { count: number }).count).toBe(Number(row.run_count))
      }
      expect((db.prepare("SELECT COUNT(*) count FROM import_batch_rows WHERE outcome='inserted' AND reason='历史导入记录' AND record_id IS NOT NULL").get() as { count: number }).count).toBe(22)

      const ledger = db.prepare('SELECT version,status FROM schema_migrations ORDER BY version').all() as { version: number; status: string }[]
      expect(ledger.map((row) => row.version)).toEqual(MIGRATIONS.map((migration) => migration.version))
      expect(ledger.every((row) => row.status === 'applied')).toBe(true)
      expect((db.prepare("SELECT value FROM schema_meta WHERE key='schema_version'").get() as { value: string }).value).toBe(String(LATEST_SCHEMA_VERSION))
      // v4 cloud tables and the effective-view are present after upgrading the live copy (old remarks stay local).
      expect(listTables(db)).toEqual(expect.arrayContaining(['cloud_pid_remarks', 'cloud_pid_remarks_meta']))
      expect(db.prepare("SELECT name FROM sqlite_master WHERE type='view' AND name='effective_pid_remarks'").get()).toEqual({ name: 'effective_pid_remarks' })
      expect(db.prepare('SELECT id,item_count FROM cloud_pid_remarks_meta').all()).toEqual([{ id: 1, item_count: 0 }])
    })

    if (!alreadyMigrated) {
      // Backup is the pre-migration snapshot of the real data at its source schema version.
      const backups = readdirSync(join(dir, 'backups'))
      expect(backups).toHaveLength(1)
      expect(backups[0]).toMatch(new RegExp(`^pre-migration-v${sourceVersion}-\\d{8}-\\d{6}(-\\d+)?\\.db$`))
      withRaw(join(dir, 'backups', backups[0]), (db) => {
        expect((db.prepare("SELECT value FROM schema_meta WHERE key='schema_version'").get() as { value: string }).value).toBe(String(sourceVersion))
        if (sourceVersion < 3) expect(listTables(db)).not.toContain('import_batches')
        if (sourceVersion < 4) {
          expect(listTables(db)).not.toContain('cloud_pid_remarks')
          expect(db.prepare("SELECT name FROM sqlite_master WHERE type='view' AND name='effective_pid_remarks'").get()).toBeUndefined()
        }
        expect((db.prepare('SELECT COUNT(*) count FROM auth_codes').get() as { count: number }).count).toBe(before.authCount)
        expect((db.prepare('SELECT COUNT(*) count FROM audit_logs').get() as { count: number }).count).toBe(before.auditCount)
        expect(legacyTablesDigest(db)).toEqual(before.digest)
      })
    } else {
      // Opening an already-migrated live copy must not create another backup or re-run migrations.
      expect(existsSync(join(dir, 'backups'))).toBe(false)
    }

    const baseState = withRaw(path, (db) => {
      const summaryAuditCount = (db.prepare("SELECT COUNT(*) count FROM audit_logs WHERE entity_type='import_batch'").get() as { count: number }).count
      const batchCount = (db.prepare('SELECT COUNT(*) count FROM import_batches').get() as { count: number }).count
      const legacyBatch = db.prepare("SELECT id,run_count,total_rows,valid_count,inserted_count,skipped_count,error_count,first_imported_at FROM import_batches WHERE batch_key='batch:20261015_1225'").get() as {
        id: number; run_count: number; total_rows: number; valid_count: number; inserted_count: number; skipped_count: number; error_count: number; first_imported_at: string
      }
      const maxAuditId = (db.prepare('SELECT COALESCE(MAX(id),0) maxId FROM audit_logs').get() as { maxId: number }).maxId
      return { summaryAuditCount, batchCount, legacyBatch, maxAuditId }
    })
    const auditKindCount = before.auditCount - 22 - baseState.summaryAuditCount

    // A later live import with the same sourceBatch merges into the legacy batch; audit_logs only appends one summary row.
    const live = new Database(path, { dataDir: dir })
    try {
      const repo = new AuthCodeRepository(live)
      const audit = new AuditService(live)
      const batches = new ImportBatchService(live, audit)
      const excel = new ExcelService(repo, audit, 'Asia/Shanghai', batches)
      const records = new RecordService(live, new AuditArchiveService(live, dir), repo)
      const liveLogs = records.logs({ page: 1, pageSize: 100 })
      expect(liveLogs.total).toBe(auditKindCount + baseState.batchCount)
      const liveBatchRows = liveLogs.items.filter((item) => item.kind === 'import_batch')
      expect(liveBatchRows).toHaveLength(baseState.batchCount)
      expect(liveLogs.items.filter((item) => item.kind === 'audit')).toHaveLength(auditKindCount)
      expect(liveBatchRows.find((item) => item.sourceBatch === '20261009_0948')).toBeTruthy()
      const legacySummary = liveBatchRows.find((item) => item.sourceBatch === '20261015_1225')
      expect(legacySummary?.message).toBe(`导入「20261015_1225」新增 ${baseState.legacyBatch.inserted_count} · 跳过 ${baseState.legacyBatch.skipped_count} · 失败 ${baseState.legacyBatch.error_count}`)
      expect(legacySummary).toMatchObject({
        batch: {
          legacy: true,
          runCount: baseState.legacyBatch.run_count,
          totalRows: baseState.legacyBatch.total_rows,
          insertedCount: baseState.legacyBatch.inserted_count,
          status: 'completed',
        },
      })
      expect(records.logs({ page: 1, pageSize: 20, search: '7JfPlujp' }).items.some((item) => item.kind === 'import_batch' && item.sourceBatch === '20261009_0948')).toBe(true)
      expect(records.logs({ page: 1, pageSize: 20, actions: 'imported' }).total).toBe(baseState.batchCount)
      const liveAllocations = records.allocations({ page: 1, pageSize: 100 })
      expect(liveAllocations.total).toBe(before.assignedCount)
      expect(liveAllocations.items).toHaveLength(Math.min(before.assignedCount, 100))
      expect(liveAllocations.items.every((item) => item.status === 'assigned' && item.assignedAt !== null)).toBe(true)
      expect(records.allocationFacets().batches.reduce((sum, item) => sum + item.count, 0)).toBe(before.assignedCount)

      const result = excel.import(workbook([{ pid: 'LIVE-PID', did: 'LIVE-DID', license: 'LIVE-LIC' }]), '20261015_1225', '', { fileName: 'extra.xlsx', actor: 'admin', clientIp: '127.0.0.1' })
      const expectedRuns = baseState.legacyBatch.run_count + 1
      const expectedRows = baseState.legacyBatch.total_rows + 1
      expect(result).toMatchObject({ ok: true, inserted: 1, skipped: 0, sourceBatch: '20261015_1225', runCount: expectedRuns, status: 'completed' })
      const legacyBatch = live.raw.prepare("SELECT id FROM import_batches WHERE batch_key='batch:20261015_1225'").get() as { id: number }
      expect(result.batchId).toBe(legacyBatch.id)
      const detail = batches.getDetail(legacyBatch.id)!
      expect(detail.batch).toMatchObject({
        legacy: true,
        runCount: expectedRuns,
        totalRows: expectedRows,
        validCount: baseState.legacyBatch.valid_count + 1,
        insertedCount: baseState.legacyBatch.inserted_count + 1,
        skippedCount: baseState.legacyBatch.skipped_count,
        errorCount: baseState.legacyBatch.error_count,
        fileName: 'extra.xlsx',
        firstImportedAt: baseState.legacyBatch.first_imported_at,
      })
      expect(detail.runs).toHaveLength(expectedRuns)
      expect(detail.runs[0]).toMatchObject({ legacyAuditLogId: 4312, totalRows: 20, insertedCount: 20 })
      expect(detail.runs[expectedRuns - 1]).toMatchObject({ runKey: null, fileName: 'extra.xlsx', totalRows: 1, insertedCount: 1 })
      expect(detail.runs[expectedRuns - 1].auditLogId).not.toBeNull()
      expect((live.raw.prepare('SELECT COUNT(*) count FROM import_batch_rows WHERE batch_id=?').get(legacyBatch.id) as { count: number }).count).toBe(expectedRows)

      // All pre-existing audit rows stay untouched; exactly one new summary audit row is appended.
      expect((live.raw.prepare('SELECT COUNT(*) count FROM audit_logs').get() as { count: number }).count).toBe(before.auditCount + 1)
      const oldRows = live.raw.prepare('SELECT id,action,entity_type,entity_id,pid,did,message,snapshot_json,created_at FROM audit_logs WHERE id BETWEEN 4310 AND 4331 ORDER BY id').all()
      expect(oldRows).toHaveLength(22)
      const newAudit = live.raw.prepare('SELECT * FROM audit_logs WHERE id > ? ORDER BY id').all(baseState.maxAuditId) as Record<string, unknown>[]
      expect(newAudit).toHaveLength(1)
      expect(newAudit[0]).toMatchObject({ action: 'imported', entity_type: 'import_batch', entity_id: legacyBatch.id, message: '导入「20261015_1225」新增 1 · 跳过 0 · 失败 0' })
      const snapshot = JSON.parse(String(newAudit[0].snapshot_json)) as Record<string, unknown>
      expect(snapshot).toMatchObject({ batchId: legacyBatch.id, batchKey: 'batch:20261015_1225', sourceBatch: '20261015_1225', fileName: 'extra.xlsx', inserted: 1, skipped: 0, errorCount: 0, status: 'completed' })
      expect(snapshot.runId).toBe(detail.runs[expectedRuns - 1].id)
      expect(typeof snapshot.durationMs).toBe('number')
      expect((live.raw.prepare('SELECT COUNT(*) count FROM auth_codes').get() as { count: number }).count).toBe(before.authCount + 1)
    } finally {
      live.close()
    }

    // The repository data/ directory was only read: file hashes are unchanged.
    for (const { name, hash } of originalHashes) expect(sha256File(join(process.cwd(), 'data', name)), name).toBe(hash)
  })

  it('repairs an inconsistent old database whose schema_meta says v2 but lacks the counter columns', () => {
    const dir = tempDir()
    const { path } = createLegacyFixture(dir, { schemaMeta: '2', counterColumns: false })
    const migrated = new Database(path, { dataDir: dir })
    // Structure detection wins over the stale metadata: v2 (ALTER), v3 and v4 still run, loudly logged as seeded v1.
    expect(migrated.migration).toMatchObject({ fromVersion: 1, toVersion: 4, applied: [2, 3, 4], seeded: [1] })
    expect(migrated.migration!.backupPath).toMatch(/pre-migration-v1-/)
    migrated.close()
    withRaw(path, (db) => {
      expect((db.prepare("SELECT value FROM schema_meta WHERE key='schema_version'").get() as { value: string }).value).toBe('4')
      expect((db.prepare('PRAGMA table_info(production_counters)').all() as { name: string }[]).map((column) => column.name)).toEqual(expect.arrayContaining(['target_count', 'note']))
      // Old counter row kept; default target_count filled in by SQLite for the added column.
      expect(db.prepare("SELECT pid,count,target_count,note,active FROM production_counters WHERE pid='P1'").get()).toMatchObject({ pid: 'P1', count: 2, target_count: 1, note: '', active: 1 })
      const ledger = db.prepare('SELECT version,status FROM schema_migrations ORDER BY version').all() as { version: number; status: string }[]
      expect(ledger.map((row) => [row.version, row.status])).toEqual([[1, 'applied'], [2, 'applied'], [3, 'applied'], [4, 'applied']])
      expect((db.prepare('SELECT COUNT(*) count FROM import_batches').get() as { count: number }).count).toBe(3)
      expect((db.prepare('SELECT COUNT(*) count FROM audit_logs').get() as { count: number }).count).toBe(7)
    })
  })

  it('provides a status/migrate/restore CLI with safety backup and verified restore', () => {
    const dir = tempDir('auth-migration-cli-')
    const path = join(dir, 'auth-platform.db')
    const raw = createLegacyDatabase(path)
    seedLegacyDatabase(raw, { ...seed, counter: undefined })
    const before = legacyTablesDigest(raw)
    raw.close()
    const cli = (args: string[]) => spawnSync(process.execPath, ['./node_modules/tsx/dist/cli.mjs', 'server/db/cli.ts', ...args], { cwd: process.cwd(), encoding: 'utf8' })

    const statusBefore = cli(['status', '--db', path, '--data-dir', dir, '--json'])
    expect(statusBefore.status, statusBefore.stderr).toBe(0)
    const parsedBefore = JSON.parse(statusBefore.stdout)
    expect(parsedBefore).toMatchObject({ exists: true, schemaVersion: 2, effectiveVersion: 2, appliedVersions: [], pending: [{ version: 3, name: 'import-ledger' }, { version: 4, name: 'cloud-pid-remarks' }] })
    expect(parsedBefore.ledger).toEqual([])
    // status is read-only: it must not migrate, create a ledger or write backups.
    withRaw(path, (db) => expect(listTables(db)).not.toContain('schema_migrations'))
    expect(existsSync(join(dir, 'backups'))).toBe(false)

    const migrated = cli(['migrate', '--db', path, '--data-dir', dir, '--json'])
    expect(migrated.status, migrated.stderr).toBe(0)
    const parsedMigrated = JSON.parse(migrated.stdout)
    expect(parsedMigrated).toMatchObject({ ok: true, fromVersion: 2, toVersion: 4, applied: [3, 4], seeded: [1, 2] })
    expect(parsedMigrated.backupPath).toContain('pre-migration-v2-')

    const statusAfter = JSON.parse(cli(['status', '--db', path, '--data-dir', dir, '--json']).stdout)
    expect(statusAfter).toMatchObject({ schemaVersion: 4, effectiveVersion: 4, appliedVersions: [1, 2, 3, 4], pending: [], checksumErrors: [] })
    expect(statusAfter.backups).toEqual([parsedMigrated.backupPath.split(/[\\/]/).pop()])

    // Restore the pre-migration backup without --force: the cleanly closed DB has no WAL/SHM files.
    const restored = cli(['restore', parsedMigrated.backupPath, '--db', path, '--data-dir', dir, '--json'])
    expect(restored.status, restored.stderr).toBe(0)
    const parsedRestored = JSON.parse(restored.stdout)
    expect(parsedRestored).toMatchObject({ ok: true, schemaVersion: 2 })
    expect(parsedRestored.safetyBackup).toMatch(/pre-restore-.*\.db$/)
    expect(existsSync(parsedRestored.safetyBackup)).toBe(true)

    withRaw(path, (db) => {
      expect((db.prepare("SELECT value FROM schema_meta WHERE key='schema_version'").get() as { value: string }).value).toBe('2')
      expect(listTables(db)).not.toContain('import_batches')
      expect(legacyTablesDigest(db)).toEqual(before)
    })
    // The safety backup is a v4 snapshot of the state right before restore.
    withRaw(parsedRestored.safetyBackup, (db) => {
      expect((db.prepare("SELECT value FROM schema_meta WHERE key='schema_version'").get() as { value: string }).value).toBe('4')
      expect((db.prepare('SELECT COUNT(*) count FROM import_batches').get() as { count: number }).count).toBe(3)
      expect((db.prepare('SELECT COUNT(*) count FROM cloud_pid_remarks_meta').get() as { count: number }).count).toBe(1)
    })

    // Restoring an invalid file fails before touching the target, and a new migration run works again.
    const bogus = join(dir, 'bogus.db')
    writeFileSync(bogus, 'not a sqlite database')
    const badRestore = cli(['restore', bogus, '--db', path, '--data-dir', dir])
    expect(badRestore.status).not.toBe(0)
    expect(badRestore.stderr).toContain('恢复失败')
    expect((withRaw(path, (db) => db.prepare("SELECT value FROM schema_meta WHERE key='schema_version'").get()) as { value: string }).value).toBe('2')
    const remigrated = cli(['migrate', '--db', path, '--data-dir', dir, '--json'])
    expect(remigrated.status, remigrated.stderr).toBe(0)
    expect(JSON.parse(remigrated.stdout)).toMatchObject({ fromVersion: 2, toVersion: 4, applied: [3, 4] })
    const finalLog = readFileSync(join(dir, 'migration.log'), 'utf8')
    expect(finalLog).toContain('INFO restore backup=')
  })
})
