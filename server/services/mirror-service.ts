/**
 * Local mirror import: preview a full auth_data download package and atomically replace the local
 * database contents + archive directory in the current process (no restart, no file swap for the
 * live database).
 *
 * Safety model:
 * - preview extracts the package into `<dataDir>/mirror-staging/<previewId>/` after validating
 *   manifest, hashes/sizes, SQLite quick_check, core tables, schema version, archive references and
 *   package path/size limits; old schemas are migrated only inside the staged copy;
 * - import backs up the current database (VACUUM INTO) and archive directory first, then replaces
 *   every table inside ONE SQLite transaction with foreign keys disabled (re-enabled afterwards),
 *   verifies row counts + `PRAGMA foreign_key_check`, swaps the archive directory and mirrors state
 *   within the same commit window; any failure rolls all of it back and keeps the backups;
 * - previous archive files are removed from the active directory (only current archives remain).
 */

import { randomUUID } from 'node:crypto'
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  type Dirent,
} from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  ARCHIVE_FILE_PATTERN,
  MAIN_DB_FILE_NAME,
  MANIFEST_FILE_NAME,
  MAX_PACKAGE_COMPRESSED_BYTES,
  MAX_PACKAGE_EXTRACTED_BYTES,
  SNAPSHOT_FORMAT,
  SNAPSHOT_FORMAT_VERSION,
  type MirrorImportData,
  type MirrorIncoming,
  type MirrorPreviewData,
  type MirrorSnapshotMeta,
  type MirrorStatusData,
  type SnapshotArchive,
  type SnapshotManifest,
  type SnapshotSummary,
} from '../../shared/data-link.js'
import { resolveDeploymentMode, type AppConfig } from '../config.js'
import { Database } from '../db/database.js'
import { LATEST_SCHEMA_VERSION } from '../db/migrations.js'
import { HttpError, badRequest, conflict, notFound } from '../domain/errors.js'
import {
  CORE_TABLES,
  archiveRowCount,
  listUserTables,
  nextMirrorImportStamp,
  quickCheckFile,
  quickCheckValue,
  quoteIdent,
  quoteSqlString,
  readSchemaVersion,
  readSchemaVersionFromFile,
  schemaTableMap,
  sha256File,
  summarizeDatabase,
  summarizeFile,
  tableExists,
  vacuumIntoFile,
  vacuumLiveToFile,
} from './snapshot-utils.js'
import { extractTarGz, readSmallJsonFile, saveUploadBody, type ExtractedTarFile } from './tar-gzip.js'

export const MIRROR_STATE_FILE_NAME = 'mirror-state.json'
export const MIRROR_STAGING_DIR_NAME = 'mirror-staging'
export const MIRROR_HISTORY_LIMIT = 30
export const DEFAULT_PREVIEW_TTL_MS = 30 * 60 * 1000
export const CLEAR_DATA_WARNING = '将清除本地全部数据'

const STAGING_META_FILE = 'meta.json'
const PREVIEW_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SHA256_PATTERN = /^[0-9a-f]{64}$/
const MAX_ARCHIVE_COUNT = 1000

export interface MirrorServiceHooks {
  /** Test seams inside the commit window; production never sets these. */
  afterReplace?: () => void | Promise<void>
  afterArchiveSwap?: () => void | Promise<void>
  beforeCommit?: () => void | Promise<void>
}

export interface MirrorServiceOptions {
  database: Database
  dataDir: string
  config: Pick<AppConfig, 'deploymentMode'>
  now?: () => Date
  previewTtlMs?: number
  limits?: { maxCompressedBytes?: number; maxDecompressedBytes?: number }
  hooks?: MirrorServiceHooks
  logger?: { error(...args: unknown[]): void }
}

interface MirrorState {
  current: MirrorSnapshotMeta | null
  history: MirrorSnapshotMeta[]
}

interface StagedArchiveMeta {
  file: string
  sha256: string
  bytes: number
  rows: number
}

interface PreviewMeta {
  version: 1
  previewId: string
  createdAt: string
  expiresAt: string
  incoming: MirrorIncoming
  warnings: string[]
  manifest: SnapshotManifest
  stagedMain: { sha256: string; bytes: number }
  stagedArchives: StagedArchiveMeta[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}

function normalizeSummary(value: unknown): SnapshotSummary | null {
  if (!isRecord(value)) return null
  const keys = ['totalCodes', 'availableCodes', 'assignedCodes', 'pidCount', 'auditCount', 'importBatchCount'] as const
  if (!keys.every((key) => positiveInteger(value[key]))) return null
  return {
    totalCodes: value.totalCodes as number,
    availableCodes: value.availableCodes as number,
    assignedCodes: value.assignedCodes as number,
    pidCount: value.pidCount as number,
    auditCount: value.auditCount as number,
    importBatchCount: value.importBatchCount as number,
  }
}

function normalizeMeta(value: unknown): MirrorSnapshotMeta | null {
  if (!isRecord(value)) return null
  const summary = normalizeSummary(value.summary)
  if (!summary) return null
  const strings = ['snapshotId', 'generatedAt', 'importedAt', 'appVersion', 'mainSha256'] as const
  if (!strings.every((key) => typeof value[key] === 'string' && (value[key] as string).length > 0)) return null
  if (!positiveInteger(value.schemaVersion) || !positiveInteger(value.mainBytes) || !positiveInteger(value.archiveCount)) return null
  return {
    snapshotId: value.snapshotId as string,
    generatedAt: value.generatedAt as string,
    importedAt: value.importedAt as string,
    appVersion: value.appVersion as string,
    schemaVersion: value.schemaVersion as number,
    mainSha256: value.mainSha256 as string,
    mainBytes: value.mainBytes as number,
    archiveCount: value.archiveCount as number,
    summary,
  }
}

function schemaMismatch(current: Map<string, string[]>, incoming: Map<string, string[]>): string | null {
  const missing = [...current.keys()].filter((table) => !incoming.has(table))
  const extra = [...incoming.keys()].filter((table) => !current.has(table))
  if (missing.length || extra.length) {
    return `表集合不一致（缺少：${missing.join('、') || '无'}；多出：${extra.join('、') || '无'}）`
  }
  for (const [table, columns] of current) {
    const other = incoming.get(table) ?? []
    const missingColumns = columns.filter((column) => !other.includes(column))
    const extraColumns = other.filter((column) => !columns.includes(column))
    if (missingColumns.length || extraColumns.length) {
      return `表 ${table} 的列不一致（缺少：${missingColumns.join('、') || '无'}；多出：${extraColumns.join('、') || '无'}）`
    }
  }
  return null
}

export class MirrorService {
  readonly mirrorMode: boolean
  readonly stagingRoot: string
  readonly statePath: string
  readonly archiveDir: string
  readonly backupDir: string
  private readonly database: Database
  private readonly dataDir: string
  private readonly now: () => Date
  private readonly ttlMs: number
  private readonly maxCompressed: number
  private readonly maxDecompressed: number
  private readonly hooks?: MirrorServiceHooks
  private readonly logger: { error(...args: unknown[]): void }
  private importInFlight = false

  constructor(options: MirrorServiceOptions) {
    this.database = options.database
    this.dataDir = options.dataDir
    this.mirrorMode = resolveDeploymentMode(options.config) === 'mirror'
    this.now = options.now ?? (() => new Date())
    this.ttlMs = Math.max(1, options.previewTtlMs ?? DEFAULT_PREVIEW_TTL_MS)
    this.maxCompressed = options.limits?.maxCompressedBytes ?? MAX_PACKAGE_COMPRESSED_BYTES
    this.maxDecompressed = options.limits?.maxDecompressedBytes ?? MAX_PACKAGE_EXTRACTED_BYTES
    this.hooks = options.hooks
    this.logger = options.logger ?? console
    this.stagingRoot = join(options.dataDir, MIRROR_STAGING_DIR_NAME)
    this.statePath = join(options.dataDir, MIRROR_STATE_FILE_NAME)
    this.archiveDir = join(options.dataDir, 'audit-archives')
    this.backupDir = join(options.dataDir, 'backups')
  }

  get busy(): boolean {
    return this.importInFlight
  }

  /** Status is callable in both modes; normal mode always reports an empty mirror state. */
  status(): MirrorStatusData {
    if (!this.mirrorMode) return { mirrorMode: false, current: null, history: [] }
    const state = this.readState()
    return { mirrorMode: true, current: state.current, history: state.history }
  }

  /** Removes expired staging directories (and stale staging work dirs). Safe to call at any time. */
  cleanupExpiredStaging(): void {
    if (!existsSync(this.stagingRoot)) return
    const nowMs = this.now().getTime()
    let entries: Dirent[]
    try { entries = readdirSync(this.stagingRoot, { withFileTypes: true }) as Dirent[] } catch { return }
    for (const entry of entries) {
      const full = join(this.stagingRoot, entry.name)
      try {
        if (entry.name.startsWith('.')) {
          // In-flight preview work dirs are short-lived; remove only clearly stale leftovers.
          const stat = statSync(full)
          if (nowMs - stat.mtimeMs > Math.max(this.ttlMs, 60 * 60 * 1000)) rmSync(full, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
          continue
        }
        if (!entry.isDirectory() || !PREVIEW_ID_PATTERN.test(entry.name)) continue
        const meta = this.tryReadStagingMeta(full)
        if (!meta || Date.parse(meta.expiresAt) <= nowMs) rmSync(full, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
      } catch { /* next cleanup pass retries */ }
    }
  }

  /**
   * Receives a `.tar.gz` upload stream, validates every element of the full download package, migrates
   * an old-schema main database inside the staging copy and returns the preview descriptor.
   */
  async previewFromStream(body: unknown): Promise<MirrorPreviewData> {
    this.assertMirrorMode()
    this.cleanupExpiredStaging()
    const existingState = this.readState()
    mkdirSync(this.stagingRoot, { recursive: true })
    const workDir = mkdtempSync(join(this.stagingRoot, '.preview-'))
    try {
      const packagePath = join(workDir, 'package.tar.gz')
      const saved = await saveUploadBody(body, packagePath, { maxBytes: this.maxCompressed })
      if (saved.bytes === 0) throw badRequest('上传的数据包为空')
      const extractedDir = join(workDir, 'extracted')
      const extraction = await extractTarGz({ filePath: packagePath }, extractedDir, {
        maxCompressedBytes: this.maxCompressed,
        maxDecompressedBytes: this.maxDecompressed,
        allowEntry: (name, type) => {
          if (type === 'directory') return name === 'archives'
          if (name === MANIFEST_FILE_NAME || name === MAIN_DB_FILE_NAME) return true
          return name.startsWith('archives/') && ARCHIVE_FILE_PATTERN.test(name.slice('archives/'.length))
        },
      })
      const filesByName = new Map(extraction.files.map((file) => [file.name, file]))
      const manifestFile = filesByName.get(MANIFEST_FILE_NAME)
      if (!manifestFile) throw badRequest('数据包缺少 manifest.json')
      const mainFile = filesByName.get(MAIN_DB_FILE_NAME)
      if (!mainFile) throw badRequest('数据包缺少 main.db')
      const manifest = this.validateManifest(readSmallJsonFile(manifestFile.path))
      if (manifest.schemaVersion > LATEST_SCHEMA_VERSION) {
        throw badRequest(`数据包 schema 版本 v${manifest.schemaVersion} 高于当前程序支持的最高版本 v${LATEST_SCHEMA_VERSION}，请升级 MacToAuthCode 后再导入`)
      }

      // main.db identity.
      if (mainFile.bytes !== manifest.mainDatabase.bytes) throw badRequest(`main.db 大小与清单不一致（清单 ${manifest.mainDatabase.bytes}，实际 ${mainFile.bytes}）`)
      if (mainFile.sha256 !== manifest.mainDatabase.sha256) throw badRequest('main.db 哈希与清单不一致')

      // Archive set: every listed archive exists with matching bytes/hash/rows, no unlisted archives.
      const extractedArchives = new Map<string, ExtractedTarFile>()
      for (const file of extraction.files) {
        if (!file.name.startsWith('archives/')) continue
        extractedArchives.set(file.name.slice('archives/'.length), file)
      }
      const listedArchives = new Map(manifest.archiveSet.map((archive) => [archive.file, archive]))
      for (const file of extractedArchives.keys()) {
        if (!listedArchives.has(file)) throw badRequest(`数据包包含清单外的归档条目：${file}`)
      }
      for (const archive of manifest.archiveSet) {
        const extracted = extractedArchives.get(archive.file)
        if (!extracted) throw badRequest(`数据包缺少清单引用的归档：${archive.file}`)
        if (extracted.bytes !== archive.bytes) throw badRequest(`归档 ${archive.file} 大小与清单不一致（清单 ${archive.bytes}，实际 ${extracted.bytes}）`)
        if (extracted.sha256 !== archive.sha256) throw badRequest(`归档 ${archive.file} 哈希与清单不一致`)
        const verdict = this.quickCheckOrThrow(extracted.path, `归档 ${archive.file}`)
        if (verdict !== 'ok') throw badRequest(`归档 ${archive.file} 完整性校验失败：${verdict || 'unknown'}`)
        let rows = 0
        try { rows = archiveRowCount(extracted.path) } catch { throw badRequest(`归档 ${archive.file} 缺少 audit_logs 表或无法读取`) }
        if (rows !== archive.rows) throw badRequest(`归档 ${archive.file} 行数与清单不一致（清单 ${archive.rows}，实际 ${rows}）`)
      }

      // Main database structure + schema version must match the manifest.
      let original: DatabaseSync | null = null
      let sourceSchemaVersion: number
      let sourceSummary: SnapshotSummary
      try {
        try { original = new DatabaseSync(mainFile.path, { readOnly: true }) }
        catch (error) { throw badRequest(`main.db 不是有效的 SQLite 数据库：${errorMessage(error)}`) }
        const verdict = quickCheckValue(original)
        if (verdict !== 'ok') throw badRequest(`main.db 完整性校验失败：${verdict || 'unknown'}`)
        const tables = new Set(listUserTables(original))
        const missing = CORE_TABLES.filter((table) => !tables.has(table))
        if (missing.length) throw badRequest(`main.db 缺少核心表：${missing.join('、')}`)
        const version = readSchemaVersion(original)
        if (version === null) throw badRequest('main.db 缺少 schema_meta.schema_version 或版本无效')
        if (version !== manifest.schemaVersion) throw badRequest(`主库 schema 版本（v${version}）与清单（v${manifest.schemaVersion}）不一致`)
        sourceSchemaVersion = version
        // Incoming summary describes the package as received (§4.2: old snapshots without import_batches → 0).
        sourceSummary = summarizeDatabase(original)
      } catch (error) {
        if (error instanceof HttpError) throw error
        throw badRequest(`main.db 校验失败：${errorMessage(error)}`)
      } finally {
        try { original?.close() } catch { /* ignore */ }
      }

      // Build the staging copy: migrate old schemas only on a copy, normalise main + archives to clean single files.
      const stageDir = join(workDir, 'stage')
      const stageMainPath = join(stageDir, MAIN_DB_FILE_NAME)
      const stageArchivesDir = join(stageDir, 'archives')
      mkdirSync(stageArchivesDir, { recursive: true })
      const warnings: string[] = [CLEAR_DATA_WARNING]
      try {
        if (sourceSchemaVersion < LATEST_SCHEMA_VERSION) {
          const migratedPath = join(workDir, 'migrated-main.db')
          copyFileSync(mainFile.path, migratedPath)
          const migrated = new Database(migratedPath, { dataDir: join(workDir, 'migration-data') })
          try { migrated.raw.exec('PRAGMA wal_checkpoint(TRUNCATE)') } catch { /* best effort before close */ }
          migrated.close()
          vacuumIntoFile(migratedPath, stageMainPath)
          warnings.push(`数据包 schema v${sourceSchemaVersion} 已升级到 v${LATEST_SCHEMA_VERSION}（仅升级暂存副本）`)
        } else {
          vacuumIntoFile(mainFile.path, stageMainPath)
        }
      } catch (error) {
        if (error instanceof HttpError) throw error
        throw badRequest(`主库版本校验或迁移失败：${errorMessage(error)}`)
      }
      if (quickCheckFile(stageMainPath) !== 'ok') throw new HttpError(500, '暂存主库完整性校验失败')
      const stagedVersion = readSchemaVersionFromFile(stageMainPath)
      if (stagedVersion !== LATEST_SCHEMA_VERSION) throw new HttpError(500, `暂存主库 schema 版本异常：v${stagedVersion ?? '?'}（期望 v${LATEST_SCHEMA_VERSION}）`)

      // The staged schema must match the local schema table/column sets exactly (import replaces data only).
      let stagedSchema: Map<string, string[]>
      try { stagedSchema = this.schemaTableMapOfFile(stageMainPath) } catch (error) { throw badRequest(`暂存主库结构读取失败：${errorMessage(error)}`) }
      const currentSchema = schemaTableMap(this.database.raw)
      const mismatch = schemaMismatch(currentSchema, stagedSchema)
      if (mismatch) throw badRequest(`数据包与当前数据库结构不一致，无法导入：${mismatch}`)

      // Normalise archives into clean single-file databases (no WAL/SHM) inside staging.
      const stagedArchives: StagedArchiveMeta[] = []
      for (const archive of manifest.archiveSet) {
        const extracted = extractedArchives.get(archive.file) as ExtractedTarFile
        const target = join(stageArchivesDir, archive.file)
        try { vacuumIntoFile(extracted.path, target) } catch (error) { throw badRequest(`归档 ${archive.file} 规范化失败：${errorMessage(error)}`) }
        if (quickCheckFile(target) !== 'ok') throw new HttpError(500, `归档 ${archive.file} 暂存副本完整性校验失败`)
        let rows = 0
        try { rows = archiveRowCount(target) } catch { throw new HttpError(500, `归档 ${archive.file} 暂存副本缺少 audit_logs 表`) }
        if (rows !== archive.rows) throw new HttpError(500, `归档 ${archive.file} 暂存副本行数不一致`)
        stagedArchives.push({ file: archive.file, sha256: sha256File(target), bytes: statSync(target).size, rows })
      }

      writeFileSync(join(stageDir, MANIFEST_FILE_NAME), JSON.stringify(manifest, null, 2), 'utf8')
      const incoming: MirrorIncoming = {
        snapshotId: manifest.snapshotId,
        generatedAt: manifest.generatedAt,
        appVersion: manifest.appVersion,
        schemaVersion: manifest.schemaVersion,
        mainSha256: manifest.mainDatabase.sha256,
        mainBytes: manifest.mainDatabase.bytes,
        archiveCount: manifest.archiveSet.length,
        archives: manifest.archiveSet.map((archive) => ({ ...archive })),
        summary: sourceSummary,
      }
      const previewId = randomUUID()
      const createdAt = this.now()
      const expiresAt = new Date(createdAt.getTime() + this.ttlMs).toISOString()
      const meta: PreviewMeta = {
        version: 1,
        previewId,
        createdAt: createdAt.toISOString(),
        expiresAt,
        incoming,
        warnings,
        manifest,
        stagedMain: { sha256: sha256File(stageMainPath), bytes: statSync(stageMainPath).size },
        stagedArchives,
      }
      writeFileSync(join(stageDir, STAGING_META_FILE), JSON.stringify(meta, null, 2), 'utf8')
      renameSync(stageDir, join(this.stagingRoot, previewId))
      return { previewId, expiresAt, incoming, current: existingState.current, warnings }
    } finally {
      try { rmSync(workDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }) } catch { /* best effort */ }
    }
  }

  /**
   * Confirms a preview: backs up current data, replaces table contents in one transaction, swaps the
   * archive directory and records mirror history. Any failure restores the previous state.
   */
  async importPreview(previewIdInput: unknown): Promise<MirrorImportData> {
    this.assertMirrorMode()
    if (typeof previewIdInput !== 'string' || !previewIdInput.trim()) throw badRequest('缺少 previewId')
    const previewId = previewIdInput.trim()
    if (!PREVIEW_ID_PATTERN.test(previewId)) throw notFound('导入预览不存在或已过期')
    if (this.importInFlight) throw conflict('导入正在进行中')
    this.importInFlight = true
    try {
      // Yield once so concurrent confirm requests observe the single-flight guard.
      await new Promise<void>((resolve) => setImmediate(resolve))
      this.cleanupExpiredStaging()
      const stageDir = join(this.stagingRoot, previewId)
      if (!existsSync(stageDir)) throw notFound('导入预览不存在或已过期')
      const meta = this.readStagingMeta(stageDir, previewId)
      if (!meta) {
        this.removeStaging(stageDir)
        throw notFound('导入预览不存在或已过期')
      }
      if (Date.parse(meta.expiresAt) <= this.now().getTime()) {
        this.removeStaging(stageDir)
        throw notFound('导入预览不存在或已过期')
      }
      const prepared = this.verifyStagedFiles(stageDir, meta)
      const previousState = this.readState()
      const currentSchema = schemaTableMap(this.database.raw)
      let stagedSchema: Map<string, string[]>
      try { stagedSchema = this.schemaTableMapOfFile(prepared.stageMain) } catch (error) { throw badRequest(`导入暂存主库结构无效：${errorMessage(error)}`) }
      const mismatch = schemaMismatch(currentSchema, stagedSchema)
      if (mismatch) throw badRequest(`数据包与当前数据库结构不一致，无法导入：${mismatch}`)
      const tables = [...currentSchema.keys()]

      // 1) Back up current database + archives before touching anything.
      let backupDb = ''
      let backupArchives = ''
      try {
        mkdirSync(this.backupDir, { recursive: true })
        const stamp = nextMirrorImportStamp(this.backupDir)
        backupDb = join(this.backupDir, `${stamp}.db`)
        backupArchives = join(this.backupDir, `${stamp}-archives`)
        vacuumLiveToFile(this.database.raw, backupDb)
        if (quickCheckFile(backupDb) !== 'ok') throw new Error('备份完整性校验失败')
        if (existsSync(this.archiveDir)) cpSync(this.archiveDir, backupArchives, { recursive: true })
        else mkdirSync(backupArchives, { recursive: true })
      } catch (error) {
        try { if (backupDb) rmSync(backupDb, { force: true }) } catch { /* ignore */ }
        try { if (backupArchives && existsSync(backupArchives)) rmSync(backupArchives, { recursive: true, force: true }) } catch { /* ignore */ }
        if (error instanceof HttpError) throw error
        throw new HttpError(500, `导入前备份失败，已中止导入：${errorMessage(error)}`)
      }

      // 2) Prepare archive swap dir, state file and staging checks inside one commit window.
      const workDir = mkdtempSync(join(this.dataDir, '.mirror-import-'))
      const nextArchives = join(workDir, 'next-archives')
      const oldArchivesTemp = join(workDir, 'previous-archives')
      const stateTemp = join(this.dataDir, `.mirror-state-${process.pid}-${randomUUID()}.tmp`)
      const db = this.database.raw
      const oldStateRaw = existsSync(this.statePath) ? readFileSync(this.statePath, 'utf8') : null
      let transactionOpen = false
      let fkDisabled = false
      let attached = false
      let archiveMoved = false
      let newArchivesActive = false
      let stateReplaced = false
      let keepWorkDir = false
      let result: MirrorImportData | null = null
      try {
        mkdirSync(nextArchives, { recursive: true })
        for (const archive of meta.stagedArchives) {
          const source = join(stageDir, 'archives', archive.file)
          const destination = join(nextArchives, archive.file)
          copyFileSync(source, destination)
          if (statSync(destination).size !== archive.bytes || sha256File(destination) !== archive.sha256) {
            throw new HttpError(500, `暂存归档 ${archive.file} 复制校验失败，请重新预览`)
          }
        }
        const expectedArchiveFiles = new Set(meta.stagedArchives.map((archive) => archive.file))
        const stageArchivesDir = join(stageDir, 'archives')
        for (const file of readdirSync(stageArchivesDir)) {
          if (!expectedArchiveFiles.has(file)) throw new HttpError(500, `暂存归档目录包含未登记文件：${file}`)
        }

        const summary = summarizeFile(prepared.stageMain)
        const importedAt = this.now().toISOString()
        const entry: MirrorSnapshotMeta = {
          snapshotId: meta.manifest.snapshotId,
          generatedAt: meta.manifest.generatedAt,
          importedAt,
          appVersion: meta.manifest.appVersion,
          schemaVersion: meta.manifest.schemaVersion,
          mainSha256: meta.manifest.mainDatabase.sha256,
          mainBytes: meta.manifest.mainDatabase.bytes,
          archiveCount: meta.manifest.archiveSet.length,
          summary,
        }
        const priorHistory = previousState.history.length
          ? previousState.history
          : previousState.current
            ? [previousState.current]
            : []
        const history = [entry, ...priorHistory].slice(0, MIRROR_HISTORY_LIMIT)
        writeFileSync(stateTemp, JSON.stringify({ current: entry, history }, null, 2), 'utf8')

        // 3) Replace all table data in a single transaction on the live connection.
        db.exec(`ATTACH DATABASE ${quoteSqlString(prepared.stageMain)} AS mirror_incoming`)
        attached = true
        db.exec('PRAGMA foreign_keys=OFF')
        fkDisabled = true
        db.exec('BEGIN IMMEDIATE')
        transactionOpen = true
        for (const table of tables) db.exec(`DELETE FROM main.${quoteIdent(table)}`)
        for (const table of tables) {
          const columns = currentSchema.get(table) ?? []
          const columnList = columns.map((column) => quoteIdent(column)).join(', ')
          db.exec(`INSERT INTO main.${quoteIdent(table)} (${columnList}) SELECT ${columnList} FROM mirror_incoming.${quoteIdent(table)}`)
        }
        if (tableExists(db, 'sqlite_sequence', 'main')) {
          db.exec('DELETE FROM main.sqlite_sequence')
          if (tableExists(db, 'sqlite_sequence', 'mirror_incoming')) {
            db.exec('INSERT INTO main.sqlite_sequence(name, seq) SELECT name, seq FROM mirror_incoming.sqlite_sequence')
          }
        }
        for (const table of tables) {
          const expected = this.countRows(db, 'mirror_incoming', table)
          const actual = this.countRows(db, 'main', table)
          if (expected !== actual) throw new HttpError(500, `导入后行数校验失败：${table}（期望 ${expected}，实际 ${actual}）`)
        }
        const violations = db.prepare('PRAGMA main.foreign_key_check').all() as Record<string, unknown>[]
        if (violations.length) throw new HttpError(500, `导入后外键校验失败（${violations.length} 条违规）`)
        await this.hooks?.afterReplace?.()

        // 4) Swap the active archive directory and mirror state inside the same commit window.
        if (existsSync(this.archiveDir)) {
          renameSync(this.archiveDir, oldArchivesTemp)
          archiveMoved = true
        }
        renameSync(nextArchives, this.archiveDir)
        newArchivesActive = true
        await this.hooks?.afterArchiveSwap?.()
        renameSync(stateTemp, this.statePath)
        stateReplaced = true
        await this.hooks?.beforeCommit?.()

        db.exec('COMMIT')
        transactionOpen = false

        // Success: old archives live only outside the active directory until this cleanup. Staging files are
        // removed after the finally block detaches the attached staged main.db (Windows keeps attached DB files locked).
        try { rmSync(workDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }) } catch { keepWorkDir = true }
        result = { current: entry, history }
      } catch (error) {
        if (transactionOpen) { try { db.exec('ROLLBACK') } catch { /* ignore rollback failure */ } transactionOpen = false }
        try {
          if (newArchivesActive && existsSync(this.archiveDir)) rmSync(this.archiveDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
          if (archiveMoved && existsSync(oldArchivesTemp) && !existsSync(this.archiveDir)) renameSync(oldArchivesTemp, this.archiveDir)
        } catch (restoreError) {
          keepWorkDir = true
          this.logger.error('[镜像导入] 恢复旧归档目录失败，旧归档保留在：', oldArchivesTemp, restoreError)
        }
        if (stateReplaced) {
          try {
            if (oldStateRaw === null) rmSync(this.statePath, { force: true })
            else writeFileSync(this.statePath, oldStateRaw, 'utf8')
          } catch (restoreError) {
            this.logger.error('[镜像导入] 恢复镜像状态文件失败：', restoreError)
          }
        }
        throw error
      } finally {
        try { if (existsSync(stateTemp)) rmSync(stateTemp, { force: true }) } catch { /* ignore */ }
        if (attached) { try { db.exec('DETACH DATABASE mirror_incoming') } catch { /* ignore */ } }
        if (fkDisabled) { try { db.exec('PRAGMA foreign_keys=ON') } catch { /* ignore */ } }
        if (!keepWorkDir) { try { if (existsSync(workDir)) rmSync(workDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }) } catch { /* best effort */ } }
      }
      if (!result) throw new HttpError(500, '镜像导入未完成')
      this.removeStaging(stageDir)
      return result
    } finally {
      this.importInFlight = false
    }
  }

  private assertMirrorMode(): void {
    if (!this.mirrorMode) throw badRequest('仅镜像模式支持数据导入')
  }

  private openReadOnly(path: string): DatabaseSync {
    return new DatabaseSync(path, { readOnly: true })
  }

  /** Reads the table/column map from a database file and always closes the handle. */
  private schemaTableMapOfFile(path: string): Map<string, string[]> {
    const db = this.openReadOnly(path)
    try { return schemaTableMap(db) } finally { db.close() }
  }

  private quickCheckOrThrow(path: string, label: string): string {
    try { return quickCheckFile(path) } catch (error) { throw badRequest(`${label} 不是有效的 SQLite 数据库：${errorMessage(error)}`) }
  }

  private countRows(db: DatabaseSync, schema: string, table: string): number {
    const row = db.prepare(`SELECT COUNT(*) count FROM ${schema}.${quoteIdent(table)}`).get() as { count: number } | undefined
    return Number(row?.count ?? 0)
  }

  private validateManifest(raw: unknown): SnapshotManifest {
    if (!isRecord(raw)) throw badRequest('清单校验失败：manifest 必须是 JSON 对象')
    if (raw.format !== SNAPSHOT_FORMAT) throw badRequest(`清单校验失败：format 必须为 ${SNAPSHOT_FORMAT}`)
    if (raw.formatVersion !== SNAPSHOT_FORMAT_VERSION) throw badRequest(`清单校验失败：仅支持 formatVersion ${SNAPSHOT_FORMAT_VERSION}`)
    const snapshotId = typeof raw.snapshotId === 'string' ? raw.snapshotId.trim() : ''
    if (!snapshotId || snapshotId.length > 200) throw badRequest('清单校验失败：snapshotId 无效')
    if (typeof raw.generatedAt !== 'string' || !Number.isFinite(Date.parse(raw.generatedAt))) throw badRequest('清单校验失败：generatedAt 不是有效时间')
    const appVersion = typeof raw.appVersion === 'string' ? raw.appVersion.trim() : ''
    if (!appVersion || appVersion.length > 100) throw badRequest('清单校验失败：appVersion 无效')
    if (typeof raw.schemaVersion !== 'number' || !Number.isInteger(raw.schemaVersion) || raw.schemaVersion < 1) throw badRequest('清单校验失败：schemaVersion 必须是正整数')
    if (typeof raw.uploadIntervalMinutes !== 'number' || !Number.isInteger(raw.uploadIntervalMinutes) || raw.uploadIntervalMinutes < 1 || raw.uploadIntervalMinutes > 1440) throw badRequest('清单校验失败：uploadIntervalMinutes 必须是 1-1440 的整数')
    if (!isRecord(raw.mainDatabase)) throw badRequest('清单校验失败：mainDatabase 缺失')
    const main = raw.mainDatabase
    if (main.fileName !== MAIN_DB_FILE_NAME) throw badRequest(`清单校验失败：mainDatabase.fileName 必须为 ${MAIN_DB_FILE_NAME}`)
    if (typeof main.bytes !== 'number' || !Number.isInteger(main.bytes) || main.bytes < 0) throw badRequest('清单校验失败：mainDatabase.bytes 无效')
    if (typeof main.sha256 !== 'string' || !SHA256_PATTERN.test(main.sha256)) throw badRequest('清单校验失败：mainDatabase.sha256 必须是 64 位小写 hex')
    if (!Array.isArray(raw.archiveSet)) throw badRequest('清单校验失败：archiveSet 必须是数组')
    if (raw.archiveSet.length > MAX_ARCHIVE_COUNT) throw badRequest(`清单校验失败：归档数量超过上限（${MAX_ARCHIVE_COUNT}）`)
    const archiveSet: SnapshotArchive[] = []
    const seen = new Set<string>()
    for (const item of raw.archiveSet) {
      if (!isRecord(item)) throw badRequest('清单校验失败：archiveSet 项必须是对象')
      if (typeof item.file !== 'string' || !ARCHIVE_FILE_PATTERN.test(item.file)) throw badRequest(`清单校验失败：归档文件名不合法：${String(item.file)}`)
      if (seen.has(item.file)) throw badRequest(`清单校验失败：归档文件重复：${item.file}`)
      seen.add(item.file)
      if (typeof item.bytes !== 'number' || !Number.isInteger(item.bytes) || item.bytes < 0) throw badRequest(`清单校验失败：归档 ${item.file} 的 bytes 无效`)
      if (typeof item.sha256 !== 'string' || !SHA256_PATTERN.test(item.sha256)) throw badRequest(`清单校验失败：归档 ${item.file} 的 sha256 必须是 64 位小写 hex`)
      if (typeof item.rows !== 'number' || !Number.isInteger(item.rows) || item.rows < 0) throw badRequest(`清单校验失败：归档 ${item.file} 的 rows 无效`)
      archiveSet.push({ file: item.file, sha256: item.sha256, bytes: item.bytes, rows: item.rows })
    }
    return {
      format: SNAPSHOT_FORMAT,
      formatVersion: SNAPSHOT_FORMAT_VERSION,
      snapshotId,
      generatedAt: raw.generatedAt,
      appVersion,
      schemaVersion: raw.schemaVersion,
      uploadIntervalMinutes: raw.uploadIntervalMinutes,
      mainDatabase: { fileName: MAIN_DB_FILE_NAME, bytes: main.bytes, sha256: main.sha256 },
      archiveSet,
    }
  }

  private readState(): MirrorState {
    if (!existsSync(this.statePath)) return { current: null, history: [] }
    let parsed: unknown
    try { parsed = JSON.parse(readFileSync(this.statePath, 'utf8')) } catch (error) { throw new HttpError(500, `读取镜像状态失败：${errorMessage(error)}`) }
    if (!isRecord(parsed)) throw new HttpError(500, '镜像状态文件格式不正确')
    const currentRaw = parsed.current
    let current: MirrorSnapshotMeta | null = null
    if (currentRaw !== null && currentRaw !== undefined) {
      current = normalizeMeta(currentRaw)
      if (!current) throw new HttpError(500, '镜像状态文件格式不正确：current 无效')
    }
    const historyRaw = Array.isArray(parsed.history) ? parsed.history : []
    const history = historyRaw.map(normalizeMeta).filter((item): item is MirrorSnapshotMeta => item !== null)
    return { current, history }
  }

  private tryReadStagingMeta(stageDir: string): PreviewMeta | null {
    try {
      const metaPath = join(stageDir, STAGING_META_FILE)
      if (!existsSync(metaPath)) return null
      return this.parsePreviewMeta(JSON.parse(readFileSync(metaPath, 'utf8')))
    } catch {
      return null
    }
  }

  private readStagingMeta(stageDir: string, previewId: string): PreviewMeta | null {
    const meta = this.tryReadStagingMeta(stageDir)
    if (!meta || meta.previewId !== previewId) return null
    return meta
  }

  private parsePreviewMeta(raw: unknown): PreviewMeta | null {
    if (!isRecord(raw)) return null
    if (raw.version !== 1 || typeof raw.previewId !== 'string' || typeof raw.createdAt !== 'string' || typeof raw.expiresAt !== 'string') return null
    if (!Number.isFinite(Date.parse(raw.createdAt)) || !Number.isFinite(Date.parse(raw.expiresAt))) return null
    if (!Array.isArray(raw.warnings) || !raw.warnings.every((item) => typeof item === 'string')) return null
    if (!isRecord(raw.stagedMain) || typeof raw.stagedMain.sha256 !== 'string' || typeof raw.stagedMain.bytes !== 'number') return null
    if (!Array.isArray(raw.stagedArchives)) return null
    let manifest: SnapshotManifest
    try { manifest = this.validateManifest(raw.manifest) } catch { return null }
    const incomingRaw = raw.incoming
    if (!isRecord(incomingRaw)) return null
    const summary = normalizeSummary(incomingRaw.summary)
    if (!summary) return null
    const incomingArchives = Array.isArray(incomingRaw.archives) ? incomingRaw.archives : null
    if (!incomingArchives) return null
    const archives: SnapshotArchive[] = []
    for (const item of incomingArchives) {
      if (!isRecord(item) || typeof item.file !== 'string' || typeof item.sha256 !== 'string' || typeof item.bytes !== 'number' || typeof item.rows !== 'number') return null
      archives.push({ file: item.file, sha256: item.sha256, bytes: item.bytes, rows: item.rows })
    }
    if (incomingRaw.snapshotId !== manifest.snapshotId || incomingRaw.schemaVersion !== manifest.schemaVersion) return null
    if (incomingRaw.mainSha256 !== manifest.mainDatabase.sha256 || incomingRaw.mainBytes !== manifest.mainDatabase.bytes) return null
    if (incomingRaw.archiveCount !== manifest.archiveSet.length || archives.length !== manifest.archiveSet.length) return null
    const incomingSet = new Set(archives.map((archive) => `${archive.file}|${archive.sha256}|${archive.bytes}|${archive.rows}`))
    if (!manifest.archiveSet.every((archive) => incomingSet.has(`${archive.file}|${archive.sha256}|${archive.bytes}|${archive.rows}`))) return null
    const stagedArchives: StagedArchiveMeta[] = []
    for (const item of raw.stagedArchives) {
      if (!isRecord(item) || typeof item.file !== 'string' || !ARCHIVE_FILE_PATTERN.test(item.file) || typeof item.sha256 !== 'string' || typeof item.bytes !== 'number' || typeof item.rows !== 'number') return null
      stagedArchives.push({ file: item.file, sha256: item.sha256, bytes: item.bytes, rows: item.rows })
    }
    const manifestArchives = new Set(manifest.archiveSet.map((archive) => archive.file))
    if (stagedArchives.length !== manifest.archiveSet.length || !stagedArchives.every((archive) => manifestArchives.has(archive.file))) return null
    return {
      version: 1,
      previewId: raw.previewId,
      createdAt: raw.createdAt,
      expiresAt: raw.expiresAt,
      warnings: raw.warnings as string[],
      manifest,
      incoming: {
        snapshotId: manifest.snapshotId,
        generatedAt: manifest.generatedAt,
        appVersion: manifest.appVersion,
        schemaVersion: manifest.schemaVersion,
        mainSha256: manifest.mainDatabase.sha256,
        mainBytes: manifest.mainDatabase.bytes,
        archiveCount: manifest.archiveSet.length,
        archives,
        summary,
      },
      stagedMain: { sha256: raw.stagedMain.sha256, bytes: raw.stagedMain.bytes },
      stagedArchives,
    }
  }

  /** Verifies every staged file still matches the recorded hashes before any backup/replace work. */
  private verifyStagedFiles(stageDir: string, meta: PreviewMeta): { stageMain: string } {
    const stageMain = join(stageDir, MAIN_DB_FILE_NAME)
    if (!existsSync(stageMain)) throw badRequest('导入暂存文件不完整，请重新上传预览')
    if (statSync(stageMain).size !== meta.stagedMain.bytes || sha256File(stageMain) !== meta.stagedMain.sha256) {
      throw badRequest('导入暂存主库已损坏，请重新上传预览')
    }
    const stageArchivesDir = join(stageDir, 'archives')
    if (!existsSync(stageArchivesDir)) throw badRequest('导入暂存归档不完整，请重新上传预览')
    for (const archive of meta.stagedArchives) {
      const path = join(stageArchivesDir, archive.file)
      if (!existsSync(path)) throw badRequest(`导入暂存归档缺失：${archive.file}`)
      if (statSync(path).size !== archive.bytes || sha256File(path) !== archive.sha256) throw badRequest(`导入暂存归档已损坏：${archive.file}`)
      const manifestArchive = meta.manifest.archiveSet.find((item) => item.file === archive.file)
      if (!manifestArchive || manifestArchive.rows !== archive.rows) throw badRequest(`导入暂存归档与清单不一致：${archive.file}`)
      let rows = 0
      try { rows = archiveRowCount(path) } catch { throw badRequest(`导入暂存归档缺少 audit_logs 表：${archive.file}`) }
      if (rows !== archive.rows) throw badRequest(`导入暂存归档行数不一致：${archive.file}`)
    }
    return { stageMain }
  }

  private removeStaging(stageDir: string): void {
    try { rmSync(stageDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }) } catch (error) { this.logger.error('[镜像导入] 删除暂存目录失败：', error) }
  }
}
