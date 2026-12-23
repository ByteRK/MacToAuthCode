// Shared helpers for the 操作记录 (LOG) suites.
import { apiGet, awaitListResponse, openFilterDropdown, pickDropdownOption, qs, readRecordTable, waitForHeading, waitTableSettled } from '../../lib/ui.mjs'
import { openPage } from './common.mjs'
import { utcToShanghai } from './allocations.mjs'

export const LOG_PATH = '/api/admin/records/logs'

export const ACTION_LABELS = {
  assigned: '新分配',
  reused: '重复返回',
  exhausted: '库存不足',
  distribution_stopped: '分发已停止',
  created: '新增',
  updated: '编辑',
  deleted: '删除',
  unbound: '解除绑定',
  imported: '导入批次',
  adb_write_succeeded: 'ADB 写入成功',
  adb_write_failed: 'ADB 写入失败',
  telnet_write_succeeded: 'Telnet 写入成功',
  telnet_write_failed: 'Telnet 写入失败',
  production_counter_started: '启动计数',
  production_counter_cancelled: '取消计数',
  migrated: '数据迁移',
  production_counter_stopped: '关闭计数',
  production_counter_reset: '复位计数',
}

export const actionLabel = (key) => ACTION_LABELS[key] ?? key

export const FILTERABLE_ACTION_LABELS = [
  '新分配', '重复返回', '库存不足', '分发已停止', '新增', '编辑', '删除', '解除绑定', '导入批次',
  'ADB 写入成功', 'ADB 写入失败', 'Telnet 写入成功', 'Telnet 写入失败', '启动计数', '取消计数',
]

export async function openLogs(profile, { viewport = 'desktop', path = '/logs', waitRows = true } = {}) {
  const o = await openPage(profile, { path, viewport })
  await waitForHeading(o.page, '操作记录')
  if (waitRows) await o.page.locator('.el-table__body tbody tr').first().waitFor({ state: 'visible', timeout: 10000 })
  await waitTableSettled(o.page)
  await o.page.waitForTimeout(220)
  return o
}

export async function logsRows(page) {
  return (await readRecordTable(page)).rows
}

export async function logsOracle(context, baseUrl, params = {}) {
  return apiGet(context, baseUrl, `${LOG_PATH}${qs({ page: 1, pageSize: 20, ...params })}`)
}

/** Assert every desktop log row is consistent with the API page (order, time, labels, summary, action). */
export function assertLogRowsMatch(c, rows, oracle, label) {
  c.equal(rows.length, oracle.items.length, `${label}：行数应与接口一致（${oracle.items.length}）`)
  oracle.items.forEach((item, i) => {
    const row = rows[i]
    const prefix = `${label}[${i}] ${item.key}`
    c.equal(row['时间'], utcToShanghai(item.createdAt), `${prefix} 时间应为显示时区 ${utcToShanghai(item.createdAt)}`)
    c.equal(row['动作'], actionLabel(item.action), `${prefix} 动作标签`)
    const pidExpected = item.pid ? (item.pidRemark ? `${item.pid} ${item.pidRemark}` : String(item.pid)) : '—'
    c.equal(row.PID, pidExpected, `${prefix} PID/备注`)
    c.equal(row.MAC, item.mac || '—', `${prefix} MAC`)
    c.equal(row['来源 IP'], item.clientIp || '—', `${prefix} 来源 IP`)
    const isBatch = item.kind === 'import_batch' || !!item.batch
    c.check(String(row['操作']).includes(isBatch ? '明细' : '详情'), `${prefix} 行操作应为 ${isBatch ? '明细' : '详情'}，实际「${row['操作']}」`)
    const summary = row['摘要'] || ''
    if (isBatch) {
      const b = item.batch || {}
      const sourceBatch = b.sourceBatch ?? item.sourceBatch ?? ''
      c.includes(summary, sourceBatch, `${prefix} 摘要应包含批次名`)
      c.includes(summary, `新增 ${b.insertedCount}`, `${prefix} 摘要应包含新增计数`)
      c.includes(summary, `跳过 ${b.skippedCount}`, `${prefix} 摘要应包含跳过计数`)
      if (Number(b.errorCount) > 0) c.includes(summary, `失败 ${b.errorCount}`, `${prefix} 摘要应包含失败计数`)
      if (b.legacy) c.includes(summary, '历史', `${prefix} 历史批次应带「历史」`)
      if (Number(b.runCount) > 1 && !b.legacy) c.includes(summary, `合并 ${b.runCount} 次`, `${prefix} 同批次多次导入应显示合并次数`)
      if (!(Number(b.runCount) > 1)) c.check(!summary.includes('合并'), `${prefix} 单次批次不应显示「合并 N 次」`)
    } else {
      c.equal(summary, item.message || '—', `${prefix} 摘要应等于接口 message`)
    }
  })
}

/** Wait for the next logs list response. */
export function awaitLogs(page) {
  return awaitListResponse(page, 'logs')
}

/** Toggle one option in the 动作 multi-select (keeps other selections), then close the popper. */
export async function toggleLogAction(page, optionText) {
  const dd = await openFilterDropdown(page, '动作')
  const waiter = awaitLogs(page)
  await pickDropdownOption(dd, optionText)
  await waiter
  await waitTableSettled(page)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(220)
  await waitTableSettled(page)
}

export { utcToShanghai, apiGet, qs, waitTableSettled }
