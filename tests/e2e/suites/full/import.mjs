// IMP — 批量导入（Profile: import-write，真实写入隔离副本）：
// 模板/导出已分配、无重复三步流程+默认 PID、无效文件、重复预览、确认导入、结果、进入批次明细、
// 同批次追加（existingBatch）、分页批次导入、留空批次自动生成、拖拽/移除/替换/取消。
import { copyFileSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { QA_TMP_DIR } from '../../lib/config.mjs'
import {
  apiGet, awaitListResponse, clearToasts, clickAndDownload, detailToMap, qs, readDetailLists,
  readDownloadedWorkbook, readScopedTable, waitDrawerClosed, waitForDrawer, waitForToast, waitTableSettled,
} from '../../lib/ui.mjs'
import { openPage } from './common.mjs'

async function maybeText(locator) {
  return (await locator.count()) ? (await locator.first().innerText().catch(() => '')).trim() : ''
}

const ASSIGNED_EXPORT_HEADERS = ['PID', '产品备注', 'DID', 'License', '绑定 MAC', '来源批次', '分配时间', '创建时间', '更新时间', '完整载荷']

async function openImport(profile) {
  const o = await openPage(profile, { path: '/import' })
  await o.page.getByRole('heading', { level: 1, name: '批量导入' }).waitFor({ state: 'visible', timeout: 10000 })
  await o.page.locator('[data-testid="import-recent-batches"]').waitFor({ state: 'visible', timeout: 8000 })
  await waitTableSettled(o.page)
  await o.page.waitForTimeout(250)
  return o
}

function fileInput(page) {
  return page.locator('[data-testid="import-file-input"]').first()
}

async function upload(page, filePath, { expectName = null } = {}) {
  await fileInput(page).setInputFiles(filePath)
  const name = expectName || filePath.split(/[\\/]/).pop()
  await page.locator('.dropzone.has-file').waitFor({ state: 'attached', timeout: 5000 })
  await page.locator('.dropzone__file-name').waitFor({ state: 'visible', timeout: 5000 })
  const shown = (await page.locator('.dropzone__file-name').innerText()).trim()
  if (shown !== name) throw new Error(`文件名显示不符：期望 ${name}，实际 ${shown}`)
  return shown
}

async function fillFields(page, { defaultPid, batch } = {}) {
  if (defaultPid !== undefined) {
    const input = page.locator('input[aria-label="默认 PID"]').first()
    await input.fill(defaultPid)
  }
  if (batch !== undefined) {
    const input = page.locator('input[aria-label="导入批次"]').first()
    await input.fill(batch)
  }
}

async function clickCheck(page, { expectOk = true, expectResponse = true } = {}) {
  // Some invalid files (.txt) are rejected client-side BEFORE any preview request is sent.
  const waiter = expectResponse ? awaitListResponse(page, 'preview') : null
  await page.locator('[data-testid="import-check"]').click()
  const resp = waiter ? await waiter : null
  await page.waitForTimeout(450)
  await page.waitForFunction(() => {
    return !!document.querySelector('[data-testid="import-preview"]') || !!document.querySelector('.import-error')
  }, null, { timeout: 8000 }).catch(() => {})
  if (expectOk) {
    if (!resp) throw new Error('点击「检查文件」后未观察到 preview 响应')
    if (!resp.ok()) {
      const err = (await page.locator('.import-error').innerText().catch(() => '')).replace(/\s+/g, ' ')
      throw new Error(`检查文件应成功，但 preview 返回 HTTP ${resp.status()}：${err}`)
    }
    await page.locator('[data-testid="import-preview"]').waitFor({ state: 'visible', timeout: 8000 })
  }
  return resp
}

async function readStats(scope) {
  return scope.locator('.stat-grid .stat-tile').evaluateAll((tiles) => Object.fromEntries(tiles.map((tile) => [
    String(tile.querySelector('dt')?.innerText || '').trim(),
    String(tile.querySelector('dd')?.innerText || '').trim(),
  ])))
}

async function readDuplicateRows(page) {
  return page.locator('.duplicate-table tbody tr').evaluateAll((rows) =>
    rows.map((tr) => [...tr.querySelectorAll('td')].map((td) => String(td.innerText || '').replace(/\s+/g, ' ').trim())))
}

async function readPreview(page) {
  const preview = page.locator('[data-testid="import-preview"]')
  await preview.waitFor({ state: 'visible', timeout: 8000 })
  const stats = await readStats(preview)
  const batch = (await preview.locator('.batch-tag').first().innerText()).trim()
  const text = (await preview.innerText()).replace(/\s+/g, ' ')
  return {
    stats,
    batch,
    duplicates: await readDuplicateRows(page),
    existingBanner: await maybeText(preview.locator('.inline-banner--info .inline-banner__body')),
    quiet: await maybeText(preview.locator('.import-preview__quiet')),
    zeroValidBanner: await maybeText(preview.locator('.inline-banner--warning .inline-banner__body')),
    confirmLabel: (await page.locator('[data-testid="import-confirm"]').innerText().catch(() => '')).replace(/\s+/g, ' ').trim(),
    text,
  }
}

async function clickConfirm(page, { expectOk = true } = {}) {
  const waiter = awaitListResponse(page, 'import')
  const btn = page.locator('[data-testid="import-confirm"]')
  await btn.click()
  // Rapid second click must be swallowed by loading/disabled state (no duplicate import).
  await page.waitForTimeout(25)
  await btn.click({ timeout: 300 }).catch(() => {})
  const resp = await waiter
  await page.waitForTimeout(500)
  if (expectOk) {
    if (!resp) throw new Error('点击确认后未观察到 POST /api/admin/imports 响应')
    if (!resp.ok()) {
      const err = (await page.locator('.import-error').innerText().catch(() => '')).replace(/\s+/g, ' ')
      throw new Error(`确认导入应成功，但返回 HTTP ${resp.status()}：${err}`)
    }
    await page.locator('[data-testid="import-result"]').waitFor({ state: 'visible', timeout: 8000 })
    await page.waitForTimeout(300)
  }
  return resp
}

async function readResult(page) {
  const result = page.locator('[data-testid="import-result"]')
  await result.waitFor({ state: 'visible', timeout: 8000 })
  const stats = await readStats(result)
  const badges = (await result.locator('.badge').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim())
  return {
    stats,
    batch: (await result.locator('.batch-tag').first().innerText()).trim(),
    badges,
    text: (await result.innerText()).replace(/\s+/g, ' '),
    note: await maybeText(result.locator('.import-result__note')),
    hasViewBatch: (await page.locator('[data-testid="import-view-batch"]').count()) > 0,
    hasContinue: (await page.locator('[data-testid="import-continue"]').count()) > 0,
  }
}

async function readError(page) {
  const err = page.locator('.import-error').first()
  await err.waitFor({ state: 'visible', timeout: 8000 })
  return {
    text: (await err.innerText()).replace(/\s+/g, ' ').trim(),
    strong: (await err.locator('strong').first().innerText().catch(() => '')).trim(),
    details: (await err.locator('.error-list li').allInnerTexts().catch(() => [])).map((t) => t.trim()),
    role: await err.getAttribute('role'),
  }
}

async function codesTotal(context, baseUrl) {
  const data = await apiGet(context, baseUrl, '/api/admin/codes?page=1&pageSize=1')
  return data.total
}

async function batchBySource(context, baseUrl, sourceBatch) {
  const data = await apiGet(context, baseUrl, `/api/admin/import-batches${qs({ page: 1, pageSize: 20, search: sourceBatch })}`)
  return data.items.filter((b) => b.sourceBatch === sourceBatch)
}

/** Convert a Date to the yyyyMMdd_HHmm batch stamp in Asia/Shanghai (UTC+8). */
function shanghaiStamp(date = new Date()) {
  const p = (n) => String(n).padStart(2, '0')
  const ms = date.getTime() + 8 * 3600 * 1000
  const d = new Date(ms)
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}_${p(d.getUTCHours())}${p(d.getUTCMinutes())}`
}

export async function registerImport(run, profile) {
  const { baseUrl, fixtures } = profile
  const files = fixtures.files
  const batchNames = fixtures.batch
  const qaPid = fixtures.pids.qa
  const downloadDir = resolve(QA_TMP_DIR, profile.runId, 'downloads')
  mkdirSync(downloadDir, { recursive: true })

  await run.suite('IMP', '批量导入：模板/导出、三步确认、重复预览、同批次追加、分页批次、自动批次、拖拽/替换', async (s) => {
    await s.case('IMP-01', '下载模板：auth-codes-template.xlsx 仅含 pid/did/license 三列与示例行', async (c) => {
      const { page } = await openImport(profile)
      c.bindPage(page)
      const dl = await clickAndDownload(page, async () => {
        await page.locator('[data-testid="import-download-template"]').click()
      })
      c.check(!dl.error, `点击下载模板应触发下载：${dl.error || ''}`)
      c.equal(dl.filename, 'auth-codes-template.xlsx', '模板文件名应为 auth-codes-template.xlsx')
      const saved = resolve(downloadDir, 'template.xlsx')
      copyFileSync(dl.path, saved)
      const book = readDownloadedWorkbook(saved)
      c.equal(JSON.stringify(book.headers), JSON.stringify(['pid', 'did', 'license']), '模板列头应恰为 pid,did,license')
      c.check(book.rows.length >= 1, '模板应包含示例行')
      c.equal(book.rows[0].pid, 'P1001', '模板示例 pid 应为 P1001')
      c.equal(book.rows[0].did, 'DID-DEMO-001', '模板示例 did 应为 DID-DEMO-001')
      c.equal(book.rows[0].license, 'LICENSE-DEMO-001', '模板示例 license 应为 LICENSE-DEMO-001')
      const toast = await waitForToast(page, '已开始下载 auth-codes-template.xlsx', { kind: 'success', timeout: 6000 })
      c.includes(toast, 'auth-codes-template.xlsx', '模板下载 Toast 应包含文件名')
      await clearToasts(page)
      c.evidence('template', { filename: dl.filename, headers: book.headers, rows: book.rows.length, savedTo: saved.replace(profile.runId, '<runId>') })
      c.note('模板 xlsx：file=auth-codes-template.xlsx，列头恰为 pid,did,license，示例 P1001/DID-DEMO-001/LICENSE-DEMO-001；成功 Toast 正常')
      await page.context().close()
    }, { severity: 'major', area: 'desktop', planIds: ['IMP-01'] })

    await s.case('IMP-02', '导出已分配：assigned-auth-codes.xlsx 为配置驱动 10 列、91 行、时区/备注/载荷正确', async (c) => {
      const { context, page } = await openImport(profile)
      c.bindPage(page)
      const oracle = await apiGet(context, baseUrl, '/api/admin/records/allocations?page=1&pageSize=20')
      c.equal(oracle.total, 91, 'oracle：仍应有 91 条已分配记录')
      const dl = await clickAndDownload(page, async () => {
        await page.locator('[data-testid="import-export-assigned"]').click()
      })
      c.check(!dl.error, `点击导出已分配应触发下载：${dl.error || ''}`)
      c.equal(dl.filename, 'assigned-auth-codes.xlsx', '导出已分配文件名应为 assigned-auth-codes.xlsx')
      const saved = resolve(downloadDir, 'assigned.xlsx')
      copyFileSync(dl.path, saved)
      const book = readDownloadedWorkbook(saved)
      c.equal(JSON.stringify(book.headers), JSON.stringify(ASSIGNED_EXPORT_HEADERS), '导出已分配列头应为配置的 10 个字段')
      c.equal(book.rows.length, 91, '导出已分配应含全部 91 行')
      const first = book.rows[0]
      c.equal(first.DID, 'sng6JbbPxR2k', '导出首行 DID 应为最新分配记录 sng6JbbPxR2k')
      c.equal(first.PID, '123456', '导出首行 PID 应为 123456')
      c.equal(first['绑定 MAC'], 'AA:BB:CC:DD:EE:FF', '导出首行绑定 MAC 应正确')
      c.equal(first['分配时间'], '2026-10-16 15:14:45', '导出分配时间应按显示时区 UTC+8')
      c.equal(first['完整载荷'].length > 0, true, '导出应包含完整载荷 JSON')
      c.equal(book.rows[1]['产品备注'], '咖啡机EH2 测试环境', '导出第二行产品备注应为咖啡机EH2 测试环境')
      const toast = await waitForToast(page, '已开始下载 assigned-auth-codes.xlsx', { kind: 'success', timeout: 6000 })
      c.includes(toast, 'assigned-auth-codes.xlsx', '导出 Toast 应包含文件名')
      await clearToasts(page)
      c.evidence('assignedExport', { filename: dl.filename, headers: book.headers, rows: book.rows.length, bytes: statSync(saved).size })
      c.note('导出已分配：assigned-auth-codes.xlsx，10 列 / 91 行；首两行 PID/MAC/时区/备注/载荷正确；Toast 正常')
      await context.close()
    }, { severity: 'major', area: 'desktop', planIds: ['IMP-02'] })

    await s.case('IMP-03', '无重复文件三步流程（选文件→检查→确认）+ 默认 PID：预览 2/2/0，确认前不写入，确认后 2 条落入 QA_E2E_DEFAULT_PID', async (c) => {
      const { context, page, diag } = await openImport(profile)
      c.bindPage(page)
      const totalBefore = await codesTotal(context, baseUrl)
      c.equal(await page.locator('[data-testid="import-check"]').isDisabled(), true, '未选文件时「检查文件」应禁用')
      await fillFields(page, { defaultPid: fixtures.pids.defaultPid, batch: 'QA-E2E-默认PID' })
      await upload(page, files.noPid.path)
      c.equal(await page.locator('[data-testid="import-check"]').isEnabled(), true, '选文件后「检查文件」应可用')
      await clickCheck(page)
      const preview = await readPreview(page)
      c.equal(preview.stats['总行数'], '2', '预览总行数应为 2')
      c.equal(preview.stats['可导入'], '2', '预览可导入应为 2')
      c.equal(preview.stats['重复'], '0', '预览重复应为 0')
      c.equal(preview.batch, 'QA-E2E-默认PID', '预览批次应为 QA-E2E-默认PID')
      c.includes(preview.quiet, '没有重复项，确认后将导入全部 2 条', '无重复时应提示确认后导入全部 2 条')
      c.equal(preview.duplicates.length, 0, '无重复时不应有重复明细行')
      c.equal(preview.confirmLabel, '确认导入 2 条', '确认按钮文案应为「确认导入 2 条」')
      c.includes(preview.text, '尚未导入', '预览区应显示「尚未导入」')
      // Must NOT write before explicit confirmation.
      c.equal(await codesTotal(context, baseUrl), totalBefore, '仅预览（未确认）不应写入授权码')
      c.equal((await batchBySource(context, baseUrl, 'QA-E2E-默认PID')).length, 0, '仅预览不应创建批次')
      await c.screenshot(page, 'imp-03-preview', { area: 'states' })

      await clickConfirm(page)
      const result = await readResult(page)
      c.equal(result.batch, 'QA-E2E-默认PID', '结果批次应为 QA-E2E-默认PID')
      c.equal(result.stats['总行数'], '2', '结果总行数 2')
      c.equal(result.stats['已导入'], '2', '结果已导入 2')
      c.equal(result.stats['已跳过'], '0', '结果已跳过 0')
      c.equal(result.stats['失败'], '0', '结果失败 0')
      c.check(/^\d+ ms$|^\d+\.\d s$/.test(result.stats['耗时']), `结果耗时应为可读 ms/s：${result.stats['耗时']}`)
      c.check(!result.badges.some((b) => b.includes('合并')), '首次导入不应显示「合并 N 次」')
      c.check(result.hasViewBatch && result.hasContinue, '结果区应包含「查看批次明细」与「继续导入」')
      const toast = await waitForToast(page, '已导入 2 条授权码', { kind: 'success', timeout: 7000 })
      c.includes(toast, '已导入 2 条授权码', '成功 Toast 应提示已导入 2 条')
      await clearToasts(page)
      await c.screenshot(page, 'imp-03-result', { area: 'desktop' })

      // Verify stored records + default PID + custom payload + batch.
      const codes = await apiGet(context, baseUrl, '/api/admin/codes?page=1&pageSize=20&search=QA-NOPID')
      c.equal(codes.total, 2, '应写入 2 条 QA-NOPID 记录')
      const byDid = new Map(codes.items.map((i) => [i.did, i]))
      for (const suffix of ['001', '002']) {
        const rec = byDid.get(`QA-NOPID-DID-${suffix}`)
        c.check(rec, `应存在 QA-NOPID-DID-${suffix}`)
        c.equal(rec.pid, fixtures.pids.defaultPid, `QA-NOPID-DID-${suffix} 的 PID 应使用页面默认 PID`)
        c.equal(rec.license, `QA-NOPID-LIC-${suffix}`, 'license 应正确')
        c.equal(rec.sourceBatch, 'QA-E2E-默认PID', '来源批次应为 QA-E2E-默认PID')
        c.equal(rec.payload?.model, 'QA-NOPID', '自定义列 model 应进入 payload')
        c.equal(rec.status, 'available', '新导入记录应为可分配')
      }
      const batches = await batchBySource(context, baseUrl, 'QA-E2E-默认PID')
      c.equal(batches.length, 1, '应只创建 1 个批次')
      c.equal(batches[0].runCount, 1, '首次导入 runCount=1')
      c.equal(batches[0].insertedCount, 2, '批次 insertedCount=2')
      c.equal(batches[0].fileName, 'import-no-pid.xlsx', '批次文件名应为 import-no-pid.xlsx')
      c.equal(batches[0].actor, 'admin', '批次操作人应为 admin')
      c.equal(diag.pageErrors.length, 0, `导入不应有页面异常：${diag.pageErrors.join(' | ')}`)
      // Continue → form resets, file cleared, check disabled.
      await page.locator('[data-testid="import-continue"]').click()
      await page.locator('[data-testid="import-result"]').waitFor({ state: 'detached', timeout: 4000 }).catch(() => {})
      c.equal(await page.locator('[data-testid="import-result"]').count(), 0, '继续导入后结果区应消失')
      c.equal(await page.locator('.dropzone.has-file').count(), 0, '继续导入后文件应被清空')
      c.equal(await page.locator('[data-testid="import-check"]').isDisabled(), true, '继续导入后「检查文件」应禁用')
      c.note('默认 PID 生效：预览 2/2/0 → 仅预览不写入 → 确认导入 2 条；2 条记录 PID=默认 PID、payload.model=QA-NOPID；批次 1 次/2 条；继续导入复位')
      await context.close()
    }, { severity: 'critical', area: 'desktop', planIds: ['IMP-03'] })

    await s.case('IMP-04', '无效文件：缺列/空表/行校验失败/损坏（服务端 4xx）与非表格 .txt（客户端预检）均给出可读错误与 error list，不写入任何数据，之后可恢复正常预览', async (c) => {
      const { context, page, requests } = await openImport(profile)
      c.bindPage(page)
      await fillFields(page, { defaultPid: '', batch: 'QA-E2E-坏文件批次' })
      const totalBefore = await codesTotal(context, baseUrl)
      const results = []
      const previewRequestCount = () => requests.filter((r) => r.method === 'POST' && r.url.includes('/api/admin/imports/preview')).length

      const badCases = [
        { key: 'badMissingLicense', expect: (err) => err.strong.includes('缺少必填列') && err.strong.includes('license'), label: '缺少 license 列' },
        { key: 'badEmpty', expect: (err) => err.strong.includes('没有可导入的数据'), label: '空表（仅表头）' },
        { key: 'badRowValues', expect: (err) => err.strong.includes('导入校验失败') && err.details.length === 2 && err.details.some((d) => d.includes('第 2 行') && d.includes('license 不能为空')) && err.details.some((d) => d.includes('第 3 行') && d.includes('PID 不能为空')), label: '行级校验失败（error list）' },
        { key: 'badCorrupt', expect: (err) => err.strong.length > 0, label: '损坏的 .xlsx' },
        // ImportView pre-validates the extension client-side: "仅支持 .xlsx 文件，请重新选择" (no API request, still inline role=alert + error Toast).
        { key: 'badText', clientReject: true, expect: (err) => err.strong.includes('仅支持 .xlsx 文件，请重新选择'), label: '非表格 .txt（客户端仅接受 .xlsx）' },
      ]
      for (const item of badCases) {
        await upload(page, files[item.key].path)
        const reqBefore = previewRequestCount()
        const resp = await clickCheck(page, { expectOk: false, expectResponse: !item.clientReject })
        const reqAfter = previewRequestCount()
        if (item.clientReject) {
          c.equal(reqAfter, reqBefore, `${item.label}：应由客户端预检拒绝，不发 preview 请求`)
        } else {
          c.check(resp && resp.status() >= 400, `${item.label}：preview 应返回 4xx（实际 ${resp ? resp.status() : '无响应'}）`)
          c.equal(reqAfter, reqBefore + 1, `${item.label}：应实际发出 1 次 preview 请求`)
        }
        const err = await readError(page)
        c.equal(err.role, 'alert', `${item.label}：错误区应为 role=alert`)
        c.check(item.expect(err), `${item.label}：错误内容不符：${JSON.stringify(err)}`)
        c.equal(await page.locator('[data-testid="import-preview"]').count(), 0, `${item.label}：失败时不应显示预览区`)
        c.equal(await page.locator('[data-testid="import-result"]').count(), 0, `${item.label}：失败时不应显示结果区`)
        const toast = await waitForToast(page, err.strong, { kind: 'error', timeout: 6000 }).catch(() => '')
        c.includes(toast, err.strong, `${item.label}：应同时出现 error Toast`)
        await clearToasts(page)
        if (item.key === 'badRowValues') await c.screenshot(page, 'imp-04-error-list', { area: 'states' })
        results.push({ label: item.label, status: resp?.status() ?? 'client-rejected', previewRequestDelta: reqAfter - reqBefore, strong: err.strong, details: err.details })
        c.equal(await codesTotal(context, baseUrl), totalBefore, `${item.label}：校验失败不应写入授权码`)
      }
      c.equal((await batchBySource(context, baseUrl, 'QA-E2E-坏文件批次')).length, 0, 'preview 失败不应创建「QA-E2E-坏文件批次」')
      c.evidence('invalidFiles', results)

      // Recovery: a valid file after errors still previews correctly; cancel leaves nothing behind.
      await fillFields(page, { defaultPid: 'QA_E2E_RECOVER_PID', batch: 'QA-E2E-坏文件恢复' })
      await upload(page, files.noPid.path)
      await clickCheck(page)
      const preview = await readPreview(page)
      c.equal(preview.stats['可导入'], '2', '错误后改选有效文件应恢复正常预览（可导入 2）')
      await page.locator('[data-testid="import-cancel"]').click()
      await page.locator('[data-testid="import-preview"]').waitFor({ state: 'detached', timeout: 4000 }).catch(() => {})
      c.equal(await page.locator('[data-testid="import-preview"]').count(), 0, '取消预览后预览区应消失')
      c.equal(await page.locator('[data-testid="import-result"]').count(), 0, '取消预览不应产生结果')
      c.equal(await codesTotal(context, baseUrl), totalBefore, '取消预览/恢复预览不应写入数据')
      c.equal((await batchBySource(context, baseUrl, 'QA-E2E-坏文件恢复')).length, 0, '取消预览不应创建批次')
      c.note('5 类坏文件均 4xx + inline role=alert + error Toast（行校验失败含 2 条 error list）；全程 0 写入、0 批次；错误后可恢复预览并取消')
      await context.close()
    }, { severity: 'critical', area: 'states', planIds: ['IMP-04'] })

    await s.case('IMP-05', '重复项预览：5 行 → 可导入 2 / 重复 3，重复明细区分文件内(行4)/未分配(行5)/已分配(行6)，确认前不写入；取消无残留', async (c) => {
      const { context, page } = await openImport(profile)
      c.bindPage(page)
      const totalBefore = await codesTotal(context, baseUrl)
      await fillFields(page, { batch: batchNames.merge })
      await upload(page, files.mergeA.path)
      await clickCheck(page)
      const preview = await readPreview(page)
      c.equal(preview.stats['总行数'], '5', '预览总行数应为 5')
      c.equal(preview.stats['可导入'], '2', '预览可导入应为 2')
      c.equal(preview.stats['重复'], '3', '预览重复应为 3')
      c.equal(preview.stats['错误'], undefined, '正常文件不应出现错误统计')
      c.equal(preview.batch, batchNames.merge, '预览批次应为 QA-E2E-合并批次')
      c.equal(preview.confirmLabel, '确认导入 2 条', '确认按钮应为「确认导入 2 条」')
      c.equal(preview.existingBanner, '', '首次批次不应出现「同批次追加」提示')
      c.includes(preview.text, '重复项不会覆盖已有数据', '重复明细应提示不会覆盖已有数据')
      c.equal(preview.duplicates.length, 3, '重复明细则应有 3 行')
      const dup = preview.duplicates
      c.equal(dup[0][0], '4', '重复 1 Excel 行应为 4（文件内重复）')
      c.equal(dup[0][1], qaPid, '重复 1 PID 应为 QA_E2E_PID')
      c.equal(dup[0][2], 'QA-DID-001', '重复 1 DID 应为 QA-DID-001')
      c.equal(dup[0][3], '导入文件内', '重复 1 类型应为「导入文件内」')
      c.equal(dup[1][0], '5', '重复 2 Excel 行应为 5（现有未分配）')
      c.equal(dup[1][1], fixtures.legacy.available.pid, '重复 2 PID 应为现有 available 记录')
      c.equal(dup[1][2], fixtures.legacy.available.did, '重复 2 DID 应为现有 available 记录')
      c.equal(dup[1][3], '未分配', '重复 2 类型应为「未分配」')
      c.equal(dup[2][0], '6', '重复 3 Excel 行应为 6（现有已分配）')
      c.equal(dup[2][1], fixtures.legacy.assigned.pid, '重复 3 PID 应为现有 assigned 记录')
      c.equal(dup[2][2], fixtures.legacy.assigned.did, '重复 3 DID 应为现有 assigned 记录')
      c.equal(dup[2][3], '已分配', '重复 3 类型应为「已分配」')
      // Still not written before confirmation.
      c.equal(await codesTotal(context, baseUrl), totalBefore, '确认前不应写入授权码')
      c.equal((await batchBySource(context, baseUrl, batchNames.merge)).length, 0, '确认前不应创建合并批次')
      await c.screenshot(page, 'imp-05-duplicate-preview', { area: 'desktop' })

      // Cancel preview: nothing imported, no batch; preview disappears and file remains selected for re-check.
      await page.locator('[data-testid="import-cancel"]').click()
      await page.locator('[data-testid="import-preview"]').waitFor({ state: 'detached', timeout: 4000 }).catch(() => {})
      c.equal(await page.locator('[data-testid="import-preview"]').count(), 0, '取消后预览区应消失')
      c.equal(await page.locator('.dropzone.has-file').count(), 1, '取消预览后已选文件仍保留（可重新检查）')
      c.equal(await page.locator('[data-testid="import-check"]').isVisible(), true, '取消后应重新出现「检查文件」')
      c.equal(await codesTotal(context, baseUrl), totalBefore, '取消本次导入后不应写入授权码')
      c.equal((await batchBySource(context, baseUrl, batchNames.merge)).length, 0, '取消本次导入后不应创建批次')
      c.note('重复预览 5/2/3：文件内(行4)/未分配(行5)/已分配(行6) 标签与旧库样本一致；确认前 0 写入；取消后无批次且文件保留可重检')
      await context.close()
    }, { severity: 'critical', area: 'desktop', planIds: ['IMP-05'] })

    await s.case('IMP-06', '确认导入合并批次 → 结果 5/2/3、防连点、落库与载荷、成功 Toast；「查看批次明细」进入 /logs?batch=ID 抽屉并显示 5 行', async (c) => {
      const { context, page } = await openImport(profile)
      c.bindPage(page)
      const totalBefore = await codesTotal(context, baseUrl)
      await fillFields(page, { batch: batchNames.merge })
      await upload(page, files.mergeA.path)
      await clickCheck(page)
      const preview = await readPreview(page)
      c.equal(preview.stats['可导入'], '2', '确认前预览可导入 2')
      await clickConfirm(page)
      const result = await readResult(page)
      c.equal(result.batch, batchNames.merge, '结果批次应为 QA-E2E-合并批次')
      c.equal(result.stats['总行数'], '5', '结果总行数 5')
      c.equal(result.stats['已导入'], '2', '结果已导入 2')
      c.equal(result.stats['已跳过'], '3', '结果已跳过 3')
      c.equal(result.stats['失败'], '0', '结果失败 0')
      c.check(!result.badges.some((b) => b.includes('合并')), '首次导入不应显示「合并 N 次」')
      c.includes(result.text, '导入完成', '结果区应显示导入完成')
      const toast = await waitForToast(page, '已导入 2 条授权码', { kind: 'success', timeout: 7000 })
      c.includes(toast, '已导入 2 条授权码', '成功 Toast 应提示已导入 2 条')
      await clearToasts(page)
      await c.screenshot(page, 'imp-06-result', { area: 'desktop' })

      // Only one run / one batch despite rapid double click; records + payload + duplicates not overwritten.
      const batches = await batchBySource(context, baseUrl, batchNames.merge)
      c.equal(batches.length, 1, '应只创建 1 个合并批次（连点不重复建批）')
      const batch = batches[0]
      c.equal(batch.runCount, 1, '连点确认后 runCount 仍应为 1')
      c.equal(batch.totalRows, 5, '批次 totalRows=5')
      c.equal(batch.insertedCount, 2, '批次 insertedCount=2')
      c.equal(batch.skippedCount, 3, '批次 skippedCount=3')
      c.equal(batch.errorCount, 0, '批次 errorCount=0')
      c.equal(batch.status, 'completed', '批次状态应为 completed')
      c.equal(batch.fileName, 'import-merge-a.xlsx', '批次文件名应为 import-merge-a.xlsx')
      const detail = await apiGet(context, baseUrl, `/api/admin/import-batches/${batch.id}`)
      c.equal(detail.runs.length, 1, '首次导入应有 1 条 run')
      c.equal(detail.runs[0].insertedCount, 2, 'run insertedCount=2')
      c.equal(await codesTotal(context, baseUrl), totalBefore + 2, '确认后授权码总数应 +2')
      const qaCodes = await apiGet(context, baseUrl, `/api/admin/codes?page=1&pageSize=20&search=${encodeURIComponent('QA-DID-00')}`)
      const byDid = new Map(qaCodes.items.map((i) => [i.did, i]))
      c.equal(byDid.get('QA-DID-001')?.license, 'QA-LIC-001', 'QA-DID-001 license 应为 QA-LIC-001')
      c.equal(byDid.get('QA-DID-001')?.payload?.model, 'QA-M1', 'QA-DID-001 自定义载荷 model=QA-M1')
      c.equal(byDid.get('QA-DID-002')?.payload?.model, 'QA-M2', 'QA-DID-002 自定义载荷 model=QA-M2')
      c.equal(qaCodes.total, 2, '应只导入 QA-DID-001/002 两条，文件内重复行不应被导入')
      c.check([...byDid.values()].every((r) => r.license !== 'QA-LIC-FILE-DUP'), '文件内重复行的 license 不应出现在库存中')
      const avail = await apiGet(context, baseUrl, `/api/admin/codes?page=1&pageSize=20&search=${encodeURIComponent(fixtures.legacy.available.did)}`)
      c.equal(avail.items[0]?.status, 'available', '现有未分配重复项不应被覆盖或变为已分配')
      c.equal(avail.items[0]?.license, fixtures.samples.available.license, '现有未分配记录的 license 不应被覆盖')
      const assigned = await apiGet(context, baseUrl, `/api/admin/codes?page=1&pageSize=20&search=${encodeURIComponent(fixtures.legacy.assigned.did)}`)
      c.equal(assigned.items[0]?.status, 'assigned', '现有已分配重复项应保持 assigned')
      c.equal(assigned.items[0]?.license, fixtures.samples.assigned.license, '现有已分配记录的 license 不应被覆盖')

      // Enter batch detail from the result.
      await page.locator('[data-testid="import-view-batch"]').click()
      await page.waitForURL((url) => new URL(url).pathname === '/logs' && new URL(url).searchParams.get('batch') === String(batch.id), { timeout: 10000 })
      const drawer = await waitForDrawer(page, { title: batchNames.merge })
      await page.locator('[data-testid="batch-drawer"]').waitFor({ state: 'visible', timeout: 8000 })
      await page.waitForFunction(() => !!document.querySelector('[data-testid="batch-rows-total"]'), null, { timeout: 8000 }).catch(() => {})
      await waitTableSettled(page)
      await page.waitForTimeout(350)
      const summary = detailToMap((await readDetailLists(drawer))[0])
      c.equal(summary['批次'], batchNames.merge, '批次抽屉摘要批次应为 QA-E2E-合并批次')
      c.equal(summary['状态'], '已完成', '批次抽屉状态应为已完成')
      c.equal(summary['导入次数'], '1', '首次导入摘要导入次数应为 1')
      c.equal(summary['总行数'], '5', '首次导入摘要总行数应为 5')
      c.equal(summary['已导入'], '2', '首次导入摘要已导入应为 2')
      c.equal(summary['已跳过'], '3', '首次导入摘要已跳过应为 3')
      c.equal(summary['失败'], '0', '首次导入摘要失败应为 0')
      c.equal(summary['历史迁移'], '否', '新导入批次历史迁移应为否')
      const rows = (await readScopedTable(drawer)).rows
      c.equal(rows.length, 5, '首次导入批次明细应为 5 行')
      c.equal(JSON.stringify(rows.map((r) => r['行号'])), JSON.stringify(['2', '3', '4', '5', '6']), '首次导入行号应为 2–6（原始 Excel 行号）')
      c.equal(JSON.stringify(rows.map((r) => r['结果'])), JSON.stringify(['已导入', '已导入', '已跳过', '已跳过', '已跳过']), '首次导入明细结果应为 已导入×2 + 已跳过×3')
      c.equal(rows[2]['说明'], '导入文件内', '行 4 跳过说明应为导入文件内')
      c.equal(rows[3]['说明'], '未分配', '行 5 跳过说明应为未分配')
      c.equal(rows[4]['说明'], '已分配', '行 6 跳过说明应为已分配')
      await c.screenshot(page, 'imp-06-batch-detail', { area: 'states' })
      await page.keyboard.press('Escape')
      await waitDrawerClosed(page)
      c.equal(new URL(page.url()).searchParams.get('batch'), null, '关闭抽屉后 URL 应移除 batch 参数')
      c.check((await page.locator('.records-logs').count()) > 0, '应已进入操作记录页')
      c.note('确认导入 2 条（防连点 runCount=1）；结果 5/2/3；落库 2 条/载荷/旧数据未覆盖；查看批次明细 → /logs?batch=ID 抽屉 5 行；Esc 关闭移除参数')
      await context.close()
    }, { severity: 'critical', area: 'desktop', planIds: ['IMP-06'] })

    await s.case('IMP-07', '同批次追加：mergeB 预览 2/1/1 且提示「将追加至已有批次（已导入 2、跳过 3、导入 1 次）」→ 确认后合并 2 次、7 行、3 导入、4 跳过；旧 DID 不覆盖', async (c) => {
      const { context, page } = await openImport(profile)
      c.bindPage(page)
      await fillFields(page, { batch: batchNames.merge })
      await upload(page, files.mergeB.path)
      await clickCheck(page)
      const preview = await readPreview(page)
      c.equal(preview.stats['总行数'], '2', 'mergeB 预览总行数 2')
      c.equal(preview.stats['可导入'], '1', 'mergeB 预览可导入 1')
      c.equal(preview.stats['重复'], '1', 'mergeB 预览重复 1')
      c.equal(preview.existingBanner.trim(), '将追加至已有批次（已导入 2、跳过 3、导入 1 次）', '预览应提示同批次追加与现有累计')
      c.equal(preview.duplicates.length, 1, 'mergeB 重复明细应为 1 行')
      c.equal(JSON.stringify(preview.duplicates[0]), JSON.stringify(['3', qaPid, 'QA-DID-002', '未分配']), '重复行应为 Excel 行 3 / QA-DID-002 / 未分配（刚导入的记录）')
      c.equal(preview.confirmLabel, '确认导入 1 条', '确认按钮应为「确认导入 1 条」')
      await c.screenshot(page, 'imp-07-existing-batch', { area: 'states' })

      await clickConfirm(page)
      const result = await readResult(page)
      c.equal(result.batch, batchNames.merge, '结果批次应为 QA-E2E-合并批次')
      c.equal(result.stats['总行数'], '2', 'mergeB 结果总行数 2')
      c.equal(result.stats['已导入'], '1', 'mergeB 结果已导入 1')
      c.equal(result.stats['已跳过'], '1', 'mergeB 结果已跳过 1')
      c.equal(result.stats['失败'], '0', 'mergeB 结果失败 0')
      c.check(result.badges.some((b) => b.includes('合并 2 次')), `结果区应显示「合并 2 次」徽标：${JSON.stringify(result.badges)}`)
      c.includes(result.note, '同一批次已累计 2 次导入', '结果应说明同批次累计 2 次导入')
      c.includes(result.note, '只保留一条批次摘要', '结果应说明操作记录只保留一条批次摘要')
      const toast = await waitForToast(page, '已导入 1 条授权码', { kind: 'success', timeout: 7000 })
      c.includes(toast, '已导入 1 条授权码', '成功 Toast 应提示已导入 1 条')
      await clearToasts(page)
      await c.screenshot(page, 'imp-07-merged-result', { area: 'desktop' })

      const batches = await batchBySource(context, baseUrl, batchNames.merge)
      c.equal(batches.length, 1, '同批次追加后仍应只有 1 个批次')
      const b = batches[0]
      c.equal(b.runCount, 2, '合并后 runCount=2')
      c.equal(b.totalRows, 7, '合并后 totalRows=7')
      c.equal(b.insertedCount, 3, '合并后 insertedCount=3')
      c.equal(b.skippedCount, 4, '合并后 skippedCount=4')
      c.equal(b.errorCount, 0, '合并后 errorCount=0')
      c.equal(b.status, 'completed', '合并后状态 completed')
      c.check(String(b.fileName).includes('import-merge-a.xlsx') && String(b.fileName).includes('import-merge-b.xlsx'), `合并后文件名应包含两次文件名：${b.fileName}`)
      const detail = await apiGet(context, baseUrl, `/api/admin/import-batches/${b.id}`)
      c.equal(detail.runs.length, 2, '合并后应有 2 条 run')
      c.equal(detail.runs[0].insertedCount, 2, 'run1 insertedCount=2')
      c.equal(detail.runs[1].insertedCount, 1, 'run2 insertedCount=1')
      const rows = await apiGet(context, baseUrl, `/api/admin/import-batches/${b.id}/rows?page=1&pageSize=20&outcome=all`)
      c.equal(rows.total, 7, '合并后明细总行数 7')
      // New code exists; the previously imported QA-DID-002 keeps its original license.
      const qa = await apiGet(context, baseUrl, '/api/admin/codes?page=1&pageSize=20&search=QA-DID-00')
      const byDid = new Map(qa.items.map((i) => [i.did, i]))
      c.equal(byDid.get('QA-DID-003')?.license, 'QA-LIC-003', 'QA-DID-003 应已导入且 license 正确')
      c.equal(byDid.get('QA-DID-003')?.payload?.model, 'QA-M3', 'QA-DID-003 自定义载荷 model=QA-M3')
      c.equal(byDid.get('QA-DID-002')?.license, 'QA-LIC-002', '合并批次中旧 QA-DID-002 license 不应被新文件覆盖')
      c.equal(qa.total, 3, 'QA 合并批次下最终应为 3 条新授权码')
      // Continue resets, ready for another import.
      await page.locator('[data-testid="import-continue"]').click()
      c.equal(await page.locator('[data-testid="import-result"]').count(), 0, '继续导入后结果区消失')
      c.equal(await page.locator('.dropzone.has-file').count(), 0, '继续导入后文件清空')
      c.note('同批次追加：预览 2/1/1 + 同批次提示；确认后 合并2次/7行/导入3/跳过4；2 条 run；QA-DID-002 旧 license 未覆盖；QA-DID-003 载荷正确')
      await context.close()
    }, { severity: 'critical', area: 'states', planIds: ['IMP-07'] })

    await s.case('IMP-08', '分页批次导入：预览 32/30/2（文件内+已分配重复）→ 确认导入 30 条、跳过 2；结果进入明细共 32 行', async (c) => {
      const { context, page } = await openImport(profile)
      c.bindPage(page)
      const totalBefore = await codesTotal(context, baseUrl)
      await fillFields(page, { batch: batchNames.page })
      await upload(page, files.pagination.path)
      await clickCheck(page)
      const preview = await readPreview(page)
      c.equal(preview.stats['总行数'], '32', '分页批次预览总行数 32')
      c.equal(preview.stats['可导入'], '30', '分页批次预览可导入 30')
      c.equal(preview.stats['重复'], '2', '分页批次预览重复 2')
      c.equal(preview.duplicates.length, 2, '分页批次重复明细应为 2 行')
      c.equal(JSON.stringify(preview.duplicates[0]), JSON.stringify(['32', qaPid, 'QA-PAGE-DID-001', '导入文件内']), '重复 1 应为 Excel 行 32 / 文件内重复')
      c.equal(preview.duplicates[1][0], '33', '重复 2 Excel 行应为 33')
      c.equal(preview.duplicates[1][1], fixtures.legacy.assigned.pid, '重复 2 PID 应为现有已分配记录')
      c.equal(preview.duplicates[1][2], fixtures.legacy.assigned.did, '重复 2 DID 应为现有已分配记录')
      c.equal(preview.duplicates[1][3], '已分配', '重复 2 类型应为已分配')
      c.equal(preview.confirmLabel, '确认导入 30 条', '确认按钮应为「确认导入 30 条」')

      await clickConfirm(page)
      const result = await readResult(page)
      c.equal(result.batch, batchNames.page, '结果批次应为 QA-E2E-分页批次')
      c.equal(result.stats['总行数'], '32', '分页批次结果总行数 32')
      c.equal(result.stats['已导入'], '30', '分页批次结果已导入 30')
      c.equal(result.stats['已跳过'], '2', '分页批次结果已跳过 2')
      c.equal(result.stats['失败'], '0', '分页批次结果失败 0')
      const toast = await waitForToast(page, '已导入 30 条授权码', { kind: 'success', timeout: 7000 })
      c.includes(toast, '已导入 30 条授权码', '成功 Toast 应提示已导入 30 条')
      await clearToasts(page)
      c.equal(await codesTotal(context, baseUrl), totalBefore + 30, '分页批次确认后授权码应 +30')
      const batch = (await batchBySource(context, baseUrl, batchNames.page))[0]
      c.check(batch, '应创建 QA-E2E-分页批次')
      c.equal(batch.runCount, 1, '分页批次 runCount=1')
      c.equal(batch.totalRows, 32, '分页批次 totalRows=32')
      c.equal(batch.insertedCount, 30, '分页批次 insertedCount=30')
      c.equal(batch.skippedCount, 2, '分页批次 skippedCount=2')
      c.equal(batch.errorCount, 0, '分页批次 errorCount=0')
      c.equal(batch.fileName, 'import-pagination.xlsx', '分页批次文件名正确')

      // Enter detail from result: 32 rows, first page 20.
      await page.locator('[data-testid="import-view-batch"]').click()
      await page.waitForURL((url) => new URL(url).pathname === '/logs' && new URL(url).searchParams.get('batch') === String(batch.id), { timeout: 10000 })
      const drawer = await waitForDrawer(page, { title: batchNames.page })
      await page.locator('[data-testid="batch-rows-total"]').waitFor({ state: 'visible', timeout: 8000 })
      await waitTableSettled(page)
      await page.waitForTimeout(300)
      const summary = detailToMap((await readDetailLists(drawer))[0])
      c.equal(summary['导入次数'], '1', '分页批次摘要导入次数 1')
      c.equal(summary['总行数'], '32', '分页批次摘要总行数 32')
      c.equal(summary['已导入'], '30', '分页批次摘要已导入 30')
      c.equal(summary['已跳过'], '2', '分页批次摘要已跳过 2')
      c.equal(summary['失败'], '0', '分页批次摘要失败 0')
      c.includes((await drawer.locator('[data-testid="batch-rows-total"]').innerText()).trim(), '共 32 条', '明细总数应显示共 32 条')
      const rows = (await readScopedTable(drawer)).rows
      c.equal(rows.length, 20, '分页批次明细首页应为 20 行')
      c.equal(rows[0]['行号'], '2', '分页批次明细首行行号应为 2')
      c.equal(rows[19]['行号'], '21', '分页批次明细第 20 行行号应为 21')
      c.check(await drawer.locator('[data-testid="batch-quick-skipped"]').isVisible(), '已跳过 2 应显示「查看已跳过」快捷入口')
      c.equal(await drawer.locator('[data-testid="batch-quick-error"]').count(), 0, '无错误行时不应显示失败快捷入口')
      await page.keyboard.press('Escape')
      await waitDrawerClosed(page)
      c.note('分页批次：预览 32/30/2（行32 文件内、行33 已分配）→ 确认导入 30、跳过 2；批次统计 32/30/2；查看明细共 32 条首屏 20 行（行号 2–21）')
      await context.close()
    }, { severity: 'critical', area: 'desktop', planIds: ['IMP-08'] })

    await s.case('IMP-09', '留空批次自动生成 yyyyMMdd_HHmm（当前显示时区）；结果/最近批次可点击进入 /logs?batch=ID', async (c) => {
      const { context, page } = await openImport(profile)
      c.bindPage(page)
      // Distinct default PID: IMP-03 already imported noPid-DID-001/002 under QA_E2E_DEFAULT_PID, so reusing it
      // would make every row a duplicate (可导入 0). Use QA_E2E_AUTO_PID for the auto-named batch.
      const autoPid = 'QA_E2E_AUTO_PID'
      await fillFields(page, { defaultPid: autoPid, batch: '' })
      await upload(page, files.noPid.path)
      const stampBefore = Date.now()
      await clickCheck(page)
      const preview = await readPreview(page)
      c.check(/^\d{8}_\d{4}$/.test(preview.batch), `自动批次应匹配 yyyyMMdd_HHmm，实际 ${preview.batch}`)
      c.equal(await page.locator('input[aria-label="导入批次"]').first().inputValue(), preview.batch, '自动生成的批次应回填到批次输入框')
      c.equal(preview.stats['可导入'], '2', '自动批次预览可导入 2')
      await clickConfirm(page)
      const result = await readResult(page)
      c.equal(result.batch, preview.batch, '结果批次应与预览自动批次一致')
      c.check(/^\d{8}_\d{4}$/.test(result.batch), '结果批次应为 yyyyMMdd_HHmm 格式')
      const stamp = shanghaiStamp(new Date(stampBefore))
      const stampNow = shanghaiStamp(new Date())
      c.check([stamp, stampNow].includes(result.batch), `自动批次应与当前 Asia/Shanghai 时间一致：期望 ${stamp} 或 ${stampNow}，实际 ${result.batch}`)
      const toast = await waitForToast(page, '已导入 2 条授权码', { kind: 'success', timeout: 7000 })
      c.includes(toast, '已导入 2 条授权码', '自动批次导入成功 Toast')
      await clearToasts(page)
      await c.screenshot(page, 'imp-09-auto-batch', { area: 'desktop' })

      const batch = (await batchBySource(context, baseUrl, result.batch))[0]
      c.check(batch, '应创建自动命名批次')
      c.equal(batch.insertedCount, 2, '自动批次 insertedCount=2')
      c.equal(batch.fileName, 'import-no-pid.xlsx', '自动批次文件名正确')
      const autoCodes = await apiGet(context, baseUrl, `/api/admin/codes?page=1&pageSize=20&pid=${encodeURIComponent(autoPid)}`)
      c.equal(autoCodes.total, 2, '自动批次应以 QA_E2E_AUTO_PID 写入 2 条授权码')
      c.check(autoCodes.items.every((i) => i.did.startsWith('QA-NOPID-DID-') && i.sourceBatch === result.batch && i.pid === autoPid), '自动批次 2 条记录的 DID/来源批次/PID 应正确')

      // Recent batch card refreshes after import and opens /logs?batch=ID.
      const recent = page.locator('.recent-batch').filter({ hasText: result.batch }).first()
      await recent.waitFor({ state: 'visible', timeout: 8000 })
      const recentText = (await recent.innerText()).replace(/\s+/g, ' ')
      c.includes(recentText, '新增 2', '最近批次卡应展示新增 2')
      c.includes(recentText, '跳过 0', '最近批次卡应展示跳过 0')
      await recent.click()
      await page.waitForURL((url) => new URL(url).pathname === '/logs' && new URL(url).searchParams.get('batch') === String(batch.id), { timeout: 10000 })
      const drawer = await waitForDrawer(page, { title: result.batch })
      c.equal((await drawer.locator('h2').first().innerText()).trim(), result.batch, '最近批次卡应打开对应批次抽屉')
      await page.locator('[data-testid="batch-rows-total"]').waitFor({ state: 'visible', timeout: 8000 })
      await page.keyboard.press('Escape')
      await waitDrawerClosed(page)
      c.equal(new URL(page.url()).searchParams.get('batch'), null, '关闭后 URL 应移除 batch')
      c.note(`自动批次 ${result.batch}（Asia/Shanghai 当前分钟）回填输入框；以 QA_E2E_AUTO_PID 确认后写入 2 条（避免与 IMP-03 的 QA_E2E_DEFAULT_PID 冲突）；最近批次卡展示新增 2/跳过 0，点击进入 /logs?batch=${batch.id} 抽屉`)
      await context.close()
    }, { severity: 'major', area: 'desktop', planIds: ['IMP-09'] })

    await s.case('IMP-10', '文件交互：拖拽上传、移除后按钮禁用、重新选择替换文件并清空预览、取消不动数据', async (c) => {
      const { context, page } = await openImport(profile)
      c.bindPage(page)
      const totalBefore = await codesTotal(context, baseUrl)
      c.equal(await page.locator('[data-testid="import-check"]').isDisabled(), true, '初始未选文件，「检查文件」应禁用')

      // Drag & drop a real xlsx through a DataTransfer.
      const dropzone = page.locator('.dropzone').first()
      const b64 = readFileSync(files.noPid.path).toString('base64')
      const dt = await page.evaluateHandle(({ b64: base64, name, type }) => {
        const bin = atob(base64)
        const bytes = new Uint8Array(bin.length)
        for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i)
        const transfer = new DataTransfer()
        transfer.items.add(new File([bytes], name, { type }))
        return transfer
      }, { b64, name: 'import-no-pid.xlsx', type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
      for (const type of ['dragenter', 'dragover', 'drop']) {
        await dropzone.dispatchEvent(type, { dataTransfer: dt })
      }
      await page.waitForTimeout(350)
      const droppedName = await page.locator('.dropzone__file-name').innerText().catch(() => '')
      c.equal(droppedName.trim(), 'import-no-pid.xlsx', '拖拽 xlsx 应被识别为已选文件并显示文件名')
      c.equal(await page.locator('.dropzone.has-file').count(), 1, '拖拽后 dropzone 应处于 has-file 状态')
      c.equal(await page.locator('[data-testid="import-check"]').isEnabled(), true, '拖拽选文件后「检查文件」应可用')
      const meta = (await page.locator('.dropzone__file-meta').innerText()).trim()
      c.includes(meta, 'KB', '文件元信息应包含大小与提示')

      // Remove → cleared, check disabled again.
      await page.locator('.dropzone__file-actions').getByRole('button', { name: /移除/ }).click()
      await page.waitForTimeout(250)
      c.equal(await page.locator('.dropzone.has-file').count(), 0, '点击移除后应清空已选文件')
      c.equal(await page.locator('[data-testid="import-check"]').isDisabled(), true, '移除文件后「检查文件」应禁用')

      // Select via chooser, then replace with another file directly.
      await upload(page, files.mergeA.path)
      c.equal(await page.locator('.dropzone__file-name').innerText(), 'import-merge-a.xlsx', '选择文件后显示 import-merge-a.xlsx')
      await fillFields(page, { batch: batchNames.merge })
      await clickCheck(page)
      await page.locator('[data-testid="import-preview"]').waitFor({ state: 'visible', timeout: 6000 })
      // Replace with a dedicated never-imported file (1 new DID + 1 in-file duplicate) so this preview does not
      // depend on mergeA/mergeB already having been imported earlier in the same profile.
      await upload(page, files.replace.path)
      await page.waitForTimeout(300)
      c.equal(await page.locator('.dropzone__file-name').innerText(), 'import-replace.xlsx', '替换文件后应显示 import-replace.xlsx')
      c.equal(await page.locator('[data-testid="import-preview"]').count(), 0, '替换文件应清空旧预览，防止用旧预览确认新文件')
      await clickCheck(page)
      const preview = await readPreview(page)
      c.equal(preview.stats['总行数'], '2', '替换为 import-replace.xlsx 后预览总行数应为 2（来自新文件而非旧 mergeA 预览）')
      c.equal(preview.stats['可导入'], '1', '替换后新文件可导入应为 1（QA-REPLACE-DID-001 尚未导入）')
      c.equal(preview.stats['重复'], '1', '替换后新文件重复应为 1（文件内重复）')
      c.equal(preview.duplicates.length, 1, '替换后预览重复明细应为 1 行')
      c.equal(JSON.stringify(preview.duplicates[0]), JSON.stringify(['3', qaPid, 'QA-REPLACE-DID-001', '导入文件内']), '重复明细应为 Excel 行 3 / QA-REPLACE-DID-001 / 导入文件内')
      c.equal(preview.confirmLabel, '确认导入 1 条', '替换后确认按钮应为「确认导入 1 条」')
      c.equal(await page.locator('[data-testid="import-confirm"]').isEnabled(), true, '替换后预览有 1 条可导入时确认按钮应可用')
      c.includes(preview.existingBanner, '将追加至已有批次', '应提示同批次追加')
      c.includes(preview.existingBanner, '导入 2 次', '同批次提示应显示当前已导入 2 次')
      await page.locator('[data-testid="import-cancel"]').click()
      await page.locator('[data-testid="import-preview"]').waitFor({ state: 'detached', timeout: 4000 }).catch(() => {})
      c.equal(await page.locator('[data-testid="import-preview"]').count(), 0, '取消后预览区应消失')
      c.equal(await codesTotal(context, baseUrl), totalBefore, '拖拽/移除/替换/取消全流程不应写入授权码')
      c.note('拖拽 xlsx 成功（显示文件名/大小，检查按钮启用）；移除后禁用；替换 import-replace.xlsx 后旧预览清空、新文件预览 2 行/可导入 1/重复 1（行 3 文件内）且可确认；取消后 0 写入')
      await context.close()
    }, { severity: 'minor', area: 'desktop', planIds: ['IMP-10'] })
  }, { area: 'desktop' })
}
