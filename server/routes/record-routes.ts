import type { FastifyInstance, FastifyReply } from 'fastify'
import { recordSchemaResponse } from '../../shared/record-config.js'
import type { AllocationQuery } from '../../shared/contracts.js'
import { badRequest, notFound } from '../domain/errors.js'
import { AuditArchiveService } from '../services/audit-archive-service.js'
import { ImportBatchService } from '../services/import-batch-service.js'
import { RecordService } from '../services/record-service.js'
import { ExportService } from '../services/export-service.js'

export interface RecordRouteDeps {
  importBatches: ImportBatchService
  records: RecordService
  exports: ExportService
  auditArchives: AuditArchiveService
  exportPidRemarks: () => Buffer
}

const ALLOCATION_SORT_FIELDS = ['assignedAt', 'createdAt', 'pid', 'did', 'sourceBatch'] as const
type AllocationSortField = (typeof ALLOCATION_SORT_FIELDS)[number]

function textParam(value: unknown): string {
  if (Array.isArray(value)) return value.length ? String(value[0] ?? '') : ''
  return value === undefined || value === null ? '' : String(value)
}

function rawParam(value: unknown): string | string[] | undefined {
  if (Array.isArray(value)) return value.map((item) => String(item))
  return value === undefined || value === null ? undefined : String(value)
}

interface Paging { page: number; pageSize: number }

function paging(query: Record<string, unknown>, defaultPageSize: number, maxPageSize: number): Paging {
  const parse = (value: unknown): number | undefined => {
    if (value === undefined || value === null || value === '') return undefined
    const numeric = Number(value)
    return Number.isFinite(numeric) ? Math.trunc(numeric) : undefined
  }
  const rawPage = parse(query.page)
  const rawSize = parse(query.pageSize)
  const page = rawPage === undefined ? 1 : Math.max(1, rawPage)
  let pageSize = rawSize === undefined || rawSize <= 0 ? defaultPageSize : rawSize
  pageSize = Math.min(Math.max(1, pageSize), maxPageSize)
  return { page, pageSize }
}

function sortParams(query: Record<string, unknown>, allowedFields: readonly string[] | null): { sortBy?: string; sortDir?: 'asc' | 'desc' } {
  const sortByRaw = textParam(query.sortBy).trim()
  const sortDirRaw = textParam(query.sortDir).trim().toLowerCase()
  let sortBy: string | undefined
  if (sortByRaw) {
    if (allowedFields && !allowedFields.includes(sortByRaw)) throw badRequest(`不支持的排序字段：${sortByRaw}`)
    sortBy = sortByRaw
  }
  let sortDir: 'asc' | 'desc' | undefined
  if (sortDirRaw) {
    if (sortDirRaw !== 'asc' && sortDirRaw !== 'desc') throw badRequest('sortDir 仅支持 asc 或 desc')
    sortDir = sortDirRaw
  }
  return { sortBy, sortDir }
}

function parseIds(value: unknown): number[] | undefined {
  const raw = textParam(value).trim()
  if (!raw) return undefined
  const tokens = raw.split(',').map((item) => item.trim()).filter(Boolean)
  const ids: number[] = []
  for (const token of tokens) {
    if (!/^\d+$/.test(token) || Number(token) <= 0) throw badRequest(`ids 参数无效：${token}`)
    const id = Number(token)
    if (!ids.includes(id)) ids.push(id)
  }
  return ids.length ? ids : undefined
}

function parseBatchId(value: unknown): number {
  const raw = String(value ?? '').trim()
  if (!/^\d+$/.test(raw) || Number(raw) <= 0) throw badRequest('导入批次 ID 无效')
  return Number(raw)
}

function sendXlsx(reply: FastifyReply, workbook: { buffer: Buffer; fileName: string }) {
  return reply
    .header('content-type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    .header('content-disposition', `attachment; filename="${workbook.fileName}"`)
    .send(workbook.buffer)
}

/** `{success:false,message}` envelope; HttpError status wins, UNIQUE conflicts map to 409. */
function sendError(reply: FastifyReply, error: unknown) {
  const typed = error as Error & { statusCode?: number; status?: number; details?: string[] }
  const message = typed?.message ?? '操作失败'
  const unique = message.includes('UNIQUE constraint failed')
  const status = typeof typed?.statusCode === 'number' ? typed.statusCode : typeof typed?.status === 'number' ? typed.status : unique ? 409 : 400
  const body: Record<string, unknown> = { success: false, message: unique && status === 409 ? '同一 PID 下的 DID 不能重复' : message }
  if (Array.isArray(typed?.details)) body.errors = typed.details
  return reply.code(status).send(body)
}

/**
 * Page-facing record APIs. Registered after the admin auth preHandler in app.ts so every route
 * here is protected exactly like the other admin endpoints.
 */
export function registerRecordRoutes(app: FastifyInstance, deps: RecordRouteDeps) {
  const { importBatches, records, exports, auditArchives, exportPidRemarks } = deps

  app.get('/api/admin/record-schema', async () => ({ success: true, data: recordSchemaResponse() }))

  app.get('/api/admin/records/allocations', async (request, reply) => {
    try {
      const q = request.query as Record<string, unknown>
      const { page, pageSize } = paging(q, 20, 100)
      const { sortBy, sortDir } = sortParams(q, ALLOCATION_SORT_FIELDS)
      const pid = textParam(q.pid), sourceBatch = textParam(q.sourceBatch), search = textParam(q.search)
      const query: AllocationQuery & { page: number; pageSize: number } = {
        page, pageSize,
        ...(search ? { search } : {}),
        ...(pid ? { pid } : {}),
        ...(sourceBatch ? { sourceBatch } : {}),
        ...(sortBy ? { sortBy: sortBy as AllocationSortField } : {}),
        ...(sortDir ? { sortDir } : {}),
      }
      return { success: true, data: records.allocations(query) }
    } catch (error) { return sendError(reply, error) }
  })

  app.get('/api/admin/records/allocations/facets', async (_request, reply) => {
    try { return { success: true, data: records.allocationFacets() } }
    catch (error) { return sendError(reply, error) }
  })

  app.get('/api/admin/records/logs', async (request, reply) => {
    try {
      const q = request.query as Record<string, unknown>
      const { page, pageSize } = paging(q, 20, 100)
      const { sortDir } = sortParams(q, null)
      const archive = textParam(q.archive).trim()
      const data = records.logs({
        page, pageSize,
        search: textParam(q.search),
        actions: rawParam(q.actions),
        ...(archive ? { archive } : {}),
        ...(sortDir ? { sortDir } : {}),
      })
      return { success: true, data }
    } catch (error) { return sendError(reply, error) }
  })

  app.get('/api/admin/records/log-archives', async (_request, reply) => {
    try { return { success: true, data: { items: auditArchives.archives() } } }
    catch (error) { return sendError(reply, error) }
  })

  app.get('/api/admin/records/logs/archive-import-rows', async (request, reply) => {
    try {
      const q = request.query as Record<string, unknown>
      const archive = textParam(q.archive).trim()
      const date = textParam(q.date).trim()
      const message = textParam(q.message)
      if (!archive) throw badRequest('缺少归档参数 archive')
      if (!date) throw badRequest('缺少归档批次参数 date')
      if (!message) throw badRequest('缺少归档批次参数 message')
      const { page, pageSize } = paging(q, 20, 200)
      const data = records.archiveImportRows(archive, date, message, { page, pageSize, search: textParam(q.search) })
      return { success: true, data }
    } catch (error) { return sendError(reply, error) }
  })

  app.get('/api/admin/import-batches', async (request, reply) => {
    try {
      const q = request.query as Record<string, unknown>
      const { page, pageSize } = paging(q, 20, 100)
      return { success: true, data: importBatches.list({ page, pageSize, search: textParam(q.search), status: textParam(q.status) }) }
    } catch (error) { return sendError(reply, error) }
  })

  app.get('/api/admin/import-batches/:id', async (request, reply) => {
    try {
      const id = parseBatchId((request.params as { id?: string }).id)
      const detail = importBatches.getDetail(id)
      if (!detail) throw notFound(`导入批次不存在：${id}`)
      return { success: true, data: detail }
    } catch (error) { return sendError(reply, error) }
  })

  app.get('/api/admin/import-batches/:id/rows', async (request, reply) => {
    try {
      const id = parseBatchId((request.params as { id?: string }).id)
      const q = request.query as Record<string, unknown>
      const { page, pageSize } = paging(q, 50, 200)
      const data = importBatches.listRows(id, { page, pageSize, outcome: textParam(q.outcome) || 'all', search: textParam(q.search) })
      return { success: true, data }
    } catch (error) { return sendError(reply, error) }
  })

  app.get('/api/admin/exports/allocations', async (request, reply) => {
    try {
      const q = request.query as Record<string, unknown>
      const { sortBy, sortDir } = sortParams(q, ALLOCATION_SORT_FIELDS)
      const ids = parseIds(q.ids)
      const search = textParam(q.search), pid = textParam(q.pid), sourceBatch = textParam(q.sourceBatch)
      const query: Omit<AllocationQuery, 'page' | 'pageSize'> = {
        ...(search ? { search } : {}),
        ...(pid ? { pid } : {}),
        ...(sourceBatch ? { sourceBatch } : {}),
        ...(sortBy ? { sortBy: sortBy as AllocationSortField } : {}),
        ...(sortDir ? { sortDir } : {}),
        ...(ids ? { ids } : {}),
      }
      return sendXlsx(reply, exports.allocations(query))
    } catch (error) { return sendError(reply, error) }
  })

  app.get('/api/admin/exports/assigned', async (_request, reply) => {
    try {
      return sendXlsx(reply, { buffer: exports.allocations({}).buffer, fileName: 'assigned-auth-codes.xlsx' })
    } catch (error) { return sendError(reply, error) }
  })

  app.get('/api/admin/exports/pid-remarks', async (_request, reply) => {
    try {
      return reply
        .header('content-type', 'application/json; charset=utf-8')
        .header('content-disposition', 'attachment; filename="pid-remarks.json"')
        .send(exportPidRemarks())
    } catch (error) { return sendError(reply, error) }
  })

  app.get('/api/admin/exports/logs', async (request, reply) => {
    try {
      const q = request.query as Record<string, unknown>
      const { sortDir } = sortParams(q, null)
      const archive = textParam(q.archive).trim()
      return sendXlsx(reply, exports.logs({
        search: textParam(q.search),
        actions: rawParam(q.actions),
        ...(archive ? { archive } : {}),
        ...(sortDir ? { sortDir } : {}),
      }))
    } catch (error) { return sendError(reply, error) }
  })

  return app
}
