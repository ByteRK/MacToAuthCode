// LOG (legacy-read profile) — 默认操作记录、动作多选、搜索、归档只读、归档历史导入聚合与懒加载、归档分页、审计详情。
import {
  apiGet, awaitListResponse, clearToasts, detailToMap, nextPage, openFilterDropdown, qs, readDetailLists, readPagination,
  readRecordTable, readScopedPagination, readScopedTable, readSegmented, resetFilters, rowByText, searchRecords,
  selectFilter, setPageSize, scopeNextPage, waitDrawerClosed, waitForDrawer, waitForEmptyState, waitForToast, waitTableSettled,
  SEL,
} from '../../lib/ui.mjs'
import { activeElementInfo } from '../../lib/a11y.mjs'
import {
  ACTION_LABELS, FILTERABLE_ACTION_LABELS, actionLabel, assertLogRowsMatch, awaitLogs, logsOracle, logsRows, openLogs,
  toggleLogAction, utcToShanghai,
} from './logs-common.mjs'

const ARCHIVE_FILE = 'audit-2026-08.db'
const ARCHIVE_DATE = '2026-08-26'
const CIOT_MESSAGE = 'CIOT 源导入授权码'
const EXCEL_MESSAGE = 'Excel 导入授权码'

function drawerRows(drawer) {
  return readScopedTable(drawer).then((t) => t.rows)
}

async function fillBatchSearch(page, drawer, text, kind) {
  const input = drawer.locator('input[aria-label="搜索批次明细"]').first()
  const waiter = awaitListResponse(page, kind)
  await input.fill(text)
  await input.press('Enter')
  await waiter
  await waitTableSettled(page)
  await page.waitForTimeout(300)
}

export async function registerLogsLegacy(run, profile) {
  const { baseUrl } = profile
  await run.suite('LOG', '操作记录（旧库只读）：历史聚合、多选动作、搜索、归档只读/聚合/懒加载/分页、审计详情', async (s) => {
    await s.case('LOG-01', '默认列表：共 11 行（9 审计 + 2 历史导入批次），22 条旧 imported 不刷屏，时间/动作/摘要/备注与接口一致', async (c) => {
      const { context, page, diag } = await openLogs(profile)
      c.bindPage(page)
      const oracle = await logsOracle(context, baseUrl)
      c.equal(oracle.total, 11, 'oracle：迁移后操作记录默认应为 11 行（9 审计 + 2 历史批次）')
      c.equal(oracle.items.length, 11, 'oracle 默认页应返回 11 行')
      const table = await readRecordTable(page)
      const rows = table.rows
      for (const label of ['序号', '时间', '动作', 'PID', '摘要', 'MAC', '来源 IP', '操作']) {
        c.check(table.headers.some((h) => h.includes(label)), `表头应包含「${label}」：${JSON.stringify(table.headers)}`)
      }
      c.equal(rows.length, 11, 'UI 应显示 11 行')
      c.equal(JSON.stringify(rows.map((r) => String(r['序号']).trim())), JSON.stringify(Array.from({ length: 11 }, (_, i) => String(i + 1))), '序号应为 1–11 连续')
      const pg = await readPagination(page)
      c.equal(pg?.total, 11, '分页元信息应为「共 11 条」')
      c.equal(pg?.activePage, 1, '当前页应为 1')
      // Exact oracle comparison for order, time zone, labels, PID remarks, MAC/IP, summary and row action.
      assertLogRowsMatch(c, rows, oracle, '默认列表')
      // First row exact expectations.
      c.equal(rows[0]['动作'], '重复返回', '首行动作应为「重复返回」')
      c.equal(rows[0]['时间'], '2026-10-16 15:19:15', '首行 UTC 07:19:15 应展示为 15:19:15')
      c.equal(rows[0].MAC, 'AA:BB:CC:DD:EE:FF', '首行 MAC 应为 AA:BB:CC:DD:EE:FF')
      c.equal(rows[0]['来源 IP'], '10.0.0.10', '首行来源 IP 应为 10.0.0.10')
      c.equal(rows[0]['摘要'], '设备重复请求，返回已分配授权码', '首行摘要应为接口 message')
      // Legacy import batches: only 2 rows, no "合并 N 次", each marked 历史, summarized.
      const batchRows = rows.filter((r) => r['动作'] === '导入批次')
      c.equal(batchRows.length, 2, '历史 22 条 imported 应聚合为 2 行「导入批次」')
      c.equal(batchRows[0]['摘要'].includes('20261015_1225'), true, '第 10 行应为历史批次 20261015_1225')
      c.equal(batchRows[0]['摘要'].includes('新增 20'), true, '历史批次 20261015_1225 应显示新增 20')
      c.equal(batchRows[0]['摘要'].includes('跳过 0'), true, '历史批次 20261015_1225 应显示跳过 0')
      c.equal(batchRows[0]['摘要'].includes('历史'), true, '历史批次应带「历史」标识')
      c.check(!batchRows[0]['摘要'].includes('合并'), '历史批次 runCount=1 不应显示「合并 N 次」')
      c.equal(batchRows[1]['摘要'].includes('20261009_0948'), true, '第 11 行应为历史批次 20261009_0948')
      c.equal(batchRows[1]['摘要'].includes('新增 2'), true, '历史批次 20261009_0948 应显示新增 2')
      c.equal(batchRows[0]['时间'], '2026-10-15 12:25:55', '历史批次 20261015_1225 展示时间应为最近导入时间 UTC+8')
      c.equal(batchRows[1]['时间'], '2026-10-09 09:49:34', '历史批次 20261009_0948 展示时间应为最近导入时间 UTC+8')
      c.equal(rows.filter((r) => String(r['摘要']).includes('20261015_1225')).length, 1, '历史批次 20261015_1225 在时间线上只能出现 1 行')
      c.equal(rows.filter((r) => String(r['摘要']).includes('20261009_0948')).length, 1, '历史批次 20261009_0948 在时间线上只能出现 1 行')
      c.equal(rows.filter((r) => r['操作'] === '明细').length, 2, '仅有 2 个批次行显示「明细」操作')
      c.equal(rows.filter((r) => r['操作'] === '详情').length, 9, '9 条普通审计行显示「详情」操作')
      c.equal(rows[1].PID.includes('咖啡机EH2 测试环境'), false, '重复返回行 PID 123456 无备注')
      c.check(diag.pageErrors.length === 0, `页面不应抛错：${diag.pageErrors.join(' | ')}`)
      c.evidence('defaultRows', rows.map((r) => ({ 时间: r['时间'], 动作: r['动作'], PID: r.PID, 摘要: r['摘要'], 操作: r['操作'] })))
      c.note('默认 11 行（9 审计 + 2 历史批次）；22 条旧 imported 聚合为 2 行且带「历史」、无「合并」；时间 UTC+8；行序/动作/摘要/MAC/IP 与接口一致')
      await c.screenshot(page, 'log-01-list', { area: 'desktop' })
      await context.close()
    }, { severity: 'critical', area: 'desktop', planIds: ['LOG-01'] })

    await s.case('LOG-02', '动作多选筛选：15 个可选项（不含已移除旧动作）、新分配+重复返回=3、追加导入批次=5、取消一项=3、重置=11', async (c) => {
      const { context, page } = await openLogs(profile)
      c.bindPage(page)
      const dd = await openFilterDropdown(page, '动作')
      const optionLabels = (await dd.locator('.el-select-dropdown__item').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim())
      c.equal(JSON.stringify(optionLabels), JSON.stringify(FILTERABLE_ACTION_LABELS), '动作下拉应恰为 15 个可筛选动作且顺序与配置一致')
      for (const hidden of ['数据迁移', '关闭计数', '复位计数']) c.check(!optionLabels.includes(hidden), `已移除旧动作「${hidden}」不应作为筛选项`)

      // Select 新分配.
      let waiter = awaitLogs(page)
      await dd.locator('.el-select-dropdown__item').filter({ hasText: /^新分配$/ }).first().click()
      await waiter
      await waitTableSettled(page)
      // Select 重复返回.
      waiter = awaitLogs(page)
      await dd.locator('.el-select-dropdown__item').filter({ hasText: /^重复返回$/ }).first().click()
      await waiter
      await waitTableSettled(page)
      await page.keyboard.press('Escape')
      await page.waitForTimeout(250)
      await waitTableSettled(page)

      let oracle = await logsOracle(context, baseUrl, { actions: ['assigned', 'reused'] })
      c.equal(oracle.total, 3, 'oracle：新分配 + 重复返回 = 3 条')
      let rows = await logsRows(page)
      c.equal(rows.length, 3, '选择两个动作后应显示 3 行')
      assertLogRowsMatch(c, rows, oracle, '新分配+重复返回')
      c.check(rows.every((r) => ['新分配', '重复返回'].includes(r['动作'])), '行动作应仅包含所选动作')
      c.equal(new URL(page.url()).searchParams.get('actions'), 'assigned,reused', 'URL 应同步排序后的 actions=assigned,reused')
      const tags1 = (await page.locator(`${SEL.filters} .el-tag`).allInnerTexts()).map((t) => t.trim())
      c.check(tags1.includes('新分配') && tags1.includes('重复返回'), `两个已选动作应作为标签显示：${JSON.stringify(tags1)}`)

      // Add 导入批次: 1 assigned + 2 batches (imported) + 2 reused = 5.
      const dd2 = await openFilterDropdown(page, '动作')
      waiter = awaitLogs(page)
      await dd2.locator('.el-select-dropdown__item').filter({ hasText: /^导入批次$/ }).first().click()
      await waiter
      await waitTableSettled(page)
      await page.keyboard.press('Escape')
      await page.waitForTimeout(250)
      await waitTableSettled(page)
      oracle = await logsOracle(context, baseUrl, { actions: ['assigned', 'reused', 'imported'] })
      c.equal(oracle.total, 5, 'oracle：新分配+重复返回+导入批次 = 5 条')
      rows = await logsRows(page)
      c.equal(rows.length, 5, '选择三个动作后应显示 5 行')
      assertLogRowsMatch(c, rows, oracle, '新分配+重复返回+导入批次')
      c.equal(rows.filter((r) => r['动作'] === '导入批次').length, 2, '应显示 2 个导入批次行')
      c.equal(new URL(page.url()).searchParams.get('actions'), 'assigned,imported,reused', 'URL actions 应按字典序（assigned,imported,reused）')
      await c.screenshot(page, 'log-02-actions', { area: 'states' })

      // Toggle 重复返回 off → assigned + imported = 1 + 2 = 3.
      await toggleLogAction(page, '重复返回')
      oracle = await logsOracle(context, baseUrl, { actions: ['assigned', 'imported'] })
      c.equal(oracle.total, 3, 'oracle：取消重复返回后应 3 条')
      rows = await logsRows(page)
      c.equal(rows.length, 3, '取消一项后应显示 3 行')
      assertLogRowsMatch(c, rows, oracle, '新分配+导入批次')
      c.equal(new URL(page.url()).searchParams.get('actions'), 'assigned,imported', '取消后 URL actions 应更新为 assigned,imported')

      await resetFilters(page, { kind: 'logs' })
      rows = await logsRows(page)
      c.equal(rows.length, 11, '重置后应恢复 11 行')
      c.equal((await readPagination(page))?.total, 11, '重置后总数应恢复 11')
      c.equal(new URL(page.url()).searchParams.get('actions'), null, '重置后 URL 不应带 actions')
      c.equal(await page.locator(`${SEL.filters} .el-tag`).count(), 0, '重置后不应残留动作标签')
      c.note('15 个可筛选动作（排除 数据迁移/关闭计数/复位计数）；多选 2 项→3 行、追加导入批次→5 行、取消重复返回→3 行；URL/标签/重置正确')
      await context.close()
    }, { severity: 'critical', area: 'states', planIds: ['LOG-02'] })

    await s.case('LOG-03', '搜索 MAC / 与动作组合 / 无结果空态 / 清除筛选恢复', async (c) => {
      const { context, page } = await openLogs(profile)
      c.bindPage(page)
      await searchRecords(page, 'AA:BB:CC:DD:EE:FF', { kind: 'logs' })
      let oracle = await logsOracle(context, baseUrl, { search: 'AA:BB:CC:DD:EE:FF' })
      c.equal(oracle.total, 3, 'oracle：搜索 MAC 应命中 3 条（1 新分配 + 2 重复返回）')
      let rows = await logsRows(page)
      c.equal(rows.length, 3, '搜索 MAC 应显示 3 行')
      assertLogRowsMatch(c, rows, oracle, '搜索 MAC')
      c.check(rows.every((r) => r.MAC === 'AA:BB:CC:DD:EE:FF'), '每行 MAC 应为搜索的地址')
      c.equal(new URL(page.url()).searchParams.get('search'), 'AA:BB:CC:DD:EE:FF', 'URL 应同步 search')
      c.equal(await page.locator(`${SEL.filters} input`).first().inputValue(), 'AA:BB:CC:DD:EE:FF', '搜索框应保留输入')

      // Combine with 新分配 action → only 1 row.
      const dd = await openFilterDropdown(page, '动作')
      const waiter = awaitLogs(page)
      await dd.locator('.el-select-dropdown__item').filter({ hasText: /^新分配$/ }).first().click()
      await waiter
      await waitTableSettled(page)
      await page.keyboard.press('Escape')
      await page.waitForTimeout(250)
      oracle = await logsOracle(context, baseUrl, { search: 'AA:BB:CC:DD:EE:FF', actions: ['assigned'] })
      c.equal(oracle.total, 1, 'oracle：MAC + 新分配 = 1 条')
      rows = await logsRows(page)
      c.equal(rows.length, 1, '组合筛选应显示 1 行')
      assertLogRowsMatch(c, rows, oracle, 'MAC+新分配')
      c.equal(rows[0]['动作'], '新分配', '组合筛选结果动作应为新分配')
      const urlCombo = new URL(page.url())
      c.equal(urlCombo.searchParams.get('search'), 'AA:BB:CC:DD:EE:FF', '组合筛选 URL 保留 search')
      c.equal(urlCombo.searchParams.get('actions'), 'assigned', '组合筛选 URL 带 actions=assigned')

      // No result → empty state with filter-aware copy + action.
      await searchRecords(page, 'QA-NO-SUCH-LOG-9999', { kind: 'logs' })
      const emptyText = await waitForEmptyState(page, '没有符合条件的记录')
      c.includes(emptyText, '没有符合条件的记录', '有筛选时无结果空态标题应为「没有符合条件的记录」')
      c.includes(emptyText, '调整筛选条件后再试', '空态应提示调整筛选条件')
      c.equal(await page.locator('.el-table__body tbody tr').count(), 0, '空态不应显示数据行')
      c.equal(await page.locator('.pagination-bar').count(), 0, '空态不应显示分页条')
      await c.screenshot(page, 'log-03-empty', { area: 'states' })

      // Clear via empty-state action: resets search + actions, keeps list at page 1.
      const clearWaiter = awaitLogs(page)
      await page.locator('.state-panel').getByRole('button', { name: '清除筛选' }).click()
      await clearWaiter
      await waitTableSettled(page)
      rows = await logsRows(page)
      c.equal(rows.length, 11, '清除筛选后应恢复 11 行')
      c.equal((await readPagination(page))?.total, 11, '清除筛选后总数应为 11')
      c.equal(await page.locator(`${SEL.filters} input`).first().inputValue(), '', '清除筛选后搜索框应为空')
      c.equal(await page.locator(`${SEL.filters} .el-tag`).count(), 0, '清除筛选后动作标签应为空')
      const urlAfter = new URL(page.url())
      c.equal(urlAfter.searchParams.get('search'), null, '清除后 URL 无 search')
      c.equal(urlAfter.searchParams.get('actions'), null, '清除后 URL 无 actions')
      c.note('搜索 MAC 3 行；+ 新分配 1 行；无结果空态（没有符合条件的记录/调整筛选条件后再试）→ 清除筛选恢复 11 行')
      await context.close()
    }, { severity: 'critical', area: 'states', planIds: ['LOG-03'] })

    await s.case('LOG-04', '归档范围：只读 banner（2308 普通 + 2 聚合 = 2310）、auto-refresh 暂停、导出禁用、行/时间与 oracle 一致、URL archive', async (c) => {
      const { context, page } = await openLogs(profile)
      c.bindPage(page)
      const archives = await apiGet(context, baseUrl, '/api/admin/records/log-archives')
      const info = archives.items.find((a) => a.file === ARCHIVE_FILE)
      c.check(info, 'oracle：应存在 audit-2026-08.db 归档')
      c.equal(info.label, '2026-08 归档', '归档标签应为「2026-08 归档」')
      c.equal(info.count, 4309, '归档原始行数应为 4309')
      const optionLabel = `${info.label}（${info.count} 条）`
      await selectFilter(page, '范围', optionLabel, { kind: 'logs' })

      const oracle = await logsOracle(context, baseUrl, { archive: ARCHIVE_FILE })
      c.equal(oracle.total, 2310, 'oracle：归档聚合后 total 应为 2310（4309 - 2001 + 2）')
      const rows = await logsRows(page)
      c.equal(rows.length, 20, '归档首屏应显示 20 行')
      c.equal((await readPagination(page))?.total, 2310, '归档分页总数应为 2310')
      assertLogRowsMatch(c, rows, oracle, '归档默认页')
      c.equal(rows[0]['时间'], '2026-08-31 15:38:15', '归档首行 UTC 07:38:15 应展示为 15:38:15')
      c.equal(rows[0]['动作'], '取消计数', '归档首行动作应为取消计数（最新）')

      const banner = page.locator('[data-testid="logs-archive-banner"]')
      await banner.waitFor({ state: 'visible', timeout: 5000 })
      const bannerText = (await banner.innerText()).replace(/\s+/g, ' ').trim()
      c.includes(bannerText, '历史归档 · 只读', '归档 banner 应包含「历史归档 · 只读」')
      c.includes(bannerText, '2026-08 归档，共 4309 条', '归档 banner 应显示归档名与原始条数 4309')
      c.includes(bannerText, '2026-08-26 11:19:22', '归档 banner 起始时间应为显示时区 2026-08-26 11:19:22')
      c.includes(bannerText, '2026-08-31 15:38:15', '归档 banner 结束时间应为显示时区 2026-08-31 15:38:15')
      c.check(await banner.evaluate((el) => el.classList.contains('inline-banner--info')), '归档 banner 应为 inline-banner--info')

      // Read-only mode: auto-refresh paused/disabled, export disabled with explanation.
      const sw = page.locator('[data-testid="logs-auto-refresh"]')
      c.equal(await sw.getAttribute('aria-checked'), 'false', '归档模式下自动刷新应显示为暂停（aria-checked=false）')
      c.equal(await sw.isDisabled(), true, '归档模式下自动刷新开关应禁用')
      c.includes(await sw.getAttribute('title') || '', '历史归档只读，自动刷新已暂停', '自动刷新开关 title 应解释暂停原因')
      const exportBtn = page.locator('[data-testid="logs-export"]')
      c.equal(await exportBtn.isDisabled(), true, '归档模式下导出按钮应禁用')
      c.includes((await exportBtn.getAttribute('title')) || '', '历史归档只读，暂不支持导出', '导出按钮 title 应说明只读不可导出')
      const guardTitle = await page.locator('.page-actions .button-guard').getAttribute('title')
      c.includes(guardTitle || '', '历史归档只读，暂不支持导出', '导出按钮外层 title 应提供悬浮说明')
      c.equal(new URL(page.url()).searchParams.get('archive'), ARCHIVE_FILE, 'URL 应同步 archive 参数')

      c.evidence('archive', { oracleTotal: oracle.total, rawCount: info.count, bannerText, firstRow: rows[0] })
      c.note('归档：4309 原始 → 2310 聚合（普通 2308 + 聚合 2）；只读 banner、自动刷新暂停、导出禁用+title；时间 UTC+8；行与接口一致')
      await c.screenshot(page, 'log-04-archive', { area: 'desktop' })
      await context.close()
    }, { severity: 'critical', area: 'desktop', planIds: ['LOG-04'] })

    await s.case('LOG-05', '归档聚合与筛选：导入批次=2（CIOT 2000 / Excel 1，均历史且不显示合并）、删除=2002、搜索 CIOT=1、重置回当前日志', async (c) => {
      const { context, page } = await openLogs(profile)
      c.bindPage(page)
      const archives = await apiGet(context, baseUrl, '/api/admin/records/log-archives')
      const info = archives.items.find((a) => a.file === ARCHIVE_FILE)
      const optionLabel = `${info.label}（${info.count} 条）`
      await selectFilter(page, '范围', optionLabel, { kind: 'logs' })

      // Action filter: 导入批次 → aggregated archive batches = 2.
      const dd = await openFilterDropdown(page, '动作')
      let waiter = awaitLogs(page)
      await dd.locator('.el-select-dropdown__item').filter({ hasText: /^导入批次$/ }).first().click()
      await waiter
      await waitTableSettled(page)
      await page.keyboard.press('Escape')
      await page.waitForTimeout(250)
      let oracle = await logsOracle(context, baseUrl, { archive: ARCHIVE_FILE, actions: ['imported'] })
      c.equal(oracle.total, 2, 'oracle：归档导入批次（聚合摘要）应为 2 条')
      let rows = await logsRows(page)
      c.equal(rows.length, 2, '归档 + 导入批次应显示 2 行')
      assertLogRowsMatch(c, rows, oracle, '归档导入批次')
      c.equal(rows[0]['动作'], '导入批次', '行 1 动作应为导入批次')
      c.equal(rows[1]['动作'], '导入批次', '行 2 动作应为导入批次')
      c.includes(rows[0]['摘要'], CIOT_MESSAGE, '行 1 应为 CIOT 源导入授权码（最新）')
      c.includes(rows[0]['摘要'], '新增 2000', 'CIOT 历史摘要应显示新增 2000')
      c.includes(rows[0]['摘要'], '历史', 'CIOT 历史摘要应显示「历史」')
      c.check(!rows[0]['摘要'].includes('合并'), '归档历史摘要不应显示「合并 N 次」')
      c.includes(rows[1]['摘要'], EXCEL_MESSAGE, '行 2 应为 Excel 导入授权码')
      c.includes(rows[1]['摘要'], '新增 1', 'Excel 历史摘要应显示新增 1')
      c.includes(rows[1]['摘要'], '历史', 'Excel 历史摘要应显示「历史」')
      c.equal(rows[0]['操作'], '明细', '归档导入批次行操作应为「明细」')
      c.equal(rows[1]['操作'], '明细', '归档导入批次行操作应为「明细」')
      c.equal(new URL(page.url()).searchParams.get('archive'), ARCHIVE_FILE, 'URL 保留 archive')
      c.equal(new URL(page.url()).searchParams.get('actions'), 'imported', 'URL 带 actions=imported')
      await c.screenshot(page, 'log-05-archive-imported', { area: 'desktop' })

      // Reset (also clears archive) → current logs; then re-enter archive and choose 删除.
      await resetFilters(page, { kind: 'logs' })
      c.equal((await readPagination(page))?.total, 11, '重置后回当前日志 11 条')
      c.equal(new URL(page.url()).searchParams.get('archive'), null, '重置后 URL 不再带 archive')
      await selectFilter(page, '范围', optionLabel, { kind: 'logs' })
      const dd2 = await openFilterDropdown(page, '动作')
      waiter = awaitLogs(page)
      await dd2.locator('.el-select-dropdown__item').filter({ hasText: /^删除$/ }).first().click()
      await waiter
      await waitTableSettled(page)
      await page.keyboard.press('Escape')
      await page.waitForTimeout(250)
      oracle = await logsOracle(context, baseUrl, { archive: ARCHIVE_FILE, actions: ['deleted'] })
      c.equal(oracle.total, 2002, 'oracle：归档删除动作应为 2002 条')
      rows = await logsRows(page)
      c.equal(rows.length, 20, '归档删除筛选首屏应为 20 行')
      c.equal((await readPagination(page))?.total, 2002, '归档删除分页总数应为 2002')
      assertLogRowsMatch(c, rows, oracle, '归档删除')
      c.check(rows.every((r) => r['动作'] === '删除'), '每行动作应为删除')

      // Reset, re-enter archive, search CIOT → 1 aggregated row.
      await resetFilters(page, { kind: 'logs' })
      await selectFilter(page, '范围', optionLabel, { kind: 'logs' })
      await searchRecords(page, 'CIOT', { kind: 'logs' })
      oracle = await logsOracle(context, baseUrl, { archive: ARCHIVE_FILE, search: 'CIOT' })
      c.equal(oracle.total, 1, 'oracle：归档搜索 CIOT 应命中 1 条聚合摘要')
      rows = await logsRows(page)
      c.equal(rows.length, 1, '归档搜索 CIOT 应显示 1 行')
      assertLogRowsMatch(c, rows, oracle, '归档搜索 CIOT')
      c.includes(rows[0]['摘要'], CIOT_MESSAGE, '搜索 CIOT 应命中 CIOT 聚合摘要')
      c.note('归档导入批次=2（CIOT 2000 / Excel 1，均历史、无合并）；删除=2002；搜索 CIOT=1；重置/切换正常')
      await context.close()
    }, { severity: 'critical', area: 'desktop', planIds: ['LOG-05'] })

    await s.case('LOG-06', '归档历史批次明细：打开才加载 archive rows，只读摘要字段、2000 行分页（行号 1–20→21–40）、搜索定位第 2000 行、Excel 1 行、Esc/关闭', async (c) => {
      const { context, page } = await openLogs(profile)
      c.bindPage(page)
      const archives = await apiGet(context, baseUrl, '/api/admin/records/log-archives')
      const info = archives.items.find((a) => a.file === ARCHIVE_FILE)
      await selectFilter(page, '范围', `${info.label}（${info.count} 条）`, { kind: 'logs' })
      const dd = await openFilterDropdown(page, '动作')
      const waiter = awaitLogs(page)
      await dd.locator('.el-select-dropdown__item').filter({ hasText: /^导入批次$/ }).first().click()
      await waiter
      await waitTableSettled(page)
      await page.keyboard.press('Escape')
      await page.waitForTimeout(250)
      c.equal((await logsRows(page)).length, 2, '归档导入批次应显示 2 行')

      // Ensure rows are not loaded before opening the drawer.
      c.equal(page.url().includes('archive=audit-2026-08.db'), true, '当前处于归档范围')
      const before = await page.evaluate(() => performance.getEntriesByType('resource').filter((e) => e.name.includes('archive-import-rows')).length)
      const reqBefore = page.url()
      void reqBefore

      // Open CIOT batch drawer; row click triggers only summary + lazy rows via archive API.
      const rowsWaiter = awaitListResponse(page, 'archiveBatchRows')
      await rowByText(page, CIOT_MESSAGE).locator('.row-action').first().click()
      const drawer = await waitForDrawer(page, { title: CIOT_MESSAGE })
      await rowsWaiter
      await waitTableSettled(page)
      await page.waitForTimeout(250)

      // Read live request log via performance entries for lazy-load evidence.
      const rowReqs = await page.evaluate(() => performance.getEntriesByType('resource').map((e) => e.name).filter((n) => n.includes('/api/admin/')))
      const archiveRowReqs = rowReqs.filter((n) => n.includes('archive-import-rows'))
      c.equal(before, 0, '打开抽屉前不应请求 archive-import-rows（懒加载）')
      c.equal(archiveRowReqs.length, 1, '打开抽屉后应仅请求 1 次 archive-import-rows')
      c.includes(archiveRowReqs[0], `archive=${ARCHIVE_FILE}`, 'archive-import-rows 应带 archive 参数')
      c.includes(archiveRowReqs[0], `date=${ARCHIVE_DATE}`, 'archive-import-rows 应带 date 参数')
      c.includes(archiveRowReqs[0], 'page=1', '首次请求 page=1')
      c.includes(archiveRowReqs[0], 'pageSize=20', '首次请求 pageSize=20')
      c.check(!rowReqs.some((n) => /\/api\/admin\/import-batches\/\d+/.test(n)), '归档批次不应请求实时 import-batches 接口')

      // Summary fields from config.batchDetailFields.
      const detail = detailToMap((await readDetailLists(drawer))[0])
      const expectedLabels = ['批次', '状态', '文件', '导入次数', '总行数', '已导入', '已跳过', '失败', '耗时', '操作人', '首次导入', '最近导入', '历史迁移']
      c.equal(JSON.stringify(Object.keys(detail)), JSON.stringify(expectedLabels), '归档批次摘要字段及顺序应与配置一致')
      c.equal(detail['批次'], CIOT_MESSAGE, '摘要批次应为 CIOT 源导入授权码')
      c.equal(detail['状态'], '已完成', '摘要状态应为已完成')
      c.equal(detail['文件'], ARCHIVE_FILE, '摘要文件应为 audit-2026-08.db')
      c.equal(detail['导入次数'], '1', '归档聚合摘要导入次数应为 1')
      c.equal(detail['总行数'], '2000', 'CIOT 摘要总行数应为 2000')
      c.equal(detail['已导入'], '2000', 'CIOT 摘要已导入应为 2000')
      c.equal(detail['已跳过'], '0', '归档摘要已跳过应为 0')
      c.equal(detail['失败'], '0', '归档摘要失败应为 0')
      c.equal(detail['操作人'], '—', '归档摘要无操作人应显示 —')
      c.equal(detail['首次导入'], '2026-08-26 16:05:46', '首次导入应为 UTC+8 2026-08-26 16:05:46')
      c.equal(detail['最近导入'], '2026-08-26 16:05:46', '最近导入应为 UTC+8 2026-08-26 16:05:46')
      c.equal(detail['历史迁移'], '是', '归档历史摘要历史迁移应为「是」')
      c.check(/^\d+ ms$|^\d+\.\d s$/.test(detail['耗时']), `耗时格式应可读（ms/s），实际 ${detail['耗时']}`)
      const drawerText = (await drawer.innerText()).replace(/\s+/g, ' ')
      c.includes(drawerText, '历史归档 · 只读', '归档批次抽屉应显示只读标识')
      c.includes(drawerText, '历史迁移', '归档批次抽屉应显示历史迁移徽标')
      c.check(!drawerText.includes('合并 1 次') && !/合并 \d+ 次/.test(drawerText), '归档批次不应显示合并次数')
      c.equal(await drawer.locator('.segmented__item').count(), 0, '归档批次不应显示结果筛选（只读历史行均为已导入）')
      c.equal(await drawer.locator('[data-testid="batch-row-refresh"]').count(), 0, '归档批次不应出现明细刷新按钮')
      c.equal(await drawer.locator('[data-testid="batch-quick-error"]').count(), 0, '归档批次不应出现失败快捷入口')

      // Archive rows: lazy page 1, headers and oracle data.
      let table = await readScopedTable(drawer)
      c.equal(JSON.stringify(table.headers.filter(Boolean)), JSON.stringify(['行号', '结果', 'PID', 'DID', '说明']), '批次明细列应为 行号/结果/PID/DID/说明')
      let rows = table.rows
      c.equal(rows.length, 20, '归档明细首页应显示 20 行')
      const oracleRows = async (p, search = '') => apiGet(context, baseUrl, `/api/admin/records/logs/archive-import-rows${qs({ archive: ARCHIVE_FILE, date: ARCHIVE_DATE, message: CIOT_MESSAGE, page: p, pageSize: 20, search })}`)
      const o1 = await oracleRows(1)
      c.equal(o1.total, 2000, 'oracle：CIOT 归档明细 total 应为 2000')
      c.equal(JSON.stringify(rows.map((r) => r['行号'])), JSON.stringify(o1.items.map((i) => String(i.rowNumber))), '归档明细行号应与接口一致（1–20）')
      c.equal(JSON.stringify(rows.map((r) => r.DID)), JSON.stringify(o1.items.map((i) => i.did)), '归档明细 DID 应与接口一致')
      c.check(rows.every((r) => r['结果'] === '已导入' && r['说明'] === '历史归档导入记录' && r.PID === '1234'), '归档明细应全部为已导入、说明为历史归档导入记录、PID 1234')
      c.equal(rows[0].DID, 'snpLFfwfjY6w', '归档明细首行 DID 应为 snpLFfwfjY6w')
      c.includes((await drawer.locator('[data-testid="batch-rows-total"]').innerText()).trim(), '共 2000 条', '明细总数应显示共 2000 条')
      let pg = await readScopedPagination(drawer)
      c.equal(pg?.total, 2000, '抽屉分页总数应为 2000')
      c.equal(pg?.activePage, 1, '抽屉分页当前页 1')
      await c.screenshot(page, 'log-06-archive-batch-detail', { area: 'states' })

      // Next page → rowNumber 21–40 (continuous), DID matches oracle page 2.
      await scopeNextPage(page, drawer, 'archiveBatchRows')
      rows = await drawerRows(drawer)
      const o2 = await oracleRows(2)
      c.equal(rows.length, 20, '归档明细第 2 页应为 20 行')
      c.equal(JSON.stringify(rows.map((r) => r['行号'])), JSON.stringify(o2.items.map((i) => String(i.rowNumber))), '第 2 页行号应与接口一致（21–40）')
      c.equal(rows[0]['行号'], '21', '第 2 页首行行号应为 21')
      c.equal(JSON.stringify(rows.map((r) => r.DID)), JSON.stringify(o2.items.map((i) => i.did)), '第 2 页 DID 应与接口一致')
      pg = await readScopedPagination(drawer)
      c.equal(pg?.activePage, 2, '抽屉分页当前页应为 2')

      // Search within archive rows: locate the last archived record (DID snXBJb3Dicu9).
      // Backend (Lead fix 00:10): archive rowNumber is assigned by original archive order (ROW_NUMBER) BEFORE
      // filtering, so the 2000th archive row keeps rowNumber 2000 even when it is the only search hit.
      await fillBatchSearch(page, drawer, 'snXBJb3Dicu9', 'archiveBatchRows')
      rows = await drawerRows(drawer)
      c.equal(rows.length, 1, '搜索唯一 DID 应只显示 1 行')
      const oSearch = await apiGet(context, baseUrl, `/api/admin/records/logs/archive-import-rows${qs({ archive: ARCHIVE_FILE, date: ARCHIVE_DATE, message: CIOT_MESSAGE, page: 1, pageSize: 20, search: 'snXBJb3Dicu9' })}`)
      c.equal(oSearch.total, 1, 'oracle：归档行按 DID 搜索 snXBJb3Dicu9 应命中 1 条')
      c.equal(oSearch.items[0].rowNumber, 2000, 'oracle：按原始归档序 ROW_NUMBER，搜索命中的最后一行行号应为 2000')
      c.equal(rows[0]['行号'], String(oSearch.items[0].rowNumber), '搜索结果的 rowNumber 应与接口一致（保留原始归档行号 2000）')
      c.equal(rows[0]['行号'], '2000', '搜索命中的第 2000 行行号应仍显示 2000（不因过滤重排）')
      c.equal(rows[0].DID, 'snXBJb3Dicu9', '搜索命中 DID 应为 snXBJb3Dicu9')
      c.equal(rows[0]['结果'], '已导入', '搜索结果结果列应为已导入')
      c.includes((await drawer.locator('[data-testid="batch-rows-total"]').innerText()).trim(), '共 1 条', '搜索后明细总数应显示共 1 条')
      c.equal((await readScopedPagination(drawer))?.activePage, 1, '搜索后应回第 1 页')

      // Clear search → back to 20 rows.
      await fillBatchSearch(page, drawer, '', 'archiveBatchRows')
      rows = await drawerRows(drawer)
      c.equal(rows.length, 20, '清空搜索后应恢复 20 行')
      c.equal(rows[0]['行号'], '1', '清空搜索后首行行号应为 1')

      // Esc closes the drawer.
      await page.keyboard.press('Escape')
      await waitDrawerClosed(page)
      c.equal((await logsRows(page)).length, 2, '关闭后主列表仍为归档导入批次 2 行')

      // Excel archive batch: 1 row.
      const excelRowsWaiter = awaitListResponse(page, 'archiveBatchRows')
      await rowByText(page, EXCEL_MESSAGE).locator('.row-action').first().click()
      const drawer2 = await waitForDrawer(page, { title: EXCEL_MESSAGE })
      await excelRowsWaiter
      await waitTableSettled(page)
      await page.waitForTimeout(200)
      const detail2 = detailToMap((await readDetailLists(drawer2))[0])
      c.equal(detail2['总行数'], '1', 'Excel 归档批次总行数应为 1')
      c.equal(detail2['已导入'], '1', 'Excel 归档批次已导入应为 1')
      c.equal(detail2['历史迁移'], '是', 'Excel 归档批次应标记历史迁移')
      const excelRows = await drawerRows(drawer2)
      c.equal(excelRows.length, 1, 'Excel 归档批次应显示 1 行明细')
      c.equal(excelRows[0]['行号'], '1', 'Excel 归档明细行号应为 1')
      c.equal(excelRows[0].PID, 'CBRDzwcm', 'Excel 归档明细 PID 应为 CBRDzwcm')
      c.equal(excelRows[0].DID, 'sn0gUEoBzwJg', 'Excel 归档明细 DID 应为 sn0gUEoBzwJg')
      c.equal(excelRows[0]['结果'], '已导入', 'Excel 归档明细结果应为已导入')

      // Close via footer "关闭" button.
      await drawer2.getByRole('button', { name: '关闭', exact: true }).click()
      await waitDrawerClosed(page)
      c.equal(await page.locator('.app-drawer.open, .el-drawer.open').count(), 0, '点击关闭后打开的抽屉应关闭（无 .open；隐藏旧实例不计）')
      c.note('归档 CIOT 明细：打开才请求 archive rows（page=1&pageSize=20），2000 行分页 1–20→21–40；搜索 snXBJb3Dicu9 → 1 行且保留原始行号 2000（ROW_NUMBER 先编号后过滤）；只读无结果筛选/刷新；Excel 1 行；Esc/关闭正常')
      await context.close()
    }, { severity: 'critical', area: 'states', planIds: ['LOG-06'] })

    await s.case('LOG-07', '归档分页与每页数量：共 2310 条 → 第 2 页、每页 50、恢复 20；切回「当前日志」恢复 11 条/自动刷新/导出', async (c) => {
      const { context, page } = await openLogs(profile)
      c.bindPage(page)
      const archives = await apiGet(context, baseUrl, '/api/admin/records/log-archives')
      const info = archives.items.find((a) => a.file === ARCHIVE_FILE)
      await selectFilter(page, '范围', `${info.label}（${info.count} 条）`, { kind: 'logs' })

      await nextPage(page, { kind: 'logs' })
      let pg = await readPagination(page)
      c.equal(pg?.activePage, 2, '归档第 2 页')
      c.equal(pg?.total, 2310, '归档总数 2310')
      let rows = await logsRows(page)
      c.equal(rows.length, 20, '归档第 2 页应为 20 行')
      c.equal(JSON.stringify(rows.map((r) => String(r['序号']).trim())), JSON.stringify(Array.from({ length: 20 }, (_, i) => String(21 + i))), '归档第 2 页序号应为 21–40')
      const o2 = await logsOracle(context, baseUrl, { archive: ARCHIVE_FILE, page: 2 })
      assertLogRowsMatch(c, rows, o2, '归档第 2 页')

      await setPageSize(page, 50, { kind: 'logs' })
      pg = await readPagination(page)
      c.equal(pg?.activePage, 1, '归档切换每页 50 应回第 1 页')
      c.equal(pg?.total, 2310, '每页 50 总数仍为 2310')
      rows = await logsRows(page)
      c.equal(rows.length, 50, '归档每页 50 首屏应为 50 行')
      c.equal(JSON.stringify(rows.map((r) => String(r['序号']).trim())), JSON.stringify(Array.from({ length: 50 }, (_, i) => String(1 + i))), '归档每页 50 序号 1–50')
      const o50 = await logsOracle(context, baseUrl, { archive: ARCHIVE_FILE, page: 1, pageSize: 50 })
      assertLogRowsMatch(c, rows, o50, '归档每页 50')
      c.equal(new URL(page.url()).searchParams.get('pageSize'), '50', 'URL 保留 pageSize=50')
      c.equal(new URL(page.url()).searchParams.get('archive'), ARCHIVE_FILE, 'URL 保留 archive')

      await nextPage(page, { kind: 'logs' })
      c.equal((await readPagination(page))?.activePage, 2, '归档每页 50 翻到第 2 页')
      rows = await logsRows(page)
      c.equal(rows.length, 50, '归档每页 50 第 2 页应为 50 行')
      c.equal(rows[0]['序号'], '51', '每页 50 第 2 页首行序号应为 51')

      await setPageSize(page, 20, { kind: 'logs' })
      pg = await readPagination(page)
      c.equal(pg?.activePage, 1, '恢复每页 20 回第 1 页')
      c.equal((await logsRows(page)).length, 20, '恢复每页 20 后 20 行')

      // Switch back to current logs through the 范围 select.
      await selectFilter(page, '范围', '当前日志', { kind: 'logs' })
      rows = await logsRows(page)
      c.equal(rows.length, 11, '切回当前日志应显示 11 行')
      c.equal((await readPagination(page))?.total, 11, '切回当前日志总数 11')
      const u = new URL(page.url())
      c.equal(u.searchParams.get('archive'), null, '切回后 URL 不再带 archive')
      c.equal(u.searchParams.get('pageSize'), '20', '切回后 pageSize=20')
      c.equal(await page.locator('[data-testid="logs-auto-refresh"]').getAttribute('aria-checked'), 'true', '切回当前日志后自动刷新应恢复开启')
      c.equal(await page.locator('[data-testid="logs-auto-refresh"]').isDisabled(), false, '切回后自动刷新开关应可用')
      c.equal(await page.locator('[data-testid="logs-export"]').isDisabled(), false, '切回后导出按钮应可用')
      c.equal(await page.locator('[data-testid="logs-archive-banner"]').count(), 0, '切回后归档 banner 应消失')
      c.note('归档 2310 条：第 2 页序号 21–40、每页 50（1–50、51…）、恢复 20；切回当前日志 11 条且自动刷新/导出恢复')
      await context.close()
    }, { severity: 'major', area: 'desktop', planIds: ['LOG-07'] })

    await s.case('LOG-08', '普通审计详情：无快照行—字段与快照「—」/复制禁用；有快照行—完整 JSON；Esc 关闭并回焦', async (c) => {
      const { context, page } = await openLogs(profile)
      c.bindPage(page)
      const oracle = await logsOracle(context, baseUrl)
      // First row: reused, snapshot null.
      const firstTrigger = page.locator('.el-table__body tbody tr').first().locator('.row-action').first()
      const triggerLabel = await firstTrigger.getAttribute('aria-label')
      await firstTrigger.click()
      const drawer = await waitForDrawer(page, { title: '操作详情' })
      c.equal((await drawer.locator('h2').first().innerText()).trim(), '操作详情', '普通记录详情抽屉标题应为「操作详情」')
      const detail = detailToMap((await readDetailLists(drawer))[0])
      const expectedLabels = ['时间', '动作', 'PID', 'MAC', 'DID', '来源 IP', '来源批次', '说明', '审计快照']
      c.equal(JSON.stringify(Object.keys(detail)), JSON.stringify(expectedLabels), '操作详情字段及顺序应与配置一致')
      const item = oracle.items[0]
      c.equal(detail['时间'], utcToShanghai(item.createdAt), '详情时间应为 UTC+8')
      c.equal(detail['动作'], actionLabel(item.action), '详情动作应为中文标签')
      c.equal(detail['PID'], item.pid || '—', '详情 PID 应与行一致')
      c.equal(detail['MAC'], item.mac || '—', '详情 MAC 应与行一致')
      c.equal(detail['DID'], item.did || '—', '详情 DID 应与行一致')
      c.equal(detail['来源 IP'], item.clientIp || '—', '详情来源 IP 应与行一致')
      c.equal(detail['来源批次'], item.sourceBatch || '—', '普通记录来源批次应为 —')
      c.equal(detail['说明'], item.message || '—', '详情说明应与接口一致')
      c.equal(detail['审计快照'], item.snapshotJson ? JSON.stringify(JSON.parse(item.snapshotJson), null, 2) : '—', '无快照记录的审计快照应显示 —')
      c.equal(await page.locator('[data-testid="logs-copy-snapshot"]').isDisabled(), true, '无快照时复制快照按钮应禁用')
      const focusOnOpen = await activeElementInfo(page)
      c.check(focusOnOpen.inDialog, '打开操作详情后焦点应进入抽屉')
      await c.screenshot(page, 'log-08-audit-detail', { area: 'states' })
      await page.keyboard.press('Escape')
      await waitDrawerClosed(page)
      const afterEsc = await activeElementInfo(page)
      c.check(afterEsc.name === triggerLabel || String(afterEsc.text).includes('详情'), `Esc 关闭后焦点应回触发按钮（trigger=${triggerLabel}），实际：${JSON.stringify(afterEsc)}`)

      // An `updated` row has a snapshot {"distributionActive":true}.
      const updatedRow = rowByText(page, '启动 PID 授权码分发')
      const updatedTrigger = updatedRow.locator('.row-action').first()
      await updatedTrigger.click()
      const drawer2 = await waitForDrawer(page, { title: '操作详情' })
      const detail2 = detailToMap((await readDetailLists(drawer2))[0])
      c.equal(detail2['动作'], '编辑', '启动分发记录的动作应为编辑')
      c.check(detail2['审计快照'].includes('\n'), '有快照时审计快照应为格式化 JSON')
      c.equal(JSON.stringify(JSON.parse(detail2['审计快照'])), JSON.stringify({ distributionActive: true }), '审计快照 JSON 应为 {"distributionActive": true}')
      c.equal(await page.locator('[data-testid="logs-copy-snapshot"]').isDisabled(), false, '有快照时复制快照按钮应可用')
      await drawer2.getByRole('button', { name: '关闭', exact: true }).click()
      await waitDrawerClosed(page)
      c.note('普通审计详情 9 字段与接口一致；无快照行显示 — 且复制禁用；有快照行显示完整格式化 JSON 且复制可用；Esc 关闭回焦')
      await context.close()
    }, { severity: 'major', area: 'states', planIds: ['LOG-08'] })
  }, { area: 'desktop' })
}
