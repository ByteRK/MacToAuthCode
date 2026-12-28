import type {
  ImportBatchDetail,
  ImportBatchRow,
  ImportBatchSummary,
  ImportPreview,
  ImportResult,
  PageResult,
} from '../../shared/contracts'
import type { ImportEnvironment } from '../../shared/import-environment'
import { api } from './client'
import { withQuery } from './query'
import type { ArchiveRowsQuery, BatchRowsQuery, BatchRun } from './types'
import { recordsApi } from './recordsApi'

export interface ImportOptions {
  defaultPid: string
  sourceBatch: string
  environment: ImportEnvironment
  runKey?: string
  batchKey?: string
}

function buildImportForm(file: File, options: ImportOptions, includeRun = false) {
  const body = new FormData()
  body.append('file', file)
  body.append('defaultPid', options.defaultPid)
  body.append('sourceBatch', options.sourceBatch)
  body.append('environment', options.environment)
  if (includeRun && options.runKey) body.append('runKey', options.runKey)
  if (includeRun && options.batchKey) body.append('batchKey', options.batchKey)
  return body
}

export const importApi = {
  preview: (file: File, options: ImportOptions) =>
    api<ImportPreview>('/api/admin/imports/preview', {
      method: 'POST',
      body: buildImportForm(file, options),
    }),

  commit: (file: File, options: ImportOptions) =>
    api<ImportResult>('/api/admin/imports', {
      method: 'POST',
      body: buildImportForm(file, options, true),
    }),

  listBatches: (query: { page: number; pageSize: number; search?: string; status?: string }) =>
    api<PageResult<ImportBatchSummary>>(
      withQuery('/api/admin/import-batches', {
        page: query.page,
        pageSize: query.pageSize,
        search: query.search,
        status: query.status,
      }),
    ),

  getBatch: (id: number) => api<ImportBatchDetail>(`/api/admin/import-batches/${id}`),

  getRows: (id: number, query: BatchRowsQuery) =>
    api<PageResult<ImportBatchRow>>(
      withQuery(`/api/admin/import-batches/${id}/rows`, {
        page: query.page,
        pageSize: query.pageSize,
        outcome: query.outcome,
        search: query.search,
      }),
    ),

  archiveRows: (query: ArchiveRowsQuery) => recordsApi.archiveImportRows(query),
}

export type { BatchRun }
