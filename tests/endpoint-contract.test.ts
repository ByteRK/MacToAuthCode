import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildApp } from '../server/app.js'
import type { AppConfig } from '../server/config.js'
import { Database } from '../server/db/database.js'
import { AuthCodeRepository } from '../server/repositories/auth-code-repository.js'
import { multipartBody } from './helpers/fixtures.js'

/**
 * Frozen-boundary contract tests.
 *
 * `POST/OPTIONS /api/device/authorize` and `GET /healthz` are compatibility surfaces for already
 * deployed devices; `server/app.ts` keeps their original route lines and helpers untouched. These
 * tests complement `device-api.test.ts` by pinning every accepted encoding, override rule, error
 * body/key set, CORS header set and the exact health response, so a future refactor cannot drift
 * silently. The expectations were captured from the baseline implementation (git 759647f +
 * existing tests) before the import-ledger work; no device behavior was changed.
 */

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'POST, OPTIONS',
  'access-control-allow-headers': 'Content-Type, Authorization',
  'access-control-max-age': '86400',
}

interface DeviceData {
  pid: string
  mac: string
  display_code: string
  payload: Record<string, string>
  assigned_at: string
  source_batch: string | null
  mode: 'assigned' | 'reused'
}

describe('frozen device/health endpoint contract', () => {
  let dir: string
  let config: AppConfig
  let db: Database
  let repo: AuthCodeRepository
  let app: Awaited<ReturnType<typeof buildApp>>

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'auth-endpoint-contract-'))
    config = { appName: 'test', host: '127.0.0.1', port: 8080, adminUser: 'admin', adminPassword: 'secret', operationPassword: 'operation-secret', dataDir: dir, databasePath: join(dir, 'db.sqlite'), publicDir: join(dir, 'public'), timeZone: 'Asia/Shanghai' }
    db = new Database(config.databasePath, { dataDir: dir })
    repo = new AuthCodeRepository(db)
    app = await buildApp(config, db)
  })
  afterEach(async () => {
    await app.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })

  const seed = (pid: string, did: string, sourceBatch: string | null = 'BATCH-CONTRACT', extra: Record<string, string> = {}) =>
    repo.create({ pid, did, license: `LIC-${did}`, payload: extra, sourceBatch })

  const authorize = async (pid: string, mac: string, override: Record<string, unknown> = {}) => {
    const response = await app.inject({ method: 'POST', url: '/api/device/authorize', headers: { 'content-type': 'application/json' }, payload: JSON.stringify({ mac, pid, ...override }) })
    return response
  }

  it('keeps GET /healthz byte-exact and outside CORS/admin auth', async () => {
    const response = await app.inject({ method: 'GET', url: '/healthz' })
    expect(response.statusCode).toBe(200)
    expect(response.body).toBe('{"success":true,"message":"ok"}')
    expect(response.json()).toEqual({ success: true, message: 'ok' })
    expect(Object.keys(response.json())).toEqual(['success', 'message'])
    expect(response.headers['content-type']).toBe('application/json; charset=utf-8')
    expect(response.headers['access-control-allow-origin']).toBeUndefined()
    expect(response.headers['set-cookie']).toBeUndefined()
    // non-device admin failures also stay outside the device CORS hook
    const admin = await app.inject({ method: 'GET', url: '/api/admin/session' })
    expect(admin.statusCode).toBe(401)
    expect(admin.json()).toEqual({ success: false, message: '未登录或登录已失效' })
    expect(admin.headers['access-control-allow-origin']).toBeUndefined()
  })

  it('locks the JSON success envelope, key sets, MAC normalization, payload merge and reused-request behavior', async () => {
    seed('C-JSON', 'D-JSON', 'BATCH-JSON', { extra: 'value', model: 'M' })
    const first = await authorize('C-JSON', 'aa-bb-cc-11-22-33')
    expect(first.statusCode).toBe(200)
    expect(first.headers['content-type']).toBe('application/json; charset=utf-8')
    expect(first.headers['access-control-allow-origin']).toBe('*')
    const body = first.json()
    expect(Object.keys(body).sort()).toEqual(['data', 'message', 'success'])
    expect(body).toMatchObject({ success: true, message: '授权码分配成功' })
    expect(Object.keys(body.data).sort()).toEqual(['assigned_at', 'display_code', 'mac', 'mode', 'payload', 'pid', 'source_batch'])
    expect(body.data).toMatchObject({
      pid: 'C-JSON', mac: 'AA:BB:CC:11:22:33', display_code: 'D-JSON', source_batch: 'BATCH-JSON', mode: 'assigned',
      payload: { did: 'D-JSON', license: 'LIC-D-JSON', extra: 'value', model: 'M' },
    })
    expect(Object.keys(body.data.payload).sort()).toEqual(['did', 'extra', 'license', 'model'])
    expect(body.data.assigned_at).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)

    // Same PID+MAC in another formatting returns the stored record unchanged (FIFO inventory is not consumed again).
    seed('C-JSON', 'D-JSON-NEXT')
    const repeated = await authorize('C-JSON', 'AA:BB:CC:11:22:33')
    expect(repeated.statusCode).toBe(200)
    const repeatedBody = repeated.json()
    expect(Object.keys(repeatedBody).sort()).toEqual(['data', 'message', 'success'])
    expect(Object.keys(repeatedBody.data).sort()).toEqual(['assigned_at', 'display_code', 'mac', 'mode', 'payload', 'pid', 'source_batch'])
    expect(repeatedBody).toMatchObject({ success: true, message: '授权码已存在，返回原结果', data: { display_code: 'D-JSON', mac: 'AA:BB:CC:11:22:33', mode: 'reused', source_batch: 'BATCH-JSON' } })
    expect(repeatedBody.data.assigned_at).toBe(body.data.assigned_at)
    expect(repo.findByPidDid('C-JSON', 'D-JSON-NEXT')?.status).toBe('available')
    expect((db.raw.prepare("SELECT COUNT(*) count FROM audit_logs WHERE action IN ('assigned','reused')").get() as { count: number }).count).toBe(2)
  })

  it('accepts urlencoded form, multipart, query-only and mixed query/body requests with body precedence', async () => {
    seed('C-FORM', 'D-FORM', 'BATCH-FORM', { extra: 'form' })
    const form = await app.inject({ method: 'POST', url: '/api/device/authorize', headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: 'mac=00%3A00%3A00%3A00%3A00%3A21&pid=C-FORM' })
    expect(form.statusCode).toBe(200)
    expect(form.json().data).toMatchObject({ pid: 'C-FORM', mac: '00:00:00:00:00:21', display_code: 'D-FORM', mode: 'assigned', payload: { did: 'D-FORM', license: 'LIC-D-FORM', extra: 'form' } })
    expect(form.headers['access-control-allow-origin']).toBe('*')

    seed('C-MULTI', 'D-MULTI', 'BATCH-MULTI', { extra: 'multi' })
    const multipart = multipartBody({ mac: '00:00:00:00:00:22', pid: 'C-MULTI' }, { name: 'ignored.bin', buffer: Buffer.from('binary'), field: 'upload' })
    const multi = await app.inject({ method: 'POST', url: '/api/device/authorize', headers: multiPartHeaders(multipart.headers), payload: multipart.payload })
    expect(multi.statusCode).toBe(200)
    expect(multi.json().data).toMatchObject({ pid: 'C-MULTI', mac: '00:00:00:00:00:22', display_code: 'D-MULTI', mode: 'assigned', source_batch: 'BATCH-MULTI' })

    seed('C-QUERY', 'D-QUERY', 'BATCH-QUERY')
    const query = await app.inject({ method: 'POST', url: '/api/device/authorize?mac=00:00:00:00:00:23&pid=C-QUERY' })
    expect(query.statusCode).toBe(200)
    expect(query.json().data).toMatchObject({ pid: 'C-QUERY', mac: '00:00:00:00:00:23', display_code: 'D-QUERY', mode: 'assigned', source_batch: 'BATCH-QUERY' })

    // JSON body fields override query fields (both mac and pid).
    seed('C-OVERRIDE-Q', 'D-OVERRIDE-Q', 'BATCH-Q')
    seed('C-OVERRIDE-B', 'D-OVERRIDE-B', 'BATCH-B')
    const jsonOverride = await app.inject({ method: 'POST', url: '/api/device/authorize?mac=not-a-mac&pid=C-OVERRIDE-Q', headers: { 'content-type': 'application/json' }, payload: JSON.stringify({ mac: '00:00:00:00:00:24', pid: 'C-OVERRIDE-B' }) })
    expect(jsonOverride.statusCode).toBe(200)
    expect(jsonOverride.json().data).toMatchObject({ pid: 'C-OVERRIDE-B', display_code: 'D-OVERRIDE-B', mode: 'assigned' })
    expect(repo.findByPidDid('C-OVERRIDE-Q', 'D-OVERRIDE-Q')?.status).toBe('available')

    // Form body pid overrides the query pid while the query mac is inherited.
    seed('C-FORMQ', 'D-FORMQ')
    seed('C-FORMB', 'D-FORMB')
    const formOverride = await app.inject({ method: 'POST', url: '/api/device/authorize?mac=00:00:00:00:00:25&pid=C-FORMQ', headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: 'pid=C-FORMB' })
    expect(formOverride.statusCode).toBe(200)
    expect(formOverride.json().data).toMatchObject({ pid: 'C-FORMB', mac: '00:00:00:00:00:25', display_code: 'D-FORMB' })
    expect(repo.findByPidDid('C-FORMQ', 'D-FORMQ')?.status).toBe('available')

    // Multipart body fields override query fields too.
    seed('C-MULTIQ', 'D-MULTIQ')
    seed('C-MULTIB', 'D-MULTIB')
    const multiOverrideBody = multipartBody({ mac: '00:00:00:00:00:26', pid: 'C-MULTIB' })
    const multiOverride = await app.inject({ method: 'POST', url: '/api/device/authorize?pid=C-MULTIQ', headers: multiPartHeaders(multiOverrideBody.headers), payload: multiOverrideBody.payload })
    expect(multiOverride.statusCode).toBe(200)
    expect(multiOverride.json().data).toMatchObject({ pid: 'C-MULTIB', mac: '00:00:00:00:00:26', display_code: 'D-MULTIB' })
  })

  it('accepts key-value text, plain-text JSON, XML and nonstandard-content-type JSON', async () => {
    seed('C-TEXT', 'D-TEXT', 'BATCH-TEXT', { extra: 'text' })
    const text = await app.inject({ method: 'POST', url: '/api/device/authorize', headers: { 'content-type': 'text/plain' }, payload: 'mac: 00:00:00:00:00:31\npid: C-TEXT' })
    expect(text.statusCode).toBe(200)
    expect(text.json().data).toMatchObject({ pid: 'C-TEXT', mac: '00:00:00:00:00:31', display_code: 'D-TEXT', mode: 'assigned' })
    expect(text.headers['access-control-allow-origin']).toBe('*')

    seed('C-TEXTJSON', 'D-TEXTJSON')
    const textJson = await app.inject({ method: 'POST', url: '/api/device/authorize', headers: { 'content-type': 'text/plain' }, payload: '{"mac":"00:00:00:00:00:32","pid":"C-TEXTJSON"}' })
    expect(textJson.statusCode).toBe(200)
    expect(textJson.json().data).toMatchObject({ pid: 'C-TEXTJSON', mac: '00:00:00:00:00:32', display_code: 'D-TEXTJSON' })

    seed('C-XML', 'D-XML', 'BATCH-XML')
    const xml = await app.inject({ method: 'POST', url: '/api/device/authorize', headers: { 'content-type': 'application/xml' }, payload: '<?xml version="1.0"?><request><mac>00:00:00:00:00:33</mac><pid>C-XML</pid></request>' })
    expect(xml.statusCode).toBe(200)
    expect(xml.json().data).toMatchObject({ pid: 'C-XML', mac: '00:00:00:00:00:33', display_code: 'D-XML', source_batch: 'BATCH-XML' })

    seed('C-OCTET', 'D-OCTET')
    const octet = await app.inject({ method: 'POST', url: '/api/device/authorize', headers: { 'content-type': 'application/octet-stream' }, payload: '{"mac":"00:00:00:00:00:34","pid":"C-OCTET"}' })
    expect(octet.statusCode).toBe(200)
    expect(octet.json().data).toMatchObject({ pid: 'C-OCTET', mac: '00:00:00:00:00:34', display_code: 'D-OCTET' })

    seed('C-CUSTOM', 'D-CUSTOM')
    const custom = await app.inject({ method: 'POST', url: '/api/device/authorize', headers: { 'content-type': 'application/x-embedded-client' }, payload: 'mac=00:00:00:00:00:35&pid=C-CUSTOM' })
    expect(custom.statusCode).toBe(200)
    expect(custom.json().data).toMatchObject({ pid: 'C-CUSTOM', display_code: 'D-CUSTOM' })

    // Plain text with key=value lines is also understood.
    seed('C-EQ', 'D-EQ')
    const equals = await app.inject({ method: 'POST', url: '/api/device/authorize', headers: { 'content-type': 'text/plain' }, payload: 'pid=C-EQ&mac=00:00:00:00:00:36' })
    expect(equals.statusCode).toBe(200)
    expect(equals.json().data).toMatchObject({ pid: 'C-EQ', display_code: 'D-EQ' })
  })

  it('locks error statuses, exact messages, key sets and CORS headers for every validation/rejection path', async () => {
    const expectError = (response: Awaited<ReturnType<typeof app.inject>>, status: number, message: string, keys: string[]) => {
      expect(response.statusCode).toBe(status)
      const body = response.json()
      expect(body.message).toBe(message)
      expect(Object.keys(body).sort()).toEqual(keys)
      for (const [header, value] of Object.entries(CORS)) expect(response.headers[header], header).toBe(value)
      expect(response.headers['content-type']).toBe('application/json; charset=utf-8')
      return body
    }
    // Missing / invalid fields: 400 with only {success,message}.
    expectError(await authorize('P-ANY', ''), 400, '请求体缺少 mac 字段', ['message', 'success'])
    expectError(await authorize('P-ANY', '00:00:00:00:00:41', { pid: '' }), 400, '请求体缺少 pid 字段', ['message', 'success'])
    const invalidMac = await authorize('P-ANY', 'not-a-mac')
    expectError(invalidMac, 400, 'MAC 地址格式不正确', ['message', 'success'])
    // Empty POST (no query/body) → missing mac first.
    const empty = await app.inject({ method: 'POST', url: '/api/device/authorize' })
    expectError(empty, 400, '请求体缺少 mac 字段', ['message', 'success'])

    // Exhaustion (unknown PID or no available codes): 409 + legacy data{pid,mac}.
    const exhausted = await authorize('NO-SUCH-PID', '00:00:00:00:00:42')
    const exhaustedBody = expectError(exhausted, 409, '当前没有可分配的授权码', ['data', 'message', 'success'])
    expect(exhaustedBody.data).toEqual({ pid: 'NO-SUCH-PID', mac: '00:00:00:00:00:42' })
    expect(Object.keys(exhaustedBody.data).sort()).toEqual(['mac', 'pid'])

    // Stopped distribution: 409 with the same envelope/data shape.
    seed('C-STOPPED', 'D-STOPPED')
    const login = await app.inject({ method: 'POST', url: '/api/admin/login', payload: { username: 'admin', password: 'secret' } })
    const stopped = await app.inject({ method: 'PUT', url: '/api/admin/pids/C-STOPPED/distribution', headers: { cookie: login.headers['set-cookie'] as string }, payload: { active: false } })
    expect(stopped.statusCode).toBe(200)
    const stopResponse = await authorize('C-STOPPED', '00:00:00:00:00:43')
    const stopBody = expectError(stopResponse, 409, '该 PID 已停止授权码分发', ['data', 'message', 'success'])
    expect(stopBody.data).toEqual({ pid: 'C-STOPPED', mac: '00:00:00:00:00:43' })
    expect(repo.findByPidDid('C-STOPPED', 'D-STOPPED')?.status).toBe('available')
  })

  it('locks the CORS preflight response and verifies CORS headers are present on device POST and absent elsewhere', async () => {
    const preflight = await app.inject({ method: 'OPTIONS', url: '/api/device/authorize', headers: { origin: 'http://device.local', 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type' } })
    expect(preflight.statusCode).toBe(204)
    expect(preflight.body).toBe('')
    for (const [header, value] of Object.entries(CORS)) expect(preflight.headers[header], header).toBe(value)
    expect(preflight.headers['content-type']).toBeUndefined()

    seed('C-CORS', 'D-CORS')
    const success = await authorize('C-CORS', '00:00:00:00:00:51')
    expect(success.statusCode).toBe(200)
    for (const [header, value] of Object.entries(CORS)) expect(success.headers[header], header).toBe(value)

    const failure = await authorize('C-CORS', 'bad-mac')
    expect(failure.statusCode).toBe(400)
    for (const [header, value] of Object.entries(CORS)) expect(failure.headers[header], header).toBe(value)

    // Non-device routes must not inherit device CORS headers.
    const health = await app.inject({ method: 'GET', url: '/healthz', headers: { origin: 'http://device.local' } })
    expect(health.headers['access-control-allow-origin']).toBeUndefined()
    expect(health.headers['access-control-allow-methods']).toBeUndefined()
    const adminLogin = await app.inject({ method: 'POST', url: '/api/admin/login', headers: { origin: 'http://device.local' }, payload: { username: 'admin', password: 'wrong' } })
    expect(adminLogin.statusCode).toBe(401)
    expect(adminLogin.headers['access-control-allow-origin']).toBeUndefined()
  })

  it('keeps FIFO ordering and per-PID isolation intact for the device path', async () => {
    seed('C-FIFO', 'D-FIRST')
    seed('C-FIFO', 'D-SECOND')
    seed('C-OTHER', 'D-OTHER')
    const first = await authorize('C-FIFO', '00:00:00:00:00:61')
    const second = await authorize('C-FIFO', '00:00:00:00:00:62')
    const other = await authorize('C-OTHER', '00:00:00:00:00:63')
    expect(first.json().data.display_code).toBe('D-FIRST')
    expect(second.json().data.display_code).toBe('D-SECOND')
    expect(other.json().data.display_code).toBe('D-OTHER')
    const third = await authorize('C-FIFO', '00:00:00:00:00:64')
    expect(third.statusCode).toBe(409)
    expect(third.json()).toEqual({ success: false, message: '当前没有可分配的授权码', data: { pid: 'C-FIFO', mac: '00:00:00:00:00:64' } })
    expect(repo.findByPidDid('C-OTHER', 'D-OTHER')?.status).toBe('assigned')
  })
})

/** `app.inject` accepts the multipart content-type header as-is; keep the helper typed loosely. */
function multiPartHeaders(headers: Record<string, string>) {
  return { ...headers }
}
