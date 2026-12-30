import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { buildApp } from '../server/app.js'
import type { AppConfig } from '../server/config.js'
import { Database } from '../server/db/database.js'
import { AuthCodeRepository } from '../server/repositories/auth-code-repository.js'
import { AuditArchiveService, queryLogs } from '../server/services/audit-archive-service.js'
import { AuditService } from '../server/services/audit-service.js'
import { PidService } from '../server/services/pid-service.js'
import { ProductionCounterService } from '../server/services/production-counter-service.js'
import { RecordService } from '../server/services/record-service.js'
import { multipartBody } from './helpers/fixtures.js'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 })
})
function tempDir(prefix = 'auth-device-remarks-priority-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

/**
 * P1: local + cloud; P2: local + cloud; P3: no remark; CLOUD-ONLY: cloud remark without local row or auth code.
 * Effective remarks are therefore 云端一 / 云端二 / (empty), plus CLOUD-ONLY only in exports.
 */
function setup() {
  const dir = tempDir()
  const database = new Database(join(dir, 'auth-platform.db'), { dataDir: dir })
  const repo = new AuthCodeRepository(database)
  repo.create({ pid: 'P1', did: 'D1', license: 'L1', payload: {} })
  repo.create({ pid: 'P1', did: 'D2', license: 'L2', payload: {} })
  repo.create({ pid: 'P2', did: 'D3', license: 'L3', payload: {} })
  repo.create({ pid: 'P3', did: 'D4', license: 'L4', payload: {} })
  database.raw.prepare("UPDATE auth_codes SET status='assigned',assigned_mac='AA:BB:CC:DD:EE:01',assigned_at='2026-12-03 10:00:00' WHERE did='D1'").run()
  database.raw.prepare("INSERT INTO pid_metadata(pid,remark,updated_at) VALUES('P1','本地旧名','2026-12-01 01:00:00')").run()
  database.raw.prepare("INSERT INTO pid_metadata(pid,remark,updated_at) VALUES('P2','本地二','2026-12-01 02:00:00')").run()
  database.raw.prepare("INSERT INTO cloud_pid_remarks(pid,remark,updated_at) VALUES('P1','云端一','2026-12-02 03:00:00')").run()
  database.raw.prepare("INSERT INTO cloud_pid_remarks(pid,remark,updated_at) VALUES('P2','云端二','2026-12-02 04:00:00')").run()
  database.raw.prepare("INSERT INTO cloud_pid_remarks(pid,remark,updated_at) VALUES('CLOUD-ONLY','仅云端','2026-12-02 05:00:00')").run()
  database.raw.prepare("INSERT INTO production_counters(pid,count,target_count,note,active,started_at,updated_at) VALUES('P1',2,10,'白班',1,'2026-12-01 08:00:00','2026-12-01 08:00:00')").run()
  database.raw.prepare("INSERT INTO production_counters(pid,count,target_count,note,active,started_at,updated_at) VALUES('P2',1,10,'夜班',1,'2026-12-01 08:00:00','2026-12-01 08:00:00')").run()
  database.raw.prepare("INSERT INTO audit_logs(action,entity_type,pid,did,message,created_at) VALUES('created','auth_code','P1','D1','P1 当前操作','2026-12-10 10:00:00')").run()
  database.raw.prepare("INSERT INTO audit_logs(action,entity_type,pid,did,message,created_at) VALUES('created','auth_code','P2','D3','P2 当前操作','2026-12-10 11:00:00')").run()
  const audit = new AuditService(database)
  const pids = new PidService(database, audit)
  const counters = new ProductionCounterService(database, audit)
  const archives = new AuditArchiveService(database, dir)
  const records = new RecordService(database, archives, repo)
  return { dir, database, repo, audit, pids, counters, archives, records }
}

describe('cloud-first remarks — PID list, options and search', () => {
  it('lists cloud > local > empty with remarkSource and searches the effective remark only', () => {
    const { database, pids } = setup()
    try {
      const listed = pids.list({ page: 1, pageSize: 20, search: '' })
      expect(listed.total).toBe(3)
      expect(listed.items).toMatchObject([
        { pid: 'P1', remark: '云端一', remarkSource: 'cloud', remarkUpdatedAt: '2026-12-02 03:00:00' },
        { pid: 'P2', remark: '云端二', remarkSource: 'cloud', remarkUpdatedAt: '2026-12-02 04:00:00' },
        { pid: 'P3', remark: '', remarkSource: 'none', remarkUpdatedAt: null },
      ])
      // Search matches cloud remarks; a local remark shadowed by the cloud row is not searchable.
      expect(pids.list({ page: 1, pageSize: 20, search: '云端一' }).items.map((item: { pid: string }) => item.pid)).toEqual(['P1'])
      expect(pids.list({ page: 1, pageSize: 20, search: '本地旧名' }).items).toEqual([])
      expect(pids.list({ page: 1, pageSize: 20, search: 'P3' }).items.map((item: { pid: string }) => item.pid)).toEqual(['P3'])
      expect(pids.options()).toEqual([
        { pid: 'P1', remark: '云端一' },
        { pid: 'P2', remark: '云端二' },
        { pid: 'P3', remark: '' },
      ])
    } finally {
      database.close()
    }
  })

  it('falls back to local remarks (and then empty) once cloud rows are removed', () => {
    const { database, pids } = setup()
    try {
      database.raw.prepare("DELETE FROM cloud_pid_remarks WHERE pid IN ('P1','P2')").run()
      expect(pids.list({ page: 1, pageSize: 20, search: '' }).items).toMatchObject([
        { pid: 'P1', remark: '本地旧名', remarkSource: 'local', remarkUpdatedAt: '2026-12-01 01:00:00' },
        { pid: 'P2', remark: '本地二', remarkSource: 'local', remarkUpdatedAt: '2026-12-01 02:00:00' },
        { pid: 'P3', remark: '', remarkSource: 'none', remarkUpdatedAt: null },
      ])
      expect(pids.list({ page: 1, pageSize: 20, search: '云端一' }).items).toEqual([])
      expect(pids.list({ page: 1, pageSize: 20, search: '本地旧名' }).items.map((item: { pid: string }) => item.pid)).toEqual(['P1'])
      expect(pids.options()).toEqual([
        { pid: 'P1', remark: '本地旧名' },
        { pid: 'P2', remark: '本地二' },
        { pid: 'P3', remark: '' },
      ])
    } finally {
      database.close()
    }
  })
})

describe('cloud-first remarks — auth code reads, facets, counters and records', () => {
  it('uses the effective remark in all auth code queries and allocation facets', () => {
    const { database, repo } = setup()
    try {
      expect(repo.list({ page: 1, pageSize: 20, pid: 'P1' }).items.map((item) => item.pidRemark)).toEqual(['云端一', '云端一'])
      expect(repo.listAllocations({ page: 1, pageSize: 20 }).items).toMatchObject([{ pid: 'P1', pidRemark: '云端一' }])
      expect(repo.listAllocationPage({ page: 1, pageSize: 20 }).items).toMatchObject([{ pid: 'P1', pidRemark: '云端一' }])
      expect(repo.listAllocationsForExport({}).map((item) => item.pidRemark)).toEqual(['云端一'])
      expect(repo.allocationFacets().pids).toEqual([
        { pid: 'P1', remark: '云端一' },
        { pid: 'P2', remark: '云端二' },
        { pid: 'P3', remark: '' },
      ])
      // Local fallback after the cloud rows are removed.
      database.raw.prepare('DELETE FROM cloud_pid_remarks').run()
      expect(repo.list({ page: 1, pageSize: 20, pid: 'P1' }).items.map((item) => item.pidRemark)).toEqual(['本地旧名', '本地旧名'])
      expect(repo.listAllocationsForExport({}).map((item) => item.pidRemark)).toEqual(['本地旧名'])
      expect(repo.allocationFacets().pids).toEqual([
        { pid: 'P1', remark: '本地旧名' },
        { pid: 'P2', remark: '本地二' },
        { pid: 'P3', remark: '' },
      ])
    } finally {
      database.close()
    }
  })

  it('uses the effective remark for production counter list/get/start summaries', () => {
    const { database, counters } = setup()
    try {
      expect(counters.list().map((item: { pid: string; remark: string }) => [item.pid, item.remark])).toEqual([
        ['P1', '云端一'],
        ['P2', '云端二'],
      ])
      expect(counters.activeSummary().map((item: { pid: string; remark: string }) => [item.pid, item.remark])).toEqual([
        ['P1', '云端一'],
        ['P2', '云端二'],
      ])
      // start() returns the counter through get() after inserting it.
      expect(counters.start('P3', 3, '临时')).toMatchObject({ pid: 'P3', remark: '' })
      database.raw.prepare("INSERT INTO cloud_pid_remarks(pid,remark,updated_at) VALUES('P3','云端三','2026-12-02 06:00:00')").run()
      expect(counters.list().find((item: { pid: string }) => item.pid === 'P3')).toMatchObject({ remark: '云端三' })
      database.raw.prepare('DELETE FROM cloud_pid_remarks').run()
      expect(counters.list().map((item: { pid: string; remark: string }) => [item.pid, item.remark])).toEqual([
        ['P1', '本地旧名'],
        ['P2', '本地二'],
        ['P3', ''],
      ])
    } finally {
      database.close()
    }
  })

  it('uses the effective remark in live operation records (join/return/search) while archived rows keep their stored snapshot', () => {
    const { dir, database, archives, records } = setup()
    try {
      const live = records.logs({ page: 1, pageSize: 50 })
      const liveP1 = live.items.find((item: { kind: string; pid: string | null }) => item.kind === 'audit' && item.pid === 'P1')!
      const liveP2 = live.items.find((item: { kind: string; pid: string | null }) => item.kind === 'audit' && item.pid === 'P2')!
      expect(liveP1.pidRemark).toBe('云端一')
      expect(liveP2.pidRemark).toBe('云端二')
      expect(records.logs({ page: 1, pageSize: 50, search: '云端一' }).items.some((item) => item.pid === 'P1')).toBe(true)
      expect(records.logs({ page: 1, pageSize: 50, search: '本地旧名' }).items).toEqual([])
      expect(records.allLogs({}).filter((item) => item.kind === 'audit' && item.pid === 'P1')[0]?.pidRemark).toBe('云端一')

      // Old row archived while "云端一" is effective: the archive stores that historical value.
      database.raw.prepare("INSERT INTO audit_logs(action,entity_type,pid,did,message,created_at) VALUES('assigned','auth_code','P1','D1','P1 历史分配','2026-01-15 10:00:00')").run()
      const outcome = archives.archive(new Date('2026-04-20T00:00:00Z'))
      expect(outcome.archived).toBe(1)
      const archiveDb = new DatabaseSync(join(dir, 'audit-archives', 'audit-2026-01.db'), { readOnly: true })
      try {
        expect(archiveDb.prepare("SELECT pid,pid_remark,message FROM audit_logs WHERE message='P1 历史分配'").get()).toEqual({
          pid: 'P1', pid_remark: '云端一', message: 'P1 历史分配',
        })
        // Archived reads (archived=true) never re-join live remarks; live reads use the current effective value.
        expect(queryLogs(archiveDb, 50, 'all', '', true)[0]).toMatchObject({ pid: 'P1', pidRemark: '云端一', message: 'P1 历史分配' })
      } finally {
        archiveDb.close()
      }
      expect(archives.list('audit-2026-01.db', 50, 'all', '')[0]).toMatchObject({ pid: 'P1', pidRemark: '云端一', message: 'P1 历史分配' })

      // Cloud and local remarks change afterwards: archive keeps its snapshot, live reads follow the view.
      database.raw.prepare("UPDATE cloud_pid_remarks SET remark='云端一（新）' WHERE pid='P1'").run()
      database.raw.prepare("UPDATE pid_metadata SET remark='本地新' WHERE pid='P1'").run()
      expect(queryLogs(database.raw, 50, 'all', '', false).find((row: { pid: string | null; message: string }) => row.pid === 'P1' && row.message === 'P1 当前操作')).toMatchObject({ pidRemark: '云端一（新）' })
      expect(archives.list('audit-2026-01.db', 50, 'all', '')[0]).toMatchObject({ pid: 'P1', pidRemark: '云端一', message: 'P1 历史分配' })
      expect(records.logs({ page: 1, pageSize: 50 }).items.find((item) => item.pid === 'P1')?.pidRemark).toBe('云端一（新）')
    } finally {
      database.close()
    }
  })
})

describe('cloud-first remarks — export, update and import semantics', () => {
  it('exports effective remarks sorted case-insensitively and includes cloud-only PIDs; no cloud matches the legacy local export', () => {
    const { database, pids } = setup()
    try {
      expect(JSON.parse(pids.exportRemarks().toString())).toEqual([
        { pid: 'CLOUD-ONLY', remark: '仅云端' },
        { pid: 'P1', remark: '云端一' },
        { pid: 'P2', remark: '云端二' },
      ])
      database.raw.prepare('DELETE FROM cloud_pid_remarks').run()
      expect(JSON.parse(pids.exportRemarks().toString())).toEqual([
        { pid: 'P1', remark: '本地旧名' },
        { pid: 'P2', remark: '本地二' },
      ])
    } finally {
      database.close()
    }
  })

  it('saves updateRemark to pid_metadata only and returns the effective remark/source plus localRemark', () => {
    const { database, pids, audit } = setup()
    try {
      expect(pids.updateRemark('P1', ' 本地新 ')).toEqual({ pid: 'P1', remark: '云端一', remarkSource: 'cloud', localRemark: '本地新' })
      expect(database.raw.prepare("SELECT remark FROM pid_metadata WHERE pid='P1'").get()).toEqual({ remark: '本地新' })
      expect(database.raw.prepare("SELECT remark FROM cloud_pid_remarks WHERE pid='P1'").get()).toEqual({ remark: '云端一' })
      // Audit still records the LOCAL before/after values.
      expect(audit.list(1, 'updated')[0]).toMatchObject({ action: 'updated', entityType: 'pid', pid: 'P1', message: '更新 PID 产品备注' })
      expect(JSON.parse(String((audit.list(1, 'updated')[0] as { snapshotJson: string }).snapshotJson))).toEqual({ before: '本地旧名', after: '本地新' })

      // A cloud-only PID still returns the cloud value; the local fallback is stored for later.
      expect(pids.updateRemark('CLOUD-ONLY', '本地补充')).toEqual({ pid: 'CLOUD-ONLY', remark: '仅云端', remarkSource: 'cloud', localRemark: '本地补充' })
      expect(database.raw.prepare("SELECT remark FROM pid_metadata WHERE pid='CLOUD-ONLY'").get()).toEqual({ remark: '本地补充' })
      expect(database.raw.prepare("SELECT remark FROM effective_pid_remarks WHERE pid='CLOUD-ONLY'").get()).toEqual({ remark: '仅云端' })

      // No cloud row: effective value is the freshly stored local remark.
      expect(pids.updateRemark('P3', 'P3 本地')).toEqual({ pid: 'P3', remark: 'P3 本地', remarkSource: 'local', localRemark: 'P3 本地' })
      database.raw.prepare("DELETE FROM cloud_pid_remarks WHERE pid='P2'").run()
      expect(pids.updateRemark('P2', '本地二（新）')).toEqual({ pid: 'P2', remark: '本地二（新）', remarkSource: 'local', localRemark: '本地二（新）' })
      expect(pids.list({ page: 1, pageSize: 20, search: '' }).items).toMatchObject([
        { pid: 'P1', remark: '云端一', remarkSource: 'cloud' },
        { pid: 'P2', remark: '本地二（新）', remarkSource: 'local' },
        { pid: 'P3', remark: 'P3 本地', remarkSource: 'local' },
      ])
      // Clearing the local fallback still saves an empty local row; the effective value follows the cloud row.
      expect(pids.updateRemark('P1', '')).toEqual({ pid: 'P1', remark: '云端一', remarkSource: 'cloud', localRemark: '' })
    } finally {
      database.close()
    }
  })

  it('imports only into local remarks and reports cloudOverridden only when imported PIDs have cloud remarks', () => {
    const { database, pids } = setup()
    try {
      const imported = pids.importRemarks(Buffer.from(JSON.stringify([
        { pid: 'P1', remark: '导入一' },
        { pid: 'P2', remark: '导入二' },
        { pid: 'P3', remark: '导入三' },
        { pid: 'CLOUD-ONLY', remark: '导入四' },
      ])))
      expect(imported).toEqual({ total: 4, created: 2, updated: 2, unchanged: 0, cloudOverridden: 3 })
      // Local values are stored, but the effective view keeps the cloud values for shadowed PIDs.
      expect(database.raw.prepare('SELECT pid,remark FROM pid_metadata ORDER BY pid').all()).toEqual([
        { pid: 'CLOUD-ONLY', remark: '导入四' },
        { pid: 'P1', remark: '导入一' },
        { pid: 'P2', remark: '导入二' },
        { pid: 'P3', remark: '导入三' },
      ])
      expect(pids.options()).toEqual([
        { pid: 'P1', remark: '云端一' },
        { pid: 'P2', remark: '云端二' },
        { pid: 'P3', remark: '导入三' },
      ])
      expect(database.raw.prepare("SELECT remark,source FROM effective_pid_remarks WHERE pid='CLOUD-ONLY'").get()).toEqual({ remark: '仅云端', source: 'cloud' })

      // No imported PID is shadowed → the legacy exact shape without cloudOverridden.
      const plain = pids.importRemarks(Buffer.from(JSON.stringify([{ pid: 'P3', remark: '导入三' }])))
      expect(plain).toEqual({ total: 1, created: 0, updated: 0, unchanged: 1 })
      expect(Object.keys(plain).sort()).toEqual(['created', 'total', 'unchanged', 'updated'])
      // An unchanged cloud-shadowed local value still counts as cloud-overridden.
      expect(pids.importRemarks(Buffer.from(JSON.stringify([{ pid: 'P1', remark: '导入一' }])))).toEqual({
        total: 1, created: 0, updated: 0, unchanged: 1, cloudOverridden: 1,
      })
      // With no cloud rows at all the result keeps the legacy shape.
      database.raw.prepare('DELETE FROM cloud_pid_remarks').run()
      expect(pids.importRemarks(Buffer.from(JSON.stringify([{ pid: 'P3', remark: '再导入' }])))).toEqual({
        total: 1, created: 0, updated: 1, unchanged: 0,
      })
    } finally {
      database.close()
    }
  })

  it('exposes the new fields through the PID admin API, import toast source and export endpoint', async () => {
    const { dir, database } = setup()
    const config: AppConfig = {
      appName: 'test', host: '127.0.0.1', port: 8080, adminUser: 'admin', adminPassword: 'secret', operationPassword: 'operation-secret',
      dataDir: dir, databasePath: join(dir, 'auth-platform.db'), publicDir: join(dir, 'public'), timeZone: 'Asia/Shanghai',
    }
    const app = await buildApp(config, database)
    try {
      const login = await app.inject({ method: 'POST', url: '/api/admin/login', payload: { username: 'admin', password: 'secret' } })
      const cookie = login.headers['set-cookie'] as string
      const list = await app.inject({ method: 'GET', url: '/api/admin/pids?page=1&pageSize=20', headers: { cookie } })
      expect(list.json().data.items).toMatchObject([
        { pid: 'P1', remark: '云端一', remarkSource: 'cloud' },
        { pid: 'P2', remark: '云端二', remarkSource: 'cloud' },
        { pid: 'P3', remark: '', remarkSource: 'none' },
      ])
      const searched = await app.inject({ method: 'GET', url: '/api/admin/pids?page=1&pageSize=20&search=' + encodeURIComponent('云端二'), headers: { cookie } })
      expect(searched.json().data.items.map((item: { pid: string }) => item.pid)).toEqual(['P2'])
      const options = await app.inject({ method: 'GET', url: '/api/admin/pids/options', headers: { cookie } })
      expect(options.json().data).toEqual([
        { pid: 'P1', remark: '云端一' },
        { pid: 'P2', remark: '云端二' },
        { pid: 'P3', remark: '' },
      ])

      const updated = await app.inject({ method: 'PUT', url: '/api/admin/pids/P1/remark', headers: { cookie }, payload: { remark: '新本地' } })
      expect(updated.statusCode).toBe(200)
      expect(updated.json()).toEqual({ success: true, data: { pid: 'P1', remark: '云端一', remarkSource: 'cloud', localRemark: '新本地' } })
      const updatedLocal = await app.inject({ method: 'PUT', url: '/api/admin/pids/P3/remark', headers: { cookie }, payload: { remark: 'P3 新本地' } })
      expect(updatedLocal.json().data).toEqual({ pid: 'P3', remark: 'P3 新本地', remarkSource: 'local', localRemark: 'P3 新本地' })

      const multipart = multipartBody({}, {
        name: 'remarks.json',
        buffer: Buffer.from(JSON.stringify([{ pid: 'P1', remark: '导入本地' }, { pid: 'CLOUD-ONLY', remark: '导入云端' }])),
        field: 'file',
      })
      const importedResp = await app.inject({ method: 'POST', url: '/api/admin/pids/remarks/import', headers: { cookie, ...multipart.headers }, payload: multipart.payload })
      expect(importedResp.statusCode).toBe(200)
      expect(importedResp.json().data).toEqual({ total: 2, created: 1, updated: 1, unchanged: 0, cloudOverridden: 2 })

      const codes = await app.inject({ method: 'GET', url: '/api/admin/codes?pid=P1', headers: { cookie } })
      expect(codes.json().data.items.map((item: { pidRemark: string }) => item.pidRemark)).toEqual(['云端一', '云端一'])
      const exported = await app.inject({ method: 'GET', url: '/api/admin/exports/pid-remarks', headers: { cookie } })
      expect(exported.statusCode).toBe(200)
      expect(JSON.parse(exported.body)).toEqual([
        { pid: 'CLOUD-ONLY', remark: '仅云端' },
        { pid: 'P1', remark: '云端一' },
        { pid: 'P2', remark: '云端二' },
        { pid: 'P3', remark: 'P3 新本地' },
      ])
    } finally {
      await app.close()
    }
  })
})
