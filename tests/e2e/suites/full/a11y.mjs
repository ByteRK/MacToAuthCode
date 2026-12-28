// A11Y — 跳过链接、Tab 顺序、Enter/Esc、焦点可见、焦点陷阱、`/` 搜索快捷键、axe 扫描、名称/语义审计、移动键盘与触控目标。
import { activeElementInfo, focusableElements, nameAudit, runAxe } from '../../lib/a11y.mjs'
import { checkHorizontalOverflow } from '../../lib/browser.mjs'
import {
  clearToasts, navTo, openMobileNav, resetFilters, waitDialogClosed, waitDrawerClosed,
  waitForDrawer, waitForHeading, waitTableSettled, SEL, NAV_LABELS,
} from '../../lib/ui.mjs'
import { openPage, focusIndicator } from './common.mjs'

async function allocReady(profile, opts = {}) {
  const o = await openPage(profile, { path: '/allocations', ...opts })
  await waitForHeading(o.page, '分配记录')
  await o.page.locator('.el-table__body tbody tr, .record-card').first().waitFor({ state: 'visible', timeout: 10000 })
  await waitTableSettled(o.page)
  await o.page.waitForTimeout(220)
  return o
}

export async function registerA11y(run, profile) {
  const { baseUrl } = profile
  await run.suite('A11Y', '键盘可达与可访问性：skip-link、Tab 顺序、Enter/Esc、焦点可见/陷阱、/ 快捷键、axe、名称语义、移动端', async (s) => {
    await s.case('A11Y-01', '跳过链接：受保护页首 Tab 聚焦 .skip-link（文案/可见/焦点环）→ Enter 聚焦 #main-content → 再 Tab 进入主内容', async (c) => {
      const { context, page } = await allocReady(profile)
      c.bindPage(page)
      const focused0 = await page.evaluate(() => document.activeElement?.tagName)
      c.check(['BODY', 'HTML', undefined].includes(focused0), `加载后焦点应在 body（实际 ${focused0}）`)
      await page.keyboard.press('Tab')
      await page.waitForTimeout(160)
      const info = await activeElementInfo(page)
      c.equal(info.tag, 'a', '首个 Tab 应聚焦链接（skip-link）')
      c.equal(info.text, '跳到主要内容', 'skip-link 文案应为「跳到主要内容」')
      c.check(info.focusVisible === true, 'skip-link 键盘聚焦时应命中 :focus-visible')
      const ind = await focusIndicator(page)
      c.check(ind.ok, `skip-link 聚焦应有可见焦点环：${JSON.stringify(ind)}`)
      const box = await page.locator('.skip-link').boundingBox()
      c.check(box && box.y >= 0 && box.y + box.height <= 1000 && box.x >= 0, `skip-link 聚焦后应出现在视口内：${JSON.stringify(box)}`)
      await c.screenshot(page, 'a11y-01-skip-link', { area: 'states' })
      const pathBefore = new URL(page.url()).pathname
      await page.keyboard.press('Enter')
      await page.waitForTimeout(450)
      const afterEnter = await activeElementInfo(page)
      c.equal(afterEnter.id, 'main-content', 'Enter 后焦点应移动到 #main-content')
      c.equal(afterEnter.tag, 'main', '主内容地标应为 <main>')
      c.equal(new URL(page.url()).pathname, pathBefore, '跳过导航不应离开当前路由')
      await page.keyboard.press('Tab')
      await page.waitForTimeout(160)
      const afterTab = await page.evaluate(() => ({
        insideMain: !!document.activeElement?.closest('#main-content'),
        tag: document.activeElement?.tagName?.toLowerCase(),
        name: document.activeElement?.getAttribute('aria-label') || document.activeElement?.innerText || document.activeElement?.getAttribute('placeholder') || '',
      }))
      c.check(afterTab.insideMain, `跳到主内容后再 Tab 应进入主内容内的控件：${JSON.stringify(afterTab)}`)
      c.check(afterTab.tag !== 'a' || !String(afterTab.name).includes('跳到主要内容'), '再 Tab 不应仍停留在 skip-link')
      c.evidence('skipLink', { info, indicator: ind, box, afterEnter, afterTab })
      c.note('首 Tab → .skip-link（可见、焦点环、进入视口）；Enter → #main-content 聚焦；再 Tab → 主内容内首个控件；路由不变')
      await context.close()
    }, { severity: 'critical', area: 'states', planIds: ['A11Y-01'] })

    await s.case('A11Y-02', '登录页纯键盘：初始焦点用户名 → Tab 密码 → Tab 显示密码（Space 切换）→ Tab 记住账号 → Tab 登录按钮；各步焦点可见；在密码框按 Enter 完成登录', async (c) => {
      const { context, page } = await openPage(profile, { authed: false, path: '/login' })
      c.bindPage(page)
      await page.waitForTimeout(350)
      const steps = []
      const snap = async (label) => {
        const info = await activeElementInfo(page)
        const ind = await focusIndicator(page)
        steps.push({ label, tag: info.tag, name: info.name, type: info.type, focusVisible: info.focusVisible, indicator: ind.via, ok: ind.ok })
        return { info, ind }
      }
      let { info, ind } = await snap('initial')
      c.equal(info.tag, 'input', '登录页加载后焦点应在输入框')
      c.equal(info.name, '管理员账号', '初始焦点应在管理员账号输入框（label 关联）')
      c.check(ind.ok, `初始输入框应有可见焦点指示：${JSON.stringify(ind)}`)
      await page.keyboard.type('admin', { delay: 8 })
      c.equal(await page.locator('input[autocomplete="username"]').inputValue(), 'admin', '键盘输入账号应生效')
      await page.keyboard.press('Tab')
      await page.waitForTimeout(120)
      ;({ info, ind } = await snap('password'))
      c.equal(info.name, '密码', 'Tab 应到密码输入框（label 关联）')
      c.equal(info.type, 'password', '密码框 type=password')
      c.check(ind.ok, `密码输入框应有可见焦点指示：${JSON.stringify(ind)}`)
      await page.keyboard.type('Qa-Login-Only-2026!', { delay: 5 })
      await page.keyboard.press('Tab')
      await page.waitForTimeout(120)
      ;({ info, ind } = await snap('eye'))
      c.equal(info.name, '显示密码', 'Tab 应到「显示密码」按钮（aria-label）')
      c.check(ind.ok, `显示密码按钮应有可见焦点环：${JSON.stringify(ind)}`)
      await page.keyboard.press('Space')
      await page.waitForTimeout(200)
      c.equal(await page.locator('input[autocomplete="current-password"]').getAttribute('type'), 'text', 'Space 后密码应可见（type=text）')
      c.equal(await page.locator('button[aria-label="隐藏密码"]').count(), 1, '切换后按钮 aria-label 应为「隐藏密码」')
      await page.keyboard.press('Tab')
      await page.waitForTimeout(120)
      ;({ info, ind } = await snap('remember'))
      c.equal(info.tag, 'input', 'Tab 应到记住账号和密码复选框')
      c.equal(info.type, 'checkbox', '记住选项应为复选框')
      c.equal(info.name, '记住账号和密码', '记住选项应有可访问名称')
      c.check(ind.ok, `记住账号复选框应有可见焦点环：${JSON.stringify(ind)}`)
      await page.keyboard.press('Tab')
      await page.waitForTimeout(120)
      ;({ info, ind } = await snap('submit'))
      c.equal(info.tag, 'button', 'Tab 应到登录按钮')
      c.includes(info.name, '登录', '焦点应在「登录」提交按钮')
      c.check(ind.ok, `登录按钮应有可见焦点环：${JSON.stringify(ind)}`)
      // Shift+Tab back to password and submit with Enter.
      await page.keyboard.press('Shift+Tab')
      await page.keyboard.press('Shift+Tab')
      await page.keyboard.press('Shift+Tab')
      await page.waitForTimeout(130)
      const back = await activeElementInfo(page)
      c.equal(back.tag, 'input', 'Shift+Tab×3 应回到密码输入框')
      c.equal(back.name, '密码', 'Shift+Tab×3 后焦点应为密码框')
      await page.keyboard.press('Enter')
      await page.waitForURL((url) => new URL(url).pathname !== '/login', { timeout: 12000 })
      await page.getByRole('heading', { level: 1, name: '运行总览' }).waitFor({ state: 'visible', timeout: 10000 })
      c.equal(new URL(page.url()).pathname, '/', '密码框 Enter 应完成登录并进入总览')
      c.evidence('tabTrace', steps)
      c.note(`登录页纯键盘：初始聚焦账号 → Tab 密码 → Tab 显示密码(Space→type=text) → Tab 记住账号 → Tab 登录按钮；各步焦点可见（${steps.map((x) => x.indicator).join('/')}）；Shift+Tab×3 + Enter 成功登录`)
      await context.close()
    }, { severity: 'critical', area: 'states', planIds: ['A11Y-02'] })

    await s.case('A11Y-03', '受保护页 Tab 顺序与可访问名称：skip → 品牌 → 9 导航 → 退出；搜索/筛选/操作/分页均有名称；无正 tabindex', async (c) => {
      const { context, page } = await allocReady(profile)
      c.bindPage(page)
      const focusables = await focusableElements(page)
      const names = focusables.map((f) => f.name)
      c.equal(names[0], '跳到主要内容', '可聚焦顺序首位应为 skip-link')
      c.equal(names[1], '授权码平台首页', '第二位应为品牌首页链接')
      c.equal(JSON.stringify(names.slice(2, 11)), JSON.stringify(NAV_LABELS), '随后 9 项应为侧栏导航（按约定顺序）')
      c.includes(names[11] || '', '退出登录', '第 12 位应为退出登录按钮')
      for (const expected of ['导出当前', '刷新', '搜索', 'PID', '批次']) {
        c.check(names.some((n) => n === expected || (expected === '刷新' && n.includes('刷新')) || (expected === '搜索' && n.includes('搜索'))), `可聚焦控件应包含「${expected}」：${JSON.stringify(names.slice(0, 30))}`)
      }
      c.check(names.some((n) => n.includes('查看') && n.includes('详情')), '表格行「详情」按钮应可聚焦且有可访问名称')
      c.check(names.some((n) => /上一页|下一页|next|prev/i.test(n)), '分页控件应有可访问名称')
      const positiveTabindex = await page.evaluate(() => [...document.querySelectorAll('[tabindex]')].filter((el) => Number(el.getAttribute('tabindex')) > 0).length)
      c.equal(positiveTabindex, 0, '不应使用正 tabindex（保持自然 DOM 顺序）')
      const audit = await nameAudit(page)
      const nonCheckbox = audit.unlabelledInputs.filter((x) => x.type !== 'checkbox')
      const unnamedCheckbox = audit.unlabelledInputs.filter((x) => x.type === 'checkbox')
      // Attach evidence BEFORE assertions so a failure still carries the full audit (incl. inPagination flag).
      c.evidence('focusOrder', focusables.slice(0, 26).map((f) => `${f.tag}:${f.name}`))
      c.evidence('nameAudit', { counts: audit.counts, unnamedButtons: audit.unnamedButtons, nonCheckbox, unnamedCheckboxCount: unnamedCheckbox.length })
      c.equal(audit.htmlLang, 'zh-CN', 'html lang 应为 zh-CN')
      c.equal(JSON.stringify(audit.h1), JSON.stringify(['分配记录']), '应恰有一个 h1「分配记录」')
      c.equal(audit.unnamedButtons.length, 0, `不应存在无可访问名称的按钮/链接：${JSON.stringify(audit.unnamedButtons)}`)
      c.equal(audit.imgsWithoutAlt.length, 0, '不应存在缺少 alt 的图片')
      const paginationUnnamed = nonCheckbox.filter((x) => x.inPagination)
      c.equal(nonCheckbox.length, 0, `文本/筛选输入框均应有可访问名称。${paginationUnnamed.length ? '根因：AppPagination 分页条内「每页条数」el-select 的 input.el-select__input 无 aria-label（筛选区的 PID/批次 已有 aria-label）' : ''}；缺名项：${JSON.stringify(nonCheckbox)}`)
      if (unnamedCheckbox.length) {
        c.warn(`发现 ${unnamedCheckbox.length} 个无名称复选框（表格选择列）：${JSON.stringify(unnamedCheckbox.slice(0, 3))}`)
        run.defect({
          id: 'DEF-A11Y-CHECKBOX-NAME', title: '分配记录表格选择复选框缺少可访问名称', severity: 'minor', caseId: 'A11Y-03', area: 'desktop',
          expected: '表头全选与行选择复选框应有 aria-label 或 label 文本', actual: `${unnamedCheckbox.length} 个 checkbox 缺少可访问名称`,
          reproduction: '打开 /allocations，Tab 或使用读屏浏览表格选择列', evidence: ['artifacts/a11y/allocations.json'],
        })
      }
      c.note(`Tab 顺序：skip → 品牌 → 9 导航 → 退出登录 → 页面操作/筛选/表格/分页；搜索/PID/批次/行详情/分页均有名称；无正 tabindex；按钮/图片命名通过${unnamedCheckbox.length ? `；${unnamedCheckbox.length} 个选择复选框无名称（记 minor 缺陷）` : ''}`)
      await context.close()
    }, { severity: 'major', area: 'desktop', planIds: ['A11Y-03'] })

    await s.case('A11Y-04', '`/` 聚焦搜索：分配/操作页生效且不输入字符；输入框内不劫持；抽屉/移动抽屉打开时不劫持；键盘搜索生效', async (c) => {
      const { context, page } = await allocReady(profile)
      c.bindPage(page)
      const searchSel = `${SEL.filters} input`
      const focusedSearch = () => page.evaluate(() => document.activeElement === document.querySelector('.record-filters input'))
      // Focus a non-editable element then press '/'.
      await page.locator('h1').first().click()
      const guardInfo = await page.evaluate(() => ({
        openDrawers: document.querySelectorAll('.app-drawer.open, .el-drawer.open').length,
        drawers: [...document.querySelectorAll('.el-drawer')].map((el) => ({ cls: String(el.className || '').slice(0, 60), display: getComputedStyle(el).display, open: el.classList.contains('open'), w: Math.round(el.getBoundingClientRect().width), h: Math.round(el.getBoundingClientRect().height) })),
        overlays: [...document.querySelectorAll('.el-overlay')].map((el) => ({ cls: String(el.className || '').slice(0, 60), display: getComputedStyle(el).display })),
        navOpen: !!document.querySelector('.app-shell.nav-open'),
        active: document.activeElement?.tagName || '',
      }))
      c.evidence('slashGuardStateBefore', guardInfo)
      await page.keyboard.press('/')
      await page.waitForTimeout(200)
      const slashFocused = await focusedSearch()
      c.check(slashFocused, `在页面空白/标题处按 / 应聚焦分配记录搜索框。根因线索：RecordFilters 守卫用 querySelector('.el-overlay, .el-drawer, .app-shell.nav-open') 判弹层，但页面初始即渲染了隐藏的 el-drawer/el-overlay（无 .open、display:none/0×0）→ 被误判为弹层打开而直接 return。当前状态：${JSON.stringify(guardInfo)}`)
      c.equal(await page.locator(searchSel).first().inputValue(), '', '按 / 不应把 / 输入搜索框')
      // Typing '/' inside the search box must insert a slash (not be hijacked).
      await page.keyboard.type('/')
      c.equal(await page.locator(searchSel).first().inputValue(), '/', '搜索框内输入 / 应正常写入字符')
      await page.locator(searchSel).first().fill('')
      // Keyboard search: unique DID (snyHPH3Vc2V1), Enter → 1 row. (sng6JbbPxR2k exists under two PIDs → 2 rows.)
      await page.keyboard.type('snyHPH3Vc2V1')
      await page.keyboard.press('Enter')
      await page.waitForTimeout(900)
      await waitTableSettled(page)
      c.equal(await page.locator('.el-table__body tbody tr').count(), 1, '键盘输入唯一 DID + Enter 应筛选到 1 行')
      await resetFilters(page, { kind: 'allocations' })
      // Drawer open: '/' must not hijack focus to background search.
      await page.locator('.el-table__body tbody tr').first().locator('.row-action').first().click()
      const drawer = await waitForDrawer(page, { title: '分配详情' })
      const beforeSlash = await activeElementInfo(page)
      await page.keyboard.press('/')
      await page.waitForTimeout(200)
      const during = await activeElementInfo(page)
      c.equal(await focusedSearch(), false, '抽屉打开时按 / 不应聚焦背景搜索框')
      c.check(!!(await page.evaluate(() => document.activeElement?.closest('.el-drawer'))), '抽屉打开时按 / 后焦点应仍在抽屉内')
      c.evidence('drawerSlash', { before: beforeSlash.name, after: during.name })
      await page.keyboard.press('Escape')
      await waitDrawerClosed(page)
      await page.keyboard.press('/')
      await page.waitForTimeout(200)
      c.equal(await focusedSearch(), true, '关闭抽屉后按 / 应恢复聚焦搜索框')

      // Logs page search shortcut + keyboard search.
      await page.goto(`${baseUrl}/logs`, { waitUntil: 'domcontentloaded' })
      await waitForHeading(page, '操作记录')
      await waitTableSettled(page)
      await page.locator('h1').first().click()
      await page.keyboard.press('/')
      await page.waitForTimeout(200)
      const logsSearch = await page.evaluate(() => document.activeElement === document.querySelector('.record-filters input'))
      c.equal(logsSearch, true, '操作记录页按 / 应聚焦搜索框')
      await page.keyboard.type('AA:BB:CC:DD:EE:FF')
      await page.keyboard.press('Enter')
      await page.waitForTimeout(950)
      c.equal(await page.locator('.el-table__body tbody tr').count(), 3, '操作记录键盘输入 MAC + Enter 应筛选到 3 行')
      await context.close()

      // Mobile: nav-open blocks the shortcut; after closing it works.
      const mobile = await allocReady(profile, { viewport: 'mobile' })
      c.bindPage(mobile.page)
      await openMobileNav(mobile.page)
      await mobile.page.keyboard.press('/')
      await mobile.page.waitForTimeout(200)
      const inSidebar = await mobile.page.evaluate(() => !!document.activeElement?.closest('#app-sidebar'))
      const focusedMobileSearch = await mobile.page.evaluate(() => document.activeElement === document.querySelector('.record-filters input'))
      c.check(!focusedMobileSearch, '移动抽屉打开时按 / 不应聚焦背景搜索框')
      c.check(inSidebar, '移动抽屉打开时按 / 后焦点应仍在侧栏内')
      await mobile.page.keyboard.press('Escape')
      await mobile.page.waitForTimeout(400)
      await mobile.page.keyboard.press('/')
      await mobile.page.waitForTimeout(250)
      c.equal(await mobile.page.evaluate(() => document.activeElement === document.querySelector('.record-filters input')), true, '移动抽屉关闭后按 / 应聚焦搜索框')
      await mobile.context.close()
      c.note('`/`：分配/操作/移动端均聚焦搜索且不写入字符；输入框内正常输入 /；抽屉/移动抽屉打开不劫持；键盘输入+Enter 搜索 1 行/3 行生效；关抽屉后恢复')
    }, { severity: 'major', area: 'desktop', planIds: ['A11Y-04'] })

    await s.case('A11Y-05', 'Esc 关闭详情抽屉/批次抽屉/审计抽屉/新增对话框，并检查焦点归还触发控件', async (c) => {
      const { context, page } = await allocReady(profile)
      c.bindPage(page)
      // Allocation detail drawer.
      const allocTrigger = page.locator('.el-table__body tbody tr').first().locator('.row-action').first()
      const allocLabel = await allocTrigger.getAttribute('aria-label')
      await allocTrigger.click()
      await waitForDrawer(page, { title: '分配详情' })
      await page.keyboard.press('Escape')
      await waitDrawerClosed(page)
      let a = await activeElementInfo(page)
      c.check(a.name === allocLabel || String(a.text).includes('详情'), `分配详情 Esc 后焦点应回触发按钮（${allocLabel}），实际 ${JSON.stringify(a)}`)

      // Logs audit drawer.
      await navTo(page, '操作记录', { expectHeading: '操作记录' })
      await page.locator('.el-table__body tbody tr').first().waitFor({ state: 'visible', timeout: 10000 })
      await waitTableSettled(page)
      const auditTrigger = page.locator('.el-table__body tbody tr').first().locator('.row-action').first()
      const auditLabel = await auditTrigger.getAttribute('aria-label')
      await auditTrigger.click()
      await waitForDrawer(page, { title: '操作详情' })
      await page.keyboard.press('Escape')
      await waitDrawerClosed(page)
      a = await activeElementInfo(page)
      c.check(a.name === auditLabel || String(a.text).includes('详情'), `操作详情 Esc 后焦点应回触发按钮（${auditLabel}），实际 ${JSON.stringify(a)}`)

      // Inventory create dialog.
      await navTo(page, '授权码管理', { expectHeading: '授权码管理' })
      await waitTableSettled(page)
      const createBtn = page.locator('[data-testid="inventory-create"]')
      await createBtn.click()
      const dialog = page.locator('.app-dialog:visible, .el-dialog:visible').first()
      await dialog.waitFor({ state: 'visible', timeout: 8000 })
      await page.waitForTimeout(350)
      c.equal((await dialog.locator('h2').first().innerText()).trim(), '新增授权码', '对话框标题应为「新增授权码」')
      const insideDialog = await activeElementInfo(page)
      c.check(insideDialog.inDialog, `打开新增对话框后焦点应进入对话框，实际 ${JSON.stringify(insideDialog)}`)
      await page.keyboard.press('Escape')
      await waitDialogClosed(page)
      c.equal(await page.locator('.app-dialog:visible, .el-dialog:visible').count(), 0, 'Esc 后新增对话框应关闭')
      await page.waitForTimeout(300)
      a = await activeElementInfo(page)
      c.check(String(a.name).includes('新增授权码') || String(a.text).includes('新增授权码'), `新增对话框 Esc 后焦点应回「新增授权码」按钮，实际 ${JSON.stringify(a)}`)
      c.evidence('focusReturns', { alloc: allocLabel, audit: auditLabel, dialogAfter: a })
      c.note('Esc：分配详情抽屉 → 焦点回「查看…详情」；操作详情抽屉 → 焦点回触发；新增授权码对话框 → 焦点回「新增授权码」')
      await context.close()
    }, { severity: 'critical', area: 'states', planIds: ['A11Y-05'] })

    await s.case('A11Y-06', '焦点陷阱：表格详情抽屉与新增授权码对话框内 Tab / Shift+Tab 循环不逃逸到背景，关闭后恢复自由导航', async (c) => {
      const { context, page } = await allocReady(profile)
      c.bindPage(page)
      await page.locator('.el-table__body tbody tr').first().locator('.row-action').first().click()
      const drawer = await waitForDrawer(page, { title: '分配详情' })
      const inDrawer = () => page.evaluate(() => !!document.activeElement?.closest('.el-drawer, .app-drawer'))
      await page.waitForTimeout(250)
      let escapedAt = null
      const drawerTrace = []
      for (let i = 0; i < 14; i += 1) {
        await page.keyboard.press('Tab')
        await page.waitForTimeout(55)
        const ok = await inDrawer()
        const info = await activeElementInfo(page)
        drawerTrace.push(info.name || info.tag)
        if (!ok && escapedAt === null) escapedAt = { step: i + 1, info }
      }
      for (let i = 0; i < 4; i += 1) {
        await page.keyboard.press('Shift+Tab')
        await page.waitForTimeout(55)
        if (!(await inDrawer()) && escapedAt === null) escapedAt = { step: `shift-${i + 1}`, info: await activeElementInfo(page) }
      }
      c.check(escapedAt === null, `抽屉内 Tab/Shift+Tab 不应逃逸到背景：${JSON.stringify(escapedAt)}`)
      c.check(drawerTrace.some((n) => n && String(n).length > 0), 'Tab 应在抽屉内的控件间移动')
      await page.keyboard.press('Escape')
      await waitDrawerClosed(page)
      await page.keyboard.press('Tab')
      await page.waitForTimeout(100)
      c.equal(await page.evaluate(() => !!document.activeElement?.closest('.el-drawer, .app-drawer')), false, '抽屉关闭后 Tab 应回到页面自由导航')

      // Dialog focus trap.
      await navTo(page, '授权码管理', { expectHeading: '授权码管理' })
      await waitTableSettled(page)
      await page.locator('[data-testid="inventory-create"]').click()
      await page.locator('.app-dialog:visible, .el-dialog:visible').first().waitFor({ state: 'visible', timeout: 8000 })
      await page.waitForTimeout(350)
      const inDialog = () => page.evaluate(() => !!document.activeElement?.closest('.el-dialog, .app-dialog, [role="dialog"]'))
      let dialogEscaped = null
      const dialogTrace = []
      for (let i = 0; i < 14; i += 1) {
        await page.keyboard.press('Tab')
        await page.waitForTimeout(55)
        const ok = await inDialog()
        const info = await activeElementInfo(page)
        dialogTrace.push(info.name || info.tag)
        if (!ok && dialogEscaped === null) dialogEscaped = { step: i + 1, info }
      }
      c.check(dialogEscaped === null, `对话框内 Tab 不应逃逸到背景：${JSON.stringify(dialogEscaped)}`)
      await page.keyboard.press('Escape')
      await waitDialogClosed(page)
      c.evidence('traps', { drawerTrace, dialogTrace })
      c.note('抽屉 14 次 Tab + 4 次 Shift+Tab 均在抽屉内；新增对话框 14 次 Tab 均在对话框内；Esc 关闭后 Tab 回到页面')
      await context.close()
    }, { severity: 'major', area: 'states', planIds: ['A11Y-06'] })

    await s.case('A11Y-07', 'axe-core 扫描（登录/总览/分配记录/操作记录/批量导入）：无 critical/serious 违规，结果落 artifacts/a11y/*.json', async (c) => {
      const targets = [
        { name: 'login', path: '/login', auth: false, heading: null },
        { name: 'overview', path: '/', auth: true, heading: '运行总览' },
        { name: 'allocations', path: '/allocations', auth: true, heading: '分配记录', rows: true },
        { name: 'logs', path: '/logs', auth: true, heading: '操作记录', rows: true },
        { name: 'import', path: '/import', auth: true, heading: '批量导入' },
      ]
      const summaries = []
      const bad = []
      for (const t of targets) {
        const o = await openPage(profile, { authed: t.auth, path: t.path })
        if (t.heading) await waitForHeading(o.page, t.heading)
        if (t.rows) {
          await o.page.locator('.el-table__body tbody tr').first().waitFor({ state: 'visible', timeout: 10000 }).catch(() => {})
          await waitTableSettled(o.page)
        }
        await o.page.waitForTimeout(550)
        const res = await runAxe(o.page, t.name)
        c.check(!res.error, `${t.name}：axe 运行不应报错（${res.error || ''}）`)
        summaries.push({ name: t.name, violationCount: res.violationCount, critical: res.criticalCount, serious: res.seriousCount, moderate: res.moderateCount, minor: res.minorCount, incomplete: res.incompleteCount, passes: res.passesCount, violations: res.violations, file: res.file })
        if (res.criticalCount > 0 || res.seriousCount > 0) {
          bad.push({ page: t.name, violations: res.violations.filter((v) => ['critical', 'serious'].includes(v.impact)).map((v) => ({ id: v.id, impact: v.impact, help: v.help, nodeCount: v.nodeCount, targets: v.targets.slice(0, 3) })) })
        }
        await o.context.close()
      }
      c.evidence('axe', summaries)
      c.check(bad.length === 0, `axe 不应有 critical/serious 违规：${JSON.stringify(bad, null, 1).slice(0, 1800)}`)
      for (const item of summaries) {
        if (item.moderateCount || item.minorCount) c.warn(`${item.name}：moderate=${item.moderateCount} minor=${item.minorCount}（详见 ${item.file}）：${item.violations.filter((v) => ['moderate', 'minor'].includes(v.impact)).map((v) => v.id).join(', ')}`)
      }
      c.note(`axe 扫描 5 页（${summaries.map((x) => `${x.name}:${x.critical}/${x.serious}`).join(' ')} 为 critical/serious）；无严重违规；较轻项见 artifacts/a11y/*.json 与 warnings`)
    }, { severity: 'major', area: 'states', planIds: ['A11Y-07'] })

    await s.case('A11Y-08', '语义/名称审计（登录/总览/分配/操作/导入/授权码/PID）：lang、唯一 h1、按钮/输入/图片可访问名称', async (c) => {
      const pages = [
        { name: 'login', path: '/login', auth: false, heading: null },
        { name: 'overview', path: '/', auth: true, heading: '运行总览' },
        { name: 'allocations', path: '/allocations', auth: true, heading: '分配记录', rows: true },
        { name: 'logs', path: '/logs', auth: true, heading: '操作记录', rows: true },
        { name: 'import', path: '/import', auth: true, heading: '批量导入' },
        { name: 'inventory', path: '/inventory', auth: true, heading: '授权码管理', rows: true },
        { name: 'pids', path: '/pids', auth: true, heading: 'PID 清单', rows: true },
      ]
      const audits = []
      const problems = []
      const checkboxIssues = []
      for (const p of pages) {
        const o = await openPage(profile, { authed: p.auth, path: p.path })
        if (p.heading) await waitForHeading(o.page, p.heading)
        if (p.rows) {
          await o.page.locator('.el-table__body tbody tr, .record-card, .pids-cards .record-card').first().waitFor({ state: 'visible', timeout: 10000 }).catch(() => {})
          await waitTableSettled(o.page)
        }
        await o.page.waitForTimeout(450)
        const audit = await nameAudit(o.page)
        const nonCheckbox = audit.unlabelledInputs.filter((x) => x.type !== 'checkbox')
        const checkboxes = audit.unlabelledInputs.filter((x) => x.type === 'checkbox')
        audits.push({ page: p.name, lang: audit.htmlLang, h1: audit.h1, counts: audit.counts, unnamedButtons: audit.unnamedButtons, nonCheckbox, unnamedCheckboxes: checkboxes.length, imgsWithoutAlt: audit.imgsWithoutAlt })
        if (audit.htmlLang !== 'zh-CN') problems.push(`${p.name}: html lang=${audit.htmlLang}`)
        if (audit.h1.length !== 1) problems.push(`${p.name}: h1 数量=${audit.h1.length} (${JSON.stringify(audit.h1)})`)
        if (audit.unnamedButtons.length) problems.push(`${p.name}: 无名称按钮/链接 ${JSON.stringify(audit.unnamedButtons.slice(0, 3))}`)
        if (nonCheckbox.length) problems.push(`${p.name}: 无名称文本/筛选输入 ${JSON.stringify(nonCheckbox.slice(0, 3))}`)
        if (audit.imgsWithoutAlt.length) problems.push(`${p.name}: 无 alt 图片 ${audit.imgsWithoutAlt.length}`)
        if (checkboxes.length) checkboxIssues.push({ page: p.name, count: checkboxes.length, sample: checkboxes.slice(0, 2) })
        await o.context.close()
      }
      c.evidence('semanticAudit', audits)
      c.check(problems.length === 0, `语义/名称审计问题：${problems.join('；')}`)
      if (checkboxIssues.length) {
        c.warn(`表格选择复选框缺少可访问名称：${JSON.stringify(checkboxIssues.map((x) => `${x.page}:${x.count}`))}`)
        run.defect({
          id: 'DEF-A11Y-CHECKBOX-NAME', title: '记录/授权码/PID 表格的选择复选框缺少可访问名称', severity: 'minor', caseId: 'A11Y-08', area: 'desktop',
          expected: '表头全选与行选择复选框应有 aria-label 或可见 label 文本', actual: JSON.stringify(checkboxIssues.map((x) => `${x.page}: ${x.count} 个`)),
          reproduction: '打开 /allocations、/inventory、/pids，用读屏或无障碍树查看表格选择列', evidence: ['artifacts/a11y/allocations.json'],
        })
      }
      c.note(`7 页审计：lang=zh-CN、唯一 h1、按钮/链接/文本筛选输入/图片名称均通过；${checkboxIssues.length ? `表格选择复选框无名称（${checkboxIssues.map((x) => `${x.page}:${x.count}`).join(' ')}，记 minor 缺陷）` : '无无名称复选框'}`)
    }, { severity: 'major', area: 'desktop', planIds: ['A11Y-08'] })

    await s.case('A11Y-09', '移动端键盘与触控：skip-link、键盘打开抽屉/焦点入内/Esc 关闭回菜单、卡片按钮 Enter 开详情/Esc 关闭；触控目标高度检查', async (c) => {
      const { context, page } = await openPage(profile, { path: '/allocations', viewport: 'mobile' })
      c.bindPage(page)
      await waitForHeading(page, '分配记录')
      await page.locator(SEL.recordCard).first().waitFor({ state: 'visible', timeout: 10000 })
      await page.waitForTimeout(300)
      // Skip link is the first tab stop on mobile too.
      await page.keyboard.press('Tab')
      await page.waitForTimeout(160)
      let info = await activeElementInfo(page)
      c.equal(info.text, '跳到主要内容', '移动端首 Tab 也应为 skip-link')
      const skipBox = await page.locator('.skip-link').boundingBox()
      c.check(skipBox && skipBox.y >= 0 && skipBox.x >= 0 && skipBox.x + skipBox.width <= 390, `移动端 skip-link 聚焦后应在视口内：${JSON.stringify(skipBox)}`)
      await page.keyboard.press('Enter')
      await page.waitForTimeout(350)
      c.equal(await page.evaluate(() => document.activeElement?.id), 'main-content', '移动端 Enter skip-link 后焦点应到主内容')

      // Keyboard open navigation.
      const menu = page.locator(SEL.menuButton)
      await menu.focus()
      await page.keyboard.press('Enter')
      await page.locator('.app-shell.nav-open').waitFor({ state: 'attached', timeout: 5000 })
      await page.waitForTimeout(350)
      c.equal(await page.locator('#app-sidebar').evaluate((el) => el.hasAttribute('inert')), false, '键盘打开后侧栏应非 inert')
      c.equal(await page.evaluate(() => !!document.activeElement?.closest('#app-sidebar')), true, '键盘打开后焦点应进入侧栏')
      await page.keyboard.press('Escape')
      await page.waitForTimeout(450)
      info = await activeElementInfo(page)
      c.check(info.name === '打开导航' || info.text === '打开导航', `Esc 关闭后焦点应回菜单按钮，实际 ${JSON.stringify(info)}`)

      // Keyboard open card detail and close with Esc.
      const cardBtn = page.locator(SEL.recordCard).first().locator('.row-action').first()
      await cardBtn.focus()
      await page.keyboard.press('Enter')
      const drawer = await waitForDrawer(page, { title: '分配详情' })
      c.equal(await page.evaluate(() => !!document.activeElement?.closest('.el-drawer, .app-drawer')), true, 'Enter 打开卡片详情后焦点应在抽屉内')
      await page.keyboard.press('Escape')
      await waitDrawerClosed(page)
      await page.waitForTimeout(250)
      info = await activeElementInfo(page)
      c.check(String(info.name).includes('详情') || String(info.text).includes('详情'), `Esc 关闭移动详情后焦点应回卡片按钮，实际 ${JSON.stringify(info)}`)

      // Touch target sizes.
      const targets = await page.evaluate(() => {
        const h = (sel) => {
          const el = document.querySelector(sel)
          if (!el) return null
          const r = el.getBoundingClientRect()
          return { w: Math.round(r.width), h: Math.round(r.height) }
        }
        return {
          menuButton: h('.mobile-topbar button[aria-label="打开导航"]'),
          topbar: h('.mobile-topbar'),
          pageAction: h('.page-actions .el-button'),
          pageActionCount: document.querySelectorAll('.page-actions .el-button').length,
          cardAction: h('.record-card__footer .row-action'),
          filterSelect: h('.record-filters .el-select__wrapper'),
          filterInput: h('.record-filters .el-input__wrapper'),
          paginationNext: h('.pagination-bar .btn-next'),
          checkboxInner: h('.record-card .el-checkbox__inner'),
        }
      })
      c.check(targets.menuButton && targets.menuButton.h >= 40, `菜单按钮触控高度应 ≥40px：${JSON.stringify(targets.menuButton)}`)
      c.check(targets.cardAction && targets.cardAction.h >= 40, `卡片「详情」按钮触控高度应 ≥40px：${JSON.stringify(targets.cardAction)}`)
      c.check(targets.pageAction && targets.pageAction.h >= 40, `页面主操作按钮触控高度应 ≥40px：${JSON.stringify(targets.pageAction)}`)
      c.check(targets.filterInput && targets.filterInput.h >= 40, `搜索输入框高度应 ≥40px：${JSON.stringify(targets.filterInput)}`)
      const overflow = await checkHorizontalOverflow(page)
      c.check(!overflow.overflow, '移动键盘测试后不应有水平溢出')
      c.evidence('touchTargets', targets)
      if ((targets.paginationNext?.h ?? 99) < 40 || (targets.checkboxInner?.h ?? 99) < 20) c.warn(`部分次要触控目标偏小：paginationNext=${JSON.stringify(targets.paginationNext)}, checkboxInner=${JSON.stringify(targets.checkboxInner)}`)
      c.note(`移动键盘：skip-link 可见可跳转；Enter 打开抽屉焦点入内、Esc 关闭回菜单；Enter 打开卡片详情、Esc 回卡片按钮。触控：菜单 ${targets.menuButton?.h}px / 主操作 ${targets.pageAction?.h}px / 卡片详情 ${targets.cardAction?.h}px / 搜索框 ${targets.filterInput?.h}px`)
      await context.close()
    }, { severity: 'major', area: 'mobile', planIds: ['A11Y-09'] })

    await s.case('A11Y-10', '错误与状态可感知：空表单 aria-invalid/aria-describedby + role=alert；错误密码 inline role=alert 无 Toast；状态徽标含文字非仅颜色', async (c) => {
      const { context, page } = await openPage(profile, { authed: false, path: '/login' })
      c.bindPage(page)
      await page.locator('[data-testid="login-submit"]').click()
      await page.locator('.login-form .field-error').first().waitFor({ state: 'visible', timeout: 4000 })
      const userInput = page.locator('input[autocomplete="username"]')
      const passInput = page.locator('input[autocomplete="current-password"]')
      c.equal(await userInput.getAttribute('aria-invalid'), 'true', '空账号时用户名输入应 aria-invalid=true')
      c.equal(await userInput.getAttribute('aria-describedby'), 'login-username-error', '用户名输入应 aria-describedby 指向错误文本')
      c.equal(await passInput.getAttribute('aria-invalid'), 'true', '空密码时密码输入应 aria-invalid=true')
      c.equal(await passInput.getAttribute('aria-describedby'), 'login-password-error', '密码输入应 aria-describedby 指向错误文本')
      c.equal(await page.locator('#login-username-error').getAttribute('role'), 'alert', '字段错误应为 role=alert')
      c.equal(await page.locator('#login-password-error').getAttribute('role'), 'alert', '字段错误应为 role=alert')
      // Wrong password → inline alert (not a toast).
      await userInput.fill('admin')
      await passInput.fill('definitely-wrong-password')
      await page.locator('[data-testid="login-submit"]').click()
      const alert = page.locator('[data-testid="login-error"]')
      await alert.waitFor({ state: 'visible', timeout: 8000 })
      c.equal(await alert.getAttribute('role'), 'alert', '服务端登录错误应为 role=alert')
      c.equal(await alert.getAttribute('aria-live'), 'assertive', '服务端登录错误应 aria-live=assertive')
      c.equal(await page.locator('.toast-viewport .toast-item').count(), 0, '登录错误不应只用 Toast（应为 inline alert）')
      c.includes(await alert.innerText(), '用户名或密码错误', '错误文案应可读')
      await clearToasts(page)
      await context.close()

      // Status badges carry text, not color only (batch rows in logs).
      const logs = await openPage(profile, { path: '/logs' })
      c.bindPage(logs.page)
      await waitForHeading(logs.page, '操作记录')
      await logs.page.locator('.el-table__body tbody tr').first().waitFor({ state: 'visible', timeout: 10000 })
      await waitTableSettled(logs.page)
      const badgeTexts = (await logs.page.locator('.el-table__body .badge').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim()).filter(Boolean)
      c.check(badgeTexts.length > 0, '日志表应存在状态/动作徽标')
      c.check(badgeTexts.every((t) => t.length > 0), '所有徽标应包含文字（不只依赖颜色）')
      c.check(badgeTexts.includes('导入批次') && badgeTexts.includes('重复返回'), `徽标应包含中文动作文字：${JSON.stringify([...new Set(badgeTexts)])}`)
      c.evidence('badgeTexts', [...new Set(badgeTexts)])
      c.note('空表单：aria-invalid=true + aria-describedby + 字段错误 role=alert；错误密码：inline role=alert/aria-live=assertive 且无 Toast；日志动作/批次徽标均有文字（导入批次/重复返回等）')
      await logs.context.close()
    }, { severity: 'major', area: 'states', planIds: ['A11Y-10'] })
  }, { area: 'desktop' })
}
