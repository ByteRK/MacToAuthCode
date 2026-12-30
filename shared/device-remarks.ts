/**
 * Shared contracts for pulling "设备备注" (cloud product remarks) from Casdon Service.
 *
 * MacToAuthCode pulls the full list from `<url>/remarks` on a timer (and on demand), stores it in
 * `cloud_pid_remarks` and serves the effective remark (`cloud > local > empty`) through the
 * `effective_pid_remarks` view. The pull token lives only in config.json and is never persisted,
 * logged or returned by the status endpoint.
 */

/** Base path the configured pull URL must end with (a reverse-proxy sub-path prefix is allowed). */
export const DEVICE_REMARKS_PULL_PATH_SUFFIX = '/api/device/auth_code/device_remarks/v1'
export const DEFAULT_DEVICE_REMARKS_PULL_INTERVAL_MINUTES = 30
export const MIN_DEVICE_REMARKS_PULL_INTERVAL_MINUTES = 1
export const MAX_DEVICE_REMARKS_PULL_INTERVAL_MINUTES = 1440
/** Maximum number of remarks accepted from one pull response. */
export const MAX_DEVICE_REMARKS_ITEMS = 5000
/** Maximum response body size accepted from the pull endpoint (2 MiB). */
export const MAX_DEVICE_REMARKS_RESPONSE_BYTES = 2 * 1024 * 1024

export type PidRemarkSource = 'cloud' | 'local' | 'none'

/** Effective pull settings; `url`/`token` are null whenever pulling is disabled. */
export interface DeviceRemarksPullSettings {
  url: string | null
  token: string | null
  intervalMinutes: number
}

/** Admin status payload for `GET /api/admin/device-remarks/status` (never contains the token). */
export interface DeviceRemarksPullStatus {
  configured: boolean
  /** Only returned when `configured` is true. */
  url: string | null
  intervalMinutes: number
  running: boolean
  lastAttemptAt: string | null
  lastSuccessAt: string | null
  lastError: string | null
  nextScheduledAt: string | null
  version: string | null
  count: number
}

export interface DeviceRemarksPullResult {
  count: number
  version: string
}

/** Successful `POST /api/admin/device-remarks/sync` payload. */
export interface DeviceRemarksPullSyncData {
  status: DeviceRemarksPullStatus
  result: DeviceRemarksPullResult
}

export type DeviceRemarksPullOutcome =
  | { status: 'ok'; result: DeviceRemarksPullResult }
  | { status: 'busy' }
  | { status: 'disabled' }
  | { status: 'error'; message: string }

/** `PUT /api/admin/pids/:pid/remark` result: effective remark after saving the local fallback. */
export interface PidRemarkUpdateResult {
  pid: string
  /** Effective remark (`cloud > local > empty`). */
  remark: string
  /** Source of the effective remark. */
  remarkSource: PidRemarkSource
  /** The local fallback value that was just stored in `pid_metadata`. */
  localRemark: string
}

/** `POST /api/admin/pids/remarks/import` result; `cloudOverridden` only appears when cloud rows shadow imported PIDs. */
export interface PidRemarkImportResult {
  total: number
  created: number
  updated: number
  unchanged: number
  cloudOverridden?: number
}
