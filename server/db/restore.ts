import { appendFileSync, copyFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { LATEST_SCHEMA_VERSION } from './migrations.js'

/**
 * Reliable restore / downgrade flow.
 *
 * 1. Validate the backup (SQLite integrity + auth platform schema + supported version) BEFORE touching the target.
 * 2. Refuse when WAL/SHM files suggest the target is still open (use --force only after stopping the service).
 * 3. Snapshot the current target with VACUUM INTO (`backups/pre-restore-*.db`).
 * 4. Atomically replace the target, drop stale WAL/SHM files and verify the restored copy; on verification
 *    failure try to roll back from the safety snapshot.
 *
 * Backups produced before a migration keep their old schema version; the next application start migrates
 * them forward again, which makes restoring a pre-migration backup a supported downgrade path.
 */

export interface RestoreOptions {
  backupPath: string
  databasePath: string
  dataDir?: string
  force?: boolean
}

export interface RestoreResult {
  backupPath: string
  databasePath: string
  safetyBackup: string | null
  schemaVersion: number | null
  restoredAt: string
}

function stamp(date = new Date()): string {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, '').replace('T', '-')
}

function quickCheck(db: DatabaseSync): string {
  const row = db.prepare('PRAGMA quick_check').get() as Record<string, unknown> | undefined
  return row ? String(Object.values(row)[0]) : ''
}

function appendLog(dataDir: string, message: string) {
  try {
    mkdirSync(dataDir, { recursive: true })
    appendFileSync(join(dataDir, 'migration.log'), `[${new Date().toISOString()}] ${message}\n`, 'utf8')
  } catch (error) {
    console.error('写入迁移日志失败：', error)
  }
}

function inspectBackupFile(path: string): { schemaVersion: number | null; tableCount: number } {
  if (!existsSync(path) || !statSync(path).isFile()) throw new Error(`备份文件不存在：${path}`)
  if (statSync(path).size <= 0) throw new Error(`备份文件为空：${path}`)
  let db: DatabaseSync
  try {
    db = new DatabaseSync(path, { readOnly: true })
  } catch (error) {
    throw new Error(`备份文件不是有效的 SQLite 数据库：${(error as Error).message}`)
  }
  try {
    const verdict = quickCheck(db)
    if (verdict !== 'ok') throw new Error(`备份完整性校验失败：${verdict || 'unknown'}`)
    const tables = new Set((db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((row) => row.name))
    if (!tables.has('auth_codes')) throw new Error('备份文件不是授权码平台数据库（缺少 auth_codes 表）')
    let schemaVersion: number | null = null
    if (tables.has('schema_meta')) {
      const row = db.prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'").get() as { value: string } | undefined
      if (row) {
        const parsed = Number(String(row.value).trim())
        if (Number.isInteger(parsed) && parsed >= 0) schemaVersion = parsed
      }
    }
    if (schemaVersion !== null && schemaVersion > LATEST_SCHEMA_VERSION) {
      throw new Error(`备份数据库版本 v${schemaVersion} 高于当前程序支持的最高版本 v${LATEST_SCHEMA_VERSION}`)
    }
    return { schemaVersion, tableCount: tables.size }
  } finally {
    db.close()
  }
}

function verifySnapshotFile(path: string) {
  if (!existsSync(path) || statSync(path).size <= 0) throw new Error(`备份文件不可用：${path}`)
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    const verdict = quickCheck(db)
    if (verdict !== 'ok') throw new Error(`备份完整性校验失败：${verdict || 'unknown'}`)
  } finally {
    db.close()
  }
}

function nextBackupPath(dataDir: string, prefix: string): string {
  const backupDir = join(dataDir, 'backups')
  mkdirSync(backupDir, { recursive: true })
  const base = `${prefix}-${stamp()}`
  let target = join(backupDir, `${base}.db`)
  let suffix = 1
  while (existsSync(target)) target = join(backupDir, `${base}-${suffix++}.db`)
  return target
}

function replaceFile(source: string, target: string) {
  rmSync(`${target}-wal`, { force: true })
  rmSync(`${target}-shm`, { force: true })
  try {
    renameSync(source, target)
  } catch {
    // Windows cannot always rename over an existing file; the safety snapshot already exists.
    rmSync(target, { force: true })
    renameSync(source, target)
  }
}

export function restoreDatabaseBackup(options: RestoreOptions): RestoreResult {
  const databasePath = resolve(options.databasePath)
  const backupPath = resolve(options.backupPath)
  const dataDir = options.dataDir ? resolve(options.dataDir) : dirname(databasePath)

  // Validate the backup first: a bad backup must never touch the live database.
  const target = inspectBackupFile(backupPath)
  const targetExists = existsSync(databasePath)
  // A read-only inspection (e.g. `status`) may leave an empty -wal plus -shm behind, which is harmless.
  // A non-empty WAL means there is uncheckpointed data and possibly a live service: refuse unless forced.
  // (Even with an empty WAL, operators must stop the service first; SQLite cannot reliably detect an idle
  // open handle across platforms.)
  const walSize = existsSync(`${databasePath}-wal`) ? statSync(`${databasePath}-wal`).size : 0
  if (targetExists && walSize > 0 && !options.force) {
    throw new Error(`目标数据库可能仍在使用（检测到未合并的 WAL 文件，${walSize} 字节）：${databasePath}。请先停止服务后重试；如确认服务已停止，可追加 --force。`)
  }

  // Safety snapshot of the current target before replacing it.
  let safetyBackup: string | null = null
  if (targetExists) {
    safetyBackup = nextBackupPath(dataDir, 'pre-restore')
    try {
      const source = new DatabaseSync(databasePath)
      try {
        source.exec('PRAGMA busy_timeout=30000')
        source.exec(`VACUUM INTO '${safetyBackup.replaceAll("'", "''")}'`)
      } finally {
        source.close()
      }
      verifySnapshotFile(safetyBackup)
    } catch (error) {
      try { if (existsSync(safetyBackup)) rmSync(safetyBackup, { force: true }) } catch { /* ignore */ }
      throw new Error(`恢复前安全备份失败，未覆盖目标数据库：${(error as Error).message}`)
    }
  }

  const temporary = `${databasePath}.restore-${process.pid}-${Date.now()}.tmp`
  copyFileSync(backupPath, temporary)
  try {
    replaceFile(temporary, databasePath)
  } finally {
    if (existsSync(temporary)) rmSync(temporary, { force: true })
  }

  try {
    const restored = inspectBackupFile(databasePath)
    const restoredAt = new Date().toISOString()
    appendLog(dataDir, `INFO restore backup=${backupPath} target=${databasePath} schema=v${restored.schemaVersion ?? '?'} safety=${safetyBackup ?? '-'}`)
    return { backupPath, databasePath, safetyBackup, schemaVersion: restored.schemaVersion, restoredAt }
  } catch (error) {
    // Best effort automatic rollback from the safety snapshot.
    let rollbackNote = ''
    if (safetyBackup && existsSync(safetyBackup)) {
      try {
        const temp = `${databasePath}.rollback-${process.pid}-${Date.now()}.tmp`
        copyFileSync(safetyBackup, temp)
        replaceFile(temp, databasePath)
        rollbackNote = `；已从安全备份自动回滚：${safetyBackup}`
      } catch (rollbackError) {
        rollbackNote = `；自动回滚失败，请手工用安全备份 ${safetyBackup} 覆盖目标库（${(rollbackError as Error).message}）`
      }
    }
    appendLog(dataDir, `ERROR restore verification failed backup=${backupPath} target=${databasePath} error=${(error as Error).message}`)
    throw new Error(`恢复后校验失败：${(error as Error).message}${rollbackNote}`)
  }
}
