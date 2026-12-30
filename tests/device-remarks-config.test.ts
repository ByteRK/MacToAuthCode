import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { loadConfig, parseDeviceRemarksPull, type AppConfig } from '../server/config.js'
import { DeviceRemarksPullService } from '../server/services/device-remarks-pull-service.js'
import { DEFAULT_DEVICE_REMARKS_PULL_INTERVAL_MINUTES, DEVICE_REMARKS_PULL_PATH_SUFFIX } from '../shared/device-remarks.js'

const VALID_URL = 'https://casdon.example.com/api/device/auth_code/device_remarks/v1'

describe('deviceRemarksPull configuration', () => {
  const dirs: string[] = []
  afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })
  const workspace = () => {
    const dir = mkdtempSync(join(tmpdir(), 'auth-device-remarks-config-'))
    dirs.push(dir)
    return dir
  }
  const loadWith = (dir: string, extra: Record<string, unknown>, argv: string[] = ['node', 'app'], env: NodeJS.ProcessEnv = {}) => {
    writeFileSync(join(dir, 'config.json'), JSON.stringify(extra))
    return loadConfig({ cwd: dir, sea: false, argv, env })
  }

  it('defaults to disabled with a 30 minute interval even when the key is missing', () => {
    const dir = workspace()
    const config = loadWith(dir, {})
    expect(config.deviceRemarksPull).toEqual({ url: null, token: null, intervalMinutes: DEFAULT_DEVICE_REMARKS_PULL_INTERVAL_MINUTES })
    expect(DEFAULT_DEVICE_REMARKS_PULL_INTERVAL_MINUTES).toBe(30)
    const missing = loadConfig({ cwd: join(dir, 'empty'), sea: false, argv: ['node', 'app'], env: {} })
    expect(missing.deviceRemarksPull).toEqual({ url: null, token: null, intervalMinutes: 30 })
    expect(parseDeviceRemarksPull(undefined)).toEqual({ url: null, token: null, intervalMinutes: 30 })
  })

  it('disables pulling when url is missing, null or blank — dropping any token — and still validates the interval', () => {
    const dir = workspace()
    for (const deviceRemarksPull of [
      { token: 'secret-token' },
      { url: '', token: 'secret-token' },
      { url: '   ', token: 'secret-token', intervalMinutes: 600 },
      { url: null, token: 'secret-token' },
    ]) {
      const config = loadWith(dir, { deviceRemarksPull })
      expect(config.deviceRemarksPull).toEqual({ url: null, token: null, intervalMinutes: deviceRemarksPull.intervalMinutes ?? 30 })
      expect(JSON.stringify(config.deviceRemarksPull)).not.toContain('secret-token')
    }
    expect(parseDeviceRemarksPull({ url: '', token: 'ignored' })).toEqual({ url: null, token: null, intervalMinutes: 30 })
    for (const intervalMinutes of [0, 1441, 1.5, -1, '30', true, null, Number.NaN]) {
      expect(() => loadWith(dir, { deviceRemarksPull: { url: '', intervalMinutes } }), String(intervalMinutes)).toThrow(/deviceRemarksPull\.intervalMinutes/)
      expect(() => loadWith(dir, { deviceRemarksPull: { token: 'ignored', intervalMinutes } }), String(intervalMinutes)).toThrow(/deviceRemarksPull\.intervalMinutes/)
    }
  })

  it('accepts an http/https URL ending with the device-remarks base path, trims trailing slashes and allows a proxy prefix', () => {
    const dir = workspace()
    const config = loadWith(dir, {
      deviceRemarksPull: { url: `  ${VALID_URL}///  `, token: '  token-123  ', intervalMinutes: 30 },
    })
    expect(config.deviceRemarksPull).toEqual({ url: VALID_URL, token: 'token-123', intervalMinutes: 30 })
    expect(DEVICE_REMARKS_PULL_PATH_SUFFIX).toBe('/api/device/auth_code/device_remarks/v1')
    expect(loadWith(dir, { deviceRemarksPull: { url: 'http://127.0.0.1:9000/proxy/casdon/api/device/auth_code/device_remarks/v1/', token: 't' } }).deviceRemarksPull)
      .toEqual({ url: 'http://127.0.0.1:9000/proxy/casdon/api/device/auth_code/device_remarks/v1', token: 't', intervalMinutes: 30 })
    expect(loadWith(dir, { deviceRemarksPull: { url: VALID_URL, token: 't', intervalMinutes: 1 } }).deviceRemarksPull?.intervalMinutes).toBe(1)
    expect(loadWith(dir, { deviceRemarksPull: { url: VALID_URL, token: 't', intervalMinutes: 1440 } }).deviceRemarksPull?.intervalMinutes).toBe(1440)
  })

  it('rejects malformed objects, urls without the required suffix, credentials, query/hash/whitespace and bad tokens', () => {
    const dir = workspace()
    for (const deviceRemarksPull of ['https://casdon.example.com', [], null, 12, true]) {
      expect(() => loadWith(dir, { deviceRemarksPull }), JSON.stringify(deviceRemarksPull)).toThrow(/deviceRemarksPull 必须是对象/)
    }
    expect(() => loadWith(dir, { deviceRemarksPull: { url: 123, token: 't' } })).toThrow(/deviceRemarksPull\.url/)
    expect(() => loadWith(dir, { deviceRemarksPull: { url: VALID_URL, token: 99 } })).toThrow(/deviceRemarksPull\.token/)
    expect(() => loadWith(dir, { deviceRemarksPull: { url: '', token: 99 } })).toThrow(/deviceRemarksPull\.token/)

    const badUrls = [
      'casdon.example.com/api/device/auth_code/device_remarks/v1',
      '/api/device/auth_code/device_remarks/v1',
      '//casdon.example.com/api/device/auth_code/device_remarks/v1',
      'ftp://casdon.example.com/api/device/auth_code/device_remarks/v1',
      'file:///tmp/api/device/auth_code/device_remarks/v1',
      `${VALID_URL}?x=1`,
      `${VALID_URL}#fragment`,
      `${VALID_URL}?`,
      `${VALID_URL}#`,
      `${VALID_URL}/remarks`,
      'https://casdon.example.com/api/device/auth_code/device_remarks/v2',
      'https://casdon.example.com/api/device/auth_code/auth_data/v1',
      'https://casdon.example.com/api/device/auth_code/device_remarks/v1x',
      'https://casdon.example.com',
      'https://user:pass@casdon.example.com/api/device/auth_code/device_remarks/v1',
      'https://user@casdon.example.com/api/device/auth_code/device_remarks/v1',
      'https://casdon.example.com/api/device/auth_code/device_remarks/v 1',
      'not a url',
    ]
    for (const url of badUrls) {
      expect(() => loadWith(dir, { deviceRemarksPull: { url, token: 't' } }), url).toThrow(/deviceRemarksPull\.url/)
    }
    for (const token of [undefined, null, '', '   ', 123, true]) {
      expect(() => loadWith(dir, { deviceRemarksPull: { url: VALID_URL, token } }), String(token)).toThrow(/token|deviceRemarksPull/)
    }
    for (const intervalMinutes of [0, 1441, 1.5, -5, '300', true, null, Number.NaN]) {
      expect(() => loadWith(dir, { deviceRemarksPull: { url: VALID_URL, token: 't', intervalMinutes } }), String(intervalMinutes)).toThrow(/deviceRemarksPull\.intervalMinutes/)
    }
  })

  it('reads deviceRemarksPull only from the JSON config file (no CLI or environment override)', () => {
    const dir = workspace()
    const config = loadWith(
      dir,
      {},
      ['node', 'app', '--device-remarks-pull-url', VALID_URL, '--device-remarks-pull-token', 'cli-token', '--device-remarks-pull-interval', '5'],
      {
        AUTH_PLATFORM_DEVICE_REMARKS_PULL_URL: VALID_URL,
        AUTH_PLATFORM_DEVICE_REMARKS_PULL_TOKEN: 'env-token',
        AUTH_PLATFORM_DEVICE_REMARKS_PULL_INTERVAL_MINUTES: '5',
      },
    )
    expect(config.deviceRemarksPull).toEqual({ url: null, token: null, intervalMinutes: 30 })
  })

  it('keeps parsing and validating deviceRemarksPull in mirror mode (pulling is enabled in both modes)', () => {
    const dir = workspace()
    const mirror = loadWith(dir, { deploymentMode: 'mirror', deviceRemarksPull: { url: `${VALID_URL}/`, token: ' mirror-token ', intervalMinutes: 60 } })
    expect(mirror.deploymentMode).toBe('mirror')
    expect(mirror.deviceRemarksPull).toEqual({ url: VALID_URL, token: 'mirror-token', intervalMinutes: 60 })
    expect(() => loadWith(dir, { deploymentMode: 'mirror', deviceRemarksPull: { url: 'ftp://bad', token: 't' } })).toThrow(/deviceRemarksPull\.url/)
    // The service is configured (not disabled) in mirror mode as well.
    const service = new DeviceRemarksPullService({ database: { raw: {} } as never, config: mirror as AppConfig })
    expect(service.configured).toBe(true)
    expect(service.intervalMinutes).toBe(60)
    service.close()
  })

  it('keeps config.example.json valid, ships deviceRemarksPull disabled and loads it as disabled/30 minutes', () => {
    const source = JSON.parse(readFileSync('config.example.json', 'utf8')) as Record<string, unknown>
    expect(source.deviceRemarksPull).toEqual({ url: '', token: '', intervalMinutes: 30 })
    const dir = workspace()
    const config = loadWith(dir, source)
    expect(config.deviceRemarksPull).toEqual({ url: null, token: null, intervalMinutes: 30 })
    const service = new DeviceRemarksPullService({ database: { raw: {} } as never, config, now: () => new Date(0) })
    expect(service.configured).toBe(false)
    expect(service.status()).toEqual({
      configured: false, url: null, intervalMinutes: 30, running: false,
      lastAttemptAt: null, lastSuccessAt: null, lastError: null, nextScheduledAt: null, version: null, count: 0,
    })
    service.close()
  })
})
