/**
 * Cloud product-remark puller (both normal and mirror modes): downloads the full device-remark list
 * from Casdon Service, keeps it in `cloud_pid_remarks`, and records sync state in
 * `cloud_pid_remarks_meta`.
 *
 * Guarantees:
 * - one single-flight lock shared by the startup/scheduled timer and the manual admin endpoint;
 * - every attempt writes `last_attempt_at` first; a failure only writes `last_error`/`updated_at`
 *   and keeps the previously pulled cloud remarks untouched;
 * - a successful pull (including an empty list) replaces the cloud table and meta in ONE transaction;
 * - malformed responses never write partial data; the bearer token never reaches the database, logs,
 *   status payloads or error messages (errors are sanitized and truncated).
 */

import {
  MAX_DEVICE_REMARKS_ITEMS,
  MAX_DEVICE_REMARKS_RESPONSE_BYTES,
  type DeviceRemarksPullOutcome,
  type DeviceRemarksPullResult,
  type DeviceRemarksPullSettings,
  type DeviceRemarksPullStatus,
} from '../../shared/device-remarks.js'
import { parseDeviceRemarksPull, type AppConfig } from '../config.js'
import type { Database } from '../db/database.js'
import { normalizePid } from '../domain/normalize.js'

const DEFAULT_INITIAL_DELAY_MS = 100
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000
const MAX_ERROR_LENGTH = 500

interface MetaState {
  version: string | null
  lastAttemptAt: string | null
  lastSuccessAt: string | null
  lastError: string | null
  count: number
}

interface FetchedRemark {
  pid: string
  remark: string
  updatedAt: string | null
}

export interface DeviceRemarksPullLogger {
  error(...args: unknown[]): void
}

export interface DeviceRemarksPullServiceOptions {
  database: Database
  config: Pick<AppConfig, 'deviceRemarksPull'>
  /** Injectable fetch for tests; defaults to global fetch. */
  fetchImpl?: typeof fetch
  /** Injectable clock for tests; defaults to the real clock. */
  now?: () => Date
  /** Delay before the first scheduled pull; defaults to 100 ms ("启动后先执行一次，可短延迟"). */
  initialDelayMs?: number
  /** Scheduled interval override for tests; defaults to intervalMinutes * 60_000. */
  intervalMs?: number
  /** Per-request timeout; 0 disables. */
  requestTimeoutMs?: number
  logger?: DeviceRemarksPullLogger
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function emptyMeta(): MetaState {
  return { version: null, lastAttemptAt: null, lastSuccessAt: null, lastError: null, count: 0 }
}

function textOrNull(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null
}

export class DeviceRemarksPullService {
  readonly configured: boolean
  readonly intervalMinutes: number
  private readonly database: Database
  private readonly settings: DeviceRemarksPullSettings
  private readonly fetchImpl: typeof fetch
  private readonly now: () => Date
  private readonly initialDelayMs: number
  private readonly intervalMs: number
  private readonly timeoutMs: number
  private readonly logger: DeviceRemarksPullLogger
  private runningFlag = false
  private timer: ReturnType<typeof setTimeout> | null = null
  private nextScheduledAt: string | null = null
  private started = false
  private closed = false

  constructor(options: DeviceRemarksPullServiceOptions) {
    this.database = options.database
    this.settings = parseDeviceRemarksPull(options.config.deviceRemarksPull)
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init))
    this.now = options.now ?? (() => new Date())
    this.initialDelayMs = Math.max(0, options.initialDelayMs ?? DEFAULT_INITIAL_DELAY_MS)
    this.intervalMs = Math.max(1, options.intervalMs ?? this.settings.intervalMinutes * 60_000)
    this.timeoutMs = Math.max(0, options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS)
    this.logger = options.logger ?? console
    this.configured = Boolean(this.settings.url && this.settings.token)
    this.intervalMinutes = this.settings.intervalMinutes
  }

  get running(): boolean {
    return this.runningFlag
  }

  /** Schedules the first pull and the periodic timer. No-op when disabled or already started. */
  start(): void {
    if (this.closed || !this.configured || this.started) return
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

  /** Live status: persisted meta comes from the database so mirror imports are reflected immediately. */
  status(): DeviceRemarksPullStatus {
    const meta = this.readMeta()
    return {
      configured: this.configured,
      url: this.configured ? this.settings.url : null,
      intervalMinutes: this.intervalMinutes,
      running: this.runningFlag,
      lastAttemptAt: meta.lastAttemptAt,
      lastSuccessAt: meta.lastSuccessAt,
      lastError: meta.lastError,
      nextScheduledAt: this.nextScheduledAt,
      version: meta.version,
      count: meta.count,
    }
  }

  /** Single-flight entry point shared by the timer and the manual admin endpoint. */
  async runOnce(): Promise<DeviceRemarksPullOutcome> {
    if (!this.configured) return { status: 'disabled' }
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
    if (this.closed || !this.configured) return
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
    if (outcome.status === 'error') this.logger.error(`[云端备注] 定时拉取失败：${outcome.message}`)
    this.schedule(this.intervalMs)
  }

  private async execute(): Promise<DeviceRemarksPullResult> {
    const { url, token } = this.settings
    if (!url || !token) throw new Error('未配置云端备注拉取')
    this.markAttempt(this.now().toISOString())
    try {
      const { version, items } = await this.fetchRemarks(url, token)
      const successAt = this.now().toISOString()
      this.database.transaction(() => {
        const raw = this.database.raw
        raw.prepare('DELETE FROM cloud_pid_remarks').run()
        const insert = raw.prepare('INSERT INTO cloud_pid_remarks(pid,remark,updated_at) VALUES(?,?,?)')
        for (const item of items) insert.run(item.pid, item.remark, item.updatedAt ?? successAt)
        raw.prepare('INSERT INTO cloud_pid_remarks_meta(id) VALUES(1) ON CONFLICT(id) DO NOTHING').run()
        raw.prepare(`UPDATE cloud_pid_remarks_meta
          SET version=?, last_success_at=?, last_error=NULL, item_count=?, updated_at=? WHERE id=1`).run(version, successAt, items.length, successAt)
      })
      return { count: items.length, version }
    } catch (error) {
      const message = this.sanitize(errorMessage(error))
      try {
        this.markFailure(message)
      } catch (recordError) {
        // Recording the failure must never hide the original pull error.
        this.logger.error('[云端备注] 记录拉取失败状态时出错：', this.sanitize(errorMessage(recordError)))
      }
      throw new Error(message)
    }
  }

  private markAttempt(attemptAt: string): void {
    const raw = this.database.raw
    raw.prepare('INSERT INTO cloud_pid_remarks_meta(id) VALUES(1) ON CONFLICT(id) DO NOTHING').run()
    raw.prepare('UPDATE cloud_pid_remarks_meta SET last_attempt_at=? WHERE id=1').run(attemptAt)
  }

  /** Failure keeps `version`/`last_success_at`/`item_count` and every previously pulled cloud remark. */
  private markFailure(message: string): void {
    const raw = this.database.raw
    this.database.transaction(() => {
      raw.prepare('INSERT INTO cloud_pid_remarks_meta(id) VALUES(1) ON CONFLICT(id) DO NOTHING').run()
      raw.prepare('UPDATE cloud_pid_remarks_meta SET last_error=?, updated_at=? WHERE id=1').run(message, this.now().toISOString())
    })
  }

  private readMeta(): MetaState {
    try {
      const row = this.database.raw.prepare('SELECT version,last_attempt_at,last_success_at,last_error,item_count FROM cloud_pid_remarks_meta WHERE id=1').get() as
        | { version: string | null; last_attempt_at: string | null; last_success_at: string | null; last_error: string | null; item_count: number }
        | undefined
      if (!row) return emptyMeta()
      return {
        version: textOrNull(row.version),
        lastAttemptAt: textOrNull(row.last_attempt_at),
        lastSuccessAt: textOrNull(row.last_success_at),
        lastError: textOrNull(row.last_error),
        count: Number.isFinite(Number(row.item_count)) ? Number(row.item_count) : 0,
      }
    } catch {
      // A brand-new/unmigrated handle or a missing meta row reports safe defaults.
      return emptyMeta()
    }
  }

  private async fetchRemarks(baseUrl: string, token: string): Promise<{ version: string; items: FetchedRemark[] }> {
    let response: Response
    try {
      response = await this.fetchImpl(`${baseUrl}/remarks`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: this.timeoutMs > 0 ? AbortSignal.timeout(this.timeoutMs) : undefined,
      })
    } catch (error) {
      throw new Error(`请求失败：${this.describeFetchError(error)}`)
    }
    const text = await this.readResponseText(response)
    if (response.status < 200 || response.status >= 300) {
      const detail = this.responseMessage(text)
      throw new Error(`HTTP ${response.status}${detail ? `：${detail}` : ''}`)
    }
    let payload: unknown
    try { payload = JSON.parse(text) } catch { throw new Error('响应不是有效的 JSON') }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('响应不是 JSON 对象')
    const root = payload as { success?: unknown; data?: unknown; message?: unknown }
    if (root.success !== true) {
      const detail = typeof root.message === 'string' && root.message.trim() ? `：${root.message.trim()}` : ''
      throw new Error(`响应 success 不为 true${detail}`)
    }
    const data = root.data
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('响应 data 无效')
    const record = data as Record<string, unknown>
    const rawVersion = record.version
    if (typeof rawVersion !== 'string' || !rawVersion.trim() || rawVersion.length > 128) throw new Error('响应 data.version 无效')
    const rawItems = record.items
    if (!Array.isArray(rawItems)) throw new Error('响应 data.items 必须是数组')
    if (rawItems.length > MAX_DEVICE_REMARKS_ITEMS) throw new Error(`响应条目超过 ${MAX_DEVICE_REMARKS_ITEMS} 条上限`)
    const items: FetchedRemark[] = []
    const seen = new Set<string>()
    rawItems.forEach((raw, index) => {
      const label = `第 ${index + 1} 项`
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${label}必须是对象`)
      const item = raw as Record<string, unknown>
      if (typeof item.pid !== 'string') throw new Error(`${label} pid 必须是字符串`)
      if (typeof item.remark !== 'string') throw new Error(`${label} remark 必须是字符串`)
      if (item.updatedAt !== undefined && typeof item.updatedAt !== 'string') throw new Error(`${label} updatedAt 必须是字符串`)
      let pid: string
      try { pid = normalizePid(item.pid) } catch (error) { throw new Error(`${label} pid 无效：${errorMessage(error)}`) }
      const remark = item.remark.trim()
      if (!remark) throw new Error(`${label} remark 不能为空`)
      if (remark.length > 200) throw new Error(`${label} remark 长度不能超过 200 个字符`)
      if (seen.has(pid)) throw new Error(`响应中存在重复 PID：${pid}`)
      seen.add(pid)
      const updatedAt = typeof item.updatedAt === 'string' && item.updatedAt.trim() ? item.updatedAt.trim() : null
      items.push({ pid, remark, updatedAt })
    })
    return { version: rawVersion.trim(), items }
  }

  /** Reads the response body while enforcing the 2 MiB ceiling (streaming when a body stream exists). */
  private async readResponseText(response: Response): Promise<string> {
    const limit = MAX_DEVICE_REMARKS_RESPONSE_BYTES
    const body = (response as { body?: ReadableStream<Uint8Array> | null }).body
    if (!body || typeof body.getReader !== 'function') {
      let text: string
      try { text = await response.text() } catch (error) { throw new Error(`读取响应失败：${this.describeFetchError(error)}`) }
      if (Buffer.byteLength(text, 'utf8') > limit) throw new Error('响应体超过 2 MiB 上限')
      return text
    }
    const reader = body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (!value) continue
        total += value.byteLength
        if (total > limit) {
          try { await reader.cancel() } catch { /* ignore cancel failure */ }
          throw new Error('响应体超过 2 MiB 上限')
        }
        chunks.push(value)
      }
    } catch (error) {
      if (error instanceof Error && error.message.includes('2 MiB')) throw error
      throw new Error(`读取响应失败：${this.describeFetchError(error)}`)
    } finally {
      try { reader.releaseLock() } catch { /* ignore */ }
    }
    return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength))).toString('utf8')
  }

  private describeFetchError(error: unknown): string {
    const err = error as { name?: string; message?: string; cause?: { code?: string; message?: string } }
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError') return '请求超时'
    const base = err?.message ?? String(error)
    const code = err?.cause?.code
    return code && !base.includes(code) ? `${base}（${code}）` : base
  }

  private responseMessage(text: string): string {
    if (!text) return ''
    try {
      const parsed = JSON.parse(text) as { message?: unknown; errors?: unknown }
      if (parsed && typeof parsed === 'object') {
        const parts: string[] = []
        if (typeof parsed.message === 'string' && parsed.message) parts.push(parsed.message)
        if (Array.isArray(parsed.errors) && parsed.errors.length) parts.push(parsed.errors.map((item) => String(item)).join('; '))
        if (parts.length) return parts.join('：')
      }
    } catch { /* fall through to plain text */ }
    return text.trim().slice(0, 200)
  }

  /** Never expose the bearer token through error messages, persisted state or logs. */
  private sanitize(message: string): string {
    let result = message
    const token = this.settings.token
    if (token) {
      result = result.split(token).join('***')
      try { result = result.split(encodeURIComponent(token)).join('***') } catch { /* ignore */ }
    }
    result = result.replace(/Bearer\s+[^\s"',;]+/gi, 'Bearer ***')
    result = result.replace(/Authorization\s*[:=]\s*[^\s,;]+/gi, 'Authorization: ***')
    return result.length > MAX_ERROR_LENGTH ? `${result.slice(0, MAX_ERROR_LENGTH)}…` : result
  }
}
