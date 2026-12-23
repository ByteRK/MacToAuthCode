import type {
  AllocationFacets,
  AuthCodeRecord,
  ImportBatchRow,
  OperationRecordPage,
  PageResult,
} from '../../shared/contracts'
import type { RecordSchemaResponse } from '../../shared/record-config'
import { api, downloadFile } from './client'
import { withQuery } from './query'
import type { AllocationQueryParams, ArchiveOption, ArchiveRowsQuery, BatchRowsQuery, LogQuery } from './types'

function logParams(query: LogQuery) {
  return {
    page: query.page,
    pageSize: query.pageSize,
    search: query.search,
    actions: query.actions,
    archive: query.archive,
    sortDir: query.sortDir,
  }
}

function allocationParams(query: AllocationQueryParams, includeIds = false) {
  return {
    page: query.page,
    pageSize: query.pageSize,
    search: query.search,
    pid: query.pid,
    sourceBatch: query.sourceBatch,
    sortBy: query.sortBy,
    sortDir: query.sortDir,
    ids: includeIds && query.ids?.length ? query.ids : undefined,
  }
}

export const recordsApi = {
  schema: () => api<RecordSchemaResponse>('/api/admin/record-schema'),

  listAllocations: (query: AllocationQueryParams) =>
    api<PageResult<AuthCodeRecord>>(withQuery('/api/admin/records/allocations', allocationParams(query))),

  allocationFacets: () => api<AllocationFacets>('/api/admin/records/allocations/facets'),

  listLogs: (query: LogQuery) =>
    api<OperationRecordPage>(withQuery('/api/admin/records/logs', logParams(query))),

  archives: async (): Promise<ArchiveOption[]> =>
    (await api<{ items: ArchiveOption[] }>('/api/admin/records/log-archives')).items,

  archiveImportRows: (query: ArchiveRowsQuery) =>
    api<PageResult<ImportBatchRow>>(
      withQuery('/api/admin/records/logs/archive-import-rows', {
        archive: query.archive,
        date: query.date,
        message: query.message,
        page: query.page,
        pageSize: query.pageSize,
        search: query.search,
      }),
    ),

  batchRows: (id: number, query: BatchRowsQuery) =>
    api<PageResult<ImportBatchRow>>(
      withQuery(`/api/admin/import-batches/${id}/rows`, {
        page: query.page,
        pageSize: query.pageSize,
        outcome: query.outcome,
        search: query.search,
      }),
    ),

  exportAllocations: (query: AllocationQueryParams) =>
    downloadFile(withQuery('/api/admin/exports/allocations', allocationParams(query, true))),

  exportLogs: (query: LogQuery) =>
    downloadFile(withQuery('/api/admin/exports/logs', logParams(query))),
}
