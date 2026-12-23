import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import * as XLSX from 'xlsx'

/** Old (v2) production schema, reproduced independently from the migration code. */
export function createLegacyDatabase(path: string, options: { schemaMeta?: string | null; counterColumns?: boolean } = {}) {
  const { schemaMeta = '2', counterColumns = true } = options
  const db = new DatabaseSync(path)
  db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=30000;')
  db.exec(`
    CREATE TABLE auth_codes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      pid TEXT NOT NULL, did TEXT NOT NULL, license TEXT NOT NULL, payload_json TEXT NOT NULL,
      source_batch TEXT, status TEXT NOT NULL DEFAULT 'available' CHECK(status IN ('available','assigned')),
      assigned_mac TEXT, assigned_at TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(pid, did)
    );
    CREATE INDEX idx_codes_pid_status ON auth_codes(pid, status, id);
    CREATE INDEX idx_codes_pid_mac ON auth_codes(pid, assigned_mac);
    CREATE TABLE pid_metadata (pid TEXT PRIMARY KEY, remark TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE pid_distribution_controls (pid TEXT PRIMARY KEY, active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)), updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE production_counters (
      pid TEXT PRIMARY KEY,
      count INTEGER NOT NULL DEFAULT 0 CHECK(count >= 0),
      ${counterColumns ? "target_count INTEGER NOT NULL DEFAULT 1 CHECK(target_count > 0), note TEXT NOT NULL DEFAULT ''," : ''}
      active INTEGER NOT NULL DEFAULT 0 CHECK(active IN (0,1)),
      started_at TEXT, stopped_at TEXT, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX idx_production_counters_active ON production_counters(active, pid COLLATE NOCASE);
    CREATE TABLE audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      action TEXT NOT NULL, entity_type TEXT NOT NULL, entity_id INTEGER,
      pid TEXT, mac TEXT, did TEXT, client_ip TEXT,
      message TEXT NOT NULL, snapshot_json TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX idx_audit_created ON audit_logs(created_at DESC, id DESC);
  `)
  if (schemaMeta !== null) {
    db.exec(`CREATE TABLE schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL); INSERT INTO schema_meta(key, value) VALUES ('schema_version', '${schemaMeta}');`)
  }
  return db
}

export interface LegacySeed {
  /** auth code id -> source batch used for the imported audit rows. */
  codes: { id: number; pid: string; did: string; license: string; sourceBatch: string | null; status?: 'available' | 'assigned'; assignedMac?: string | null; assignedAt?: string | null }[]
  imported: { id: number; entityId: number | null; pid: string; did: string; message?: string; createdAt: string }[]
  otherAudit?: { id: number; action: string; entityType?: string; entityId?: number | null; pid?: string | null; mac?: string | null; did?: string | null; message: string; snapshot?: unknown; createdAt: string }[]
  counter?: { pid: string; count: number; targetCount: number; note: string }
}

/** Seeds deterministic old data without touching any new table. */
export function seedLegacyDatabase(db: DatabaseSync, seed: LegacySeed) {
  const insertCode = db.prepare(`INSERT INTO auth_codes(id,pid,did,license,payload_json,source_batch,status,assigned_mac,assigned_at,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
  for (const code of seed.codes) {
    insertCode.run(code.id, code.pid, code.did, code.license, JSON.stringify({ did: code.did, license: code.license }),
      code.sourceBatch, code.status ?? 'available', code.assignedMac ?? null, code.assignedAt ?? null, '2026-09-01 09:00:00', code.assignedAt ?? '2026-09-01 09:00:00')
  }
  const insertAudit = db.prepare(`INSERT INTO audit_logs(id,action,entity_type,entity_id,pid,mac,did,client_ip,message,snapshot_json,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
  for (const row of seed.imported) {
    insertAudit.run(row.id, 'imported', 'auth_code', row.entityId, row.pid, null, row.did, null, row.message ?? 'Excel 导入授权码', null, row.createdAt)
  }
  for (const row of seed.otherAudit ?? []) {
    insertAudit.run(row.id, row.action, row.entityType ?? 'auth_code', row.entityId ?? null, row.pid ?? null, row.mac ?? null, row.did ?? null, null, row.message,
      row.snapshot === undefined ? null : JSON.stringify(row.snapshot), row.createdAt)
  }
  if (seed.counter) {
    db.prepare('INSERT INTO production_counters(pid,count,target_count,note,active,started_at,updated_at) VALUES(?,?,?,?,1,?,?)')
      .run(seed.counter.pid, seed.counter.count, seed.counter.targetCount, seed.counter.note, '2026-09-01 08:00:00', '2026-09-01 08:00:00')
  }
}

export function tableDigest(db: DatabaseSync, table: string): { count: number; sha256: string } {
  const rows = db.prepare(`SELECT * FROM "${table}" ORDER BY rowid`).all()
  return { count: rows.length, sha256: createHash('sha256').update(JSON.stringify(rows)).digest('hex') }
}

export function legacyTablesDigest(db: DatabaseSync) {
  const result: Record<string, { count: number; sha256: string }> = {}
  for (const table of ['auth_codes', 'audit_logs', 'pid_metadata', 'pid_distribution_controls', 'production_counters']) result[table] = tableDigest(db, table)
  return result
}

export function listTables(db: DatabaseSync): string[] {
  return (db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[]).map((row) => row.name)
}

export function workbook(rows: Record<string, unknown>[], sheetName = 'codes'): Buffer {
  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(rows), sheetName)
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer
}

export function multipartBody(fields: Record<string, string>, file?: { name: string; buffer: Buffer; field?: string }) {
  const boundary = `----authplatform${Date.now()}${Math.random().toString(16).slice(2)}`
  const chunks: Buffer[] = []
  for (const [key, value] of Object.entries(fields)) {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`))
  }
  if (file) {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${file.field ?? 'file'}"; filename="${file.name}"\r\nContent-Type: application/octet-stream\r\n\r\n`))
    chunks.push(file.buffer)
    chunks.push(Buffer.from('\r\n'))
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`))
  return { payload: Buffer.concat(chunks), headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } }
}

export function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

// Tests can point at a read-only legacy snapshot when the working copy does not ship data/.
// The default stays the repository data/ directory; without either, real-snapshot tests skip.
const DATA_DIR = resolve(process.env.AUTH_TEST_DATA_DIR ?? join(process.cwd(), 'data'))

/** Copies the real database (including WAL/SHM) into a temp dir. The source files are never opened. */
export function copyRealDatabase(destDir: string, options: { archive?: boolean } = {}) {
  mkdirSync(destDir, { recursive: true })
  for (const suffix of ['', '-wal', '-shm']) {
    const source = join(DATA_DIR, `auth-platform.db${suffix}`)
    if (existsSync(source)) copyFileSync(source, join(destDir, `auth-platform.db${suffix}`))
  }
  if (options.archive) {
    const archiveSource = join(DATA_DIR, 'audit-archives')
    const archiveDest = join(destDir, 'audit-archives')
    mkdirSync(archiveDest, { recursive: true })
    for (const file of ['audit-2026-08.db', 'audit-2026-08.db-wal', 'audit-2026-08.db-shm']) {
      const source = join(archiveSource, file)
      if (existsSync(source)) copyFileSync(source, join(archiveDest, file))
    }
  }
}

export function realDataAvailable(): boolean {
  return existsSync(join(DATA_DIR, 'auth-platform.db'))
}

export function fileSize(path: string): number {
  return statSync(path).size
}
