import type { OperationRecord } from '../../shared/contracts'

export interface MergeOptions {
  page?: number
  pageSize?: number
  sortDir?: 'asc' | 'desc'
}

function timeOf(record: OperationRecord) {
  return `${record.createdAt}|${record.key}`
}

/**
 * Merge a background page refresh into what the user is already reading.
 *
 * The key is the same batch key for import summaries, so incremental imports update the
 * existing row's counters in place instead of appending a duplicate. On page 1 new rows
 * enter at the top; other pages keep the server's current page boundary to avoid
 * dragging rows across pages. The returned list never exceeds the configured page size.
 */
export function mergeOperationRecordPage(
  existing: OperationRecord[],
  incoming: OperationRecord[],
  options: MergeOptions = {},
): OperationRecord[] {
  const page = options.page ?? 1
  const pageSize = options.pageSize ?? Math.max(incoming.length, existing.length, 20)
  const sortDir = options.sortDir ?? 'desc'
  const previous = new Map(existing.map((row) => [row.key, row]))
  const incomingMap = new Map(incoming.map((row) => [row.key, row]))
  const combined = incoming.map((row) => {
    const prior = previous.get(row.key)
    if (prior?.batch && row.batch) {
      // Keep any richer local batch metadata while the server's latest counters win.
      return { ...prior, ...row, batch: { ...prior.batch, ...row.batch } }
    }
    return row
  })

  if (page === 1) {
    const seen = new Set(combined.map((row) => row.key))
    for (const row of existing) {
      if (!seen.has(row.key) && !incomingMap.has(row.key)) combined.push(row)
    }
  }

  const direction = sortDir === 'asc' ? 1 : -1
  return combined
    .sort((left, right) => timeOf(left).localeCompare(timeOf(right)) * direction)
    .slice(0, pageSize)
}
