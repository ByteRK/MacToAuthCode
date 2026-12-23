// Browser/context/page helpers shared by all browser E2E specs.
import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { chromium, playwrightVersion } from './playwright.mjs'
import {
  ARTIFACTS_DIR, CHROME_CANDIDATES, QA_TMP_DIR, SCREENSHOTS_DIR, TIMEZONE, VIEWPORTS, chromeVersion, resolveChromePath,
} from './config.mjs'

export { playwrightVersion }

export async function launchBrowser({ headless = true } = {}) {
  const executablePath = resolveChromePath()
  const browser = await chromium.launch({
    executablePath,
    headless,
    args: [
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-default-apps',
      '--disable-sync',
      '--force-color-profile=srgb',
      '--metrics-recording-only',
      '--no-first-run',
      '--disable-features=Translate,MediaRouter,OptimizationHints',
    ],
  })
  const info = {
    driver: 'playwright-core',
    playwrightCore: playwrightVersion,
    executablePath,
    candidates: CHROME_CANDIDATES,
    version: browser.version(),
    chromeFolderVersion: chromeVersion(executablePath),
    headless,
  }
  return { browser, info }
}

export function viewportFor(nameOrSize) {
  if (typeof nameOrSize === 'string') {
    const vp = VIEWPORTS[nameOrSize]
    if (!vp) throw new Error(`Unknown viewport: ${nameOrSize}`)
    return vp
  }
  return nameOrSize
}

/**
 * Create a browser context. Options override the defaults:
 * viewport ('desktop' | 'mobile' | {width,height}), colorScheme ('light'|'dark'|'no-preference'),
 * reducedMotion ('reduce'|'no-preference'), locale, timezoneId, storageState.
 */
export async function newQaContext(browser, options = {}) {
  const {
    viewport = 'desktop', colorScheme = 'light', reducedMotion = 'no-preference',
    locale = 'zh-CN', timezoneId = TIMEZONE, acceptDownloads = true, storageState, baseURL, deviceScaleFactor,
  } = options
  const vp = viewportFor(viewport)
  const contextOptions = {
    viewport: vp,
    locale,
    timezoneId,
    acceptDownloads,
    colorScheme,
    reducedMotion,
    ...(storageState ? { storageState } : {}),
    ...(baseURL ? { baseURL } : {}),
    ...(deviceScaleFactor ? { deviceScaleFactor } : {}),
  }
  const context = await browser.newContext(contextOptions)
  context.setDefaultTimeout(12000)
  context.setDefaultNavigationTimeout(25000)
  return { context, viewport: vp, options: { ...contextOptions, viewport: vp } }
}

/** Attach diagnostics collectors to a page. Returned object is mutated as events arrive. */
export function trackPage(page) {
  const diag = {
    pageErrors: [],
    consoleErrors: [],
    consoleWarnings: [],
    requestFailures: [],
    httpErrors: [],
    downloads: [],
    _ignoreConsole: [],
  }
  page.on('pageerror', (error) => diag.pageErrors.push(String(error?.stack || error)))
  page.on('console', (msg) => {
    const text = msg.text()
    if (msg.type() === 'error') {
      if (!diag._ignoreConsole.some((re) => re.test(text))) diag.consoleErrors.push(text)
    } else if (msg.type() === 'warning') {
      diag.consoleWarnings.push(text)
    }
  })
  page.on('requestfailed', (req) => {
    const failure = req.failure()?.errorText || 'unknown'
    diag.requestFailures.push({ url: req.url(), method: req.method(), failure })
  })
  page.on('response', (res) => {
    if (res.status() >= 400) diag.httpErrors.push({ url: res.url(), status: res.status(), method: res.request().method() })
  })
  page.on('download', (download) => diag.downloads.push({ suggestedFilename: download.suggestedFilename(), url: download.url() }))
  diag.reset = () => {
    diag.pageErrors.length = 0
    diag.consoleErrors.length = 0
    diag.consoleWarnings.length = 0
    diag.requestFailures.length = 0
    diag.httpErrors.length = 0
  }
  diag.summary = () => ({
    pageErrors: diag.pageErrors.slice(0, 8),
    consoleErrors: diag.consoleErrors.slice(0, 8),
    requestFailures: diag.requestFailures.slice(-8),
    httpErrors: diag.httpErrors.slice(-8),
  })
  return diag
}

/** Wait until the Vue shell has mounted and initial requests have settled. */
export async function waitForAppReady(page, { settleMs = 400 } = {}) {
  await page.waitForLoadState('domcontentloaded')
  await page.waitForFunction(() => {
    const app = document.querySelector('#app')
    return !!app && app.children.length > 0
  }, null, { timeout: 15000 })
  await page.waitForLoadState('networkidle', { timeout: 6000 }).catch(() => {})
  if (settleMs > 0) await page.waitForTimeout(settleMs)
}

/**
 * Page-level horizontal overflow check.
 * Uses documentElement/body scrollWidth vs clientWidth and reports offending elements that are
 * not clipped/scrolled by an ancestor (tables/scrollers are allowed to scroll inside themselves).
 */
export async function checkHorizontalOverflow(page) {
  return page.evaluate(() => {
    const de = document.documentElement
    const body = document.body
    const clientWidth = de.clientWidth
    const innerWidth = window.innerWidth
    const scrollWidth = Math.max(de.scrollWidth, body?.scrollWidth ?? 0)
    const offenders = []
    const scrollable = (el) => {
      for (let p = el.parentElement; p && p !== body; p = p.parentElement) {
        const cs = getComputedStyle(p)
        const ox = cs.overflowX
        if (ox === 'auto' || ox === 'scroll' || ox === 'hidden' || ox === 'clip') return true
      }
      return false
    }
    for (const el of document.querySelectorAll('body *')) {
      const cs = getComputedStyle(el)
      if (cs.display === 'none' || cs.visibility === 'hidden' || cs.position === 'fixed') continue
      const r = el.getBoundingClientRect()
      if (r.width <= 0 || r.height <= 0) continue
      if ((r.right > innerWidth + 1 || r.left < -1) && !scrollable(el)) {
        offenders.push({
          tag: el.tagName.toLowerCase(),
          cls: String(el.className || '').slice(0, 80),
          text: String(el.innerText || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').slice(0, 60),
          left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width),
        })
        if (offenders.length >= 12) break
      }
    }
    return {
      innerWidth, clientWidth,
      docScrollWidth: de.scrollWidth, bodyScrollWidth: body?.scrollWidth ?? 0, scrollWidth,
      overflow: scrollWidth > clientWidth + 1,
      offenders,
    }
  })
}

/** Return true when the element is inside the viewport and not clipped by an overflow-hidden ancestor. */
export async function isElementVisibleInViewport(page, locator) {
  const el = locator.first()
  if (!(await el.isVisible().catch(() => false))) return false
  const box = await el.boundingBox().catch(() => null)
  if (!box || box.width <= 0 || box.height <= 0) return false
  return page.evaluate(({ x, y, w, h }) => {
    const vw = window.innerWidth
    const vh = window.innerHeight
    const cx = Math.min(Math.max(x + w / 2, 0), vw - 1)
    const cy = Math.min(Math.max(y + h / 2, 0), vh - 1)
    return cx >= x && cx <= x + w && cy >= y && cy <= y + h
  }, { x: box.x, y: box.y, w: box.width, h: box.height })
}

/** Write a structured UI discovery snapshot into .qa/tmp/ui-snapshots/ for selector development. */
export async function dumpUiSnapshot(page, label) {
  const dir = resolve(QA_TMP_DIR, 'ui-snapshots')
  mkdirSync(dir, { recursive: true })
  const data = await page.evaluate(() => {
    const pick = (el) => {
      const attrs = {}
      for (const a of ['id', 'class', 'role', 'aria-label', 'name', 'placeholder', 'type', 'href', 'data-testid']) {
        const v = el.getAttribute(a)
        if (v) attrs[a] = v.slice(0, 120)
      }
      return {
        tag: el.tagName.toLowerCase(), attrs,
        text: String(el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 100),
      }
    }
    const interactive = [...document.querySelectorAll('a,button,input,select,textarea,[role=button],[role=tab],[role=menuitem],[contenteditable=true],[tabindex]')]
      .filter((el) => !el.closest('[aria-hidden="true"]'))
      .slice(0, 250).map(pick)
    const headings = [...document.querySelectorAll('h1,h2,h3,h4,[role=heading]')].slice(0, 60).map(pick)
    const landmarks = [...document.querySelectorAll('aside,nav,main,header,footer,[role=navigation],[role=main],[role=dialog],[role=tablist],[role=table]')].slice(0, 80).map(pick)
    return {
      url: location.href, title: document.title,
      bodyText: String(document.body.innerText || '').replace(/\n{3,}/g, '\n\n').slice(0, 8000),
      interactive, headings, landmarks,
      tables: [...document.querySelectorAll('table')].slice(0, 5).map((t) => ({
        headers: [...t.querySelectorAll('thead th')].map((th) => String(th.innerText).trim()),
        rowCount: t.querySelectorAll('tbody tr').length,
        firstRow: [...(t.querySelector('tbody tr')?.querySelectorAll('td') || [])].map((td) => String(td.innerText).replace(/\s+/g, ' ').trim().slice(0, 120)),
      })),
    }
  })
  writeFileSync(resolve(dir, `${label}.json`), JSON.stringify(data, null, 2), 'utf8')
  try {
    const html = await page.content()
    writeFileSync(resolve(dir, `${label}.html`), html, 'utf8')
  } catch { /* ignore */ }
  return data
}

/**
 * Read a table's header labels + row texts.
 * Element Plus splits header and body into two <table> elements inside one .el-table, so the
 * default scope is the first .el-table container (headers from all thead th, rows from all tbody tr).
 * Pass a locator (~ el-table or table) to target a specific table, e.g. inside a drawer/dialog.
 */
export async function readTable(page, rootLocator = null) {
  const loc = rootLocator || page.locator('.el-table').first()
  const fallback = page.locator('table').first()
  const target = (await loc.count().catch(() => 0)) > 0 ? loc.first() : fallback
  return target.evaluate((root) => {
    const clean = (el) => String(el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim()
    const headers = [...root.querySelectorAll('thead th')].map(clean)
    // Element Plus may render duplicated hidden columns for fixed/sticky columns; keep visible data cells only.
    const rows = [...root.querySelectorAll('tbody tr')].map((tr) =>
      [...tr.querySelectorAll('td')]
        .filter((td) => getComputedStyle(td).display !== 'none' && !td.classList.contains('el-table__cell--hidden'))
        .map(clean),
    )
    return { headers, rows }
  })
}

export { ARTIFACTS_DIR, SCREENSHOTS_DIR, QA_TMP_DIR }
