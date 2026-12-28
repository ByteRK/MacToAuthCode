import { api, json } from './client'
import type { SessionPayload } from './types'

export const authApi = {
  async login(username: string, password: string) {
    return api<{ username: string; importEnvironmentEnabled?: boolean }>('/api/admin/login', json('POST', { username, password }))
  },
  async logout() {
    return api<void>('/api/admin/logout', { method: 'POST' })
  },
  async session(): Promise<SessionPayload> {
    const data = await api<SessionPayload>('/api/admin/session')
    return {
      username: data.username,
      permissions: data.permissions?.length ? data.permissions : ['*'],
      importEnvironmentEnabled: data.importEnvironmentEnabled === true,
    }
  },
  async time() {
    return api<{ timeZone: string; offsetMinutes: number; now: string }>('/api/admin/time')
  },
}
