// Shared world/session helpers for the full E2E suites.
import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { ARTIFACTS_DIR, QA_TMP_DIR, VIEWPORTS } from '../../lib/config.mjs'
import { newQaContext, trackPage, waitForAppReady } from '../../lib/browser.mjs'
import { fillLogin, loginAndWait, SEL } from '../../lib/ui.mjs'

/** Login once per server instance; the cookie is stateless HMAC but the signing secret is per-process. */
export async function ensureAuthState(profile) {
  if (profile.authState) return profile.authState
  const { context } = await newQaContext(profile.browser, { viewport: 'desktop' })
  const page = await context.newPage()
  await page.goto(`${profile.baseUrl}/login`, { waitUntil: 'domcontentloaded' })
  await loginAndWait(page)
  profile.authState = await context.storageState()
  await context.close()
  return profile.authState
}

/**
 * Open an isolated browser context + page.
 * authed=true reuses the profile's logged-in storageState; authed=false starts anonymous.
 */
export async function openPage(profile, {
  viewport = 'desktop', colorScheme = 'light', reducedMotion = 'no-preference',
  authed = true, path = null, settle = true, storageState = undefined,
} = {}) {
  let state = storageState
  if (authed) state = await ensureAuthState(profile)
  const { context, viewport: vp } = await newQaContext(profile.browser, {
    viewport, colorScheme, reducedMotion, ...(state ? { storageState: state } : {}),
  })
  const page = await context.newPage()
  const diag = trackPage(page)
  const requests = []
  const responses = []
  page.on('request', (req) => requests.push({ method: req.method(), url: req.url(), resourceType: req.resourceType() }))
  page.on('response', (res) => {
    if (res.url().includes('/api/admin/')) {
      responses.push({ method: res.request().method(), url: res.url(), status: res.status() })
    }
  })
  if (path) {
    await page.goto(`${profile.baseUrl}${path}`, { waitUntil: 'domcontentloaded' })
    if (settle) await waitForAppReady(page, { settleMs: 500 })
  }
  return {
    context, page, diag, requests, responses, viewport: vp,
    resetRequests: () => { requests.length = 0; responses.length = 0 },
    close: async () => { await context.close().catch(() => {}) },
  }
}

export function requestsTo(requests, pathFragment, method = null) {
  return requests.filter((r) => r.url.includes(pathFragment) && (!method || r.method === method))
}

export function parseRgb(value) {
  if (!value) return null
  const m = String(value).match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/)
  if (!m) return null
  return [Number(m[1]), Number(m[2]), Number(m[3])]
}

export function relativeLuminance(rgb) {
  if (!rgb) return null
  const [r, g, b] = rgb.map((v) => {
    const c = v / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

export function contrastRatio(a, b) {
  const la = relativeLuminance(a)
  const lb = relativeLuminance(b)
  if (la == null || lb == null) return null
  const [hi, lo] = la > lb ? [la, lb] : [lb, la]
  return (hi + 0.05) / (lo + 0.05)
}

/** Read effective theme values from the live page (resolves CSS variables to rgb triplets). */
export async function themeInfo(page) {
  const raw = await page.evaluate(() => {
    const root = document.documentElement
    const cs = getComputedStyle(root)
    // NOTE: cssText only accepts kebab-case property names (`background-color`, not backgroundColor);
    // using camelCase here silently yielded rgba(0,0,0,0) and made light-theme luminance read as 0.
    const resolveVar = (name, prop = 'background-color') => {
      const probe = document.createElement('div')
      probe.style.cssText = `position:fixed;left:-9999px;top:0;width:1px;height:1px;${prop}:var(${name})`
      document.body.appendChild(probe)
      const value = getComputedStyle(probe).getPropertyValue(prop)
      probe.remove()
      return value
    }
    return {
      htmlClass: root.className,
      darkClass: root.classList.contains('dark'),
      colorScheme: cs.colorScheme,
      canvasRaw: cs.getPropertyValue('--canvas').trim(),
      surfaceRaw: cs.getPropertyValue('--surface').trim(),
      inkRaw: cs.getPropertyValue('--ink').trim(),
      durationRaw: cs.getPropertyValue('--duration').trim(),
      canvasBg: resolveVar('--canvas'),
      surfaceBg: resolveVar('--surface'),
      inkColor: resolveVar('--ink', 'color'),
      bodyBg: getComputedStyle(document.body).backgroundColor,
      bodyColor: getComputedStyle(document.body).color,
      prefersDark: window.matchMedia('(prefers-color-scheme: dark)').matches,
      prefersReducedMotion: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    }
  })
  return {
    ...raw,
    canvasRgb: parseRgb(raw.canvasBg),
    surfaceRgb: parseRgb(raw.surfaceBg),
    inkRgb: parseRgb(raw.inkColor),
    canvasLuminance: relativeLuminance(parseRgb(raw.canvasBg)),
    surfaceLuminance: relativeLuminance(parseRgb(raw.surfaceBg)),
    inkLuminance: relativeLuminance(parseRgb(raw.inkColor)),
  }
}

/** Whether the focused element (or its Element Plus wrapper) shows a visible focus indicator. */
export async function focusIndicator(page) {
  return page.evaluate(() => {
    const el = document.activeElement
    if (!el || el === document.body) return { ok: false, reason: 'body focused' }
    const describe = (node) => {
      const cs = getComputedStyle(node)
      return {
        outlineStyle: cs.outlineStyle, outlineWidth: cs.outlineWidth, outlineColor: cs.outlineColor,
        boxShadow: cs.boxShadow === 'none' ? '' : cs.boxShadow.slice(0, 160),
        borderColor: cs.borderColor,
      }
    }
    const own = describe(el)
    const ow = parseFloat(own.outlineWidth) || 0
    const ownOk = own.outlineStyle !== 'none' && ow >= 1.5
    // Element Plus uses wrapper focus rings (box-shadow) for inputs/selects; accept those too.
    const checkboxInner = el.closest('.el-checkbox')?.querySelector('.el-checkbox__inner')
    const wrapper = el.closest('.el-input__wrapper, .el-select__wrapper, .el-textarea__inner, .el-checkbox__inner') || checkboxInner
    const wrap = wrapper ? describe(wrapper) : null
    const wrapOk = !!wrap && (wrap.boxShadow !== '' || parseFloat(wrap.outlineWidth) >= 1.5)
    const parent = el.parentElement ? describe(el.parentElement) : null
    const parentOk = !!parent && parent.boxShadow !== '' && !ownOk
    return {
      tag: el.tagName.toLowerCase(), own, wrapper: wrap, ownOk, wrapOk, parentOk,
      ok: ownOk || wrapOk || parentOk,
      via: ownOk ? 'outline' : wrapOk ? 'wrapper-ring' : parentOk ? 'parent-ring' : 'none',
    }
  })
}

/** Add a small case-insensitive text match helper for table rows. */
export function anyTextIncludes(texts, needle) {
  return texts.some((t) => String(t).toLowerCase().includes(String(needle).toLowerCase()))
}

export { ARTIFACTS_DIR, QA_TMP_DIR, VIEWPORTS, SEL, mkdirSync, writeFileSync, resolve }
