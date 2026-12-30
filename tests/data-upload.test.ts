import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { buildApp } from '../server/app.js'
import type { AppConfig } from '../server/config.js'
import { Database } from '../server/db/database.js'
import { AuthCodeRepository } from '../server/repositories/auth-code-repository.js'
import { DataUploadService } from '../server/services/data-upload-service.js'
import { extractTarGz } from '../server/services/tar-gzip.js'
import { UPLOAD_STATE_FILE_NAME } from '../server/services/data-upload-service.js'
import { APP_VERSION } from '../server/version.js'
import { FakeCasdon, createArchiveDatabase, jsonResponse } from './helpers/data-link.js'

const BASE_URL = 'https://casdon.example.com/api/device/auth_code/auth_data/v1'
const TOKEN = 'upload-token-0123456789abcdef'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/

const dirs: string[] = []
const fakes: FakeCasdon[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  for (const fake of fakes.splice(0)) fake.dispose()
})

function tempDir(prefix = 'auth-upload-test-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

function fakeCasdon(options: ConstructorParameters<typeof FakeCasdon>[0] = {}): FakeCasdon {
  const fake = new FakeCasdon(options)
  fakes.push(fake)
  return fake
}

function configFor(dir: string, overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    appName: 'test', host: '127.0.0.1', port: 8080, adminUser: 'admin', adminPassword: 'secret', operationPassword: 'operation-secret',
    dataDir: dir, databasePath: join(dir, 'auth-platform.db'), publicDir: join(dir, 'public'), timeZone: 'Asia/Shanghai', ...overrides,
  }
}

function uploadConfig(dir: string, overrides: Partial<AppConfig> = {}, upload: Partial<NonNullable<AppConfig['authDataUpload']>> = {}): AppConfig {
  return configFor(dir, { ...overrides, authDataUpload: { url: BASE_URL, token: TOKEN, intervalMinutes: 300, ...upload } })
}

function seedSource(dir: string, options: { archives?: boolean } = {}) {
  const db = new Database(join(dir, 'auth-platform.db'), { dataDir: dir })
  const repo = new AuthCodeRepository(db)
  repo.create({ pid: 'P1', did: 'D1', license: 'L1', payload: { model: 'm1' }, sourceBatch: 'B1' })
  repo.create({ pid: 'P1', did: 'D2', license: 'L2', payload: {}, sourceBatch: 'B1' })
  repo.create({ pid: 'P2', did: 'D3', license: 'L3', payload: {}, sourceBatch: 'B2' })
  db.raw.prepare("UPDATE auth_codes SET status='assigned',assigned_mac='AA:BB:CC:DD:EE:01',assigned_at='2026-12-01 10:00:00' WHERE did='D1'").run()
  db.raw.prepare("INSERT INTO audit_logs(action,entity_type,pid,did,message,created_at) VALUES('assigned','auth_code','P1','D1','分配成功','2026-12-01 10:00:00')").run()
  if (options.archives !== false) {
    createArchiveDatabase(join(dir, 'audit-archives', 'audit-2026-08.db'), [
      { createdAt: '2026-08-10 09:00:00', pid: 'P1', did: 'D1', message: '归档一' },
      { createdAt: '2026-08-11 09:00:00', pid: 'P1', did: 'D2', message: '归档二' },
      { createdAt: '2026-08-12 09:00:00', pid: 'P2', did: 'D3', message: '归档三' },
    ])
  }
  return { db, repo }
}

async function login(app: Awaited<ReturnType<typeof buildApp>>, config: AppConfig): Promise<string> {
  const response = await app.inject({ method: 'POST', url: '/api/admin/login', payload: { username: config.adminUser, password: config.adminPassword } })
  return response.headers['set-cookie'] as string
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
async function waitFor(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('waitFor timed out')
    await sleep(10)
  }
}

async function readManifestFromPackage(buffer: Buffer, dir: string) {
  const target = join(dir, `manifest-${Date.now()}-${Math.random().toString(16).slice(2)}`)
  const result = await extractTarGz({ buffer }, target)
  const manifestFile = result.files.find((file) => file.name === 'manifest.json')!
  const mainFile = result.files.find((file) => file.name === 'main.db')!
  return { manifest: JSON.parse(readFileSync(manifestFile.path, 'utf8')), entries: result.files.map((file) => file.name), mainSha: mainFile.sha256 }
}

const statePath = (dir: string) => join(dir, UPLOAD_STATE_FILE_NAME)
const readState = (dir: string) => JSON.parse(readFileSync(statePath(dir), 'utf8')) as {
  lastAttemptAt: string | null; lastSuccessAt: string | null; lastError: string | null; lastSnapshotId: string | null
  archives: Record<string, { sha256: string; bytes: number; rows: number }>
}

describe('auth data upload service — manual runs, manifest and archive dedup', () => {
  it('uploads archives once, then snapshots the main db with a manifest referencing the archive set; skips unchanged archives', async () => {
    const dir = tempDir()
    const { db } = seedSource(dir)
    const fake = fakeCasdon({ token: TOKEN })
    const config = uploadConfig(dir)
    const app = await buildApp(config, db, { fetchImpl: fake.fetch, dataUpload: { initialDelayMs: 3_600_000 } })
    try {
      const cookie = await login(app, config)
      const initial = await app.inject({ method: 'GET', url: '/api/admin/data-upload/status', headers: { cookie } })
      expect(initial.statusCode).toBe(200)
      expect(initial.json().data).toMatchObject({
        available: true, mirrorMode: false, configured: true, url: BASE_URL, intervalMinutes: 300, running: false,
        lastAttemptAt: null, lastSuccessAt: null, lastError: null, lastSnapshotId: null, archiveCount: 1,
      })
      expect(initial.json().data.nextScheduledAt).toMatch(ISO)
      expect(initial.body).not.toContain(TOKEN)

      const first = await app.inject({ method: 'POST', url: '/api/admin/data-upload/run', headers: { cookie } })
      expect(first.statusCode).toBe(200)
      const firstBody = first.json()
      expect(firstBody.success).toBe(true)
      expect(firstBody.data.result.snapshotId).toMatch(UUID)
      expect(firstBody.data.result.archivesUploaded).toBe(1)
      expect(firstBody.data.result.receivedAt).toMatch(ISO)
      expect(firstBody.data.status).toMatchObject({
        running: false, configured: true, available: true, lastError: null, archiveCount: 1, lastSnapshotId: firstBody.data.result.snapshotId,
      })
      expect(firstBody.data.status.lastAttemptAt).toMatch(ISO)
      expect(firstBody.data.status.lastSuccessAt).toMatch(ISO)
      expect(firstBody.data.status.nextScheduledAt).toMatch(ISO)
      expect(first.body).not.toContain(TOKEN)

      // Wire format: two archive POSTs? No — one archive POST plus one snapshot POST on the first run.
      expect(fake.archiveRequests).toBe(1)
      expect(fake.snapshotRequests).toBe(1)
      const archiveCall = fake.calls.find((call) => call.path.endsWith('/archives'))!
      expect(archiveCall.url).toBe(`${BASE_URL}/archives`)
      expect(archiveCall.method).toBe('POST')
      expect(archiveCall.headers['authorization']).toBe(`Bearer ${TOKEN}`)
      expect(archiveCall.headers['content-type']).toBe('application/gzip')
      expect(archiveCall.headers['x-macauth-archive-name']).toBe('audit-2026-08.db')
      expect(archiveCall.headers['x-macauth-archive-sha256']).toMatch(/^[0-9a-f]{64}$/)
      const snapshotCall = fake.calls.find((call) => call.path.endsWith('/snapshots'))!
      expect(snapshotCall.url).toBe(`${BASE_URL}/snapshots`)
      expect(snapshotCall.headers['authorization']).toBe(`Bearer ${TOKEN}`)
      expect(snapshotCall.headers['content-type']).toBe('application/gzip')

      // Snapshot package and manifest.
      const { manifest, entries, mainSha } = await readManifestFromPackage(snapshotCall.body, dir)
      expect(entries.sort()).toEqual(['main.db', 'manifest.json'])
      expect(manifest).toMatchObject({
        format: 'macauth.snapshot', formatVersion: 1, snapshotId: firstBody.data.result.snapshotId, appVersion: APP_VERSION,
        schemaVersion: 4, uploadIntervalMinutes: 300,
        mainDatabase: { fileName: 'main.db' },
      })
      expect(manifest.generatedAt).toMatch(ISO)
      expect(manifest.mainDatabase.sha256).toBe(mainSha)
      expect(manifest.mainDatabase.bytes).toBeGreaterThan(0)
      expect(manifest.archiveSet).toHaveLength(1)
      expect(manifest.archiveSet[0]).toMatchObject({ file: 'audit-2026-08.db', rows: 3 })
      expect(manifest.archiveSet[0].sha256).toBe(archiveCall.headers['x-macauth-archive-sha256'])
      expect(manifest.archiveSet[0].bytes).toBeGreaterThan(0)
      expect(JSON.stringify(manifest)).not.toContain(TOKEN)
      const stored = fake.snapshots.get(manifest.snapshotId)!
      expect(stored.manifest).toEqual(manifest)
      // The main snapshot is consistent (includes rows that were only in the WAL) and matches the DB state.
      expect(fake.summaryFor(manifest.snapshotId)).toEqual({ totalCodes: 3, availableCodes: 2, assignedCodes: 1, pidCount: 2, auditCount: 1, importBatchCount: 0 })

      // State file: atomic whitelist, never the token.
      const state = readState(dir)
      expect(state.lastSnapshotId).toBe(manifest.snapshotId)
      expect(state.lastSuccessAt).toMatch(ISO)
      expect(state.lastAttemptAt).toMatch(ISO)
      expect(state.lastError).toBeNull()
      expect(Object.keys(state.archives)).toEqual(['audit-2026-08.db'])
      expect(state.archives['audit-2026-08.db']).toMatchObject({ rows: 3, sha256: manifest.archiveSet[0].sha256, bytes: manifest.archiveSet[0].bytes })
      expect(readFileSync(statePath(dir), 'utf8')).not.toContain(TOKEN)

      // Second run: archive content unchanged → no archive request; only a fresh snapshot.
      const second = await app.inject({ method: 'POST', url: '/api/admin/data-upload/run', headers: { cookie } })
      expect(second.statusCode).toBe(200)
      expect(second.json().data.result.archivesUploaded).toBe(0)
      expect(second.json().data.result.snapshotId).not.toBe(firstBody.data.result.snapshotId)
      expect(fake.archiveRequests).toBe(1)
      expect(fake.snapshotRequests).toBe(2)
      expect(fake.snapshots.size).toBe(2)
      const secondManifest = (await readManifestFromPackage(fake.calls.filter((call) => call.path.endsWith('/snapshots'))[1]!.body, dir)).manifest
      expect(secondManifest.archiveSet).toEqual(manifest.archiveSet)
      expect(readState(dir).lastSnapshotId).toBe(second.json().data.result.snapshotId)
    } finally {
      await app.close()
    }
  })

  it('uploads only changed archives, prunes removed ones and keeps removed archives out of the manifest', async () => {
    const dir = tempDir()
    const { db } = seedSource(dir, { archives: false })
    createArchiveDatabase(join(dir, 'audit-archives', 'audit-2026-07.db'), [{ createdAt: '2026-07-01 09:00:00', did: 'D1' }])
    createArchiveDatabase(join(dir, 'audit-archives', 'audit-2026-08.db'), [
      { createdAt: '2026-08-01 09:00:00', did: 'D1' },
      { createdAt: '2026-08-02 09:00:00', did: 'D2' },
    ])
    const fake = fakeCasdon({ token: TOKEN })
    const config = uploadConfig(dir)
    const app = await buildApp(config, db, { fetchImpl: fake.fetch, dataUpload: { initialDelayMs: 3_600_000 } })
    try {
      const cookie = await login(app, config)
      const first = await app.inject({ method: 'POST', url: '/api/admin/data-upload/run', headers: { cookie } })
      expect(first.statusCode).toBe(200)
      expect(first.json().data.result.archivesUploaded).toBe(2)
      expect(fake.archiveRequests).toBe(2)
      expect(Object.keys(readState(dir).archives).sort()).toEqual(['audit-2026-07.db', 'audit-2026-08.db'])

      // Change only audit-2026-08.db content (row count changes from 2 to 3).
      rmSync(join(dir, 'audit-archives', 'audit-2026-08.db'), { force: true })
      createArchiveDatabase(join(dir, 'audit-archives', 'audit-2026-08.db'), [
        { createdAt: '2026-08-01 09:00:00', did: 'D1' },
        { createdAt: '2026-08-02 09:00:00', did: 'D2' },
        { createdAt: '2026-08-03 09:00:00', did: 'D3' },
      ])
      const second = await app.inject({ method: 'POST', url: '/api/admin/data-upload/run', headers: { cookie } })
      expect(second.statusCode).toBe(200)
      expect(second.json().data.result.archivesUploaded).toBe(1)
      expect(fake.archiveRequests).toBe(3)
      const manifests = fake.calls.filter((call) => call.path.endsWith('/snapshots'))
      const secondManifest = (await readManifestFromPackage(manifests[1]!.body, dir)).manifest
      expect(secondManifest.archiveSet.map((item: { file: string; rows: number }) => [item.file, item.rows])).toEqual([['audit-2026-07.db', 1], ['audit-2026-08.db', 3]])
      expect(readState(dir).archives['audit-2026-08.db'].rows).toBe(3)

      // Remove audit-2026-07.db: no upload needed, state entry pruned and manifest drops it.
      rmSync(join(dir, 'audit-archives', 'audit-2026-07.db'), { force: true })
      const third = await app.inject({ method: 'POST', url: '/api/admin/data-upload/run', headers: { cookie } })
      expect(third.statusCode).toBe(200)
      expect(third.json().data.result.archivesUploaded).toBe(0)
      expect(fake.archiveRequests).toBe(3)
      const thirdManifest = (await readManifestFromPackage(fake.calls.filter((call) => call.path.endsWith('/snapshots'))[2]!.body, dir)).manifest
      expect(thirdManifest.archiveSet.map((item: { file: string }) => item.file)).toEqual(['audit-2026-08.db'])
      expect(Object.keys(readState(dir).archives)).toEqual(['audit-2026-08.db'])
      expect(third.json().data.status.archiveCount).toBe(1)
    } finally {
      await app.close()
    }
  })

  it('still snapshots successfully when no local archives exist (empty archiveSet)', async () => {
    const dir = tempDir()
    const { db } = seedSource(dir, { archives: false })
    const fake = fakeCasdon({ token: TOKEN })
    const config = uploadConfig(dir)
    const app = await buildApp(config, db, { fetchImpl: fake.fetch, dataUpload: { initialDelayMs: 3_600_000 } })
    try {
      const cookie = await login(app, config)
      const response = await app.inject({ method: 'POST', url: '/api/admin/data-upload/run', headers: { cookie } })
      expect(response.statusCode).toBe(200)
      expect(response.json().data.result.archivesUploaded).toBe(0)
      expect(fake.archiveRequests).toBe(0)
      const manifest = (await readManifestFromPackage(fake.calls[0]!.body, dir)).manifest
      expect(manifest.archiveSet).toEqual([])
      expect(readState(dir).archives).toEqual({})
    } finally {
      await app.close()
    }
  })

  it('remembers uploaded archives across restarts and snapshots archives with uncheckpointed WAL pages consistently', async () => {
    const dir = tempDir()
    const { db } = seedSource(dir, { archives: false })
    const archivePath = join(dir, 'audit-archives', 'audit-2026-08.db')
    createArchiveDatabase(archivePath, [
      { createdAt: '2026-08-01 09:00:00', did: 'D1' },
      { createdAt: '2026-08-02 09:00:00', did: 'D2' },
    ])
    // Keep a live connection with uncheckpointed WAL pages in the archive file while the uploader snapshots it.
    const liveArchive = new DatabaseSync(archivePath)
    liveArchive.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=30000;")
    liveArchive.prepare("INSERT INTO audit_logs(source_id,action,entity_type,pid,pid_remark,message,created_at) VALUES(99,'assigned','auth_code','P1','','WAL 中的新归档行','2026-08-03 09:00:00')").run()
    try {
      const fake = fakeCasdon({ token: TOKEN })
      const config = uploadConfig(dir)
      const app = await buildApp(config, db, { fetchImpl: fake.fetch, dataUpload: { initialDelayMs: 3_600_000 } })
      try {
        const cookie = await login(app, config)
        const first = await app.inject({ method: 'POST', url: '/api/admin/data-upload/run', headers: { cookie } })
        expect(first.statusCode).toBe(200)
        expect(first.json().data.result.archivesUploaded).toBe(1)
        const firstManifest = (await readManifestFromPackage(fake.calls.find((call) => call.path.endsWith('/snapshots'))!.body, dir)).manifest
        // VACUUM INTO includes the WAL row and the uploaded archive hashes match the consistent snapshot.
        expect(firstManifest.archiveSet).toHaveLength(1)
        expect(firstManifest.archiveSet[0]).toMatchObject({ file: 'audit-2026-08.db', rows: 3 })
        expect(fake.archivesBySha.get(firstManifest.archiveSet[0].sha256)?.rows).toBe(3)
        expect(Object.keys(readState(dir).archives)).toEqual(['audit-2026-08.db'])
      } finally {
        await app.close()
      }

      // Simulate a restart: a brand-new app instance pointed at the same receiver must skip already uploaded archives.
      const db2 = new Database(config.databasePath, { dataDir: dir })
      const archiveRequestsBefore = fake.archiveRequests
      const snapshotRequestsBefore = fake.snapshotRequests
      const app2 = await buildApp(config, db2, { fetchImpl: fake.fetch, dataUpload: { initialDelayMs: 3_600_000 } })
      try {
        const cookie = await login(app2, config)
        const second = await app2.inject({ method: 'POST', url: '/api/admin/data-upload/run', headers: { cookie } })
        expect(second.statusCode).toBe(200)
        expect(second.json().data.result.archivesUploaded).toBe(0)
        expect(fake.archiveRequests).toBe(archiveRequestsBefore)
        expect(fake.snapshotRequests).toBe(snapshotRequestsBefore + 1)
        const secondManifest = (await readManifestFromPackage(fake.calls.filter((call) => call.path.endsWith('/snapshots')).at(-1)!.body, dir)).manifest
        expect(secondManifest.archiveSet[0]).toMatchObject({ file: 'audit-2026-08.db', rows: 3 })
        expect(second.json().data.status.lastError).toBeNull()
      } finally {
        await app2.close()
      }
    } finally {
      liveArchive.close()
    }
  })
})

describe('auth data upload service — 422 recovery and failures', () => {
  it('re-uploads every archive and retries the snapshot once when the server reports missing archives (422)', async () => {
    const dir = tempDir()
    const { db } = seedSource(dir, { archives: false })
    createArchiveDatabase(join(dir, 'audit-archives', 'audit-2026-07.db'), [{ createdAt: '2026-07-01 09:00:00', did: 'D1' }])
    createArchiveDatabase(join(dir, 'audit-archives', 'audit-2026-08.db'), [{ createdAt: '2026-08-01 09:00:00', did: 'D1' }])
    const fake = fakeCasdon({ token: TOKEN, resetArchivesBeforeFirstSnapshot: true })
    const config = uploadConfig(dir)
    const app = await buildApp(config, db, { fetchImpl: fake.fetch, dataUpload: { initialDelayMs: 3_600_000 } })
    try {
      const cookie = await login(app, config)
      const response = await app.inject({ method: 'POST', url: '/api/admin/data-upload/run', headers: { cookie } })
      expect(response.statusCode).toBe(200)
      const body = response.json()
      expect(body.data.result.archivesUploaded).toBe(2) // unique archives uploaded in this run (retry does not inflate)
      expect(fake.snapshotRequests).toBe(2)
      expect(fake.archiveRequests).toBe(4)
      expect(fake.snapshots.size).toBe(1)
      expect(fake.archivesBySha.size).toBe(2)
      expect(body.data.status.lastError).toBeNull()
      expect(body.data.status.lastSuccessAt).toMatch(ISO)
      const manifest = (await readManifestFromPackage(fake.calls.filter((call) => call.path.endsWith('/snapshots'))[1]!.body, dir)).manifest
      expect(manifest.archiveSet).toHaveLength(2)
      expect(readState(dir).archives).toEqual({
        'audit-2026-07.db': { sha256: manifest.archiveSet[0].sha256, bytes: manifest.archiveSet[0].bytes, rows: 1 },
        'audit-2026-08.db': { sha256: manifest.archiveSet[1].sha256, bytes: manifest.archiveSet[1].bytes, rows: 1 },
      })
      expect(readState(dir).lastError).toBeNull()
    } finally {
      await app.close()
    }
  })

  it('fails cleanly when the snapshot retry is also rejected with 422 (only one retry)', async () => {
    const dir = tempDir()
    const { db } = seedSource(dir)
    const fake = fakeCasdon({ token: TOKEN, onSnapshot: () => jsonResponse({ success: false, message: '快照引用的归档尚未上传', errors: ['audit-2026-08.db:x'] }, 422) })
    const config = uploadConfig(dir)
    const app = await buildApp(config, db, { fetchImpl: fake.fetch, dataUpload: { initialDelayMs: 3_600_000 } })
    try {
      const cookie = await login(app, config)
      const response = await app.inject({ method: 'POST', url: '/api/admin/data-upload/run', headers: { cookie } })
      expect(response.statusCode).toBe(502)
      const body = response.json()
      expect(body.success).toBe(false)
      expect(body.message).toContain('上报失败')
      expect(body.message).toContain('快照')
      expect(body.message).not.toContain(TOKEN)
      expect(fake.snapshotRequests).toBe(2)
      expect(fake.archiveRequests).toBe(2) // initial upload + re-upload after the first 422
      const state = readState(dir)
      expect(state.lastSuccessAt).toBeNull()
      expect(state.lastError).toContain('快照')
      expect(Object.keys(state.archives).sort()).toEqual(['audit-2026-08.db'])
      const status = (await app.inject({ method: 'GET', url: '/api/admin/data-upload/status', headers: { cookie } })).json().data
      expect(status.running).toBe(false)
      expect(status.lastError).toBe(state.lastError)
      expect(status.lastSuccessAt).toBeNull()
      expect(status.lastAttemptAt).toMatch(ISO)
    } finally {
      await app.close()
    }
  })

  it('records archive 5xx / 409 failures, keeps successful uploads and retries next run', async () => {
    const dir = tempDir()
    const { db } = seedSource(dir)
    let failArchive = true
    const fake = fakeCasdon({
      token: TOKEN,
      onArchive: () => failArchive ? jsonResponse({ success: false, message: '服务端内部错误' }, 500) : null,
    })
    const config = uploadConfig(dir)
    const app = await buildApp(config, db, { fetchImpl: fake.fetch, dataUpload: { initialDelayMs: 3_600_000 } })
    try {
      const cookie = await login(app, config)
      const failed = await app.inject({ method: 'POST', url: '/api/admin/data-upload/run', headers: { cookie } })
      expect(failed.statusCode).toBe(502)
      expect(failed.json().message).toContain('上报失败')
      expect(failed.json().message).toContain('HTTP 500')
      expect(failed.json().message).toContain('服务端内部错误')
      let state = readState(dir)
      expect(state.lastSuccessAt).toBeNull()
      expect(state.lastAttemptAt).toMatch(ISO)
      expect(state.lastError).toContain('HTTP 500')
      expect(state.archives).toEqual({})
      expect(fake.snapshotRequests).toBe(0)
      expect(fake.archiveRequests).toBe(1)

      failArchive = false
      const retried = await app.inject({ method: 'POST', url: '/api/admin/data-upload/run', headers: { cookie } })
      expect(retried.statusCode).toBe(200)
      expect(retried.json().data.result.archivesUploaded).toBe(1)
      expect(fake.archiveRequests).toBe(2)
      expect(fake.snapshotRequests).toBe(1)
      state = readState(dir)
      expect(state.lastError).toBeNull()
      expect(state.lastSuccessAt).toMatch(ISO)
      expect(Object.keys(state.archives)).toEqual(['audit-2026-08.db'])
    } finally {
      await app.close()
    }
  })

  it('treats a 409 archive conflict as a failure and does not mark the archive uploaded', async () => {
    const dir = tempDir()
    const { db } = seedSource(dir)
    const fake = fakeCasdon({ token: TOKEN, onArchive: () => jsonResponse({ success: false, message: '同一哈希的归档文件名不一致' }, 409) })
    const config = uploadConfig(dir)
    const app = await buildApp(config, db, { fetchImpl: fake.fetch, dataUpload: { initialDelayMs: 3_600_000 } })
    try {
      const cookie = await login(app, config)
      const response = await app.inject({ method: 'POST', url: '/api/admin/data-upload/run', headers: { cookie } })
      expect(response.statusCode).toBe(502)
      expect(response.json().message).toContain('HTTP 409')
      expect(response.json().message).toContain('同一哈希的归档文件名不一致')
      const state = readState(dir)
      expect(state.archives).toEqual({})
      expect(state.lastSuccessAt).toBeNull()
      expect(fake.snapshotRequests).toBe(0)
    } finally {
      await app.close()
    }
  })

  it('treats a 409 snapshot conflict as a failure without retrying and keeps the uploaded archives', async () => {
    const dir = tempDir()
    const { db } = seedSource(dir)
    const fake = fakeCasdon({ token: TOKEN, onSnapshot: () => jsonResponse({ success: false, message: '同一 snapshotId 内容不一致' }, 409) })
    const config = uploadConfig(dir)
    const app = await buildApp(config, db, { fetchImpl: fake.fetch, dataUpload: { initialDelayMs: 3_600_000 } })
    try {
      const cookie = await login(app, config)
      const response = await app.inject({ method: 'POST', url: '/api/admin/data-upload/run', headers: { cookie } })
      expect(response.statusCode).toBe(502)
      expect(response.json().message).toContain('HTTP 409')
      expect(response.json().message).toContain('快照上传冲突')
      expect(fake.snapshotRequests).toBe(1)
      expect(fake.archiveRequests).toBe(1)
      const state = readState(dir)
      expect(state.lastSuccessAt).toBeNull()
      expect(state.lastError).toContain('409')
      expect(Object.keys(state.archives)).toEqual(['audit-2026-08.db'])
    } finally {
      await app.close()
    }
  })

  it('handles snapshot 5xx by keeping uploaded archives for the next run without updating lastSuccessAt', async () => {
    const dir = tempDir()
    const { db } = seedSource(dir)
    let failSnapshot = true
    const fake = fakeCasdon({ token: TOKEN, onSnapshot: () => failSnapshot ? jsonResponse({ success: false, message: '服务暂时不可用' }, 503) : null })
    const config = uploadConfig(dir)
    const app = await buildApp(config, db, { fetchImpl: fake.fetch, dataUpload: { initialDelayMs: 3_600_000 } })
    try {
      const cookie = await login(app, config)
      const failed = await app.inject({ method: 'POST', url: '/api/admin/data-upload/run', headers: { cookie } })
      expect(failed.statusCode).toBe(502)
      expect(failed.json().message).toContain('HTTP 503')
      let state = readState(dir)
      expect(state.lastSuccessAt).toBeNull()
      expect(Object.keys(state.archives)).toEqual(['audit-2026-08.db'])
      expect(fake.archiveRequests).toBe(1)
      expect(fake.snapshotRequests).toBe(1)

      failSnapshot = false
      const retried = await app.inject({ method: 'POST', url: '/api/admin/data-upload/run', headers: { cookie } })
      expect(retried.statusCode).toBe(200)
      expect(retried.json().data.result.archivesUploaded).toBe(0)
      expect(fake.archiveRequests).toBe(1)
      expect(fake.snapshotRequests).toBe(2)
      state = readState(dir)
      expect(state.lastError).toBeNull()
      expect(state.lastSuccessAt).toMatch(ISO)
    } finally {
      await app.close()
    }
  })

  it('handles network errors and never leaks the token through responses, state or logs', async () => {
    const dir = tempDir()
    const { db } = seedSource(dir)
    const leakToken = 'tok-en/abc+123=secret'
    let fail = true
    const fake = fakeCasdon({
      token: leakToken,
      onSnapshot: () => fail ? jsonResponse({ success: false, message: `认证失败：Bearer ${leakToken}` }, 500) : null,
    })
    const config = uploadConfig(dir, {}, { token: leakToken })
    const app = await buildApp(config, db, { fetchImpl: fake.fetch, dataUpload: { initialDelayMs: 3_600_000 } })
    try {
      const cookie = await login(app, config)
      const failed = await app.inject({ method: 'POST', url: '/api/admin/data-upload/run', headers: { cookie } })
      expect(failed.statusCode).toBe(502)
      expect(failed.body).not.toContain(leakToken)
      expect(failed.json().message).toContain('***')
      const rawState = readFileSync(statePath(dir), 'utf8')
      expect(rawState).not.toContain(leakToken)
      expect(readState(dir).lastError).not.toContain(leakToken)
      const status = await app.inject({ method: 'GET', url: '/api/admin/data-upload/status', headers: { cookie } })
      expect(status.body).not.toContain(leakToken)
      expect(status.json().data.lastError).not.toContain(leakToken)
    } finally {
      await app.close()
    }

    // Pure network failure (fetch rejects) is recorded as lastError and the process keeps serving.
    const dir2 = tempDir()
    const { db: db2 } = seedSource(dir2)
    const config2 = uploadConfig(dir2)
    const app2 = await buildApp(config2, db2, {
      fetchImpl: (async () => { throw Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNREFUSED' } }) }) as typeof fetch,
      dataUpload: { initialDelayMs: 3_600_000 },
    })
    try {
      const cookie = await login(app2, config2)
      const response = await app2.inject({ method: 'POST', url: '/api/admin/data-upload/run', headers: { cookie } })
      expect(response.statusCode).toBe(502)
      expect(response.json().message).toContain('ECONNREFUSED')
      const state = readState(dir2)
      expect(state.lastError).toContain('ECONNREFUSED')
      expect(state.lastSuccessAt).toBeNull()
    } finally {
      await app2.close()
    }
  })
})

describe('auth data upload service — single flight, scheduling and disabled states', () => {
  it('rejects a concurrent manual run with 409 and exposes running=true until the first finishes', async () => {
    const dir = tempDir()
    const { db } = seedSource(dir)
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const fake = fakeCasdon({ token: TOKEN, holdSnapshot: () => gate })
    const config = uploadConfig(dir)
    const app = await buildApp(config, db, { fetchImpl: fake.fetch, dataUpload: { initialDelayMs: 3_600_000 } })
    try {
      const cookie = await login(app, config)
      const first = app.inject({ method: 'POST', url: '/api/admin/data-upload/run', headers: { cookie } })
      await waitFor(() => fake.snapshotRequests === 1)
      const during = await app.inject({ method: 'GET', url: '/api/admin/data-upload/status', headers: { cookie } })
      expect(during.json().data.running).toBe(true)
      const second = await app.inject({ method: 'POST', url: '/api/admin/data-upload/run', headers: { cookie } })
      expect(second.statusCode).toBe(409)
      expect(second.json()).toEqual({ success: false, message: '上报正在进行中' })
      release()
      const finished = await first
      expect(finished.statusCode).toBe(200)
      expect(fake.snapshotRequests).toBe(1)
      expect(fake.archiveRequests).toBe(1)
      const after = await app.inject({ method: 'GET', url: '/api/admin/data-upload/status', headers: { cookie } })
      expect(after.json().data.running).toBe(false)
      const next = await app.inject({ method: 'POST', url: '/api/admin/data-upload/run', headers: { cookie } })
      expect(next.statusCode).toBe(200)
    } finally {
      release()
      await app.close()
    }
  })

  it('runs once shortly after start, repeats on the interval, unrefs the timer and stops on close', async () => {
    const dir = tempDir()
    const { db } = seedSource(dir)
    const fake = fakeCasdon({ token: TOKEN })
    const logs: string[] = []
    const service = new DataUploadService({
      database: db, dataDir: dir, config: { deploymentMode: 'normal', authDataUpload: { url: BASE_URL, token: TOKEN, intervalMinutes: 300 } },
      fetchImpl: fake.fetch, initialDelayMs: 10, intervalMs: 35, logger: { error: (...args) => logs.push(args.join(' ')) },
    })
    try {
      expect(service.status().nextScheduledAt).toBeNull()
      service.start()
      expect(service.status().nextScheduledAt).toMatch(ISO)
      const timer = (service as unknown as { timer: NodeJS.Timeout | null }).timer
      expect(timer).not.toBeNull()
      expect(timer!.hasRef()).toBe(false)
      await waitFor(() => fake.snapshotRequests >= 2 && !service.status().running && service.status().nextScheduledAt !== null, 3000)
      const afterTwo = service.status()
      expect(afterTwo.lastSuccessAt).toMatch(ISO)
      expect(afterTwo.nextScheduledAt).toMatch(ISO)
      service.close()
      const stoppedAt = fake.snapshotRequests
      expect(service.status().nextScheduledAt).toBeNull()
      await sleep(120)
      expect(fake.snapshotRequests).toBe(stoppedAt)
      expect(logs.join('\n')).not.toContain(TOKEN)
    } finally {
      service.close()
      db.close()
    }
  })

  it('records scheduled-run failures without crashing and retries on the next interval', async () => {
    const dir = tempDir()
    const { db } = seedSource(dir)
    let failFirst = true
    const fake = fakeCasdon({ token: TOKEN, onSnapshot: () => failFirst ? (failFirst = false, jsonResponse({ success: false, message: `boom Bearer ${TOKEN}` }, 500)) : null })
    const logs: string[] = []
    const service = new DataUploadService({
      database: db, dataDir: dir, config: { deploymentMode: 'normal', authDataUpload: { url: BASE_URL, token: TOKEN, intervalMinutes: 300 } },
      fetchImpl: fake.fetch, initialDelayMs: 5, intervalMs: 30, logger: { error: (...args) => logs.push(args.join(' ')) },
    })
    try {
      service.start()
      await waitFor(() => fake.snapshotRequests >= 2, 3000)
      await waitFor(() => service.status().lastSuccessAt !== null, 2000)
      expect(service.status().lastError).toBeNull()
      expect(logs.length).toBeGreaterThanOrEqual(1)
      expect(logs.join('\n')).toContain('定时上报失败')
      expect(logs.join('\n')).not.toContain(TOKEN)
    } finally {
      service.close()
      db.close()
    }
  })

  it('auto-runs after startup and cleans its timer on app close', async () => {
    const dir = tempDir()
    const { db } = seedSource(dir)
    const fake = fakeCasdon({ token: TOKEN })
    const config = uploadConfig(dir)
    const app = await buildApp(config, db, { fetchImpl: fake.fetch, dataUpload: { initialDelayMs: 10, intervalMs: 3_600_000 } })
    try {
      const cookie = await login(app, config)
      let status: Record<string, unknown> | undefined
      const started = Date.now()
      while (!status) {
        if (Date.now() - started > 4000) throw new Error('auto upload did not finish')
        const current = (await app.inject({ method: 'GET', url: '/api/admin/data-upload/status', headers: { cookie } })).json().data as Record<string, unknown>
        if (current.running === false && current.lastSuccessAt !== null && current.nextScheduledAt !== null) status = current
        else await sleep(10)
      }
      expect(fake.snapshotRequests).toBe(1)
      expect(status.lastSuccessAt).toMatch(ISO)
      expect(status.lastSnapshotId).toMatch(UUID)
      expect(status.nextScheduledAt).toMatch(ISO)
    } finally {
      await app.close()
    }
  })

  it('reports disabled state in normal mode without a url, and never schedules or writes a state file', async () => {
    const dir = tempDir()
    const { db } = seedSource(dir)
    const config = configFor(dir, { authDataUpload: { url: '', token: 'ignored-token', intervalMinutes: 300 } })
    const calls: string[] = []
    const app = await buildApp(config, db, {
      fetchImpl: (async (input: RequestInfo | URL) => { calls.push(String(input)); return jsonResponse({ success: true, data: {} }) }) as typeof fetch,
      dataUpload: { initialDelayMs: 5, intervalMs: 20 },
    })
    try {
      const cookie = await login(app, config)
      const status = await app.inject({ method: 'GET', url: '/api/admin/data-upload/status', headers: { cookie } })
      expect(status.json().data).toMatchObject({
        available: false, mirrorMode: false, configured: false, url: null, intervalMinutes: 300, running: false,
        lastAttemptAt: null, lastSuccessAt: null, lastError: null, nextScheduledAt: null, lastSnapshotId: null, archiveCount: 1,
      })
      expect(status.body).not.toContain('ignored-token')
      const run = await app.inject({ method: 'POST', url: '/api/admin/data-upload/run', headers: { cookie } })
      expect(run.statusCode).toBe(400)
      expect(run.json()).toEqual({ success: false, message: '未配置数据上报' })
      await sleep(60)
      expect(calls).toEqual([])
      expect(existsSync(statePath(dir))).toBe(false)
    } finally {
      await app.close()
    }
  })

  it('disables upload completely in mirror mode even when authDataUpload is configured', async () => {
    const dir = tempDir()
    const { db } = seedSource(dir)
    const fake = fakeCasdon({ token: TOKEN })
    const config = uploadConfig(dir, { deploymentMode: 'mirror' })
    const app = await buildApp(config, db, { fetchImpl: fake.fetch, dataUpload: { initialDelayMs: 5, intervalMs: 20 } })
    try {
      const cookie = await login(app, config)
      const status = await app.inject({ method: 'GET', url: '/api/admin/data-upload/status', headers: { cookie } })
      expect(status.statusCode).toBe(200)
      expect(status.json().data).toMatchObject({
        available: false, mirrorMode: true, configured: false, url: null, intervalMinutes: 300, running: false,
        lastAttemptAt: null, lastSuccessAt: null, lastError: null, nextScheduledAt: null, lastSnapshotId: null, archiveCount: 1,
      })
      const run = await app.inject({ method: 'POST', url: '/api/admin/data-upload/run', headers: { cookie } })
      expect(run.statusCode).toBe(400)
      expect(run.json()).toEqual({ success: false, message: '镜像模式已禁用数据上报' })
      await sleep(60)
      expect(fake.calls).toEqual([])
      expect(existsSync(statePath(dir))).toBe(false)
    } finally {
      await app.close()
    }
  })

  it('protects upload and mirror endpoints with the admin session', async () => {
    const dir = tempDir()
    const { db } = seedSource(dir)
    const config = configFor(dir)
    const app = await buildApp(config, db)
    try {
      for (const [method, url] of [
        ['GET', '/api/admin/data-upload/status'],
        ['POST', '/api/admin/data-upload/run'],
        ['GET', '/api/admin/mirror/status'],
        ['POST', '/api/admin/mirror/import'],
        ['POST', '/api/admin/mirror/preview'],
      ] as const) {
        const response = await app.inject({ method, url, payload: method === 'POST' && url.endsWith('/import') ? { previewId: 'x' } : undefined })
        expect(response.statusCode, `${method} ${url}`).toBe(401)
        expect(response.json()).toEqual({ success: false, message: '未登录或登录已失效' })
      }
      // Unknown previewId under a valid session is 404, and normal-mode preview is rejected with 400 (no upload).
      const cookie = await login(app, config)
      const importMissing = await app.inject({ method: 'POST', url: '/api/admin/mirror/import', headers: { cookie }, payload: { previewId: '11111111-2222-4333-8444-555555555555' } })
      expect(importMissing.statusCode).toBe(400)
      expect(importMissing.json()).toEqual({ success: false, message: '仅镜像模式支持数据导入' })
      const previewNormal = await app.inject({ method: 'POST', url: '/api/admin/mirror/preview', headers: { cookie, 'content-type': 'application/gzip' }, payload: Buffer.from('x') })
      expect(previewNormal.statusCode).toBe(400)
      expect(previewNormal.json()).toEqual({ success: false, message: '仅镜像模式支持数据导入' })
      const mirrorStatus = await app.inject({ method: 'GET', url: '/api/admin/mirror/status', headers: { cookie } })
      expect(mirrorStatus.json()).toEqual({ success: true, data: { mirrorMode: false, current: null, history: [] } })
    } finally {
      await app.close()
    }
  })
})
