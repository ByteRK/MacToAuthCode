import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { utcTimestamp } from '../domain/time.js'
import { backfillLegacyImportLogs } from './legacy-backfill.js'

/**
 * Versioned, additive schema migrations.
 *
 * - v1 baseline: the core schema shipped before the import ledger.
 * - v2: production counter target/note columns (already present in the current live v2 database).
 * - v3: import ledger (import_batches / import_batch_runs / import_batch_rows) + legacy backfill.
 * - v4: cloud product remarks (cloud_pid_remarks / cloud_pid_remarks_meta) + effective_pid_remarks view.
 *
 * Old tables are never updated or deleted. Every migration body runs inside one SQLite
 * transaction (DDL is transactional in SQLite), so a failure leaves the old structure/data intact.
 * A consistent pre-migration snapshot is created only when an existing database really needs work.
 *
 * IMPORTANT: bump the revision tag whenever a migration's SQL or logic changes. Checksums stored
 * in `schema_migrations` are compared on every open; a mismatch is a hard error, never silent.
 */

export const LATEST_SCHEMA_VERSION = 4
const SCHEMA_META_KEY = 'schema_version'

const V1_REVISION = 'v1-baseline-1'
const V1_SQL = `
CREATE TABLE IF NOT EXISTS auth_codes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pid TEXT NOT NULL,
  did TEXT NOT NULL,
  license TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  source_batch TEXT,
  status TEXT NOT NULL DEFAULT 'available' CHECK(status IN ('available','assigned')),
  assigned_mac TEXT,
  assigned_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(pid, did)
);
CREATE INDEX IF NOT EXISTS idx_codes_pid_status ON auth_codes(pid, status, id);
CREATE INDEX IF NOT EXISTS idx_codes_pid_mac ON auth_codes(pid, assigned_mac);
CREATE TABLE IF NOT EXISTS pid_metadata (
  pid TEXT PRIMARY KEY,
  remark TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS pid_distribution_controls (
  pid TEXT PRIMARY KEY,
  active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS production_counters (
  pid TEXT PRIMARY KEY,
  count INTEGER NOT NULL DEFAULT 0 CHECK(count >= 0),
  active INTEGER NOT NULL DEFAULT 0 CHECK(active IN (0,1)),
  started_at TEXT,
  stopped_at TEXT,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_production_counters_active ON production_counters(active, pid COLLATE NOCASE);
CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id INTEGER,
  pid TEXT,
  mac TEXT,
  did TEXT,
  client_ip TEXT,
  message TEXT NOT NULL,
  snapshot_json TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at DESC, id DESC);
CREATE TABLE IF NOT EXISTS schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
INSERT OR IGNORE INTO schema_meta(key, value) VALUES ('schema_version', '1');
`

const V2_REVISION = 'v2-production-counter-columns-1'

function addProductionCounterColumns(db: DatabaseSync) {
  const columns = new Set((db.prepare('PRAGMA table_info(production_counters)').all() as { name: string }[]).map((column) => column.name))
  // CREATE TABLE IF NOT EXISTS does not add new columns to databases created by an older build.
  if (!columns.has('target_count')) db.exec("ALTER TABLE production_counters ADD COLUMN target_count INTEGER NOT NULL DEFAULT 1 CHECK(target_count > 0)")
  if (!columns.has('note')) db.exec("ALTER TABLE production_counters ADD COLUMN note TEXT NOT NULL DEFAULT ''")
}

const V3_REVISION = 'v3-import-ledger-backfill-1'
const V3_SQL = `
CREATE TABLE IF NOT EXISTS import_batches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  batch_key TEXT NOT NULL UNIQUE,
  source_batch TEXT NOT NULL,
  file_name TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'completed' CHECK(status IN ('completed','partial','failed')),
  legacy INTEGER NOT NULL DEFAULT 0 CHECK(legacy IN (0,1)),
  run_count INTEGER NOT NULL DEFAULT 0,
  total_rows INTEGER NOT NULL DEFAULT 0,
  valid_count INTEGER NOT NULL DEFAULT 0,
  inserted_count INTEGER NOT NULL DEFAULT 0,
  skipped_count INTEGER NOT NULL DEFAULT 0,
  duplicate_count INTEGER NOT NULL DEFAULT 0,
  error_count INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  actor TEXT NOT NULL DEFAULT '',
  client_ip TEXT,
  first_imported_at TEXT,
  last_imported_at TEXT,
  metadata_json TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_import_batches_last ON import_batches(last_imported_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_import_batches_source ON import_batches(source_batch);
CREATE INDEX IF NOT EXISTS idx_import_batches_created ON import_batches(created_at DESC, id DESC);
CREATE TABLE IF NOT EXISTS import_batch_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  batch_id INTEGER NOT NULL REFERENCES import_batches(id) ON DELETE CASCADE,
  run_key TEXT UNIQUE,
  file_name TEXT NOT NULL DEFAULT '',
  total_rows INTEGER NOT NULL DEFAULT 0,
  valid_count INTEGER NOT NULL DEFAULT 0,
  inserted_count INTEGER NOT NULL DEFAULT 0,
  skipped_count INTEGER NOT NULL DEFAULT 0,
  duplicate_count INTEGER NOT NULL DEFAULT 0,
  error_count INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  audit_log_id INTEGER,
  legacy_audit_log_id INTEGER UNIQUE,
  actor TEXT NOT NULL DEFAULT '',
  client_ip TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_import_batch_runs_batch ON import_batch_runs(batch_id, id);
CREATE TABLE IF NOT EXISTS import_batch_rows (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  batch_id INTEGER NOT NULL REFERENCES import_batches(id) ON DELETE CASCADE,
  run_id INTEGER REFERENCES import_batch_runs(id) ON DELETE CASCADE,
  row_number INTEGER NOT NULL DEFAULT 0,
  pid TEXT NOT NULL DEFAULT '',
  did TEXT NOT NULL DEFAULT '',
  license TEXT,
  outcome TEXT NOT NULL CHECK(outcome IN ('inserted','skipped','error')),
  reason_code TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL DEFAULT '',
  record_id INTEGER,
  legacy_audit_log_id INTEGER UNIQUE,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_import_batch_rows_batch_outcome ON import_batch_rows(batch_id, outcome, id);
CREATE INDEX IF NOT EXISTS idx_import_batch_rows_batch_row ON import_batch_rows(batch_id, row_number);
CREATE INDEX IF NOT EXISTS idx_import_batch_rows_run ON import_batch_rows(run_id, id);
CREATE INDEX IF NOT EXISTS idx_import_batch_rows_pid ON import_batch_rows(pid);
CREATE INDEX IF NOT EXISTS idx_import_batch_rows_did ON import_batch_rows(did);
`

const V4_REVISION = 'v4-cloud-pid-remarks-1'
const V4_SQL = `
CREATE TABLE cloud_pid_remarks (
  pid TEXT PRIMARY KEY,
  remark TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE cloud_pid_remarks_meta (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  version TEXT,
  last_attempt_at TEXT,
  last_success_at TEXT,
  last_error TEXT,
  item_count INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT
);
INSERT OR IGNORE INTO cloud_pid_remarks_meta(id) VALUES (1);
CREATE VIEW effective_pid_remarks AS
  SELECT pid, remark, 'cloud' AS source, updated_at FROM cloud_pid_remarks
  UNION ALL
  SELECT m.pid, m.remark, 'local' AS source, m.updated_at FROM pid_metadata m
  WHERE NOT EXISTS (SELECT 1 FROM cloud_pid_remarks c WHERE c.pid = m.pid);
`

export interface MigrationDefinition {
  version: number
  name: string
  revision: string
  checksum: string
  up: (db: DatabaseSync) => void
}

function hashMigration(version: number, name: string, revision: string, sql: string): string {
  return createHash('sha256').update(`${version}|${name}|${revision}|${sql}`).digest('hex')
}

export const MIGRATIONS: MigrationDefinition[] = [
  {
    version: 1,
    name: 'baseline',
    revision: V1_REVISION,
    checksum: hashMigration(1, 'baseline', V1_REVISION, V1_SQL),
    up: (db) => { db.exec(V1_SQL) },
  },
  {
    version: 2,
    name: 'production-counter-columns',
    revision: V2_REVISION,
    checksum: hashMigration(2, 'production-counter-columns', V2_REVISION, ''),
    up: addProductionCounterColumns,
  },
  {
    version: 3,
    name: 'import-ledger',
    revision: V3_REVISION,
    checksum: hashMigration(3, 'import-ledger', V3_REVISION, V3_SQL),
    up: (db) => {
      db.exec(V3_SQL)
      backfillLegacyImportLogs(db)
    },
  },
  {
    version: 4,
    name: 'cloud-pid-remarks',
    revision: V4_REVISION,
    checksum: hashMigration(4, 'cloud-pid-remarks', V4_REVISION, V4_SQL),
    up: (db) => { db.exec(V4_SQL) },
  },
]

const LEDGER_SCHEMA = `
CREATE TABLE IF NOT EXISTS schema_migrations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  version INTEGER NOT NULL,
  name TEXT NOT NULL,
  checksum TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('running','applied','failed')),
  started_at TEXT NOT NULL,
  applied_at TEXT,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  backup_path TEXT,
  error_message TEXT,
  details_json TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_schema_migrations_applied_version ON schema_migrations(version) WHERE status = 'applied';
CREATE INDEX IF NOT EXISTS idx_schema_migrations_version ON schema_migrations(version, id);
`

export interface MigrationHooks {
  /** Called inside the migration transaction after the migration body ran (tests inject failures here). */
  afterUp?: (version: number, db: DatabaseSync) => void
  /** Replace the default `VACUUM INTO` snapshot writer (tests can throw to verify backup abort). */
  backupWriter?: (db: DatabaseSync, targetPath: string) => void
}

export interface MigrationRunOptions {
  dataDir?: string
  failureAt?: number
  hooks?: MigrationHooks
}

export interface MigrationOutcome {
  fromVersion: number
  toVersion: number
  applied: number[]
  seeded: number[]
  backupPath: string | null
  logFile: string | null
}

export class MigrationError extends Error {
  readonly version: number
  readonly migrationName: string
  readonly backupPath: string | null
  readonly cause?: unknown
  constructor(message: string, details: { version: number; migrationName: string; backupPath: string | null; cause?: unknown }) {
    super(message)
    this.name = 'MigrationError'
    this.version = details.version
    this.migrationName = details.migrationName
    this.backupPath = details.backupPath
    this.cause = details.cause
  }
}

export class MigrationChecksumError extends Error {
  constructor(message: string) { super(message); this.name = 'MigrationChecksumError' }
}

export interface LedgerRow {
  id: number
  version: number
  name: string
  checksum: string
  status: 'running' | 'applied' | 'failed'
  started_at: string
  applied_at: string | null
  duration_ms: number
  backup_path: string | null
  error_message: string | null
  details_json: string | null
}

export function migrationLogPath(dataDir?: string): string | null {
  return dataDir ? join(dataDir, 'migration.log') : null
}

function appendMigrationLog(dataDir: string | undefined, message: string) {
  if (!dataDir) return
  try {
    mkdirSync(dataDir, { recursive: true })
    appendFileSync(join(dataDir, 'migration.log'), `[${new Date().toISOString()}] ${message}\n`, 'utf8')
  } catch (error) {
    // A broken log file must never hide the migration result or the original error.
    console.error('写入迁移日志失败：', error)
  }
}

function listTables(db: DatabaseSync): Set<string> {
  return new Set((db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[]).map((row) => row.name))
}

function tableColumns(db: DatabaseSync, table: string): Set<string> {
  try {
    return new Set((db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((column) => column.name))
  } catch {
    return new Set()
  }
}

function hasView(db: DatabaseSync, view: string): boolean {
  return Boolean(db.prepare("SELECT 1 present FROM sqlite_master WHERE type='view' AND name=?").get(view))
}

function readSchemaMetaVersion(db: DatabaseSync, tables = listTables(db)): number | null {
  if (!tables.has('schema_meta')) return null
  const row = db.prepare('SELECT value FROM schema_meta WHERE key = ?').get(SCHEMA_META_KEY) as { value: string } | undefined
  if (!row) return null
  const value = Number(String(row.value).trim())
  return Number.isInteger(value) && value >= 0 ? value : null
}

/** Introspects which migration level the physical structure already satisfies. */
export function detectSchemaVersion(db: DatabaseSync): number {
  const tables = listTables(db)
  if (!tables.has('auth_codes')) return 0
  const core = ['auth_codes', 'pid_metadata', 'pid_distribution_controls', 'production_counters', 'audit_logs']
  if (!core.every((name) => tables.has(name))) return 0
  let version = 1
  const counterColumns = tableColumns(db, 'production_counters')
  if (counterColumns.has('target_count') && counterColumns.has('note')) version = 2
  if (version === 2 && ['import_batches', 'import_batch_runs', 'import_batch_rows'].every((name) => tables.has(name))) version = 3
  // v4 adds the cloud remark tables and the effective remark view; old v1–v3 snapshots stay valid
  // (CORE_TABLES intentionally does not include these tables so v3 mirror previews can be upgraded).
  if (version === 3 && ['cloud_pid_remarks', 'cloud_pid_remarks_meta'].every((name) => tables.has(name)) && hasView(db, 'effective_pid_remarks')) version = 4
  return version
}

function readLedgerRows(db: DatabaseSync, tables = listTables(db)): LedgerRow[] {
  if (!tables.has('schema_migrations')) return []
  return (db.prepare('SELECT id, version, name, checksum, status, started_at, applied_at, duration_ms, backup_path, error_message, details_json FROM schema_migrations ORDER BY id').all() as unknown as LedgerRow[])
    .map((row) => ({ ...row, id: Number(row.id), version: Number(row.version), duration_ms: Number(row.duration_ms ?? 0) }))
}

function ensureLedger(db: DatabaseSync) {
  db.exec(LEDGER_SCHEMA)
}

interface InspectedState {
  tables: Set<string>
  schemaVersion: number | null
  detectedVersion: number
  appliedRows: LedgerRow[]
  appliedVersions: number[]
  effectiveVersion: number
  pending: MigrationDefinition[]
  existing: boolean
}

function inspectConnection(db: DatabaseSync): InspectedState {
  const tables = listTables(db)
  const schemaVersion = readSchemaMetaVersion(db, tables)
  if (schemaVersion !== null && schemaVersion > LATEST_SCHEMA_VERSION) {
    throw new MigrationChecksumError(`数据库版本 ${schemaVersion} 高于当前程序支持的最高版本 ${LATEST_SCHEMA_VERSION}，请使用更新版本的程序启动。`)
  }
  const detectedVersion = detectSchemaVersion(db)
  const ledgerRows = readLedgerRows(db, tables)
  const appliedRows = ledgerRows.filter((row) => row.status === 'applied')
  const appliedVersions = appliedRows.map((row) => row.version)
  const appliedMax = appliedVersions.length ? Math.max(...appliedVersions) : 0
  let effectiveVersion = schemaVersion !== null && schemaVersion > 0 ? Math.min(schemaVersion, detectedVersion) : detectedVersion
  effectiveVersion = Math.max(effectiveVersion, appliedMax)
  if (appliedMax > detectedVersion && appliedMax > 0) {
    throw new MigrationChecksumError(`数据库迁移台账与结构不一致：迁移台账显示已应用到 v${appliedMax}，但数据库实际结构仅达到 v${detectedVersion}。请先核查或从备份恢复。`)
  }
  const pending = MIGRATIONS.filter((migration) => migration.version > effectiveVersion)
  const existing = ['auth_codes', 'audit_logs', 'pid_metadata', 'pid_distribution_controls', 'production_counters'].some((name) => tables.has(name))
  return { tables, schemaVersion, detectedVersion, appliedRows, appliedVersions, effectiveVersion, pending, existing }
}

function verifyAppliedChecksums(state: InspectedState, dataDir?: string) {
  const byVersion = new Map(MIGRATIONS.map((migration) => [migration.version, migration]))
  for (const row of state.appliedRows) {
    const migration = byVersion.get(row.version)
    if (!migration) {
      const message = `数据库迁移校验失败：台账包含当前程序不认识的迁移版本 v${row.version}（${row.name}）`
      appendMigrationLog(dataDir, `ERROR migration checksum check failed v${row.version} unknown version`)
      throw new MigrationChecksumError(message)
    }
    if (row.checksum !== migration.checksum) {
      const message = `数据库迁移校验失败：v${row.version} ${row.name} 的 checksum 与当前程序不一致（台账 ${row.checksum.slice(0, 12)}…，程序 ${migration.checksum.slice(0, 12)}…）。请勿修改已应用的迁移；如确需升级迁移请使用新版本号。`
      appendMigrationLog(dataDir, `ERROR migration checksum mismatch v${row.version} ${row.name} expected=${migration.checksum} actual=${row.checksum}`)
      throw new MigrationChecksumError(message)
    }
  }
}

function verifyBackupFile(path: string) {
  if (!existsSync(path)) throw new Error(`备份文件未生成：${path}`)
  if (statSync(path).size <= 0) throw new Error(`备份文件为空：${path}`)
  const backup = new DatabaseSync(path, { readOnly: true })
  try {
    const check = backup.prepare('PRAGMA quick_check').get() as Record<string, unknown> | undefined
    const verdict = check ? String(Object.values(check)[0]) : ''
    if (verdict !== 'ok') throw new Error(`备份完整性校验失败：${verdict || 'unknown'}`)
    const tableCount = Number((backup.prepare("SELECT COUNT(*) count FROM sqlite_master WHERE type='table'").get() as { count: number }).count)
    if (tableCount <= 0) throw new Error('备份文件不包含任何数据表')
  } finally {
    backup.close()
  }
}

function backupStamp(date = new Date()): string {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, '').replace('T', '-')
}

function createConsistentBackup(db: DatabaseSync, dataDir: string, fromVersion: number, hooks?: MigrationHooks): string {
  const backupDir = join(dataDir, 'backups')
  mkdirSync(backupDir, { recursive: true })
  const base = `pre-migration-v${fromVersion}-${backupStamp()}`
  let target = join(backupDir, `${base}.db`)
  let suffix = 1
  while (existsSync(target)) target = join(backupDir, `${base}-${suffix++}.db`)
  try {
    if (hooks?.backupWriter) {
      hooks.backupWriter(db, target)
    } else {
      // VACUUM INTO produces a consistent single-file snapshot, including committed WAL pages.
      db.exec(`VACUUM INTO '${target.replaceAll("'", "''")}'`)
    }
    verifyBackupFile(target)
    return target
  } catch (error) {
    try { if (existsSync(target)) rmSync(target, { force: true }) } catch { /* keep the original backup error */ }
    throw error
  }
}

function seedBaselineRows(db: DatabaseSync, effectiveVersion: number, appliedVersions: number[]) {
  const applied = new Set(appliedVersions)
  const now = utcTimestamp()
  const insert = db.prepare(`INSERT INTO schema_migrations(version, name, checksum, status, started_at, applied_at, duration_ms, backup_path, error_message, details_json)
    VALUES(?,?,?,'applied',?,?,0,NULL,NULL,?)`)
  let begun = false
  try {
    db.exec('BEGIN IMMEDIATE')
    begun = true
    for (const migration of MIGRATIONS) {
      if (migration.version > effectiveVersion || applied.has(migration.version)) continue
      insert.run(migration.version, migration.name, migration.checksum, now, now, JSON.stringify({ seeded: true, baseline: true }))
      applied.add(migration.version)
    }
    db.exec('COMMIT')
    begun = false
  } catch (error) {
    if (begun) { try { db.exec('ROLLBACK') } catch { /* ignore */ } }
    throw error
  }
}

function recordFailedAttempt(db: DatabaseSync, migration: MigrationDefinition, details: { startedAt: string; durationMs: number; backupPath: string | null; errorMessage: string }) {
  db.prepare(`INSERT INTO schema_migrations(version, name, checksum, status, started_at, applied_at, duration_ms, backup_path, error_message, details_json)
    VALUES(?,?,?,'failed',?,NULL,?,?,?,?)`).run(
    migration.version, migration.name, migration.checksum, details.startedAt, details.durationMs, details.backupPath, details.errorMessage,
    JSON.stringify({ phase: details.backupPath ? 'migration' : 'backup' }),
  )
}

/** Old no-schema_meta structures still get the metadata table before the ledger is written. */
function ensureSchemaMeta(db: DatabaseSync, version: number) {
  db.exec('CREATE TABLE IF NOT EXISTS schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
  db.prepare(`INSERT INTO schema_meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(SCHEMA_META_KEY, String(version))
}

function syncSchemaMetaToLatest(db: DatabaseSync) {
  const tables = listTables(db)
  if (!tables.has('schema_migrations') || !tables.has('schema_meta')) return
  const applied = new Set(readLedgerRows(db, tables).filter((row) => row.status === 'applied').map((row) => row.version))
  if (!MIGRATIONS.every((migration) => applied.has(migration.version))) return
  if (readSchemaMetaVersion(db, tables) === LATEST_SCHEMA_VERSION) return
  db.prepare(`INSERT INTO schema_meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(SCHEMA_META_KEY, String(LATEST_SCHEMA_VERSION))
}

/**
 * Runs all pending migrations in order. Called automatically by the Database constructor and by
 * the CLI `migrate` command. Throws on failure; never leaves a half-applied migration behind.
 */
export function runMigrations(db: DatabaseSync, options: MigrationRunOptions = {}): MigrationOutcome {
  const { dataDir, hooks, failureAt } = options
  const state = inspectConnection(db)
  verifyAppliedChecksums(state, dataDir)
  const outcome: MigrationOutcome = {
    fromVersion: state.effectiveVersion, toVersion: state.effectiveVersion,
    applied: [], seeded: [], backupPath: null, logFile: migrationLogPath(dataDir),
  }
  if (!state.pending.length) {
    syncSchemaMetaToLatest(db)
    return outcome
  }

  // 1) Existing database + pending migrations => consistent snapshot BEFORE any DDL. If the backup
  //    fails, the migration must not run.
  let backupPath: string | null = null
  if (state.existing) {
    try {
      if (!dataDir) throw new Error('未配置数据目录，无法创建迁移前备份')
      backupPath = createConsistentBackup(db, dataDir, state.effectiveVersion, hooks)
      appendMigrationLog(dataDir, `INFO pre-migration backup created from=v${state.effectiveVersion} pending=[${state.pending.map((m) => `v${m.version}`).join(',')}] backup=${backupPath}`)
    } catch (error) {
      const message = (error as Error)?.message ?? String(error)
      const pending = state.pending[0]
      try {
        ensureLedger(db)
        seedBaselineRows(db, state.effectiveVersion, state.appliedVersions)
        recordFailedAttempt(db, pending, { startedAt: utcTimestamp(), durationMs: 0, backupPath: null, errorMessage: `迁移前备份失败：${message}` })
      } catch (recordError) {
        console.error('记录迁移备份失败台账时出错：', recordError)
      }
      appendMigrationLog(dataDir, `ERROR migration backup failed from=v${state.effectiveVersion} pending=v${pending.version} ${pending.name} error=${message}`)
      throw new MigrationError(`数据库迁移前备份失败，已中止迁移（未执行任何结构变更）：${message}`, { version: pending.version, migrationName: pending.name, backupPath: null, cause: error })
    }
  }
  outcome.backupPath = backupPath

  // 2) Ledger bootstrap (incremental tables only) + baseline rows for existing schema levels.
  ensureLedger(db)
  // A legacy structure may predate schema_meta entirely; record its current level before v3 runs.
  if (state.effectiveVersion > 0 && !state.tables.has('schema_meta')) ensureSchemaMeta(db, state.effectiveVersion)
  const seededBefore = new Set(state.appliedVersions)
  try {
    seedBaselineRows(db, state.effectiveVersion, state.appliedVersions)
  } catch (error) {
    throw new MigrationError(`写入迁移台账基线失败：${(error as Error).message}`, { version: state.pending[0].version, migrationName: state.pending[0].name, backupPath, cause: error })
  }
  for (const migration of MIGRATIONS) if (migration.version <= state.effectiveVersion && !seededBefore.has(migration.version)) outcome.seeded.push(migration.version)

  // 3) Apply pending migrations, each in its own transaction with its own ledger attempt row.
  for (const migration of state.pending) {
    const alreadyApplied = db.prepare("SELECT 1 applied FROM schema_migrations WHERE version = ? AND status = 'applied'").get(migration.version)
    if (alreadyApplied) continue
    const startedAt = utcTimestamp()
    const startedMs = Date.now()
    const ledgerId = Number(db.prepare(`INSERT INTO schema_migrations(version, name, checksum, status, started_at, backup_path) VALUES(?,?,?,'running',?,?)`)
      .run(migration.version, migration.name, migration.checksum, startedAt, backupPath).lastInsertRowid)
    let startedTransaction = false
    try {
      db.exec('BEGIN IMMEDIATE')
      startedTransaction = true
      // A concurrent process may have finished the same migration while we waited for the write lock.
      if (db.prepare("SELECT 1 applied FROM schema_migrations WHERE version = ? AND status = 'applied'").get(migration.version)) {
        db.exec('ROLLBACK')
        startedTransaction = false
        db.prepare('DELETE FROM schema_migrations WHERE id = ?').run(ledgerId)
        continue
      }
      // Any older 'running' row for this version was left behind by a crashed process; now that the
      // write lock is held we can safely mark it as failed and continue with this fresh attempt.
      db.prepare("UPDATE schema_migrations SET status = 'failed', error_message = COALESCE(error_message, '上次迁移被中断（进程异常退出）') WHERE version = ? AND status = 'running' AND id <> ?")
        .run(migration.version, ledgerId)
      migration.up(db)
      if (failureAt === migration.version) throw new Error(`注入的迁移失败：v${migration.version} ${migration.name}`)
      hooks?.afterUp?.(migration.version, db)
      const durationMs = Date.now() - startedMs
      db.prepare("UPDATE schema_migrations SET status = 'applied', applied_at = ?, duration_ms = ? WHERE id = ?").run(utcTimestamp(), durationMs, ledgerId)
      db.prepare(`INSERT INTO schema_meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(SCHEMA_META_KEY, String(migration.version))
      db.exec('COMMIT')
      startedTransaction = false
      outcome.applied.push(migration.version)
      outcome.toVersion = migration.version
      appendMigrationLog(dataDir, `INFO migration applied v${migration.version} ${migration.name} from=v${outcome.fromVersion} duration=${durationMs}ms backup=${backupPath ?? '-'}`)
    } catch (error) {
      if (startedTransaction) { try { db.exec('ROLLBACK') } catch { /* ignore */ } }
      const durationMs = Date.now() - startedMs
      const detail = (error as Error)?.message ?? String(error)
      try {
        db.prepare("UPDATE schema_migrations SET status = 'failed', duration_ms = ?, error_message = ? WHERE id = ?").run(durationMs, detail, ledgerId)
      } catch (recordError) {
        console.error('记录迁移失败台账时出错：', recordError)
      }
      const logFile = migrationLogPath(dataDir)
      appendMigrationLog(dataDir, `ERROR migration failed v${migration.version} ${migration.name} from=v${outcome.fromVersion} duration=${durationMs}ms backup=${backupPath ?? '-'} error=${detail}`)
      throw new MigrationError(
        `数据库迁移失败：v${migration.version} ${migration.name}：${detail}。本次迁移已回滚，旧库结构与数据保持不变；失败记录已写入 schema_migrations 与 ${logFile ?? 'migration.log'}${backupPath ? `；迁移前备份：${backupPath}` : ''}`,
        { version: migration.version, migrationName: migration.name, backupPath, cause: error },
      )
    }
  }

  // Re-read the ledger: another process may have applied the remaining versions while we waited.
  const maxApplied = Number((db.prepare("SELECT COALESCE(MAX(version), 0) version FROM schema_migrations WHERE status = 'applied'").get() as { version: number }).version)
  outcome.toVersion = Math.max(state.effectiveVersion, maxApplied, ...outcome.applied)
  syncSchemaMetaToLatest(db)
  return outcome
}

export interface MigrationStatusSnapshot {
  databasePath: string
  dataDir: string | null
  exists: boolean
  schemaVersion: number | null
  detectedVersion: number
  effectiveVersion: number
  appliedVersions: number[]
  pending: { version: number; name: string }[]
  ledger: LedgerRow[]
  backups: string[]
  logFile: string | null
  checksumErrors: string[]
}

/** Read-only status snapshot for the CLI. It never migrates, boots a ledger or creates files. */
export function getMigrationStatus(databasePath: string, options: { dataDir?: string } = {}): MigrationStatusSnapshot {
  const dataDir = options.dataDir ?? (databasePath === ':memory:' ? null : dirname(databasePath))
  const exists = databasePath !== ':memory:' && existsSync(databasePath)
  let schemaVersion: number | null = null
  let detectedVersion = 0
  let ledger: LedgerRow[] = []
  let appliedVersions: number[] = []
  let effectiveVersion = 0
  const checksumErrors: string[] = []
  let backups: string[] = []
  if (exists) {
    let db: DatabaseSync
    try { db = new DatabaseSync(databasePath, { readOnly: true }) } catch { db = new DatabaseSync(databasePath) }
    try {
      const tables = listTables(db)
      schemaVersion = readSchemaMetaVersion(db, tables)
      detectedVersion = detectSchemaVersion(db)
      ledger = readLedgerRows(db, tables)
      appliedVersions = ledger.filter((row) => row.status === 'applied').map((row) => row.version)
      const appliedMax = appliedVersions.length ? Math.max(...appliedVersions) : 0
      effectiveVersion = schemaVersion !== null && schemaVersion > 0 ? Math.min(schemaVersion, detectedVersion) : detectedVersion
      effectiveVersion = Math.max(effectiveVersion, appliedMax)
      if (schemaVersion !== null && schemaVersion > LATEST_SCHEMA_VERSION) {
        checksumErrors.push(`数据库版本 v${schemaVersion} 高于当前程序支持的最高版本 v${LATEST_SCHEMA_VERSION}`)
      }
      const byVersion = new Map(MIGRATIONS.map((migration) => [migration.version, migration]))
      for (const row of ledger.filter((item) => item.status === 'applied')) {
        const migration = byVersion.get(row.version)
        if (!migration) checksumErrors.push(`未知迁移版本 v${row.version}`)
        else if (row.checksum !== migration.checksum) checksumErrors.push(`v${row.version} ${row.name} checksum 不一致`)
      }
    } finally {
      db.close()
    }
  }
  if (dataDir) {
    const backupDir = join(dataDir, 'backups')
    if (existsSync(backupDir)) {
      try { backups = readdirSync(backupDir).filter((file) => file.endsWith('.db')).sort().reverse() } catch { backups = [] }
    }
  }
  return {
    databasePath, dataDir, exists, schemaVersion, detectedVersion, effectiveVersion, appliedVersions,
    pending: MIGRATIONS.filter((migration) => migration.version > effectiveVersion).map((migration) => ({ version: migration.version, name: migration.name })),
    ledger, backups, logFile: migrationLogPath(dataDir ?? undefined), checksumErrors,
  }
}
