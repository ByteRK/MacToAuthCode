import type {
  ImportBatchDetail, ImportBatchRow, ImportBatchRun, ImportBatchStatus, ImportBatchSummary,
  ImportBatchRowOutcome, PageResult,
} from '../../shared/contracts.js'
import { Database } from '../db/database.js'
import { backfillLegacyImportLogs, batchKeyForSource, batchStatusFor, batchSummaryMessage, type BackfillResult } from '../db/legacy-backfill.js'
import { badRequest, notFound } from '../domain/errors.js'
import { escapeLike } from '../domain/normalize.js'
import { utcTimestamp } from '../domain/time.js'
import { AuditService } from './audit-service.js'

type DbRow = Record<string, unknown>

export type BatchOutcomeFilter = 'all' | ImportBatchRowOutcome

export interface BatchListQuery {
  page: number
  pageSize: number
  search?: string
  status?: string
}

export interface BatchRowsQuery {
  page: number
  pageSize: number
  outcome?: string
  search?: string
}

export interface ImportRunInput {
  /** Optional explicit batch key; defaults to `batch:<sourceBatch.trim()>`. */
  batchKey?: string | null
  sourceBatch: string
  runKey?: string | null
  fileName?: string
  actor?: string
  clientIp?: string | null
  totalRows: number
  validCount: number
  insertedCount: number
  skippedCount: number
  duplicateCount: number
  errorCount: number
  durationMs: number
  metadata?: unknown
}

export interface ImportRowInput {
  rowNumber: number
  pid: string
  did: string
  license?: string | null
  outcome: ImportBatchRowOutcome
  reasonCode: string
  reason: string
  recordId?: number | null
  legacyAuditLogId?: number | null
  createdAt?: string
}

export interface CreatedImportRun {
  batch: ImportBatchSummary
  run: ImportBatchRun
  batchCreated: boolean
}

const BATCH_STATUSES: ImportBatchStatus[] = ['completed', 'partial', 'failed']
const ROW_OUTCOMES: ImportBatchRowOutcome[] = ['inserted', 'skipped', 'error']

export function resolveBatchKey(sourceBatch: string, batchKey?: string | null): string {
  const explicit = String(batchKey ?? '').trim()
  if (explicit) return explicit
  return batchKeyForSource(sourceBatch)
}

export function computeRunStatus(errorCount: number, insertedCount: number): ImportBatchStatus {
  return batchStatusFor(errorCount, insertedCount)
}

const decodeBatch = (row: DbRow): ImportBatchSummary => ({
  id: Number(row.id),
  batchKey: String(row.batch_key),
  sourceBatch: String(row.source_batch ?? ''),
  fileName: String(row.file_name ?? ''),
  status: String(row.status) as ImportBatchStatus,
  legacy: Boolean(Number(row.legacy ?? 0)),
  runCount: Number(row.run_count ?? 0),
  totalRows: Number(row.total_rows ?? 0),
  validCount: Number(row.valid_count ?? 0),
  insertedCount: Number(row.inserted_count ?? 0),
  skippedCount: Number(row.skipped_count ?? 0),
  duplicateCount: Number(row.duplicate_count ?? 0),
  errorCount: Number(row.error_count ?? 0),
  durationMs: Number(row.duration_ms ?? 0),
  firstImportedAt: row.first_imported_at ? String(row.first_imported_at) : null,
  lastImportedAt: row.last_imported_at ? String(row.last_imported_at) : null,
  createdAt: String(row.created_at),
  updatedAt: String(row.updated_at),
  actor: String(row.actor ?? ''),
  clientIp: row.client_ip ? String(row.client_ip) : null,
})

const decodeRun = (row: DbRow): ImportBatchRun => ({
  id: Number(row.id),
  batchId: Number(row.batch_id),
  runKey: row.run_key ? String(row.run_key) : null,
  fileName: String(row.file_name ?? ''),
  totalRows: Number(row.total_rows ?? 0),
  validCount: Number(row.valid_count ?? 0),
  insertedCount: Number(row.inserted_count ?? 0),
  skippedCount: Number(row.skipped_count ?? 0),
  errorCount: Number(row.error_count ?? 0),
  durationMs: Number(row.duration_ms ?? 0),
  auditLogId: row.audit_log_id === null || row.audit_log_id === undefined ? null : Number(row.audit_log_id),
  legacyAuditLogId: row.legacy_audit_log_id === null || row.legacy_audit_log_id === undefined ? null : Number(row.legacy_audit_log_id),
  actor: String(row.actor ?? ''),
  clientIp: row.client_ip ? String(row.client_ip) : null,
  createdAt: String(row.created_at),
})

const decodeRow = (row: DbRow): ImportBatchRow => ({
  id: Number(row.id),
  batchId: Number(row.batch_id),
  runId: row.run_id === null || row.run_id === undefined ? null : Number(row.run_id),
  rowNumber: Number(row.row_number ?? 0),
  pid: String(row.pid ?? ''),
  did: String(row.did ?? ''),
  outcome: String(row.outcome) as ImportBatchRowOutcome,
  reasonCode: String(row.reason_code ?? ''),
  reason: String(row.reason ?? ''),
  recordId: row.record_id === null || row.record_id === undefined ? null : Number(row.record_id),
  createdAt: String(row.created_at ?? ''),
  license: row.license === null || row.license === undefined ? null : String(row.license),
  legacyAuditLogId: row.legacy_audit_log_id === null || row.legacy_audit_log_id === undefined ? null : Number(row.legacy_audit_log_id),
})

/**
 * Owns the import ledger: batches aggregate every run for the same sourceBatch; runs preserve each
 * individual import invocation; rows keep per-license traceability (including duplicates and errors).
 * No method writes per-row audit events: each run produces exactly one summary audit row.
 */
export class ImportBatchService {
  constructor(readonly database: Database, private audit?: AuditService) {}

  resolveBatchKey(sourceBatch: string, batchKey?: string | null): string {
    return resolveBatchKey(sourceBatch, batchKey)
  }

  findByKey(batchKey: string): ImportBatchSummary | null {
    const row = this.database.raw.prepare('SELECT * FROM import_batches WHERE batch_key = ?').get(batchKey) as DbRow | undefined
    return row ? decodeBatch(row) : null
  }

  getById(id: number): ImportBatchSummary | null {
    const row = this.database.raw.prepare('SELECT * FROM import_batches WHERE id = ?').get(id) as DbRow | undefined
    return row ? decodeBatch(row) : null
  }

  getDetail(id: number): ImportBatchDetail | null {
    const batch = this.getById(id)
    if (!batch) return null
    const runs = (this.database.raw.prepare('SELECT * FROM import_batch_runs WHERE batch_id = ? ORDER BY id ASC').all(id) as DbRow[]).map(decodeRun)
    return { batch, runs }
  }

  list(query: BatchListQuery): PageResult<ImportBatchSummary> {
    const clauses: string[] = []
    const params: (string | number)[] = []
    const status = String(query.status ?? '').trim()
    if (status && status !== 'all') {
      if (!BATCH_STATUSES.includes(status as ImportBatchStatus)) throw badRequest(`status 参数无效：${status}`)
      clauses.push('b.status = ?')
      params.push(status)
    }
    const search = String(query.search ?? '').trim()
    if (search) {
      const key = `%${escapeLike(search)}%`
      clauses.push(`(b.source_batch LIKE ? ESCAPE '\\' OR b.file_name LIKE ? ESCAPE '\\' OR b.actor LIKE ? ESCAPE '\\' OR b.batch_key LIKE ? ESCAPE '\\'
        OR EXISTS (SELECT 1 FROM import_batch_rows r WHERE r.batch_id = b.id AND (r.pid LIKE ? ESCAPE '\\' OR r.did LIKE ? ESCAPE '\\')))`)
      params.push(key, key, key, key, key, key)
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
    const total = Number((this.database.raw.prepare(`SELECT COUNT(*) total FROM import_batches b ${where}`).get(...params) as { total: number }).total)
    const rows = this.database.raw.prepare(`SELECT b.* FROM import_batches b ${where}
      ORDER BY COALESCE(b.last_imported_at, b.created_at) DESC, b.id DESC LIMIT ? OFFSET ?`)
      .all(...params, query.pageSize, (query.page - 1) * query.pageSize) as DbRow[]
    return { items: rows.map(decodeBatch), total, page: query.page, pageSize: query.pageSize }
  }

  listRows(batchId: number, query: BatchRowsQuery): PageResult<ImportBatchRow> {
    const batch = this.getById(batchId)
    if (!batch) throw notFound(`导入批次不存在：${batchId}`)
    return this.queryRows(batchId, query)
  }

  /** Same as listRows but assumes the caller already verified the batch exists. */
  queryRows(batchId: number, query: BatchRowsQuery): PageResult<ImportBatchRow> {
    const clauses = ['batch_id = ?']
    const params: (string | number)[] = [batchId]
    const outcome = String(query.outcome ?? '').trim()
    if (outcome && outcome !== 'all') {
      if (!ROW_OUTCOMES.includes(outcome as ImportBatchRowOutcome)) throw badRequest(`outcome 参数无效：${outcome}`)
      clauses.push('outcome = ?')
      params.push(outcome)
    }
    const search = String(query.search ?? '').trim()
    if (search) {
      const key = `%${escapeLike(search)}%`
      clauses.push(`(pid LIKE ? ESCAPE '\\' OR did LIKE ? ESCAPE '\\' OR reason LIKE ? ESCAPE '\\')`)
      params.push(key, key, key)
    }
    const where = `WHERE ${clauses.join(' AND ')}`
    const total = Number((this.database.raw.prepare(`SELECT COUNT(*) total FROM import_batch_rows ${where}`).get(...params) as { total: number }).total)
    const rows = this.database.raw.prepare(`SELECT * FROM import_batch_rows ${where}
      ORDER BY CASE WHEN run_id IS NULL THEN 0 ELSE run_id END ASC, id ASC LIMIT ? OFFSET ?`)
      .all(...params, query.pageSize, (query.page - 1) * query.pageSize) as DbRow[]
    return { items: rows.map(decodeRow), total, page: query.page, pageSize: query.pageSize }
  }

  findRunByKey(runKey: string): { run: ImportBatchRun; batch: ImportBatchSummary } | null {
    const key = String(runKey ?? '').trim()
    if (!key) return null
    const row = this.database.raw.prepare('SELECT * FROM import_batch_runs WHERE run_key = ?').get(key) as DbRow | undefined
    if (!row) return null
    const run = decodeRun(row)
    const batch = this.getById(run.batchId)
    return batch ? { run, batch } : null
  }

  rowsForRun(runId: number): ImportBatchRow[] {
    return (this.database.raw.prepare('SELECT * FROM import_batch_rows WHERE run_id = ? ORDER BY row_number ASC, id ASC').all(runId) as DbRow[]).map(decodeRow)
  }

  /**
   * Creates the batch when the key is new, otherwise merges this run into the existing batch
   * (run_count+1, counters accumulate, first/last timestamps widen). Call inside a transaction.
   */
  createOrMergeRun(input: ImportRunInput): CreatedImportRun {
    const now = utcTimestamp()
    const sourceBatch = String(input.sourceBatch ?? '').trim()
    const batchKey = resolveBatchKey(sourceBatch, input.batchKey)
    const fileName = String(input.fileName ?? '').trim()
    const actor = String(input.actor ?? '').trim()
    const clientIp = input.clientIp ? String(input.clientIp).trim() || null : null
    const runKey = String(input.runKey ?? '').trim() || null
    const existing = this.findByKey(batchKey)
    let batchId: number

    if (!existing) {
      const status = batchStatusFor(input.errorCount, input.insertedCount)
      const inserted = this.database.raw.prepare(`INSERT INTO import_batches(
          batch_key, source_batch, file_name, status, legacy, run_count, total_rows, valid_count, inserted_count,
          skipped_count, duplicate_count, error_count, duration_ms, actor, client_ip, first_imported_at,
          last_imported_at, metadata_json, created_at, updated_at
        ) VALUES(?,?,?,?,0,1,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        batchKey, sourceBatch, fileName, status, input.totalRows, input.validCount, input.insertedCount,
        input.skippedCount, input.duplicateCount, input.errorCount, input.durationMs, actor, clientIp,
        now, now, input.metadata === undefined ? null : JSON.stringify(input.metadata), now, now,
      )
      batchId = Number(inserted.lastInsertRowid)
    } else {
      batchId = existing.id
      const firstImportedAt = existing.firstImportedAt && existing.firstImportedAt <= now ? existing.firstImportedAt : now
      const lastImportedAt = existing.lastImportedAt && existing.lastImportedAt >= now ? existing.lastImportedAt : now
      const fileNames = existing.fileName.split(', ').filter(Boolean)
      if (fileName && !fileNames.includes(fileName)) fileNames.push(fileName)
      const runCount = existing.runCount + 1
      const totalRows = existing.totalRows + input.totalRows
      const validCount = existing.validCount + input.validCount
      const insertedCount = existing.insertedCount + input.insertedCount
      const skippedCount = existing.skippedCount + input.skippedCount
      const duplicateCount = existing.duplicateCount + input.duplicateCount
      const errorCount = existing.errorCount + input.errorCount
      const durationMs = existing.durationMs + input.durationMs
      const status = batchStatusFor(errorCount, insertedCount)
      this.database.raw.prepare(`UPDATE import_batches SET source_batch = ?, file_name = ?, status = ?, run_count = ?,
          total_rows = ?, valid_count = ?, inserted_count = ?, skipped_count = ?, duplicate_count = ?, error_count = ?,
          duration_ms = ?, actor = ?, client_ip = ?, first_imported_at = ?, last_imported_at = ?,
          metadata_json = COALESCE(?, metadata_json), updated_at = ?
        WHERE id = ?`).run(
        sourceBatch || existing.sourceBatch, fileNames.join(', '), status, runCount, totalRows, validCount,
        insertedCount, skippedCount, duplicateCount, errorCount, durationMs, actor || existing.actor,
        clientIp ?? existing.clientIp, firstImportedAt, lastImportedAt,
        input.metadata === undefined ? null : JSON.stringify(input.metadata), now, batchId,
      )
    }

    const runInsert = this.database.raw.prepare(`INSERT INTO import_batch_runs(
        batch_id, run_key, file_name, total_rows, valid_count, inserted_count, skipped_count, duplicate_count,
        error_count, duration_ms, audit_log_id, legacy_audit_log_id, actor, client_ip, created_at
      ) VALUES(?,?,?,?,?,?,?,?,?,?,NULL,NULL,?,?,?)`).run(
      batchId, runKey, fileName, input.totalRows, input.validCount, input.insertedCount, input.skippedCount,
      input.duplicateCount, input.errorCount, input.durationMs, actor, clientIp, now,
    )
    const runId = Number(runInsert.lastInsertRowid)
    const batch = this.getById(batchId)!
    const run = decodeRun(this.database.raw.prepare('SELECT * FROM import_batch_runs WHERE id = ?').get(runId) as DbRow)
    return { batch, run, batchCreated: !existing }
  }

  insertRows(batchId: number, runId: number | null, rows: ImportRowInput[], createdAt = utcTimestamp()) {
    const insert = this.database.raw.prepare(`INSERT INTO import_batch_rows(
        batch_id, run_id, row_number, pid, did, license, outcome, reason_code, reason, record_id, legacy_audit_log_id, created_at
      ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`)
    for (const row of rows) {
      insert.run(
        batchId, runId, row.rowNumber, row.pid ?? '', row.did ?? '', row.license ?? null, row.outcome,
        row.reasonCode ?? '', row.reason ?? '', row.recordId ?? null, row.legacyAuditLogId ?? null, row.createdAt ?? createdAt,
      )
    }
  }

  updateRunAudit(runId: number, auditLogId: number) {
    this.database.raw.prepare('UPDATE import_batch_runs SET audit_log_id = ? WHERE id = ?').run(auditLogId, runId)
  }

  /**
   * Exactly one summary audit row per run. The message/snapshot describe that run; the cumulative
   * batch summary shown in the new logs page is computed from the batch row, not from audit_logs.
   */
  recordRunAudit(batch: ImportBatchSummary, run: ImportBatchRun): number | null {
    if (!this.audit) return null
    const status = computeRunStatus(run.errorCount, run.insertedCount)
    const snapshot = {
      batchId: batch.id,
      batchKey: batch.batchKey,
      runId: run.id,
      sourceBatch: batch.sourceBatch,
      fileName: run.fileName,
      totalRows: run.totalRows,
      inserted: run.insertedCount,
      skipped: run.skippedCount,
      errorCount: run.errorCount,
      durationMs: run.durationMs,
      status,
    }
    return this.audit.record({
      action: 'imported',
      entityType: 'import_batch',
      entityId: batch.id,
      pid: null,
      did: null,
      clientIp: run.clientIp,
      message: batchSummaryMessage(batch.sourceBatch, run.insertedCount, run.skippedCount, run.errorCount),
      snapshot,
    })
  }

  backfillLegacyLogs(): BackfillResult {
    return backfillLegacyImportLogs(this.database.raw)
  }
}
