import type { PageResult } from '../../shared/contracts'
import { api, json } from './client'
import { withQuery } from './query'
import type { PidItem, PidOption } from './types'

export interface ApplyAuthorizationResult {
  pid: string
  mac: string
  display_code: string
  payload: Record<string, string>
  assigned_at: string
  source_batch: string | null
  mode: string
}

export const pidsApi = {
  list: (query: { page: number; pageSize: number; search: string }) =>
    api<PageResult<PidItem>>(withQuery('/api/admin/pids', query)),
  options: () => api<PidOption[]>('/api/admin/pids/options'),
  updateRemark: (pid: string, remark: string) =>
    api<{ pid: string; remark: string }>(`/api/admin/pids/${encodeURIComponent(pid)}/remark`, json('PUT', { remark })),
  setDistribution: (pid: string, active: boolean) =>
    api<{ pid: string; distributionActive: boolean }>(
      `/api/admin/pids/${encodeURIComponent(pid)}/distribution`,
      json('PUT', { active }),
    ),
  importRemarks: (file: File) => {
    const body = new FormData()
    body.append('file', file)
    return api<{ total: number; created: number; updated: number; unchanged: number }>('/api/admin/pids/remarks/import', {
      method: 'POST',
      body,
    })
  },
  /** Device-compatible apply shortcut used by the PID row action; hits the frozen device endpoint unchanged. */
  applyCode: (pid: string, mac: string) =>
    api<ApplyAuthorizationResult>('/api/device/authorize', json('POST', { pid, mac })),
}

export const PID_REMARKS_EXPORT_URL = '/api/admin/exports/pid-remarks'
