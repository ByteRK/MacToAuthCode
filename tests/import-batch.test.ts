import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Database } from '../server/db/database.js'
import { AuthCodeRepository } from '../server/repositories/auth-code-repository.js'
import { AuditService } from '../server/services/audit-service.js'
import { ExcelService, type ImportMeta } from '../server/services/excel-service.js'
import { ImportBatchService } from '../server/services/import-batch-service.js'
import { workbook } from './helpers/fixtures.js'

interface AuditRow {
  id: number
  action: string
  entity_type: string
  entity_id: number | null
  pid: string | null
  did: string | null
  message: string
  snapshot_json: string | null
}

describe('import batches, runs and row ledger', () => {
  let dir: string
  let database: Database
  let repo: AuthCodeRepository
  let audit: AuditService
  let batches: ImportBatchService
  let excel: ExcelService

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'auth-import-batch-test-'))
    database = new Database(join(dir, 'db.sqlite'), { dataDir: dir })
    repo = new AuthCodeRepository(database)
    audit = new AuditService(database)
    batches = new ImportBatchService(database, audit)
    excel = new ExcelService(repo, audit, 'Asia/Shanghai', batches)
  })
  afterEach(() => {
    vi.restoreAllMocks()
    try { database.close() } catch { /* some tests simulate a closed DB */ }
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })

  const codeCount = () => Number((database.raw.prepare('SELECT COUNT(*) count FROM auth_codes').get() as { count: number }).count)
  const auditRows = () => database.raw.prepare('SELECT id,action,entity_type,entity_id,pid,did,message,snapshot_json FROM audit_logs ORDER BY id').all() as unknown as AuditRow[]
  const countOf = (table: string) => Number((database.raw.prepare(`SELECT COUNT(*) count FROM ${table}`).get() as { count: number }).count)
  const mkRows = (count: number, start = 0, prefix = 'BULK') => Array.from({ length: count }, (_, index) => ({ pid: 'PID-A', did: `${prefix}-D${start + index}`, license: `${prefix}-L${start + index}`, model: 'M1' }))

  it('imports 250 rows into one batch with one summary audit row and complete row ledger', () => {
    const file = workbook(mkRows(250))
    const meta: ImportMeta = { fileName: 'bulk.xlsx', actor: 'admin', clientIp: '127.0.0.1' }
    const result = excel.import(file, 'BULK-250', '', meta)

    expect(result).toMatchObject({
      ok: true, totalRows: 250, inserted: 250, skipped: 0, sourceBatch: 'BULK-250', duplicates: [],
      batchKey: 'batch:BULK-250', runCount: 1, status: 'completed',
    })
    expect(result.batchId).toBeGreaterThan(0)
    expect(result.runId).toBeGreaterThan(0)
    expect(Number.isInteger(result.durationMs)).toBe(true)
    expect(result.durationMs).toBeGreaterThanOrEqual(0)
    expect(codeCount()).toBe(250)

    // Exactly one audit event for 250 inserted rows (no per-license rows anymore).
    const audits = auditRows()
    expect(audits).toHaveLength(1)
    const auditRow = audits[0]
    expect(auditRow).toMatchObject({
      action: 'imported', entity_type: 'import_batch', entity_id: result.batchId, pid: null, did: null,
      message: '导入「BULK-250」新增 250 · 跳过 0 · 失败 0',
    })
    const snapshot = JSON.parse(auditRow.snapshot_json!) as Record<string, unknown>
    expect(snapshot).toMatchObject({
      batchId: result.batchId, batchKey: 'batch:BULK-250', runId: result.runId, sourceBatch: 'BULK-250', fileName: 'bulk.xlsx',
      totalRows: 250, inserted: 250, skipped: 0, errorCount: 0, durationMs: result.durationMs, status: 'completed',
    })

    const batch = batches.getById(result.batchId)!
    expect(batch).toMatchObject({
      id: result.batchId, batchKey: 'batch:BULK-250', sourceBatch: 'BULK-250', fileName: 'bulk.xlsx', status: 'completed',
      legacy: false, runCount: 1, totalRows: 250, validCount: 250, insertedCount: 250, skippedCount: 0, duplicateCount: 0,
      errorCount: 0, durationMs: result.durationMs, actor: 'admin', clientIp: '127.0.0.1',
    })
    expect(batch.firstImportedAt).toBe(batch.lastImportedAt)
    expect(batch.firstImportedAt).toBeTruthy()

    const detail = batches.getDetail(result.batchId)!
    expect(detail.batch).toEqual(batch)
    expect(detail.runs).toHaveLength(1)
    expect(detail.runs[0]).toMatchObject({
      id: result.runId, batchId: result.batchId, runKey: null, fileName: 'bulk.xlsx', totalRows: 250, validCount: 250,
      insertedCount: 250, skippedCount: 0, errorCount: 0, durationMs: result.durationMs, auditLogId: auditRow.id,
      legacyAuditLogId: null, actor: 'admin', clientIp: '127.0.0.1', createdAt: batch.createdAt,
    })

    // Paged lazy row reads with contiguous Excel row numbers and record ids.
    const page1 = batches.listRows(result.batchId, { page: 1, pageSize: 100, outcome: 'all' })
    expect(page1).toMatchObject({ total: 250, page: 1, pageSize: 100 })
    expect(page1.items).toHaveLength(100)
    expect(page1.items[0]).toMatchObject({ batchId: result.batchId, runId: result.runId, rowNumber: 2, pid: 'PID-A', did: 'BULK-D0', outcome: 'inserted', reasonCode: 'inserted', reason: '导入成功', license: 'BULK-L0' })
    expect(page1.items[0].recordId).toBe(repo.findByPidDid('PID-A', 'BULK-D0')!.id)
    expect(page1.items[0].createdAt).toBe(batch.createdAt)
    const page3 = batches.listRows(result.batchId, { page: 3, pageSize: 100, outcome: 'all' })
    expect(page3.items).toHaveLength(50)
    expect(page3.items[0].rowNumber).toBe(202)
    expect(page3.items[49].rowNumber).toBe(251)
    expect(page3.items[49]).toMatchObject({ did: 'BULK-D249', outcome: 'inserted' })
    expect(countOf('import_batch_rows')).toBe(250)
    // Preview is read-only and now reports the existing batch.
    const preview = excel.preview(file, 'BULK-250')
    expect(preview).toMatchObject({ totalRows: 250, validCount: 0, duplicateCount: 250, sourceBatch: 'BULK-250', batchKey: 'batch:BULK-250' })
    expect(preview.existingBatch).toMatchObject({ id: result.batchId, insertedCount: 250, runCount: 1 })
    expect(countOf('import_batches')).toBe(1)
    expect(countOf('audit_logs')).toBe(1)
    expect(countOf('import_batch_rows')).toBe(250)
  })

  it('records duplicates (existing available, existing assigned, in-file) as skipped rows with duplicateLabel reasons', () => {
    repo.create({ pid: 'P1', did: 'DUP-A', license: 'OLD-A', payload: {} })
    repo.create({ pid: 'P2', did: 'DUP-B', license: 'OLD-B', payload: {} })
    repo.claimNext('P2', 'AA:BB:CC:11:22:33')
    const existingA = repo.findByPidDid('P1', 'DUP-A')!
    const existingB = repo.findByPidDid('P2', 'DUP-B')!
    const file = workbook([
      { pid: 'P1', did: 'DUP-A', license: 'NEW' },
      { pid: 'P2', did: 'DUP-B', license: 'NEW' },
      { pid: 'P3', did: 'NEW-X', license: 'L1', model: 'A' },
      { pid: 'P3', did: 'NEW-X', license: 'L1', model: 'A' },
      { pid: 'P4', did: 'NEW-Y', license: 'L2' },
    ])

    // preview: read-only, no batch / audit / row writes, new fields present.
    const preview = excel.preview(file, 'DUP')
    expect(preview).toMatchObject({ totalRows: 5, validCount: 2, duplicateCount: 3, sourceBatch: 'DUP', batchKey: 'batch:DUP', existingBatch: null })
    expect(preview.duplicates.map((item) => [item.row, item.pid, item.did, item.duplicateWith, item.duplicateLabel])).toEqual([
      [2, 'P1', 'DUP-A', 'available', '未分配'],
      [3, 'P2', 'DUP-B', 'assigned', '已分配'],
      [5, 'P3', 'NEW-X', 'file', '导入文件内'],
    ])
    expect([countOf('import_batches'), countOf('import_batch_runs'), countOf('import_batch_rows'), countOf('audit_logs')]).toEqual([0, 0, 0, 0])

    const result = excel.import(file, 'DUP', '', { fileName: 'dup.xlsx', actor: 'admin', clientIp: '127.0.0.1' })
    expect(result).toMatchObject({ ok: true, totalRows: 5, inserted: 2, skipped: 3, sourceBatch: 'DUP', batchKey: 'batch:DUP', runCount: 1, status: 'completed' })
    expect(result.duplicates.map((item) => [item.row, item.duplicateLabel])).toEqual([[2, '未分配'], [3, '已分配'], [5, '导入文件内']])
    expect(codeCount()).toBe(4)

    const batch = batches.getById(result.batchId)!
    expect(batch).toMatchObject({ totalRows: 5, validCount: 2, insertedCount: 2, skippedCount: 3, duplicateCount: 3, errorCount: 0, status: 'completed' })
    const rows = batches.listRows(result.batchId, { page: 1, pageSize: 20, outcome: 'all' }).items
    expect(rows.map((row) => [row.rowNumber, row.outcome, row.pid, row.did, row.reasonCode, row.reason])).toEqual([
      [2, 'skipped', 'P1', 'DUP-A', 'duplicate_available', '未分配'],
      [3, 'skipped', 'P2', 'DUP-B', 'duplicate_assigned', '已分配'],
      [4, 'inserted', 'P3', 'NEW-X', 'inserted', '导入成功'],
      [5, 'skipped', 'P3', 'NEW-X', 'duplicate_file', '导入文件内'],
      [6, 'inserted', 'P4', 'NEW-Y', 'inserted', '导入成功'],
    ])
    expect(rows[0].recordId).toBe(existingA.id)
    expect(rows[1].recordId).toBe(existingB.id)
    expect(rows[3].recordId).toBeNull()
    expect(rows[2].recordId).toBe(repo.findByPidDid('P3', 'NEW-X')!.id)
    expect(rows[4].recordId).toBe(repo.findByPidDid('P4', 'NEW-Y')!.id)
    expect(rows[0].license).toBe('NEW')
    expect(rows[0].legacyAuditLogId).toBeNull()

    const audits = auditRows()
    expect(audits).toHaveLength(1)
    expect(audits[0].message).toBe('导入「DUP」新增 2 · 跳过 3 · 失败 0')
    expect((JSON.parse(audits[0].snapshot_json!) as Record<string, unknown>)).toMatchObject({ inserted: 2, skipped: 3, errorCount: 0, status: 'completed' })

    // Preview after import reports the merged batch and sees the newly inserted records as duplicates.
    const previewAfter = excel.preview(file, 'DUP')
    expect(previewAfter.existingBatch).toMatchObject({ id: result.batchId, insertedCount: 2, skippedCount: 3, totalRows: 5 })
    expect(previewAfter.duplicates).toHaveLength(5)
    expect(countOf('import_batches')).toBe(1)
    expect(countOf('import_batch_runs')).toBe(1)
    expect(countOf('import_batch_rows')).toBe(5)
  })

  it('merges repeated imports of the same sourceBatch into one batch while keeping runs, rows and per-run audit summaries', () => {
    const file1 = workbook(mkRows(40, 0, 'MERGE'))
    const result1 = excel.import(file1, 'MERGE', '', { fileName: 'a.xlsx', actor: 'admin', clientIp: '127.0.0.1' })
    expect(result1).toMatchObject({ inserted: 40, totalRows: 40, runCount: 1, batchKey: 'batch:MERGE', status: 'completed' })

    const file2 = workbook([
      ...mkRows(10, 40, 'MERGE'),
      { pid: 'PID-A', did: 'MERGE-D0', license: 'dup' },
      { pid: 'PID-A', did: 'MERGE-D49', license: 'dup' },
    ])
    const result2 = excel.import(file2, 'MERGE', '', { fileName: 'b.xlsx', actor: 'operator', clientIp: '10.0.0.2', runKey: 'merge-run-2' })
    expect(result2).toMatchObject({ ok: true, totalRows: 12, inserted: 10, skipped: 2, runCount: 2, batchKey: 'batch:MERGE', batchId: result1.batchId, status: 'completed' })
    expect(result2.runId).not.toBe(result1.runId)
    expect(result2.duplicates.map((item) => [item.row, item.duplicateWith, item.duplicateLabel])).toEqual([[12, 'available', '未分配'], [13, 'file', '导入文件内']])
    expect(codeCount()).toBe(50)

    // One batch row, cumulative counters, both files listed; first/last timestamps widened.
    expect(countOf('import_batches')).toBe(1)
    const batch = batches.getById(result1.batchId)!
    expect(batch).toMatchObject({
      runCount: 2, totalRows: 52, validCount: 50, insertedCount: 50, skippedCount: 2, duplicateCount: 2, errorCount: 0,
      fileName: 'a.xlsx, b.xlsx', actor: 'operator', clientIp: '10.0.0.2', status: 'completed', legacy: false,
    })
    expect(batch.firstImportedAt! <= batch.lastImportedAt!).toBe(true)

    const detail = batches.getDetail(result1.batchId)!
    expect(detail.runs).toHaveLength(2)
    expect(detail.runs[0]).toMatchObject({ id: result1.runId, fileName: 'a.xlsx', totalRows: 40, validCount: 40, insertedCount: 40, skippedCount: 0, errorCount: 0, runKey: null, actor: 'admin', clientIp: '127.0.0.1' })
    expect(detail.runs[1]).toMatchObject({ id: result2.runId, fileName: 'b.xlsx', totalRows: 12, validCount: 10, insertedCount: 10, skippedCount: 2, errorCount: 0, runKey: 'merge-run-2', actor: 'operator', clientIp: '10.0.0.2' })
    expect(detail.runs[0].auditLogId).not.toBeNull()
    expect(detail.runs[1].auditLogId).not.toBeNull()
    expect(detail.runs[0].auditLogId).not.toBe(detail.runs[1].auditLogId)

    // Rows stay traceable to their run; duplicate reasons survive the merge.
    expect(countOf('import_batch_runs')).toBe(2)
    expect(countOf('import_batch_rows')).toBe(52)
    const rowsRun1 = batches.queryRows(result1.batchId, { page: 1, pageSize: 200, outcome: 'all' }).items.filter((row) => row.runId === result1.runId)
    const rowsRun2 = batches.queryRows(result1.batchId, { page: 1, pageSize: 200, outcome: 'all' }).items.filter((row) => row.runId === result2.runId)
    expect(rowsRun1).toHaveLength(40)
    expect(rowsRun2).toHaveLength(12)
    expect(rowsRun2.map((row) => row.rowNumber)).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13])
    expect(rowsRun2.filter((row) => row.outcome === 'skipped').map((row) => row.reason)).toEqual(['未分配', '导入文件内'])
    expect(batches.queryRows(result1.batchId, { page: 1, pageSize: 200, outcome: 'skipped' }).total).toBe(2)
    // MERGE-D49 appears in run 1 (inserted) and run 2 (in-file duplicate): both rows are traceable.
    expect(batches.queryRows(result1.batchId, { page: 1, pageSize: 200, search: 'MERGE-D49' }).total).toBe(2)

    // One summary audit row per run (never per row); old events are not rewritten.
    const audits = auditRows()
    expect(audits).toHaveLength(2)
    expect(audits.map((row) => row.message)).toEqual([
      '导入「MERGE」新增 40 · 跳过 0 · 失败 0',
      '导入「MERGE」新增 10 · 跳过 2 · 失败 0',
    ])
    expect(audits.map((row) => row.entity_id)).toEqual([result1.batchId, result1.batchId])
    expect(audits.map((row) => row.id)).toEqual([detail.runs[0].auditLogId, detail.runs[1].auditLogId])
    const snapshot2 = JSON.parse(audits[1].snapshot_json!) as Record<string, unknown>
    expect(snapshot2).toMatchObject({ batchId: result1.batchId, batchKey: 'batch:MERGE', runId: result2.runId, sourceBatch: 'MERGE', fileName: 'b.xlsx', totalRows: 12, inserted: 10, skipped: 2, errorCount: 0, status: 'completed' })

    // runKey idempotency: replaying the same run returns the stored run, inserting nothing.
    const replay = excel.import(workbook(mkRows(3, 900, 'OTHER')), 'MERGE', '', { fileName: 'retry.xlsx', runKey: 'merge-run-2' })
    expect(replay).toMatchObject({ ok: true, totalRows: 12, inserted: 10, skipped: 2, sourceBatch: 'MERGE', batchId: result1.batchId, batchKey: 'batch:MERGE', runId: result2.runId, runCount: 2, durationMs: result2.durationMs, status: 'completed' })
    expect(replay.duplicates.map((item) => [item.row, item.duplicateWith, item.duplicateLabel])).toEqual([[12, 'available', '未分配'], [13, 'file', '导入文件内']])
    expect([codeCount(), countOf('import_batches'), countOf('import_batch_runs'), countOf('import_batch_rows'), countOf('audit_logs')]).toEqual([50, 1, 2, 52, 2])
    expect(batches.getDetail(result1.batchId)!.batch).toEqual(batch)
  })

  it('records a failed batch with error rows and one failed summary when validation fails, then merges a successful retry', () => {
    const badFile = workbook([
      { pid: 'P1', did: '', license: 'L1' },
      { pid: 'P1', did: 'D2', license: '' },
      { pid: 'P1', did: 'D3', license: 'L3' },
    ])

    // Preview must throw the original error with details and write nothing.
    let previewError: (Error & { details?: string[] }) | undefined
    try { excel.preview(badFile, 'BAD') } catch (error) { previewError = error as Error & { details?: string[] } }
    expect(previewError?.message).toBe('导入校验失败')
    expect(previewError?.details).toEqual(['第 2 行：did 不能为空', '第 3 行：license 不能为空'])
    expect([codeCount(), countOf('import_batches'), countOf('import_batch_runs'), countOf('import_batch_rows'), countOf('audit_logs')]).toEqual([0, 0, 0, 0, 0])

    let importError: (Error & { details?: string[] }) | undefined
    try { excel.import(badFile, 'BAD', '', { fileName: 'bad.xlsx', actor: 'admin', clientIp: '127.0.0.1' }) } catch (error) { importError = error as Error & { details?: string[] } }
    expect(importError?.message).toBe('导入校验失败')
    expect(importError?.details).toEqual(['第 2 行：did 不能为空', '第 3 行：license 不能为空'])
    expect(codeCount()).toBe(0)

    const failedBatch = batches.list({ page: 1, pageSize: 20 }).items[0]
    expect(failedBatch).toMatchObject({
      batchKey: 'batch:BAD', sourceBatch: 'BAD', fileName: 'bad.xlsx', status: 'failed', legacy: false, runCount: 1,
      totalRows: 3, validCount: 1, insertedCount: 0, skippedCount: 0, duplicateCount: 0, errorCount: 2, actor: 'admin', clientIp: '127.0.0.1',
    })
    const failedDetail = batches.getDetail(failedBatch.id)!
    expect(failedDetail.runs).toHaveLength(1)
    expect(failedDetail.runs[0]).toMatchObject({ totalRows: 3, validCount: 1, insertedCount: 0, skippedCount: 0, errorCount: 2, fileName: 'bad.xlsx' })
    const failedRows = batches.listRows(failedBatch.id, { page: 1, pageSize: 20, outcome: 'all' }).items
    expect(failedRows.map((row) => [row.rowNumber, row.outcome, row.pid, row.did, row.reasonCode, row.reason])).toEqual([
      [2, 'error', 'P1', '', 'validation_error', 'did 不能为空'],
      [3, 'error', 'P1', 'D2', 'validation_error', 'license 不能为空'],
    ])
    expect(batches.listRows(failedBatch.id, { page: 1, pageSize: 20, outcome: 'error' }).total).toBe(2)
    expect(batches.listRows(failedBatch.id, { page: 1, pageSize: 20, outcome: 'inserted' }).total).toBe(0)

    let audits = auditRows()
    expect(audits).toHaveLength(1)
    expect(audits[0]).toMatchObject({ action: 'imported', entity_type: 'import_batch', entity_id: failedBatch.id, message: '导入「BAD」新增 0 · 跳过 0 · 失败 2' })
    expect(JSON.parse(audits[0].snapshot_json!)).toMatchObject({ batchId: failedBatch.id, batchKey: 'batch:BAD', runId: failedDetail.runs[0].id, sourceBatch: 'BAD', fileName: 'bad.xlsx', totalRows: 3, inserted: 0, skipped: 0, errorCount: 2, status: 'failed' })
    expect(failedDetail.runs[0].auditLogId).toBe(audits[0].id)

    // File-level validation errors (missing required column) also become a failed batch.
    const missingColumn = workbook([{ did: 'D10', license: 'L10' }])
    let columnError: Error | undefined
    try { excel.import(missingColumn, 'BADCOL') } catch (error) { columnError = error as Error }
    expect(columnError?.message).toBe('导入文件缺少必填列：pid')
    const columnBatch = batches.list({ page: 1, pageSize: 20, search: 'BADCOL' }).items[0]
    expect(columnBatch).toMatchObject({ sourceBatch: 'BADCOL', status: 'failed', errorCount: 1, insertedCount: 0, totalRows: 1, runCount: 1 })
    const columnRows = batches.listRows(columnBatch.id, { page: 1, pageSize: 20 }).items
    expect(columnRows).toHaveLength(1)
    expect(columnRows[0]).toMatchObject({ rowNumber: 0, outcome: 'error', reasonCode: 'import_error', reason: '导入文件缺少必填列：pid' })

    // Retrying the same sourceBatch merges into the failed batch: error history is kept, status becomes partial.
    const retry = excel.import(workbook([
      { pid: 'P1', did: 'D3', license: 'L3' },
      { pid: 'P1', did: 'D4', license: 'L4' },
    ]), 'BAD', '', { fileName: 'good.xlsx', actor: 'admin', clientIp: '127.0.0.1' })
    expect(retry).toMatchObject({ inserted: 2, skipped: 0, totalRows: 2, batchId: failedBatch.id, runCount: 2, status: 'partial' })
    expect(codeCount()).toBe(2)
    const merged = batches.getById(failedBatch.id)!
    expect(merged).toMatchObject({ status: 'partial', runCount: 2, totalRows: 5, validCount: 3, insertedCount: 2, errorCount: 2, skippedCount: 0, fileName: 'bad.xlsx, good.xlsx' })
    expect(batches.getDetail(failedBatch.id)!.runs.map((run) => run.errorCount)).toEqual([2, 0])
    expect(batches.listRows(failedBatch.id, { page: 1, pageSize: 20 }).total).toBe(4) // 2 errors + 2 retried inserts
    expect(countOf('import_batch_rows')).toBe(5) // + 1 file-level error row of the BADCOL batch
    audits = auditRows()
    expect(audits.map((row) => row.message)).toEqual([
      '导入「BAD」新增 0 · 跳过 0 · 失败 2',
      '导入「BADCOL」新增 0 · 跳过 0 · 失败 1',
      '导入「BAD」新增 2 · 跳过 0 · 失败 0',
    ])
    expect(audits[2].entity_id).toBe(failedBatch.id)
    expect((JSON.parse(audits[2].snapshot_json!) as Record<string, unknown>).status).toBe('completed')
  })

  it('rolls back inserted rows when the write transaction fails, records a failed batch, and does not keep partial data', () => {
    const original = repo.create.bind(repo)
    let calls = 0
    const spy = vi.spyOn(repo, 'create').mockImplementation((input) => {
      calls++
      if (calls === 2) throw new Error('注入写入失败')
      return original(input)
    })
    const file = workbook([
      { pid: 'RB', did: 'RB-1', license: 'L1' },
      { pid: 'RB', did: 'RB-2', license: 'L2' },
    ])
    let error: Error | undefined
    try { excel.import(file, 'ROLLBACK', '', { fileName: 'rollback.xlsx', actor: 'admin', clientIp: '127.0.0.1' }) } catch (caught) { error = caught as Error }
    expect(error?.message).toBe('注入写入失败')
    spy.mockRestore()

    // The first repo.create happened inside the transaction but was rolled back.
    expect(codeCount()).toBe(0)
    expect(countOf('import_batches')).toBe(1)
    expect(countOf('import_batch_runs')).toBe(1)
    const batch = batches.list({ page: 1, pageSize: 20 }).items[0]
    expect(batch).toMatchObject({ sourceBatch: 'ROLLBACK', status: 'failed', runCount: 1, totalRows: 2, insertedCount: 0, errorCount: 1, fileName: 'rollback.xlsx' })
    const rows = batches.listRows(batch.id, { page: 1, pageSize: 20 }).items
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ rowNumber: 3, outcome: 'error', pid: 'RB', did: 'RB-2', reason: '注入写入失败', reasonCode: 'import_error' })
    let audits = auditRows()
    expect(audits).toHaveLength(1)
    expect(audits[0].message).toBe('导入「ROLLBACK」新增 0 · 跳过 0 · 失败 1')
    expect(JSON.parse(audits[0].snapshot_json!)).toMatchObject({ status: 'failed', inserted: 0, errorCount: 1, totalRows: 2 })

    // A later successful retry reuses the batch and accumulates counters.
    const retry = excel.import(file, 'ROLLBACK', '', { fileName: 'retry.xlsx' })
    expect(retry).toMatchObject({ inserted: 2, skipped: 0, totalRows: 2, batchId: batch.id, runCount: 2, status: 'partial' })
    expect(codeCount()).toBe(2)
    expect(batches.getById(batch.id)).toMatchObject({ insertedCount: 2, errorCount: 1, totalRows: 4, validCount: 3, runCount: 2, status: 'partial', fileName: 'rollback.xlsx, retry.xlsx' })
    expect(countOf('import_batch_rows')).toBe(3)
    audits = auditRows()
    expect(audits).toHaveLength(2)
    expect(audits[1].message).toBe('导入「ROLLBACK」新增 2 · 跳过 0 · 失败 0')
  })

  it('keeps the old ExcelService constructor and legacy return fields while adding the new ledger fields', () => {
    const legacyService = new ExcelService(repo, audit) // 3-argument constructor still supported
    const file = workbook([
      { pid: 'LEGACY', did: 'L-1', license: 'LIC-1', model: 'A' },
      { pid: 'LEGACY', did: 'L-2', license: 'LIC-2', model: 'B' },
    ])
    const preview = legacyService.preview(file, 'OLD-API')
    expect(preview).toMatchObject({ totalRows: 2, validCount: 2, duplicateCount: 0, sourceBatch: 'OLD-API', batchKey: 'batch:OLD-API', existingBatch: null })
    expect(preview.duplicates).toEqual([])
    const result = legacyService.import(file, 'OLD-API')
    expect(result).toMatchObject({ ok: true, totalRows: 2, inserted: 2, skipped: 0, sourceBatch: 'OLD-API', duplicates: [], batchKey: 'batch:OLD-API', runCount: 1, status: 'completed' })
    expect(result.batchId).toBeGreaterThan(0)
    expect(result.runId).toBeGreaterThan(0)
    expect(typeof result.durationMs).toBe('number')
    expect(repo.findByPidDid('LEGACY', 'L-1')).toMatchObject({ sourceBatch: 'OLD-API', payload: { did: 'L-1', license: 'LIC-1', model: 'A' } })
    expect(countOf('audit_logs')).toBe(1)
    expect(auditRows()[0]).toMatchObject({ action: 'imported', entity_type: 'import_batch', entity_id: result.batchId })
  })

  it('replays a failed runKey as a failed result without inserting the retried file, and accepts a fresh runKey', () => {
    const bad = workbook([
      { pid: 'RP', did: 'RP-1', license: '' },
      { pid: 'RP', did: 'RP-2', license: 'L2' },
    ])
    expect(() => excel.import(bad, 'REPLAY', '', { runKey: 'rk-fail', fileName: 'bad.xlsx' })).toThrow('导入校验失败')
    const failedBatch = batches.list({ page: 1, pageSize: 20 }).items[0]
    expect(failedBatch).toMatchObject({ status: 'failed', runCount: 1, errorCount: 1, insertedCount: 0, totalRows: 2 })
    const failedRunId = batches.getDetail(failedBatch.id)!.runs[0].id

    // The frontend may retry the same attempt key with a fixed file: the stored failed run wins and
    // nothing is inserted. The status stays `failed` so the client rotates its key.
    const good = workbook([
      { pid: 'RP', did: 'RP-1', license: 'L1' },
      { pid: 'RP', did: 'RP-2', license: 'L2' },
    ])
    const replay = excel.import(good, 'REPLAY', '', { runKey: 'rk-fail', fileName: 'good.xlsx' })
    expect(replay).toMatchObject({ ok: true, totalRows: 2, inserted: 0, skipped: 0, batchId: failedBatch.id, runId: failedRunId, runCount: 1, status: 'failed', duplicates: [] })
    expect(codeCount()).toBe(0)
    expect(countOf('import_batch_runs')).toBe(1)
    expect(countOf('import_batch_rows')).toBe(1)
    expect(countOf('audit_logs')).toBe(1)
    expect(batches.getById(failedBatch.id)).toMatchObject({ status: 'failed', runCount: 1, insertedCount: 0, errorCount: 1, fileName: 'bad.xlsx' })

    // A fresh runKey performs the real import and merges into the same batch (failed → partial).
    const fresh = excel.import(good, 'REPLAY', '', { runKey: 'rk-ok', fileName: 'good.xlsx' })
    expect(fresh).toMatchObject({ ok: true, totalRows: 2, inserted: 2, skipped: 0, batchId: failedBatch.id, runCount: 2, status: 'partial' })
    expect(codeCount()).toBe(2)
    expect(countOf('import_batch_runs')).toBe(2)
    expect(countOf('import_batch_rows')).toBe(3) // 1 error + 2 inserted
    const audits = auditRows()
    expect(audits).toHaveLength(2)
    expect(audits[1].message).toBe('导入「REPLAY」新增 2 · 跳过 0 · 失败 0')
  })
})
