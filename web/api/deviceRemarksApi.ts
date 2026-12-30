import { api } from './client'
import type { DeviceRemarksPullStatus, DeviceRemarksPullSyncData } from './types'

export const deviceRemarksApi = {
  /** Cloud remark sync state; available in both normal and mirror modes (never includes the token). */
  status: () => api<DeviceRemarksPullStatus>('/api/admin/device-remarks/status'),
  /** Runs the same single-flight pull as the scheduler and returns the fresh status and result. */
  sync: () => api<DeviceRemarksPullSyncData>('/api/admin/device-remarks/sync', { method: 'POST' }),
}
