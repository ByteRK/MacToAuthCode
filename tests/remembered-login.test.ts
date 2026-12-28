import { afterEach, describe, expect, it, vi } from 'vitest'
import { clearRememberedLogin, readRememberedLogin, saveRememberedLogin } from '../web/utils/rememberedLogin.js'

const STORAGE_KEY = 'auth-platform:remembered-login'

function memoryStorage(): Storage {
  const values = new Map<string, string>()
  return {
    get length() {
      return values.size
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => {
      values.delete(key)
    },
    setItem: (key, value) => {
      values.set(key, String(value))
    },
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('remembered login credentials', () => {
  it('stores both credentials after a successful login and reads them back', () => {
    const storage = memoryStorage()
    vi.stubGlobal('localStorage', storage)

    expect(saveRememberedLogin('  admin  ', 'pa ss word!')).toBe(true)
    expect(readRememberedLogin()).toEqual({ username: 'admin', password: 'pa ss word!' })
    expect(JSON.parse(storage.getItem(STORAGE_KEY) ?? 'null')).toEqual({
      version: 1,
      username: 'admin',
      password: 'pa ss word!',
    })

    expect(saveRememberedLogin('   ', 'password')).toBe(false)
    expect(saveRememberedLogin('admin', '')).toBe(false)
    expect(readRememberedLogin()).toEqual({ username: 'admin', password: 'pa ss word!' })
  })

  it('clears the saved entry on demand and immediately ignores malformed values', () => {
    const storage = memoryStorage()
    vi.stubGlobal('localStorage', storage)
    storage.setItem(STORAGE_KEY, JSON.stringify({ version: 1, username: 'admin', password: 'secret' }))

    expect(readRememberedLogin()).toEqual({ username: 'admin', password: 'secret' })
    clearRememberedLogin()
    expect(readRememberedLogin()).toBeNull()
    expect(storage.length).toBe(0)

    for (const raw of [
      '{not-json',
      'null',
      '[]',
      JSON.stringify({ version: 2, username: 'admin', password: 'secret' }),
      JSON.stringify({ version: 1, username: '  ', password: 'secret' }),
      JSON.stringify({ version: 1, username: 'admin', password: '' }),
      JSON.stringify({ version: 1, username: 'admin', password: 123 }),
    ]) {
      storage.setItem(STORAGE_KEY, raw)
      expect(readRememberedLogin(), raw).toBeNull()
    }
  })

  it('degrades safely when browser storage is unavailable or throws', () => {
    vi.stubGlobal('localStorage', undefined)
    expect(readRememberedLogin()).toBeNull()
    expect(saveRememberedLogin('admin', 'secret')).toBe(false)
    expect(() => clearRememberedLogin()).not.toThrow()

    const blocked = memoryStorage()
    blocked.getItem = () => {
      throw new Error('storage disabled')
    }
    blocked.setItem = () => {
      throw new Error('quota exceeded')
    }
    blocked.removeItem = () => {
      throw new Error('storage disabled')
    }
    vi.stubGlobal('localStorage', blocked)
    expect(readRememberedLogin()).toBeNull()
    expect(saveRememberedLogin('admin', 'secret')).toBe(false)
    expect(() => clearRememberedLogin()).not.toThrow()
  })
})
