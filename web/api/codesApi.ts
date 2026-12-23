import type { AuthCodeRecord, PageResult } from '../../shared/contracts'
import { api, json } from './client'
import { withQuery } from './query'

export interface CodeListQuery {
  page: number
  pageSize: number
  search: string
  status: string
  pid: string
}

export interface CodeMutationInput {
  pid: string
  did: string
  license: string
  sourceBatch: string
  payload: Record<string, unknown>
  password?: string
}

export const codesApi = {
  list: (query: CodeListQuery) =>
    api<PageResult<AuthCodeRecord>>(
      withQuery('/api/admin/codes', {
        page: query.page,
        pageSize: query.pageSize,
        search: query.search,
        status: query.status,
        pid: query.pid,
      }),
    ),
  create: (input: CodeMutationInput) => api<AuthCodeRecord>('/api/admin/codes', json('POST', input)),
  update: (id: number, input: CodeMutationInput) => api<AuthCodeRecord>(`/api/admin/codes/${id}`, json('PUT', input)),
  unbind: (id: number, password: string) =>
    api<AuthCodeRecord>(`/api/admin/codes/${id}/unbind`, json('POST', { password })),
  remove: (ids: number[], password: string) =>
    api<{ deleted: number }>('/api/admin/codes/delete', json('POST', { ids, password })),
}
