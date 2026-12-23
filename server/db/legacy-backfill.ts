import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'

/**
 * v3 backfill for the import ledger.
 *
 * The old application wrote one `audit_logs` row (action='imported', entity_type='auth_code')
 * for every imported license. Those rows stay untouched forever; this module only mirrors them
 * into `import_batches` / `import_batch_runs` / `import_batch_rows` so the new pages can show
 * one summary per business batch instead of thousands of single-row events.
 */

export type ImportBatchStatusValue = 'completed' | 'partial' | 'failed'

export interface BackfillResult {
  batches: number
  runs: number
  rows: number
}

/** A failed import (error rows and no inserted row) is `failed`; mixed results are `partial`. */
export function batchStatusFor(errorCount: number, insertedCount: number): ImportBatchStatusValue {
  if (errorCount > 0) return insertedCount > 0 ? 'partial' : 'failed'
  return 'completed'
}

export function batchKeyForSource(sourceBatch: string): string {
  return `batch:${sourceBatch.trim()}`
}

export function shortHash(value: string, length = 12): string {
  return createHash('sha1').update(value).digest('hex').slice(0, length)
}

/** Fallback key for historical imported rows whose auth code (and source batch) no longer exists. */
export function legacyBatchKey(date: string, message: string): string {
  return `legacy:${date}:${shortHash(message)}`
}

export function batchSummaryMessage(sourceBatch: string, inserted: number, skipped: number, errorCount: number): string {
  return `导入「${sourceBatch}」新增 ${inserted} · 跳过 ${skipped} · 失败 ${errorCount}`
}

interface LegacyLogRow {
  id: number
  entity_id: number | null
  pid: string | null
  did: string | null
  message: string | null
  created_at: string
  source_batch: string | null
  license: string | null
  code_pid: string | null
  code_did: string | null
}

interface LegacyGroup {
  batchKey: string
  sourceBatch: string
  rows: LegacyLogRow[]
}

/**
 * Mirrors historical imported audit rows into the import ledger.
 *
 * Idempotent: rows already linked through `import_batch_rows.legacy_audit_log_id` are skipped,
 * so a repeated call (or a retried migration after a partial/manual repair) never duplicates data.
 * It never writes to `audit_logs` and never updates/deletes any old table.
 */
export function backfillLegacyImportLogs(db: DatabaseSync): BackfillResult {
  const logs = db.prepare(`SELECT a.id, a.entity_id, a.pid, a.did, a.message, a.created_at,
      c.source_batch, c.license, c.pid AS code_pid, c.did AS code_did
    FROM audit_logs a LEFT JOIN auth_codes c ON c.id = a.entity_id
    WHERE a.action = 'imported' AND COALESCE(a.entity_type, 'auth_code') <> 'import_batch'
    ORDER BY a.created_at ASC, a.id ASC`).all() as unknown as LegacyLogRow[]
  if (!logs.length) return { batches: 0, runs: 0, rows: 0 }

  const already = new Set(
    (db.prepare('SELECT legacy_audit_log_id FROM import_batch_rows WHERE legacy_audit_log_id IS NOT NULL').all() as { legacy_audit_log_id: number }[])
      .map((row) => Number(row.legacy_audit_log_id)),
  )

  const groups = new Map<string, LegacyGroup>()
  for (const row of logs) {
    if (already.has(Number(row.id))) continue
    const sourceBatch = String(row.source_batch ?? '').trim()
    const date = String(row.created_at ?? '').slice(0, 10)
    const message = String(row.message ?? '')
    const batchKey = sourceBatch ? batchKeyForSource(sourceBatch) : legacyBatchKey(date, message)
    let group = groups.get(batchKey)
    if (!group) {
      // Historical rows without a resolvable source batch are labelled by date + original message.
      const label = sourceBatch || `${date} ${message}`.trim() || '历史导入'
      group = { batchKey, sourceBatch: label, rows: [] }
      groups.set(batchKey, group)
    }
    group.rows.push(row)
  }

  let batches = 0, runs = 0, rows = 0
  const selectBatch = db.prepare(`SELECT id, run_count, total_rows, valid_count, inserted_count, error_count,
      first_imported_at, last_imported_at, created_at, updated_at FROM import_batches WHERE batch_key = ?`)
  const insertBatch = db.prepare(`INSERT INTO import_batches(
      batch_key, source_batch, file_name, status, legacy, run_count, total_rows, valid_count, inserted_count,
      skipped_count, duplicate_count, error_count, duration_ms, actor, client_ip, first_imported_at,
      last_imported_at, metadata_json, created_at, updated_at
    ) VALUES(?,?,'','completed',1,0,0,0,0,0,0,0,0,'',NULL,?,?,?,?,?)`)
  const insertRun = db.prepare(`INSERT INTO import_batch_runs(
      batch_id, run_key, file_name, total_rows, valid_count, inserted_count, skipped_count, duplicate_count,
      error_count, duration_ms, audit_log_id, legacy_audit_log_id, actor, client_ip, created_at
    ) VALUES(?,NULL,'',?,?,?,0,0,0,0,NULL,?,'',NULL,?)`)
  const insertRow = db.prepare(`INSERT INTO import_batch_rows(
      batch_id, run_id, row_number, pid, did, license, outcome, reason_code, reason, record_id,
      legacy_audit_log_id, created_at
    ) VALUES(?,?,?,?,?,?,'inserted','legacy_import','历史导入记录',?,?,?)`)
  const updateBatch = db.prepare(`UPDATE import_batches SET source_batch = ?, legacy = 1, run_count = ?,
      total_rows = ?, valid_count = ?, inserted_count = ?, error_count = ?, first_imported_at = ?,
      last_imported_at = ?, created_at = ?, updated_at = ?, status = ? WHERE id = ?`)

  for (const group of groups.values()) {
    const first = group.rows[0], last = group.rows[group.rows.length - 1]
    const minAt = String(first.created_at)
    const maxAt = String(last.created_at)
    const count = group.rows.length
    let existing = selectBatch.get(group.batchKey) as {
      id: number; run_count: number; total_rows: number; valid_count: number; inserted_count: number; error_count: number
      first_imported_at: string | null; last_imported_at: string | null; created_at: string; updated_at: string
    } | undefined
    let batchId: number
    if (!existing) {
      const inserted = insertBatch.run(group.batchKey, group.sourceBatch, minAt, maxAt, JSON.stringify({ legacy: true, backfilled: true }), minAt, maxAt)
      batchId = Number(inserted.lastInsertRowid)
      batches++
      existing = {
        id: batchId, run_count: 0, total_rows: 0, valid_count: 0, inserted_count: 0, error_count: 0,
        first_imported_at: null, last_imported_at: null, created_at: minAt, updated_at: minAt,
      }
    } else {
      batchId = Number(existing.id)
    }

    // One legacy run per historical group; the lowest audit log id identifies the run, every row
    // keeps its own legacy_audit_log_id so repeated backfills are idempotent.
    const runId = Number(insertRun.run(batchId, count, count, count, Number(first.id), minAt).lastInsertRowid)
    runs++
    group.rows.forEach((row, index) => {
      insertRow.run(
        batchId, runId, index + 1,
        String(row.pid ?? row.code_pid ?? '').trim(), String(row.did ?? row.code_did ?? '').trim(),
        row.license ?? null, row.entity_id === null || row.entity_id === undefined ? null : Number(row.entity_id),
        Number(row.id), String(row.created_at),
      )
      rows++
    })

    const insertedCount = existing.inserted_count + count
    const errorCount = existing.error_count
    const firstImportedAt = existing.first_imported_at && existing.first_imported_at <= minAt ? existing.first_imported_at : minAt
    const lastImportedAt = existing.last_imported_at && existing.last_imported_at >= maxAt ? existing.last_imported_at : maxAt
    const createdAt = existing.created_at && existing.created_at <= minAt ? existing.created_at : minAt
    const updatedAt = existing.updated_at && existing.updated_at >= maxAt ? existing.updated_at : maxAt
    updateBatch.run(
      group.sourceBatch || '', existing.run_count + 1, existing.total_rows + count, existing.valid_count + count,
      insertedCount, errorCount, firstImportedAt, lastImportedAt, createdAt, updatedAt,
      batchStatusFor(errorCount, insertedCount), batchId,
    )
  }

  return { batches, runs, rows }
}
