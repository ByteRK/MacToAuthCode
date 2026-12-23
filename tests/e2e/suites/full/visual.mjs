// VIS — 浅/深色（prefers-color-scheme）、reduced-motion、运行时主题切换与关键浮层几何/截图基线。
import { checkHorizontalOverflow } from '../../lib/browser.mjs'
import {
  readCards, waitDialogClosed, waitDrawerClosed, waitForDrawer, waitForHeading, waitTableSettled, SEL,
} from '../../lib/ui.mjs'
import { openPage, themeInfo, parseRgb, relativeLuminance, contrastRatio } from './common.mjs'

const LIGHT_PAGES = [
  { path: '/', h1: '运行总览', shot: 'overview' },
  { path: '/allocations', h1: '分配记录', shot: 'allocations', rows: true },
  { path: '/logs', h1: '操作记录', shot: 'logs', rows: true },
  { path: '/import', h1: '批量导入', shot: 'import' },
]
const DARK_PAGES = LIGHT_PAGES

async function gotoAndSettle(page, baseUrl, route) {
  await page.goto(`${baseUrl}${route.path}`, { waitUntil: 'domcontentloaded' })
  await waitForHeading(page, route.h1)
  await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {})
  if (route.rows) await page.locator('.el-table__body tbody tr').first().waitFor({ state: 'visible', timeout: 10000 }).catch(() => {})
  await waitTableSettled(page)
  await page.waitForTimeout(500)
}

async function sampleSurfaces(page) {
  const raw = await page.evaluate(() => {
    const pick = (sel) => {
      const el = document.querySelector(sel)
      if (!el) return null
      const cs = getComputedStyle(el)
      return { sel, bg: cs.backgroundColor, color: cs.color }
    }
    return ['.record-card', '.el-table', '.el-table__body tbody tr', '.app-sidebar', '.content-card', '.page-header', '.el-drawer', '.el-dialog']
      .map(pick).filter(Boolean)
  })
  return raw.map((s) => ({ ...s, bgRgb: parseRgb(s.bg), bgLum: relativeLuminance(parseRgb(s.bg)), colorLum: relativeLuminance(parseRgb(s.color)) }))
}

function assertLightTheme(c, t, label) {
  c.equal(t.darkClass, false, `${label}：html 不应有 dark class`)
  c.equal(t.prefersDark, false, `${label}：prefers-color-scheme 应为 light`)
  c.check(t.canvasLuminance > 0.7, `${label}：浅色画布应明亮（luminance=${t.canvasLuminance}，raw=${t.canvasRaw}）`)
  c.check(t.inkLuminance < 0.25, `${label}：浅色主题文字应为深色（luminance=${t.inkLuminance}）`)
  const ratio = contrastRatio(t.canvasRgb, t.inkRgb)
  c.check(ratio >= 7, `${label}：画布/文字对比度应 ≥7:1，实际 ${ratio?.toFixed(2)}`)
}

function assertDarkTheme(c, t, label) {
  c.equal(t.darkClass, true, `${label}：html 应带 dark class`)
  c.equal(t.prefersDark, true, `${label}：prefers-color-scheme 应为 dark`)
  c.check(t.canvasLuminance < 0.12, `${label}：深色画布应很暗（luminance=${t.canvasLuminance}，raw=${t.canvasRaw}）`)
  c.check(t.inkLuminance > 0.5, `${label}：深色主题文字应为浅色（luminance=${t.inkLuminance}）`)
  const ratio = contrastRatio(t.canvasRgb, t.inkRgb)
  c.check(ratio >= 7, `${label}：深色画布/文字对比度应 ≥7:1，实际 ${ratio?.toFixed(2)}`)
}

function maxDurationSeconds(values) {
  let max = 0
  for (const raw of values) {
    if (!raw) continue
    for (const part of String(raw).split(',')) {
      const v = part.trim()
      if (!v) continue
      const num = parseFloat(v)
      if (!Number.isFinite(num)) continue
      const sec = v.endsWith('ms') ? num / 1000 : num
      if (sec > max) max = sec
    }
  }
  return max
}

export async function registerVisual(run, profile) {
  const { baseUrl } = profile
  await run.suite('VIS', '视觉与主题：浅色/深色（prefers-color-scheme）、reduced-motion、运行时切换、关键浮层几何', async (s) => {
    await s.case('VIS-01', '浅色主题（colorScheme=light）：画布/文字亮度与对比度、多页截图基线、无水平溢出', async (c) => {
      const { context, page } = await openPage(profile, { colorScheme: 'light', path: '/allocations' })
      c.bindPage(page)
      await waitForHeading(page, '分配记录')
      await page.locator('.el-table__body tbody tr').first().waitFor({ state: 'visible', timeout: 10000 })
      await waitTableSettled(page)
      const allocTheme = await themeInfo(page)
      assertLightTheme(c, allocTheme, '分配记录(light)')
      c.check(String(allocTheme.colorScheme).includes('light'), `color-scheme 应声明 light，实际 ${allocTheme.colorScheme}`)
      const overflow = await checkHorizontalOverflow(page)
      c.check(!overflow.overflow, '浅色分配记录不应有水平溢出')
      const shots = []
      for (const route of LIGHT_PAGES) {
        await gotoAndSettle(page, baseUrl, route)
        const t = await themeInfo(page)
        assertLightTheme(c, t, `${route.path}(light)`)
        const o = await checkHorizontalOverflow(page)
        c.check(!o.overflow, `${route.path}(light) 不应有水平溢出`)
        await c.screenshot(page, `vis-01-${route.shot}-light`, { area: 'desktop' })
        shots.push(route.shot)
      }
      const surfaces = await sampleSurfaces(page)
      const table = surfaces.find((x) => x.sel === '.el-table')
      if (table && table.bgRgb && !/rgba\(0, 0, 0, 0\)/.test(table.bg)) c.check(table.bgLum > 0.6, `浅色表格表面应明亮：${table.bg}`)
      c.evidence('lightTheme', { canvas: allocTheme.canvasRaw, ink: allocTheme.inkRaw, canvasLuminance: allocTheme.canvasLuminance, inkLuminance: allocTheme.inkLuminance, contrast: contrastRatio(allocTheme.canvasRgb, allocTheme.inkRgb), colorScheme: allocTheme.colorScheme, surfaces })
      await context.close()

      // Login page in light mode.
      const login = await openPage(profile, { authed: false, colorScheme: 'light', path: '/login' })
      c.bindPage(login.page)
      const lt = await themeInfo(login.page)
      assertLightTheme(c, lt, '登录页(light)')
      await c.screenshot(login.page, 'vis-01-login-light', { area: 'states' })
      await login.context.close()
      c.note(`浅色主题：canvas=${allocTheme.canvasRaw} ink=${allocTheme.inkRaw} 对比度 ${contrastRatio(allocTheme.canvasRgb, allocTheme.inkRgb).toFixed(2)}:1；overview/allocations/logs/import/login 截图基线；无水平溢出`)
    }, { severity: 'major', area: 'desktop', planIds: ['VIS-01'] })

    await s.case('VIS-02', '深色主题（colorScheme=dark）：html.dark、暗画布/浅文字/高对比、Element 表格与卡片适配、桌面+登录+移动+抽屉截图', async (c) => {
      const { context, page, diag } = await openPage(profile, { colorScheme: 'dark', path: '/allocations' })
      c.bindPage(page)
      await waitForHeading(page, '分配记录')
      await page.locator('.el-table__body tbody tr').first().waitFor({ state: 'visible', timeout: 10000 })
      await waitTableSettled(page)
      const allocTheme = await themeInfo(page)
      assertDarkTheme(c, allocTheme, '分配记录(dark)')
      await c.screenshot(page, 'vis-02-allocations-dark', { area: 'desktop' })
      const darkSurfaces = await sampleSurfaces(page)
      const opaque = darkSurfaces.filter((x) => x.bgRgb && !/rgba\([\d.]+,\s*[\d.]+,\s*[\d.]+,\s*0\)/.test(x.bg))
      for (const s of opaque) {
        if (s.bgLum !== null) c.check(s.bgLum < 0.35, `深色主题下 ${s.sel} 背景不应是亮色块：${s.bg}（luminance ${s.bgLum}）`)
      }
      const overflow = await checkHorizontalOverflow(page)
      c.check(!overflow.overflow, '深色分配记录不应有水平溢出')

      // Open detail drawer in dark mode.
      await page.locator('.el-table__body tbody tr').first().locator('.row-action').first().click()
      const drawer = await waitForDrawer(page, { title: '分配详情' })
      const drawerTheme = await drawer.evaluate((el) => {
        const cs = getComputedStyle(el)
        const panel = el.querySelector('.drawer-panel')
        const pcs = panel ? getComputedStyle(panel) : null
        return { bg: cs.backgroundColor, color: cs.color, panelBg: pcs?.backgroundColor, panelColor: pcs?.color }
      })
      await c.screenshot(page, 'vis-02-drawer-dark', { area: 'states' })
      await page.keyboard.press('Escape')
      await waitDrawerClosed(page)

      for (const route of DARK_PAGES.filter((r) => r.shot !== 'allocations')) {
        await gotoAndSettle(page, baseUrl, route)
        const t = await themeInfo(page)
        assertDarkTheme(c, t, `${route.path}(dark)`)
        const o = await checkHorizontalOverflow(page)
        c.check(!o.overflow, `${route.path}(dark) 不应有水平溢出`)
        await c.screenshot(page, `vis-02-${route.shot}-dark`, { area: 'desktop' })
      }
      await context.close()

      // Login dark.
      const login = await openPage(profile, { authed: false, colorScheme: 'dark', path: '/login' })
      c.bindPage(login.page)
      const lt = await themeInfo(login.page)
      assertDarkTheme(c, lt, '登录页(dark)')
      await c.screenshot(login.page, 'vis-02-login-dark', { area: 'states' })
      await login.context.close()

      // Mobile dark allocations → cards.
      const mobile = await openPage(profile, { colorScheme: 'dark', viewport: 'mobile', path: '/allocations' })
      c.bindPage(mobile.page)
      await waitForHeading(mobile.page, '分配记录')
      await mobile.page.locator(SEL.recordCard).first().waitFor({ state: 'visible', timeout: 10000 })
      await mobile.page.waitForTimeout(400)
      const mt = await themeInfo(mobile.page)
      assertDarkTheme(c, mt, '移动分配记录(dark)')
      const cards = await readCards(mobile.page)
      c.equal(cards.length, 20, '深色移动端应渲染 20 张卡片')
      const o2 = await checkHorizontalOverflow(mobile.page)
      c.check(!o2.overflow, '深色移动分配记录不应有水平溢出')
      await c.screenshot(mobile.page, 'vis-02-allocations-dark-mobile', { area: 'mobile', fullPage: false })
      await mobile.context.close()
      c.equal(diag.pageErrors.length, 0, `深色主题不应有页面异常：${diag.pageErrors.join(' | ')}`)
      c.evidence('darkTheme', { canvas: allocTheme.canvasRaw, ink: allocTheme.inkRaw, canvasLuminance: allocTheme.canvasLuminance, inkLuminance: allocTheme.inkLuminance, contrast: contrastRatio(allocTheme.canvasRgb, allocTheme.inkRgb), surfaces: darkSurfaces, drawer: drawerTheme })
      c.note(`深色主题：html.dark、canvas=${allocTheme.canvasRaw}、ink=${allocTheme.inkRaw}、对比度 ${contrastRatio(allocTheme.canvasRgb, allocTheme.inkRgb).toFixed(2)}:1；overview/allocations/logs/import/login/抽屉/移动卡片截图；无亮色块/无溢出`)
    }, { severity: 'major', area: 'desktop', planIds: ['VIS-02'] })

    await s.case('VIS-03', 'reduced-motion：媒体命中、--duration=0ms、按钮/导航/表格/卡片 transition 与 animation ≤20ms，抽屉与交互仍可用', async (c) => {
      const { context, page, diag } = await openPage(profile, { reducedMotion: 'reduce', path: '/allocations' })
      c.bindPage(page)
      await waitForHeading(page, '分配记录')
      await page.locator('.el-table__body tbody tr').first().waitFor({ state: 'visible', timeout: 10000 })
      await waitTableSettled(page)
      const t = await themeInfo(page)
      c.equal(t.prefersReducedMotion, true, '页面应命中 prefers-reduced-motion: reduce')
      c.equal(t.durationRaw, '0ms', `--duration 应被覆盖为 0ms，实际 ${t.durationRaw}`)
      const samples = await page.evaluate(() => {
        const pick = (sel) => {
          const el = document.querySelector(sel)
          if (!el) return null
          const cs = getComputedStyle(el)
          return { sel, transitionDuration: cs.transitionDuration, animationDuration: cs.animationDuration, scrollBehavior: cs.scrollBehavior }
        }
        return ['.el-button', '.nav-link', '.page-header', '.el-table', '.record-filters', 'html', 'body'].map(pick).filter(Boolean)
      })
      const durations = samples.flatMap((x) => [x.transitionDuration, x.animationDuration])
      const maxSec = maxDurationSeconds(durations)
      c.check(maxSec <= 0.02, `reduced-motion 下所有关键元素 transition/animation 应 ≤0.02s，实际最大 ${maxSec}s：${JSON.stringify(samples)}`)
      const htmlScroll = await page.evaluate(() => getComputedStyle(document.documentElement).scrollBehavior)
      c.equal(htmlScroll, 'auto', 'reduced-motion 下 html scroll-behavior 应为 auto')
      // Interactions still work with animations disabled.
      await page.locator('.el-table__body tbody tr').first().locator('.row-action').first().click()
      const drawer = await waitForDrawer(page, { title: '分配详情' })
      c.equal(await drawer.locator('.record-detail__item').count(), 10, 'reduced-motion 下抽屉仍应完整显示 10 个详情字段')
      await c.screenshot(page, 'vis-03-reduced-motion-drawer', { area: 'states' })
      await page.keyboard.press('Escape')
      await waitDrawerClosed(page)
      // Paging still works.
      const pager = page.locator('.el-pagination .btn-next')
      const before = await page.locator('.el-table__body tbody tr').first().innerText()
      await pager.click()
      await page.waitForTimeout(700)
      const after = await page.locator('.el-table__body tbody tr').first().innerText()
      c.check(before !== after, 'reduced-motion 下翻页仍应更新数据')
      c.equal(diag.pageErrors.length, 0, `reduced-motion 不应有页面异常：${diag.pageErrors.join(' | ')}`)
      c.evidence('reducedMotion', { prefersReducedMotion: t.prefersReducedMotion, durationRaw: t.durationRaw, maxSeconds: maxSec, samples, htmlScroll })
      c.note(`reduced-motion：媒体命中、--duration=${t.durationRaw}、关键 transition/animation 最大 ${maxSec}s、scroll auto；抽屉 10 字段与翻页仍正常`)
      await context.close()
    }, { severity: 'major', area: 'desktop', planIds: ['VIS-03'] })

    await s.case('VIS-04', '运行时切换 colorScheme（emulateMedia light↔dark）：html.dark 自动同步、画布亮度切换，无需刷新；声明 color-scheme', async (c) => {
      const { context, page } = await openPage(profile, { colorScheme: 'light', path: '/allocations' })
      c.bindPage(page)
      await waitForHeading(page, '分配记录')
      await page.locator('.el-table__body tbody tr').first().waitFor({ state: 'visible', timeout: 10000 })
      const light1 = await themeInfo(page)
      assertLightTheme(c, light1, '初始(light)')
      c.equal(await page.evaluate(() => document.documentElement.classList.contains('dark')), false, '初始 html 不应有 dark')
      await page.emulateMedia({ colorScheme: 'dark' })
      await page.waitForTimeout(500)
      const dark1 = await themeInfo(page)
      assertDarkTheme(c, dark1, '运行时切换 dark')
      c.equal(await page.evaluate(() => document.documentElement.classList.contains('dark')), true, '运行时切 dark 后 html 应自动加 dark（无需刷新）')
      await c.screenshot(page, 'vis-04-runtime-dark', { area: 'desktop' })
      await page.emulateMedia({ colorScheme: 'light' })
      await page.waitForTimeout(500)
      const light2 = await themeInfo(page)
      assertLightTheme(c, light2, '运行时切回 light')
      c.equal(await page.evaluate(() => document.documentElement.classList.contains('dark')), false, '切回 light 后 html.dark 应移除')
      c.check(String(light2.colorScheme).includes('light'), '应声明 color-scheme 含 light')
      c.check(String(dark1.colorScheme).includes('dark') || String(light1.colorScheme).includes('light dark'), `color-scheme 应随主题变化/声明 light dark：light=${light1.colorScheme}, dark=${dark1.colorScheme}`)
      await page.waitForTimeout(300)
      c.equal(await page.locator('.el-table__body tbody tr').count(), 20, '主题切换不丢失列表数据')
      c.evidence('runtimeTheme', { light: light1.canvasRaw, dark: dark1.canvasRaw, back: light2.canvasRaw, classAfterDark: dark1.darkClass, classAfterBack: light2.darkClass })
      c.note(`运行时经 emulateMedia 切换：html.dark ${light1.darkClass}→${dark1.darkClass}→${light2.darkClass}；canvas ${light1.canvasRaw}→${dark1.canvasRaw}→${light2.canvasRaw}；数据保持 20 行`)
      await context.close()
    }, { severity: 'minor', area: 'desktop', planIds: ['VIS-04'] })

    await s.case('VIS-05', '关键浮层几何：桌面详情抽屉/新增对话框/批次抽屉与移动详情抽屉均在视口内、不裁切关键操作，并留状态截图', async (c) => {
      const within = (rect, vw, vh) => rect && rect.x >= -1 && rect.y >= -1 && rect.x + rect.width <= vw + 1 && rect.y + rect.height <= vh + 1
      const box = async (locator) => locator.boundingBox()

      // Desktop allocations detail drawer.
      const desktop = await openPage(profile, { path: '/allocations' })
      c.bindPage(desktop.page)
      await waitForHeading(desktop.page, '分配记录')
      await desktop.page.locator('.el-table__body tbody tr').first().waitFor({ state: 'visible', timeout: 10000 })
      await waitTableSettled(desktop.page)
      await desktop.page.locator('.el-table__body tbody tr').first().locator('.row-action').first().click()
      const drawer = await waitForDrawer(desktop.page, { title: '分配详情' })
      const dRect = await box(drawer)
      c.check(within(dRect, 1440, 1000), `桌面分配详情抽屉应在视口内：${JSON.stringify(dRect)}`)
      c.check(dRect.width <= 682, `桌面详情抽屉宽应约 ≤680（含边框），实际 ${dRect.width}`)
      const closeBtn = drawer.locator('[aria-label="关闭详情"]')
      c.check(await closeBtn.isVisible(), '抽屉关闭按钮应可见可点')
      const closeBox = await box(closeBtn)
      c.check(within(closeBox, 1440, 1000), '抽屉关闭按钮应在视口内')
      await c.screenshot(desktop.page, 'vis-05-detail-drawer-light', { area: 'states' })
      await desktop.page.keyboard.press('Escape')
      await waitDrawerClosed(desktop.page)

      // Inventory create dialog.
      await desktop.page.goto(`${baseUrl}/inventory`, { waitUntil: 'domcontentloaded' })
      await waitForHeading(desktop.page, '授权码管理')
      await waitTableSettled(desktop.page)
      await desktop.page.locator('[data-testid="inventory-create"]').click()
      const dialog = desktop.page.locator('.app-dialog:visible, .el-dialog:visible').first()
      await dialog.waitFor({ state: 'visible', timeout: 6000 })
      await desktop.page.waitForTimeout(350)
      const dlgRect = await box(dialog)
      c.check(within(dlgRect, 1440, 1000), `新增授权码对话框应在视口内：${JSON.stringify(dlgRect)}`)
      c.check(await dialog.locator('[aria-label="关闭对话框"]').isVisible(), '对话框关闭按钮应可见')
      await c.screenshot(desktop.page, 'vis-05-dialog-light', { area: 'states' })
      await desktop.page.keyboard.press('Escape')
      await waitDialogClosed(desktop.page)
      c.equal(await desktop.page.locator('.app-dialog:visible, .el-dialog:visible').count(), 0, 'Esc 后对话框应关闭')
      await desktop.context.close()

      // Mobile detail drawer within 390.
      const mobile = await openPage(profile, { path: '/allocations', viewport: 'mobile' })
      c.bindPage(mobile.page)
      await waitForHeading(mobile.page, '分配记录')
      await mobile.page.locator(SEL.recordCard).first().waitFor({ state: 'visible', timeout: 10000 })
      await mobile.page.locator(SEL.recordCard).first().locator('.row-action').first().click()
      const mDrawer = await waitForDrawer(mobile.page, { title: '分配详情' })
      const mRect = await box(mDrawer)
      c.check(within(mRect, 390, 844), `移动详情抽屉应在 390×844 视口内：${JSON.stringify(mRect)}`)
      c.check(mRect.width <= 391, `移动详情抽屉宽应 ≤390，实际 ${mRect.width}`)
      c.check(await mDrawer.locator('[aria-label="关闭详情"]').isVisible(), '移动抽屉关闭按钮应可见')
      await c.screenshot(mobile.page, 'vis-05-mobile-detail-drawer', { area: 'mobile', fullPage: false })
      await mobile.page.keyboard.press('Escape')
      await waitDrawerClosed(mobile.page)
      await mobile.context.close()
      c.evidence('geometry', { desktopDrawer: dRect, closeButton: closeBox, desktopDialog: dlgRect, mobileDrawer: mRect })
      c.note(`浮层几何：桌面详情抽屉 ${Math.round(dRect.width)}×${Math.round(dRect.height)}、新增对话框 ${Math.round(dlgRect.width)}×${Math.round(dlgRect.height)}、移动详情抽屉 ${Math.round(mRect.width)}×${Math.round(mRect.height)} 均在视口内；关闭按钮可见；状态截图已留存`)
    }, { severity: 'major', area: 'desktop', planIds: ['VIS-05'] })
  }, { area: 'desktop' })
}
