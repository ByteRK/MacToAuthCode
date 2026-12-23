import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { runMigrations, type MigrationHooks, type MigrationOutcome } from './migrations.js'

export interface DatabaseOptions {
  /** Directory that holds backups/ and migration.log. Defaults to the database file's directory. */
  dataDir?: string
  /** Set to false only for tooling that must inspect a database without migrating it. */
  migrate?: boolean
  /** Test hook: throw right after the given migration version executed, inside its transaction. */
  migrationFailureAt?: number
  migrationHooks?: MigrationHooks
}

export class Database {
  readonly raw: DatabaseSync
  /** Outcome of this open's migration check (null when migrate:false). */
  readonly migration: MigrationOutcome | null
  constructor(path: string, options: DatabaseOptions = {}) {
    this.raw = new DatabaseSync(path)
    this.raw.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=30000;')
    this.migration = null
    if (options.migrate !== false) {
      try {
        const dataDir = options.dataDir ?? (path === ':memory:' ? undefined : dirname(path))
        this.migration = runMigrations(this.raw, { dataDir, failureAt: options.migrationFailureAt, hooks: options.migrationHooks })
      } catch (error) {
        // Never leave a half-open handle behind when the startup migration is rejected.
        try { this.raw.close() } catch { /* ignore */ }
        throw error
      }
    }
  }
  transaction<T>(work: () => T): T {
    this.raw.exec('BEGIN IMMEDIATE')
    try { const result = work(); this.raw.exec('COMMIT'); return result }
    catch (error) { this.raw.exec('ROLLBACK'); throw error }
  }
  close() { this.raw.close() }
}
