import type { ImportEnvironment } from './import-environment.js'

export type CodeStatus = 'available' | 'assigned'
export type AuditAction = 'assigned' | 'reused' | 'exhausted' | 'distribution_stopped' | 'created' | 'updated' | 'deleted' | 'unbound' | 'imported' | 'migrated' | 'adb_write_succeeded' | 'adb_write_failed' | 'telnet_write_succeeded' | 'telnet_write_failed' | 'production_counter_started' | 'production_counter_stopped' | 'production_counter_reset' | 'production_counter_cancelled'

export interface AuthCodeRecord {
  id: number
  pid: string
  pidRemark?: string
  did: string
  license: string
  payload: Record<string, string>
  sourceBatch: string | null
  status: CodeStatus
  assignedMac: string | null
  assignedAt: string | null
  createdAt: string
  updatedAt: string
}

export interface PageResult<T> { items: T[]; total: number; page: number; pageSize: number }
export interface ApiResult<T = unknown> { success: boolean; message?: string; data?: T; errors?: string[] }

export interface SessionData { username: string; permissions: string[] }

export type ImportBatchStatus = 'completed' | 'partial' | 'failed'
export type ImportBatchRowOutcome = 'inserted' | 'skipped' | 'error'

export interface ImportDuplicate {
  row: number
  pid: string
  did: string
  duplicateWith: 'available' | 'assigned' | 'file'
  duplicateLabel: '未分配' | '已分配' | '导入文件内'
}

/** Aggregated import view. One row stands for a whole business batch, never for a single license row. */
export interface ImportBatchSummary {
  id: number
  batchKey: string
  sourceBatch: string
  fileName: string
  status: ImportBatchStatus
  legacy: boolean
  runCount: number
  totalRows: number
  validCount: number
  insertedCount: number
  skippedCount: number
  duplicateCount: number
  errorCount: number
  durationMs: number
  firstImportedAt: string | null
  lastImportedAt: string | null
  createdAt: string
  updatedAt: string
  actor: string
  clientIp: string | null
  /** Archive summary groups have no physical batch row in the live database. */
  archiveFile?: string | null
  archiveDate?: string | null
  archiveMessage?: string | null
}

export interface ImportBatchRun {
  id: number
  batchId: number
  runKey: string | null
  fileName: string
  totalRows: number
  validCount: number
  insertedCount: number
  skippedCount: number
  errorCount: number
  durationMs: number
  auditLogId: number | null
  legacyAuditLogId: number | null
  actor: string
  clientIp: string | null
  createdAt: string
}

export interface ImportBatchRow {
  id: number
  batchId: number
  runId: number | null
  rowNumber: number
  pid: string
  did: string
  outcome: ImportBatchRowOutcome
  reasonCode: string
  reason: string
  recordId: number | null
  createdAt: string
  license?: string | null
  legacyAuditLogId?: number | null
}

export interface ImportBatchDetail { batch: ImportBatchSummary; runs: ImportBatchRun[] }

export interface ImportPreview {
  totalRows: number
  validCount: number
  duplicateCount: number
  sourceBatch: string
  batchKey: string
  environment: ImportEnvironment
  existingBatch: ImportBatchSummary | null
  duplicates: ImportDuplicate[]
}

export interface ImportResult {
  ok: true
  totalRows: number
  inserted: number
  skipped: number
  sourceBatch: string
  duplicates: ImportDuplicate[]
  batchId: number
  batchKey: string
  runId: number
  runCount: number
  durationMs: number
  status: ImportBatchStatus
}

export type OperationRecordKind = 'audit' | 'import_batch'

/**
 * Page-facing operations ledger row. `imported` rows are always materialised from
 * `import_batches` so an import run or incremental append never floods the timeline.
 */
export interface OperationRecord {
  key: string
  numericId: number
  kind: OperationRecordKind
  action: string
  entityType: string
  entityId: number | null
  createdAt: string
  pid: string | null
  pidRemark: string
  mac: string | null
  did: string | null
  clientIp: string | null
  message: string
  sourceBatch: string | null
  snapshotJson: string | null
  batch?: ImportBatchSummary | null
}

export interface OperationRecordPage extends PageResult<OperationRecord> { refreshedAt: string }

export interface AllocationFacets {
  pids: { pid: string; remark: string }[]
  batches: { sourceBatch: string; count: number }[]
}

export interface AllocationQuery {
  page: number
  pageSize: number
  search?: string
  pid?: string
  sourceBatch?: string
  sortBy?: 'assignedAt' | 'createdAt' | 'pid' | 'did' | 'sourceBatch'
  sortDir?: 'asc' | 'desc'
  ids?: number[]
}
