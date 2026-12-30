import { api } from './client'
import type { DataUploadRunResult, DataUploadStatus } from './types'

export const dataUploadApi = {
  /** Current scheduled upload state; available in both modes (mirror reports itself disabled). */
  status: () => api<DataUploadStatus>('/api/admin/data-upload/status'),
  /** Runs the same single-flight upload flow as the scheduler and returns the fresh state. */
  run: () => api<DataUploadRunResult>('/api/admin/data-upload/run', { method: 'POST' }),
}
