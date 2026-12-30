import { api, json } from './client'
import type { LoginPayload, SessionPayload } from './types'
import { normalizeDeploymentMode, normalizeDistributionEnabled } from '../utils/deployment'

interface RawLoginResponse {
  username?: string
  importEnvironmentEnabled?: boolean
  deploymentMode?: unknown
  distributionEnabled?: unknown
}

interface RawSessionResponse {
  username: string
  permissions?: string[]
  importEnvironmentEnabled?: boolean
  deploymentMode?: unknown
  distributionEnabled?: unknown
}

export const authApi = {
  async login(username: string, password: string): Promise<LoginPayload> {
    const raw = await api<RawLoginResponse>('/api/admin/login', json('POST', { username, password }))
    const deploymentMode = normalizeDeploymentMode(raw.deploymentMode)
    return {
      username: raw.username || username,
      importEnvironmentEnabled: raw.importEnvironmentEnabled === true,
      deploymentMode,
      distributionEnabled: normalizeDistributionEnabled(deploymentMode, raw.distributionEnabled),
    }
  },
  async logout() {
    return api<void>('/api/admin/logout', { method: 'POST' })
  },
  async session(): Promise<SessionPayload> {
    const data = await api<RawSessionResponse>('/api/admin/session')
    const deploymentMode = normalizeDeploymentMode(data.deploymentMode)
    return {
      username: data.username,
      permissions: data.permissions?.length ? data.permissions : ['*'],
      importEnvironmentEnabled: data.importEnvironmentEnabled === true,
      deploymentMode,
      distributionEnabled: normalizeDistributionEnabled(deploymentMode, data.distributionEnabled),
    }
  },
  async time() {
    return api<{ timeZone: string; offsetMinutes: number; now: string }>('/api/admin/time')
  },
}
