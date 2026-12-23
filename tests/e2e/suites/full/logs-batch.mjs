// LOG (import-write profile) — 同批次聚合/不刷屏、批次明细懒加载与摘要/runs、明细分页/筛选/错误行、
// 日志导出、实时日志分页、自动刷新增量合并。
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { QA_TMP_DIR } from '../../lib/config.mjs'
import { makeWorkbook } from '../../lib/fixtures.mjs'
import {
  apiGet, awaitListResponse, clearToasts, clickAndDownload, detailToMap, nextPage, openFilterDropdown, pickDropdownOption, qs,
  readDetailLists, readDownloadedWorkbook, readPagination, readScopedPagination, readScopedTable, readSegmented,
  resetFilters, rowByText, scopeNextPage, scopeSetPageSize, searchRecords, setPageSize, sleep, waitDrawerClosed,
  waitForDrawer, waitForEmptyState, waitForToast, waitTableSettled, SEL,
} from '../../lib/ui.mjs'
import { openPage } from './common.mjs'
import {
  actionLabel, assertLogRowsMatch, awaitLogs, logsOracle, logsRows, openLogs, toggleLogAction, utcToShanghai, LOG_PATH,
} from './logs-common.mjs'

const MERGE = 'QA-E2E-合并批次'
const PAGE_BATCH = 'QA-E2E-分页批次'
const LOG_EXPORT_HEADERS = ['时间', '动作', 'PID', '产品备注', 'MAC', 'DID', '来源 IP', '批次', '摘要', '批次状态', '导入成功数', '跳过数', '失败数']
const OUTCOME_LABEL = { inserted: '已导入', skipped: '已跳过', error: '失败' }

async function batchBySource(context, baseUrl, sourceBatch) {
  const data = await apiGet(context, baseUrl, `/api/admin/import-batches${qs({ page: 1, pageSize: 20, search: sourceBatch })}`)
  return data.items.find((b) => b.sourceBatch === sourceBatch) || null
}

async function getDetail(context, baseUrl, id) {
  return apiGet(context, baseUrl, `/api/admin/import-batches/${id}`)
}

async function getRows(context, baseUrl, id, params = {}) {
  return apiGet(context, baseUrl, `/api/admin/import-batches/${id}/rows${qs({ page: 1, pageSize: 20, outcome: 'all', ...params })}`)
}

function durationText(ms) {
  const v = Number(ms) || 0
  if (v < 1000) return `${Math.max(0, Math.round(v))} ms`
  return `${(v / 1000).toFixed(1)} s`
}

async function maybeText(locator) {
  return (await locator.count()) ? (await locator.first().innerText().catch(() => '')).trim() : ''
}

async function openBatchDrawer(page, batchName, { waitRows = true } = {}) {
  const row = rowByText(page, batchName)
  await row.waitFor({ state: 'visible', timeout: 8000 })
  const rowsWaiter = awaitListResponse(page, 'batchRows')
  const detailWaiter = awaitListResponse(page, 'batchDetail')
  await row.locator('.row-action').first().click()
  const drawer = await waitForDrawer(page, { title: batchName })
  await rowsWaiter
  await detailWaiter
  if (waitRows) {
    await page.locator('[data-testid="batch-rows-total"]').waitFor({ state: 'visible', timeout: 8000 }).catch(() => {})
    await waitTableSettled(page)
    await page.waitForTimeout(350)
  }
  return drawer
}

async function waitForLogsRequests(page, requests, min, timeout = 15000) {
  const count = () => requests.filter((r) => {
    if (r.method !== 'GET') return false
    try { return new URL(r.url).pathname === LOG_PATH } catch { return false }
  }).length
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (count() >= min) return count()
    await sleep(200)
  }
  return count()
}

function countLogsRequests(requests) {
  return requests.filter((r) => {
    if (r.method !== 'GET') return false
    try { return new URL(r.url).pathname === LOG_PATH } catch { return false }
  }).length
}

/** Inject a deterministic error row into the ISOLATED temp DB for the pagination batch (never data/). */
function injectErrorRow(dataDir) {
  const dbPath = resolve(dataDir, 'auth-platform.db')
  if (!/\.qa[\\/]tmp[\\/]/.test(dbPath)) throw new Error(`Refusing to inject into non-temp DB: ${dbPath}`)
  const db = new DatabaseSync(dbPath)
  try {
    db.exec('PRAGMA busy_timeout=5000')
    const batch = db.prepare('SELECT id FROM import_batches WHERE batch_key = ?').get(`batch:${PAGE_BATCH}`)
    if (!batch) throw new Error('pagination batch not found in temp DB')
    const run = db.prepare('SELECT id FROM import_batch_runs WHERE batch_id = ? ORDER BY id LIMIT 1').get(batch.id)
    db.exec('BEGIN IMMEDIATE')
    try {
      db.prepare(`INSERT INTO import_batch_rows(batch_id, run_id, row_number, pid, did, license, outcome, reason_code, reason, record_id)
        VALUES(?,?,?,?,?,?,?,?,?,?)`).run(batch.id, run?.id ?? null, 34, 'QA_E2E_PID', 'QA-ERROR-ROW-001', null, 'error', 'import_error', '模拟写入失败：服务端校验失败', null)
      db.prepare("UPDATE import_batches SET total_rows = total_rows + 1, error_count = error_count + 1, status = 'partial', updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(batch.id)
      if (run) db.prepare('UPDATE import_batch_runs SET total_rows = total_rows + 1, error_count = error_count + 1 WHERE id = ?').run(run.id)
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
    return { batchId: Number(batch.id), runId: run ? Number(run.id) : null }
  } finally {
    db.close()
  }
}

async function batchSearch(page, drawer, text) {
  const input = drawer.locator('input[aria-label="搜索批次明细"]').first()
  const waiter = awaitListResponse(page, 'batchRows')
  await input.fill(text)
  await input.press('Enter')
  await waiter
  await waitTableSettled(page)
  await page.waitForTimeout(320)
}

async function rowsOf(page) {
  return logsRows(page)
}

export async function registerLogsBatch(run, profile) {
  const { baseUrl, fixtures } = profile

  await run.suite('LOG-B', '操作记录（导入写入后）：同批次合并、批次明细懒加载/分页/筛选/错误明细、导出、实时分页与自动刷新合并', async (s) => {
    await s.case('LOG-09', '同批次聚合不刷屏：默认 15 行，合并批次仅 1 行（合并 2 次/新增 3/跳过 4），6 个导入批次各一行', async (c) => {
      const { context, page, diag } = await openLogs(profile)
      c.bindPage(page)
      const oracle = await logsOracle(context, baseUrl, { pageSize: 100 })
      c.equal(oracle.total, 15, 'oracle：导入后操作记录应 15 行（9 普通审计 + 6 导入批次）')
      const rows = await rowsOf(page)
      c.equal(rows.length, 15, 'UI 应显示 15 行')
      c.equal(JSON.stringify(rows.map((r) => String(r['序号']).trim())), JSON.stringify(Array.from({ length: 15 }, (_, i) => String(i + 1))), '序号应为 1–15 连续')
      c.equal((await readPagination(page))?.total, 15, '分页总数应为 15')
      assertLogRowsMatch(c, rows, oracle, '导入后默认列表')
      c.equal(rows.filter((r) => r['动作'] === '导入批次').length, 6, '应有 6 个导入批次行')
      c.equal(rows.filter((r) => r['操作'] === '明细').length, 6, '6 个批次行操作均为明细')
      c.equal(rows.filter((r) => String(r['摘要']).includes(MERGE)).length, 1, `同批次「${MERGE}」在时间线上只能出现 1 行`)
      c.equal(rows.filter((r) => String(r['摘要']).includes(PAGE_BATCH)).length, 1, `「${PAGE_BATCH}」只能出现 1 行`)
      const mergeRow = rows.find((r) => String(r['摘要']).includes(MERGE))
      c.check(mergeRow, '应能找到合并批次行')
      c.includes(mergeRow['摘要'], '合并 2 次', '合并批次应显示「合并 2 次」')
      c.includes(mergeRow['摘要'], '新增 3', '合并批次应显示新增 3')
      c.includes(mergeRow['摘要'], '跳过 4', '合并批次应显示跳过 4')
      c.check(!mergeRow['摘要'].includes('失败'), '合并批次 errorCount=0 不应显示失败')
      const mergeOracle = oracle.items.find((i) => i.batch?.sourceBatch === MERGE)
      c.check(mergeOracle, 'oracle 应包含合并批次行')
      c.equal(mergeRow['时间'], utcToShanghai(mergeOracle.createdAt), '合并批次行时间应为最近导入时间（UTC+8）')
      c.equal(JSON.stringify({ runCount: mergeOracle.batch.runCount, totalRows: mergeOracle.batch.totalRows, inserted: mergeOracle.batch.insertedCount, skipped: mergeOracle.batch.skippedCount, errors: mergeOracle.batch.errorCount }), JSON.stringify({ runCount: 2, totalRows: 7, inserted: 3, skipped: 4, errors: 0 }), 'oracle：合并批次 2 次 / 7 行 / 3 导入 / 4 跳过 / 0 失败')
      c.equal(rows.some((r) => String(r['摘要']).includes('QA-DID-001')), false, '批次明细（QA-DID-001）不应作为独立审计行刷屏')
      c.check(diag.pageErrors.length === 0, `页面不应抛错：${diag.pageErrors.join(' | ')}`)
      await c.screenshot(page, 'log-09-merged-timeline', { area: 'desktop' })

      // Focused search still returns the single merged row with same counters.
      await searchRecords(page, MERGE, { kind: 'logs' })
      const filtered = await logsRows(page)
      c.equal(filtered.length, 1, '搜索合并批次名应仅 1 行')
      assertLogRowsMatch(c, filtered, await logsOracle(context, baseUrl, { search: MERGE }), '搜索合并批次')
      c.includes(filtered[0]['摘要'], '合并 2 次', '搜索后的合并批次仍显示合并 2 次')
      c.equal(new URL(page.url()).searchParams.get('search'), MERGE, 'URL 同步 search')
      await resetFilters(page, { kind: 'logs' })
      c.equal((await rowsOf(page)).length, 15, '重置后恢复 15 行')
      c.note('默认 15 行 = 9 审计 + 6 导入批次（合并/分页/默认PID/自动批次 + 2 历史）；合并批次仅 1 行且 合并2次/新增3/跳过4；检查明细未作为审计行刷屏')
      await context.close()
    }, { severity: 'critical', area: 'desktop', planIds: ['LOG-09'] })

    await s.case('LOG-10', '批次明细懒加载：打开前无 rows 请求；打开合并批次才拉摘要+runs+rows(page=1,pageSize=20)；摘要 13 字段、2 次运行、7 行明细与接口一致', async (c) => {
      const { context, page, requests } = await openLogs(profile)
      c.bindPage(page)
      const batch = await batchBySource(context, baseUrl, MERGE)
      c.check(batch, 'oracle 应存在合并批次')
      const detail = await getDetail(context, baseUrl, batch.id)
      const batchRowsOracle = await getRows(context, baseUrl, batch.id)
      const id = batch.id
      const rowsRequestPattern = new RegExp(`/api/admin/import-batches/${id}/rows`)
      const detailRequestPattern = new RegExp(`/api/admin/import-batches/${id}(\\?|$)`)
      const beforeRows = requests.filter((r) => rowsRequestPattern.test(r.url)).length
      const beforeDetail = requests.filter((r) => detailRequestPattern.test(r.url)).length
      c.equal(beforeRows, 0, '打开抽屉前不应请求批次 rows（懒加载）')
      c.equal(beforeDetail, 0, '打开抽屉前不应请求批次详情')

      const drawer = await openBatchDrawer(page, MERGE)
      const rowsReqs = requests.filter((r) => rowsRequestPattern.test(r.url))
      c.equal(rowsReqs.length, 1, `打开抽屉后应恰请求 1 次 rows，实际 ${rowsReqs.length}`)
      const rowsUrl = new URL(rowsReqs[0].url)
      c.equal(rowsUrl.searchParams.get('page'), '1', 'rows 请求 page=1')
      c.equal(rowsUrl.searchParams.get('pageSize'), '20', 'rows 请求 pageSize=20（默认每页 20）')
      c.equal(rowsUrl.searchParams.get('outcome') || 'all', 'all', 'rows 默认 outcome=all')
      c.check(!rowsUrl.searchParams.get('search'), 'rows 默认不带 search')
      c.equal(new URL(page.url()).searchParams.get('batch'), String(id), '打开批次抽屉后 URL 同步 batch=ID')

      // Title/eyebrow/badges.
      c.equal((await drawer.locator('h2').first().innerText()).trim(), MERGE, '抽屉标题应为批次名')
      const topText = (await drawer.locator('.batch-drawer__top').innerText()).replace(/\s+/g, ' ')
      c.includes(topText, '已完成', '批次徽标应为已完成')
      c.includes(topText, '合并 2 次', '顶部应显示合并 2 次')
      c.check(!topText.includes('历史迁移'), '实时合并批次不应显示历史迁移')

      // Summary fields from config.batchDetailFields vs API oracle.
      const summary = detailToMap((await readDetailLists(drawer))[0])
      const expectedLabels = ['批次', '状态', '文件', '导入次数', '总行数', '已导入', '已跳过', '失败', '耗时', '操作人', '首次导入', '最近导入', '历史迁移']
      c.equal(JSON.stringify(Object.keys(summary)), JSON.stringify(expectedLabels), '批次摘要字段及顺序应与配置一致')
      const b = detail.batch
      c.equal(summary['批次'], MERGE, '摘要批次')
      c.equal(summary['状态'], '已完成', '摘要状态')
      c.includes(summary['文件'], 'import-merge-a.xlsx', '摘要文件应包含 import-merge-a.xlsx')
      c.includes(summary['文件'], 'import-merge-b.xlsx', '摘要文件应包含 import-merge-b.xlsx')
      c.equal(summary['导入次数'], String(b.runCount), '摘要导入次数应与接口一致（2）')
      c.equal(summary['总行数'], String(b.totalRows), '摘要总行数应与接口一致（7）')
      c.equal(summary['已导入'], String(b.insertedCount), '摘要已导入应与接口一致（3）')
      c.equal(summary['已跳过'], String(b.skippedCount), '摘要已跳过应与接口一致（4）')
      c.equal(summary['失败'], String(b.errorCount), '摘要失败应与接口一致（0）')
      c.equal(summary['耗时'], durationText(b.durationMs), '摘要耗时应与接口 durationMs 格式一致')
      c.equal(summary['操作人'], b.actor || '—', '摘要操作人应与接口一致（admin）')
      c.equal(summary['首次导入'], utcToShanghai(b.firstImportedAt), '摘要首次导入应为 UTC+8')
      c.equal(summary['最近导入'], utcToShanghai(b.lastImportedAt), '摘要最近导入应为 UTC+8')
      c.equal(summary['历史迁移'], '否', '实时批次历史迁移应为否')
      c.equal(JSON.stringify({ runCount: b.runCount, totalRows: b.totalRows, inserted: b.insertedCount, skipped: b.skippedCount, errors: b.errorCount }), JSON.stringify({ runCount: 2, totalRows: 7, inserted: 3, skipped: 4, errors: 0 }), 'API oracle：2 次/7 行/3 导入/4 跳过/0 失败')
      c.equal(detail.runs.length, 2, 'API oracle：应有 2 次运行')

      // Runs section.
      const runCards = drawer.locator('.batch-run')
      c.equal(await runCards.count(), 2, '抽屉应显示 2 条导入记录（runs）')
      const runsText = (await drawer.locator('.batch-runs').innerText()).replace(/\s+/g, ' ')
      c.includes(runsText, '导入记录', '应显示导入记录区块')
      c.includes(runsText, '同一批次追加合并', '应说明同一批次追加合并')
      for (let i = 0; i < 2; i += 1) {
        const run = detail.runs[i]
        const cardText = (await runCards.nth(i).innerText()).replace(/\s+/g, ' ')
        c.includes(cardText, run.fileName, `第 ${i + 1} 条 run 应显示文件名 ${run.fileName}`)
        c.includes(cardText, `新增 ${run.insertedCount}`, `第 ${i + 1} 条 run 应显示新增 ${run.insertedCount}`)
        c.includes(cardText, `跳过 ${run.skippedCount}`, `第 ${i + 1} 条 run 应显示跳过 ${run.skippedCount}`)
        c.includes(cardText, utcToShanghai(run.createdAt), `第 ${i + 1} 条 run 应显示显示时区时间`)
      }
      c.includes((await runCards.nth(0).innerText()).replace(/\s+/g, ' '), '新增 2', '第 1 次运行应新增 2')
      c.includes((await runCards.nth(1).innerText()).replace(/\s+/g, ' '), '新增 1', '第 2 次运行应新增 1')

      // Rows table vs oracle.
      const table = await readScopedTable(drawer)
      c.equal(JSON.stringify(table.headers.filter(Boolean)), JSON.stringify(['行号', '结果', 'PID', 'DID', '说明']), '明细列应为 行号/结果/PID/DID/说明')
      const rows = table.rows
      c.equal(rows.length, 7, '合并批次明细应显示 7 行')
      c.equal(batchRowsOracle.total, 7, 'API oracle：合并批次 rows total=7')
      c.equal(JSON.stringify(rows.map((r) => r['行号'])), JSON.stringify(batchRowsOracle.items.map((i) => String(i.rowNumber))), '明细行号应为原始 Excel 行号并与接口一致')
      c.equal(JSON.stringify(rows.map((r) => r['行号'])), JSON.stringify(['2', '3', '4', '5', '6', '2', '3']), '合并批次原始行号应为 2,3,4,5,6 再 2,3')
      c.equal(JSON.stringify(rows.map((r) => r['结果'])), JSON.stringify(batchRowsOracle.items.map((i) => OUTCOME_LABEL[i.outcome])), '明细结果标签应与接口 outcome 一致')
      c.equal(JSON.stringify(rows.map((r) => r['结果'])), JSON.stringify(['已导入', '已导入', '已跳过', '已跳过', '已跳过', '已导入', '已跳过']), '合并批次结果应为 导入×2、跳过×3、导入×1、跳过×1')
      c.equal(JSON.stringify(rows.map((r) => r.DID)), JSON.stringify(batchRowsOracle.items.map((i) => i.did)), '明细 DID 应与接口一致')
      c.equal(JSON.stringify(rows.map((r) => r['说明'])), JSON.stringify(batchRowsOracle.items.map((i) => i.reason)), '明细说明应与接口 reason 一致')
      c.equal(JSON.stringify(rows.map((r) => r['说明'])), JSON.stringify(['导入成功', '导入成功', '导入文件内', '未分配', '已分配', '导入成功', '未分配']), '合并批次说明依次应为 导入成功/导入成功/导入文件内/未分配/已分配/导入成功/未分配')
      c.includes((await drawer.locator('[data-testid="batch-rows-total"]').innerText()).trim(), '共 7 条', '明细总数应显示共 7 条')
      const pg = await readScopedPagination(drawer)
      c.equal(pg?.total, 7, '明细分页 total=7')
      c.equal(pg?.nextDisabled, true, '7 行时明细下一页应禁用')
      await c.screenshot(page, 'log-10-batch-detail', { area: 'states' })

      // Esc closes, URL batch is cleared, list untouched.
      await page.keyboard.press('Escape')
      await waitDrawerClosed(page)
      c.equal(new URL(page.url()).searchParams.get('batch'), null, '关闭后 URL 应移除 batch')
      c.equal((await rowsOf(page)).length, 15, '关闭后主列表仍应为 15 行')
      const afterRows = requests.filter((r) => rowsRequestPattern.test(r.url)).length
      c.equal(afterRows, 1, '关闭/重绘不应重复请求 rows')
      c.note('懒加载：打开前 0 次 rows/详情请求；打开后 1 次 rows(page=1,pageSize=20,outcome=all) + 摘要；13 摘要字段与接口一致；2 条 runs；7 行明细（原始行号 2–6,2,3；结果/说明与接口一致）；Esc 关闭移除 batch')
      await context.close()
    }, { severity: 'critical', area: 'states', planIds: ['LOG-10'] })

    await s.case('LOG-11', '明细行分页：分页批次 32 行 → 首页 20（行号 2–21）、次页 12（22–33，含 2 跳过）、每页 50 全量、按 DID/无结果搜索', async (c) => {
      const { context, page } = await openLogs(profile)
      c.bindPage(page)
      const batch = await batchBySource(context, baseUrl, PAGE_BATCH)
      c.check(batch, 'oracle 应存在分页批次')
      const drawer = await openBatchDrawer(page, PAGE_BATCH)
      const summary = detailToMap((await readDetailLists(drawer))[0])
      c.equal(summary['总行数'], '32', '分页批次摘要总行数 32')
      c.equal(summary['已导入'], '30', '分页批次摘要已导入 30')
      c.equal(summary['已跳过'], '2', '分页批次摘要已跳过 2')
      c.equal(summary['失败'], '0', '分页批次摘要失败 0')
      c.equal(await drawer.locator('.batch-run').count(), 0, '单次导入批次不应显示「导入记录」runs 区块')
      c.equal(await drawer.locator('.batch-runs').count(), 0, '单次导入批次不应渲染 runs 区块')
      c.check(await drawer.locator('[data-testid="batch-quick-skipped"]').isVisible(), '应显示「查看已跳过 2」快捷入口')
      c.equal(await drawer.locator('[data-testid="batch-quick-error"]').count(), 0, '无错误时不应显示失败快捷入口')

      const o1 = await getRows(context, baseUrl, batch.id, { page: 1, pageSize: 20 })
      let rows = (await readScopedTable(drawer)).rows
      c.equal(rows.length, 20, '明细首页应 20 行')
      c.equal(JSON.stringify(rows.map((r) => r['行号'])), JSON.stringify(o1.items.map((i) => String(i.rowNumber))), '首页行号应与接口一致')
      c.equal(rows[0]['行号'], '2', '首页首行行号应为 2')
      c.equal(rows[19]['行号'], '21', '首页末行行号应为 21')
      c.equal(JSON.stringify(rows.map((r) => r.DID)), JSON.stringify(o1.items.map((i) => i.did)), '首页 DID 应与接口一致')
      c.check(rows.every((r) => r['结果'] === '已导入'), '首页 20 行应全部为已导入（前 30 条有效）')
      c.includes((await drawer.locator('[data-testid="batch-rows-total"]').innerText()).trim(), '共 32 条', '明细总数应显示共 32 条')
      let pg = await readScopedPagination(drawer)
      c.equal(pg?.total, 32, '明细分页总数 32')
      c.equal(pg?.activePage, 1, '明细分页当前页 1')

      // Page 2: 12 rows (22–33), last two skipped.
      await scopeNextPage(page, drawer, 'batchRows')
      const o2 = await getRows(context, baseUrl, batch.id, { page: 2, pageSize: 20 })
      rows = (await readScopedTable(drawer)).rows
      c.equal(rows.length, 12, '明细第 2 页应 12 行')
      c.equal(JSON.stringify(rows.map((r) => r['行号'])), JSON.stringify(o2.items.map((i) => String(i.rowNumber))), '第 2 页行号应与接口一致')
      c.equal(JSON.stringify(rows.map((r) => r['行号'])), JSON.stringify(Array.from({ length: 12 }, (_, i) => String(22 + i))), '第 2 页行号应为 22–33')
      c.equal(JSON.stringify(rows.map((r) => r['结果'])), JSON.stringify([...Array(10).fill('已导入'), '已跳过', '已跳过']), '第 2 页结果应为 10 已导入 + 2 已跳过')
      c.equal(rows[10]['说明'], '导入文件内', '行 32 说明应为导入文件内')
      c.equal(rows[11]['说明'], '已分配', '行 33 说明应为已分配')
      c.equal(JSON.stringify(rows.map((r) => r.DID)), JSON.stringify(o2.items.map((i) => i.did)), '第 2 页 DID 应与接口一致')
      pg = await readScopedPagination(drawer)
      c.equal(pg?.activePage, 2, '明细分页当前页 2')
      c.equal(pg?.nextDisabled, true, '明细末页下一页应禁用')
      await c.screenshot(page, 'log-11-batch-rows-page2', { area: 'states' })

      // Row page size 50 → all 32 rows on one page; back to 20.
      await scopeSetPageSize(page, drawer, 50, 'batchRows')
      rows = (await readScopedTable(drawer)).rows
      c.equal(rows.length, 32, '明细每页 50 时应显示全部 32 行')
      c.equal(rows[0]['行号'], '2', '每页 50 首行行号 2')
      c.equal(rows[31]['行号'], '33', '每页 50 末行行号 33')
      pg = await readScopedPagination(drawer)
      c.equal(pg?.total, 32, '每页 50 时 total 仍为 32')
      c.equal(pg?.activePage, 1, '切换每页 50 应回第 1 页')
      await scopeSetPageSize(page, drawer, 20, 'batchRows')
      c.equal((await readScopedTable(drawer)).rows.length, 20, '切回每页 20 应显示 20 行')

      // Search by DID that has both an inserted row and a skipped duplicate (row 2 & row 32).
      await batchSearch(page, drawer, 'QA-PAGE-DID-001')
      rows = (await readScopedTable(drawer)).rows
      c.equal(rows.length, 2, '搜索 QA-PAGE-DID-001 应命中 2 行（已导入 + 文件内重复）')
      c.equal(JSON.stringify(rows.map((r) => r['行号'])), JSON.stringify(['2', '32']), '搜索命中的行号应为 2 和 32')
      c.equal(JSON.stringify(rows.map((r) => r['结果'])), JSON.stringify(['已导入', '已跳过']), '搜索命中结果应为 已导入 + 已跳过')
      c.includes((await drawer.locator('[data-testid="batch-rows-total"]').innerText()).trim(), '共 2 条', '搜索后明细总数应为 2')
      c.equal((await readScopedPagination(drawer))?.activePage, 1, '搜索后回第 1 页')

      // No-result search → filter-aware empty state.
      await batchSearch(page, drawer, 'QA-NO-SUCH-ROW')
      const emptyText = await waitForEmptyState(page, '没有符合条件的明细')
      c.includes(emptyText, '没有符合条件的明细', '行搜索无结果空态标题应为「没有符合条件的明细」')
      c.includes(emptyText, '调整搜索关键词后再试', '行搜索空态应提示调整关键词')
      c.equal(await drawer.locator('[data-testid="batch-rows-table"] .el-table__body tbody tr').count(), 0, '行搜索无结果不应显示数据行')
      c.equal(await drawer.locator('.pagination-bar').count(), 0, '行搜索无结果不应显示分页条')

      // Clear search → back to 20 rows page 1.
      await batchSearch(page, drawer, '')
      rows = (await readScopedTable(drawer)).rows
      c.equal(rows.length, 20, '清空搜索后恢复 20 行')
      c.equal(rows[0]['行号'], '2', '清空搜索后首行行号 2')
      await page.keyboard.press('Escape')
      await waitDrawerClosed(page)
      c.note('分页批次 32：首页 20(行号2–21)、次页 12(22–33，末 2 行跳过)、每页 50 全量、切回 20；按 DID 搜索 2 行(2/32)；无结果空态；清空恢复')
      await context.close()
    }, { severity: 'critical', area: 'states', planIds: ['LOG-11'] })

    await s.case('LOG-12', '明细结果筛选：全部 32 / 已导入 30 / 已跳过 2 / 失败 0（空态「该结果下暂无明细」）；快捷入口与行内搜索联动', async (c) => {
      const { context, page } = await openLogs(profile)
      c.bindPage(page)
      const batch = await batchBySource(context, baseUrl, PAGE_BATCH)
      const drawer = await openBatchDrawer(page, PAGE_BATCH)
      let seg = await readSegmented(drawer)
      c.equal(JSON.stringify(seg.map((x) => x.label)), JSON.stringify(['全部', '已导入', '已跳过', '失败']), '结果筛选应含 全部/已导入/已跳过/失败')
      c.equal(JSON.stringify(seg.map((x) => x.countText)), JSON.stringify(['32', '30', '2', '0']), '结果筛选计数应来自批次摘要（32/30/2/0）')
      c.equal(seg.find((x) => x.active)?.label, '全部', '默认激活「全部」')
      c.equal(await drawer.locator('[data-testid="batch-outcome-all"]').getAttribute('aria-pressed'), 'true', '全部按钮 aria-pressed=true')

      // 已导入 → 30 rows (20 on page 1).
      let waiter = awaitListResponse(page, 'batchRows')
      await drawer.locator('[data-testid="batch-outcome-inserted"]').click()
      await waiter
      await waitTableSettled(page)
      await page.waitForTimeout(350)
      let o = await getRows(context, baseUrl, batch.id, { outcome: 'inserted', page: 1, pageSize: 20 })
      c.equal(o.total, 30, 'oracle：已导入 30')
      let rows = (await readScopedTable(drawer)).rows
      c.equal(rows.length, 20, '已导入首页应 20 行')
      c.check(rows.every((r) => r['结果'] === '已导入'), '已导入筛选每行结果应为已导入')
      c.equal(JSON.stringify(rows.map((r) => r.DID)), JSON.stringify(o.items.map((i) => i.did)), '已导入首屏应与接口一致')
      c.includes((await drawer.locator('[data-testid="batch-rows-total"]').innerText()).trim(), '共 30 条', '已导入总数应为 30')
      c.equal((await readScopedPagination(drawer))?.total, 30, '已导入分页总数 30')
      c.equal((await readSegmented(drawer)).find((x) => x.active)?.label, '已导入', '激活项应为已导入')
      await scopeNextPage(page, drawer, 'batchRows')
      rows = (await readScopedTable(drawer)).rows
      c.equal(rows.length, 10, '已导入第 2 页应 10 行')
      c.equal(rows[0]['行号'], '22', '已导入第 2 页首行行号 22')
      c.equal(rows[9]['行号'], '31', '已导入第 2 页末行行号 31')

      // 已跳过 → exactly 2 rows; pagination resets to page 1.
      waiter = awaitListResponse(page, 'batchRows')
      await drawer.locator('[data-testid="batch-outcome-skipped"]').click()
      await waiter
      await waitTableSettled(page)
      await page.waitForTimeout(350)
      o = await getRows(context, baseUrl, batch.id, { outcome: 'skipped', page: 1, pageSize: 20 })
      rows = (await readScopedTable(drawer)).rows
      c.equal(rows.length, 2, '已跳过应 2 行')
      c.equal(o.total, 2, 'oracle：已跳过 2')
      c.equal(JSON.stringify(rows.map((r) => r['行号'])), JSON.stringify(['32', '33']), '已跳过行号应为 32、33')
      c.equal(JSON.stringify(rows.map((r) => r['结果'])), JSON.stringify(['已跳过', '已跳过']), '已跳过筛选结果列应为已跳过')
      c.equal(rows[0]['说明'], '导入文件内', '已跳过后行 32 说明应为导入文件内')
      c.equal(rows[1]['说明'], '已分配', '已跳过后行 33 说明应为已分配')
      c.equal((await readScopedPagination(drawer))?.activePage, 1, '切换筛选后应回第 1 页')
      await c.screenshot(page, 'log-12-outcome-skipped', { area: 'states' })

      // Search within 已跳过 (matches reason text) → 1 row.
      await batchSearch(page, drawer, '已分配')
      rows = (await readScopedTable(drawer)).rows
      c.equal(rows.length, 1, '已跳过 + 搜索「已分配」应 1 行')
      c.equal(rows[0]['行号'], '33', '命中行应为行 33')
      await batchSearch(page, drawer, '')
      c.equal((await readScopedTable(drawer)).rows.length, 2, '清空搜索后回已跳过 2 行')

      // 失败 → empty state (no injected rows yet).
      waiter = awaitListResponse(page, 'batchRows')
      await drawer.locator('[data-testid="batch-outcome-error"]').click()
      await waiter
      await waitTableSettled(page)
      await page.waitForTimeout(300)
      const emptyText = await waitForEmptyState(drawer, '该结果下暂无明细')
      c.includes(emptyText, '该结果下暂无明细', '失败（无错误行）空态标题应为「该结果下暂无明细」')
      c.equal(await drawer.locator('[data-testid="batch-rows-table"] .el-table__body tbody tr').count(), 0, '失败筛选无错误行时不应有数据行')
      c.equal(await drawer.locator('.pagination-bar').count(), 0, '0 行时不应显示分页条')
      c.includes((await drawer.locator('[data-testid="batch-rows-total"]').innerText()).trim(), '共 0 条', '失败空态总数应为共 0 条')
      c.equal((await readSegmented(drawer)).find((x) => x.active)?.label, '失败', '激活项应为失败')
      await c.screenshot(page, 'log-12-outcome-error-empty', { area: 'states' })

      // 全部 → back to 20 rows.
      waiter = awaitListResponse(page, 'batchRows')
      await drawer.locator('[data-testid="batch-outcome-all"]').click()
      await waiter
      await waitTableSettled(page)
      await page.waitForTimeout(300)
      rows = (await readScopedTable(drawer)).rows
      c.equal(rows.length, 20, '切回全部应 20 行')
      c.equal((await readScopedPagination(drawer))?.total, 32, '切回全部 total=32')

      // Quick skipped entry switches outcome to skipped.
      waiter = awaitListResponse(page, 'batchRows')
      await drawer.locator('[data-testid="batch-quick-skipped"]').click()
      await waiter
      await waitTableSettled(page)
      await page.waitForTimeout(300)
      c.equal((await readSegmented(drawer)).find((x) => x.active)?.label, '已跳过', '快捷「查看已跳过」应切到已跳过')
      c.equal((await readScopedTable(drawer)).rows.length, 2, '快捷入口后应为 2 行')
      await page.keyboard.press('Escape')
      await waitDrawerClosed(page)
      c.note('结果筛选：全部 32 / 已导入 30（2 页 20+10）/ 已跳过 2（行 32、33）/ 失败 0 → 空态「该结果下暂无明细」；筛选内搜索「已分配」→1；快捷入口联动；全部恢复')
      await context.close()
    }, { severity: 'critical', area: 'states', planIds: ['LOG-12'] })

    await s.case('LOG-13', '错误行注入（隔离临时库）：分页批次状态 部分完成、失败 1；失败筛选/快捷入口仅显示错误行；搜索空态；计数同步 33/30/2/1', async (c) => {
      const { context, page } = await openLogs(profile)
      c.bindPage(page)
      const batch = await batchBySource(context, baseUrl, PAGE_BATCH)
      const injected = injectErrorRow(profile.dataDir)
      c.equal(injected.batchId, batch.id, '注入目标应为分页批次')
      c.evidence('injectedErrorRow', { db: 'temp copy only', batchId: injected.batchId, runId: injected.runId, rowNumber: 34, outcome: 'error', reason: '模拟写入失败：服务端校验失败' })

      await page.reload({ waitUntil: 'domcontentloaded' })
      await page.getByRole('heading', { level: 1, name: '操作记录' }).waitFor({ state: 'visible', timeout: 10000 })
      await page.locator('.el-table__body tbody tr').first().waitFor({ state: 'visible', timeout: 10000 })
      await waitTableSettled(page)
      c.equal((await readPagination(page))?.total, 15, '注入错误行不新增批次/审计行，主列表仍应 15 行')

      // Reopen the batch: summary reflects the injected error row.
      const drawer = await openBatchDrawer(page, PAGE_BATCH)
      const topText = (await drawer.locator('.batch-drawer__top').innerText()).replace(/\s+/g, ' ')
      c.includes(topText, '部分完成', '存在错误行后批次徽标应变为部分完成')
      const summary = detailToMap((await readDetailLists(drawer))[0])
      c.equal(summary['状态'], '部分完成', '摘要状态应为部分完成')
      c.equal(summary['总行数'], '33', '摘要总行数应更新为 33')
      c.equal(summary['已导入'], '30', '摘要已导入 30')
      c.equal(summary['已跳过'], '2', '摘要已跳过 2')
      c.equal(summary['失败'], '1', '摘要失败应更新为 1')
      c.check(await drawer.locator('[data-testid="batch-quick-error"]').isVisible(), '应出现「查看失败项 1」快捷入口')
      c.includes((await drawer.locator('[data-testid="batch-quick-error"]').innerText()).replace(/\s+/g, ' '), '查看失败项 1', '失败快捷入口文案应为查看失败项 1')
      let seg = await readSegmented(drawer)
      c.equal(JSON.stringify(seg.map((x) => x.countText)), JSON.stringify(['33', '30', '2', '1']), '结果筛选计数应更新为 33/30/2/1')
      c.equal(JSON.stringify(seg.map((x) => x.label)), JSON.stringify(['全部', '已导入', '已跳过', '失败']), '结果筛选项仍为 全部/已导入/已跳过/失败')
      const oracleErr = await getRows(context, baseUrl, batch.id, { outcome: 'error', page: 1, pageSize: 20 })
      c.equal(oracleErr.total, 1, 'API oracle：错误行应为 1')

      // Quick error entry → only the error row.
      let waiter = awaitListResponse(page, 'batchRows')
      await drawer.locator('[data-testid="batch-quick-error"]').click()
      await waiter
      await waitTableSettled(page)
      await page.waitForTimeout(350)
      let rows = (await readScopedTable(drawer)).rows
      c.equal(rows.length, 1, '失败筛选应仅显示 1 行')
      c.equal(rows[0]['行号'], '34', '错误行行号应为 34')
      c.equal(rows[0]['结果'], '失败', '结果列应为失败')
      c.equal(rows[0].PID, 'QA_E2E_PID', '错误行 PID 应为 QA_E2E_PID')
      c.equal(rows[0].DID, 'QA-ERROR-ROW-001', '错误行 DID 应为 QA-ERROR-ROW-001')
      c.equal(rows[0]['说明'], '模拟写入失败：服务端校验失败', '错误行说明应为注入的 reason')
      c.equal(JSON.stringify([rows[0].DID, rows[0]['说明']]), JSON.stringify([oracleErr.items[0].did, oracleErr.items[0].reason]), '错误行内容应与接口一致')
      c.includes((await drawer.locator('[data-testid="batch-rows-total"]').innerText()).trim(), '共 1 条', '失败筛选总数应显示共 1 条')
      c.equal((await readSegmented(drawer)).find((x) => x.active)?.label, '失败', '激活项应为失败')
      await c.screenshot(page, 'log-13-error-detail', { area: 'states' })

      // Search inside 失败: match → 1 row; no match → search-aware empty state; clear → 1 row again.
      await batchSearch(page, drawer, 'QA-ERROR-ROW-001')
      rows = (await readScopedTable(drawer)).rows
      c.equal(rows.length, 1, '失败内搜索错误 DID 应 1 行')
      await batchSearch(page, drawer, 'QA-NO-SUCH-ERROR')
      const emptyText = await waitForEmptyState(drawer, '没有符合条件的明细')
      c.includes(emptyText, '没有符合条件的明细', '行搜索无结果（即使当前为失败筛选）应显示「没有符合条件的明细」')
      c.includes(emptyText, '调整搜索关键词后再试', '行搜索空态描述应提示调整关键词')
      await batchSearch(page, drawer, '')
      rows = (await readScopedTable(drawer)).rows
      c.equal(rows.length, 1, '清空搜索后回失败 1 行')

      // 全部 → 33 total, 2 pages; page 2 last row is the error row.
      waiter = awaitListResponse(page, 'batchRows')
      await drawer.locator('[data-testid="batch-outcome-all"]').click()
      await waiter
      await waitTableSettled(page)
      await page.waitForTimeout(350)
      c.equal((await readScopedPagination(drawer))?.total, 33, '全部筛选 total 应为 33')
      c.equal((await readScopedTable(drawer)).rows.length, 20, '全部筛选首页 20 行')
      await scopeNextPage(page, drawer, 'batchRows')
      rows = (await readScopedTable(drawer)).rows
      c.equal(rows.length, 13, '全部第 2 页应 13 行（22–34）')
      c.equal(rows[12]['行号'], '34', '第 2 页末行应为错误行 34')
      c.equal(rows[12]['结果'], '失败', '第 2 页末行结果应为失败')
      await page.keyboard.press('Escape')
      await waitDrawerClosed(page)

      // Refresh the main list → the batch summary row now shows 失败 1.
      const refreshWaiter = awaitLogs(page)
      await page.locator('[data-testid="logs-refresh"]').click()
      await refreshWaiter
      await waitTableSettled(page)
      const listRows = await rowsOf(page)
      const pageBatchRow = listRows.find((r) => String(r['摘要']).includes(PAGE_BATCH))
      c.check(pageBatchRow, '主列表应有分页批次行')
      c.includes(pageBatchRow['摘要'], '新增 30', '主列表批次摘要应显示新增 30')
      c.includes(pageBatchRow['摘要'], '跳过 2', '主列表批次摘要应显示跳过 2')
      c.includes(pageBatchRow['摘要'], '失败 1', '主列表批次摘要应显示失败 1')
      c.equal((await readPagination(page))?.total, 15, '主列表总数仍为 15')
      c.note('临时库注入 1 条 error 行（行号 34）；批次变 部分完成，33/30/2/1；失败筛选与快捷入口仅显示 1 行（DID/说明正确）；搜索空态；全部 2 页末行失败；主列表摘要失败 1')
      await context.close()
    }, { severity: 'critical', area: 'states', planIds: ['LOG-13'] })

    await s.case('LOG-14', '导出日志：logs-yyyyMMdd_HHmm.xlsx 13 列、15 行、每个批次 1 行且带聚合数值；按搜索筛选导出仅 1 行', async (c) => {
      const { context, page } = await openLogs(profile)
      c.bindPage(page)
      const downloadDir = resolve(QA_TMP_DIR, profile.runId, 'downloads')
      mkdirSync(downloadDir, { recursive: true })
      const oracle = await logsOracle(context, baseUrl, { pageSize: 100 })
      c.equal(oracle.total, 15, '导出前 oracle 日志应 15 行')
      const dl = await clickAndDownload(page, async () => {
        await page.locator('[data-testid="logs-export"]').click()
      })
      c.check(!dl.error, `点击导出日志应触发下载：${dl.error || ''}`)
      c.check(/^logs-\d{8}_\d{4}\.xlsx$/.test(dl.filename || ''), `导出文件名应匹配 logs-yyyyMMdd_HHmm.xlsx，实际 ${dl.filename}`)
      const saved = resolve(downloadDir, 'logs-all.xlsx')
      copyFileSync(dl.path, saved)
      const book = readDownloadedWorkbook(saved)
      c.equal(JSON.stringify(book.headers), JSON.stringify(LOG_EXPORT_HEADERS), '日志导出列头应与配置一致（13 列）')
      c.equal(book.rows.length, oracle.total, '导出日志行数应与聚合后总数一致（15）')
      c.equal(book.rows.length, 15, '导出应为 15 行（不是 9+逐条导入刷屏）')
      const timeSeq = book.rows.map((r) => r['时间'])
      c.equal(JSON.stringify(timeSeq), JSON.stringify(oracle.items.map((i) => utcToShanghai(i.createdAt))), '导出时间顺序/时区应与聚合接口一致')
      const actionSeq = book.rows.map((r) => r['动作'])
      c.equal(JSON.stringify(actionSeq), JSON.stringify(oracle.items.map((i) => actionLabel(i.action))), '导出动作列应为中文标签')
      const batchRows = book.rows.filter((r) => r['动作'] === '导入批次')
      c.equal(batchRows.length, 6, '导出中导入批次应为 6 行（每业务批次一行）')
      const byBatch = new Map(batchRows.map((r) => [r['批次'], r]))
      const mergeX = byBatch.get(MERGE)
      c.check(mergeX, '导出应含合并批次一行')
      c.equal(mergeX['批次状态'], '已完成', '合并批次导出状态应为已完成')
      c.equal(String(mergeX['导入成功数']), '3', '合并批次导出导入成功数 3')
      c.equal(String(mergeX['跳过数']), '4', '合并批次导出跳过数 4')
      c.equal(String(mergeX['失败数']), '0', '合并批次导出失败数 0')
      c.includes(mergeX['摘要'], '新增 3', '合并批次导出行摘要应含聚合统计')
      const pageX = byBatch.get(PAGE_BATCH)
      c.check(pageX, '导出应含分页批次一行')
      c.equal(pageX['批次状态'], '部分完成', '分页批次导出状态应为部分完成（含注入错误行）')
      c.equal(String(pageX['导入成功数']), '30', '分页批次导出导入成功数 30')
      c.equal(String(pageX['跳过数']), '2', '分页批次导出跳过数 2')
      c.equal(String(pageX['失败数']), '1', '分页批次导出失败数 1')
      c.equal(byBatch.get('20261015_1225')['导入成功数'], 20, '历史批次 20261015_1225 导出成功数 20')
      c.equal(byBatch.get('20261009_0948')['导入成功数'], 2, '历史批次 20261009_0948 导出成功数 2')
      c.equal(byBatch.get('QA-E2E-默认PID')['导入成功数'], 2, '默认 PID 批次导出成功数 2')
      c.equal(byBatch.get('QA-E2E-分页批次')['批次'], PAGE_BATCH, '分页批次导出行批次名正确')
      c.equal(book.rows.filter((r) => String(r['摘要'] || '').includes('QA-DID-001')).length, 0, '导出不应把导入行明细当审计行导出')
      const toast = await waitForToast(page, /已导出 logs-\d{8}_\d{4}\.xlsx/, { kind: 'success', timeout: 7000 })
      c.check(/已导出 logs-\d{8}_\d{4}\.xlsx/.test(toast), `导出成功 Toast 应含文件名：${toast}`)
      await clearToasts(page)
      c.evidence('exportAll', { filename: dl.filename, headers: book.headers, rows: book.rows.length, batchRows: batchRows.length, savedTo: saved.replace(profile.runId, '<runId>') })

      // Filtered export: search the merge batch → only 1 row.
      await searchRecords(page, MERGE, { kind: 'logs' })
      c.equal((await rowsOf(page)).length, 1, '搜索合并批次后主列表 1 行')
      const dl2 = await clickAndDownload(page, async () => {
        await page.locator('[data-testid="logs-export"]').click()
      })
      c.check(!dl2.error, `筛选后导出应触发下载：${dl2.error || ''}`)
      c.check(/^logs-\d{8}_\d{4}\.xlsx$/.test(dl2.filename || ''), '筛选导出文件名应匹配 logs-yyyyMMdd_HHmm.xlsx')
      const saved2 = resolve(downloadDir, 'logs-filtered.xlsx')
      copyFileSync(dl2.path, saved2)
      const book2 = readDownloadedWorkbook(saved2)
      c.equal(JSON.stringify(book2.headers), JSON.stringify(LOG_EXPORT_HEADERS), '筛选导出列头应完整 13 列')
      c.equal(book2.rows.length, 1, '按搜索筛选导出应只含 1 行')
      c.equal(book2.rows[0]['批次'], MERGE, '筛选导出行应为合并批次')
      c.equal(book2.rows[0]['动作'], '导入批次', '筛选导出行动作应为导入批次')
      c.equal(String(book2.rows[0]['导入成功数']), '3', '筛选导出行导入成功数 3')
      c.equal(String(book2.rows[0]['跳过数']), '4', '筛选导出行跳过数 4')
      c.equal(book2.rows[0]['批次状态'], '已完成', '筛选导出行状态已完成')
      await clearToasts(page)
      c.note('导出全部：logs-yyyyMMdd_HHmm.xlsx，13 列 15 行，6 个批次各一行（合并 3/4/0、分页 30/2/1、历史 20/2、默认PID 2、自动批次 2），时间/动作与接口一致；搜索合并批次导出仅 1 行 3/4/0')
      await context.close()
    }, { severity: 'critical', area: 'desktop', planIds: ['LOG-14'] })

    await s.case('LOG-15', '实时日志分页：设备分配 12 次 → 27 行；第 2 页 7 行序号 21–27；每页 50 → 27 行；动作「新分配」13 行；时间升序', async (c) => {
      const { context, page } = await openLogs(profile)
      c.bindPage(page)
      // Generate 12 real audit rows through the public device endpoint on the temp DB (PID 123456 is active with stock).
      const generated = []
      for (let i = 1; i <= 12; i += 1) {
        const mac = `02:00:00:00:01:${String(i).padStart(2, '0')}`
        const res = await context.request.post(`${baseUrl}/api/device/authorize`, { data: { mac, pid: '123456' } })
        const body = await res.json().catch(() => null)
        if (res.status() !== 200 || !body?.success) throw new Error(`生成审计数据失败（第 ${i} 次）：HTTP ${res.status()} ${JSON.stringify(body).slice(0, 200)}`)
        generated.push(mac)
      }
      c.evidence('generatedDeviceRequests', { count: generated.length, pid: '123456', macs: generated })
      await page.reload({ waitUntil: 'domcontentloaded' })
      await page.getByRole('heading', { level: 1, name: '操作记录' }).waitFor({ state: 'visible', timeout: 10000 })
      await page.locator('.el-table__body tbody tr').first().waitFor({ state: 'visible', timeout: 10000 })
      await waitTableSettled(page)

      const oracle = await logsOracle(context, baseUrl)
      c.equal(oracle.total, 27, 'oracle：原 15 行 + 12 条新分配 = 27 行')
      let rows = await rowsOf(page)
      c.equal(rows.length, 20, '实时日志首屏应 20 行')
      c.equal((await readPagination(page))?.total, 27, '分页总数应为 27')
      assertLogRowsMatch(c, rows, oracle, '实时日志第 1 页')

      await nextPage(page, { kind: 'logs' })
      let pg = await readPagination(page)
      c.equal(pg?.activePage, 2, '翻到第 2 页')
      rows = await rowsOf(page)
      const oracle2 = await logsOracle(context, baseUrl, { page: 2 })
      c.equal(rows.length, 7, '第 2 页应 7 行（27 - 20）')
      c.equal(JSON.stringify(rows.map((r) => String(r['序号']).trim())), JSON.stringify(['21', '22', '23', '24', '25', '26', '27']), '第 2 页序号应为 21–27')
      assertLogRowsMatch(c, rows, oracle2, '实时日志第 2 页')
      c.equal(pg?.nextDisabled, true, '末页下一页应禁用')

      await setPageSize(page, 50, { kind: 'logs' })
      pg = await readPagination(page)
      c.equal(pg?.activePage, 1, '切换每页 50 回第 1 页')
      rows = await rowsOf(page)
      c.equal(rows.length, 27, '每页 50 应显示全部 27 行')
      c.equal(JSON.stringify(rows.map((r) => String(r['序号']).trim())), JSON.stringify(Array.from({ length: 27 }, (_, i) => String(i + 1))), '每页 50 序号应为 1–27')
      assertLogRowsMatch(c, rows, await logsOracle(context, baseUrl, { pageSize: 50 }), '实时日志每页 50')
      c.equal(new URL(page.url()).searchParams.get('pageSize'), '50', 'URL 同步 pageSize=50')

      await setPageSize(page, 20, { kind: 'logs' })
      c.equal((await rowsOf(page)).length, 20, '恢复每页 20 后 20 行')

      // Action filter 新分配: 1 legacy + 12 generated = 13.
      const dd = await openFilterDropdown(page, '动作')
      const waiter = awaitLogs(page)
      await pickDropdownOption(dd, '新分配')
      await waiter
      await waitTableSettled(page)
      await page.keyboard.press('Escape')
      await page.waitForTimeout(250)
      const oracleAssigned = await logsOracle(context, baseUrl, { actions: ['assigned'] })
      c.equal(oracleAssigned.total, 13, 'oracle：新分配应为 1 条旧数据 + 12 条新分配 = 13')
      rows = await rowsOf(page)
      c.equal(rows.length, 13, '新分配筛选应显示 13 行')
      assertLogRowsMatch(c, rows, oracleAssigned, '新分配 13 行')
      c.check(rows.every((r) => r['动作'] === '新分配'), '每行动作应为新分配')
      c.equal((await readPagination(page))?.total, 13, '新分配分页总数 13')
      c.equal(new URL(page.url()).searchParams.get('actions'), 'assigned', 'URL actions=assigned')
      await resetFilters(page, { kind: 'logs' })
      c.equal((await rowsOf(page)).length, 20, '重置后回 20 行（总 27）')

      // Sort by time ascending → oldest first; then back to desc.
      const waitSort = awaitLogs(page)
      await page.locator('.el-table__header thead th').filter({ hasText: '时间' }).first().click()
      await waitSort
      await waitTableSettled(page)
      await page.waitForTimeout(300)
      const noteAsc = (await page.locator('[data-testid="logs-sort-note"]').innerText()).replace(/\s+/g, ' ')
      c.includes(noteAsc, '升序', '点击时间表头应切为升序')
      c.equal(new URL(page.url()).searchParams.get('sortDir'), 'asc', 'URL 应同步 sortDir=asc')
      const oracleAsc = await logsOracle(context, baseUrl, { sortDir: 'asc' })
      rows = await rowsOf(page)
      assertLogRowsMatch(c, rows, oracleAsc, '时间升序')
      c.check(rows[0]['时间'] <= rows[19]['时间'], '升序时行时间应不递减')
      const waitSortBack = awaitLogs(page)
      await page.locator('.el-table__header thead th').filter({ hasText: '时间' }).first().click()
      await waitSortBack
      await waitTableSettled(page)
      await page.waitForTimeout(300)
      const oracleDesc = await logsOracle(context, baseUrl)
      c.equal(JSON.stringify((await rowsOf(page)).map((r) => r['时间'])), JSON.stringify(oracleDesc.items.map((i) => utcToShanghai(i.createdAt))), '再次点击回降序，行与 oracle 一致')
      c.note('设备接口生成 12 条真实新分配 → 日志 27 行；第 2 页 7 行（序号 21–27）；每页 50 全量 27；动作「新分配」13 行；时间升序/降序与 oracle 一致')
      await c.screenshot(page, 'log-15-live-pagination', { area: 'desktop' })
      await context.close()
    }, { severity: 'major', area: 'desktop', planIds: ['LOG-15'] })

    await s.case('LOG-16', '自动刷新增量合并：页面停留时向同批次再导入 1 行 → 批次行就地变为 合并 3 次/新增 4/跳过 4 且仍仅 1 行（总行数不变）；开关关闭停止请求、重开立即刷新', async (c) => {
      const { context, page, requests } = await openLogs(profile)
      c.bindPage(page)
      const oracleBefore = await logsOracle(context, baseUrl, { pageSize: 100 })
      c.equal(oracleBefore.total, 27, 'oracle：当前日志应为 27 行')
      const mergeBefore = oracleBefore.items.find((i) => i.batch?.sourceBatch === MERGE)
      c.check(mergeBefore, '当前应存在合并批次')
      c.equal(mergeBefore.batch.runCount, 2, '合并前合并批次 runCount=2')
      const sw = page.locator('[data-testid="logs-auto-refresh"]')
      c.equal(await sw.getAttribute('aria-checked'), 'true', '自动刷新默认开启')
      const initialRequests = countLogsRequests(requests)

      // Another import into the same batch via the public admin import API (fixture generator, same temp DB).
      const buffer = makeWorkbook([{ pid: fixtures.pids.qa, did: 'QA-DID-004', license: 'QA-LIC-004', model: 'QA-M4' }])
      const importRes = await context.request.post(`${baseUrl}/api/admin/imports`, {
        multipart: {
          file: { name: 'merge-c.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer },
          sourceBatch: MERGE,
          defaultPid: '',
          runKey: `qa-auto-merge-${profile.runId}`,
        },
      })
      const importBody = await importRes.json().catch(() => null)
      c.equal(importRes.status(), 200, `同批次再导入应 200（实际 ${importRes.status()}：${JSON.stringify(importBody).slice(0, 200)}）`)
      c.equal(importBody?.data?.runCount, 3, '再导入后 runCount 应为 3')
      c.equal(importBody?.data?.inserted, 1, '再导入应新增 1 条')

      // Wait for the page's own background refresh (no manual refresh, no navigation).
      const afterCount = await waitForLogsRequests(page, requests, initialRequests + 1, 16000)
      c.check(afterCount >= initialRequests + 1, `页面应自动发出后台刷新请求（等待 16s：${initialRequests} → ${afterCount}）`)
      await sleep(900)
      const oracleAfter = await logsOracle(context, baseUrl, { pageSize: 100 })
      c.equal(oracleAfter.total, 27, '同批次再导入不新增时间线行：总数仍应 27')
      const mergeAfter = oracleAfter.items.find((i) => i.batch?.sourceBatch === MERGE)
      c.equal(mergeAfter.batch.runCount, 3, 'oracle：合并后 runCount=3')
      c.equal(mergeAfter.batch.totalRows, 8, 'oracle：合并后 totalRows=8')
      c.equal(mergeAfter.batch.insertedCount, 4, 'oracle：合并后 insertedCount=4')
      c.equal(mergeAfter.batch.skippedCount, 4, 'oracle：合并后 skippedCount=4')

      const rows = await rowsOf(page)
      c.equal((await readPagination(page))?.total, 27, 'UI 分页总数应更新/保持为 27')
      c.equal(rows.length, 20, '第一页仍 20 行，不应重复追加')
      c.equal(rows.filter((r) => String(r['摘要']).includes(MERGE)).length, 1, '自动刷新后合并批次仍只能出现 1 行（不刷屏）')
      assertLogRowsMatch(c, rows, await logsOracle(context, baseUrl), '自动刷新增量合并后的第 1 页')
      const mergeRow = rows.find((r) => String(r['摘要']).includes(MERGE))
      c.check(mergeRow, '合并批次仍应在第一页（最近导入时间更新 → 置顶）')
      c.includes(mergeRow['摘要'], '合并 3 次', '自动刷新后批次行应就地更新为「合并 3 次」')
      c.includes(mergeRow['摘要'], '新增 4', '自动刷新后批次行应更新为新增 4')
      c.includes(mergeRow['摘要'], '跳过 4', '自动刷新后批次行应更新为跳过 4')
      c.equal(rows[0]['摘要'].includes(MERGE), true, '合并批次按最近导入时间应显示在第 1 行')
      // LOG-15's 12 new allocations now occupy most of page 1, so only the 4 most recent batches are on page 1
      // (merge / auto / pagination / default-PID); the 2 legacy batches moved to page 2. Compare with the oracle.
      const page1Oracle = await logsOracle(context, baseUrl)
      const page1BatchRows = rows.filter((r) => r['操作'] === '明细')
      c.equal(page1BatchRows.length, page1Oracle.items.filter((i) => i.kind === 'import_batch').length, '第 1 页导入批次行数应与接口一致（新分配占首页后旧历史批次后移）')
      c.equal(page1BatchRows.length, 4, '第 1 页应恰有 4 个最近导入批次（合并/自动/分页/默认PID）；2 个历史批次在第 2 页')
      const page2Oracle = await logsOracle(context, baseUrl, { page: 2 })
      c.equal(page2Oracle.items.filter((i) => i.kind === 'import_batch').length, 2, 'oracle：第 2 页应含 2 个历史导入批次（6 个批次合计不变）')
      c.equal(page1BatchRows.length + page2Oracle.items.filter((i) => i.kind === 'import_batch').length, 6, '两页合计导入批次仍应为 6（未新增/丢失批次）')
      // Lead-suggested extra checks on the full oracle: both legacy batches present, and a pageSize=50 view carries all 6 batches.
      c.equal(oracleAfter.items.filter((i) => i.batch?.legacy).length, 2, 'oracle 全量应含 2 个 legacy 历史导入批次（20261015_1225 / 20261009_0948）')
      c.equal(oracleAfter.items.filter((i) => i.kind === 'import_batch').length, 6, 'oracle 全量应含 6 个导入批次')
      const oracle50 = await logsOracle(context, baseUrl, { pageSize: 50 })
      c.equal(oracle50.total, 27, 'oracle pageSize=50 总数仍为 27')
      c.equal(oracle50.items.filter((i) => i.kind === 'import_batch').length, 6, 'oracle pageSize=50 单页应含全部 6 个导入批次')
      c.equal(oracle50.items.filter((i) => i.batch?.legacy).length, 2, 'oracle pageSize=50 应含 2 个历史导入批次')
      await c.screenshot(page, 'log-16-refresh-merge', { area: 'desktop' })

      // Toggle OFF → no more list requests for 6.5s.
      const beforeOff = countLogsRequests(requests)
      await sw.click()
      c.equal(await sw.getAttribute('aria-checked'), 'false', '关闭后 aria-checked=false')
      await page.waitForTimeout(6500)
      c.equal(countLogsRequests(requests), beforeOff, `关闭自动刷新后 6.5s 内不应新增列表请求（${beforeOff} → ${countLogsRequests(requests)}）`)
      c.equal((await rowsOf(page))[0]['摘要'].includes(MERGE), true, '关闭自动刷新后数据保持不变')

      // Toggle ON → immediate tick (watch autoRefresh triggers tick(true)).
      await sw.click()
      c.equal(await sw.getAttribute('aria-checked'), 'true', '重新开启 aria-checked=true')
      const resumed = await waitForLogsRequests(page, requests, beforeOff + 1, 4000)
      c.check(resumed >= beforeOff + 1, '重新开启自动刷新应立即触发一次列表请求')
      await sleep(600)
      c.equal((await rowsOf(page)).filter((r) => String(r['摘要']).includes(MERGE)).length, 1, '重新开启后合并批次仍仅 1 行')
      c.evidence('autoRefresh', { initialRequests, afterBackground: afterCount, beforeOff, afterOn: countLogsRequests(requests), runCountBefore: 2, runCountAfter: 3 })
      c.note('页面停留时同批次再导入 1 行：后台刷新合并后合并批次置顶且仍仅 1 行，合并3次/新增4/跳过4，总行数保持 27；关闭 6.5s 无请求；重开立即刷新')
      await context.close()
    }, { severity: 'critical', area: 'desktop', planIds: ['LOG-16'] })
  }, { area: 'desktop' })
}
