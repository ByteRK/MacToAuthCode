// ALLOC — 分配记录：默认列表、筛选、搜索、排序、分页、选择/导出、详情抽屉、自动刷新、移动卡片。
import { copyFileSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { QA_TMP_DIR } from '../../lib/config.mjs'
import { checkHorizontalOverflow } from '../../lib/browser.mjs'
import { activeElementInfo } from '../../lib/a11y.mjs'
import {
  apiGet, awaitListResponse, clearToasts, clickAndDownload, clearFilter, detailToMap, gotoPage, nextPage, prevPage,
  qs, readCards, readDetailLists, readDownloadedWorkbook, readPagination, readRecordTable,
  readSelectionBar, resetFilters, searchRecords, selectFilter, setPageSize, sleep,
  toggleRowCheckbox, toggleSelectAll, waitForDrawer, waitForEmptyState, waitForHeading, waitForToast, waitDrawerClosed,
  waitTableSettled, SEL,
} from '../../lib/ui.mjs'
import { openPage } from './common.mjs'

const LIST_PATH = '/api/admin/records/allocations'
const EXPECTED_EXPORT_HEADERS = ['PID', '产品备注', 'DID', 'License', '绑定 MAC', '来源批次', '分配时间', '创建时间', '更新时间', '完整载荷']

/** Convert stored UTC "YYYY-MM-DD HH:MM:SS" to the app's display zone (Asia/Shanghai, UTC+8). */
export function utcToShanghai(utc) {
  if (!utc) return '—'
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/.exec(String(utc).trim())
  if (!m) return String(utc)
  const ms = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) + 8 * 3600 * 1000
  return new Date(ms).toISOString().replace('T', ' ').slice(0, 19)
}

async function openAlloc(profile, { viewport = 'desktop', path = '/allocations', waitRows = true } = {}) {
  const o = await openPage(profile, { path, viewport })
  await waitForHeading(o.page, '分配记录')
  if (waitRows) {
    if (viewport === 'mobile') await o.page.locator(SEL.recordCard).first().waitFor({ state: 'visible', timeout: 10000 })
    else await o.page.locator('.el-table__body tbody tr').first().waitFor({ state: 'visible', timeout: 10000 })
  }
  await waitTableSettled(o.page)
  await o.page.waitForTimeout(200)
  return o
}

async function rowsOf(page) {
  const table = await readRecordTable(page)
  return table.rows
}

async function clickSort(page, label) {
  const waiter = awaitListResponse(page, 'allocations')
  await page.locator('.el-table__header thead th').filter({ hasText: label }).first().click()
  await waiter
  await waitTableSettled(page)
  await page.waitForTimeout(260)
}

function countListRequests(requests) {
  return requests.filter((r) => {
    if (r.method !== 'GET') return false
    try { return new URL(r.url).pathname === LIST_PATH } catch { return false }
  }).length
}

function sortedJson(value) {
  if (Array.isArray(value)) return JSON.stringify(value)
  if (value && typeof value === 'object') return JSON.stringify(Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))))
  return JSON.stringify(value)
}

export async function registerAllocations(run, profile) {
  const { baseUrl } = profile
  await run.suite('ALLOC', '分配记录：列表、筛选、搜索、排序、分页、选择导出、详情与移动卡片', async (s) => {
    await s.case('ALLOC-01', '默认列表：91 条、首屏 20 行、assigned_at DESC,id DESC、序号 1–20、备注与 UTC+8 时间、排序/同步提示', async (c) => {
      const { context, page, diag } = await openAlloc(profile)
      c.bindPage(page)
      const oracle = await apiGet(context, baseUrl, `${LIST_PATH}${qs({ page: 1, pageSize: 20 })}`)
      c.equal(oracle.total, 91, '分配记录总数应为 91')
      const table = await readRecordTable(page)
      const rows = table.rows
      c.equal(rows.length, 20, '首屏应显示 20 行')
      for (const label of ['序号', 'PID', 'DID', 'MAC', 'License', '批次', '分配时间', '操作']) {
        c.check(table.headers.some((h) => h.includes(label)), `表头应包含「${label}」：${JSON.stringify(table.headers)}`)
      }
      // Non-empty header order and row sequence.
      const seq = rows.map((r) => String(r['序号'] ?? '').trim())
      c.equal(JSON.stringify(seq), JSON.stringify(Array.from({ length: 20 }, (_, i) => String(i + 1))), '序号应连续为 1–20')
      c.equal(JSON.stringify(rows.map((r) => r.DID)), JSON.stringify(oracle.items.map((i) => i.did)), '行顺序应与接口 assignedAt DESC, id DESC 一致')
      c.equal(JSON.stringify(rows.map((r) => r['分配时间'])), JSON.stringify(oracle.items.map((i) => utcToShanghai(i.assignedAt))), '分配时间应按 Asia/Shanghai 展示')
      // First row specifics (newest record).
      c.includes(rows[0].PID, '123456', '首行 PID 应为 123456')
      c.equal(rows[0].DID, 'sng6JbbPxR2k', '首行 DID 应为 sng6JbbPxR2k')
      c.equal(rows[0].MAC, 'AA:BB:CC:DD:EE:FF', '首行 MAC 应为 AA:BB:CC:DD:EE:FF')
      c.equal(rows[0]['批次'], '20261015_1225', '首行批次应为 20261015_1225')
      c.equal(rows[0]['分配时间'], '2026-10-16 15:14:45', 'UTC 2026-10-16 07:14:45 应展示为 15:14:45')
      const fullLicense = Array.from(oracle.items[0].license)
      c.equal(rows[0].License, `${fullLicense.slice(0, 22).join('')}…`, 'License 列应截断为 22 字符 + 省略号')
      c.includes(rows[0]['操作'], '详情', '行操作应为「详情」')
      // Second row carries the PID remark.
      c.includes(rows[1].PID, 'KObDa6GJ_test', '第二行 PID 应为 KObDa6GJ_test')
      c.includes(rows[1].PID, '咖啡机EH2 测试环境', '第二行 PID 应附带产品备注「咖啡机EH2 测试环境」')
      c.equal(rows[1].DID, 'snyHPH3Vc2V1', '第二行 DID 应为 snyHPH3Vc2V1')
      c.equal(rows[1]['分配时间'], '2026-08-26 09:26:05', '第二行 UTC 01:26:05 应展示为 09:26:05')
      // License full value is still exposed via title on the truncated cell.
      const firstLicenseSpan = page.locator('.el-table__body tbody tr').first().locator('.cell-license').first()
      if (await firstLicenseSpan.count()) c.equal(await firstLicenseSpan.getAttribute('title'), oracle.items[0].license, 'License 单元格 title 应保留完整值')
      // Pagination + sort + sync markers.
      const pg = await readPagination(page)
      c.check(pg, '应显示分页条')
      c.equal(pg.total, 91, '分页元信息应为「共 91 条」')
      c.equal(pg.activePage, 1, '当前页应为 1')
      const sortNote = (await page.locator('[data-testid="alloc-sort-note"]').innerText()).replace(/\s+/g, ' ').trim()
      c.includes(sortNote, '分配时间', '排序提示应显示当前字段「分配时间」')
      c.includes(sortNote, '降序', '默认排序提示应为降序')
      const sync = (await page.locator('[data-testid="alloc-last-sync"]').innerText()).replace(/\s+/g, ' ').trim()
      c.includes(sync, '已同步', '应显示「已同步 HH:mm:ss」')
      c.check(diag.pageErrors.length === 0, `页面不应抛错：${diag.pageErrors.join(' | ')}`)
      c.evidence('firstTwoRows', rows.slice(0, 2))
      c.evidence('oracleTotal', oracle.total)
      c.note('91 条 / 首屏 20 行；顺序、备注、UTC+8 时间、截断 License 与 title、分页/排序/同步提示均与接口与库一致')
      await c.screenshot(page, 'alloc-01-list', { area: 'desktop' })
      await context.close()
    }, { severity: 'critical', area: 'desktop', planIds: ['ALLOC-01'] })

    await s.case('ALLOC-02', '搜索：DID / MAC / 批次关键词命中，结果与总数等于接口 oracle，URL 同步 search', async (c) => {
      const { context, page } = await openAlloc(profile)
      c.bindPage(page)
      // Legacy data nuance (Lead-confirmed): DID `sng6JbbPxR2k` is shared by TWO assigned records under different PIDs
      // (id 98 PID=WoUbgLQe_test, id 2280 PID=123456); UNIQUE is only (pid, did). So DID search legitimately hits 2 rows.
      // `snyHPH3Vc2V1` is unique; expectations are cross-checked against the API oracle anyway.
      const cases = [
        { term: 'sng6JbbPxR2k', expectTotal: 2, expectPids: ['123456', 'WoUbgLQe_test'] },
        { term: 'snyHPH3Vc2V1', expectTotal: 1, expectPids: ['KObDa6GJ_test'] },
        { term: 'AA:BB:CC:DD:EE:FF', expectTotal: 1, expectPids: ['123456'] },
        { term: 'Z20_Max_20260805', expectTotal: 41 },
      ]
      for (const item of cases) {
        const oracle = await apiGet(context, baseUrl, `${LIST_PATH}${qs({ page: 1, pageSize: 20, search: item.term })}`)
        c.equal(oracle.total, item.expectTotal, `oracle：搜索「${item.term}」应命中 ${item.expectTotal} 条`)
        await searchRecords(page, item.term, { kind: 'allocations' })
        const rows = await rowsOf(page)
        c.equal(rows.length, Math.min(20, oracle.total), `搜索「${item.term}」首屏行数应正确`)
        c.equal(JSON.stringify(rows.map((r) => r.DID)), JSON.stringify(oracle.items.map((i) => i.did)), `搜索「${item.term}」结果应与接口一致`)
        if (item.expectPids) {
          const pids = [...new Set(rows.map((r) => String(r.PID).split(' ')[0]))].sort()
          c.equal(JSON.stringify(pids), JSON.stringify([...item.expectPids].sort()), `搜索「${item.term}」命中的 PID 集合应为 ${JSON.stringify(item.expectPids)}`)
        }
        const pg = await readPagination(page)
        c.equal(pg?.total, oracle.total, `搜索「${item.term}」分页总数应同步`)
        c.equal(new URL(page.url()).searchParams.get('search'), item.term, `搜索「${item.term}」应同步到 URL`)
        c.equal(await page.locator(`${SEL.filters} input`).first().inputValue(), item.term, '搜索框应保留输入值')
      }
      // The batch result page: every row belongs to the searched batch.
      const batchRows = await rowsOf(page)
      c.check(batchRows.every((r) => r['批次'] === 'Z20_Max_20260805'), '按批次搜索时每行批次列均应匹配')
      c.note('搜索 DID sng6JbbPxR2k=2（旧库同 DID 分属 123456 与 WoUbgLQe_test 两个 PID）、唯一 DID snyHPH3Vc2V1=1、MAC=1、批次=41；行序、总数、PID 集合、URL、输入值均与 oracle 一致')
      await c.screenshot(page, 'alloc-02-search', { area: 'desktop' })
      await context.close()
    }, { severity: 'critical', area: 'desktop', planIds: ['ALLOC-02'] })

    await s.case('ALLOC-03', '无结果空态（文案 + 清除筛选）→ 一键恢复默认列表', async (c) => {
      const { context, page } = await openAlloc(profile)
      c.bindPage(page)
      await searchRecords(page, 'QA-NO-SUCH-DID-9999', { kind: 'allocations' })
      const emptyText = await waitForEmptyState(page, '暂无分配记录')
      c.includes(emptyText, '暂无分配记录', '空态标题应为「暂无分配记录」')
      c.includes(emptyText, '调整筛选条件后再试', '有筛选条件时空态应给出调整提示')
      c.equal(await page.locator('.el-table__body tbody tr').count(), 0, '空态不应显示数据行')
      c.equal(await page.locator('.pagination-bar').count(), 0, '空态不应显示分页条')
      c.equal(new URL(page.url()).searchParams.get('search'), 'QA-NO-SUCH-DID-9999', '空态搜索词应保留在 URL')
      await c.screenshot(page, 'alloc-03-empty', { area: 'states' })
      // Clicking the empty-state action clears all filters and reloads the list.
      const waiter = awaitListResponse(page, 'allocations')
      await page.locator('.state-panel').getByRole('button', { name: '清除筛选' }).click()
      await waiter
      await waitTableSettled(page)
      c.equal((await rowsOf(page)).length, 20, '清除筛选后应恢复首屏 20 行')
      c.equal((await readPagination(page))?.total, 91, '清除筛选后总数应恢复 91')
      c.equal(await page.locator(`${SEL.filters} input`).first().inputValue(), '', '清除筛选后搜索框应为空')
      c.equal(new URL(page.url()).searchParams.get('search'), null, '清除筛选后 URL 不应再带 search')
      c.note('无结果 → 空态标题/提示/清除筛选；点击后恢复 91 条与默认 URL')
      await context.close()
    }, { severity: 'major', area: 'states', planIds: ['ALLOC-03'] })

    await s.case('ALLOC-04', 'PID 筛选：U7H9Vi6d → 8 行，URL 同步，清除后恢复', async (c) => {
      const { context, page } = await openAlloc(profile)
      c.bindPage(page)
      const oracle = await apiGet(context, baseUrl, `${LIST_PATH}${qs({ page: 1, pageSize: 20, pid: 'U7H9Vi6d' })}`)
      c.equal(oracle.total, 8, 'oracle：PID U7H9Vi6d 应有 8 条分配记录')
      await selectFilter(page, 'PID', 'U7H9Vi6d', { kind: 'allocations' })
      let rows = await rowsOf(page)
      c.equal(rows.length, 8, '按 PID 筛选后应显示 8 行')
      c.check(rows.every((r) => String(r.PID).startsWith('U7H9Vi6d')), '每行 PID 均应为 U7H9Vi6d')
      c.equal(JSON.stringify(rows.map((r) => r.DID)), JSON.stringify(oracle.items.map((i) => i.did)), 'PID 筛选结果应与接口一致')
      c.equal((await readPagination(page))?.total, 8, '分页总数应同步为 8')
      c.equal(new URL(page.url()).searchParams.get('pid'), 'U7H9Vi6d', 'URL 应同步 pid')
      c.equal(new URL(page.url()).searchParams.get('page'), '1', '筛选变化应回到第 1 页')
      // Clear the single filter with the clear affordance when available, else reset.
      let cleared = false
      try { cleared = await clearFilter(page, 'PID', { kind: 'allocations' }) } catch { cleared = false }
      if (!cleared) {
        c.warn('PID 选择框未通过悬停清除图标清空，改用「重置」恢复（clearable 悬浮清除图标的可发现性待评估）。')
        await resetFilters(page, { kind: 'allocations' })
      }
      c.equal((await rowsOf(page)).length, 20, '清除 PID 后应恢复 20 行')
      c.equal((await readPagination(page))?.total, 91, '清除 PID 后总数应恢复 91')
      c.equal(new URL(page.url()).searchParams.get('pid'), null, '清除后 URL 不应再带 pid')
      c.evidence('clearedViaClearIcon', cleared)
      c.note('PID 筛选 8 行、URL pid、分页 8；通过清除图标恢复 91 条')
      await context.close()
    }, { severity: 'major', area: 'desktop', planIds: ['ALLOC-04'] })

    await s.case('ALLOC-05', '批次筛选 41 条 + 与 PID 组合取交集 + 重置；URL 保留两条件', async (c) => {
      const { context, page } = await openAlloc(profile)
      c.bindPage(page)
      const facets = await apiGet(context, baseUrl, `${LIST_PATH}/facets`)
      const batchFacet = facets.batches.find((b) => b.sourceBatch === 'Z20_Max_20260805')
      c.check(batchFacet, 'facets 应包含批次 Z20_Max_20260805')
      c.equal(batchFacet.count, 41, 'oracle：Z20_Max_20260805 应有 41 条分配记录')
      await selectFilter(page, '批次', `Z20_Max_20260805（${batchFacet.count}）`, { kind: 'allocations' })
      let rows = await rowsOf(page)
      c.equal((await readPagination(page))?.total, 41, '批次筛选后总数应为 41')
      c.equal(rows.length, 20, '首屏应为 20 行')
      c.check(rows.every((r) => r['批次'] === 'Z20_Max_20260805'), '每行批次均应为 Z20_Max_20260805')
      c.equal(new URL(page.url()).searchParams.get('sourceBatch'), 'Z20_Max_20260805', 'URL 应同步 sourceBatch')
      c.equal(new URL(page.url()).searchParams.get('pid'), null, '未选 PID 时 URL 不应带 pid')

      // Combine with a PID filter: intersection from the API oracle.
      const expectedCombo = await apiGet(context, baseUrl, `${LIST_PATH}${qs({ page: 1, pageSize: 20, pid: '7JfPlujp', sourceBatch: 'Z20_Max_20260805' })}`)
      await selectFilter(page, 'PID', '7JfPlujp', { kind: 'allocations' })
      rows = await rowsOf(page)
      c.equal((await readPagination(page))?.total, expectedCombo.total, 'PID + 批次组合总数应等于接口交集')
      c.equal(JSON.stringify(rows.map((r) => r.DID)), JSON.stringify(expectedCombo.items.map((i) => i.did)), '组合筛选结果应与接口一致')
      c.check(rows.every((r) => String(r.PID).startsWith('7JfPlujp') && r['批次'] === 'Z20_Max_20260805'), '组合筛选每行应同时满足 PID 与批次')
      const url = new URL(page.url())
      c.equal(url.searchParams.get('pid'), '7JfPlujp', 'URL 应同时保留 pid')
      c.equal(url.searchParams.get('sourceBatch'), 'Z20_Max_20260805', 'URL 应同时保留 sourceBatch')
      await c.screenshot(page, 'alloc-05-combined-filter', { area: 'desktop' })

      await resetFilters(page, { kind: 'allocations' })
      c.equal((await readPagination(page))?.total, 91, '重置后总数应恢复 91')
      rows = await rowsOf(page)
      c.equal(rows.length, 20, '重置后首屏应为 20 行')
      c.equal(rows[0].DID, 'sng6JbbPxR2k', '重置后首行应回到默认最新记录')
      const url2 = new URL(page.url())
      c.equal(url2.searchParams.get('pid'), null, '重置后 URL 不应带 pid')
      c.equal(url2.searchParams.get('sourceBatch'), null, '重置后 URL 不应带 sourceBatch')
      c.equal(url2.searchParams.get('page'), '1', '重置后 URL page=1')
      c.evidence('comboTotal', expectedCombo.total)
      c.note(`批次 41 条；+ PID 组合交集 ${expectedCombo.total} 条；重置恢复 91 条与默认 URL`)
      await context.close()
    }, { severity: 'major', area: 'desktop', planIds: ['ALLOC-05'] })

    await s.case('ALLOC-06', '服务端排序：分配时间 升/降、PID 升/降、第三次回默认；排序重置第 1 页并写入 URL', async (c) => {
      const { context, page } = await openAlloc(profile)
      c.bindPage(page)
      const sortNote = async () => (await page.locator('[data-testid="alloc-sort-note"]').innerText()).replace(/\s+/g, ' ').trim()
      const expectRows = async (params, label) => {
        const oracle = await apiGet(context, baseUrl, `${LIST_PATH}${qs({ page: 1, pageSize: 20, ...params })}`)
        const rows = await rowsOf(page)
        c.equal(JSON.stringify(rows.map((r) => r.DID)), JSON.stringify(oracle.items.map((i) => i.did)), `${label} 行序应与接口一致`)
        return { oracle, rows }
      }

      // Move to page 2 first: sorting must reset to page 1.
      await nextPage(page, { kind: 'allocations' })
      c.equal((await readPagination(page))?.activePage, 2, '先翻到第 2 页')

      await clickSort(page, '分配时间')
      let note = await sortNote()
      c.includes(note, '分配时间', '排序提示字段应为分配时间')
      c.includes(note, '升序', '默认降序首次点击应切为升序')
      c.equal((await readPagination(page))?.activePage, 1, '排序应重置到第 1 页')
      let url = new URL(page.url())
      c.equal(url.searchParams.get('sortBy'), 'assignedAt', '升序时 URL 应带 sortBy=assignedAt')
      c.equal(url.searchParams.get('sortDir'), 'asc', 'URL 应带 sortDir=asc')
      c.equal(url.searchParams.get('page'), '1', 'URL page 应为 1')
      const asc = await expectRows({ sortBy: 'assignedAt', sortDir: 'asc' }, '分配时间升序')
      c.equal(asc.rows[0].DID, asc.oracle.items[0].did, '升序首行应为最早分配记录（与 oracle 一致）')
      c.check(asc.rows[0]['分配时间'] < asc.rows[19]['分配时间'], '升序时首行时间应早于末行')

      await clickSort(page, '分配时间')
      note = await sortNote()
      c.includes(note, '降序', '再次点击应切回降序')
      url = new URL(page.url())
      c.equal(url.searchParams.get('sortBy'), null, '恢复默认排序后 URL 应省略 sortBy')
      c.equal(url.searchParams.get('sortDir'), null, '恢复默认排序后 URL 应省略 sortDir')
      const desc = await expectRows({}, '分配时间降序（默认）')
      c.equal(desc.rows[0].DID, 'sng6JbbPxR2k', '降序首行应回到最新记录')

      await clickSort(page, 'PID')
      note = await sortNote()
      c.includes(note, 'PID', '排序提示字段应为 PID')
      c.includes(note, '升序', 'PID 首次点击应为升序')
      url = new URL(page.url())
      c.equal(url.searchParams.get('sortBy'), 'pid', 'URL 应带 sortBy=pid')
      c.equal(url.searchParams.get('sortDir'), 'asc', 'URL 应带 sortDir=asc')
      const pidAsc = await expectRows({ sortBy: 'pid', sortDir: 'asc' }, 'PID 升序')
      c.equal(pidAsc.rows[0]['批次'], pidAsc.oracle.items[0].sourceBatch ?? '—', 'PID 升序首行应与 oracle 一致')

      await clickSort(page, 'PID')
      note = await sortNote()
      c.includes(note, '降序', 'PID 第二次点击应为降序')
      const pidDesc = await expectRows({ sortBy: 'pid', sortDir: 'desc' }, 'PID 降序')
      c.equal(pidDesc.rows[0].DID, pidDesc.oracle.items[0].did, 'PID 降序首行应与 oracle 一致')

      await clickSort(page, 'PID')
      note = await sortNote()
      c.includes(note, '分配时间', '第三次点击应取消排序并回默认字段')
      c.includes(note, '降序', '取消排序后应回默认降序')
      const back = await expectRows({}, '回默认排序')
      c.equal(back.rows[0].DID, 'sng6JbbPxR2k', '回默认后首行应为最新记录')
      c.note('分配时间升↔降、PID 升↔降、第三次回默认；排序均从第 2 页重置到第 1 页并与接口行序一致')
      await c.screenshot(page, 'alloc-06-sorted', { area: 'desktop' })
      await context.close()
    }, { severity: 'critical', area: 'desktop', planIds: ['ALLOC-06'] })

    await s.case('ALLOC-07', '分页：下一页/页码/上一页/末页边界、每页 50/20、序号跨页连续、筛选下翻页保持条件', async (c) => {
      const { context, page } = await openAlloc(profile)
      c.bindPage(page)
      const expectPage = async (params, label) => {
        const oracle = await apiGet(context, baseUrl, `${LIST_PATH}${qs({ page: 1, pageSize: 20, ...params })}`)
        return { oracle, label }
      }
      const seqOf = (rows) => rows.map((r) => String(r['序号']).trim())

      await nextPage(page, { kind: 'allocations' })
      let pg = await readPagination(page)
      c.equal(pg.activePage, 2, '点击下一页应到第 2 页')
      let rows = await rowsOf(page)
      let oracle = await expectPage({ page: 2, pageSize: 20 }, 'page2')
      c.equal(JSON.stringify(rows.map((r) => r.DID)), JSON.stringify(oracle.oracle.items.map((i) => i.did)), '第 2 页行序应与接口一致')
      c.equal(JSON.stringify(seqOf(rows)), JSON.stringify(Array.from({ length: 20 }, (_, i) => String(21 + i))), '第 2 页序号应为 21–40')
      c.equal(pg.prevDisabled, false, '第 2 页上一页按钮应可用')
      c.equal(pg.nextDisabled, false, '第 2 页下一页按钮应可用')

      await gotoPage(page, 5, { kind: 'allocations' })
      pg = await readPagination(page)
      c.equal(pg.activePage, 5, '点击页码 5 应到第 5 页')
      rows = await rowsOf(page)
      oracle = await expectPage({ page: 5, pageSize: 20 }, 'page5')
      c.equal(rows.length, 11, '第 5 页应只有 11 行（91 - 80）')
      c.equal(JSON.stringify(rows.map((r) => r.DID)), JSON.stringify(oracle.oracle.items.map((i) => i.did)), '第 5 页行序应与接口一致')
      c.equal(JSON.stringify(seqOf(rows)), JSON.stringify(Array.from({ length: 11 }, (_, i) => String(81 + i))), '第 5 页序号应为 81–91')
      c.equal(pg.nextDisabled, true, '末页下一页按钮应禁用')
      c.equal(pg.prevDisabled, false, '末页上一页按钮应可用')

      await prevPage(page, { kind: 'allocations' })
      pg = await readPagination(page)
      c.equal(pg.activePage, 4, '上一页应回到第 4 页')
      rows = await rowsOf(page)
      c.equal(JSON.stringify(seqOf(rows)), JSON.stringify(Array.from({ length: 20 }, (_, i) => String(61 + i))), '第 4 页序号应为 61–80')

      await setPageSize(page, 50, { kind: 'allocations' })
      pg = await readPagination(page)
      c.equal(pg.activePage, 1, '切换每页 50 应回到第 1 页')
      rows = await rowsOf(page)
      oracle = await expectPage({ page: 1, pageSize: 50 }, 'size50')
      c.equal(rows.length, 50, '每页 50 时首屏应为 50 行')
      c.equal(JSON.stringify(rows.map((r) => r.DID)), JSON.stringify(oracle.oracle.items.map((i) => i.did)), '每页 50 行序应与接口一致')
      c.equal(JSON.stringify(seqOf(rows)), JSON.stringify(Array.from({ length: 50 }, (_, i) => String(1 + i))), '每页 50 序号应为 1–50')
      c.equal(new URL(page.url()).searchParams.get('pageSize'), '50', 'URL 应同步 pageSize=50')
      c.equal(new URL(page.url()).searchParams.get('page'), '1', '切换每页数量后 URL page=1')

      await nextPage(page, { kind: 'allocations' })
      rows = await rowsOf(page)
      c.equal(rows.length, 41, '每页 50 的第 2 页应有 41 行')
      c.equal(JSON.stringify(seqOf(rows)), JSON.stringify(Array.from({ length: 41 }, (_, i) => String(51 + i))), '每页 50 第 2 页序号应为 51–91')
      c.equal((await readPagination(page)).nextDisabled, true, '每页 50 第 2 页下一页应禁用')

      await setPageSize(page, 20, { kind: 'allocations' })
      c.equal((await readPagination(page)).activePage, 1, '切回每页 20 应回到第 1 页')
      c.equal((await rowsOf(page)).length, 20, '切回每页 20 后应为 20 行')
      c.equal(new URL(page.url()).searchParams.get('pageSize'), '20', 'URL pageSize 恢复 20')

      // Combined pagination + search keeps the search condition and resets to page 1 on new search.
      await searchRecords(page, 'Z20_Max_20260805', { kind: 'allocations' })
      c.equal((await readPagination(page)).activePage, 1, '新搜索应回第 1 页')
      await nextPage(page, { kind: 'allocations' })
      pg = await readPagination(page)
      c.equal(pg.activePage, 2, '带搜索条件翻页应到第 2 页')
      c.equal(pg.total, 41, '带搜索条件分页总数应为 41')
      rows = await rowsOf(page)
      c.equal(rows.length, 20, '带搜索条件第 2 页应有 20 行')
      c.check(rows.every((r) => r['批次'] === 'Z20_Max_20260805'), '翻页后搜索结果仍应满足批次条件')
      const u = new URL(page.url())
      c.equal(u.searchParams.get('search'), 'Z20_Max_20260805', '翻页后 URL 应保留 search')
      c.equal(u.searchParams.get('page'), '2', '翻页后 URL page=2')
      await resetFilters(page, { kind: 'allocations' })
      c.equal((await readPagination(page))?.total, 91, '重置后恢复总数 91')
      c.note('第 2/5/4 页、每页 50（2 页 41 行）、序号连续、边界禁用；搜索 + 翻页保留条件')
      await c.screenshot(page, 'alloc-07-pagination', { area: 'desktop' })
      await context.close()
    }, { severity: 'critical', area: 'desktop', planIds: ['ALLOC-07'] })

    await s.case('ALLOC-08', '选择 2 行 → 导出所选 XLSX 内容/文件名/Toast；全选本页/清除/翻页后选择清空', async (c) => {
      const { context, page, diag } = await openAlloc(profile)
      c.bindPage(page)
      c.equal(await readSelectionBar(page), null, '初始未选择时不应显示 selection-bar')
      c.equal(await page.locator('[data-testid="alloc-export-selected"]').count(), 0, '未选择时不应出现「导出所选」')
      const oracle = await apiGet(context, baseUrl, `${LIST_PATH}${qs({ page: 1, pageSize: 20 })}`)
      const rows = await rowsOf(page)

      await toggleRowCheckbox(page, 0)
      await toggleRowCheckbox(page, 1)
      const bar = page.locator(SEL.selectionBar).first()
      await bar.waitFor({ state: 'visible', timeout: 4000 })
      const barText = (await bar.innerText()).replace(/\s+/g, ' ').trim()
      c.includes(barText, '已选 2 条', 'selection-bar 应显示「已选 2 条」')
      c.check(await bar.getByRole('button', { name: '导出所选' }).isVisible(), 'selection-bar 应含「导出所选」')
      c.check(await bar.getByRole('button', { name: '清除选择' }).isVisible(), 'selection-bar 应含「清除选择」')
      await c.screenshot(page, 'alloc-08-selected', { area: 'states' })

      const downloadDir = resolve(QA_TMP_DIR, profile.runId, 'downloads')
      mkdirSync(downloadDir, { recursive: true })
      const dl = await clickAndDownload(page, async () => {
        await page.locator('[data-testid="alloc-export-selected"]').click()
      })
      c.check(!dl.error, `点击导出所选应触发下载：${dl.error || ''}`)
      c.check(!dl.failure, `下载不应失败：${dl.failure || ''}`)
      c.check(/^allocations-\d{8}_\d{4}\.xlsx$/.test(dl.filename || ''), `下载文件名应为 allocations-yyyyMMdd_HHmm.xlsx，实际 ${dl.filename}`)
      const saved = resolve(downloadDir, 'alloc-selected.xlsx')
      copyFileSync(dl.path, saved)
      const book = readDownloadedWorkbook(saved)
      c.equal(JSON.stringify(book.headers), JSON.stringify(EXPECTED_EXPORT_HEADERS), '导出列头应与配置一致（10 列）')
      c.equal(book.rows.length, 2, '导出所选 2 行应只有 2 条数据')
      const byDid = new Map(book.rows.map((r) => [r.DID, r]))
      for (const index of [0, 1]) {
        const apiRow = oracle.items[index]
        const uiRow = rows[index]
        const exp = byDid.get(apiRow.did)
        c.check(exp, `导出文件应包含所选 DID ${apiRow.did}`)
        c.equal(exp.PID, apiRow.pid, '导出 PID 应与记录一致')
        c.equal(exp.License, apiRow.license, '导出 License 应为完整值')
        c.equal(exp['绑定 MAC'], apiRow.assignedMac || '', '导出绑定 MAC 应与记录一致')
        c.equal(exp['来源批次'], apiRow.sourceBatch || '', '导出来源批次应与记录一致')
        c.equal(exp['分配时间'], utcToShanghai(apiRow.assignedAt), '导出分配时间应按显示时区格式化')
        c.equal(exp['产品备注'], apiRow.pidRemark || '', '导出产品备注应与记录一致')
        c.equal(sortedJson(JSON.parse(exp['完整载荷'])), sortedJson(apiRow.payload), '导出完整载荷 JSON 应与记录 payload 一致')
        c.equal(uiRow.DID, apiRow.did, '所选索引对应的 UI 行应与 oracle 一致')
      }
      c.equal(byDid.get(oracle.items[1].did)['产品备注'], '咖啡机EH2 测试环境', '第二行导出备注应为咖啡机EH2 测试环境')
      const toast = await waitForToast(page, '已导出 2 条所选记录', { kind: 'success', timeout: 6000 })
      c.includes(toast, '已导出 2 条所选记录', '导出成功 Toast 应提示 2 条')
      await clearToasts(page)
      c.evidence('download', { filename: dl.filename, bytes: statSync(saved).size, headers: book.headers, rows: book.rows.length, savedTo: saved.replace(profile.runId, '<runId>') })

      // Select-all on the page → 20 selected.
      await toggleSelectAll(page)
      const barText2 = (await bar.innerText()).replace(/\s+/g, ' ').trim()
      c.includes(barText2, '已选 20 条', '点击表头全选后应显示「已选 20 条」')
      // Clear selection via bar button.
      await bar.getByRole('button', { name: '清除选择' }).click()
      await bar.waitFor({ state: 'hidden', timeout: 4000 }).catch(() => {})
      c.equal(await readSelectionBar(page), null, '点击清除选择后 selection-bar 应消失')

      // Re-select 2, then change page: Element clears selection on data replacement.
      await toggleRowCheckbox(page, 0)
      await toggleRowCheckbox(page, 1)
      await bar.waitFor({ state: 'visible', timeout: 4000 })
      await nextPage(page, { kind: 'allocations' })
      await page.waitForTimeout(350)
      c.equal(await readSelectionBar(page), null, '翻页后旧选择应清空，不应带着上一页选择导出')
      c.equal((await readPagination(page))?.activePage, 2, '应已到第 2 页')
      c.check(diag.pageErrors.length === 0, `选择/导出不应有页面异常：${diag.pageErrors.join(' | ')}`)
      c.note('选 2 行导出 xlsx（10 列、2 行、文件名/时区/载荷/备注校验）→ 全选 20 → 清除 → 翻页清空选择')
      await context.close()
    }, { severity: 'critical', area: 'states', planIds: ['ALLOC-08'] })

    await s.case('ALLOC-09', '详情抽屉：10 个字段（备注/完整 License/完整载荷 JSON/时间）与接口一致；Esc/按钮/关闭图标均可关、焦点回触发、列表状态保持', async (c) => {
      const { context, page, diag } = await openAlloc(profile)
      c.bindPage(page)
      const trigger = page.locator('.el-table__body tbody tr').filter({ hasText: 'snyHPH3Vc2V1' }).locator('.row-action').first()
      const triggerLabel = await trigger.getAttribute('aria-label')
      await trigger.click()
      const drawer = await waitForDrawer(page, { title: '分配详情' })
      c.equal((await drawer.locator('h2').first().innerText()).trim(), '分配详情', '抽屉标题应为「分配详情」')
      const drawerText = (await drawer.innerText()).replace(/\s+/g, ' ')
      c.includes(drawerText, 'KObDa6GJ_test · snyHPH3Vc2V1', '抽屉描述应为 PID · DID')
      const focusInside = await activeElementInfo(page)
      c.check(focusInside.inDialog, `打开抽屉后焦点应进入抽屉，实际：${JSON.stringify(focusInside)}`)
      c.evidence('focusOnOpen', focusInside)

      const lists = await readDetailLists(drawer)
      c.check(lists.length >= 1, '抽屉内应有 RecordDetail 字段列表')
      const detail = detailToMap(lists[0])
      const expectedLabels = ['PID', '产品备注', 'DID', 'License', '绑定 MAC', '来源批次', '分配时间', '创建时间', '更新时间', '完整载荷']
      c.equal(JSON.stringify(Object.keys(detail)), JSON.stringify(expectedLabels), '详情字段及顺序应与配置一致')
      const oracle = await apiGet(context, baseUrl, `${LIST_PATH}${qs({ page: 1, pageSize: 20, search: 'snyHPH3Vc2V1' })}`)
      const item = oracle.items[0]
      c.check(item, 'oracle 应可按 DID 找到该记录')
      c.includes(detail.PID, item.pid, '详情 PID 应包含记录 PID')
      c.includes(detail.PID, '咖啡机EH2 测试环境', '详情 PID 应显示产品备注')
      c.equal(detail['产品备注'], item.pidRemark || '—', '详情产品备注应与接口一致')
      c.equal(detail.DID, item.did, '详情 DID 应与接口一致')
      c.equal(detail.License, item.license, '详情 License 应为完整未截断值')
      c.equal(detail['绑定 MAC'], item.assignedMac || '—', '详情绑定 MAC 应与接口一致')
      c.equal(detail['来源批次'], item.sourceBatch || '—', '详情来源批次应与接口一致')
      c.equal(detail['分配时间'], utcToShanghai(item.assignedAt), '详情分配时间应为显示时区')
      c.equal(detail['创建时间'], utcToShanghai(item.createdAt), '详情创建时间应为显示时区')
      c.equal(detail['更新时间'], utcToShanghai(item.updatedAt), '详情更新时间应为显示时区')
      c.check(detail['完整载荷'].includes('\n'), '完整载荷应为格式化多行 JSON')
      c.equal(sortedJson(JSON.parse(detail['完整载荷'])), sortedJson(item.payload), '详情完整载荷 JSON 应与接口 payload 一致')
      c.evidence('detailFields', detail)
      await c.screenshot(page, 'alloc-09-detail-drawer', { area: 'states' })

      // Esc closes and returns focus to the row trigger.
      await page.keyboard.press('Escape')
      await waitDrawerClosed(page)
      c.equal((await page.evaluate(() => document.querySelectorAll('.el-drawer.open, .app-drawer.open').length)), 0, 'Esc 后打开的抽屉应关闭（无 .open）')
      c.equal((await page.evaluate(() => [...document.querySelectorAll('.el-drawer, .app-drawer')].filter((el) => { const cs = getComputedStyle(el); const r = el.getBoundingClientRect(); return cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0 }).length)), 0, 'Esc 后不应有可见抽屉（隐藏的旧实例不算）')
      const afterEsc = await activeElementInfo(page)
      c.check(afterEsc.name === triggerLabel || String(afterEsc.text).includes('详情'), `Esc 关闭后焦点应回到触发按钮，实际：${JSON.stringify(afterEsc)}（trigger=${triggerLabel}）`)
      c.equal((await rowsOf(page)).length, 20, '关闭抽屉后列表仍应为 20 行')
      c.equal(new URL(page.url()).search, '?page=1&pageSize=20', '关闭抽屉后查询上下文（URL）应保持不变')

      // Reopen, close via footer button.
      await trigger.click()
      await waitForDrawer(page, { title: '分配详情' })
      await page.locator('[data-testid="alloc-detail-close"]').click()
      await waitDrawerClosed(page)
      // Reopen, close via header close icon (scoped to the open drawer only — hidden leftovers may exist).
      await trigger.click()
      const drawer3 = await waitForDrawer(page, { title: '分配详情' })
      await drawer3.locator('[aria-label="关闭详情"]').first().click()
      await waitDrawerClosed(page)
      c.check(diag.pageErrors.length === 0, `详情抽屉不应有页面异常：${diag.pageErrors.join(' | ')}`)
      c.note('抽屉字段与接口逐项一致（含完整 License、备注、格式化载荷、UTC+8 时间）；Esc/关闭按钮/关闭图标均关闭；Esc 后焦点回触发；列表上下文不变')
      await context.close()
    }, { severity: 'critical', area: 'states', planIds: ['ALLOC-09'] })

    await s.case('ALLOC-10', '导出当前筛选：搜索 MAC 命中 1 条 → 导出 XLSX 与接口/筛选一致并保留页面条件', async (c) => {
      const { context, page } = await openAlloc(profile)
      c.bindPage(page)
      await searchRecords(page, 'AA:BB:CC:DD:EE:FF', { kind: 'allocations' })
      const oracle = await apiGet(context, baseUrl, `${LIST_PATH}${qs({ page: 1, pageSize: 20, search: 'AA:BB:CC:DD:EE:FF' })}`)
      c.equal(oracle.total, 1, 'oracle：搜索 MAC 应命中 1 条')
      c.equal((await rowsOf(page)).length, 1, '页面应显示 1 行')
      const downloadDir = resolve(QA_TMP_DIR, profile.runId, 'downloads')
      mkdirSync(downloadDir, { recursive: true })
      const dl = await clickAndDownload(page, async () => {
        await page.locator('[data-testid="alloc-export-current"]').click()
      })
      c.check(!dl.error, `点击「导出当前」应触发下载：${dl.error || ''}`)
      c.check(/^allocations-\d{8}_\d{4}\.xlsx$/.test(dl.filename || ''), `导出文件名应匹配 allocations-yyyyMMdd_HHmm.xlsx，实际 ${dl.filename}`)
      const saved = resolve(downloadDir, 'alloc-current-filtered.xlsx')
      copyFileSync(dl.path, saved)
      const book = readDownloadedWorkbook(saved)
      c.equal(JSON.stringify(book.headers), JSON.stringify(EXPECTED_EXPORT_HEADERS), '导出列头应完整（10 列）')
      c.equal(book.rows.length, 1, '按筛选导出应只包含 1 条匹配记录')
      c.equal(book.rows[0].DID, 'sng6JbbPxR2k', '导出记录应为 MAC 命中的记录')
      c.equal(book.rows[0]['绑定 MAC'], 'AA:BB:CC:DD:EE:FF', '导出绑定 MAC 应为 AA:BB:CC:DD:EE:FF')
      c.equal(book.rows[0]['分配时间'], '2026-10-16 15:14:45', '导出分配时间应为显示时区')
      c.equal(sortedJson(JSON.parse(book.rows[0]['完整载荷'])), sortedJson(oracle.items[0].payload), '导出载荷应与接口一致')
      const toast = await waitForToast(page, /已导出 allocations-/, { kind: 'success', timeout: 6000 })
      c.check(/已导出 allocations-\d{8}_\d{4}\.xlsx/.test(toast), `成功 Toast 应包含导出文件名，实际：${toast}`)
      await clearToasts(page)
      c.equal(await page.locator(`${SEL.filters} input`).first().inputValue(), 'AA:BB:CC:DD:EE:FF', '导出后搜索框值应保留')
      c.equal(new URL(page.url()).searchParams.get('search'), 'AA:BB:CC:DD:EE:FF', '导出后 URL 搜索条件应保留')
      c.equal((await rowsOf(page)).length, 1, '导出后页面仍显示筛选结果')
      c.note('筛选后导出当前：1 行 xlsx、10 列、时区/载荷正确、文件名与 Toast 正确、筛选条件保留')
      await context.close()
    }, { severity: 'major', area: 'desktop', planIds: ['ALLOC-10'] })

    await s.case('ALLOC-11', '自动刷新：默认开启并周期刷新；关闭后停止请求；重新开启立即刷新；无重叠/无闪烁骨架', async (c) => {
      const { context, page, requests } = await openAlloc(profile)
      c.bindPage(page)
      const sw = page.locator('[data-testid="alloc-auto-refresh"]')
      c.equal(await sw.getAttribute('role'), 'switch', '自动刷新控件应为 role=switch')
      c.equal(await sw.getAttribute('aria-checked'), 'true', '自动刷新默认应开启')
      c.equal((await sw.innerText()).replace(/\s+/g, ' ').trim(), '自动刷新', '开关文案应为「自动刷新」')
      const count = () => countListRequests(requests)
      const waitForCount = async (min, timeout) => {
        const deadline = Date.now() + timeout
        while (Date.now() < deadline) {
          if (count() >= min) return true
          await sleep(200)
        }
        return count() >= min
      }
      const r0 = count()
      c.check(await waitForCount(r0 + 1, 14000), `自动刷新应在约 5–10 秒内发出后台列表请求（当前 ${count()}，初始 ${r0}）`)
      c.check(await page.locator('.record-skeleton').count() === 0, '后台刷新不应回退到初始 skeleton（不闪空表）')
      c.check((await rowsOf(page)).length === 20, '后台刷新后仍应保留 20 行')
      await page.waitForTimeout(300)

      // Turn OFF: wait longer than one interval and ensure no more list requests.
      await sw.click()
      c.equal(await sw.getAttribute('aria-checked'), 'false', '点击后自动刷新应为关闭状态')
      const offAt = count()
      await page.waitForTimeout(6500)
      c.equal(count(), offAt, `关闭自动刷新后不应再发出列表请求（等待 6.5s：${offAt} → ${count()}）`)
      c.check((await rowsOf(page)).length === 20, '关闭自动刷新后数据仍保留')

      // Turn ON again: watch(autoRefresh) triggers an immediate refresh.
      await sw.click()
      c.equal(await sw.getAttribute('aria-checked'), 'true', '再次点击应重新开启自动刷新')
      c.check(await waitForCount(offAt + 1, 4000), '重新开启自动刷新应立即触发一次刷新')
      c.check((await rowsOf(page)).length === 20, '重新开启后仍保留 20 行')
      c.check((await page.locator('.state-panel--error').count()) === 0, '自动刷新期间不应出现错误态')
      c.note(`自动刷新：初始请求 ${r0} → 后台刷新 +1；关闭 6.5s 请求数不变（${offAt}）；重开后立即 +1；全程保留 20 行无 skeleton`)
      await context.close()
    }, { severity: 'major', area: 'desktop', planIds: ['ALLOC-11'] })

    await s.case('ALLOC-12', '移动 390×844：记录渲染为卡片（隐藏 MAC/License/批次）、无水平溢出、卡片详情抽屉、选择栏', async (c) => {
      const { context, page, diag } = await openAlloc(profile, { viewport: 'mobile' })
      c.bindPage(page)
      c.equal((await page.viewportSize()).width, 390, '视口宽度应为 390')
      const cards = page.locator(SEL.recordCard)
      await cards.first().waitFor({ state: 'visible', timeout: 10000 })
      c.equal(await cards.count(), 20, '移动端应渲染 20 张 .record-card')
      c.equal(await page.locator('.el-table').count(), 0, '移动端不应同时渲染桌面表格（≤768px 切换卡片）')
      const data = await readCards(page)
      c.equal(data.length, 20, 'readCards 应读到 20 张卡片')
      c.includes(data[0].primary, '123456', '首张卡片主值应包含 PID 123456（含序号 1）')
      c.equal(data[0].fields['DID'], 'sng6JbbPxR2k', '首张卡片 DID 应为 sng6JbbPxR2k')
      c.equal(data[0].fields['分配时间'], '2026-10-16 15:14:45', '首张卡片分配时间应为 UTC+8 显示')
      c.check(!('MAC' in data[0].fields), '卡片不应显示 MAC（hideOnMobile）')
      c.check(!('License' in data[0].fields), '卡片不应显示 License（hideOnMobile）')
      c.check(!('批次' in data[0].fields), '卡片不应显示批次（hideOnMobile）')
      c.check(data[0].footer.some((t) => t.includes('详情')), `卡片 footer 应包含「详情」按钮：${JSON.stringify(data[0].footer)}`)
      c.includes(data[1].primary, '咖啡机EH2 测试环境', '第二张卡片应显示 PID 备注')
      let overflow = await checkHorizontalOverflow(page)
      c.check(!overflow.overflow, `移动端分配记录不应有页面级水平溢出：${JSON.stringify(overflow)}`)
      c.evidence('mobileOverflow', overflow)
      await c.screenshot(page, 'alloc-12-mobile-cards', { area: 'mobile', fullPage: false })

      // Open detail drawer from the card action.
      await cards.first().locator('.row-action').first().click()
      const drawer = await waitForDrawer(page, { title: '分配详情' })
      const detail = detailToMap((await readDetailLists(drawer))[0])
      c.equal(detail.DID, 'sng6JbbPxR2k', '移动端详情 DID 应为 sng6JbbPxR2k')
      c.equal(detail['分配时间'], '2026-10-16 15:14:45', '移动端详情分配时间应为 UTC+8')
      c.check(detail['绑定 MAC'] === 'AA:BB:CC:DD:EE:FF', '移动端详情应显示完整的绑定 MAC（卡片隐藏但详情可见）')
      await c.screenshot(page, 'alloc-12-mobile-detail', { area: 'states', fullPage: false })
      await page.keyboard.press('Escape')
      await waitDrawerClosed(page)

      // Mobile selection: per-card checkboxes + select bar.
      const firstCheckbox = cards.nth(0).locator('.el-checkbox__inner').first()
      await firstCheckbox.click()
      await cards.nth(1).locator('.el-checkbox__inner').first().click()
      await page.locator(SEL.selectionBar).waitFor({ state: 'visible', timeout: 4000 })
      c.includes((await page.locator(SEL.selectionBar).innerText()).replace(/\s+/g, ' '), '已选 2 条', '移动端选择 2 条后 selection-bar 应显示已选 2 条')
      c.includes((await page.locator('.mobile-select-bar').innerText()).replace(/\s+/g, ' '), '已选 2 项', '移动端卡片选择条应显示已选 2 项')
      await c.screenshot(page, 'alloc-12-mobile-selected', { area: 'mobile', fullPage: false })
      await page.locator('[data-testid="alloc-clear-selection"]').click()
      await page.locator(SEL.selectionBar).waitFor({ state: 'hidden', timeout: 4000 }).catch(() => {})
      c.equal(await readSelectionBar(page), null, '清除选择后 selection-bar 应消失')
      overflow = await checkHorizontalOverflow(page)
      c.check(!overflow.overflow, '选择状态变化后移动端仍无水平溢出')
      c.check(diag.pageErrors.length === 0, `移动端不应有页面异常：${diag.pageErrors.join(' | ')}`)
      c.note('390×844：20 张卡片、隐藏 MAC/License/批次、备注与 UTC+8 时间正确、详情抽屉字段完整、选择栏与清除正常、无水平溢出')
      await context.close()
    }, { severity: 'critical', area: 'mobile', planIds: ['ALLOC-12'] })
  }, { area: 'desktop' })
}
