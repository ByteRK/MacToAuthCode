import * as XLSX from 'xlsx'
import type { AllocationQuery } from '../../shared/contracts.js'
import { AUDIT_ACTION_MAP, IMPORT_BATCH_STATUS_LABELS, RECORD_RESOURCES, type ExportFieldDef } from '../../shared/record-config.js'
import { batchStamp, systemTimeZone, toLocalTimestamp } from '../domain/time.js'
import { RecordService, type LogFilterQuery } from './record-service.js'

export interface ExportedWorkbook {
  buffer: Buffer
  fileName: string
  rowCount: number
}

/** Reads a column definition's dot path (e.g. `batch.insertedCount`) from a record. */
export function valueAtPath(source: unknown, path: string): unknown {
  let current: unknown = source
  for (const part of path.split('.')) {
    if (current === null || current === undefined || typeof current !== 'object') return undefined
    current = (current as Record<string, unknown>)[part]
  }
  return current
}

export function formatDuration(value: unknown): string {
  if (value === null || value === undefined || value === '') return ''
  const ms = Number(value)
  if (!Number.isFinite(ms)) return String(value)
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)} s`
  return `${Math.round(ms)} ms`
}

/**
 * Single export cell formatter driven by `shared/record-config.ts`.
 * datetime values are converted from UTC storage to the configured display time zone.
 */
export function formatExportCell(value: unknown, field: ExportFieldDef, timeZone = systemTimeZone()): string | number {
  switch (field.format ?? 'text') {
    case 'datetime': {
      if (value === null || value === undefined || value === '') return ''
      return toLocalTimestamp(String(value), timeZone) ?? String(value)
    }
    case 'json':
      if (value === null || value === undefined) return ''
      return typeof value === 'string' ? value : JSON.stringify(value)
    case 'actionLabel': {
      const key = String(value ?? '')
      return AUDIT_ACTION_MAP[key]?.label ?? key
    }
    case 'batchStatus': {
      const key = String(value ?? '')
      return IMPORT_BATCH_STATUS_LABELS[key] ?? key
    }
    case 'number': {
      if (value === null || value === undefined || value === '') return ''
      const numeric = Number(value)
      return Number.isFinite(numeric) ? numeric : String(value)
    }
    case 'duration':
      return formatDuration(value)
    default:
      if (value === null || value === undefined) return ''
      return typeof value === 'object' ? JSON.stringify(value) : String(value)
  }
}

function buildWorkbook(rows: unknown[], fields: ExportFieldDef[], sheetName: string, timeZone: string): Buffer {
  const header = fields.map((field) => field.label)
  const matrix: (string | number)[][] = [header]
  for (const row of rows) {
    matrix.push(fields.map((field) => formatExportCell(valueAtPath(row, field.path ?? field.key), field, timeZone)))
  }
  const sheet = XLSX.utils.aoa_to_sheet(matrix)
  // Sensible widths so the downloaded file is readable without manual resizing.
  sheet['!cols'] = fields.map((field, column) => {
    let width = field.label.length * 2
    for (let index = 1; index < matrix.length && index <= 200; index++) width = Math.max(width, String(matrix[index][column] ?? '').length)
    return { wch: Math.min(Math.max(width + 2, 10), 64) }
  })
  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book, sheet, sheetName)
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer
}

/**
 * Export columns/headers/formatters come only from RECORD_RESOURCES.exportFields so the page and the
 * downloaded file can never drift apart. Logs are exported from the same aggregated operation ledger
 * as the page (one row per batch, never one row per imported license or per run).
 */
export class ExportService {
  constructor(private records: RecordService, private timeZone = systemTimeZone()) {}

  allocations(query: Omit<AllocationQuery, 'page' | 'pageSize'> & { page?: number; pageSize?: number }): ExportedWorkbook {
    const { page: _page, pageSize: _pageSize, ...filters } = query
    const items = this.records.allAllocations(filters as AllocationQuery)
    const fields = RECORD_RESOURCES.allocations.exportFields
    const buffer = buildWorkbook(items, fields, 'allocations', this.timeZone)
    return { buffer, fileName: `allocations-${batchStamp(new Date(), this.timeZone)}.xlsx`, rowCount: items.length }
  }

  logs(query: LogFilterQuery): ExportedWorkbook {
    const items = this.records.allLogs(query)
    const fields = RECORD_RESOURCES.logs.exportFields
    const buffer = buildWorkbook(items, fields, 'logs', this.timeZone)
    return { buffer, fileName: `logs-${batchStamp(new Date(), this.timeZone)}.xlsx`, rowCount: items.length }
  }
}
