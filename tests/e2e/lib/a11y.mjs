// Accessibility helpers: axe-core audit + keyboard/focus inspection.
import { createRequire } from 'node:module'
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { ARTIFACTS_DIR, QA_DIR, ROOT } from './config.mjs'

let axeSourceCache = null
function axeSource() {
  if (axeSourceCache) return axeSourceCache
  // axe-core lives in .qa/node_modules (isolated QA dependency).
  const req = createRequire(resolve(QA_DIR, 'package.json'))
  const p = req.resolve('axe-core/axe.min.js')
  axeSourceCache = readFileSync(p, 'utf8')
  return axeSourceCache
}

/**
 * Run axe-core inside the real browser page. Writes full results to artifacts/a11y/<name>.json
 * and returns a compact summary. `include` optionally restricts to a CSS selector, e.g. 'main'.
 * `rules` lets a spec disable a specific rule with a documented reason.
 */
export async function runAxe(page, name, { include = null, tags = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'], rules = {}, save = true } = {}) {
  await page.evaluate(axeSource())
  const raw = await page.evaluate(async ({ include, tags, rules }) => {
    const context = include ? document.querySelector(include) : document
    if (!context) return { error: `axe include selector not found: ${include}` }
    try {
      const result = await window.axe.run(context, {
        runOnly: { type: 'tag', values: tags },
        rules,
        resultTypes: ['violations', 'incomplete'],
        reporter: 'v2',
      })
      return {
        url: location.href,
        violations: result.violations.map((v) => ({
          id: v.id, impact: v.impact, help: v.help, helpUrl: v.helpUrl, description: v.description,
          tags: v.tags,
          nodes: v.nodes.slice(0, 12).map((n) => ({
            target: n.target, html: String(n.html || '').slice(0, 400), failureSummary: String(n.failureSummary || '').slice(0, 500),
          })),
          nodeCount: v.nodes.length,
        })),
        incomplete: result.incomplete.map((v) => ({ id: v.id, impact: v.impact, help: v.help, nodeCount: v.nodes.length, targets: v.nodes.slice(0, 6).map((n) => n.target) })),
        passesCount: result.passes?.length ?? 0,
      }
    } catch (error) {
      return { error: String(error?.message || error) }
    }
  }, { include, tags, rules })
  if (!raw || raw.error) {
    return { name, error: raw?.error || 'axe returned no result', violations: [], serious: [], critical: [], incomplete: [], raw: null }
  }
  const serious = raw.violations.filter((v) => v.impact === 'serious')
  const critical = raw.violations.filter((v) => v.impact === 'critical')
  const summary = {
    name, url: raw.url, include: include || 'document',
    violationCount: raw.violations.length,
    criticalCount: critical.length,
    seriousCount: serious.length,
    moderateCount: raw.violations.filter((v) => v.impact === 'moderate').length,
    minorCount: raw.violations.filter((v) => v.impact === 'minor').length,
    incompleteCount: raw.incomplete.length,
    passesCount: raw.passesCount,
    violations: raw.violations.map((v) => ({ id: v.id, impact: v.impact, help: v.help, nodeCount: v.nodeCount, targets: v.nodes.map((n) => n.target) })),
    incomplete: raw.incomplete,
  }
  if (save) {
    const dir = resolve(ARTIFACTS_DIR, 'a11y')
    mkdirSync(dir, { recursive: true })
    writeFileSync(resolve(dir, `${String(name).replace(/[^a-zA-Z0-9._-]+/g, '-')}.json`), JSON.stringify({ ...summary, raw }, null, 2), 'utf8')
    summary.file = `artifacts/a11y/${String(name).replace(/[^a-zA-Z0-9._-]+/g, '-')}.json`
  }
  return { ...summary, raw }
}

/** Describe document.activeElement including focus-visible outline and accessible name. */
export async function activeElementInfo(page) {
  return page.evaluate(() => {
    const el = document.activeElement
    if (!el || el === document.body) return { tag: 'body', isBody: true }
    const cs = getComputedStyle(el)
    const aria = el.getAttribute('aria-label') || el.getAttribute('aria-labelledby') || ''
    let labelled = ''
    if (el.labels && el.labels.length) labelled = [...el.labels].map((l) => String(l.innerText || '').trim()).join(' ')
    // Accessible name for buttons/links without aria-label is their visible text; inputs use placeholder/label.
    const visibleText = String(el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 80)
    return {
      tag: el.tagName.toLowerCase(),
      id: el.id || '',
      type: el.getAttribute('type') || '',
      role: el.getAttribute('role') || '',
      name: aria || labelled || el.getAttribute('title') || el.getAttribute('placeholder') || visibleText || '',
      text: String(el.innerText || el.value || '').replace(/\s+/g, ' ').trim().slice(0, 80),
      href: el.getAttribute('href') || '',
      focusVisible: el.matches(':focus-visible'),
      outlineStyle: cs.outlineStyle,
      outlineWidth: cs.outlineWidth,
      outlineColor: cs.outlineColor,
      outlineOffset: cs.outlineOffset,
      boxShadow: cs.boxShadow && cs.boxShadow !== 'none' ? cs.boxShadow.slice(0, 120) : '',
      inDialog: !!el.closest('[role="dialog"], .el-drawer, .el-dialog'),
    }
  })
}

/** List all focusable elements in DOM order with a readable description (for Tab-order assertions). */
export async function focusableElements(page) {
  return page.evaluate(() => {
    const selector = 'a[href], button, input:not([type="hidden"]), select, textarea, [tabindex]:not([tabindex="-1"]), [contenteditable="true"]'
    return [...document.querySelectorAll(selector)].filter((el) => {
      if (el.disabled || el.getAttribute('aria-hidden') === 'true') return false
      if (el.closest('[aria-hidden="true"]')) return false
      const cs = getComputedStyle(el)
      if (cs.display === 'none' || cs.visibility === 'hidden') return false
      if (el.tabIndex < 0) return false
      const r = el.getBoundingClientRect()
      if (r.width <= 0 || r.height <= 0) return false
      return true
    }).slice(0, 120).map((el) => ({
      tag: el.tagName.toLowerCase(),
      id: el.id || '',
      type: el.getAttribute('type') || '',
      role: el.getAttribute('role') || '',
      name: (el.getAttribute('aria-label') || (el.labels && [...el.labels].map((l) => l.innerText).join(' ')) || el.innerText || el.getAttribute('placeholder') || el.getAttribute('title') || '').replace(/\s+/g, ' ').trim().slice(0, 60),
      href: el.getAttribute('href') || '',
      inDialog: !!el.closest('[role="dialog"], .el-drawer, .el-dialog'),
    }))
  })
}

/**
 * Press Tab repeatedly and record what receives focus; returns the trace.
 * Stops when focus wraps to the first element / body / after maxSteps.
 */
export async function tabTrace(page, { steps = 12, startByClickingBody = false } = {}) {
  if (startByClickingBody) await page.locator('body').click({ position: { x: 5, y: 5 } }).catch(() => {})
  const trace = []
  for (let i = 0; i < steps; i += 1) {
    await page.keyboard.press('Tab')
    await page.waitForTimeout(60)
    trace.push(await activeElementInfo(page))
  }
  return trace
}

/** Simple accessible-name audit for icon-only buttons / unlabelled inputs in the current page. */
export async function nameAudit(page) {
  return page.evaluate(() => {
    const visible = (el) => {
      const cs = getComputedStyle(el)
      if (cs.display === 'none' || cs.visibility === 'hidden') return false
      const r = el.getBoundingClientRect()
      return r.width > 0 && r.height > 0
    }
    const buttons = [...document.querySelectorAll('button, [role="button"], a[href]')].filter(visible)
    const unnamedButtons = []
    for (const el of buttons) {
      const name = (el.getAttribute('aria-label') || el.getAttribute('title') || el.innerText || el.textContent || '').trim()
      if (!name) unnamedButtons.push({ tag: el.tagName.toLowerCase(), cls: String(el.className || '').slice(0, 80), html: el.outerHTML.slice(0, 200) })
    }
    const inputs = [...document.querySelectorAll('input:not([type="hidden"]), select, textarea')].filter(visible)
    const unlabelledInputs = []
    for (const el of inputs) {
      const aria = el.getAttribute('aria-label') || el.getAttribute('aria-labelledby')
      const labels = el.labels && el.labels.length ? [...el.labels].map((l) => l.innerText.trim()).join(' ') : ''
      const placeholder = el.getAttribute('placeholder') || ''
      const title = el.getAttribute('title') || ''
      if (!(aria || labels || placeholder || title)) unlabelledInputs.push({
        tag: el.tagName.toLowerCase(), type: el.getAttribute('type') || '', cls: String(el.className || '').slice(0, 80),
        inPagination: !!el.closest('.pagination-bar'), inFilters: !!el.closest('.record-filters'), role: el.getAttribute('role') || '',
        id: el.id || '', html: el.outerHTML.slice(0, 200),
      })
    }
    const imgs = [...document.querySelectorAll('img')].filter(visible)
    const imgsWithoutAlt = imgs.filter((img) => !img.hasAttribute('alt')).map((img) => img.outerHTML.slice(0, 160))
    return {
      htmlLang: document.documentElement.getAttribute('lang'),
      title: document.title,
      h1: [...document.querySelectorAll('h1')].map((h) => h.innerText.trim()),
      unnamedButtons, unlabelledInputs, imgsWithoutAlt,
      counts: { buttons: buttons.length, inputs: inputs.length, imgs: imgs.length },
    }
  })
}

// Keep ROOT export available for specs that resolve artifact paths.
export { ROOT }
