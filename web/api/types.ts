import type { ImportBatchRow, ImportBatchSummary } from '../../shared/contracts'
import type { DataUploadResult, DataUploadStatus, DeploymentMode } from '../../shared/data-link'
import type { PidRemarkSource } from '../../shared/device-remarks'

export type { DeploymentMode } from '../../shared/data-link'

export interface SessionPayload {
  username: string
  permissions?: string[]
  importEnvironmentEnabled?: boolean
  deploymentMode: DeploymentMode
  distributionEnabled: boolean
}

export interface LoginPayload {
  username: string
  importEnvironmentEnabled?: boolean
  deploymentMode: DeploymentMode
  distributionEnabled: boolean
}

export interface OverviewSummary {
  totalCodes: number
  pidCount: number
  availableCodes: number
  assignedCodes: number
  distributionRequests: number
}

export interface ProductionCounter {
  pid: string
  remark: string
  count: number
  targetCount: number
  note: string
  active: boolean
  startedAt: string | null
  stoppedAt: string | null
  updatedAt: string
}

export interface PidOption {
  pid: string
  remark: string
}

export interface PidItem {
  pid: string
  remark: string
  remarkSource: PidRemarkSource
  distributionActive: number
  totalCodes: number
  availableCodes: number
  assignedCodes: number
  lastDataAt: string
  remarkUpdatedAt: string | null
}

export interface ArchiveOption {
  file: string
  label: string
  count: number
  oldestAt: string | null
  newestAt: string | null
}

export interface LogQuery {
  page: number
  pageSize: number
  search: string
  actions: string[]
  archive: string
  sortDir: 'asc' | 'desc'
}

export interface AllocationQueryParams {
  page: number
  pageSize: number
  search: string
  pid: string
  sourceBatch: string
  sortBy: string
  sortDir: 'asc' | 'desc'
  ids?: number[]
}

export interface BatchRun {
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

export interface BatchRowsQuery {
  page: number
  pageSize: number
  outcome: string
  search: string
}

export interface ArchiveRowsQuery extends BatchRowsQuery {
  archive: string
  date: string
  message: string
}

export interface BatchRowPage {
  items: ImportBatchRow[]
  total: number
  page: number
  pageSize: number
}

export interface BatchSummary extends ImportBatchSummary {}

export interface AdbDevice {
  serial: string
  state: string
  model: string
  product: string
  transportId: string
  ready: boolean
}

export interface AdbDeviceState {
  installed: boolean
  devices: AdbDevice[]
  error: string
}

export interface AdbWriteInput {
  serial: string
  pid: string
  networkInterface: string
  targetPath: string
  template: string
}

export interface AdbWriteResult {
  serial: string
  networkInterface: string
  targetPath: string
  pid: string
  mac: string
  did: string
  license: string
  mode: string
  content: string
  output?: string
}

export interface TelnetSettings {
  host: string
  port: number
  username: string
  password: string
}

export interface TelnetWriteInput extends TelnetSettings {
  pid: string
  networkInterface: string
  targetPath: string
  template: string
}

/* -------------------------------------------------------------------------- */
/* Auth-data link (shared with the server; see shared/data-link.ts)           */
/* -------------------------------------------------------------------------- */

export type {
  DataUploadResult,
  DataUploadStatus,
  MirrorImportData,
  MirrorIncoming,
  MirrorPreviewData,
  MirrorSnapshotMeta,
  MirrorStatusData,
  SnapshotArchive,
  SnapshotSummary,
} from '../../shared/data-link'

export type {
  DeviceRemarksPullOutcome,
  DeviceRemarksPullResult,
  DeviceRemarksPullSettings,
  DeviceRemarksPullStatus,
  DeviceRemarksPullSyncData,
  PidRemarkImportResult,
  PidRemarkSource,
  PidRemarkUpdateResult,
} from '../../shared/device-remarks'

/** `POST /api/admin/data-upload/run` returns the fresh status next to the run result. */
export interface DataUploadRunResult {
  status: DataUploadStatus
  result: DataUploadResult
}
