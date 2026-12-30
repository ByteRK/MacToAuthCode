/**
 * SQLite snapshot helpers shared by the uploader and the mirror importer.
 *
 * Every snapshot is produced with `VACUUM INTO`, which writes a consistent single-file database
 * including committed WAL pages. Live database files are never copied directly.
 */

import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { ARCHIVE_FILE_PATTERN, type SnapshotSummary } from '../../shared/data-link.js'

/** Tables every auth-platform database must contain (schema_meta carries the schema version). */
export const CORE_TABLES = ['auth_codes', 'pid_metadata', 'pid_distribution_controls', 'production_counters', 'audit_logs', 'schema_meta'] as const

export function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

export function quoteIdent(name: string): string {
  return `"${name.replaceAll('"', '""')}"`
}

export function quoteSqlString(value: string): string {
  return `'${value.replaceAll("'", "''")}'`
}

function schemaPrefix(schema: string): string {
  return schema === 'main' ? 'main.' : `${quoteIdent(schema)}.`
}

/** Creates a consistent snapshot of a live (already-open) connection, including committed WAL pages. */
export function vacuumLiveToFile(db: DatabaseSync, targetPath: string): void {
  db.exec(`VACUUM INTO ${quoteSqlString(targetPath)}`)
}

/** Creates a consistent single-file snapshot from a database file (opened read-only, WAL included). */
export function vacuumIntoFile(sourcePath: string, targetPath: string): void {
  const source = new DatabaseSync(sourcePath, { readOnly: true })
  try {
    source.exec('PRAGMA busy_timeout=30000')
    source.exec(`VACUUM INTO ${quoteSqlString(targetPath)}`)
  } finally {
    source.close()
  }
}

export function quickCheckValue(db: DatabaseSync): string {
  const row = db.prepare('PRAGMA quick_check').get() as Record<string, unknown> | undefined
  return row ? String(Object.values(row)[0]) : ''
}

export function quickCheckFile(path: string): string {
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    return quickCheckValue(db)
  } finally {
    db.close()
  }
}

export function listUserTables(db: DatabaseSync, schema = 'main'): string[] {
  const rows = db.prepare(`SELECT name FROM ${schemaPrefix(schema)}sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name`).all() as { name: string }[]
  return rows.map((row) => String(row.name))
}

export function tableExists(db: DatabaseSync, table: string, schema = 'main'): boolean {
  const row = db.prepare(`SELECT 1 present FROM ${schemaPrefix(schema)}sqlite_master WHERE type='table' AND name=?`).get(table) as { present: number } | undefined
  return Boolean(row)
}

export function tableColumns(db: DatabaseSync, table: string, schema = 'main'): string[] {
  const rows = db.prepare('SELECT name FROM pragma_table_info(?, ?) ORDER BY cid').all(table, schema) as { name: string }[]
  return rows.map((row) => String(row.name))
}

/** Map of user table name -> ordered column names. */
export function schemaTableMap(db: DatabaseSync, schema = 'main'): Map<string, string[]> {
  const map = new Map<string, string[]>()
  for (const table of listUserTables(db, schema)) map.set(table, tableColumns(db, table, schema))
  return map
}

export function readSchemaVersion(db: DatabaseSync, schema = 'main'): number | null {
  if (!tableExists(db, 'schema_meta', schema)) return null
  const row = db.prepare(`SELECT value FROM ${schemaPrefix(schema)}schema_meta WHERE key = 'schema_version'`).get() as { value: string } | undefined
  if (!row) return null
  const value = Number(String(row.value).trim())
  return Number.isInteger(value) && value >= 0 ? value : null
}

export function readSchemaVersionFromFile(path: string): number | null {
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    return readSchemaVersion(db)
  } finally {
    db.close()
  }
}

/** Snapshot summary as defined by the link contract (§4.2). */
export function summarizeDatabase(db: DatabaseSync, schema = 'main'): SnapshotSummary {
  const prefix = schemaPrefix(schema)
  const scalar = (sql: string): number => Number((db.prepare(sql).get() as { value?: number | null } | undefined)?.value ?? 0)
  const hasAudit = tableExists(db, 'audit_logs', schema)
  const hasBatches = tableExists(db, 'import_batches', schema)
  return {
    totalCodes: scalar(`SELECT COUNT(*) value FROM ${prefix}auth_codes`),
    availableCodes: scalar(`SELECT COALESCE(SUM(status = 'available'), 0) value FROM ${prefix}auth_codes`),
    assignedCodes: scalar(`SELECT COALESCE(SUM(status = 'assigned'), 0) value FROM ${prefix}auth_codes`),
    pidCount: scalar(`SELECT COUNT(DISTINCT pid) value FROM ${prefix}auth_codes`),
    auditCount: hasAudit ? scalar(`SELECT COUNT(*) value FROM ${prefix}audit_logs`) : 0,
    importBatchCount: hasBatches ? scalar(`SELECT COUNT(*) value FROM ${prefix}import_batches`) : 0,
  }
}

export function summarizeFile(path: string): SnapshotSummary {
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    return summarizeDatabase(db)
  } finally {
    db.close()
  }
}

/** Counts rows in an archive's audit_logs table; throws for a missing table. */
export function archiveRowCount(path: string): number {
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    const row = db.prepare('SELECT COUNT(*) count FROM audit_logs').get() as { count: number } | undefined
    return Number(row?.count ?? 0)
  } finally {
    db.close()
  }
}

export function auditRowsInDatabase(db: DatabaseSync): number {
  const row = db.prepare('SELECT COUNT(*) count FROM audit_logs').get() as { count: number } | undefined
  return Number(row?.count ?? 0)
}

/** Local archive files in the active archive directory, sorted by file name. */
export function listLocalArchives(directory: string): string[] {
  if (!existsSync(directory)) return []
  return readdirSync(directory)
    .filter((file) => ARCHIVE_FILE_PATTERN.test(file))
    .filter((file) => {
      try { return statSync(join(directory, file)).isFile() } catch { return false }
    })
    .sort((a, b) => a.localeCompare(b))
}

/** UTC stamp in the same shape used by backup/restore (`YYYYMMDD-HHmmss`). */
export function backupStamp(date = new Date()): string {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, '').replace('T', '-')
}

/** Picks a unique `pre-mirror-import-<stamp>` base so DB backup and archive backup share one stamp. */
export function nextMirrorImportStamp(backupDir: string): string {
  const base = `pre-mirror-import-${backupStamp()}`
  let candidate = base
  let suffix = 1
  while (existsSync(join(backupDir, `${candidate}.db`)) || existsSync(join(backupDir, `${candidate}-archives`))) candidate = `${base}-${suffix++}`
  return candidate
}
