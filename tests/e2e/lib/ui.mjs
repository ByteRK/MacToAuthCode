// New-UI interaction adapter (Porcelain & Pine redesign).
// All helpers drive the real browser: clicks, typing, keyboard, viewport, downloads.
// Selectors are based on the confirmed implementation conventions (2026-12-23 23:39 Lead sync)
// plus the shared components in web/components. Keep page-specific assumptions in this file.
import { readFileSync } from 'node:fs'
import { ADMIN_PASSWORD, ADMIN_USER, VIEWPORTS } from './config.mjs'
import { readTable, waitForAppReady } from './browser.mjs'
import { readWorkbook } from './fixtures.mjs'

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export const SEL = {
  sidebar: '#app-sidebar',
  menuButton: '.mobile-topbar button[aria-label="打开导航"]',
  closeNavButton: '#app-sidebar button[aria-label="关闭导航"]',
  scrim: '.sidebar-scrim',
  skipLink: '.skip-link',
  main: '#main-content',
  topbar: '.mobile-topbar',
  toastItem: '.toast-viewport .toast-item',
  toastBody: '.toast-viewport .toast-item .toast-item__body',
  dialog: '.app-dialog:visible, .el-dialog:visible',
  // Element Plus keeps closed drawer instances in the DOM; only the active one carries `.open`.
  // Always scope to the open drawer (never a bare `.app-drawer` strict locator).
  drawer: '.app-drawer.open, .el-drawer.open',
  filters: '.record-filters',
  skeleton: '.record-skeleton',
  tableRefreshing: '.table-refreshing',
  selectionBar: '.selection-bar',
  recordCard: '.record-card',
  statePanel: '.state-panel',
  pagination: '.pagination-bar',
  batchSummary: '.batch-summary',
}

// Final unified navigation labels (2026-12-23 23:56 Lead sync): 授权码管理 / ADB 授权写入 / Telnet 授权写入.
export const NAV_LABELS = ['运行总览', '生产计数', 'PID 清单', '授权码管理', '批量导入', 'ADB 授权写入', 'Telnet 授权写入', '分配记录', '操作记录']

export const H1 = {
  overview: '运行总览',
  counters: '生产计数',
  pids: 'PID 清单',
  inventory: '授权码管理',
  import: '批量导入',
  adb: 'ADB 授权写入',
  telnet: 'Telnet 授权写入',
  allocations: '分配记录',
  logs: '操作记录',
}

// ───────────────────────────── Auth ─────────────────────────────

export function loginInputs(page) {
  return {
    username: page.locator('input[autocomplete="username"]').first(),
    password: page.locator('input[autocomplete="current-password"]').first(),
    submit: page.locator('[data-testid="login-submit"]').first(),
  }
}

/** Fill credentials and submit the login form. Does not wait for navigation. */
export async function fillLogin(page, { username = ADMIN_USER, password = ADMIN_PASSWORD, submit = 'click' } = {}) {
  const inputs = loginInputs(page)
  await inputs.username.waitFor({ state: 'visible', timeout: 10000 })
  await inputs.username.fill(username)
  await inputs.password.fill(password)
  if (submit === 'enter') await inputs.password.press('Enter')
  else await inputs.submit.click()
}

/** Login and wait until the app leaves /login (redirect target or /). */
export async function loginAndWait(page, options = {}) {
  await fillLogin(page, options)
  await page.waitForURL((url) => new URL(url).pathname !== '/login', { timeout: 12000 })
  await waitForAppReady(page, { settleMs: 450 })
}

export async function logout(page) {
  const btn = page.locator('#app-sidebar button[aria-label="退出登录"]').first()
  await btn.click()
  await page.waitForURL((url) => new URL(url).pathname === '/login', { timeout: 10000 })
  await page.getByRole('heading', { level: 1, name: '登录' }).waitFor({ timeout: 8000 })
  await waitForAppReady(page, { settleMs: 250 })
}

export function currentPath(page) {
  return page.evaluate(() => ({ pathname: location.pathname, search: location.search, hash: location.hash, href: location.href }))
}

/** Wait for h1 and return its text. */
export async function waitForHeading(page, text, timeout = 10000) {
  const h = page.locator('h1').filter({ hasText: text }).first()
  await h.waitFor({ state: 'visible', timeout })
  return (await h.innerText()).trim()
}

/** Navigate via the real sidebar link (opens mobile drawer first when hidden). */
export async function navTo(page, label, { expectHeading = null } = {}) {
  const mobile = (page.viewportSize()?.width ?? 1440) <= 1024
  if (mobile) await openMobileNav(page)
  const link = page.locator('#app-sidebar').getByRole('link', { name: label, exact: true }).first()
  await link.click()
  if (mobile) await waitForNavClosed(page)
  if (expectHeading) await waitForHeading(page, expectHeading)
  await waitForAppReady(page, { settleMs: 350 })
}

export async function openMobileNav(page) {
  const btn = page.locator(SEL.menuButton).first()
  await btn.waitFor({ state: 'visible', timeout: 5000 })
  await btn.click()
  await page.locator('.app-shell.nav-open').waitFor({ state: 'attached', timeout: 5000 })
  await page.waitForTimeout(280) // let the off-canvas transition finish
}

export async function waitForNavClosed(page) {
  await page.locator('.app-shell.nav-open').waitFor({ state: 'detached', timeout: 5000 }).catch(async () => {
    await page.waitForFunction(() => !document.querySelector('.app-shell.nav-open'), null, { timeout: 5000 })
  })
  await page.waitForTimeout(220)
}

export async function closeMobileNavBy(page, how) {
  if (how === 'esc') {
    await page.keyboard.press('Escape')
  } else if (how === 'scrim') {
    await page.locator(SEL.scrim).click({ position: { x: 330, y: 400 }, force: true })
  } else if (how === 'button') {
    await page.locator(SEL.closeNavButton).click()
  } else {
    throw new Error(`unknown close method: ${how}`)
  }
  await waitForNavClosed(page)
}

// ───────────────────────────── Toasts ─────────────────────────────

export function toastLocator(page, text) {
  const base = page.locator(SEL.toastItem)
  return typeof text === 'string' ? base.filter({ hasText: text }).first() : base.filter({ hasText: text }).first()
}

export async function waitForToast(page, text, { kind = null, timeout = 9000 } = {}) {
  const base = kind ? page.locator(`${SEL.toastItem}.toast-item--${kind}`) : page.locator(SEL.toastItem)
  const locator = base.filter({ hasText: text }).first()
  await locator.waitFor({ state: 'visible', timeout })
  return (await locator.innerText()).replace(/\s+/g, ' ').trim()
}

export async function toastTexts(page) {
  return page.locator(SEL.toastBody).allInnerTexts().catch(() => [])
}

export async function clearToasts(page) {
  for (let i = 0; i < 8; i += 1) {
    const buttons = page.locator('.toast-viewport .toast-item__close')
    const n = await buttons.count().catch(() => 0)
    if (!n) break
    await buttons.first().click({ timeout: 1500 }).catch(() => {})
    await page.waitForTimeout(120)
  }
  await page.waitForFunction(() => !document.querySelector('.toast-viewport .toast-item'), null, { timeout: 3000 }).catch(() => {})
}

// ───────────────────────────── List/API waiting ─────────────────────────────

function matchListResponse(response, kind) {
  const method = response.request().method()
  let path = ''
  try { path = new URL(response.url()).pathname } catch { return false }
  switch (kind) {
    case 'allocations': return method === 'GET' && path === '/api/admin/records/allocations'
    case 'logs': return method === 'GET' && path === '/api/admin/records/logs'
    case 'batchRows': return method === 'GET' && /^\/api\/admin\/import-batches\/\d+\/rows$/.test(path)
    case 'batchDetail': return method === 'GET' && /^\/api\/admin\/import-batches\/\d+$/.test(path)
    case 'archiveBatchRows': return method === 'GET' && path === '/api/admin/records/logs/archive-import-rows'
    case 'batches': return method === 'GET' && path === '/api/admin/import-batches'
    // Admin API cleanup (2026-12-24): import preview/create endpoints now live under the plural /api/admin/imports*.
    case 'preview': return method === 'POST' && path === '/api/admin/imports/preview'
    case 'import': return method === 'POST' && path === '/api/admin/imports'
    case 'facets': return method === 'GET' && path === '/api/admin/records/allocations/facets'
    default: return false
  }
}

/** Promise resolving to the next matching list response (or null on timeout). */
export function awaitListResponse(page, kind, { timeout = 7000 } = {}) {
  return page.waitForResponse((res) => matchListResponse(res, kind), { timeout }).catch(() => null)
}

export async function waitTableSettled(page, { settleMs = 320 } = {}) {
  await page.waitForFunction(() => !document.querySelector('.record-skeleton'), null, { timeout: 8000 }).catch(() => {})
  await page.waitForFunction(() => !document.querySelector('.table-refreshing'), null, { timeout: 8000 }).catch(() => {})
  await page.waitForTimeout(settleMs)
}

/** Read a page-facing admin API through the browser context (shares auth cookies); used as an oracle. */
export async function apiGet(context, baseUrl, path) {
  const res = await context.request.get(`${baseUrl}${path}`, { headers: { accept: 'application/json' } })
  const text = await res.text()
  let body
  try { body = JSON.parse(text) } catch { throw new Error(`apiGet ${path}: HTTP ${res.status()} non-JSON body: ${text.slice(0, 200)}`) }
  if (!res.ok() || !body.success) throw new Error(`apiGet ${path}: HTTP ${res.status()} ${body.message || text.slice(0, 200)}`)
  return body.data
}

export function qs(params) {
  const sp = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue
    sp.set(k, Array.isArray(v) ? v.join(',') : String(v))
  }
  const s = sp.toString()
  return s ? `?${s}` : ''
}

// ───────────────────────────── Record filters ─────────────────────────────

export function searchInput(page) {
  return page.locator(`${SEL.filters} input`).first()
}

export function filterSelectBox(page, label) {
  return page.locator(`${SEL.filters} .el-select`).filter({ has: page.locator(`input[aria-label="${label}"]`) }).first()
}

async function visibleDropdown(page) {
  const dd = page.locator('.el-select-dropdown:visible').last()
  await dd.waitFor({ state: 'visible', timeout: 5000 })
  return dd
}

/** Click a filter select trigger and return the visible dropdown locator. */
export async function openFilterDropdown(page, label) {
  const box = filterSelectBox(page, label)
  await box.locator('.el-select__wrapper').click()
  return visibleDropdown(page)
}

/** Public wrapper: click an option in an already-open Element Plus dropdown by its text. */
export async function pickDropdownOption(dropdown, optionText, { exact = true } = {}) {
  return clickOption(dropdown, optionText, { exact })
}

async function clickOption(dropdown, optionText, { exact = true } = {}) {
  const items = dropdown.locator('.el-select-dropdown__item')
  await items.first().waitFor({ state: 'visible', timeout: 5000 })
  const count = await items.count()
  let target = null
  for (let i = 0; i < count; i += 1) {
    const text = (await items.nth(i).innerText()).replace(/\s+/g, ' ').trim()
    if (exact ? text === optionText : text.includes(optionText)) { target = items.nth(i); break }
  }
  if (!target) {
    const all = await items.allInnerTexts()
    throw new Error(`下拉选项未找到「${optionText}」；可见选项：${JSON.stringify(all.map((s) => s.replace(/\s+/g, ' ').trim()))}`)
  }
  await target.click()
}

/** Select one option in a single-select filter (dropdown closes automatically) and wait for the list request. */
export async function selectFilter(page, label, optionText, { kind = 'allocations', exact = true } = {}) {
  const waiter = awaitListResponse(page, kind)
  const dd = await openFilterDropdown(page, label)
  await clickOption(dd, optionText, { exact })
  await waiter
  await waitTableSettled(page)
}

/** Select multiple options in a multi-select filter, then close the dropdown. */
export async function selectMultiFilter(page, label, optionTexts, { kind = 'logs', exact = true } = {}) {
  const dd = await openFilterDropdown(page, label)
  let lastWaiter = null
  for (const text of optionTexts) {
    lastWaiter = awaitListResponse(page, kind)
    await clickOption(dd, text, { exact })
    await lastWaiter
    await page.waitForTimeout(160)
  }
  // Element Plus keeps a multiple select popper open; close it with Escape.
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => !document.querySelector('.el-select-dropdown:not([style*="display: none"])'), null, { timeout: 1500 }).catch(() => {})
  await waitTableSettled(page)
}

/** Remove one selected tag from a multiple select (click the tag's close icon). */
export async function removeMultiTag(page, label, optionText, { kind = 'logs' } = {}) {
  const box = filterSelectBox(page, label)
  const tag = box.locator('.el-tag').filter({ hasText: optionText }).first()
  const waiter = awaitListResponse(page, kind)
  await tag.locator('.el-tag__close').click()
  await waiter
  await waitTableSettled(page)
}

/** Clear a single filter through its hover clear icon; returns true when cleared. */
export async function clearFilter(page, label, { kind = 'allocations' } = {}) {
  const box = filterSelectBox(page, label)
  await box.locator('.el-select__wrapper').hover()
  const clear = box.locator('.el-select__clear').first()
  if (!(await clear.count())) return false
  const waiter = awaitListResponse(page, kind)
  await clear.click()
  await waiter
  await waitTableSettled(page)
  return true
}

export async function resetFilters(page, { kind = 'allocations' } = {}) {
  const btn = page.locator(`${SEL.filters} button`).filter({ hasText: '重置' }).first()
  const waiter = awaitListResponse(page, kind)
  await btn.click()
  await waiter
  await waitTableSettled(page)
}

/** Type into the search box and submit with Enter; wait for the list response and debounce. */
export async function searchRecords(page, text, { kind = 'allocations', viaEnter = true } = {}) {
  const input = searchInput(page)
  const waiter = awaitListResponse(page, kind)
  await input.fill(text)
  if (viaEnter) await input.press('Enter')
  await waiter
  await page.waitForTimeout(380)
  await waitTableSettled(page)
}

export async function clearSearch(page, { kind = 'allocations' } = {}) {
  const input = searchInput(page)
  const waiter = awaitListResponse(page, kind)
  await input.fill('')
  await waiter
  await page.waitForTimeout(380)
  await waitTableSettled(page)
}

// ───────────────────────────── Tables / cards ─────────────────────────────

/** Desktop table rows as arrays of cells (Element Plus header/body split handled by readTable). */
export async function readDesktopTable(page) {
  return readTable(page)
}

/** Mobile card list: title/primary, label→value fields, action buttons. */
export async function readCards(page) {
  return page.evaluate(() => [...document.querySelectorAll('.record-card')].map((card) => {
    const clean = (el) => String(el?.innerText || '').replace(/\s+/g, ' ').trim()
    const fields = {}
    for (const f of card.querySelectorAll('.record-card__field')) {
      fields[clean(f.querySelector('.record-card__label'))] = clean(f.querySelector('.record-card__value'))
    }
    return {
      index: clean(card.querySelector('.record-card__index')),
      primary: clean(card.querySelector('.record-card__primary')),
      fields,
      footer: [...card.querySelectorAll('.record-card__footer button, .record-card__footer a')].map(clean).filter(Boolean),
    }
  }))
}

// Main-list row helpers are scoped to #main-content so hidden drawer tables in <body> can never match.
export const MAIN_ROWS = '#main-content .el-table__body tbody tr'

export async function rowLocators(page) {
  return page.locator(MAIN_ROWS)
}

export function rowByText(page, text) {
  return page.locator(MAIN_ROWS).filter({ hasText: text }).first()
}

export async function rowTexts(page) {
  return page.locator(MAIN_ROWS).evaluateAll((rows) => rows.map((tr) => String(tr.innerText || '').replace(/\s+/g, ' ').trim()))
}

/** Map readTable() output to objects keyed by visible header labels (handles optional selection column). */
export function tableToObjects(table) {
  const columns = []
  table.headers.forEach((label, index) => { if (label) columns.push({ label, index }) })
  return table.rows.map((cells, i) => {
    const row = { __cells: cells, __row: i + 1 }
    for (const { label, index } of columns) row[label] = cells[index] ?? ''
    return row
  })
}

/**
 * Read the page's MAIN record table and return objects keyed by column label.
 * Scoped to #main-content: Element Plus may leave hidden drawer/dialog DOM (with its own tables) in <body>.
 */
export async function readRecordTable(page) {
  const table = await readTable(page, page.locator('#main-content .el-table').first())
  return { ...table, rows: tableToObjects(table) }
}

/** Read the first .el-table inside a scoped container (e.g. an open drawer) as header-keyed row objects. */
export async function readScopedTable(scope) {
  const raw = await readTable(scope.page(), scope.locator('.el-table').first())
  return { ...raw, rows: tableToObjects(raw) }
}

/** Read the .pagination-bar found inside a scope (main page or open drawer). */
export async function readScopedPagination(scope) {
  return scope.evaluate((root) => {
    const bar = root.matches?.('.pagination-bar') ? root : root.querySelector('.pagination-bar')
    if (!bar) return null
    const clean = (el) => String(el?.innerText || '').replace(/\s+/g, ' ').trim()
    const meta = clean(bar.querySelector('.pagination-meta'))
    const totalMatch = /共\s*(\d+)\s*条/.exec(meta)
    const active = bar.querySelector('.el-pager li.is-active')
    const nums = [...bar.querySelectorAll('.el-pager li.number')].map((li) => Number(clean(li))).filter((n) => Number.isFinite(n))
    const next = bar.querySelector('.btn-next')
    const prev = bar.querySelector('.btn-prev')
    return {
      meta, total: totalMatch ? Number(totalMatch[1]) : null,
      activePage: active ? Number(clean(active)) : null,
      pageNumbers: nums, maxVisiblePage: nums.length ? Math.max(...nums) : null,
      nextDisabled: !!next?.disabled || next?.getAttribute('aria-disabled') === 'true',
      prevDisabled: !!prev?.disabled || prev?.getAttribute('aria-disabled') === 'true',
      sizeText: clean(bar.querySelector('.el-select__selected-item, .el-select__placeholder')),
    }
  })
}

export async function scopeGotoPage(page, scope, n, kind) {
  const waiter = awaitListResponse(page, kind)
  await scope.locator('.pagination-bar .el-pager li.number').filter({ hasText: new RegExp(`^${n}$`) }).first().click()
  await waiter
  await waitTableSettled(page)
}

export async function scopeNextPage(page, scope, kind) {
  const waiter = awaitListResponse(page, kind)
  await scope.locator('.pagination-bar .btn-next').click()
  await waiter
  await waitTableSettled(page)
}

export async function scopePrevPage(page, scope, kind) {
  const waiter = awaitListResponse(page, kind)
  await scope.locator('.pagination-bar .btn-prev').click()
  await waiter
  await waitTableSettled(page)
}

export async function scopeSetPageSize(page, scope, size, kind) {
  const sel = scope.locator('.pagination-bar .el-select').first()
  await sel.locator('.el-select__wrapper').click()
  const dd = page.locator('.el-select-dropdown:visible').last()
  await dd.waitFor({ state: 'visible', timeout: 5000 })
  const waiter = awaitListResponse(page, kind)
  await dd.locator('.el-select-dropdown__item').filter({ hasText: new RegExp(`^\\s*${size}(\\s|条|\\/|\\b)`) }).first().click()
  await waiter
  await waitTableSettled(page)
}

/** Read segmented outcome filter buttons inside a scope: [{label,count,active}]. */
export async function readSegmented(scope) {
  return scope.evaluate((root) => [...root.querySelectorAll('.segmented__item')].map((el) => {
    const countEl = el.querySelector('.segmented__count')
    const countText = String(countEl?.innerText || '').trim()
    const full = String(el.innerText || '').replace(/\s+/g, ' ').trim()
    const label = countEl ? full.replace(countText, '').trim() : full
    return { label, countText, text: full, active: el.getAttribute('aria-pressed') === 'true', testid: el.getAttribute('data-testid') }
  }))
}

/** Click the checkbox of a desktop table row (0-based index; ignores row text). */
export async function toggleRowCheckbox(page, rowIndex) {
  const row = page.locator(MAIN_ROWS).nth(rowIndex)
  await row.locator('.el-checkbox__inner').first().click()
  await page.waitForTimeout(180)
}

export async function toggleSelectAll(page) {
  await page.locator('#main-content .el-table__header thead th .el-checkbox__inner').first().click()
  await page.waitForTimeout(180)
}

export async function readSelectionBar(page) {
  const bar = page.locator(SEL.selectionBar).first()
  if (!(await bar.count()) || !(await bar.isVisible().catch(() => false))) return null
  return { text: (await bar.innerText()).replace(/\s+/g, ' ').trim() }
}

/** Convert a RecordDetail <dl> list into a label→raw value map (JSON whitespace preserved). */
export function detailToMap(list) {
  const map = {}
  for (const item of list) map[item.label] = item.value
  return map
}

/** Click a row action button by accessible text (详情 / 查看 / 明细). */
export async function clickRowAction(page, rowText, actionName = null) {
  const row = typeof rowText === 'string' ? rowByText(page, rowText) : rowText
  await row.waitFor({ state: 'visible', timeout: 8000 })
  let btn
  if (actionName) {
    btn = row.getByRole('button', { name: actionName }).first()
    if (!(await btn.count())) btn = row.locator('.row-action').filter({ hasText: actionName }).first()
  } else {
    btn = row.locator('.row-action, button').filter({ hasText: /详情|查看|明细/ }).first()
  }
  await btn.click()
}

/** Wait for an empty StatePanel with the given text. */
export async function waitForEmptyState(page, text, timeout = 8000) {
  const panel = page.locator(SEL.statePanel).filter({ hasText: text }).first()
  await panel.waitFor({ state: 'visible', timeout })
  return (await panel.innerText()).replace(/\s+/g, ' ').trim()
}

// ───────────────────────────── Pagination ─────────────────────────────

export async function readPagination(page) {
  return page.evaluate(() => {
    const bar = document.querySelector('#main-content .pagination-bar') || document.querySelector('.pagination-bar')
    if (!bar) return null
    const clean = (el) => String(el?.innerText || '').replace(/\s+/g, ' ').trim()
    const meta = clean(bar.querySelector('.pagination-meta'))
    const totalMatch = /共\s*(\d+)\s*条/.exec(meta)
    const active = bar.querySelector('.el-pager li.is-active')
    const nums = [...bar.querySelectorAll('.el-pager li.number')].map((li) => Number(clean(li))).filter((n) => Number.isFinite(n))
    const next = bar.querySelector('.btn-next')
    const prev = bar.querySelector('.btn-prev')
    return {
      meta, total: totalMatch ? Number(totalMatch[1]) : null,
      activePage: active ? Number(clean(active)) : null,
      pageNumbers: nums, maxVisiblePage: nums.length ? Math.max(...nums) : null,
      nextDisabled: !!next?.disabled || next?.getAttribute('aria-disabled') === 'true',
      prevDisabled: !!prev?.disabled || prev?.getAttribute('aria-disabled') === 'true',
      sizeText: clean(bar.querySelector('.el-select__selected-item, .el-select__placeholder')),
    }
  })
}

async function waitAfterPageChange(page, kind, action) {
  const waiter = awaitListResponse(page, kind)
  await action()
  await waiter
  await waitTableSettled(page)
}

export async function gotoPage(page, n, { kind = 'allocations' } = {}) {
  await waitAfterPageChange(page, kind, () => page.locator('.pagination-bar .el-pager li.number').filter({ hasText: new RegExp(`^${n}$`) }).first().click())
}

export async function nextPage(page, { kind = 'allocations' } = {}) {
  await waitAfterPageChange(page, kind, () => page.locator('.pagination-bar .btn-next').click())
}

export async function prevPage(page, { kind = 'allocations' } = {}) {
  await waitAfterPageChange(page, kind, () => page.locator('.pagination-bar .btn-prev').click())
}

export async function setPageSize(page, size, { kind = 'allocations' } = {}) {
  const sel = page.locator('.pagination-bar .el-select').first()
  await sel.locator('.el-select__wrapper').click()
  const dd = await visibleDropdown(page)
  const waiter = awaitListResponse(page, kind)
  const option = dd.locator('.el-select-dropdown__item').filter({ hasText: new RegExp(`^\\s*${size}(\\s|条|\\/|\\b)`) }).first()
  await option.click()
  await waiter
  await waitTableSettled(page)
}

// ───────────────────────────── Overlays ─────────────────────────────

/** Locator for the currently OPEN drawer (`.app-drawer.open`); closed leftovers have no `.open`. */
export function visibleDrawer(page) {
  return page.locator(SEL.drawer).first()
}

export function visibleDialog(page) {
  return page.locator(SEL.dialog).first()
}

/**
 * Wait until the open drawer is visible and return the OPEN drawer locator.
 * Element Plus keeps previously closed drawer DOM around (e.g. a hidden 操作详情), so a bare
 * `.app-drawer`/`.el-drawer` locator is never used here: `.open` is only present on the active one.
 */
export async function waitForDrawer(page, { title = null, timeout = 10000 } = {}) {
  const drawer = page.locator('.app-drawer.open, .el-drawer.open').first()
  await drawer.waitFor({ state: 'visible', timeout })
  await page.waitForTimeout(320) // slide-in transition
  if (title) {
    // Read the heading inside the open drawer only; retry briefly while content mounts.
    let heading = ''
    const deadline = Date.now() + 3000
    do {
      heading = (await drawer.locator('h2').first().innerText().catch(() => '')).trim()
      if (heading.includes(title)) break
      await page.waitForTimeout(120)
    } while (Date.now() < deadline)
    if (!heading.includes(title)) {
      throw new Error(`抽屉标题不符：期望包含「${title}」，实际「${heading}」`)
    }
  }
  return drawer
}

export async function closeDrawerWithButton(page) {
  const drawer = await waitForDrawer(page)
  await drawer.locator('[aria-label="关闭详情"]').first().click()
  await waitDrawerClosed(page)
}

export async function pressEscapeUntilClosed(page, selector, timeout = 5000) {
  await page.keyboard.press('Escape')
  await page.locator(selector).first().waitFor({ state: 'hidden', timeout }).catch(() => {})
  await page.waitForTimeout(250)
}

/** True while an Element Plus drawer/dialog (including .app-*) is visibly open. */
export async function overlayState(page) {
  return page.evaluate(() => {
    const visible = (el) => {
      const cs = getComputedStyle(el)
      const r = el.getBoundingClientRect()
      return cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity) > 0.05 && r.width > 0 && r.height > 0
    }
    // `.open` is the authoritative marker for an active drawer; closed leftovers may stay in DOM.
    const drawers = [...document.querySelectorAll('.el-drawer.open, .app-drawer.open')].filter(visible)
    const dialogs = [...document.querySelectorAll('.el-dialog, .app-dialog')].filter(visible)
    return { drawerOpen: drawers.length > 0, dialogOpen: dialogs.length > 0, drawerCount: drawers.length, dialogCount: dialogs.length }
  })
}

/** Wait until no drawer is open (`.open` removed and nothing visible remains). */
export async function waitDrawerClosed(page, timeout = 7000) {
  await page.waitForFunction(() => {
    if (document.querySelector('.el-drawer.open, .app-drawer.open')) return false
    return ![...document.querySelectorAll('.el-drawer, .app-drawer')].some((el) => {
      const cs = getComputedStyle(el)
      const r = el.getBoundingClientRect()
      return cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity) > 0.05 && r.width > 0 && r.height > 0
    })
  }, null, { timeout }).catch(() => {})
  await page.waitForTimeout(320)
}

export async function waitDialogClosed(page, timeout = 7000) {
  await page.waitForFunction(() => ![...document.querySelectorAll('.el-dialog, .app-dialog')].some((el) => {
    const cs = getComputedStyle(el)
    const r = el.getBoundingClientRect()
    return cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity) > 0.05 && r.width > 0 && r.height > 0
  }), null, { timeout }).catch(() => {})
  await page.waitForTimeout(320)
}

/** Find a page-level action button (PageHeader actions area), falling back to any exact-named button. */
export function pageAction(page, name) {
  const scoped = page.locator('.page-actions').getByRole('button', { name }).first()
  return scoped
}

/** Read RecordDetail <dl> lists visible inside a scope; returns [[{label, value}]] in DOM order. */
export async function readDetailLists(scope) {
  return scope.evaluate((root) => [...root.querySelectorAll('.record-detail')].map((dl) =>
    [...dl.querySelectorAll('.record-detail__item')].map((item) => ({
      label: String(item.querySelector('.record-detail__label')?.innerText || '').replace(/\s+/g, ' ').trim(),
      // Do not collapse whitespace inside values: JSON payload/snapshot blocks need their raw text.
      value: String(item.querySelector('.record-detail__value')?.innerText || '').trim(),
    })),
  ))
}

// ───────────────────────────── Downloads ─────────────────────────────

/** Click something that triggers a browser download and return {download, path, filename, error}. */
export async function clickAndDownload(page, action, { timeout = 15000 } = {}) {
  const downloadPromise = page.waitForEvent('download', { timeout }).catch((error) => ({ __error: error }))
  await action()
  const result = await downloadPromise
  if (result && result.__error) return { download: null, path: null, filename: null, error: result.__error.message }
  const download = result
  const suggestedFilename = download.suggestedFilename()
  const path = await download.path()
  const failure = await download.failure()
  return { download, path, filename: suggestedFilename, failure }
}

/** Read a downloaded xlsx into {headers, rows}. */
export function readDownloadedWorkbook(filePath) {
  return readWorkbook(readFileSync(filePath))
}

export { ADMIN_USER, ADMIN_PASSWORD, VIEWPORTS }
