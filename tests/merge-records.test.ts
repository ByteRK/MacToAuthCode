import { describe, expect, it } from 'vitest'
import type { ImportBatchSummary, OperationRecord } from '../shared/contracts'
import { mergeOperationRecordPage } from '../web/utils/mergeRecords.js'

function batch(overrides: Partial<ImportBatchSummary> = {}): ImportBatchSummary {
  return {
    id: 7,
    batchKey: 'batch:20261223_1000',
    sourceBatch: '20261223_1000',
    fileName: 'codes.xlsx',
    status: 'completed',
    legacy: false,
    runCount: 1,
    totalRows: 10,
    validCount: 10,
    insertedCount: 10,
    skippedCount: 0,
    duplicateCount: 0,
    errorCount: 0,
    durationMs: 20,
    firstImportedAt: '2026-12-23 02:00:00',
    lastImportedAt: '2026-12-23 02:00:00',
    createdAt: '2026-12-23 02:00:00',
    updatedAt: '2026-12-23 02:00:00',
    actor: 'admin',
    clientIp: '127.0.0.1',
    ...overrides,
  }
}

function batchRecord(summary: ImportBatchSummary): OperationRecord {
  return {
    key: `batch:${summary.id}`,
    numericId: summary.id,
    kind: 'import_batch',
    action: 'imported',
    entityType: 'import_batch',
    entityId: summary.id,
    createdAt: summary.lastImportedAt ?? summary.createdAt,
    pid: null,
    pidRemark: '',
    mac: null,
    did: null,
    clientIp: summary.clientIp,
    message: `导入「${summary.sourceBatch}」`,
    sourceBatch: summary.sourceBatch,
    snapshotJson: null,
    batch: summary,
  }
}

function auditRecord(id: number, createdAt: string, action = 'assigned'): OperationRecord {
  return {
    key: `audit:${id}`,
    numericId: id,
    kind: 'audit',
    action,
    entityType: 'auth_code',
    entityId: id,
    createdAt,
    pid: 'P1',
    pidRemark: '产品',
    mac: null,
    did: `D${id}`,
    clientIp: null,
    message: '说明',
    sourceBatch: null,
    snapshotJson: null,
    batch: null,
  }
}

describe('operation record page merge', () => {
  it('merges incremental imports into the existing batch row instead of duplicating it', () => {
    const first = batchRecord(batch())
    const later = batchRecord(batch({ insertedCount: 14, skippedCount: 2, runCount: 2, lastImportedAt: '2026-12-23 02:05:00' }))
    const merged = mergeOperationRecordPage([first], [later], { page: 1, pageSize: 20, sortDir: 'desc' })
    expect(merged).toHaveLength(1)
    expect(merged[0]?.key).toBe('batch:7')
    expect(merged[0]?.batch).toMatchObject({ insertedCount: 14, skippedCount: 2, runCount: 2 })
  })

  it('puts a newly arrived batch at the top while retaining older current-page rows', () => {
    const old = auditRecord(1, '2026-12-23 01:00:00')
    const fresh = batchRecord(batch({ id: 8, lastImportedAt: '2026-12-23 03:00:00', createdAt: '2026-12-23 03:00:00' }))
    const merged = mergeOperationRecordPage([old], [fresh], { page: 1, pageSize: 20, sortDir: 'desc' })
    expect(merged.map((item) => item.key)).toEqual(['batch:8', 'audit:1'])
  })

  it('respects page boundaries and never exceeds the configured page size', () => {
    const existing = Array.from({ length: 3 }, (_, index) => auditRecord(index + 1, `2026-12-23 01:0${index}:00`))
    const incoming = Array.from({ length: 3 }, (_, index) => auditRecord(index + 2, `2026-12-23 01:0${index + 1}:00`))
    const merged = mergeOperationRecordPage(existing, incoming, { page: 1, pageSize: 3, sortDir: 'desc' })
    expect(merged).toHaveLength(3)
    expect(merged.map((item) => item.key)).toEqual(['audit:4', 'audit:3', 'audit:2'])

    const pageTwo = mergeOperationRecordPage(
      [auditRecord(2, '2026-12-23 01:01:00')],
      [auditRecord(2, '2026-12-23 01:01:00'), auditRecord(1, '2026-12-23 01:00:00')],
      { page: 2, pageSize: 2, sortDir: 'desc' },
    )
    expect(pageTwo.map((item) => item.key)).toEqual(['audit:2', 'audit:1'])
  })

  it('honours ascending sort used by the time column', () => {
    const older = auditRecord(1, '2026-12-23 01:00:00')
    const newer = auditRecord(2, '2026-12-23 02:00:00')
    const merged = mergeOperationRecordPage([older], [newer], { page: 1, pageSize: 20, sortDir: 'asc' })
    expect(merged.map((item) => item.key)).toEqual(['audit:1', 'audit:2'])
  })
})
