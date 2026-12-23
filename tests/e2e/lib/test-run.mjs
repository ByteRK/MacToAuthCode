// Minimal zero-dependency test runner/reporter for the browser E2E harness.
// Emits a human-readable PASS/FAIL log and artifacts/e2e-report.json.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'
import { ARTIFACTS_DIR, ROOT, SCREENSHOTS_DIR } from './config.mjs'

const nowIso = () => new Date().toISOString()
const safeName = (value) => String(value).replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '')
const rel = (abs) => relative(ROOT, abs).replaceAll('\\', '/')

export class CaseFailure extends Error {}

export class CaseContext {
  constructor(suite, caseDef) {
    this.suite = suite
    this.run = suite.run
    this.def = caseDef
    this.notes = []
    this.warnings = []
    this.evidenceItems = []
    this.page = null
  }

  bindPage(page) {
    this.page = page
    return page
  }

  note(text) {
    this.notes.push(String(text))
  }

  warn(text) {
    this.warnings.push(String(text))
  }

  /** Throw a structured failure when condition is falsy. */
  check(condition, message, details = undefined) {
    if (!condition) {
      const error = new CaseFailure(message)
      if (details !== undefined) error.details = details
      throw error
    }
  }

  equal(actual, expected, message) {
    if (actual !== expected) {
      const error = new CaseFailure(`${message} (expected: ${JSON.stringify(expected)}, actual: ${JSON.stringify(actual)})`)
      error.details = { expected, actual }
      throw error
    }
  }

  includes(haystack, needle, message) {
    const ok = typeof haystack === 'string' && haystack.includes(needle)
    if (!ok) {
      const error = new CaseFailure(`${message} (expected to include: ${JSON.stringify(needle)}, actual: ${JSON.stringify(String(haystack).slice(0, 400))})`)
      error.details = { expectedToInclude: needle, actual: String(haystack).slice(0, 1200) }
      throw error
    }
  }

  /** Attach arbitrary JSON-serialisable evidence to the case. */
  evidence(name, value) {
    this.evidenceItems.push({ type: 'data', name, value })
    return value
  }

  file(name, absPath) {
    this.evidenceItems.push({ type: 'file', name, path: rel(absPath), exists: existsSync(absPath) })
    return absPath
  }

  /**
   * Capture a screenshot under artifacts/screenshots/<area>/<name>.png and attach it to the case.
   * `page` may be omitted if c.bindPage() was called.
   */
  async screenshot(page, name, { area = this.suite.defaultArea || 'desktop', fullPage = true, selector = null } = {}) {
    const target = page || this.page
    if (!target || target.isClosed()) throw new Error('screenshot() requires an open page')
    const dir = resolve(SCREENSHOTS_DIR, area)
    mkdirSync(dir, { recursive: true })
    const file = resolve(dir, `${safeName(name)}.png`)
    if (selector) await target.locator(selector).first().screenshot({ path: file })
    else await target.screenshot({ path: file, fullPage, animations: 'disabled' })
    this.evidenceItems.push({ type: 'screenshot', area, name: safeName(name), path: rel(file) })
    return file
  }
}

export class SuiteContext {
  constructor(run, id, title, options = {}) {
    this.run = run
    this.id = id
    this.title = title
    this.defaultArea = options.area || 'desktop'
    this.cases = []
    this.startedAt = null
    this.finishedAt = null
  }

  async case(id, title, fn, { severity = 'major', area = this.defaultArea, planIds = [], viewport = null } = {}) {
    const def = { id, title, severity, area, planIds, viewport }
    const ctx = new CaseContext(this, def)
    const started = Date.now()
    this.run.log(`  ▶ ${id} ${title}`)
    let status = 'PASS'
    let error = null
    try {
      await fn(ctx)
    } catch (err) {
      status = 'FAIL'
      error = {
        message: err?.message || String(err),
        name: err?.name || 'Error',
        stack: typeof err?.stack === 'string' ? err.stack.split('\n').slice(0, 12).join('\n') : null,
        details: err?.details ?? null,
      }
      // Best-effort failure screenshot, never masks the original error.
      try {
        if (ctx.page && !ctx.page.isClosed()) {
          const dir = resolve(SCREENSHOTS_DIR, 'states')
          mkdirSync(dir, { recursive: true })
          const file = resolve(dir, `fail-${safeName(id)}.png`)
          await ctx.page.screenshot({ path: file, fullPage: true, animations: 'disabled' })
          ctx.evidenceItems.push({ type: 'screenshot', area: 'states', name: `fail-${safeName(id)}`, path: rel(file) })
          // Capture compact page context to make selector/UI failures diagnosable from the report alone.
          try {
            const dump = await ctx.page.evaluate(() => ({
              url: location.href,
              title: document.title,
              bodyText: String(document.body.innerText || '').replace(/\n{2,}/g, '\n').slice(0, 2500),
            }))
            ctx.evidenceItems.push({ type: 'data', name: 'failurePageContext', value: dump })
          } catch { /* ignore */ }
        }
      } catch { /* ignore secondary screenshot failure */ }
    }
    const durationMs = Date.now() - started
    const record = {
      id, title, status, severity, area, planIds,
      durationMs,
      notes: ctx.notes,
      warnings: ctx.warnings,
      evidence: ctx.evidenceItems,
      error,
    }
    this.cases.push(record)
    const icon = status === 'PASS' ? 'PASS' : 'FAIL'
    this.run.log(`  ${icon} ${id} (${durationMs}ms)${ctx.notes.length ? ` — ${ctx.notes[ctx.notes.length - 1]}` : ''}`)
    if (status === 'FAIL') {
      this.run.log(`       ↳ ${error.message}`)
      this.run.defects.push({
        id: `DEF-${id}`,
        title: `${title} — 失败`,
        severity: severity === 'critical' ? 'critical' : severity,
        caseId: id,
        area,
        expected: '计划预期行为（见 tests/e2e/PLAN.md）',
        actual: error.message,
        reproduction: `运行 node tests/e2e/run.mjs 后查看用例 ${id} 与 artifacts/e2e-report.json`,
        evidence: ctx.evidenceItems.filter((e) => e.type === 'screenshot').map((e) => e.path),
      })
    }
    return record
  }

  skip(id, title, reason, { severity = 'minor', area = this.defaultArea, planIds = [] } = {}) {
    this.cases.push({
      id, title, status: 'SKIP', severity, area, planIds, durationMs: 0,
      notes: [reason], warnings: [], evidence: [], error: null,
    })
    this.run.log(`  SKIP ${id} ${title} — ${reason}`)
  }
}

export class QaTestRun {
  constructor({ name = 'e2e', phase = 'full-e2e', reportPath = resolve(ARTIFACTS_DIR, 'e2e-report.json'), environment = {}, plan = 'tests/e2e/PLAN.md' } = {}) {
    this.name = name
    this.phase = phase
    this.reportPath = reportPath
    this.environment = environment
    this.plan = plan
    this.suites = []
    this.defects = []
    this.startedAt = nowIso()
    this.startedMs = Date.now()
    this._suite = null
  }

  log(message) {
    console.log(message)
  }

  async suite(id, title, fn, options = {}) {
    const suite = new SuiteContext(this, id, title, options)
    suite.startedAt = nowIso()
    this._suite = suite
    this.log(`\n━━ ${id} · ${title} ━━`)
    try {
      await fn(suite)
    } catch (error) {
      // A thrown error outside s.case() (e.g. server failed to start) must not lose the report.
      this.log(`  ERROR suite ${id}: ${error.message}`)
      suite.cases.push({
        id: `${id}-SETUP`, title: `${title}（套件准备/清理）`, status: 'FAIL', severity: 'critical', area: options.area || 'desktop', planIds: [], durationMs: 0,
        notes: [], warnings: [], evidence: [],
        error: { message: error.message, stack: String(error.stack || '').split('\n').slice(0, 12).join('\n'), details: null },
      })
      this.defects.push({
        id: `DEF-${id}-SETUP`, title: `${title} — 套件准备/清理失败`, severity: 'critical', caseId: `${id}-SETUP`, area: options.area || 'desktop',
        expected: '套件可正常启动并完成清理', actual: error.message,
        reproduction: `node tests/e2e/run.mjs --suite=${id}`, evidence: [],
      })
    }
    suite.finishedAt = nowIso()
    this.suites.push(suite)
    this._suite = null
    return suite
  }

  /** Report an observation that is not tied to an automated case (UX issue, visual defect, ...). */
  defect(defect) {
    this.defects.push({ id: `DEF-${String(this.defects.length + 1).padStart(2, '0')}`, ...defect })
  }

  buildReport() {
    const cases = this.suites.flatMap((s) => s.cases)
    const count = (status) => cases.filter((c) => c.status === status).length
    const failed = count('FAIL')
    const warnings = cases.reduce((n, c) => n + c.warnings.length, 0)
    const finishedAt = nowIso()
    return {
      schemaVersion: 1,
      name: this.name,
      phase: this.phase,
      status: failed === 0 ? 'PASS' : 'FAIL',
      startedAt: this.startedAt,
      finishedAt,
      durationMs: Date.now() - this.startedMs,
      environment: this.environment,
      plan: this.plan,
      summary: {
        suites: this.suites.length,
        total: cases.length,
        passed: count('PASS'),
        failed,
        skipped: count('SKIP'),
        warnings,
        defects: this.defects.length,
      },
      suites: this.suites.map((s) => {
        const failedInSuite = s.cases.filter((c) => c.status === 'FAIL').length
        return {
          id: s.id, title: s.title,
          status: failedInSuite === 0 ? 'PASS' : 'FAIL',
          startedAt: s.startedAt, finishedAt: s.finishedAt,
          summary: {
            total: s.cases.length,
            passed: s.cases.filter((c) => c.status === 'PASS').length,
            failed: failedInSuite,
            skipped: s.cases.filter((c) => c.status === 'SKIP').length,
          },
          cases: s.cases,
        }
      }),
      defects: this.defects,
      artifacts: {
        report: rel(this.reportPath),
        screenshotsDir: rel(SCREENSHOTS_DIR),
      },
    }
  }

  finish() {
    const report = this.buildReport()
    mkdirSync(dirname(this.reportPath), { recursive: true })
    writeFileSync(this.reportPath, JSON.stringify(report, null, 2) + '\n', 'utf8')
    const s = report.summary
    this.log('\n════════════════════════════════════════')
    this.log(`E2E ${report.status}: ${s.passed}/${s.total} passed, ${s.failed} failed, ${s.skipped} skipped, ${s.defects} defects, ${s.warnings} warnings`)
    this.log(`Report: ${rel(this.reportPath)}`)
    if (report.defects.length) {
      this.log('Defects:')
      for (const d of report.defects) this.log(`  - [${d.severity}] ${d.id} ${d.title}: ${d.actual}`)
    }
    this.log('════════════════════════════════════════')
    return report
  }
}
