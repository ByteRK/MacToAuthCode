// ERR — 权限/异常：404、网络失败/初始加载失败/重试、后端真实停机与恢复、HTTP 500/非 JSON、登录失败、导出失败。
import {
  apiGet, awaitListResponse, clearToasts, clickAndDownload, currentPath, fillLogin, loginAndWait, readPagination, readRecordTable,
  waitForEmptyState, waitForToast, waitTableSettled, SEL,
} from '../../lib/ui.mjs'
import { activeElementInfo } from '../../lib/a11y.mjs'
import { waitForHeading } from '../../lib/ui.mjs'
import { openPage } from './common.mjs'

const ALLOC_LIST = /\/api\/admin\/records\/allocations(\?.*)?$/

async function allocLoaded(profile, opts = {}) {
  const o = await openPage(profile, { path: '/allocations', ...opts })
  await waitForHeading(o.page, '分配记录')
  await o.page.locator('.el-table__body tbody tr').first().waitFor({ state: 'visible', timeout: 10000 })
  await waitTableSettled(o.page)
  await o.page.waitForTimeout(220)
  return o
}

async function rowsCount(page) {
  return page.locator('.el-table__body tbody tr').count()
}

export async function registerErrors(run, profile) {
  const { baseUrl } = profile
  await run.suite('ERR', '异常与恢复：404、网络失败、初始加载错误与重试、后端停机/恢复、HTTP 500、登录失败、导出失败', async (s) => {
    await s.case('ERR-01', '未知路由 404：AppShell 内 .not-found-card「页面不存在」+ 返回总览，不重定向、不白屏', async (c) => {
      const { context, page, diag } = await openPage(profile, { path: '/this-page-does-not-exist' })
      c.bindPage(page)
      const card = page.locator('.not-found-card')
      await card.waitFor({ state: 'visible', timeout: 8000 })
      const text = (await card.innerText()).replace(/\s+/g, ' ').trim()
      c.includes(text, '页面不存在', '404 卡片应显示标题「页面不存在」')
      c.includes(text, '这个地址可能已经移动，或从未存在', '404 卡片应显示说明')
      c.includes(text, '返回总览', '404 卡片应提供「返回总览」按钮')
      c.equal(new URL(page.url()).pathname, '/this-page-does-not-exist', '未知路由不应被重定向到 /（保持 404 URL）')
      c.equal(await page.locator('#app-sidebar').isVisible(), true, '404 应位于 AppShell 内（侧栏仍可见）')
      c.equal(await page.title(), '页面不存在 · 授权码平台', '404 的 document.title 应为「页面不存在 · 授权码平台」')
      c.equal(await page.locator(SEL.statePanel).count() >= 1, true, '404 应使用 StatePanel 空态')
      c.equal(await page.locator('table').count(), 0, '404 不应显示数据表')
      c.equal(diag.pageErrors.length, 0, `404 不应抛出页面异常：${diag.pageErrors.join(' | ')}`)
      await c.screenshot(page, 'err-01-404', { area: 'states' })
      await card.getByRole('button', { name: '返回总览' }).click()
      await page.waitForURL((url) => new URL(url).pathname === '/', { timeout: 8000 })
      await waitForHeading(page, '运行总览')
      await waitTableSettled(page).catch(() => {})
      c.check((await page.locator('h1').allInnerTexts()).join('').includes('运行总览'), '「返回总览」应进入运行总览')
      c.note('未知路由 → 保持 URL，在 AppShell 内显示 .not-found-card（页面不存在 / 说明 / 返回总览）；点击返回总览 → / 运行总览；无异常')
      await context.close()
    }, { severity: 'critical', area: 'states', planIds: ['ERR-01'] })

    await s.case('ERR-02', '网络失败（已有数据时刷新）：abort 列表请求 → inline .list-error role=alert + 保留旧数据 + 重试；恢复后重试成功', async (c) => {
      const { context, page, diag } = await allocLoaded(profile)
      c.bindPage(page)
      c.equal(await rowsCount(page), 20, '刷新前应 20 行')
      await page.route(ALLOC_LIST, (route) => route.abort('failed'))
      const waiter = awaitListResponse(page, 'allocations', { timeout: 4000 })
      await page.locator('[data-testid="alloc-refresh"]').click()
      await waiter
      const banner = page.locator('.list-error[role="alert"]')
      await banner.waitFor({ state: 'visible', timeout: 8000 })
      const text = (await banner.innerText()).replace(/\s+/g, ' ').trim()
      c.includes(text, '刷新失败', '错误横幅应说明刷新失败')
      c.includes(text, '无法连接服务，请检查网络或服务状态', '应显示可读的网络错误文案')
      c.equal(await rowsCount(page), 20, '后台刷新失败应保留旧数据（20 行）')
      c.equal((await readPagination(page))?.total, 91, '失败后旧数据分页总数仍为 91')
      c.equal(await page.locator('.state-panel--error').count(), 0, '已有数据时不应替换为整页错误态')
      c.check(await banner.getByRole('button', { name: '重试' }).isVisible(), '错误横幅应提供「重试」按钮')
      c.check(diag.requestFailures.some((f) => f.url.includes('/api/admin/records/allocations')), '应观察到列表请求网络失败')
      await c.screenshot(page, 'err-02-network-error', { area: 'states' })

      // Removing the interception makes 重试 succeed.
      await page.unroute(ALLOC_LIST)
      const retryWaiter = awaitListResponse(page, 'allocations')
      await banner.getByRole('button', { name: '重试' }).click()
      await retryWaiter
      await waitTableSettled(page)
      await page.waitForTimeout(300)
      c.equal(await banner.count(), 0, '重试成功后错误横幅应消失')
      c.equal(await rowsCount(page), 20, '重试成功后应仍有 20 行')
      c.equal((await readPagination(page))?.total, 91, '重试成功后总数 91')
      c.equal(diag.pageErrors.length, 0, `网络失败/重试不应有未捕获页面异常：${diag.pageErrors.join(' | ')}`)
      c.note('刷新时网络中断：.list-error（刷新失败 + 无法连接服务… + 重试），旧 20 行/总数 91 保留；恢复网络后点重试 → 横幅消失、数据正常')
      await context.close()
    }, { severity: 'critical', area: 'states', planIds: ['ERR-02'] })

    await s.case('ERR-03', '初始加载失败：StatePanel error（加载分配记录失败 + 重试）→ 解除拦截点击重试 → 恢复正常列表', async (c) => {
      const { context, page, diag } = await openPage(profile, { path: '/allocations' })
      c.bindPage(page)
      await page.route(ALLOC_LIST, (route) => route.abort('failed'))
      await page.reload({ waitUntil: 'domcontentloaded' })
      await waitForHeading(page, '分配记录')
      const panel = page.locator('.state-panel--error')
      await panel.waitFor({ state: 'visible', timeout: 10000 })
      const text = (await panel.innerText()).replace(/\s+/g, ' ').trim()
      c.includes(text, '加载分配记录失败', '初始失败应显示「加载分配记录失败」')
      c.includes(text, '无法连接服务，请检查网络或服务状态', '应显示可读网络错误原因')
      c.equal(await panel.getAttribute('role'), 'alert', '错误 StatePanel 应为 role=alert')
      c.equal(await rowsCount(page), 0, '初始失败不应显示数据行')
      c.check(await panel.getByRole('button', { name: '重试' }).isVisible(), '错误态应提供「重试」按钮')
      c.equal(await page.locator('.pagination-bar').count(), 0, '错误态不应显示分页条')
      await c.screenshot(page, 'err-03-initial-error', { area: 'states' })

      await page.unroute(ALLOC_LIST)
      const waiter = awaitListResponse(page, 'allocations')
      await panel.getByRole('button', { name: '重试' }).click()
      await waiter
      await page.locator('.el-table__body tbody tr').first().waitFor({ state: 'visible', timeout: 10000 })
      await waitTableSettled(page)
      await page.waitForTimeout(300)
      c.equal(await page.locator('.state-panel--error').count(), 0, '重试成功后错误态应消失')
      c.equal(await rowsCount(page), 20, '重试成功后应显示 20 行')
      c.equal((await readPagination(page))?.total, 91, '重试成功后总数应为 91')
      c.equal(diag.pageErrors.length, 0, `初始失败/重试不应有未捕获页面异常：${diag.pageErrors.join(' | ')}`)
      c.note('首次加载网络失败 → StatePanel error（role=alert、加载分配记录失败、原因、重试），无行无分页；恢复后点重试 → 20 行/总数 91、错误态消失')
      await context.close()
    }, { severity: 'critical', area: 'states', planIds: ['ERR-03'] })

    await s.case('ERR-04', '后端真实停机：刷新显示错误态并保留旧数据；重启服务后旧会话失效 → 重试触发「登录已失效」→ 重登恢复 /allocations 数据', async (c) => {
      const { context, page, diag } = await allocLoaded(profile)
      c.bindPage(page)
      c.equal(await rowsCount(page), 20, '停机前应 20 行')
      // URL is kept in sync by the page: /allocations?page=1&pageSize=20 — the expiry redirect must preserve it.
      const before = await currentPath(page)
      const server = profile.server
      c.equal(server.alive, true, '停机前服务应存活')
      await server.stop()
      c.equal(server.alive, false, '服务应已停止')
      const waiter = awaitListResponse(page, 'allocations', { timeout: 5000 })
      await page.locator('[data-testid="alloc-refresh"]').click()
      await waiter
      const banner = page.locator('.list-error[role="alert"]')
      await banner.waitFor({ state: 'visible', timeout: 12000 })
      const errText = (await banner.innerText()).replace(/\s+/g, ' ').trim()
      c.includes(errText, '刷新失败', '真实停机后应显示刷新失败横幅')
      c.includes(errText, '无法连接服务', '停机错误应提示无法连接服务')
      c.equal(await rowsCount(page), 20, '停机后旧数据应保留 20 行')
      c.equal(await page.locator('.state-panel--error').count(), 0, '已有数据时保留旧数据 + inline 错误')
      await c.screenshot(page, 'err-04-backend-down', { area: 'states' })
      c.evidence('outage', { serverAlive: server.alive, errorBanner: errText })

      // Restart the same server on the same QA port + temp DB (session secret is per-process → old cookie is now invalid).
      await server.start()
      c.equal(server.alive, true, '服务重启后应存活')
      c.equal(server.url, baseUrl, '重启后应仍使用同一 QA 地址')
      c.equal((await (await fetch(`${server.url}/healthz`)).json()).success, true, '重启后 /healthz 应恢复')
      // Cached auth state belongs to the old process; force later cases to re-login.
      profile.authState = null
      profile.baseUrl = server.url

      const retryWaiter = awaitListResponse(page, 'allocations', { timeout: 6000 })
      await banner.getByRole('button', { name: '重试' }).click()
      await page.waitForURL((url) => new URL(url).pathname === '/login', { timeout: 10000 })
      await retryWaiter
      const toast = await waitForToast(page, '登录已失效，请重新登录', { kind: 'warning', timeout: 8000 })
      c.includes(toast, '登录已失效，请重新登录', '重启后旧会话已失效，重试应提示重新登录')
      const redirect = new URL(page.url()).searchParams.get('redirect')
      c.equal(redirect, `${before.pathname}${before.search}`, '重新登录应带回当前完整路径（含 URL 同步的 page/pageSize）')
      c.equal(new URL(page.url()).searchParams.get('redirect'), '/allocations?page=1&pageSize=20', 'redirect 应为 /allocations?page=1&pageSize=20')
      await c.screenshot(page, 'err-04-recovery-login', { area: 'states' })
      await clearToasts(page)
      await fillLogin(page)
      await page.waitForURL((url) => new URL(url).pathname === '/allocations', { timeout: 12000 })
      await waitForHeading(page, '分配记录')
      await page.locator('.el-table__body tbody tr').first().waitFor({ state: 'visible', timeout: 10000 })
      await waitTableSettled(page)
      await page.waitForTimeout(300)
      c.equal(await rowsCount(page), 20, '重登后应恢复 20 行')
      c.equal((await readPagination(page))?.total, 91, '重登后总数 91')
      c.equal(await page.locator('.list-error').count(), 0, '重登后错误横幅应消失')
      c.equal(diag.pageErrors.length, 0, `停机/恢复流程不应有未捕获页面异常：${diag.pageErrors.join(' | ')}`)
      const knownDesign = {
        id: 'ERR-04-session-restart', status: 'accepted-design', title: '后端进程重启后旧会话失效',
        detail: 'AuthService.secret 为进程级 randomBytes(32)；真实重启后旧 Cookie 立即失效。验收路径：停机错误态 → 同端口重启 → 重试触发「登录已失效，请重新登录」Toast + /login?redirect=current → 重登恢复原页数据。网络级中断后的直接重试成功由 ERR-02/ERR-03 覆盖。经 Lead 2026-12-23 23:56 确认，不需要持久化签名密钥。',
      }
      c.evidence('knownDesignDecision', knownDesign)
      c.note('真实停服：刷新 → .list-error 刷新失败/无法连接服务，旧 20 行保留；同端口重启后旧 Cookie 失效（进程级 HMAC，Lead 已确认为已知设计，非缺陷），重试触发「登录已失效，请重新登录」+ /login?redirect=/allocations?page=1&pageSize=20 → 重登后恢复 20 行/91 条。网络级中断直接重试成功见 ERR-02/03。')
      await context.close()
    }, { severity: 'critical', area: 'states', planIds: ['ERR-04'] })

    await s.case('ERR-05', 'HTTP 500：JSON 错误消息与非 JSON 响应均转为可读错误态；重试恢复；无未捕获异常', async (c) => {
      const { context, page, diag } = await allocLoaded(profile)
      c.bindPage(page)
      // JSON 500 with message.
      const jsonHandler = (route) => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ success: false, message: '模拟服务异常' }) })
      await page.route(ALLOC_LIST, jsonHandler)
      let waiter = awaitListResponse(page, 'allocations', { timeout: 4000 })
      await page.locator('[data-testid="alloc-refresh"]').click()
      await waiter
      let banner = page.locator('.list-error[role="alert"]')
      await banner.waitFor({ state: 'visible', timeout: 8000 })
      c.includes((await banner.innerText()).replace(/\s+/g, ' '), '模拟服务异常', 'JSON 500 的 message 应显示在错误横幅')
      c.equal(await rowsCount(page), 20, '500 后旧数据保留 20 行')
      await c.screenshot(page, 'err-05-http500-json', { area: 'states' })
      await page.unroute(ALLOC_LIST, jsonHandler)
      waiter = awaitListResponse(page, 'allocations')
      await banner.getByRole('button', { name: '重试' }).click()
      await waiter
      await waitTableSettled(page)
      await page.waitForTimeout(250)
      c.equal(await banner.count(), 0, 'JSON 500 重试成功后横幅消失')

      // Non-JSON 500.
      const textHandler = (route) => route.fulfill({ status: 500, contentType: 'text/plain', body: 'Internal Server Error' })
      await page.route(ALLOC_LIST, textHandler)
      waiter = awaitListResponse(page, 'allocations', { timeout: 4000 })
      await page.locator('[data-testid="alloc-refresh"]').click()
      await waiter
      banner = page.locator('.list-error[role="alert"]')
      await banner.waitFor({ state: 'visible', timeout: 8000 })
      const text = (await banner.innerText()).replace(/\s+/g, ' ')
      c.includes(text, '请求失败（HTTP 500）', '非 JSON 500 应回退为「请求失败（HTTP 500）」')
      c.equal(await rowsCount(page), 20, '非 JSON 500 后旧数据仍保留')
      c.equal(diag.pageErrors.length, 0, `500 响应不应导致未捕获异常：${diag.pageErrors.join(' | ')}`)
      await page.unroute(ALLOC_LIST, textHandler)
      waiter = awaitListResponse(page, 'allocations')
      await banner.getByRole('button', { name: '重试' }).click()
      await waiter
      await waitTableSettled(page)
      await page.waitForTimeout(250)
      c.equal(await banner.count(), 0, '非 JSON 500 重试成功后横幅消失')
      c.equal(await rowsCount(page), 20, '重试后 20 行')
      c.note('JSON 500 → 显示 message「模拟服务异常」；非 JSON 500 → 「请求失败（HTTP 500）」；均保留 20 行旧数据、重试恢复、无页面异常')
      await context.close()
    }, { severity: 'major', area: 'states', planIds: ['ERR-05'] })

    await s.case('ERR-06', '登录失败：网络中断与 500 均显示 inline role=alert，按钮复位，可重试成功进入总览', async (c) => {
      const { context, page } = await openPage(profile, { authed: false, path: '/login' })
      c.bindPage(page)
      const loginPattern = /\/api\/admin\/login$/
      const abortHandler = (route) => route.abort('failed')
      await page.route(loginPattern, abortHandler)
      await fillLogin(page)
      const alert = page.locator('[data-testid="login-error"]')
      await alert.waitFor({ state: 'visible', timeout: 8000 })
      c.equal(await alert.getAttribute('role'), 'alert', '网络失败登录错误应为 role=alert')
      c.includes((await alert.innerText()).replace(/\s+/g, ' '), '无法连接服务，请检查网络或服务状态', '网络失败登录错误文案应可读')
      c.equal(new URL(page.url()).pathname, '/login', '网络失败后仍停留登录页')
      c.equal(await page.locator('.toast-viewport .toast-item').count(), 0, '登录失败不应弹全局 Toast')
      const submit = page.locator('[data-testid="login-submit"]')
      c.check(await submit.isEnabled(), '网络失败后登录按钮应恢复可用')
      c.check(!(await submit.evaluate((el) => el.classList.contains('is-loading'))), '网络失败后按钮不应停留在 loading')
      await c.screenshot(page, 'err-06-login-network', { area: 'states' })
      await page.unroute(loginPattern, abortHandler)

      const fiveXHandler = (route) => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ success: false, message: '服务暂时不可用' }) })
      await page.route(loginPattern, fiveXHandler)
      await submit.click()
      await page.waitForFunction(() => document.querySelector('[data-testid="login-error"]')?.innerText.includes('服务暂时不可用'), null, { timeout: 8000 })
      c.includes((await alert.innerText()).replace(/\s+/g, ' '), '服务暂时不可用', '500 的 message 应显示在 inline 错误')
      c.equal(new URL(page.url()).pathname, '/login', '500 后仍停留登录页')
      c.check(await submit.isEnabled(), '500 后按钮可再次提交')
      await page.unroute(loginPattern, fiveXHandler)

      await submit.click()
      await page.waitForURL((url) => new URL(url).pathname === '/', { timeout: 12000 })
      await waitForHeading(page, '运行总览')
      c.equal(new URL(page.url()).pathname, '/', '解除故障后点击登录应成功进入总览')
      c.note('登录网络中断 → inline「无法连接服务…」；登录 500 → inline「服务暂时不可用」；两次均停留 /login、按钮复位；解除后第三次提交成功进入总览')
      await context.close()
    }, { severity: 'major', area: 'states', planIds: ['ERR-06'] })

    await s.case('ERR-07', '导出失败：中断导出接口 → 错误 Toast、不产生下载、列表不变；恢复后重试导出成功', async (c) => {
      const { context, page, diag, requests } = await allocLoaded(profile)
      c.bindPage(page)
      const exportPattern = /\/api\/admin\/exports\/allocations(\?.*)?$/
      const handler = (route) => route.abort('failed')
      await page.route(exportPattern, handler)
      await page.locator('[data-testid="alloc-export-current"]').click()
      // Lead fix 00:10: downloadFile() network error message is unified with api(): "无法连接服务，请检查网络或服务状态".
      const toast = await waitForToast(page, '无法连接服务，请检查网络或服务状态', { kind: 'error', timeout: 8000 })
      c.includes(toast, '无法连接服务，请检查网络或服务状态', '导出网络失败应显示可读错误 Toast（无法连接服务，请检查网络或服务状态）')
      await page.waitForTimeout(500)
      c.equal(diag.downloads.length, 0, '导出失败不应产生下载')
      c.equal(await rowsCount(page), 20, '导出失败不应影响列表（20 行）')
      c.equal(new URL(page.url()).searchParams.get('page'), '1', '导出失败不应改变分页状态')
      c.check(requests.some((r) => r.url.includes('/api/admin/exports/allocations')), '应确实请求了导出接口')
      await c.screenshot(page, 'err-07-export-error', { area: 'states' })
      await clearToasts(page)
      await page.unroute(exportPattern, handler)

      const dl = await clickAndDownload(page, async () => {
        await page.locator('[data-testid="alloc-export-current"]').click()
      })
      c.check(!dl.error, `恢复后重试导出应触发下载：${dl.error || ''}`)
      c.check(/^allocations-\d{8}_\d{4}\.xlsx$/.test(dl.filename || ''), `恢复后下载文件名应正确，实际 ${dl.filename}`)
      const okToast = await waitForToast(page, /已导出 allocations-/, { kind: 'success', timeout: 7000 })
      c.check(/已导出 allocations-/.test(okToast), '重试导出应出现成功 Toast')
      c.equal(diag.pageErrors.length, 0, `导出失败/重试不应有未捕获页面异常：${diag.pageErrors.join(' | ')}`)
      c.note('中断导出接口 → 错误 Toast「无法连接服务，请检查网络或服务状态」（downloadFile 与 api 文案统一），0 下载，列表 20 行/分页状态不变；恢复后重试 → allocations-*.xlsx 下载 + 成功 Toast')
      await context.close()
    }, { severity: 'major', area: 'states', planIds: ['ERR-07'] })
  }, { area: 'states' })
}
