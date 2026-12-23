// LAYOUT — 桌面 1440×1000（244px 侧栏）与移动 390×844（54px 顶栏 + 离屏抽屉 + 卡片）、断点与视口切换。
import { checkHorizontalOverflow } from '../../lib/browser.mjs'
import {
  openMobileNav, closeMobileNavBy, readCards, waitForHeading, waitForNavClosed, waitTableSettled,
  SEL, NAV_LABELS, H1,
} from '../../lib/ui.mjs'
import { activeElementInfo } from '../../lib/a11y.mjs'
import { openPage } from './common.mjs'

const ROUTES = [
  { path: '/', h1: H1.overview, nav: '运行总览', shot: 'overview' },
  { path: '/production-counters', h1: H1.counters, nav: '生产计数' },
  { path: '/pids', h1: H1.pids, nav: 'PID 清单', shot: 'pids' },
  { path: '/inventory', h1: H1.inventory, nav: '授权码管理', shot: 'inventory' },
  { path: '/import', h1: H1.import, nav: '批量导入', shot: 'import' },
  { path: '/adb-writer', h1: H1.adb, nav: 'ADB 授权写入' },
  { path: '/telnet-writer', h1: H1.telnet, nav: 'Telnet 授权写入' },
  { path: '/allocations', h1: H1.allocations, nav: '分配记录', shot: 'allocations' },
  { path: '/logs', h1: H1.logs, nav: '操作记录', shot: 'logs' },
]

async function gotoReady(page, baseUrl, path, h1) {
  await page.goto(`${baseUrl}${path}`, { waitUntil: 'domcontentloaded' })
  await waitForHeading(page, h1)
  await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {})
  await waitTableSettled(page)
  await page.waitForTimeout(450)
}

async function sidebarGeometry(page) {
  return page.evaluate(() => {
    const side = document.querySelector('#app-sidebar')
    const main = document.querySelector('#main-content')
    const topbar = document.querySelector('.mobile-topbar')
    const vis = (el) => {
      if (!el) return null
      const cs = getComputedStyle(el)
      const r = el.getBoundingClientRect()
      return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height), display: cs.display, visibility: cs.visibility, position: cs.position, inert: el.hasAttribute('inert'), ariaHidden: el.getAttribute('aria-hidden') }
    }
    return { sidebar: vis(side), main: vis(main), topbar: vis(topbar), navOpen: !!document.querySelector('.app-shell.nav-open'), bodyOverflow: document.body.style.overflow }
  })
}

export async function registerLayout(run, profile) {
  const { baseUrl } = profile
  await run.suite('LAYOUT', '布局与响应式：244px 侧栏、全页面无溢出、移动顶栏/抽屉/卡片、断点与视口切换', async (s) => {
    await s.case('LAYOUT-01', '桌面 1440×1000：固定侧栏 244px、9 项导航顺序与当前高亮、skip-link 离屏、主内容不重叠、无水平溢出', async (c) => {
      const { context, page, diag } = await openPage(profile, { path: '/allocations' })
      c.bindPage(page)
      await waitForHeading(page, '分配记录')
      await waitTableSettled(page)
      const g = await sidebarGeometry(page)
      c.check(g.sidebar, '应存在 #app-sidebar')
      c.equal(g.sidebar.position, 'fixed', '桌面侧栏应为 position: fixed')
      c.equal(g.sidebar.x, 0, '侧栏应贴左 x=0')
      c.check(Math.abs(g.sidebar.width - 244) <= 1, `桌面侧栏宽度应为 244px，实际 ${g.sidebar.width}`)
      c.equal(g.sidebar.inert, false, '桌面侧栏不应 inert')
      c.check(g.sidebar.ariaHidden !== 'true', '桌面侧栏不应 aria-hidden')
      c.check(g.main && g.main.x >= 243, `主内容应从侧栏右侧开始（main.x=${g.main?.x}）`)
      c.check(g.main && g.main.width > 1000, '主内容区应占据剩余宽度')
      c.check(!g.topbar || g.topbar.display === 'none' || !g.topbar.height, `桌面端移动顶栏应隐藏：${JSON.stringify(g.topbar)}`)
      c.equal(await page.locator('.mobile-topbar button[aria-label="打开导航"]').isVisible().catch(() => false), false, '桌面端菜单按钮应不可见')
      const labels = (await page.locator('#app-sidebar .nav-link').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim())
      c.equal(JSON.stringify(labels), JSON.stringify(NAV_LABELS), '侧栏导航项应恰为约定的 9 项且顺序一致')
      const active = page.locator('#app-sidebar .nav-link.active')
      c.equal(await active.count(), 1, '应恰有 1 个当前导航项高亮')
      c.equal((await active.innerText()).replace(/\s+/g, ' ').trim(), '分配记录', '当前高亮应为分配记录')
      c.equal(await active.getAttribute('aria-current'), 'page', '当前导航项应带 aria-current=page')
      c.equal(await page.locator('#app-sidebar .nav-section').count(), 3, '导航应分 3 组（工作台/分发/记录）')
      // Skip link exists but is off-screen until focused.
      const skip = page.locator('.skip-link')
      c.equal(await skip.count(), 1, '受保护页应存在 .skip-link')
      const skipBox = await skip.boundingBox()
      c.check(!skipBox || skipBox.y + skipBox.height <= 0, `skip-link 未聚焦时应离屏，实际 ${JSON.stringify(skipBox)}`)
      c.equal((await skip.innerText()).trim(), '跳到主要内容', 'skip-link 文案应为「跳到主要内容」')
      c.equal(await skip.getAttribute('href'), '#main-content', 'skip-link 应指向 #main-content')
      const overflow = await checkHorizontalOverflow(page)
      c.check(!overflow.overflow, `桌面分配记录不应有页面级水平溢出：${JSON.stringify(overflow)}`)
      c.equal(overflow.innerWidth, 1440, '桌面视口宽 1440')
      c.equal(diag.pageErrors.length, 0, `桌面壳不应抛错：${diag.pageErrors.join(' | ')}`)
      c.evidence('geometry', g)
      c.evidence('overflow', overflow)
      c.note(`桌面 1440×1000：#app-sidebar fixed 244px；main.x=${g.main?.x}；9 项导航顺序/高亮正确；skip-link 离屏；无水平溢出`)
      await c.screenshot(page, 'layout-01-shell-desktop', { area: 'desktop' })
      await context.close()
    }, { severity: 'critical', area: 'desktop', planIds: ['LAYOUT-01'] })

    await s.case('LAYOUT-02', '桌面逐页冒烟：9 个路由 h1/标题正确、无页面级水平溢出、无 pageerror/5xx', async (c) => {
      const { context, page, diag, requests } = await openPage(profile, { path: '/allocations' })
      c.bindPage(page)
      await waitForHeading(page, '分配记录')
      const results = []
      for (const route of ROUTES) {
        await gotoReady(page, baseUrl, route.path, route.h1)
        const h1 = (await page.locator('h1').allInnerTexts()).map((t) => t.trim())
        c.equal(JSON.stringify(h1), JSON.stringify([route.h1]), `${route.path} 应恰有 1 个 h1「${route.h1}」`)
        c.equal(await page.title(), `${route.h1} · 授权码平台`, `${route.path} 的 document.title 应正确`)
        const overflow = await checkHorizontalOverflow(page)
        c.check(!overflow.overflow, `${route.path} 不应有页面级水平溢出（scrollWidth ${overflow.scrollWidth} > clientWidth ${overflow.clientWidth}; offenders=${JSON.stringify(overflow.offenders)}）`)
        const navActive = (await page.locator('#app-sidebar .nav-link.active').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim())
        c.equal(JSON.stringify(navActive), JSON.stringify([route.nav]), `${route.path} 侧栏高亮应为「${route.nav}」`)
        // Shared-layer fix (Lead 23:56): at 1440 the four record tables must fit: scrollWidth == clientWidth, no inner horizontal scroll.
        let tableScroll = null
        if (['/inventory', '/pids', '/allocations', '/logs'].includes(route.path)) {
          tableScroll = await page.evaluate(() => {
            const shells = [...document.querySelectorAll('.table-scroll')].map((el) => ({
              cls: String(el.className || '').slice(0, 90), scrollWidth: el.scrollWidth, clientWidth: el.clientWidth, overflow: el.scrollWidth > el.clientWidth + 1,
            }))
            const inner = [...document.querySelectorAll('.table-scroll .el-scrollbar__wrap')].map((el) => ({
              scrollWidth: el.scrollWidth, clientWidth: el.clientWidth, overflow: el.scrollWidth > el.clientWidth + 1,
            })).filter((x) => x.overflow)
            return { shells, innerOverflow: inner }
          })
          c.check(tableScroll.shells.length > 0, `${route.path} 应存在 .table-scroll 表格容器`)
          c.check(tableScroll.shells.every((t) => !t.overflow), `${route.path} 表格容器在 1440 不应有内部横向滚动：${JSON.stringify(tableScroll.shells)}`)
          c.equal(tableScroll.innerOverflow.length, 0, `${route.path} 表格内部滚动区在 1440 不应横向滚动：${JSON.stringify(tableScroll.innerOverflow)}`)
        }
        results.push({ path: route.path, h1: route.h1, scrollWidth: overflow.scrollWidth, clientWidth: overflow.clientWidth, overflow: overflow.overflow, ...(tableScroll ? { tableScroll } : {}) })
        if (route.shot) await c.screenshot(page, `layout-02-${route.shot}-desktop`, { area: 'desktop' })
      }
      c.equal(diag.pageErrors.length, 0, `9 个页面不应抛页面异常：${diag.pageErrors.join(' | ')}`)
      const serverErrors = diag.httpErrors.filter((e) => e.status >= 500)
      c.equal(serverErrors.length, 0, `9 个页面不应出现 5xx：${JSON.stringify(serverErrors)}`)
      const failedApi = requests.filter((r) => r.url.includes('/api/admin/') && r.method === 'GET').length
      c.check(failedApi > 9, '页面应实际请求管理 API')
      c.evidence('pages', results)
      c.note(`9 个路由均可打开且 h1/title/侧栏高亮正确；1440×1000 无页面级水平溢出；分配/日志/库存/PID 四表 .table-scroll scrollWidth==clientWidth 且无内部横滚；无 pageerror/5xx（${results.length} 页）`)
      await context.close()
    }, { severity: 'critical', area: 'desktop', planIds: ['LAYOUT-02'] })

    await s.case('LAYOUT-03', '移动 390×844：54px 顶栏 + 菜单按钮、侧栏离屏 inert、记录为 .record-card、4 个主页面无水平溢出', async (c) => {
      const { context, page, diag } = await openPage(profile, { path: '/allocations', viewport: 'mobile' })
      c.bindPage(page)
      await waitForHeading(page, '分配记录')
      const cards = page.locator(SEL.recordCard)
      await cards.first().waitFor({ state: 'visible', timeout: 10000 })
      c.equal((await page.viewportSize()).width, 390, '视口宽应为 390')
      const g = await sidebarGeometry(page)
      c.check(g.topbar, '应存在 .mobile-topbar')
      c.equal(g.topbar.display !== 'none', true, '移动顶栏应显示')
      c.check(Math.abs(g.topbar.height - 54) <= 2, `移动顶栏高度应约 54px，实际 ${g.topbar.height}`)
      c.check(g.topbar.y === 0, '移动顶栏应贴顶')
      const menu = page.locator(SEL.menuButton)
      c.check(await menu.isVisible(), '菜单按钮应可见')
      c.equal(await menu.getAttribute('aria-controls'), 'app-sidebar', '菜单按钮 aria-controls 应指向 app-sidebar')
      c.equal(await menu.getAttribute('aria-expanded'), 'false', '抽屉未打开时 aria-expanded=false')
      c.equal(g.sidebar.inert, true, '移动端抽屉关闭时侧栏应 inert')
      c.equal(g.sidebar.ariaHidden, 'true', '移动端抽屉关闭时侧栏应 aria-hidden=true')
      c.check(g.sidebar.x + g.sidebar.width <= 1, `关闭态侧栏应离屏（rect=${JSON.stringify(g.sidebar)}）`)
      c.equal(g.navOpen, false, '初始不应有 nav-open')
      c.equal(await cards.count(), 20, '移动端分配记录应渲染 20 张 .record-card')
      c.equal(await page.locator('.el-table').count(), 0, '≤768px 不应同时渲染桌面表格')
      c.equal(await page.locator('.record-card__primary').count(), 20, '每张卡片应有 .record-card__primary')
      c.equal(await page.locator('.record-card__grid').count(), 20, '每张卡片应有 .record-card__grid')
      c.equal(await page.locator('.record-card__footer .row-action').count(), 20, '每张卡片应有操作按钮 .row-action')
      const cardData = await readCards(page)
      c.equal(cardData.length, 20, 'readCards 应读取 20 张卡片')
      c.includes(cardData[0].primary, '123456', '首张卡片主值应包含 PID 123456')
      c.equal(cardData[0].fields['分配时间'], '2026-10-16 15:14:45', '首张卡片分配时间应为 UTC+8')
      c.equal(g.bodyOverflow, '', '初始 body 不应锁定滚动')
      let overflow = await checkHorizontalOverflow(page)
      c.check(!overflow.overflow, `移动分配记录不应有页面级水平溢出：${JSON.stringify(overflow)}`)
      c.equal(overflow.innerWidth, 390, '移动 innerWidth 应为 390')

      // Other main pages: no overflow on mobile.
      const pageChecks = []
      for (const route of ROUTES.filter((r) => ['/', '/logs', '/import'].includes(r.path))) {
        await gotoReady(page, baseUrl, route.path, route.h1)
        c.equal(await page.locator(SEL.menuButton).isVisible(), true, `${route.path} 移动顶栏菜单按钮应可见`)
        const o = await checkHorizontalOverflow(page)
        c.check(!o.overflow, `${route.path} 移动端不应有页面级水平溢出（offenders=${JSON.stringify(o.offenders)}）`)
        pageChecks.push({ path: route.path, scrollWidth: o.scrollWidth, clientWidth: o.clientWidth })
        if (route.path === '/logs') await c.screenshot(page, 'layout-03-mobile-logs', { area: 'mobile', fullPage: false })
        if (route.path === '/import') await c.screenshot(page, 'layout-03-mobile-import', { area: 'mobile', fullPage: false })
      }
      c.equal(diag.pageErrors.length, 0, `移动页面不应抛错：${diag.pageErrors.join(' | ')}`)
      c.evidence('mobile', { geometry: g, cards: cardData[0], overflow })
      c.evidence('pageOverflow', pageChecks)
      c.note('390×844：顶栏 54px、菜单按钮可见、侧栏离屏 inert；20 张 .record-card（primary/grid/footer）；4 个主页面无水平溢出')
      await context.close()
    }, { severity: 'critical', area: 'mobile', planIds: ['LAYOUT-03'] })

    await s.case('LAYOUT-04', '移动抽屉打开：nav-open、遮罩出现、侧栏进入视口并可聚焦、焦点进入导航、aria-expanded 更新、背景滚动锁定', async (c) => {
      const { context, page } = await openPage(profile, { path: '/allocations', viewport: 'mobile' })
      c.bindPage(page)
      await waitForHeading(page, '分配记录')
      c.equal(await page.locator('.app-shell.nav-open').count(), 0, '初始不应有 nav-open')
      await openMobileNav(page)
      c.equal(await page.locator('.app-shell.nav-open').count(), 1, '打开后 .app-shell 应有 nav-open')
      const g = await sidebarGeometry(page)
      c.check(g.sidebar.x >= -1 && g.sidebar.width >= 200, `打开后侧栏应进入视口：${JSON.stringify(g.sidebar)}`)
      c.check(g.sidebar.x + g.sidebar.width <= 390, '侧栏不应超出移动视口右边界')
      c.equal(g.sidebar.inert, false, '打开后侧栏不应 inert')
      c.check(g.sidebar.ariaHidden !== 'true', '打开后侧栏不应 aria-hidden')
      c.equal(await page.locator(SEL.menuButton).getAttribute('aria-expanded'), 'true', '打开后菜单按钮 aria-expanded=true')
      const scrim = page.locator(SEL.scrim)
      c.check(await scrim.isVisible(), '打开后遮罩 .sidebar-scrim 应可见')
      const scrimBox = await scrim.boundingBox()
      c.check(scrimBox && scrimBox.width >= 380 && scrimBox.height >= 800, `遮罩应覆盖视口：${JSON.stringify(scrimBox)}`)
      c.equal(await page.evaluate(() => document.body.style.overflow), 'hidden', '抽屉打开时 body 滚动应锁定')
      const focus = await activeElementInfo(page)
      const inSidebar = await page.evaluate(() => !!document.activeElement?.closest('#app-sidebar'))
      c.check(inSidebar, `打开抽屉后焦点应进入侧栏，实际：${JSON.stringify(focus)}`)
      c.check(['a', 'button'].includes(focus.tag), `进入侧栏后焦点应落在可交互导航项/关闭按钮上，实际：${JSON.stringify(focus)}`)
      const labels = (await page.locator('#app-sidebar .nav-link').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim())
      c.equal(JSON.stringify(labels), JSON.stringify(NAV_LABELS), '抽屉内 9 项导航应完整可见')
      const overflow = await checkHorizontalOverflow(page)
      c.check(!overflow.overflow, '抽屉打开时页面仍不应出现水平溢出')
      c.evidence('focus', focus)
      c.evidence('geometry', g)
      c.note('打开抽屉：nav-open、遮罩覆盖、侧栏入视口非 inert、aria-expanded=true、focus 进入侧栏（可见环）、body overflow=hidden、9 项导航完整')
      await c.screenshot(page, 'layout-04-mobile-nav-open', { area: 'mobile', fullPage: false })
      await context.close()
    }, { severity: 'critical', area: 'mobile', planIds: ['LAYOUT-04'] })

    await s.case('LAYOUT-05', '移动抽屉三种关闭方式（Esc / 关闭导航按钮 / 遮罩）均关闭、释放滚动锁并把焦点还给菜单按钮', async (c) => {
      const { context, page } = await openPage(profile, { path: '/allocations', viewport: 'mobile' })
      c.bindPage(page)
      await waitForHeading(page, '分配记录')
      const menu = page.locator(SEL.menuButton)
      const checkClosed = async (how) => {
        await waitForNavClosed(page)
        c.equal(await page.locator('.app-shell.nav-open').count(), 0, `${how}：nav-open 应移除`)
        const g = await sidebarGeometry(page)
        c.equal(g.sidebar.inert, true, `${how}：关闭后侧栏应恢复 inert`)
        c.check(g.sidebar.x + g.sidebar.width <= 1, `${how}：关闭后侧栏应离屏`)
        c.equal(await menu.getAttribute('aria-expanded'), 'false', `${how}：aria-expanded 应恢复 false`)
        c.equal(await page.evaluate(() => document.body.style.overflow), '', `${how}：body 滚动锁应释放`)
        c.equal(await page.locator(SEL.scrim).isVisible().catch(() => false), false, `${how}：遮罩应不可见`)
        await page.waitForTimeout(150)
        const focus = await activeElementInfo(page)
        c.check(focus.name === '打开导航' || focus.text === '打开导航', `${how}：关闭后焦点应回到菜单按钮，实际：${JSON.stringify(focus)}`)
      }
      // 1) Esc
      await openMobileNav(page)
      await closeMobileNavBy(page, 'esc')
      await checkClosed('Esc')
      // 2) Close button inside the drawer.
      await openMobileNav(page)
      await page.locator(SEL.closeNavButton).click()
      await checkClosed('关闭导航按钮')
      // 3) Scrim click (to the right of the 244px sidebar).
      await openMobileNav(page)
      await page.mouse.click(350, 500)
      await checkClosed('遮罩')
      c.note('移动抽屉：Esc / aria-label=关闭导航 / 点遮罩 三种方式均关闭；body 滚动锁释放、侧栏离屏 inert、aria-expanded=false、焦点回到「打开导航」')
      await context.close()
    }, { severity: 'critical', area: 'mobile', planIds: ['LAYOUT-05'] })

    await s.case('LAYOUT-06', '移动抽屉点击导航项：跳转对应路由、自动关闭抽屉、页面 h1 正确、顶栏仍在、无溢出', async (c) => {
      const { context, page, diag } = await openPage(profile, { path: '/allocations', viewport: 'mobile' })
      c.bindPage(page)
      await waitForHeading(page, '分配记录')
      await openMobileNav(page)
      await page.locator('#app-sidebar').getByRole('link', { name: '操作记录', exact: true }).click()
      await page.waitForURL((url) => new URL(url).pathname === '/logs', { timeout: 10000 })
      await waitForHeading(page, '操作记录')
      await waitForNavClosed(page)
      await waitTableSettled(page)
      c.equal(await page.locator('.app-shell.nav-open').count(), 0, '点击导航项后抽屉应自动关闭')
      c.equal(await page.evaluate(() => document.body.style.overflow), '', '跳转后 body 滚动锁应释放')
      c.equal(await page.locator(SEL.menuButton).isVisible(), true, '跳转后移动顶栏/菜单按钮仍应可见')
      const active = (await page.locator('#app-sidebar .nav-link.active').allInnerTexts()).map((t) => t.trim())
      c.equal(JSON.stringify(active), JSON.stringify(['操作记录']), '跳转后侧栏高亮应更新为操作记录')
      const overflow = await checkHorizontalOverflow(page)
      c.check(!overflow.overflow, '跳转后日志页不应有水平溢出')
      c.equal(diag.pageErrors.length, 0, `移动导航不应有页面异常：${diag.pageErrors.join(' | ')}`)
      c.note('移动抽屉点击「操作记录」→ /logs、抽屉自动关闭、滚动锁释放、h1/高亮/顶栏正确、无溢出')
      await context.close()
    }, { severity: 'major', area: 'mobile', planIds: ['LAYOUT-06'] })

    await s.case('LAYOUT-07', '视口切换：1440→390 自动切卡片/顶栏（列表状态保持）→1440 恢复表格/侧栏，无残留遮罩、无溢出', async (c) => {
      const { context, page, diag } = await openPage(profile, { path: '/allocations', viewport: 'desktop' })
      c.bindPage(page)
      await waitForHeading(page, '分配记录')
      await page.locator('.el-table__body tbody tr').first().waitFor({ state: 'visible', timeout: 10000 })
      await waitTableSettled(page)
      c.equal(await page.locator('.el-table__body tbody tr').count(), 20, '桌面初始 20 行')
      await c.screenshot(page, 'layout-07-desktop-before-resize', { area: 'desktop' })

      await page.setViewportSize({ width: 390, height: 844 })
      await page.locator(SEL.recordCard).first().waitFor({ state: 'visible', timeout: 6000 })
      await page.waitForTimeout(450)
      c.equal((await page.viewportSize()).width, 390, '已切到 390 宽')
      c.equal(await page.locator(SEL.recordCard).count(), 20, '切到 390 后应切换为 20 张卡片')
      c.equal(await page.locator('.el-table').count(), 0, '切到 390 后不应保留桌面表格')
      c.equal(await page.locator(SEL.menuButton).isVisible(), true, '切到 390 后菜单按钮应可见')
      const gMobile = await sidebarGeometry(page)
      c.equal(gMobile.sidebar.inert, true, '切到 390 后侧栏应 inert')
      c.equal(gMobile.navOpen, false, '切到 390 后不应自动打开抽屉')
      let overflow = await checkHorizontalOverflow(page)
      c.check(!overflow.overflow, `切到 390 后不应有水平溢出：${JSON.stringify(overflow)}`)
      c.equal((await readCards(page)).length, 20, '切到 390 后卡片数据完整（20 条）')
      c.equal((await readPaginationTotal(page)), 91, '切到移动后分页总数仍为 91（列表状态保持）')
      await c.screenshot(page, 'layout-07-mobile-after-resize', { area: 'mobile', fullPage: false })

      await page.setViewportSize({ width: 1440, height: 1000 })
      await page.locator('.el-table__body tbody tr').first().waitFor({ state: 'visible', timeout: 6000 })
      await page.waitForTimeout(450)
      c.equal((await page.viewportSize()).width, 1440, '已切回 1440 宽')
      c.equal(await page.locator('.el-table__body tbody tr').count(), 20, '切回 1440 后应恢复 20 行表格')
      c.equal(await page.locator(SEL.recordCard).count(), 0, '切回 1440 后不应残留卡片')
      const gDesktop = await sidebarGeometry(page)
      c.check(gDesktop.sidebar.inert === false && Math.abs(gDesktop.sidebar.width - 244) <= 1, `切回 1440 后侧栏应恢复 244px 且非 inert：${JSON.stringify(gDesktop.sidebar)}`)
      c.equal(await page.locator(SEL.menuButton).isVisible().catch(() => false), false, '切回 1440 后菜单按钮应隐藏')
      c.equal(await page.locator('.app-shell.nav-open').count(), 0, '切回后不应有 nav-open 残留')
      overflow = await checkHorizontalOverflow(page)
      c.check(!overflow.overflow, '切回 1440 后不应有水平溢出')
      c.equal((await page.locator('[data-testid="alloc-sort-note"]').innerText()).replace(/\s+/g, ' ').trim(), '排序：分配时间 · 降序', '视口切换后排序状态应保留')
      c.equal(diag.pageErrors.length, 0, `视口切换不应有页面异常：${diag.pageErrors.join(' | ')}`)
      c.note('1440→390：切卡片/顶栏/侧栏 inert，20 条与总数 91 保持；→1440：恢复表格/244px 侧栏、排序状态保持，无残留遮罩、无溢出')
      await context.close()
    }, { severity: 'major', area: 'mobile', planIds: ['LAYOUT-07'] })

    await s.case('LAYOUT-08', '断点边界：1025 侧栏 / 1024 顶栏；769 表格 / 768 卡片（统一 768）；1024×768、768×1024 等均无水平溢出', async (c) => {
      const { context, page, diag } = await openPage(profile, { path: '/allocations', viewport: 'desktop' })
      c.bindPage(page)
      await waitForHeading(page, '分配记录')
      await page.locator('.el-table__body tbody tr').first().waitFor({ state: 'visible', timeout: 10000 })
      const stateAt = async () => {
        await page.waitForTimeout(460)
        const g = await sidebarGeometry(page)
        return {
          sidebarX: g.sidebar.x, sidebarW: g.sidebar.width, sidebarInert: g.sidebar.inert,
          topbarVisible: (await page.locator(SEL.menuButton).isVisible().catch(() => false)),
          table: await page.locator('.el-table').count(), cards: await page.locator(SEL.recordCard).count(),
          overflow: await checkHorizontalOverflow(page),
        }
      }
      // 1025: desktop sidebar, no topbar, table.
      await page.setViewportSize({ width: 1025, height: 900 })
      let st = await stateAt()
      c.check(st.sidebarInert === false && st.sidebarX === 0 && Math.abs(st.sidebarW - 244) <= 1, `1025 宽应显示桌面 244px 侧栏：${JSON.stringify(st)}`)
      c.equal(st.topbarVisible, false, '1025 宽不应显示移动顶栏')
      c.equal(st.table, 1, '1025 宽应显示桌面表格')
      c.equal(st.cards, 0, '1025 宽不应显示卡片')
      c.check(!st.overflow.overflow, '1025×900 不应有水平溢出')

      // 1024: mobile topbar + hidden sidebar, table still (card breakpoint is 768).
      await page.setViewportSize({ width: 1024, height: 768 })
      st = await stateAt()
      c.equal(st.topbarVisible, true, '1024 宽应显示移动顶栏/菜单按钮')
      c.equal(st.sidebarInert, true, '1024 宽侧栏应收起（inert）')
      c.check(st.sidebarX + st.sidebarW <= 1, '1024 宽侧栏应在视口左侧之外')
      c.equal(st.table, 1, '1024 宽仍应使用桌面表格（卡片断点为 768）')
      c.equal(st.cards, 0, '1024 宽不应显示卡片')
      c.check(!st.overflow.overflow, '1024×768 不应有水平溢出')

      // 769×1024: just above the unified card breakpoint → topbar + table, no overflow.
      await page.setViewportSize({ width: 769, height: 1024 })
      st = await stateAt()
      c.equal(st.topbarVisible, true, '769 宽应显示顶栏')
      c.equal(st.table, 1, '769 宽应仍显示表格（>768）')
      c.equal(st.cards, 0, '769 宽不应显示卡片')
      c.check(!st.overflow.overflow, '769×1024 不应有水平溢出')

      // 768×1024: unified card breakpoint (max-width: 768) → topbar + cards, no overflow.
      await page.setViewportSize({ width: 768, height: 1024 })
      await page.locator(SEL.recordCard).first().waitFor({ state: 'visible', timeout: 6000 })
      st = await stateAt()
      c.equal(st.cards, 20, '768 宽应切换为 20 张卡片（统一断点 ≤768）')
      c.equal(st.table, 0, '768 宽不应显示桌面表格')
      c.equal(st.topbarVisible, true, '768 宽应显示移动顶栏')
      c.check(!st.overflow.overflow, '768×1024 不应有水平溢出')

      await page.setViewportSize({ width: 760, height: 900 })
      st = await stateAt()
      c.equal(st.cards, 20, '760 宽仍应显示 20 张卡片')
      c.equal(st.table, 0, '760 宽不应显示桌面表格')
      c.check(!st.overflow.overflow, '760×900 不应有水平溢出')

      await page.setViewportSize({ width: 390, height: 844 })
      st = await stateAt()
      c.check(!st.overflow.overflow, '390×844 不应有水平溢出')
      c.equal(st.cards, 20, '390 宽应显示 20 张卡片')
      c.equal(diag.pageErrors.length, 0, `断点切换不应有页面异常：${diag.pageErrors.join(' | ')}`)
      c.note('断点实测（卡片统一 ≤768）：1025 侧栏/表格 → 1024×768 顶栏+表格；769×1024 表格；768×1024 起卡片（760/390 同）；1025×900、1024×768、769×1024、768×1024、760、390 均无水平溢出')
      await context.close()
    }, { severity: 'major', area: 'desktop', planIds: ['LAYOUT-08'] })
  }, { area: 'desktop' })
}

async function readPaginationTotal(page) {
  const text = await page.locator('.pagination-meta').first().innerText().catch(() => '')
  const m = /共\s*(\d+)\s*条/.exec(text)
  return m ? Number(m[1]) : null
}
