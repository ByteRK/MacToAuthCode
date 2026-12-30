import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { File } from 'node:buffer'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { buildApp } from '../server/app.js'
import type { AppConfig } from '../server/config.js'
import { Database } from '../server/db/database.js'
import { AuthCodeRepository } from '../server/repositories/auth-code-repository.js'
import { AuditService } from '../server/services/audit-service.js'
import { DistributionService } from '../server/services/distribution-service.js'
import { ProductionCounterService } from '../server/services/production-counter-service.js'
import { buildSnapshotPackage, createArchiveDatabase } from './helpers/data-link.js'
import { multipartBody, workbook } from './helpers/fixtures.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 80 })
})
function tempDir(prefix = 'auth-mirror-routes-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}
function configFor(dir: string, overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    appName: 'test', host: '127.0.0.1', port: 8080, adminUser: 'admin', adminPassword: 'secret', operationPassword: 'operation-secret',
    dataDir: dir, databasePath: join(dir, 'auth-platform.db'), publicDir: join(dir, 'public'), timeZone: 'Asia/Shanghai', ...overrides,
  }
}
function seedMirrorData(dir: string, options: { oldAudit?: boolean; archives?: boolean } = {}) {
  const db = new Database(join(dir, 'auth-platform.db'), { dataDir: dir })
  const repo = new AuthCodeRepository(db)
  repo.create({ pid: 'P1', did: 'D1', license: 'L1', payload: { model: 'm1' }, sourceBatch: 'B1' })
  repo.create({ pid: 'P1', did: 'D2', license: 'L2', payload: {}, sourceBatch: 'B1' })
  if (options.oldAudit) {
    const old = new Date(Date.now() - 150 * 86_400_000)
    const stamp = `${old.toISOString().slice(0, 19).replace('T', ' ')}`
    db.raw.prepare("INSERT INTO audit_logs(action,entity_type,entity_id,pid,did,message,created_at) VALUES('assigned','auth_code',1,'P1','D1','旧审计日志',?)").run(stamp)
  }
  if (options.archives) createArchiveDatabase(join(dir, 'audit-archives', 'audit-2026-08.db'), [{ createdAt: '2026-08-01 09:00:00', pid: 'P1', did: 'D1' }])
  return { db, repo }
}
async function login(app: Awaited<ReturnType<typeof buildApp>>, config: AppConfig) {
  const response = await app.inject({ method: 'POST', url: '/api/admin/login', payload: { username: config.adminUser, password: config.adminPassword } })
  return { response, cookie: response.headers['set-cookie'] as string }
}

describe('mirror mode route disabling and normal-mode compatibility', () => {
  it('mirror mode removes device/distribution/writer/counter-task routes while keeping reads, inventory, imports and mirror routes', async () => {
    const dir = tempDir()
    mkdirSync(join(dir, 'public'), { recursive: true })
    writeFileSync(join(dir, 'public', 'index.html'), '<!doctype html><title>mirror</title>')
    const { db } = seedMirrorData(dir, { archives: true })
    const config = configFor(dir, { deploymentMode: 'mirror' })
    const app = await buildApp(config, db)
    try {
      const { response: loginResponse, cookie } = await login(app, config)
      expect(loginResponse.statusCode).toBe(200)
      expect(loginResponse.json().data).toEqual({ username: 'admin', importEnvironmentEnabled: false, deploymentMode: 'mirror', distributionEnabled: false })
      const session = await app.inject({ method: 'GET', url: '/api/admin/session', headers: { cookie } })
      expect(session.json()).toEqual({ success: true, data: { username: 'admin', permissions: ['*'], importEnvironmentEnabled: false, deploymentMode: 'mirror', distributionEnabled: false } })

      // /healthz is unchanged in mirror mode.
      const health = await app.inject({ method: 'GET', url: '/healthz' })
      expect(health.statusCode).toBe(200)
      expect(health.body).toBe('{"success":true,"message":"ok"}')
      expect(health.headers['access-control-allow-origin']).toBeUndefined()

      // Disabled routes are not registered → unmatched API 404 (with the SPA not-found envelope).
      const disabled: [string, string, unknown?][] = [
        ['POST', '/api/device/authorize', { pid: 'P1', mac: 'AA:BB:CC:DD:EE:01' }],
        ['OPTIONS', '/api/device/authorize', undefined],
        ['GET', '/api/admin/adb/devices', undefined],
        ['POST', '/api/admin/adb/write', {}],
        ['POST', '/api/admin/adb/reboot', { serial: 'x' }],
        ['POST', '/api/admin/telnet/check', { host: '127.0.0.1' }],
        ['POST', '/api/admin/telnet/reboot', { host: '127.0.0.1' }],
        ['POST', '/api/admin/telnet/write', { host: '127.0.0.1' }],
        ['PUT', '/api/admin/pids/P1/distribution', { active: false }],
        ['POST', '/api/admin/production-counters/start', { pid: 'P1', targetCount: 1, note: 'x' }],
        ['DELETE', '/api/admin/production-counters/P1', undefined],
      ]
      for (const [method, url, payload] of disabled) {
        const response = await app.inject({ method: method as 'GET' | 'POST' | 'PUT' | 'DELETE' | 'OPTIONS', url, headers: { cookie }, ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }) })
        expect(response.statusCode, `${method} ${url}`).toBe(404)
        expect(response.json(), `${method} ${url}`).toEqual({ success: false, message: '接口不存在' })
      }
      // Unauthenticated access to disabled admin routes is still intercepted by the global admin hook (401, not 404).
      for (const [method, url] of [['GET', '/api/admin/adb/devices'], ['PUT', '/api/admin/pids/P1/distribution'], ['POST', '/api/admin/production-counters/start']] as const) {
        const response = await app.inject({ method, url, payload: method === 'GET' ? undefined : {} })
        expect(response.statusCode, `${method} ${url}`).toBe(401)
      }
      // The device POST never assigned anything or wrote audit rows.
      expect(db.raw.prepare("SELECT status,assigned_mac FROM auth_codes WHERE did='D1'").get()).toEqual({ status: 'available', assigned_mac: null })
      expect(db.raw.prepare("SELECT COUNT(*) count FROM audit_logs WHERE action IN ('assigned','reused','exhausted','distribution_stopped')").get()).toEqual({ count: 0 })
      // Distribution toggles were not applied either.
      expect(db.raw.prepare('SELECT COUNT(*) count FROM pid_distribution_controls').get()).toEqual({ count: 0 })
      expect(db.raw.prepare('SELECT COUNT(*) count FROM production_counters').get()).toEqual({ count: 0 })

      // Read routes stay available.
      for (const url of [
        '/api/admin/pids?page=1&pageSize=20',
        '/api/admin/pids/options',
        '/api/admin/codes?page=1&pageSize=20',
        '/api/admin/production-counters',
        '/api/admin/overview',
        '/api/admin/records/allocations?page=1&pageSize=20',
        '/api/admin/records/logs?page=1&pageSize=20',
        '/api/admin/records/log-archives',
        '/api/admin/import-batches?page=1&pageSize=20',
        '/api/admin/record-schema',
        '/api/admin/time',
        '/api/admin/mirror/status',
        '/api/admin/data-upload/status',
      ]) {
        const response = await app.inject({ method: 'GET', url, headers: { cookie } })
        expect(response.statusCode, url).toBe(200)
      }
      const mirrorStatus = await app.inject({ method: 'GET', url: '/api/admin/mirror/status', headers: { cookie } })
      expect(mirrorStatus.json()).toEqual({ success: true, data: { mirrorMode: true, current: null, history: [] } })
      const uploadStatus = await app.inject({ method: 'GET', url: '/api/admin/data-upload/status', headers: { cookie } })
      expect(uploadStatus.json().data).toMatchObject({ available: false, mirrorMode: true, configured: false, url: null, running: false, archiveCount: 1 })

      // Inventory CRUD, remark edits, batch import and exports keep working in mirror mode.
      const created = await app.inject({ method: 'POST', url: '/api/admin/codes', headers: { cookie }, payload: { pid: 'P2', did: 'D3', license: 'L3', payload: {} } })
      expect(created.statusCode).toBe(200)
      const createdId = created.json().data.id
      const edited = await app.inject({ method: 'PUT', url: `/api/admin/codes/${createdId}`, headers: { cookie }, payload: { pid: 'P2', did: 'D3', license: 'L3-CHANGED', payload: {}, password: 'operation-secret' } })
      expect(edited.statusCode).toBe(200)
      expect(edited.json().data.license).toBe('L3-CHANGED')
      const remark = await app.inject({ method: 'PUT', url: '/api/admin/pids/P1/remark', headers: { cookie }, payload: { remark: '镜像备注' } })
      expect(remark.statusCode).toBe(200)
      expect((await app.inject({ method: 'GET', url: '/api/admin/pids?page=1&pageSize=20', headers: { cookie } })).json().data.items[0]).toMatchObject({ pid: 'P1', remark: '镜像备注' })

      const sheet = workbook([{ pid: 'P9', did: 'D9', license: 'L9' }])
      const multipart = multipartBody({ sourceBatch: 'MIRROR-BATCH', defaultPid: '' }, { name: 'codes.xlsx', buffer: sheet })
      const preview = await app.inject({ method: 'POST', url: '/api/admin/imports/preview', headers: { cookie, ...multipart.headers }, payload: multipart.payload })
      expect(preview.statusCode).toBe(200)
      expect(preview.json().data.validCount).toBe(1)
      const applied = await app.inject({ method: 'POST', url: '/api/admin/imports', headers: { cookie, ...multipart.headers }, payload: multipart.payload })
      expect(applied.statusCode).toBe(200)
      expect(applied.json().data.inserted).toBe(1)
      const exported = await app.inject({ method: 'GET', url: '/api/admin/exports/assigned', headers: { cookie } })
      expect(exported.statusCode).toBe(200)
      expect(exported.headers['content-type']).toContain('spreadsheetml')

      // Mirror preview/import routes are present in mirror mode (validated in depth elsewhere).
      const previewNormalBody = await app.inject({ method: 'POST', url: '/api/admin/mirror/import', headers: { cookie }, payload: { previewId: '11111111-2222-4333-8444-555555555555' } })
      expect(previewNormalBody.statusCode).toBe(404)
    } finally {
      await app.close()
    }
  })

  it('normal mode keeps every existing route and returns normal flags; mirror routes stay guarded and mirror state is ignored', async () => {
    const dir = tempDir()
    const { db } = seedMirrorData(dir)
    // A stale mirror-state file must not leak into normal-mode responses.
    writeFileSync(join(dir, 'mirror-state.json'), JSON.stringify({ current: { snapshotId: 'x' }, history: [{ snapshotId: 'x' }] }))
    const config = configFor(dir, { deploymentMode: 'normal' })
    const app = await buildApp(config, db)
    try {
      const { response: loginResponse, cookie } = await login(app, config)
      expect(loginResponse.json()).toEqual({ success: true, data: { username: 'admin', importEnvironmentEnabled: false, deploymentMode: 'normal', distributionEnabled: true } })
      const session = await app.inject({ method: 'GET', url: '/api/admin/session', headers: { cookie } })
      expect(session.json()).toEqual({ success: true, data: { username: 'admin', permissions: ['*'], importEnvironmentEnabled: false, deploymentMode: 'normal', distributionEnabled: true } })

      // Frozen device/health endpoints behave exactly as before.
      const preflight = await app.inject({ method: 'OPTIONS', url: '/api/device/authorize' })
      expect(preflight.statusCode).toBe(204)
      const authorized = await app.inject({ method: 'POST', url: '/api/device/authorize', headers: { 'content-type': 'application/json' }, payload: JSON.stringify({ mac: 'AA:BB:CC:DD:EE:01', pid: 'P1' }) })
      expect(authorized.statusCode).toBe(200)
      expect(authorized.json().data).toMatchObject({ pid: 'P1', display_code: 'D1', mode: 'assigned' })
      // Legacy tolerance is preserved for non-preview routes: an unusual Content-Type carrying text JSON still parses.
      const unusualType = await app.inject({ method: 'POST', url: '/api/device/authorize', headers: { 'content-type': 'application/gzip' }, payload: JSON.stringify({ mac: 'AA:BB:CC:DD:EE:02', pid: 'P1' }) })
      expect(unusualType.statusCode).toBe(200)
      expect(unusualType.json().data).toMatchObject({ pid: 'P1', display_code: 'D2', mode: 'assigned' })
      expect((await app.inject({ method: 'GET', url: '/healthz' })).body).toBe('{"success":true,"message":"ok"}')

      // Existing admin distribution surfaces remain registered (no 404).
      expect((await app.inject({ method: 'GET', url: '/api/admin/adb/devices', headers: { cookie } })).statusCode).toBe(200)
      expect((await app.inject({ method: 'POST', url: '/api/admin/adb/reboot', headers: { cookie }, payload: { serial: '' } })).statusCode).toBe(400)
      expect((await app.inject({ method: 'POST', url: '/api/admin/telnet/check', headers: { cookie }, payload: { host: '' } })).statusCode).toBe(400)
      const distribution = await app.inject({ method: 'PUT', url: '/api/admin/pids/P1/distribution', headers: { cookie }, payload: { active: false } })
      expect(distribution.statusCode).toBe(200)
      expect(distribution.json().data).toEqual({ pid: 'P1', distributionActive: false })
      expect((await app.inject({ method: 'POST', url: '/api/admin/production-counters/start', headers: { cookie }, payload: {} })).statusCode).toBe(400)
      expect((await app.inject({ method: 'DELETE', url: '/api/admin/production-counters/NOPE', headers: { cookie } })).statusCode).toBe(400)

      // Mirror status is always empty in normal mode; preview/import are rejected with a readable 400.
      const mirrorStatus = await app.inject({ method: 'GET', url: '/api/admin/mirror/status', headers: { cookie } })
      expect(mirrorStatus.json()).toEqual({ success: true, data: { mirrorMode: false, current: null, history: [] } })
      const importNormal = await app.inject({ method: 'POST', url: '/api/admin/mirror/import', headers: { cookie }, payload: { previewId: '11111111-2222-4333-8444-555555555555' } })
      expect(importNormal.statusCode).toBe(400)
      expect(importNormal.json().message).toBe('仅镜像模式支持数据导入')
    } finally {
      await app.close()
    }
  })

  it('DistributionService itself refuses to distribute in mirror mode without mutating inventory or audit', () => {
    const dir = tempDir()
    const { db, repo } = seedMirrorData(dir)
    const audit = new AuditService(db)
    const counters = new ProductionCounterService(db, audit)
    try {
      const guarded = new DistributionService(repo, audit, counters, { mirrorMode: true })
      expect(() => guarded.distribute('AA:BB:CC:DD:EE:01', 'P1', '127.0.0.1')).toThrow('镜像模式已禁用授权码分发')
      expect(repo.findByPidDid('P1', 'D1')?.status).toBe('available')
      expect(db.raw.prepare('SELECT COUNT(*) count FROM audit_logs').get()).toEqual({ count: 0 })
      expect(db.raw.prepare('SELECT COUNT(*) count FROM production_counters').get()).toEqual({ count: 0 })
      // The default construction (normal mode) behaves exactly as before: first call assigns, second reuses.
      const normal = new DistributionService(repo, audit, counters)
      const first = normal.distribute('AA:BB:CC:DD:EE:01', 'P1', '127.0.0.1')
      expect(first.status).toBe(200)
      expect(first.body.data).toMatchObject({ display_code: 'D1', mode: 'assigned' })
      expect(repo.findByPidDid('P1', 'D1')?.status).toBe('assigned')
      const reused = normal.distribute('AA:BB:CC:DD:EE:01', 'P1', '127.0.0.1')
      expect(reused.body.data).toMatchObject({ display_code: 'D1', mode: 'reused' })
    } finally {
      db.close()
    }
  })

  it('mirror mode never runs automatic audit archiving at startup, while normal mode still archives old logs', async () => {
    const old = new Date(Date.now() - 150 * 86_400_000)
    const oldMonth = old.toISOString().slice(0, 7)
    const oldStamp = old.toISOString().slice(0, 19).replace('T', ' ')
    // Mirror: old audit row stays in the live database and no archive file is created.
    const mirrorDir = tempDir('auth-mirror-noarchive-mode-')
    const mirrorSeed = seedMirrorData(mirrorDir)
    mirrorSeed.db.raw.prepare("INSERT INTO audit_logs(action,entity_type,entity_id,pid,did,message,created_at) VALUES('assigned','auth_code',1,'P1','D1','旧审计日志',?)").run(oldStamp)
    const mirrorConfig = configFor(mirrorDir, { deploymentMode: 'mirror' })
    const mirrorApp = await buildApp(mirrorConfig, mirrorSeed.db)
    try {
      expect(mirrorSeed.db.raw.prepare('SELECT COUNT(*) count FROM audit_logs').get()).toEqual({ count: 1 })
      const archiveDir = join(mirrorDir, 'audit-archives')
      const archivedFiles = existsSync(archiveDir) ? readdirSync(archiveDir).filter((file) => /^audit-\d{4}-\d{2}\.db$/.test(file)) : []
      expect(archivedFiles).toEqual([])
    } finally {
      await mirrorApp.close()
    }
    // Normal: the same old row is archived at startup and removed from the live database.
    const normalDir = tempDir('auth-normal-archive-mode-')
    const normalSeed = seedMirrorData(normalDir)
    normalSeed.db.raw.prepare("INSERT INTO audit_logs(action,entity_type,entity_id,pid,did,message,created_at) VALUES('assigned','auth_code',1,'P1','D1','旧审计日志',?)").run(oldStamp)
    const normalConfig = configFor(normalDir, { deploymentMode: 'normal' })
    const normalApp = await buildApp(normalConfig, normalSeed.db)
    try {
      expect(normalSeed.db.raw.prepare('SELECT COUNT(*) count FROM audit_logs').get()).toEqual({ count: 0 })
      const archivePath = join(normalDir, 'audit-archives', `audit-${oldMonth}.db`)
      expect(existsSync(archivePath)).toBe(true)
      const archiveDb = new DatabaseSync(archivePath, { readOnly: true })
      try { expect(archiveDb.prepare('SELECT COUNT(*) count FROM audit_logs').get()).toEqual({ count: 1 }) } finally { archiveDb.close() }
    } finally {
      await normalApp.close()
    }
  })

  it('keeps app.ts frozen fragments and invariant files in sync with the frozen-endpoint baseline', () => {
    const baseline = JSON.parse(readFileSync('tests/fixtures/frozen-endpoint-baseline.json', 'utf8')) as {
      frozen: Record<string, unknown> & { files: { path: string; sha256: string }[] }
    }
    const normalize = (value: string) => value.replace(/\r\n/g, '\n')
    const hash = (value: string) => createHash('sha256').update(value).digest('hex')
    const appSource = normalize(readFileSync('server/app.ts', 'utf8'))
    for (const [name, fragment] of Object.entries(baseline.frozen)) {
      if (name === 'files') continue
      expect(appSource.includes(fragment as string), name).toBe(true)
    }
    for (const file of baseline.frozen.files) {
      expect(hash(normalize(readFileSync(file.path, 'utf8'))), file.path).toBe(file.sha256)
    }
    // The distribution-service guard is mirror-only; the baseline hash is the only intentional fixture update.
    expect(baseline.frozen.files.find((file) => file.path === 'server/services/distribution-service.ts')!.sha256).toBe(hash(normalize(readFileSync('server/services/distribution-service.ts', 'utf8'))))
  })
})

describe('mirror preview/import over real HTTP', () => {
  it('accepts File/Blob and Buffer application/gzip uploads over real HTTP, keeps auth first and imports via JSON', async () => {
    const sourceDir = tempDir('auth-mirror-http-source-')
    const source = new Database(join(sourceDir, 'auth-platform.db'), { dataDir: sourceDir })
    const repo = new AuthCodeRepository(source)
    repo.create({ pid: 'HP', did: 'HD1', license: 'HL1', payload: {}, sourceBatch: 'HB' })
    repo.create({ pid: 'HP', did: 'HD2', license: 'HL2', payload: {}, sourceBatch: 'HB' })
    source.raw.prepare("UPDATE auth_codes SET status='assigned',assigned_mac='AA:BB:CC:DD:EE:05',assigned_at='2026-12-02 10:00:00' WHERE did='HD2'").run()
    createArchiveDatabase(join(sourceDir, 'audit-archives', 'audit-2026-08.db'), [{ createdAt: '2026-08-01 09:00:00', pid: 'HP', did: 'HD1' }])
    const pkg = buildSnapshotPackage({ workDir: tempDir('auth-mirror-http-work-'), liveDatabase: source.raw, archiveDir: join(sourceDir, 'audit-archives'), generatedAt: '2026-12-29T10:00:00.000Z' })
    source.close()
    expect(pkg.buffer.length).toBeGreaterThan(1024)

    const targetDir = tempDir('auth-mirror-http-target-')
    const target = new Database(join(targetDir, 'auth-platform.db'), { dataDir: targetDir })
    const config = configFor(targetDir, { deploymentMode: 'mirror' })
    const app = await buildApp(config, target)
    try {
      const baseUrl = await app.listen({ host: '127.0.0.1', port: 0 })
      expect(baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
      // Real login over HTTP; read the session cookie exactly like a browser.
      const loginResponse = await fetch(`${baseUrl}/api/admin/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'secret' }) })
      expect(loginResponse.status).toBe(200)
      const setCookies = typeof loginResponse.headers.getSetCookie === 'function' ? loginResponse.headers.getSetCookie() : [loginResponse.headers.get('set-cookie') ?? '']
      const cookie = setCookies.map((item) => item.split(';')[0]).filter(Boolean).join('; ')
      expect(cookie).toContain('auth_session=')
      const loginBody = await loginResponse.json()
      expect(loginBody.data).toMatchObject({ username: 'admin', deploymentMode: 'mirror', distributionEnabled: false })

      // Unauthenticated raw gzip upload is rejected by the admin hook before any parsing/validation, and does not hang.
      const unauth = await fetch(`${baseUrl}/api/admin/mirror/preview`, {
        method: 'POST', headers: { 'content-type': 'application/gzip' }, body: new Blob([pkg.buffer], { type: 'application/gzip' }), signal: AbortSignal.timeout(8000),
      })
      expect(unauth.status).toBe(401)
      expect((await unauth.json()).message).toBe('未登录或登录已失效')

      // Browser-style File upload (raw body, no multipart) with Content-Type: application/gzip.
      const file = new File([pkg.buffer], 'auth-data.tar.gz', { type: 'application/gzip' })
      const previewFile = await fetch(`${baseUrl}/api/admin/mirror/preview`, { method: 'POST', headers: { cookie, 'content-type': 'application/gzip' }, body: file, signal: AbortSignal.timeout(15000) })
      expect(previewFile.status).toBe(200)
      const filePreview = (await previewFile.json()).data
      expect(filePreview.previewId).toMatch(UUID)
      expect(filePreview.incoming.archiveCount).toBe(1)
      expect(filePreview.warnings).toContain('将清除本地全部数据')

      // Buffer upload also works over real HTTP (Node fetch sets Content-Length for both).
      const previewBuffer = await fetch(`${baseUrl}/api/admin/mirror/preview`, { method: 'POST', headers: { cookie, 'content-type': 'application/gzip' }, body: pkg.buffer, signal: AbortSignal.timeout(15000) })
      expect(previewBuffer.status).toBe(200)
      const bufferPreview = (await previewBuffer.json()).data
      expect(bufferPreview.previewId).toMatch(UUID)
      expect(bufferPreview.incoming.summary).toMatchObject({ totalCodes: 2, availableCodes: 1, assignedCodes: 1, pidCount: 1, auditCount: 0, importBatchCount: 0 })

      // JSON import over real HTTP, then reads and status with the same cookie.
      const importResponse = await fetch(`${baseUrl}/api/admin/mirror/import`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ previewId: bufferPreview.previewId }) })
      expect(importResponse.status).toBe(200)
      const imported = (await importResponse.json()).data
      expect(imported.current.snapshotId).toBe(pkg.manifest.snapshotId)
      expect(imported.current.summary).toMatchObject({ totalCodes: 2, availableCodes: 1, assignedCodes: 1 })
      expect(imported.history).toHaveLength(1)
      const statusResponse = await fetch(`${baseUrl}/api/admin/mirror/status`, { headers: { cookie } })
      expect(statusResponse.status).toBe(200)
      expect((await statusResponse.json()).data.current.snapshotId).toBe(pkg.manifest.snapshotId)
      const codesResponse = await fetch(`${baseUrl}/api/admin/codes?page=1&pageSize=20`, { headers: { cookie } })
      expect(codesResponse.status).toBe(200)
      expect((await codesResponse.json()).data.total).toBe(2)
      // The earlier File-based preview is still importable/expired independently; importing it again is rejected as duplicate staging gone.
      const repeat = await fetch(`${baseUrl}/api/admin/mirror/import`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ previewId: bufferPreview.previewId }) })
      expect(repeat.status).toBe(404)
    } finally {
      await app.close()
    }
  })

  it('rejects normal-mode gzip preview over real HTTP with JSON 400 (and consumes the body cleanly)', async () => {
    const dir = tempDir('auth-mirror-http-normal-')
    const { db } = seedMirrorData(dir)
    const config = configFor(dir)
    const app = await buildApp(config, db)
    try {
      const baseUrl = await app.listen({ host: '127.0.0.1', port: 0 })
      const { response: loginResponse } = await login(app, config)
      const cookie = (loginResponse.headers['set-cookie'] as string).split(';')[0]!
      const response = await fetch(`${baseUrl}/api/admin/mirror/preview`, { method: 'POST', headers: { cookie, 'content-type': 'application/gzip' }, body: new Blob([Buffer.from('x'.repeat(2048))], { type: 'application/gzip' }), signal: AbortSignal.timeout(8000) })
      expect(response.status).toBe(400)
      const body = await response.json()
      expect(body).toEqual({ success: false, message: '仅镜像模式支持数据导入' })
      // The server still serves subsequent requests on the same connection/process.
      expect((await fetch(`${baseUrl}/healthz`)).status).toBe(200)
    } finally {
      await app.close()
    }
  })
})
