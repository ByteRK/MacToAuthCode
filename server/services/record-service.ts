import type {
  AllocationFacets, AllocationQuery, AuthCodeRecord, ImportBatchRow, ImportBatchSummary, OperationRecord,
  OperationRecordPage, PageResult,
} from '../../shared/contracts.js'
import { Database } from '../db/database.js'
import { batchSummaryMessage, shortHash } from '../db/legacy-backfill.js'
import { badRequest } from '../domain/errors.js'
import { escapeLike } from '../domain/normalize.js'
import { utcTimestamp } from '../domain/time.js'
import { AuthCodeRepository } from '../repositories/auth-code-repository.js'
import { AuditArchiveService } from './audit-archive-service.js'
import { DatabaseSync } from 'node:sqlite'

type DbRow = Record<string, unknown>

export interface LogQuery {
  page: number
  pageSize: number
  search?: string
  actions?: string | string[]
  archive?: string
  sortDir?: string
}

export type LogFilterQuery = Omit<LogQuery, 'page' | 'pageSize'>

interface ParsedLogFilters {
  search: string
  all: boolean
  selected: string[]
  includesImported: boolean
  direction: 'ASC' | 'DESC'
}

export interface ArchiveImportRowsQuery {
  page: number
  pageSize: number
  search?: string
}

function parseActionFilter(raw: string | string[] | undefined): { all: boolean; selected: string[]; includesImported: boolean } {
  const chunks = Array.isArray(raw) ? raw : [raw ?? '']
  const selected = [...new Set(chunks.flatMap((item) => String(item).split(',')).map((item) => item.trim()).filter(Boolean))]
  if (!selected.length || selected.includes('all')) return { all: true, selected: [], includesImported: true }
  return { all: false, selected, includesImported: selected.includes('imported') }
}

function parseLogFilters(query: LogFilterQuery): ParsedLogFilters {
  const actions = parseActionFilter(query.actions)
  return {
    search: String(query.search ?? '').trim(),
    ...actions,
    direction: String(query.sortDir ?? '').toLowerCase() === 'asc' ? 'ASC' : 'DESC',
  }
}

function tableColumns(db: DatabaseSync, table: string): Set<string> {
  try { return new Set((db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((column) => column.name)) }
  catch { return new Set() }
}

/** Stable batch key for an archive-only historical summary group. */
export function archiveBatchKey(file: string, date: string, message: string): string {
  return `archive:${file.replace(/\.db$/i, '')}:${date}:${shortHash(message, 10)}`
}

const num = (value: unknown): number | null => value === null || value === undefined ? null : Number(value)

const LIVE_BATCH_COLUMNS = `b.id AS b_id, b.batch_key AS b_batch_key, b.source_batch AS b_source_batch, b.file_name AS b_file_name,
  b.status AS b_status, b.legacy AS b_legacy, b.run_count AS b_run_count, b.total_rows AS b_total_rows, b.valid_count AS b_valid_count,
  b.inserted_count AS b_inserted_count, b.skipped_count AS b_skipped_count, b.duplicate_count AS b_duplicate_count, b.error_count AS b_error_count,
  b.duration_ms AS b_duration_ms, b.first_imported_at AS b_first_imported_at, b.last_imported_at AS b_last_imported_at,
  b.created_at AS b_created_at, b.updated_at AS b_updated_at, b.actor AS b_actor, b.client_ip AS b_client_ip`

const LIVE_BATCH_NULLS = `NULL AS b_id, NULL AS b_batch_key, NULL AS b_source_batch, NULL AS b_file_name, NULL AS b_status, NULL AS b_legacy,
  NULL AS b_run_count, NULL AS b_total_rows, NULL AS b_valid_count, NULL AS b_inserted_count, NULL AS b_skipped_count,
  NULL AS b_duplicate_count, NULL AS b_error_count, NULL AS b_duration_ms, NULL AS b_first_imported_at, NULL AS b_last_imported_at,
  NULL AS b_created_at, NULL AS b_updated_at, NULL AS b_actor, NULL AS b_client_ip`

function mapLiveBatch(row: DbRow): ImportBatchSummary {
  return {
    id: Number(row.b_id),
    batchKey: String(row.b_batch_key ?? ''),
    sourceBatch: String(row.b_source_batch ?? ''),
    fileName: String(row.b_file_name ?? ''),
    status: String(row.b_status) as ImportBatchSummary['status'],
    legacy: Boolean(Number(row.b_legacy ?? 0)),
    runCount: Number(row.b_run_count ?? 0),
    totalRows: Number(row.b_total_rows ?? 0),
    validCount: Number(row.b_valid_count ?? 0),
    insertedCount: Number(row.b_inserted_count ?? 0),
    skippedCount: Number(row.b_skipped_count ?? 0),
    duplicateCount: Number(row.b_duplicate_count ?? 0),
    errorCount: Number(row.b_error_count ?? 0),
    durationMs: Number(row.b_duration_ms ?? 0),
    firstImportedAt: row.b_first_imported_at ? String(row.b_first_imported_at) : null,
    lastImportedAt: row.b_last_imported_at ? String(row.b_last_imported_at) : null,
    createdAt: String(row.b_created_at ?? ''),
    updatedAt: String(row.b_updated_at ?? ''),
    actor: String(row.b_actor ?? ''),
    clientIp: row.b_client_ip ? String(row.b_client_ip) : null,
  }
}

function mapLiveRow(row: DbRow): OperationRecord {
  if (String(row.kind) === 'import_batch') {
    const batch = mapLiveBatch(row)
    return {
      key: String(row.key),
      numericId: Number(row.numeric_id),
      kind: 'import_batch',
      action: 'imported',
      entityType: 'import_batch',
      entityId: batch.id,
      createdAt: String(row.created_at),
      pid: null,
      pidRemark: '',
      mac: null,
      did: null,
      clientIp: batch.clientIp,
      message: batchSummaryMessage(batch.sourceBatch, batch.insertedCount, batch.skippedCount, batch.errorCount),
      sourceBatch: batch.sourceBatch,
      snapshotJson: null,
      batch,
    }
  }
  return {
    key: String(row.key),
    numericId: Number(row.numeric_id),
    kind: 'audit',
    action: String(row.action),
    entityType: String(row.entity_type ?? ''),
    entityId: num(row.entity_id),
    createdAt: String(row.created_at ?? ''),
    pid: row.pid ? String(row.pid) : null,
    pidRemark: String(row.pid_remark ?? ''),
    mac: row.mac ? String(row.mac) : null,
    did: row.did ? String(row.did) : null,
    clientIp: row.client_ip ? String(row.client_ip) : null,
    message: String(row.message ?? ''),
    sourceBatch: row.source_batch ? String(row.source_batch) : null,
    snapshotJson: row.snapshot_json === null || row.snapshot_json === undefined ? null : String(row.snapshot_json),
    batch: null,
  }
}

/**
 * Page-facing record queries.
 *
 * Live logs use one SQL UNION ALL: non-imported audit rows + one summary row per import_batches row.
 * Raw `audit_logs` imported rows (old per-license rows and new per-run summaries) are never returned as
 * timeline rows. Archive logs are read-only and aggregate legacy imported rows by (date, message) in SQL.
 * Filtering, sorting and pagination all stay in SQLite; counts are computed from the same union.
 */
export class RecordService {
  constructor(private database: Database, private archives: AuditArchiveService, private repo: AuthCodeRepository) {}

  allocations(query: AllocationQuery & { page: number; pageSize: number }): PageResult<AuthCodeRecord> {
    return this.repo.listAllocationPage(query)
  }

  allocationFacets(): AllocationFacets {
    return this.repo.allocationFacets()
  }

  /** All matching assigned records (no pagination), used by the config-driven XLSX export. */
  allAllocations(query: AllocationQuery): AuthCodeRecord[] {
    return this.repo.listAllocationsForExport(query)
  }

  logs(query: LogQuery): OperationRecordPage {
    const archive = String(query.archive ?? '').trim()
    if (archive) return this.queryArchiveLogs(archive, parseLogFilters(query), query.page, query.pageSize)
    return this.queryLiveLogs(parseLogFilters(query), query.page, query.pageSize)
  }

  /** Every matching operation row (already aggregated), used by the config-driven XLSX export. */
  allLogs(query: LogFilterQuery): OperationRecord[] {
    const archive = String(query.archive ?? '').trim()
    if (archive) return this.queryArchiveLogs(archive, parseLogFilters(query), null, null).items
    return this.queryLiveLogs(parseLogFilters(query), null, null).items
  }

  private queryLiveLogs(filters: ParsedLogFilters, page: number | null, pageSize: number | null): OperationRecordPage {
    const { sql, params } = this.liveLogUnion(filters)
    const total = Number((this.database.raw.prepare(`SELECT COUNT(*) total FROM (${sql})`).get(...params) as { total: number }).total)
    let limitSql = ''
    const limitParams: (string | number)[] = []
    if (page !== null && pageSize !== null) {
      limitSql = ' LIMIT ? OFFSET ?'
      limitParams.push(pageSize, (page - 1) * pageSize)
    }
    const rows = this.database.raw.prepare(`SELECT * FROM (${sql}) ORDER BY created_at ${filters.direction}, sort_id ${filters.direction}, key ${filters.direction}${limitSql}`)
      .all(...params, ...limitParams) as DbRow[]
    return { items: rows.map(mapLiveRow), total, page: page ?? 1, pageSize: pageSize ?? total, refreshedAt: utcTimestamp() }
  }

  private liveLogUnion(filters: ParsedLogFilters): { sql: string; params: (string | number)[] } {
    const searchKey = filters.search ? `%${escapeLike(filters.search)}%` : null
    const branches: string[] = []
    const params: (string | number)[] = []

    // 1) All non-imported audit events (imported is materialised from import_batches only).
    const auditWhere: string[] = ["a.action <> 'imported'"]
    const auditParams: (string | number)[] = []
    if (!filters.all) {
      auditWhere.push(`a.action IN (${filters.selected.map(() => '?').join(',')})`)
      auditParams.push(...filters.selected)
    }
    if (searchKey) {
      auditWhere.push(`(a.pid LIKE ? ESCAPE '\\' OR a.mac LIKE ? ESCAPE '\\' OR a.did LIKE ? ESCAPE '\\' OR a.message LIKE ? ESCAPE '\\' OR COALESCE(m.remark,'') LIKE ? ESCAPE '\\')`)
      auditParams.push(searchKey, searchKey, searchKey, searchKey, searchKey)
    }
    branches.push(`SELECT 'audit:' || a.id AS key, 'audit' AS kind, a.id AS numeric_id, a.id AS sort_id, a.action AS action,
        a.entity_type AS entity_type, a.entity_id AS entity_id, a.created_at AS created_at, a.pid AS pid,
        COALESCE(m.remark,'') AS pid_remark, a.mac AS mac, a.did AS did, a.client_ip AS client_ip, a.message AS message,
        NULL AS source_batch, a.snapshot_json AS snapshot_json, ${LIVE_BATCH_NULLS}
      FROM audit_logs a LEFT JOIN effective_pid_remarks m ON m.pid = a.pid WHERE ${auditWhere.join(' AND ')}`)
    params.push(...auditParams)

    // 2) One cumulative summary per business batch. Included unless a non-'all' action filter omits 'imported'.
    if (filters.all || filters.includesImported) {
      const batchWhere: string[] = ['1=1']
      const batchParams: (string | number)[] = []
      if (searchKey) {
        batchWhere.push(`(b.source_batch LIKE ? ESCAPE '\\' OR b.file_name LIKE ? ESCAPE '\\' OR b.actor LIKE ? ESCAPE '\\'
          OR EXISTS (SELECT 1 FROM import_batch_rows r WHERE r.batch_id = b.id AND (r.pid LIKE ? ESCAPE '\\' OR r.did LIKE ? ESCAPE '\\')))`)
        batchParams.push(searchKey, searchKey, searchKey, searchKey, searchKey)
      }
      branches.push(`SELECT 'batch:' || b.id AS key, 'import_batch' AS kind, b.id AS numeric_id, b.id AS sort_id, 'imported' AS action,
          'import_batch' AS entity_type, b.id AS entity_id, COALESCE(b.last_imported_at, b.created_at) AS created_at,
          NULL AS pid, '' AS pid_remark, NULL AS mac, NULL AS did, b.client_ip AS client_ip, NULL AS message,
          b.source_batch AS source_batch, NULL AS snapshot_json, ${LIVE_BATCH_COLUMNS}
        FROM import_batches b WHERE ${batchWhere.join(' AND ')}`)
      params.push(...batchParams)
    }
    return { sql: branches.join(' UNION ALL '), params }
  }

  private openArchive(file: string): DatabaseSync {
    let path: string
    try { path = this.archives.archivePath(file) }
    catch (error) { throw badRequest((error as Error).message) }
    try { return new DatabaseSync(path, { readOnly: true }) }
    catch (error) { throw badRequest(`无法打开日志归档数据库：${file}（${(error as Error).message}）`) }
  }

  private queryArchiveLogs(file: string, filters: ParsedLogFilters, page: number | null, pageSize: number | null): OperationRecordPage {
    const archive = this.openArchive(file)
    try {
      const { sql, params } = this.archiveLogUnion(archive, file, filters)
      const total = Number((archive.prepare(`SELECT COUNT(*) total FROM (${sql})`).get(...params) as { total: number }).total)
      let limitSql = ''
      const limitParams: number[] = []
      if (page !== null && pageSize !== null) {
        limitSql = ' LIMIT ? OFFSET ?'
        limitParams.push(pageSize, (page - 1) * pageSize)
      }
      const rows = archive.prepare(`SELECT * FROM (${sql}) ORDER BY created_at ${filters.direction}, sort_id ${filters.direction}, key ${filters.direction}${limitSql}`)
        .all(...params, ...limitParams) as DbRow[]
      return { items: rows.map((row) => this.mapArchiveRow(row, file)), total, page: page ?? 1, pageSize: pageSize ?? total, refreshedAt: utcTimestamp() }
    } finally {
      archive.close()
    }
  }

  private archiveLogUnion(db: DatabaseSync, file: string, filters: ParsedLogFilters): { sql: string; params: (string | number)[] } {
    const columns = tableColumns(db, 'audit_logs')
    if (!columns.has('action') || !columns.has('created_at')) throw badRequest(`日志归档数据库结构无效：${file}`)
    const ex = (name: string, fallback: string) => columns.has(name) ? `a.${name}` : fallback
    const idExpr = ex('id', 'a.rowid')
    const sourceIdExpr = columns.has('source_id') ? 'a.source_id' : idExpr
    const entityTypeExpr = columns.has('entity_type') ? "COALESCE(a.entity_type,'auth_code')" : "'auth_code'"
    const pidExpr = ex('pid', "''"), macExpr = ex('mac', "''"), didExpr = ex('did', "''"), ipExpr = ex('client_ip', 'NULL')
    const remarkExpr = columns.has('pid_remark') ? "COALESCE(a.pid_remark,'')" : "''"
    const entityIdExpr = columns.has('entity_id') ? 'a.entity_id' : 'NULL'
    const snapshotExpr = columns.has('snapshot_json') ? 'a.snapshot_json' : 'NULL'
    const messageExpr = columns.has('message') ? 'a.message' : "''"
    // Old archived imported rows have entity_type='auth_code'; newer batch-summary rows are entity_type='import_batch'
    // and must stay ordinary audit rows.
    const legacyCond = `(a.action = 'imported' AND ${entityTypeExpr} = 'auth_code')`
    const searchKey = filters.search ? `%${escapeLike(filters.search)}%` : null
    const branches: string[] = []
    const params: (string | number)[] = []

    // 1) Normal archived audit rows (everything except legacy per-license imported rows).
    const normalWhere: string[] = [`NOT ${legacyCond}`]
    const normalParams: (string | number)[] = [file]
    if (!filters.all) {
      normalWhere.push(`a.action IN (${filters.selected.map(() => '?').join(',')})`)
      normalParams.push(...filters.selected)
    }
    if (searchKey) {
      normalWhere.push(`(${pidExpr} LIKE ? ESCAPE '\\' OR ${macExpr} LIKE ? ESCAPE '\\' OR ${didExpr} LIKE ? ESCAPE '\\' OR ${messageExpr} LIKE ? ESCAPE '\\' OR ${remarkExpr} LIKE ? ESCAPE '\\')`)
      normalParams.push(searchKey, searchKey, searchKey, searchKey, searchKey)
    }
    branches.push(`SELECT 'archive:' || ? || ':audit:' || ${idExpr} AS key, 'audit' AS kind, ${sourceIdExpr} AS numeric_id, ${sourceIdExpr} AS sort_id,
        a.action AS action, ${entityTypeExpr} AS entity_type, ${entityIdExpr} AS entity_id, a.created_at AS created_at,
        ${pidExpr} AS pid, ${remarkExpr} AS pid_remark, ${macExpr} AS mac, ${didExpr} AS did, ${ipExpr} AS client_ip, ${messageExpr} AS message,
        NULL AS source_batch, ${snapshotExpr} AS snapshot_json, NULL AS archive_date, NULL AS archive_message,
        NULL AS group_count, NULL AS group_min_at, NULL AS group_max_at
      FROM audit_logs a WHERE ${normalWhere.join(' AND ')}`)
    params.push(...normalParams)

    // 2) Legacy per-license imported rows aggregated by (date, original message): 2001 rows -> 2 summary rows.
    if (filters.all || filters.includesImported) {
      const aggParams: (string | number)[] = [file]
      let having = ''
      if (searchKey) {
        having = ` HAVING SUM(CASE WHEN (${pidExpr} LIKE ? ESCAPE '\\' OR ${didExpr} LIKE ? ESCAPE '\\' OR ${messageExpr} LIKE ? ESCAPE '\\' OR ${remarkExpr} LIKE ? ESCAPE '\\') THEN 1 ELSE 0 END) > 0`
        aggParams.push(searchKey, searchKey, searchKey, searchKey)
      }
      branches.push(`SELECT 'archive:' || ? || ':import:' || substr(a.created_at,1,10) || ':' || ${messageExpr} AS key, 'archive_batch' AS kind,
          0 AS numeric_id, MAX(${sourceIdExpr}) AS sort_id, 'imported' AS action, 'import_batch' AS entity_type, NULL AS entity_id,
          MAX(a.created_at) AS created_at, NULL AS pid, '' AS pid_remark, NULL AS mac, NULL AS did, NULL AS client_ip, NULL AS message,
          NULL AS source_batch, NULL AS snapshot_json, substr(a.created_at,1,10) AS archive_date, ${messageExpr} AS archive_message,
          COUNT(*) AS group_count, MIN(a.created_at) AS group_min_at, MAX(a.created_at) AS group_max_at
        FROM audit_logs a WHERE ${legacyCond}
        GROUP BY substr(a.created_at,1,10), ${messageExpr}${having}`)
      params.push(...aggParams)
    }
    return { sql: branches.join(' UNION ALL '), params }
  }

  private mapArchiveRow(row: DbRow, file: string): OperationRecord {
    if (String(row.kind) === 'archive_batch') {
      const date = String(row.archive_date), message = String(row.archive_message ?? '')
      const count = Number(row.group_count ?? 0), minAt = String(row.group_min_at ?? ''), maxAt = String(row.group_max_at ?? '')
      const batch: ImportBatchSummary = {
        id: 0, batchKey: archiveBatchKey(file, date, message), sourceBatch: message, fileName: file, status: 'completed',
        // A historical archive group is one migrated "run": real row volume lives in totalRows/insertedCount.
        legacy: true, runCount: 1, totalRows: count, validCount: count, insertedCount: count, skippedCount: 0,
        duplicateCount: 0, errorCount: 0, durationMs: 0, firstImportedAt: minAt, lastImportedAt: maxAt, createdAt: minAt,
        updatedAt: maxAt, actor: '', clientIp: null, archiveFile: file, archiveDate: date, archiveMessage: message,
      }
      const label = message || `${date} 历史归档导入`
      return {
        key: String(row.key), numericId: 0, kind: 'import_batch', action: 'imported', entityType: 'import_batch', entityId: null,
        createdAt: maxAt, pid: null, pidRemark: '', mac: null, did: null, clientIp: null,
        message: `导入「${label}」新增 ${count} · 跳过 0 · 失败 0（${date} 归档）`, sourceBatch: label, snapshotJson: null, batch,
      }
    }
    return {
      key: String(row.key), numericId: Number(row.numeric_id), kind: 'audit', action: String(row.action),
      entityType: String(row.entity_type ?? 'auth_code'), entityId: num(row.entity_id), createdAt: String(row.created_at ?? ''),
      pid: row.pid ? String(row.pid) : null, pidRemark: String(row.pid_remark ?? ''), mac: row.mac ? String(row.mac) : null,
      did: row.did ? String(row.did) : null, clientIp: row.client_ip ? String(row.client_ip) : null,
      message: String(row.message ?? ''), sourceBatch: null,
      snapshotJson: row.snapshot_json === null || row.snapshot_json === undefined ? null : String(row.snapshot_json), batch: null,
    }
  }

  /**
   * Lazily reads the individual old imported rows behind an archived summary group. The archive DB is
   * opened read-only; rowNumber is continuous across pages (offset + index + 1).
   */
  archiveImportRows(file: string, date: string, message: string, query: ArchiveImportRowsQuery): PageResult<ImportBatchRow> {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw badRequest('date 参数格式必须为 YYYY-MM-DD')
    if (!message) throw badRequest('缺少归档批次参数 message')
    const archive = this.openArchive(file)
    try {
      const columns = tableColumns(archive, 'audit_logs')
      if (!columns.has('action') || !columns.has('created_at')) throw badRequest(`日志归档数据库结构无效：${file}`)
      const ex = (name: string, fallback: string) => columns.has(name) ? `a.${name}` : fallback
      const idExpr = ex('id', 'a.rowid'), sourceIdExpr = columns.has('source_id') ? 'a.source_id' : idExpr
      const pidExpr = ex('pid', "''"), didExpr = ex('did', "''"), entityIdExpr = columns.has('entity_id') ? 'a.entity_id' : 'NULL'
      const entityCond = columns.has('entity_type') ? "COALESCE(a.entity_type,'auth_code') = 'auth_code'" : '1 = 1'
      const messageExpr = columns.has('message') ? 'a.message' : "''"
      const baseClauses = [`a.action = 'imported'`, entityCond, 'substr(a.created_at,1,10) = ?', `${messageExpr} = ?`]
      // Row numbers describe the original archived batch position, not the position inside a filtered
      // search result: searching for the 2000th imported row must still show row 2000.
      const baseParams: (string | number)[] = [date, message]
      const searchClauses: string[] = []
      const searchParams: (string | number)[] = []
      const search = String(query.search ?? '').trim()
      if (search) {
        const key = `%${escapeLike(search)}%`
        searchClauses.push(`(pid LIKE ? ESCAPE '\\' OR did LIKE ? ESCAPE '\\')`)
        searchParams.push(key, key)
      }
      const order = columns.has('source_id') ? 'a.source_id ASC, a.id ASC' : (columns.has('id') ? 'a.id ASC' : 'a.rowid ASC')
      const rankedSql = `WITH ranked AS (
          SELECT ${idExpr} AS archive_id, ${sourceIdExpr} AS source_id, ${pidExpr} AS pid, ${didExpr} AS did,
            ${entityIdExpr} AS entity_id, ${messageExpr} AS message, a.created_at AS created_at,
            ROW_NUMBER() OVER (ORDER BY ${order}) AS archive_row_number
          FROM audit_logs a WHERE ${baseClauses.join(' AND ')}
        )
        SELECT * FROM ranked${searchClauses.length ? ` WHERE ${searchClauses.join(' AND ')}` : ''}`
      const rankedParams = [...baseParams, ...searchParams]
      const total = Number((archive.prepare(`SELECT COUNT(*) total FROM (${rankedSql})`).get(...rankedParams) as { total: number }).total)
      const rows = archive.prepare(`${rankedSql} ORDER BY archive_row_number ASC LIMIT ? OFFSET ?`)
        .all(...rankedParams, query.pageSize, (query.page - 1) * query.pageSize) as DbRow[]
      const offset = (query.page - 1) * query.pageSize
      const items: ImportBatchRow[] = rows.map((row, index) => ({
        id: Number(row.archive_id),
        batchId: 0,
        runId: null,
        rowNumber: Number(row.archive_row_number ?? offset + index + 1),
        pid: String(row.pid ?? ''),
        did: String(row.did ?? ''),
        outcome: 'inserted',
        reasonCode: 'legacy_archive',
        reason: '历史归档导入记录',
        recordId: num(row.entity_id),
        createdAt: String(row.created_at ?? ''),
        license: null,
        legacyAuditLogId: num(row.source_id),
      }))
      return { items, total, page: query.page, pageSize: query.pageSize }
    } finally {
      archive.close()
    }
  }
}
