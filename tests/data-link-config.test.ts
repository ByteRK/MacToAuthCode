import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { loadConfig, normalizeDeploymentMode, parseAuthDataUpload } from '../server/config.js'
import { APP_VERSION } from '../server/version.js'

describe('deployment mode and auth data upload configuration', () => {
  const dirs: string[] = []
  afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })
  const workspace = () => {
    const dir = mkdtempSync(join(tmpdir(), 'auth-datalink-config-'))
    dirs.push(dir)
    return dir
  }
  const loadWith = (dir: string, extra: Record<string, unknown>) => {
    writeFileSync(join(dir, 'config.json'), JSON.stringify(extra))
    return loadConfig({ cwd: dir, sea: false, argv: ['node', 'app'], env: {} })
  }

  it('defaults to normal mode with upload disabled and a 300 minute interval', () => {
    const dir = workspace()
    const config = loadWith(dir, {})
    expect(config.deploymentMode).toBe('normal')
    expect(config.authDataUpload).toEqual({ url: null, token: null, intervalMinutes: 300 })
    const missing = loadConfig({ cwd: join(dir, 'empty'), sea: false, argv: ['node', 'app'], env: {} })
    expect(missing.deploymentMode).toBe('normal')
    expect(missing.authDataUpload).toEqual({ url: null, token: null, intervalMinutes: 300 })
  })

  it('accepts normal/mirror and rejects any other deploymentMode value', () => {
    const dir = workspace()
    expect(loadWith(dir, { deploymentMode: 'normal' }).deploymentMode).toBe('normal')
    expect(loadWith(dir, { deploymentMode: 'mirror' }).deploymentMode).toBe('mirror')
    for (const invalid of ['MIRROR', 'readonly', 'mirrors', '', ' normal ', null, 1, true]) {
      expect(() => loadWith(dir, { deploymentMode: invalid }), String(invalid)).toThrow(/deploymentMode/)
    }
    expect(normalizeDeploymentMode(undefined)).toBe('normal')
    expect(normalizeDeploymentMode('mirror')).toBe('mirror')
    expect(() => normalizeDeploymentMode('other' as never)).toThrow(/deploymentMode/)
  })

  it('disables upload completely when url is missing, null or blank — even when a token is present', () => {
    const dir = workspace()
    for (const authDataUpload of [
      { token: 'secret-token' },
      { url: '', token: 'secret-token' },
      { url: '   ', token: 'secret-token', intervalMinutes: 600 },
      { url: null, token: 'secret-token' },
    ]) {
      const config = loadWith(dir, { authDataUpload })
      expect(config.authDataUpload).toEqual({ url: null, token: null, intervalMinutes: authDataUpload.intervalMinutes ?? 300 })
      expect(JSON.stringify(config.authDataUpload)).not.toContain('secret-token')
    }
  })

  it('validates a configured url, requires a non-empty token and normalises the trailing slash', () => {
    const dir = workspace()
    const config = loadWith(dir, { authDataUpload: { url: '  https://casdon.example.com/api/device/auth_code/auth_data/v1///  ', token: '  token-123  ', intervalMinutes: 300 } })
    expect(config.authDataUpload).toEqual({ url: 'https://casdon.example.com/api/device/auth_code/auth_data/v1', token: 'token-123', intervalMinutes: 300 })
    expect(loadWith(dir, { authDataUpload: { url: 'http://127.0.0.1:9000/api/v1', token: 't' } }).authDataUpload).toEqual({ url: 'http://127.0.0.1:9000/api/v1', token: 't', intervalMinutes: 300 })
    expect(loadWith(dir, { authDataUpload: { url: 'http://127.0.0.1:9000', token: 't', intervalMinutes: 1 } }).authDataUpload?.intervalMinutes).toBe(1)
    expect(loadWith(dir, { authDataUpload: { url: 'https://casdon.example.com', token: 't', intervalMinutes: 1440 } }).authDataUpload?.intervalMinutes).toBe(1440)
    for (const token of [undefined, null, '', '   ', 123, true]) {
      expect(() => loadWith(dir, { authDataUpload: { url: 'https://casdon.example.com/api/v1', token } }), String(token)).toThrow(/token|authDataUpload/)
    }
  })

  it('rejects invalid upload urls (relative, non-http, query, hash, whitespace)', () => {
    const dir = workspace()
    for (const url of [
      'casdon.example.com/api/v1',
      '/api/device/auth_code/auth_data/v1',
      '//casdon.example.com/api/v1',
      'ftp://casdon.example.com/api/v1',
      'file:///tmp/v1',
      'https://casdon.example.com/api/v1?x=1',
      'https://casdon.example.com/api/v1#fragment',
      'https://casdon.example.com/api/v1?',
      'https://casdon.example.com/api/v1#',
      'https://casdon.example.com/api/v 1',
      'not a url',
    ]) {
      expect(() => loadWith(dir, { authDataUpload: { url, token: 't' } }), url).toThrow(/authDataUpload\.url/)
    }
  })

  it('rejects non-integer or out-of-range intervalMinutes and malformed upload objects', () => {
    const dir = workspace()
    for (const intervalMinutes of [0, 1441, 1.5, -5, '300', true, null, Number.NaN]) {
      expect(() => loadWith(dir, { authDataUpload: { url: 'https://casdon.example.com/api/v1', token: 't', intervalMinutes } }), String(intervalMinutes)).toThrow(/intervalMinutes/)
      // Interval validation also applies when the url is empty (the object is still validated).
      expect(() => loadWith(dir, { authDataUpload: { url: '', intervalMinutes } }), String(intervalMinutes)).toThrow(/intervalMinutes/)
    }
    for (const authDataUpload of ['https://casdon.example.com', [], null, 12, true]) {
      expect(() => loadWith(dir, { authDataUpload }), JSON.stringify(authDataUpload)).toThrow(/authDataUpload 必须是对象/)
    }
    expect(() => loadWith(dir, { authDataUpload: { url: 123, token: 't' } })).toThrow(/authDataUpload\.url/)
    expect(() => loadWith(dir, { authDataUpload: { url: '', token: 99 } })).toThrow(/authDataUpload\.token/)
    expect(parseAuthDataUpload(undefined)).toEqual({ url: null, token: null, intervalMinutes: 300 })
    expect(parseAuthDataUpload({ url: '', token: 'ignored' })).toEqual({ url: null, token: null, intervalMinutes: 300 })
  })

  it('accepts mirror mode with leftover upload settings (the server must still stay offline)', () => {
    const dir = workspace()
    const config = loadWith(dir, { deploymentMode: 'mirror', authDataUpload: { url: 'https://casdon.example.com/api/v1/', token: 'mirror-token', intervalMinutes: 60 } })
    expect(config.deploymentMode).toBe('mirror')
    expect(config.authDataUpload).toEqual({ url: 'https://casdon.example.com/api/v1', token: 'mirror-token', intervalMinutes: 60 })
    // Validation still applies to invalid values in mirror mode.
    expect(() => loadWith(dir, { deploymentMode: 'mirror', authDataUpload: { url: 'ftp://bad', token: 't' } })).toThrow(/authDataUpload\.url/)
  })

  it('keeps config.example.json valid, defaults to normal mode and ships upload disabled', () => {
    const source = JSON.parse(readFileSync('config.example.json', 'utf8')) as Record<string, unknown>
    expect(source.deploymentMode).toBe('normal')
    expect(source.authDataUpload).toEqual({ url: '', token: '', intervalMinutes: 300 })
    const dir = workspace()
    writeFileSync(join(dir, 'config.json'), JSON.stringify(source))
    const config = loadConfig({ cwd: dir, sea: false, argv: ['node', 'app'], env: {} })
    expect(config.deploymentMode).toBe('normal')
    expect(config.authDataUpload).toEqual({ url: null, token: null, intervalMinutes: 300 })
  })

  it('keeps the manifest app version constant in sync with package.json', () => {
    const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string }
    expect(APP_VERSION).toBe(pkg.version)
  })
})
