import type { OverviewSummary, ProductionCounter } from './types'
import { api } from './client'

export const dashboardApi = {
  overview: () => api<{ summary: OverviewSummary; activeProductionCounters: ProductionCounter[] }>('/api/admin/overview'),
}
