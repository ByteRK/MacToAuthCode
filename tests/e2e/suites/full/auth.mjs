// AUTH — login, route guard, logout, session expiry, unauthenticated API.
import { ADMIN_PASSWORD, ADMIN_USER, WRONG_PASSWORD } from '../../lib/config.mjs'
import { waitForAppReady } from '../../lib/browser.mjs'
import {
  clearToasts, currentPath, fillLogin, loginInputs, loginAndWait, waitForHeading, waitForToast,
} from '../../lib/ui.mjs'
import { openPage } from './common.mjs'

const REMEMBERED_LOGIN_KEY = 'auth-platform:remembered-login'

async function waitLoginPage(page) {
  await page.waitForURL((url) => new URL(url).pathname === '/login', { timeout: 12000 })
  await page.getByRole('heading', { level: 1, name: '登录' }).waitFor({ state: 'visible', timeout: 9000 })
  await waitForAppReady(page, { settleMs: 250 })
}

export async function registerAuth(run, profile) {
  const { baseUrl } = profile
  await run.suite('AUTH', '登录、路由鉴权、退出与会话失效', async (s) => {
    await s.case('AUTH-01', '未登录访问受保护页 → /login?redirect=…，登录页为极简表单且无 skip-link', async (c) => {
      const { context, page, diag } = await openPage(profile, { authed: false })
      c.bindPage(page)
      const checked = []
      const routes = [
        { path: '/logs?search=QA', redirect: '/logs?search=QA' },
        { path: '/allocations', redirect: '/allocations' },
        { path: '/', redirect: null },
      ]
      for (const route of routes) {
        await page.goto(`${baseUrl}${route.path}`, { waitUntil: 'domcontentloaded' })
        await waitLoginPage(page)
        const loc = await currentPath(page)
        c.equal(loc.pathname, '/login', `未登录访问 ${route.path} 应落到 /login`)
        const redirect = new URL(page.url()).searchParams.get('redirect')
        c.equal(redirect, route.redirect, `${route.path} 的 redirect 参数应保留原始目标`)
        c.check(await page.locator('h1').count() === 1, '登录页应恰有一个 h1')
        c.equal((await page.locator('h1').innerText()).trim(), '登录', '登录页 h1 应为“登录”')
        c.check(await page.locator('input[autocomplete="username"]').count() === 1, '应有 autocomplete=username 输入框')
        c.check(await page.locator('input[autocomplete="current-password"]').count() === 1, '应有 autocomplete=current-password 密码框')
        c.check(await page.locator('input[autocomplete="current-password"]').getAttribute('type') === 'password', '密码框初始 type=password')
        c.check(await page.locator('.skip-link').count() === 0, '登录页不应有 skip-link（桌面布局直接表单）')
        c.equal(await page.locator('table').count(), 0, '未登录时不应显示任何数据表')
        c.check(await page.locator('main.login-page').count() === 1, '登录页应有 main.login-page 地标')
        checked.push({ path: route.path, redirect })
      }
      c.check(diag.httpErrors.some((e) => e.status === 401 && e.url.includes('/api/admin/session')), `路由守卫应探测会话并收到 401：${JSON.stringify(diag.httpErrors)}`)
      c.check(diag.pageErrors.length === 0, `未登录跳转不应产生页面异常：${diag.pageErrors.join(' | ')}`)
      await c.screenshot(page, 'auth-01-login', { area: 'desktop' })
      c.evidence('guardedRoutes', checked)
      c.note('未登录访问 /logs、/allocations、/ 均落 /login，deep link 保留 redirect；登录页无 skip-link、无数据表')
      await context.close()
    }, { severity: 'critical', area: 'desktop', planIds: ['AUTH-01'] })

    await s.case('AUTH-02', '空表单/缺字段 inline 校验，焦点落到首个错误字段，不发登录请求', async (c) => {
      const { context, page } = await openPage(profile, { authed: false, path: '/login' })
      c.bindPage(page)
      const inputs = loginInputs(page)
      await inputs.username.waitFor({ state: 'visible' })
      const focus0 = await page.evaluate(() => document.activeElement?.getAttribute('autocomplete') || '')
      c.equal(focus0, 'username', '登录页加载后焦点应位于用户名输入框')
      await inputs.submit.click()
      await page.locator('.login-form .field-error').first().waitFor({ state: 'visible', timeout: 4000 })
      const errors = (await page.locator('.login-form .field-error').allInnerTexts()).map((x) => x.trim())
      c.check(errors.some((e) => e.includes('请输入管理员账号')), `应提示请输入管理员账号：${JSON.stringify(errors)}`)
      c.check(errors.some((e) => e.includes('请输入密码')), `应提示请输入密码：${JSON.stringify(errors)}`)
      const focus1 = await page.evaluate(() => document.activeElement?.getAttribute('autocomplete') || '')
      c.equal(focus1, 'username', '校验失败后焦点应回到用户名输入框')
      c.check(!(await page.evaluate(() => !!document.querySelector('[role="alert"][data-testid="login-error"]'))), '空值校验不应显示服务端错误条')
      await c.screenshot(page, 'auth-02-validation', { area: 'states' })

      await inputs.username.fill(ADMIN_USER)
      await inputs.submit.click()
      await page.waitForTimeout(200)
      const errors2 = (await page.locator('.login-form .field-error').allInnerTexts()).map((x) => x.trim())
      c.check(errors2.some((e) => e.includes('请输入密码')), '只填账号时应仍提示请输入密码')
      c.check(!errors2.some((e) => e.includes('请输入管理员账号')), '已填账号时不应再提示账号为空')
      const focus2 = await page.evaluate(() => document.activeElement?.getAttribute('autocomplete') || '')
      c.equal(focus2, 'current-password', '缺少密码时焦点应落到密码框')
      c.check(!(await page.locator('.toast-viewport .toast-item').count()), '客户端校验不应弹出全局 Toast')
      c.note('空提交 → 两条 inline 错误并聚焦用户名；仅填账号 → 只提示密码并聚焦密码框；无登录请求')
      await context.close()
    }, { severity: 'major', area: 'states', planIds: ['AUTH-02'] })

    await s.case('AUTH-03', '错误密码：401 + inline role=alert“用户名或密码错误”，停留登录页且按钮复位', async (c) => {
      const { context, page, diag } = await openPage(profile, { authed: false, path: '/login' })
      c.bindPage(page)
      await fillLogin(page, { password: WRONG_PASSWORD })
      const alert = page.locator('.login-form [role="alert"]').filter({ hasText: '用户名或密码错误' }).first()
      await alert.waitFor({ state: 'visible', timeout: 8000 })
      c.equal(new URL(page.url()).pathname, '/login', '错误密码不应离开 /login')
      const alertText = (await alert.innerText()).replace(/\s+/g, ' ').trim()
      c.includes(alertText, '用户名或密码错误', 'inline 错误应包含“用户名或密码错误”')
      c.check(diag.httpErrors.some((e) => e.status === 401 && e.url.includes('/api/admin/login')), '应观察到 POST /api/admin/login 返回 401')
      c.equal(await page.locator('.toast-viewport .toast-item').count(), 0, '登录失败应只用 inline 错误，不弹全局 Toast/ElMessage')
      const submit = page.locator('[data-testid="login-submit"]')
      c.check(await submit.isEnabled(), '失败后登录按钮应恢复可用')
      c.check(!(await submit.evaluate((el) => el.classList.contains('is-loading'))), '失败后按钮不应停留在 loading 状态')
      const focusNow = await page.evaluate(() => ({ auto: document.activeElement?.getAttribute('autocomplete') || '', tag: document.activeElement?.tagName || '', cls: String(document.activeElement?.className || '').slice(0, 80) }))
      await c.screenshot(page, 'auth-03-wrong-password', { area: 'states' })
      await clearToasts(page)
      c.equal(focusNow.auto, 'current-password', `失败后焦点应回到密码框便于重试（实际焦点：${JSON.stringify(focusNow)}；疑似 LoginView 在 loading=true/输入 disabled 时调用 focus，随后 loading 才复位 → 焦点落到 body）`)
      c.note('错误密码 → 401 + 表单内 role=alert 提示，无 toast、无跳转，按钮可重试；焦点回密码框失败（真实缺陷）')
      await context.close()
    }, { severity: 'major', area: 'states', planIds: ['AUTH-03'] })

    await s.case('AUTH-04', '正确登录回到 redirect 目标；协议相对 redirect 被拒绝并回总览', async (c) => {
      const { context, page } = await openPage(profile, { authed: false })
      c.bindPage(page)
      await page.goto(`${baseUrl}/allocations?pid=U7H9Vi6d`, { waitUntil: 'domcontentloaded' })
      await waitLoginPage(page)
      const redirect = new URL(page.url()).searchParams.get('redirect')
      c.equal(redirect, '/allocations?pid=U7H9Vi6d', '登录前应记录 redirect')
      await fillLogin(page)
      await page.waitForURL((url) => new URL(url).pathname === '/allocations', { timeout: 12000 })
      await waitForAppReady(page, { settleMs: 500 })
      await waitForHeading(page, '分配记录')
      const loc = await currentPath(page)
      c.equal(new URL(page.url()).searchParams.get('pid'), 'U7H9Vi6d', '登录后应保留 redirect 中的 pid 查询参数')
      c.note(`登录成功回 redirect：${loc.pathname}${loc.search}`)
      await context.close()

      const second = await openPage(profile, { authed: false })
      c.bindPage(second.page)
      await second.page.goto(`${baseUrl}/login?redirect=${encodeURIComponent('//evil.example/steal')}`, { waitUntil: 'domcontentloaded' })
      await waitLoginPage(second.page)
      await loginAndWait(second.page)
      const after = new URL(second.page.url())
      c.equal(after.hostname, '127.0.0.1', '协议相对 redirect 不应把用户带到外部站点')
      c.equal(after.pathname, '/', '非法 redirect 应回退到 /')
      await waitForHeading(second.page, '运行总览')
      c.note('//evil.example 被 safeRedirect 拒绝 → 回总览')
      await second.context.close()
    }, { severity: 'critical', area: 'desktop', planIds: ['AUTH-04'] })

    await s.case('AUTH-05', '已登录刷新保持会话；已登录访问 /login 自动进入 /', async (c) => {
      const { context, page } = await openPage(profile, { path: '/allocations' })
      c.bindPage(page)
      await waitForHeading(page, '分配记录')
      await page.reload({ waitUntil: 'domcontentloaded' })
      await waitForAppReady(page, { settleMs: 500 })
      await waitForHeading(page, '分配记录')
      c.equal(new URL(page.url()).pathname, '/allocations', '刷新后仍应在 /allocations（会话保持）')
      c.check((await page.locator('.el-table__body tbody tr').count()) > 0, '刷新后应重新加载数据行')
      await page.goto(`${baseUrl}/login`, { waitUntil: 'domcontentloaded' })
      await page.waitForURL((url) => new URL(url).pathname === '/', { timeout: 10000 })
      await waitForAppReady(page, { settleMs: 500 })
      await waitForHeading(page, '运行总览')
      c.equal(new URL(page.url()).pathname, '/', '已登录访问 /login 应自动进入 /')
      c.note('刷新保留登录态；已登录访问 /login 自动回总览')
      await context.close()
    }, { severity: 'major', area: 'desktop', planIds: ['AUTH-05'] })

    await s.case('AUTH-06', '退出登录：回 /login、Cookie 失效、受保护页/后退不泄露数据、可重新登录', async (c) => {
      const { context, page, diag } = await openPage(profile, { path: '/allocations' })
      c.bindPage(page)
      await waitForHeading(page, '分配记录')
      await page.locator('#app-sidebar button[aria-label="退出登录"]').first().click()
      await page.waitForURL((url) => new URL(url).pathname === '/login', { timeout: 10000 })
      await page.getByRole('heading', { level: 1, name: '登录' }).waitFor({ state: 'visible', timeout: 8000 })
      await waitForAppReady(page, { settleMs: 250 })
      const overviewRes = await context.request.get(`${baseUrl}/api/admin/overview`)
      c.equal(overviewRes.status(), 401, '退出后 /api/admin/overview 应返回 401')
      c.equal(await page.locator('.el-table').count(), 0, '退出后登录页不应残留表格数据')
      await page.goto(`${baseUrl}/allocations`, { waitUntil: 'domcontentloaded' })
      await waitLoginPage(page)
      c.equal(new URL(page.url()).pathname, '/login', '退出后直接访问 /allocations 应回登录页')
      c.equal(new URL(page.url()).searchParams.get('redirect'), '/allocations', '应记录 redirect=/allocations')
      await page.goBack({ waitUntil: 'domcontentloaded' }).catch(() => {})
      await page.waitForTimeout(900)
      const backLoc = await currentPath(page)
      c.check(backLoc.pathname === '/login' || !(await page.locator('.el-table__body tbody tr').count()), '浏览器后退不应重新展示受保护数据')
      // Note: after goBack we are on the plain /login history entry (no redirect); visit the protected URL again so the guard records redirect=/allocations.
      await page.goto(`${baseUrl}/allocations`, { waitUntil: 'domcontentloaded' })
      await waitLoginPage(page)
      c.equal(new URL(page.url()).searchParams.get('redirect'), '/allocations', '再次访问 /allocations 应记录 redirect=/allocations')
      await c.screenshot(page, 'auth-06-logged-out', { area: 'states' })
      await loginAndWait(page)
      await page.waitForURL((url) => new URL(url).pathname === '/allocations', { timeout: 12000 })
      await waitForAppReady(page, { settleMs: 500 })
      await waitForHeading(page, '分配记录')
      c.check((await page.locator('.el-table__body tbody tr').count()) > 0, '重新登录后应能回到原页面并加载数据')
      c.check(diag.pageErrors.length === 0, `退出/重登不应有页面异常：${diag.pageErrors.join(' | ')}`)
      c.note('退出 → /login；Cookie 失效（401）；直接访问 /allocations 被守卫拦回登录；后退无数据；重访 /allocations→登录带 redirect 重登回原页并加载数据')
      await context.close()
    }, { severity: 'critical', area: 'states', planIds: ['AUTH-06'] })

    await s.case('AUTH-07', '会话失效：清 Cookie 后触发请求 → 全局 Toast“登录已失效，请重新登录” + /login?redirect=current；重登回原页', async (c) => {
      const { context, page, diag } = await openPage(profile, { path: '/allocations?pid=U7H9Vi6d' })
      c.bindPage(page)
      await waitForHeading(page, '分配记录')
      await page.locator('.el-table__body tbody tr').first().waitFor({ timeout: 8000 })
      const before = await currentPath(page)
      await context.clearCookies()
      // Trigger a protected API call from the UI (the page's own refresh action).
      const refresh = page.locator('.page-actions').getByRole('button', { name: '刷新' }).first()
      const fallback = page.getByRole('button', { name: '刷新', exact: true }).first()
      if (await refresh.count()) await refresh.click()
      else await fallback.click()
      await page.waitForURL((url) => new URL(url).pathname === '/login', { timeout: 10000 })
      const toast = await waitForToast(page, '登录已失效，请重新登录', { kind: 'warning', timeout: 8000 })
      c.includes(toast, '登录已失效，请重新登录', '全局 Toast 应提示会话失效')
      const loc = await currentPath(page)
      const redirect = new URL(page.url()).searchParams.get('redirect')
      c.equal(redirect, `${before.pathname}${before.search}`, '会话失效后 redirect 应指回当前页面')
      c.check(diag.httpErrors.some((e) => e.status === 401 && e.url.includes('/api/admin/records/allocations')), '应观察到受保护列表请求返回 401')
      await c.screenshot(page, 'auth-07-session-expired', { area: 'states' })
      await clearToasts(page)
      await fillLogin(page)
      await page.waitForURL((url) => new URL(url).pathname === '/allocations', { timeout: 12000 })
      await waitForAppReady(page, { settleMs: 500 })
      await waitForHeading(page, '分配记录')
      c.equal(new URL(page.url()).searchParams.get('pid'), 'U7H9Vi6d', '重新登录后应回到原查询（含 pid）')
      c.check((await page.locator('.el-table__body tbody tr').count()) > 0, '重新登录后应恢复数据')
      c.note('清 Cookie → 点刷新触发 401 → Toast + /login?redirect=/allocations?pid=U7H9Vi6d → 重登回原页')
      await context.close()
    }, { severity: 'critical', area: 'states', planIds: ['AUTH-07'] })

    await s.case('AUTH-08', '未登录管理 API 全部 401（JSON 错误体、不泄露数据），/healthz 200，设备接口仍公开', async (c) => {
      const { context } = await openPage(profile, { authed: false })
      // Current admin GET endpoints only — legacy compatibility aliases were removed by the 2026-12-24 API cleanup
      // (old allocations/logs/log-archives routes, export template|assigned|logs, singular import routes, pid-remarks export);
      // E2E must not call removed endpoints (authenticated 404 is covered by backend/contract tests).
      const endpoints = [
        '/api/admin/overview', '/api/admin/session', '/api/admin/codes',
        '/api/admin/records/allocations', '/api/admin/records/allocations/facets', '/api/admin/records/logs',
        '/api/admin/records/log-archives', '/api/admin/records/logs/archive-import-rows',
        '/api/admin/record-schema', '/api/admin/import-batches', '/api/admin/import-batches/1/rows',
        '/api/admin/imports/template',
        '/api/admin/exports/allocations', '/api/admin/exports/logs', '/api/admin/exports/assigned', '/api/admin/exports/pid-remarks',
        '/api/admin/pids', '/api/admin/pids/options',
      ]
      const results = []
      for (const path of endpoints) {
        const res = await context.request.get(`${baseUrl}${path}`, { failOnStatusCode: false })
        const text = await res.text()
        let body = null
        try { body = JSON.parse(text) } catch { /* non-json */ }
        results.push({ path, status: res.status(), contentType: res.headers()['content-type'] || '', hasSuccessFalse: body?.success === false })
        c.equal(res.status(), 401, `未登录 GET ${path} 应返回 401`)
        c.check(/application\/json/.test(res.headers()['content-type'] || ''), `${path} 401 应为 JSON 响应`)
        c.check(body?.success === false, `${path} 401 响应体应包含 success:false`)
        c.check(!text.includes('sng6JbbPxR2k') && !text.includes('"items"'), `${path} 401 不应泄露数据`)
      }
      // POST import endpoints (renamed to /api/admin/imports*): unauthenticated → 401 as well.
      const postEndpoints = ['/api/admin/imports/preview', '/api/admin/imports']
      const postResults = []
      for (const path of postEndpoints) {
        const res = await context.request.post(`${baseUrl}${path}`, { failOnStatusCode: false, multipart: { sourceBatch: 'QA-UNAUTH', defaultPid: '' } })
        const text = await res.text()
        let body = null
        try { body = JSON.parse(text) } catch { /* non-json */ }
        postResults.push({ path, method: 'POST', status: res.status(), hasSuccessFalse: body?.success === false })
        c.equal(res.status(), 401, `未登录 POST ${path} 应返回 401（鉴权先于参数校验）`)
        c.check(body?.success === false, `${path} 401 响应体应包含 success:false`)
      }
      const health = await context.request.get(`${baseUrl}/healthz`)
      c.equal(health.status(), 200, '/healthz 应公开可访问')
      c.equal((await health.json()).success, true, '/healthz 应返回 success:true')
      const device = await context.request.post(`${baseUrl}/api/device/authorize`, { data: { mac: 'not-a-mac', pid: 'X' }, failOnStatusCode: false })
      c.equal(device.status(), 400, '设备接口应保持公开并由自身校验参数（非法 MAC → 400，而非 401）')
      c.evidence('unauthenticatedApi', { get: results, post: postResults })
      c.note(`${endpoints.length} 个当前管理 GET 全部 401 且不泄露数据（含新路径 records/log-archives、exports/assigned、exports/pid-remarks、imports/template）；POST imports/preview 与 imports 未登录 401；/healthz 200；设备接口未受管理鉴权影响`)
      await context.close()
    }, { severity: 'critical', area: 'states', planIds: ['AUTH-08'] })

    await s.case('AUTH-09', '记住账号和密码：勾选登录后下次自动填入，取消勾选立即清除', async (c) => {
      const { context, page } = await openPage(profile, { authed: false, path: '/login' })
      c.bindPage(page)
      await waitLoginPage(page)
      const remember = page.getByRole('checkbox', { name: '记住账号和密码' })
      c.equal(await remember.count(), 1, '登录页应提供可访问名称为「记住账号和密码」的复选框')
      c.equal(await remember.isChecked(), false, '首次进入登录页时复选框应默认未勾选')
      c.equal(
        await page.evaluate((key) => localStorage.getItem(key), REMEMBERED_LOGIN_KEY),
        null,
        '未勾选时不应保存账号或密码',
      )

      await page.locator('[data-testid="login-remember"]').click()
      c.equal(await remember.isChecked(), true, '点击后应勾选记住账号和密码')
      await fillLogin(page, { password: WRONG_PASSWORD })
      await page.locator('.login-form [role="alert"]').filter({ hasText: '用户名或密码错误' }).first().waitFor({ state: 'visible', timeout: 8000 })
      c.equal(
        await page.evaluate((key) => localStorage.getItem(key), REMEMBERED_LOGIN_KEY),
        null,
        '登录失败时不应写入账号或密码',
      )

      await fillLogin(page)
      await page.waitForURL((url) => new URL(url).pathname !== '/login', { timeout: 12000 })
      await waitForAppReady(page, { settleMs: 450 })
      const saved = await page.evaluate((key) => JSON.parse(localStorage.getItem(key) || 'null'), REMEMBERED_LOGIN_KEY)
      c.check(saved?.username === ADMIN_USER, '登录成功后应保存账号')
      c.check(saved?.password === ADMIN_PASSWORD, '登录成功后应保存密码')

      await page.locator('#app-sidebar button[aria-label="退出登录"]').first().click()
      await waitLoginPage(page)
      const returnedRemember = page.getByRole('checkbox', { name: '记住账号和密码' })
      c.equal(await returnedRemember.isChecked(), true, '退出后再次进入登录页应保持勾选')
      const returnedInputs = loginInputs(page)
      c.check((await returnedInputs.username.inputValue()) === ADMIN_USER, '退出后应自动填入账号')
      c.check((await returnedInputs.password.inputValue()) === ADMIN_PASSWORD, '退出后应自动填入密码')
      c.equal(await returnedInputs.password.getAttribute('type'), 'password', '自动填入后密码仍应隐藏')
      await c.screenshot(page, 'auth-09-login-autofilled', { area: 'states' })

      const savedState = await context.storageState()
      await context.close()
      const nextSession = await openPage(profile, {
        authed: false,
        storageState: { ...savedState, cookies: [] },
        path: '/login',
      })
      c.bindPage(nextSession.page)
      await waitLoginPage(nextSession.page)
      const nextRemember = nextSession.page.getByRole('checkbox', { name: '记住账号和密码' })
      c.equal(await nextRemember.isChecked(), true, '新的浏览器会话应保持勾选')
      const nextInputs = loginInputs(nextSession.page)
      c.check((await nextInputs.username.inputValue()) === ADMIN_USER, '新的浏览器会话应自动填入账号')
      c.check((await nextInputs.password.inputValue()) === ADMIN_PASSWORD, '新的浏览器会话应自动填入密码')

      await nextSession.page.locator('[data-testid="login-remember"]').click()
      c.equal(await nextRemember.isChecked(), false, '再次点击应取消勾选')
      c.equal(
        await nextSession.page.evaluate((key) => localStorage.getItem(key), REMEMBERED_LOGIN_KEY),
        null,
        '取消勾选后应立即清除已保存的账号和密码',
      )
      await fillLogin(nextSession.page)
      await nextSession.page.waitForURL((url) => new URL(url).pathname !== '/login', { timeout: 12000 })
      await waitForAppReady(nextSession.page, { settleMs: 450 })
      await nextSession.page.locator('#app-sidebar button[aria-label="退出登录"]').first().click()
      await waitLoginPage(nextSession.page)
      c.equal(await nextSession.page.getByRole('checkbox', { name: '记住账号和密码' }).isChecked(), false, '取消勾选登录后再次进入不应再勾选')
      c.equal(await loginInputs(nextSession.page).username.inputValue(), '', '取消勾选登录后再次进入不应自动填入账号')
      c.equal(await loginInputs(nextSession.page).password.inputValue(), '', '取消勾选登录后再次进入不应自动填入密码')
      await nextSession.context.close()
      c.note('勾选后仅在登录成功时保存账号和密码，登录失败不写入；退出与新的浏览器会话自动填入；取消勾选立即清除，登录后再次进入保持空白。凭据仅保存在当前浏览器 localStorage。')
    }, { severity: 'major', area: 'states', planIds: ['AUTH-09'] })
  }, { area: 'desktop' })
}
