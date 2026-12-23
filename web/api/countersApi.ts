import { api, json } from './client'
import type { ProductionCounter } from './types'

export const countersApi = {
  list: () => api<{ items: ProductionCounter[] }>('/api/admin/production-counters'),
  start: (input: { pid: string; targetCount: number; note: string }) =>
    api<ProductionCounter>('/api/admin/production-counters/start', json('POST', input)),
  cancel: (pid: string) =>
    api<{ pid: string }>(`/api/admin/production-counters/${encodeURIComponent(pid)}`, { method: 'DELETE' }),
}
