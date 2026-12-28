const STORAGE_KEY = 'auth-platform:remembered-login'
const STORAGE_VERSION = 1

export interface RememberedLogin {
  username: string
  password: string
}

function getStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    // Browsers can throw when storage is blocked by privacy settings.
    return null
  }
}

/**
 * The "remember me" option stores both credentials locally because the login password is
 * intentionally unavailable to the client from any other source. Only write after a successful
 * login, and remove the entry as soon as the option is unchecked.
 */
export function readRememberedLogin(): RememberedLogin | null {
  const storage = getStorage()
  if (!storage) return null
  try {
    const raw = storage.getItem(STORAGE_KEY)
    if (!raw) return null
    const saved: unknown = JSON.parse(raw)
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return null
    const data = saved as Record<string, unknown>
    if (data.version !== STORAGE_VERSION || typeof data.username !== 'string' || typeof data.password !== 'string') return null
    const username = data.username.trim()
    if (!username || !data.password) return null
    return { username, password: data.password }
  } catch {
    // Corrupt or unreadable storage must never prevent the login screen from rendering.
    return null
  }
}

export function saveRememberedLogin(username: string, password: string): boolean {
  const storage = getStorage()
  const normalizedUsername = username.trim()
  if (!storage || !normalizedUsername || !password) return false
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify({ version: STORAGE_VERSION, username: normalizedUsername, password }))
    return true
  } catch {
    // Quota exceeded / blocked storage: login still succeeds, but the next visit will not prefill.
    return false
  }
}

export function clearRememberedLogin() {
  const storage = getStorage()
  if (!storage) return
  try {
    storage.removeItem(STORAGE_KEY)
  } catch {
    // Best-effort cleanup; disabled storage has nothing to clear.
  }
}
