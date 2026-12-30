import { reactive } from 'vue'
import { authApi } from '../api/authApi'
import type { DeploymentMode } from '../api/types'

const state = reactive({
  loaded: false,
  loading: false,
  username: '',
  permissions: [] as string[],
  importEnvironmentEnabled: false,
  deploymentMode: 'normal' as DeploymentMode,
  distributionEnabled: true,
})

let pending: Promise<void> | null = null

async function ensure(force = false) {
  if (state.loaded && !force) return
  if (pending) return pending
  state.loading = true
  pending = authApi
    .session()
    .then((data) => {
      state.username = data.username
      state.permissions = data.permissions ?? ['*']
      state.importEnvironmentEnabled = data.importEnvironmentEnabled === true
      state.deploymentMode = data.deploymentMode
      state.distributionEnabled = data.distributionEnabled
      state.loaded = true
    })
    .finally(() => {
      state.loading = false
      pending = null
    })
  return pending
}

function clear() {
  state.loaded = false
  state.loading = false
  state.username = ''
  state.permissions = []
  state.importEnvironmentEnabled = false
  state.deploymentMode = 'normal'
  state.distributionEnabled = true
  pending = null
}

async function login(username: string, password: string) {
  const data = await authApi.login(username, password)
  state.username = data.username || username
  state.permissions = ['*']
  state.importEnvironmentEnabled = data.importEnvironmentEnabled === true
  state.deploymentMode = data.deploymentMode
  state.distributionEnabled = data.distributionEnabled
  state.loaded = true
}

async function logout() {
  try {
    await authApi.logout()
  } finally {
    clear()
  }
}

function can(permission?: string) {
  if (!permission) return true
  return state.permissions.includes('*') || state.permissions.includes(permission)
}

export const session = { state, ensure, clear, login, logout, can }
