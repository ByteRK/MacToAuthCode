/**
 * Auth data uploader (normal mode only): pushes consistent archive snapshots and main database
 * snapshots to Casdon Service.
 *
 * Guarantees:
 * - archives are uploaded only when content changed (compared with the atomic state file), and a
 *   successful archive upload is remembered even when a later step fails;
 * - the main snapshot manifest always references the exact archive set produced in the same run;
 * - a 422 snapshot response (missing referenced archives) clears the uploaded-archive memory,
 *   re-uploads every archive and retries the snapshot once;
 * - manual and scheduled runs share one single-flight lock; timer failures are recorded, never thrown;
 * - the bearer token never enters status payloads, the state file or error/log messages.
 */

import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import {
  ARCHIVE_FILE_PATTERN,
  DEFAULT_UPLOAD_INTERVAL_MINUTES,
  MAIN_DB_FILE_NAME,
  MANIFEST_FILE_NAME,
  MAX_PACKAGE_COMPRESSED_BYTES,
  SNAPSHOT_FORMAT,
  SNAPSHOT_FORMAT_VERSION,
  type AuthDataUploadSettings,
  type DataUploadResult,
  type DataUploadStatus,
  type SnapshotArchive,
  type SnapshotManifest,
} from '../../shared/data-link.js'
import { parseAuthDataUpload, resolveDeploymentMode, type AppConfig } from '../config.js'
import type { Database } from '../db/database.js'
import { APP_VERSION } from '../version.js'
import {
  archiveRowCount,
  listLocalArchives,
  quickCheckFile,
  readSchemaVersionFromFile,
  sha256File,
  vacuumIntoFile,
  vacuumLiveToFile,
} from './snapshot-utils.js'
import { packTarGz } from './tar-gzip.js'

export const UPLOAD_STATE_FILE_NAME = 'auth-data-upload-state.json'
const TEMP_PREFIX = '.data-upload-'
const DEFAULT_INITIAL_DELAY_MS = 100
const DEFAULT_REQUEST_TIMEOUT_MS = 5 * 60 * 1000

interface StoredArchive {
  sha256: string
  bytes: number
  rows: number
}

interface UploadState {
  lastAttemptAt: string | null
  lastSuccessAt: string | null
  lastError: string | null
  lastSnapshotId: string | null
  archives: Record<string, StoredArchive>
}

export type DataUploadRunOutcome =
  | { status: 'ok'; result: DataUploadResult }
  | { status: 'busy' }
  | { status: 'disabled'; reason: 'mirror' | 'unconfigured' }
  | { status: 'error'; message: string }

export interface DataUploadLogger {
  error(...args: unknown[]): void
}

export interface DataUploadServiceOptions {
  database: Database
  dataDir: string
  config: Pick<AppConfig, 'deploymentMode' | 'authDataUpload'>
  /** Injectable fetch for tests; defaults to global fetch. */
  fetchImpl?: typeof fetch
  /** Injectable clock for tests; defaults to the real clock. */
  now?: () => Date
  /** Delay before the first scheduled run; defaults to 100 ms ("启动后先执行一次，可短延迟"). */
  initialDelayMs?: number
  /** Scheduled interval override for tests; defaults to intervalMinutes * 60_000. */
  intervalMs?: number
  /** Per-request timeout; 0 disables. */
  requestTimeoutMs?: number
  logger?: DataUploadLogger
}

type RequestResult =
  | { kind: 'response'; status: number; json: unknown; text: string }
  | { kind: 'network'; message: string }

type SnapshotResponse =
  | { kind: 'ok'; receivedAt: string | null }
  | { kind: 'missing-archives'; message: string }
  | { kind: 'error'; message: string }

function emptyState(): UploadState {
  return { lastAttemptAt: null, lastSuccessAt: null, lastError: null, lastSnapshotId: null, archives: {} }
}

function textOrNull(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export class DataUploadService {
  readonly mirrorMode: boolean
  readonly configured: boolean
  readonly available: boolean
  readonly intervalMinutes: number
  readonly statePath: string
  readonly archiveDir: string
  private readonly database: Database
  private readonly dataDir: string
  private readonly settings: AuthDataUploadSettings
  private readonly fetchImpl: typeof fetch
  private readonly now: () => Date
  private readonly initialDelayMs: number
  private readonly intervalMs: number
  private readonly timeoutMs: number
  private readonly logger: DataUploadLogger
  private state: UploadState
  private runningFlag = false
  private timer: ReturnType<typeof setTimeout> | null = null
  private nextScheduledAt: string | null = null
  private started = false
  private closed = false
  private stateWriteCounter = 0

  constructor(options: DataUploadServiceOptions) {
    this.database = options.database
    this.dataDir = options.dataDir
    this.mirrorMode = resolveDeploymentMode(options.config) === 'mirror'
    this.settings = parseAuthDataUpload(options.config.authDataUpload)
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init))
    this.now = options.now ?? (() => new Date())
    this.initialDelayMs = Math.max(0, options.initialDelayMs ?? DEFAULT_INITIAL_DELAY_MS)
    this.intervalMs = Math.max(1, options.intervalMs ?? this.settings.intervalMinutes * 60_000)
    this.timeoutMs = Math.max(0, options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS)
    this.logger = options.logger ?? console
    this.configured = !this.mirrorMode && Boolean(this.settings.url && this.settings.token)
    this.available = this.configured
    this.intervalMinutes = this.mirrorMode ? DEFAULT_UPLOAD_INTERVAL_MINUTES : this.settings.intervalMinutes
    this.statePath = join(options.dataDir, UPLOAD_STATE_FILE_NAME)
    this.archiveDir = join(options.dataDir, 'audit-archives')
    this.state = this.mirrorMode ? emptyState() : this.loadState()
  }

  get running(): boolean {
    return this.runningFlag
  }

  /** Schedules the first run and the periodic timer. No-op when disabled, mirror or already started. */
  start(): void {
    if (this.closed || this.mirrorMode || !this.configured || this.started) return
    this.started = true
    this.schedule(this.initialDelayMs)
  }

  /** Clears the scheduled timer (called from Fastify onClose). Safe to call repeatedly. */
  close(): void {
    this.closed = true
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.nextScheduledAt = null
  }

  status(): DataUploadStatus {
    const archiveCount = this.countLocalArchives()
    if (this.mirrorMode) {
      return {
        available: false,
        mirrorMode: true,
        configured: false,
        url: null,
        intervalMinutes: DEFAULT_UPLOAD_INTERVAL_MINUTES,
        running: this.runningFlag,
        lastAttemptAt: null,
        lastSuccessAt: null,
        lastError: null,
        nextScheduledAt: null,
        lastSnapshotId: null,
        archiveCount,
      }
    }
    return {
      available: this.available,
      mirrorMode: false,
      configured: this.configured,
      url: this.configured ? this.settings.url : null,
      intervalMinutes: this.settings.intervalMinutes,
      running: this.runningFlag,
      lastAttemptAt: this.state.lastAttemptAt,
      lastSuccessAt: this.state.lastSuccessAt,
      lastError: this.state.lastError,
      nextScheduledAt: this.nextScheduledAt,
      lastSnapshotId: this.state.lastSnapshotId,
      archiveCount,
    }
  }

  /** Single-flight entry point shared by the scheduler and the manual admin endpoint. */
  async runOnce(): Promise<DataUploadRunOutcome> {
    if (this.mirrorMode) return { status: 'disabled', reason: 'mirror' }
    if (!this.configured) return { status: 'disabled', reason: 'unconfigured' }
    if (this.runningFlag) return { status: 'busy' }
    this.runningFlag = true
    try {
      const result = await this.execute()
      return { status: 'ok', result }
    } catch (error) {
      return { status: 'error', message: this.sanitize(errorMessage(error)) }
    } finally {
      this.runningFlag = false
    }
  }

  private schedule(delayMs: number): void {
    if (this.closed || this.mirrorMode || !this.configured) return
    const due = new Date(this.now().getTime() + delayMs)
    this.nextScheduledAt = due.toISOString()
    this.timer = setTimeout(() => {
      this.timer = null
      this.nextScheduledAt = null
      void this.scheduledTick()
    }, delayMs)
    this.timer.unref?.()
  }

  private async scheduledTick(): Promise<void> {
    if (this.closed) return
    const outcome = await this.runOnce()
    if (this.closed) return
    if (outcome.status === 'error') this.logger.error(`[数据上报] 定时上报失败：${outcome.message}`)
    this.schedule(this.intervalMs)
  }

  private async execute(): Promise<DataUploadResult> {
    const settings = this.settings
    const baseUrl = settings.url
    const token = settings.token
    if (!baseUrl || !token) throw new Error('未配置数据上报')
    let workDir: string | null = null
    this.state.lastAttemptAt = this.now().toISOString()
    try {
      this.persistState()
      workDir = mkdtempSync(join(this.dataDir, TEMP_PREFIX))
      const runDir = workDir
      const archives = this.snapshotArchives(runDir)
      let uploaded = new Set<string>()
      const uploadArchive = async (archive: SnapshotArchive): Promise<void> => {
        const snapshotPath = join(runDir, 'archives', archive.file)
        const payload = gzipSync(readFileSync(snapshotPath), { level: 6 })
        if (payload.length > MAX_PACKAGE_COMPRESSED_BYTES) throw new Error(`归档 ${archive.file} 压缩后超过大小上限`)
        const result = await this.request(`${baseUrl}/archives`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/gzip',
            'X-Macauth-Archive-Name': archive.file,
            'X-Macauth-Archive-Sha256': archive.sha256,
          },
          body: payload,
        })
        if (result.kind === 'network') throw new Error(`归档 ${archive.file} 上传失败：${result.message}`)
        if (result.status < 200 || result.status >= 300) {
          const detail = this.responseMessage(result.json, result.text)
          const conflict = result.status === 409 ? '（冲突）' : ''
          throw new Error(`归档 ${archive.file} 上传失败（HTTP ${result.status}）${conflict}${detail ? `：${detail}` : ''}`)
        }
        const body = result.json as { success?: boolean; message?: string; data?: unknown } | undefined
        if (!body || body.success !== true) throw new Error(`归档 ${archive.file} 上传失败：${body?.message ?? '服务端返回了无效响应'}`)
        const data = body.data as Record<string, unknown> | undefined
        if (data && typeof data.sha256 === 'string' && data.sha256 !== archive.sha256) throw new Error(`归档 ${archive.file} 上传校验失败：服务端 sha256 与本地不一致`)
        this.state.archives[archive.file] = { sha256: archive.sha256, bytes: archive.bytes, rows: archive.rows }
        uploaded.add(archive.file)
        this.persistState()
      }

      // 1) Capture the archive snapshots, the main snapshot and the manifest inside ONE synchronous critical
      //    section (no awaits): the scheduled audit-archiving job cannot interleave, so the manifest always
      //    references the exact archive set produced with this main snapshot.
      const mainPath = join(runDir, MAIN_DB_FILE_NAME)
      vacuumLiveToFile(this.database.raw, mainPath)
      const mainBytes = statSync(mainPath).size
      const mainSha256 = sha256File(mainPath)
      const schemaVersion = readSchemaVersionFromFile(mainPath)
      if (schemaVersion === null) throw new Error('主库缺少 schema_meta.schema_version，无法生成快照')
      const snapshotId = randomUUID()
      const manifest: SnapshotManifest = {
        format: SNAPSHOT_FORMAT,
        formatVersion: SNAPSHOT_FORMAT_VERSION,
        snapshotId,
        generatedAt: this.now().toISOString(),
        appVersion: APP_VERSION,
        schemaVersion,
        uploadIntervalMinutes: settings.intervalMinutes,
        mainDatabase: { fileName: MAIN_DB_FILE_NAME, bytes: mainBytes, sha256: mainSha256 },
        archiveSet: archives.map((archive) => ({ file: archive.file, sha256: archive.sha256, bytes: archive.bytes, rows: archive.rows })),
      }
      const packageBuffer = packTarGz([
        { name: MANIFEST_FILE_NAME, data: Buffer.from(JSON.stringify(manifest, null, 2), 'utf8') },
        { name: MAIN_DB_FILE_NAME, data: readFileSync(mainPath) },
      ])

      // 2) Upload archives whose content changed or has no local upload record yet.
      for (const archive of archives) {
        const recorded = this.state.archives[archive.file]
        if (recorded && recorded.sha256 === archive.sha256 && recorded.bytes === archive.bytes && recorded.rows === archive.rows) continue
        await uploadArchive(archive)
      }
      const currentFiles = new Set(archives.map((archive) => archive.file))
      let pruned = false
      for (const file of Object.keys(this.state.archives)) {
        if (!currentFiles.has(file)) {
          delete this.state.archives[file]
          pruned = true
        }
      }
      if (pruned) this.persistState()

      // 3) Upload the snapshot package; a 422 means the server lost referenced archives.
      let response = await this.postSnapshot(baseUrl, token, packageBuffer, snapshotId)
      if (response.kind === 'missing-archives') {
        this.state.archives = {}
        this.persistState()
        uploaded = new Set<string>()
        for (const archive of archives) await uploadArchive(archive)
        response = await this.postSnapshot(baseUrl, token, packageBuffer, snapshotId)
      }
      if (response.kind === 'missing-archives') throw new Error(`快照上传失败：${response.message}`)
      if (response.kind === 'error') throw new Error(response.message)

      this.state.lastSuccessAt = this.now().toISOString()
      this.state.lastError = null
      this.state.lastSnapshotId = snapshotId
      this.persistState()
      return { snapshotId, receivedAt: response.receivedAt, archivesUploaded: uploaded.size }
    } catch (error) {
      const message = this.sanitize(errorMessage(error))
      this.state.lastError = message
      try { this.persistState() } catch { /* recording the failure must not crash the service */ }
      throw new Error(message)
    } finally {
      if (workDir) {
        try { rmSync(workDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }) } catch { /* best effort */ }
      }
    }
  }

  private snapshotArchives(workDir: string): SnapshotArchive[] {
    const archiveDir = this.archiveDir
    const files = listLocalArchives(archiveDir)
    const outDir = join(workDir, 'archives')
    mkdirSync(outDir, { recursive: true })
    const result: SnapshotArchive[] = []
    for (const file of files) {
      if (!ARCHIVE_FILE_PATTERN.test(file)) continue
      const source = join(archiveDir, file)
      const target = join(outDir, file)
      try {
        vacuumIntoFile(source, target)
      } catch (error) {
        throw new Error(`归档 ${file} 生成一致性快照失败：${errorMessage(error)}`)
      }
      if (quickCheckFile(target) !== 'ok') throw new Error(`归档 ${file} 快照完整性校验失败`)
      let rows = 0
      try { rows = archiveRowCount(target) } catch { throw new Error(`归档 ${file} 缺少 audit_logs 表或无法读取`) }
      result.push({ file, sha256: sha256File(target), bytes: statSync(target).size, rows })
    }
    return result
  }

  private async postSnapshot(baseUrl: string, token: string, body: Buffer, snapshotId: string): Promise<SnapshotResponse> {
    const result = await this.request(`${baseUrl}/snapshots`, {
      method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/gzip' },
          body: body as unknown as BodyInit,
        })
    if (result.kind === 'network') return { kind: 'error', message: `快照上传失败：${result.message}` }
    const detail = this.responseMessage(result.json, result.text)
    if (result.status === 422) return { kind: 'missing-archives', message: detail || '快照引用的归档尚未上传' }
    if (result.status === 409) return { kind: 'error', message: `快照上传冲突（HTTP 409）${detail ? `：${detail}` : ''}` }
    if (result.status < 200 || result.status >= 300) return { kind: 'error', message: `快照上传失败（HTTP ${result.status}）${detail ? `：${detail}` : ''}` }
    const payload = result.json as { success?: boolean; message?: string; data?: unknown } | undefined
    if (!payload || payload.success !== true) return { kind: 'error', message: `快照上传失败：${payload?.message ?? '服务端返回了无效响应'}` }
    const data = payload.data as Record<string, unknown> | undefined
    if (typeof data?.snapshotId === 'string' && data.snapshotId !== snapshotId) return { kind: 'error', message: '快照上传校验失败：服务端返回的 snapshotId 与本次上传不一致' }
    return { kind: 'ok', receivedAt: typeof data?.receivedAt === 'string' ? data.receivedAt : null }
  }

  private async request(url: string, init: RequestInit): Promise<RequestResult> {
    let response: Response
    try {
      response = await this.fetchImpl(url, { ...init, signal: this.timeoutMs > 0 ? AbortSignal.timeout(this.timeoutMs) : undefined })
    } catch (error) {
      return { kind: 'network', message: this.describeFetchError(error) }
    }
    let text = ''
    try { text = await response.text() } catch { text = '' }
    let json: unknown
    if (text) { try { json = JSON.parse(text) } catch { json = undefined } }
    return { kind: 'response', status: response.status, json, text }
  }

  private describeFetchError(error: unknown): string {
    const err = error as { name?: string; message?: string; cause?: { code?: string; message?: string } }
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError') return '请求超时'
    const base = err?.message ?? String(error)
    const code = err?.cause?.code
    return code && !base.includes(code) ? `${base}（${code}）` : base
  }

  private responseMessage(json: unknown, text: string): string {
    if (json && typeof json === 'object') {
      const body = json as { message?: unknown; errors?: unknown }
      const parts: string[] = []
      if (typeof body.message === 'string' && body.message) parts.push(body.message)
      if (Array.isArray(body.errors) && body.errors.length) parts.push(body.errors.map((item) => String(item)).join('; '))
      if (parts.length) return parts.join('：')
    }
    return text ? text.trim().slice(0, 200) : ''
  }

  /** Never expose the bearer token through error messages or logs. */
  private sanitize(message: string): string {
    let result = message
    const token = this.settings.token
    if (token) result = result.split(token).join('***')
    result = result.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer ***')
    return result.length > 800 ? `${result.slice(0, 800)}…` : result
  }

  private countLocalArchives(): number {
    return listLocalArchives(this.archiveDir).length
  }

  private loadState(): UploadState {
    try {
      const parsed = JSON.parse(readFileSync(this.statePath, 'utf8')) as Record<string, unknown>
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return emptyState()
      const archives: Record<string, StoredArchive> = {}
      const rawArchives = parsed.archives
      if (rawArchives && typeof rawArchives === 'object' && !Array.isArray(rawArchives)) {
        for (const [file, value] of Object.entries(rawArchives as Record<string, unknown>)) {
          if (!ARCHIVE_FILE_PATTERN.test(file) || !value || typeof value !== 'object') continue
          const item = value as Record<string, unknown>
          if (typeof item.sha256 !== 'string' || typeof item.bytes !== 'number' || typeof item.rows !== 'number') continue
          if (!Number.isFinite(item.bytes) || !Number.isFinite(item.rows)) continue
          archives[file] = { sha256: item.sha256, bytes: item.bytes, rows: item.rows }
        }
      }
      return {
        lastAttemptAt: textOrNull(parsed.lastAttemptAt),
        lastSuccessAt: textOrNull(parsed.lastSuccessAt),
        lastError: textOrNull(parsed.lastError),
        lastSnapshotId: textOrNull(parsed.lastSnapshotId),
        archives,
      }
    } catch {
      // A missing or corrupt state file only means archives are re-uploaded (idempotent on the server).
      return emptyState()
    }
  }

  /** Atomic state-file write; only whitelisted fields are persisted (never the token). */
  private persistState(): void {
    if (this.mirrorMode) return
    mkdirSync(this.dataDir, { recursive: true })
    const tempPath = `${this.statePath}.${process.pid}.${Date.now()}.${++this.stateWriteCounter}.tmp`
    const payload = JSON.stringify({
      lastAttemptAt: this.state.lastAttemptAt,
      lastSuccessAt: this.state.lastSuccessAt,
      lastError: this.state.lastError,
      lastSnapshotId: this.state.lastSnapshotId,
      archives: this.state.archives,
    }, null, 2)
    try {
      writeFileSync(tempPath, payload, 'utf8')
      renameSync(tempPath, this.statePath)
    } catch (error) {
      try { rmSync(tempPath, { force: true }) } catch { /* ignore cleanup */ }
      throw error
    }
  }
}
