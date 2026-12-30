import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { buildApp, type AppOptions } from '../server/app.js'
import type { AppConfig } from '../server/config.js'
import { Database } from '../server/db/database.js'
import { AuthCodeRepository } from '../server/repositories/auth-code-repository.js'
import { DeviceRemarksPullService } from '../server/services/device-remarks-pull-service.js'

const TOKEN = 'remarks-pull-token-1234567890-abcdef'
const BASE_URL = 'https://casdon.example.com/api/device/auth_code/device_remarks/v1'
const CLOCK_START = Date.parse('2026-12-30T08:00:00.000Z')

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 })
})
function tempDir(prefix = 'auth-device-remarks-pull-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}
function baseConfig(dir: string, overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    appName: 'test', host: '127.0.0.1', port: 8080, adminUser: 'admin', adminPassword: 'secret', operationPassword: 'operation-secret',
    dataDir: dir, databasePath: join(dir, 'auth-platform.db'), publicDir: join(dir, 'public'), timeZone: 'Asia/Shanghai',
    deviceRemarksPull: { url: BASE_URL, token: TOKEN, intervalMinutes: 30 },
    ...overrides,
  }
}

class FakeRemarksEndpoint {
  calls: { url: string; method: string; headers: Record<string, string> }[] = []
  state: { status: number; body?: unknown; text?: string; error?: Error } = { status: 200, body: { success: true, data: { version: 'v0', items: [] } } }
  gate?: () => Promise<void>
  fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    this.calls.push({ url, method: (init?.method ?? 'GET').toUpperCase(), headers: Object.fromEntries(new Headers(init?.headers).entries()) })
    if (this.gate) await this.gate()
    if (this.state.error) throw this.state.error
    if (this.state.text !== undefined) return new Response(this.state.text, { status: this.state.status, headers: { 'content-type': 'application/json' } })
    return new Response(JSON.stringify(this.state.body ?? {}), { status: this.state.status, headers: { 'content-type': 'application/json' } })
  }
  succeed(items: unknown[], version = 'v1') {
    this.state = { status: 200, body: { success: true, data: { version, items } } }
  }
  respond(status: number, body: unknown) {
    this.state = { status, body }
  }
}

interface Harness {
  dir: string
  database: Database
  config: AppConfig
  app: Awaited<ReturnType<typeof buildApp>>
  cookie: string
}

async function makeApp(options: { config?: Partial<AppConfig>; appOptions?: AppOptions; seed?: (database: Database) => void } = {}): Promise<Harness> {
  const dir = tempDir()
  const database = new Database(join(dir, 'auth-platform.db'), { dataDir: dir })
  options.seed?.(database)
  const config = baseConfig(dir, options.config)
  const appOptions: AppOptions = { ...(options.appOptions ?? {}) }
  if (!appOptions.deviceRemarksPull) appOptions.deviceRemarksPull = { initialDelayMs: 3_600_000 }
  const app = await buildApp(config, database, appOptions)
  const login = await app.inject({ method: 'POST', url: '/api/admin/login', payload: { username: config.adminUser, password: config.adminPassword } })
  return { dir, database, config, app, cookie: login.headers['set-cookie'] as string }
}

async function waitFor(predicate: () => boolean, timeoutMs = 2500): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10))
}

describe('device remarks pull — auth, defaults and manual sync', () => {
  it('requires the admin cookie on status/sync and reports safe defaults with 400 when unconfigured', async () => {
    const fake = new FakeRemarksEndpoint()
    const h = await makeApp({ config: { deviceRemarksPull: undefined }, appOptions: { fetchImpl: fake.fetch, deviceRemarksPull: { initialDelayMs: 10 } } })
    try {
      for (const [method, url] of [['GET', '/api/admin/device-remarks/status'], ['POST', '/api/admin/device-remarks/sync']] as const) {
        const response = await h.app.inject({ method, url })
        expect(response.statusCode, `${method} ${url}`).toBe(401)
        expect(response.json()).toEqual({ success: false, message: '未登录或登录已失效' })
      }
      const status = await h.app.inject({ method: 'GET', url: '/api/admin/device-remarks/status', headers: { cookie: h.cookie } })
      expect(status.statusCode).toBe(200)
      expect(status.json()).toEqual({
        success: true,
        data: {
          configured: false, url: null, intervalMinutes: 30, running: false,
          lastAttemptAt: null, lastSuccessAt: null, lastError: null, nextScheduledAt: null, version: null, count: 0,
        },
      })
      const sync = await h.app.inject({ method: 'POST', url: '/api/admin/device-remarks/sync', headers: { cookie: h.cookie } })
      expect(sync.statusCode).toBe(400)
      expect(sync.json()).toEqual({ success: false, message: '未配置云端备注拉取' })
      await new Promise((resolve) => setTimeout(resolve, 40))
      expect(fake.calls).toHaveLength(0)
      // An explicit empty url/token behaves the same as a missing section.
      const h2 = await makeApp({ config: { deviceRemarksPull: { url: '', token: '', intervalMinutes: 30 } }, appOptions: { fetchImpl: fake.fetch } })
      try {
        const status2 = await h2.app.inject({ method: 'GET', url: '/api/admin/device-remarks/status', headers: { cookie: h2.cookie } })
        expect(status2.json().data).toMatchObject({ configured: false, url: null })
        const sync2 = await h2.app.inject({ method: 'POST', url: '/api/admin/device-remarks/sync', headers: { cookie: h2.cookie } })
        expect(sync2.statusCode).toBe(400)
        expect(sync2.json()).toEqual({ success: false, message: '未配置云端备注拉取' })
      } finally {
        await h2.app.close()
      }
    } finally {
      await h.app.close()
    }
  })

  it('pulls manually with the bearer token, stores trimmed items and exposes persisted status without the token', async () => {
    const fake = new FakeRemarksEndpoint()
    let clock = CLOCK_START
    const h = await makeApp({ appOptions: { fetchImpl: fake.fetch, now: () => new Date(clock), deviceRemarksPull: { initialDelayMs: 60_000 } } })
    try {
      fake.succeed([
        { pid: ' P1001 ', remark: ' 智能网关产品 ', updatedAt: '2026-12-30T10:00:00.000Z' },
        { pid: 'P1002', remark: '无更新时间' },
      ], 'version-1')
      const response = await h.app.inject({ method: 'POST', url: '/api/admin/device-remarks/sync', headers: { cookie: h.cookie } })
      expect(response.statusCode).toBe(200)
      const body = response.json()
      expect(body).toEqual({
        success: true,
        data: {
          status: {
            configured: true, url: BASE_URL, intervalMinutes: 30, running: false,
            lastAttemptAt: '2026-12-30T08:00:00.000Z', lastSuccessAt: '2026-12-30T08:00:00.000Z', lastError: null,
            nextScheduledAt: '2026-12-30T08:01:00.000Z', version: 'version-1', count: 2,
          },
          result: { count: 2, version: 'version-1' },
        },
      })
      expect(response.body).not.toContain(TOKEN)
      expect(fake.calls).toHaveLength(1)
      const call = fake.calls[0]!
      expect(call.url).toBe(`${BASE_URL}/remarks`)
      expect(call.method).toBe('GET')
      expect(call.headers.authorization).toBe(`Bearer ${TOKEN}`)
      expect(call.headers.accept).toBe('application/json')

      expect(h.database.raw.prepare('SELECT pid,remark,updated_at FROM cloud_pid_remarks ORDER BY pid').all()).toEqual([
        { pid: 'P1001', remark: '智能网关产品', updated_at: '2026-12-30T10:00:00.000Z' },
        { pid: 'P1002', remark: '无更新时间', updated_at: '2026-12-30T08:00:00.000Z' },
      ])
      expect(h.database.raw.prepare('SELECT version,last_attempt_at,last_success_at,last_error,item_count,updated_at FROM cloud_pid_remarks_meta WHERE id=1').get()).toEqual({
        version: 'version-1', last_attempt_at: '2026-12-30T08:00:00.000Z', last_success_at: '2026-12-30T08:00:00.000Z',
        last_error: null, item_count: 2, updated_at: '2026-12-30T08:00:00.000Z',
      })
      // Never persisted to the database.
      for (const table of ['cloud_pid_remarks', 'cloud_pid_remarks_meta']) {
        expect(JSON.stringify(h.database.raw.prepare(`SELECT * FROM ${table}`).all())).not.toContain(TOKEN)
      }

      clock = Date.parse('2026-12-30T08:05:00.000Z')
      const status = await h.app.inject({ method: 'GET', url: '/api/admin/device-remarks/status', headers: { cookie: h.cookie } })
      expect(status.json().data).toEqual(body.data.status)
      expect(status.body).not.toContain(TOKEN)
    } finally {
      await h.app.close()
    }
  })

  it('pulls shortly after startup, then on the injected interval, and stops scheduling after close', async () => {
    const fake = new FakeRemarksEndpoint()
    fake.succeed([{ pid: 'P1', remark: '启动拉取' }], 'boot-1')
    const dir = tempDir()
    const database = new Database(join(dir, 'auth-platform.db'), { dataDir: dir })
    const config = baseConfig(dir)
    const app = await buildApp(config, database, { fetchImpl: fake.fetch, deviceRemarksPull: { initialDelayMs: 10, intervalMs: 25 } })
    let closed = false
    try {
      await waitFor(() => fake.calls.length >= 2)
      expect(fake.calls.length).toBeGreaterThanOrEqual(2)
      expect(database.raw.prepare('SELECT pid,remark FROM cloud_pid_remarks').all()).toEqual([{ pid: 'P1', remark: '启动拉取' }])
      expect(database.raw.prepare('SELECT version,item_count FROM cloud_pid_remarks_meta WHERE id=1').get()).toEqual({ version: 'boot-1', item_count: 1 })
      await app.close()
      closed = true
      const afterClose = fake.calls.length
      await new Promise((resolve) => setTimeout(resolve, 120))
      expect(fake.calls.length).toBe(afterClose)
    } finally {
      if (!closed) await app.close()
    }
  })

  it('allows scheduled and manual pulls in mirror mode', async () => {
    const fake = new FakeRemarksEndpoint()
    fake.succeed([{ pid: 'P1', remark: '镜像云端' }], 'mirror-v1')
    const h = await makeApp({
      config: { deploymentMode: 'mirror' },
      appOptions: { fetchImpl: fake.fetch, deviceRemarksPull: { initialDelayMs: 10, intervalMs: 3_600_000 } },
    })
    try {
      await waitFor(() => {
        const row = h.database.raw.prepare('SELECT COUNT(*) count FROM cloud_pid_remarks').get() as { count: number }
        return row.count === 1
      })
      const status = await h.app.inject({ method: 'GET', url: '/api/admin/device-remarks/status', headers: { cookie: h.cookie } })
      expect(status.json().data).toMatchObject({ configured: true, url: BASE_URL, intervalMinutes: 30, running: false, version: 'mirror-v1', count: 1 })
      fake.succeed([{ pid: 'P2', remark: '镜像手动' }], 'mirror-v2')
      const sync = await h.app.inject({ method: 'POST', url: '/api/admin/device-remarks/sync', headers: { cookie: h.cookie } })
      expect(sync.statusCode).toBe(200)
      expect(sync.json().data.result).toEqual({ count: 1, version: 'mirror-v2' })
      expect(sync.json().data.status).toMatchObject({ version: 'mirror-v2', count: 1 })
      expect(h.database.raw.prepare('SELECT pid,remark FROM cloud_pid_remarks').all()).toEqual([{ pid: 'P2', remark: '镜像手动' }])
    } finally {
      await h.app.close()
    }
  })
})

describe('device remarks pull — failures, single flight and atomic replacement', () => {
  it('keeps old cloud remarks/version on failure and persists a sanitized, truncated error', async () => {
    const fake = new FakeRemarksEndpoint()
    let clock = CLOCK_START
    const h = await makeApp({ appOptions: { fetchImpl: fake.fetch, now: () => new Date(clock), deviceRemarksPull: { initialDelayMs: 3_600_000 } } })
    try {
      fake.succeed([{ pid: 'P1', remark: '云端旧值', updatedAt: '2026-12-01T00:00:00.000Z' }], 'v-old')
      expect((await h.app.inject({ method: 'POST', url: '/api/admin/device-remarks/sync', headers: { cookie: h.cookie } })).statusCode).toBe(200)

      clock = Date.parse('2026-12-30T08:10:00.000Z')
      fake.respond(500, { success: false, message: `服务异常 Bearer ${TOKEN} Authorization: Bearer ${TOKEN}` })
      const failed = await h.app.inject({ method: 'POST', url: '/api/admin/device-remarks/sync', headers: { cookie: h.cookie } })
      expect(failed.statusCode).toBe(502)
      const payload = failed.json()
      expect(payload.success).toBe(false)
      expect(payload.message).toMatch(/^拉取失败：/)
      expect(payload.message).toContain('HTTP 500')
      expect(payload.message).not.toContain(TOKEN)
      expect(payload.message).not.toMatch(/Bearer\s+remarks-pull/)
      expect(failed.body).not.toContain(TOKEN)

      // Cloud rows, version, last success and count stay intact; the failure only updates error/attempt/updated time.
      expect(h.database.raw.prepare('SELECT pid,remark,updated_at FROM cloud_pid_remarks').all()).toEqual([
        { pid: 'P1', remark: '云端旧值', updated_at: '2026-12-01T00:00:00.000Z' },
      ])
      const meta = h.database.raw.prepare('SELECT version,last_attempt_at,last_success_at,last_error,item_count,updated_at FROM cloud_pid_remarks_meta WHERE id=1').get() as Record<string, unknown>
      expect(meta.version).toBe('v-old')
      expect(meta.last_success_at).toBe('2026-12-30T08:00:00.000Z')
      expect(meta.item_count).toBe(1)
      expect(meta.last_attempt_at).toBe('2026-12-30T08:10:00.000Z')
      expect(meta.updated_at).toBe('2026-12-30T08:10:00.000Z')
      expect(String(meta.last_error)).toContain('HTTP 500')
      expect(String(meta.last_error)).not.toContain(TOKEN)
      const status = await h.app.inject({ method: 'GET', url: '/api/admin/device-remarks/status', headers: { cookie: h.cookie } })
      expect(status.json().data).toMatchObject({
        version: 'v-old', count: 1, lastSuccessAt: '2026-12-30T08:00:00.000Z', lastAttemptAt: '2026-12-30T08:10:00.000Z',
        lastError: meta.last_error, running: false,
      })

      // Network failures are sanitized too and long messages are truncated.
      clock = Date.parse('2026-12-30T08:11:00.000Z')
      fake.state = { status: 200, error: new Error(`boom Bearer ${TOKEN} ${'x'.repeat(1200)}`) }
      const network = await h.app.inject({ method: 'POST', url: '/api/admin/device-remarks/sync', headers: { cookie: h.cookie } })
      expect(network.statusCode).toBe(502)
      expect(network.json().message).not.toContain(TOKEN)
      expect(network.json().message).not.toMatch(/Bearer\s+remarks-pull/)
      expect(network.json().message.length).toBeLessThan(600)
      const afterNetwork = h.database.raw.prepare('SELECT last_error FROM cloud_pid_remarks_meta WHERE id=1').get() as { last_error: string }
      expect(afterNetwork.last_error.length).toBeLessThanOrEqual(501)
      expect(afterNetwork.last_error).not.toContain(TOKEN)
      expect(h.database.raw.prepare('SELECT pid,remark FROM cloud_pid_remarks').all()).toEqual([{ pid: 'P1', remark: '云端旧值' }])
      expect(h.database.raw.prepare('SELECT version,item_count FROM cloud_pid_remarks_meta WHERE id=1').get()).toEqual({ version: 'v-old', item_count: 1 })
    } finally {
      await h.app.close()
    }
  })

  it('rejects a concurrent manual pull with 409 while the first pull is in flight', async () => {
    const fake = new FakeRemarksEndpoint()
    fake.succeed([{ pid: 'P1', remark: '并发拉取' }], 'v-busy')
    let release!: () => void
    let entered!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const enteredPromise = new Promise<void>((resolve) => { entered = resolve })
    fake.gate = async () => { entered(); await gate }
    const h = await makeApp({ appOptions: { fetchImpl: fake.fetch, deviceRemarksPull: { initialDelayMs: 3_600_000 } } })
    try {
      const first = h.app.inject({ method: 'POST', url: '/api/admin/device-remarks/sync', headers: { cookie: h.cookie } })
      await enteredPromise
      const status = await h.app.inject({ method: 'GET', url: '/api/admin/device-remarks/status', headers: { cookie: h.cookie } })
      expect(status.json().data.running).toBe(true)
      const second = await h.app.inject({ method: 'POST', url: '/api/admin/device-remarks/sync', headers: { cookie: h.cookie } })
      expect(second.statusCode).toBe(409)
      expect(second.json()).toEqual({ success: false, message: '云端备注拉取正在进行中' })
      expect(fake.calls).toHaveLength(1)
      release()
      const finished = await first
      expect(finished.statusCode).toBe(200)
      expect(finished.json().data.result).toEqual({ count: 1, version: 'v-busy' })
      const after = await h.app.inject({ method: 'GET', url: '/api/admin/device-remarks/status', headers: { cookie: h.cookie } })
      expect(after.json().data).toMatchObject({ running: false, version: 'v-busy', count: 1 })
    } finally {
      release()
      await h.app.close()
    }
  })

  it('clears all cloud rows on a successful empty pull and falls back to local remarks / empty', async () => {
    const fake = new FakeRemarksEndpoint()
    const h = await makeApp({
      appOptions: { fetchImpl: fake.fetch, deviceRemarksPull: { initialDelayMs: 3_600_000 } },
      seed: (database) => {
        const repo = new AuthCodeRepository(database)
        repo.create({ pid: 'P1', did: 'D1', license: 'L1', payload: {} })
        repo.create({ pid: 'P2', did: 'D2', license: 'L2', payload: {} })
        database.raw.prepare("INSERT INTO pid_metadata(pid,remark,updated_at) VALUES('P1','本地一','2026-12-01 00:00:00')").run()
      },
    })
    try {
      fake.succeed([{ pid: 'P1', remark: '云端一' }, { pid: 'P2', remark: '云端二' }], 'v1')
      expect((await h.app.inject({ method: 'POST', url: '/api/admin/device-remarks/sync', headers: { cookie: h.cookie } })).statusCode).toBe(200)
      const before = await h.app.inject({ method: 'GET', url: '/api/admin/pids?page=1&pageSize=20', headers: { cookie: h.cookie } })
      expect(before.json().data.items).toMatchObject([
        { pid: 'P1', remark: '云端一', remarkSource: 'cloud' },
        { pid: 'P2', remark: '云端二', remarkSource: 'cloud' },
      ])

      fake.succeed([], 'v-empty')
      const empty = await h.app.inject({ method: 'POST', url: '/api/admin/device-remarks/sync', headers: { cookie: h.cookie } })
      expect(empty.statusCode).toBe(200)
      expect(empty.json().data.result).toEqual({ count: 0, version: 'v-empty' })
      expect(empty.json().data.status).toMatchObject({ version: 'v-empty', count: 0, lastError: null })
      expect(h.database.raw.prepare('SELECT COUNT(*) count FROM cloud_pid_remarks').get()).toEqual({ count: 0 })
      expect(h.database.raw.prepare('SELECT version,item_count,last_error FROM cloud_pid_remarks_meta WHERE id=1').get()).toEqual({ version: 'v-empty', item_count: 0, last_error: null })
      const after = await h.app.inject({ method: 'GET', url: '/api/admin/pids?page=1&pageSize=20', headers: { cookie: h.cookie } })
      expect(after.json().data.items).toMatchObject([
        { pid: 'P1', remark: '本地一', remarkSource: 'local', remarkUpdatedAt: '2026-12-01 00:00:00' },
        { pid: 'P2', remark: '', remarkSource: 'none', remarkUpdatedAt: null },
      ])
    } finally {
      await h.app.close()
    }
  })

  it('rejects malformed or oversized responses without writing partial data', async () => {
    const fake = new FakeRemarksEndpoint()
    let clock = CLOCK_START
    const h = await makeApp({ appOptions: { fetchImpl: fake.fetch, now: () => new Date(clock), deviceRemarksPull: { initialDelayMs: 3_600_000 } } })
    try {
      fake.succeed([{ pid: 'P1', remark: '旧云端' }], 'stable')
      expect((await h.app.inject({ method: 'POST', url: '/api/admin/device-remarks/sync', headers: { cookie: h.cookie } })).statusCode).toBe(200)
      clock = Date.parse('2026-12-30T08:20:00.000Z')

      const cases: { name: string; apply: () => void; pattern: RegExp }[] = [
        { name: 'http-500', apply: () => fake.respond(500, { success: false, message: 'server boom' }), pattern: /HTTP 500/ },
        { name: 'http-401-with-token', apply: () => fake.respond(401, { success: false, message: `bad token ${TOKEN}` }), pattern: /HTTP 401/ },
        { name: 'bad-json', apply: () => { fake.state = { status: 200, text: 'not-json' } }, pattern: /JSON/ },
        { name: 'non-object', apply: () => { fake.state = { status: 200, body: [] } }, pattern: /JSON 对象/ },
        { name: 'success-false', apply: () => fake.respond(200, { success: false, message: 'nope' }), pattern: /success/ },
        { name: 'missing-data', apply: () => fake.respond(200, { success: true }), pattern: /data/ },
        { name: 'version-empty', apply: () => fake.respond(200, { success: true, data: { version: '   ', items: [] } }), pattern: /version/ },
        { name: 'version-long', apply: () => fake.respond(200, { success: true, data: { version: 'v'.repeat(129), items: [] } }), pattern: /version/ },
        { name: 'items-not-array', apply: () => fake.respond(200, { success: true, data: { version: 'v', items: {} } }), pattern: /items/ },
        { name: 'item-not-object', apply: () => fake.respond(200, { success: true, data: { version: 'v', items: ['x'] } }), pattern: /第 1 项/ },
        { name: 'pid-missing', apply: () => fake.respond(200, { success: true, data: { version: 'v', items: [{ remark: 'x' }] } }), pattern: /pid/ },
        { name: 'pid-blank', apply: () => fake.respond(200, { success: true, data: { version: 'v', items: [{ pid: '  ', remark: 'x' }] } }), pattern: /pid/ },
        { name: 'pid-too-long', apply: () => fake.respond(200, { success: true, data: { version: 'v', items: [{ pid: 'P'.repeat(101), remark: 'x' }] } }), pattern: /pid/ },
        { name: 'remark-empty', apply: () => fake.respond(200, { success: true, data: { version: 'v', items: [{ pid: 'P1', remark: '   ' }] } }), pattern: /remark/ },
        { name: 'remark-too-long', apply: () => fake.respond(200, { success: true, data: { version: 'v', items: [{ pid: 'P1', remark: 'r'.repeat(201) }] } }), pattern: /remark/ },
        { name: 'remark-not-string', apply: () => fake.respond(200, { success: true, data: { version: 'v', items: [{ pid: 'P1', remark: 1 }] } }), pattern: /remark/ },
        { name: 'updatedAt-not-string', apply: () => fake.respond(200, { success: true, data: { version: 'v', items: [{ pid: 'P1', remark: 'x', updatedAt: 123 }] } }), pattern: /updatedAt/ },
        {
          name: 'duplicate-pid',
          apply: () => fake.respond(200, { success: true, data: { version: 'v', items: [{ pid: 'P1', remark: 'a' }, { pid: ' P1 ', remark: 'b' }] } }),
          pattern: /重复 PID/,
        },
        {
          name: 'too-many-items',
          apply: () => fake.succeed(Array.from({ length: 5001 }, (_, index) => ({ pid: `P${index}`, remark: 'x' }))),
          pattern: /5000/,
        },
        {
          name: 'oversized-body',
          apply: () => fake.respond(200, { success: true, data: { version: 'v', items: [] }, padding: 'x'.repeat(2 * 1024 * 1024 + 100) }),
          pattern: /2 MiB/,
        },
      ]
      for (const item of cases) {
        item.apply()
        const response = await h.app.inject({ method: 'POST', url: '/api/admin/device-remarks/sync', headers: { cookie: h.cookie } })
        expect(response.statusCode, item.name).toBe(502)
        expect(response.json().message, item.name).toMatch(/^拉取失败：/)
        expect(response.json().message, item.name).toMatch(item.pattern)
        expect(response.body, item.name).not.toContain(TOKEN)
        // Every failure is atomic: the previously pulled rows and success metadata stay untouched.
        expect(h.database.raw.prepare('SELECT pid,remark,updated_at FROM cloud_pid_remarks').all(), item.name).toEqual([
          { pid: 'P1', remark: '旧云端', updated_at: '2026-12-30T08:00:00.000Z' },
        ])
        expect(h.database.raw.prepare('SELECT version,item_count,last_success_at FROM cloud_pid_remarks_meta WHERE id=1').get(), item.name).toEqual({
          version: 'stable', item_count: 1, last_success_at: '2026-12-30T08:00:00.000Z',
        })
      }
    } finally {
      await h.app.close()
    }
  })

  it('applies the injected request timeout and reports 请求超时', async () => {
    const fake = new FakeRemarksEndpoint()
    const timeoutFetch: typeof fetch = async (_input, init) => new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal
      if (signal?.aborted) { reject(signal.reason ?? new Error('aborted')); return }
      signal?.addEventListener('abort', () => reject(signal.reason ?? new Error('aborted')), { once: true })
    })
    const h = await makeApp({ appOptions: { fetchImpl: timeoutFetch, deviceRemarksPull: { requestTimeoutMs: 25, initialDelayMs: 3_600_000 } } })
    try {
      const response = await h.app.inject({ method: 'POST', url: '/api/admin/device-remarks/sync', headers: { cookie: h.cookie } })
      expect(response.statusCode).toBe(502)
      expect(response.json().message).toMatch(/^拉取失败：/)
      expect(response.json().message).toContain('请求超时')
      expect(response.body).not.toContain(TOKEN)
      expect(h.database.raw.prepare('SELECT COUNT(*) count FROM cloud_pid_remarks').get()).toEqual({ count: 0 })
      const meta = h.database.raw.prepare('SELECT last_error,last_attempt_at FROM cloud_pid_remarks_meta WHERE id=1').get() as { last_error: string; last_attempt_at: string }
      expect(meta.last_error).toContain('请求超时')
      expect(meta.last_attempt_at).toBeTruthy()
      expect(fake.calls).toHaveLength(0)
    } finally {
      await h.app.close()
    }
  })

  it('returns the documented runOnce outcomes (disabled, ok, error, busy) from the service directly', async () => {
    const dir = tempDir()
    const database = new Database(join(dir, 'auth-platform.db'), { dataDir: dir })
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    let entered!: () => void
    const enteredPromise = new Promise<void>((resolve) => { entered = resolve })
    const fake = new FakeRemarksEndpoint()
    fake.succeed([{ pid: 'P1', remark: '直接调用' }], 'v-direct')
    fake.gate = async () => { entered(); await gate }
    const disabled = new DeviceRemarksPullService({ database, config: { deviceRemarksPull: { url: '', token: '', intervalMinutes: 30 } } })
    try {
      expect(await disabled.runOnce()).toEqual({ status: 'disabled' })
      expect(disabled.configured).toBe(false)
      disabled.close()

      const service = new DeviceRemarksPullService({
        database, config: { deviceRemarksPull: { url: BASE_URL, token: TOKEN, intervalMinutes: 30 } },
        fetchImpl: fake.fetch, now: () => new Date(CLOCK_START), requestTimeoutMs: 0,
      })
      const first = service.runOnce()
      await enteredPromise
      expect(await service.runOnce()).toEqual({ status: 'busy' })
      expect(service.running).toBe(true)
      release()
      expect(await first).toEqual({ status: 'ok', result: { count: 1, version: 'v-direct' } })
      expect(service.running).toBe(false)
      expect(service.status()).toMatchObject({ configured: true, count: 1, version: 'v-direct', running: false })

      fake.gate = undefined
      fake.respond(503, { success: false, message: `down ${TOKEN}` })
      const failed = await service.runOnce()
      expect(failed.status).toBe('error')
      if (failed.status === 'error') {
        expect(failed.message).toContain('HTTP 503')
        expect(failed.message).not.toContain(TOKEN)
      }
      expect(service.status().count).toBe(1)
      service.close()
    } finally {
      release()
      database.close()
    }
  })
})
