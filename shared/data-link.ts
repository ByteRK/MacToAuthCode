/**
 * Shared contracts for the auth_data link between MacToAuthCode and Casdon Service.
 *
 * The snapshot package is a gzip-compressed ustar archive that carries `manifest.json` and a
 * consistent `main.db` snapshot; archives are uploaded separately as gzip-compressed SQLite files.
 * These declarations are types/constants only — both repositories implement their own package
 * validation independently.
 */

export const SNAPSHOT_FORMAT = 'macauth.snapshot' as const
export const SNAPSHOT_FORMAT_VERSION = 1 as const
export const MANIFEST_FILE_NAME = 'manifest.json' as const
export const MAIN_DB_FILE_NAME = 'main.db' as const
export const ARCHIVE_FILE_PATTERN = /^audit-\d{4}-\d{2}\.db$/
export const DEFAULT_UPLOAD_INTERVAL_MINUTES = 300
export const MIN_UPLOAD_INTERVAL_MINUTES = 1
export const MAX_UPLOAD_INTERVAL_MINUTES = 1440
/** Request/package compressed size ceiling (512 MiB) suggested by the link contract. */
export const MAX_PACKAGE_COMPRESSED_BYTES = 512 * 1024 * 1024
/** Decompressed tar size ceiling (1 GiB) suggested by the link contract. */
export const MAX_PACKAGE_EXTRACTED_BYTES = 1024 * 1024 * 1024

export type DeploymentMode = 'normal' | 'mirror'

/** Effective upload settings; `url`/`token` are null whenever uploading is disabled. */
export interface AuthDataUploadSettings {
  url: string | null
  token: string | null
  intervalMinutes: number
}

export interface SnapshotArchive {
  file: string
  sha256: string
  bytes: number
  rows: number
}

export interface SnapshotManifest {
  format: typeof SNAPSHOT_FORMAT
  formatVersion: typeof SNAPSHOT_FORMAT_VERSION
  snapshotId: string
  generatedAt: string
  appVersion: string
  schemaVersion: number
  uploadIntervalMinutes: number
  mainDatabase: { fileName: typeof MAIN_DB_FILE_NAME; bytes: number; sha256: string }
  archiveSet: SnapshotArchive[]
}

export interface SnapshotSummary {
  totalCodes: number
  availableCodes: number
  assignedCodes: number
  pidCount: number
  auditCount: number
  importBatchCount: number
}

export interface DataUploadStatus {
  available: boolean
  mirrorMode: boolean
  configured: boolean
  url: string | null
  intervalMinutes: number
  running: boolean
  lastAttemptAt: string | null
  lastSuccessAt: string | null
  lastError: string | null
  nextScheduledAt: string | null
  lastSnapshotId: string | null
  archiveCount: number
}

export interface DataUploadResult {
  snapshotId: string
  receivedAt: string | null
  archivesUploaded: number
}

export interface MirrorSnapshotMeta {
  snapshotId: string
  generatedAt: string
  importedAt: string
  appVersion: string
  schemaVersion: number
  mainSha256: string
  mainBytes: number
  archiveCount: number
  summary: SnapshotSummary
}

export interface MirrorIncoming {
  snapshotId: string
  generatedAt: string
  appVersion: string
  /** Schema version declared by the incoming manifest (the source version). */
  schemaVersion: number
  mainSha256: string
  mainBytes: number
  archiveCount: number
  archives: SnapshotArchive[]
  summary: SnapshotSummary
}

export interface MirrorPreviewData {
  previewId: string
  expiresAt: string
  incoming: MirrorIncoming
  current: MirrorSnapshotMeta | null
  warnings: string[]
}

export interface MirrorStatusData {
  mirrorMode: boolean
  current: MirrorSnapshotMeta | null
  history: MirrorSnapshotMeta[]
}

export interface MirrorImportData {
  current: MirrorSnapshotMeta
  history: MirrorSnapshotMeta[]
}
