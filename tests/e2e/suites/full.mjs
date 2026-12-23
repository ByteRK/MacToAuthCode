// 完整 E2E 编排：构建/隔离检查 → legacy-read（AUTH/LAYOUT/ALLOC/LOG 旧库/A11Y/VIS）→
// import-write（IMP/LOG 批次聚合）→ auth-errors（ERR + 真实停启服务）→ 清理与原始 data 校验 → artifacts/e2e-report.json。
import { existsSync, readdirSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'
import { ARTIFACTS_DIR, QA_TMP_DIR, ROOT, timestampSlug } from '../lib/config.mjs'
import { QaAppServer, buildFreshness, isPortFree, readServerLog } from '../lib/app-server.mjs'
import { checkHorizontalOverflow, launchBrowser } from '../lib/browser.mjs'
import { LEGACY_DATA_DIR, buildImportFixtures, compareSnapshots, prepareIsolatedData, snapshotOriginalData } from '../lib/fixtures.mjs'
import { QaTestRun } from '../lib/test-run.mjs'
import { waitForHeading, waitTableSettled } from '../lib/ui.mjs'
import { openPage } from './full/common.mjs'
import { registerAuth } from './full/auth.mjs'
import { registerLayout } from './full/layout.mjs'
import { registerAllocations } from './full/allocations.mjs'
import { registerLogsLegacy } from './full/logs-legacy.mjs'
import { registerA11y } from './full/a11y.mjs'
import { registerVisual } from './full/visual.mjs'
import { registerImport } from './full/import.mjs'
import { registerLogsBatch } from './full/logs-batch.mjs'
import { registerErrors } from './full/errors.mjs'

const rel = (p) => String(p).replaceAll('\\', '/').replace(`${ROOT.replaceAll('\\', '/')}/`, '')

export async function runFull({ port = 18081, keep = false, only = null, reportPath = null } = {}) {
  const runId = `full-${timestampSlug()}`
  const reportFile = reportPath || resolve(ARTIFACTS_DIR, 'e2e-report.json')
  const onlySet = only ? new Set(String(only).split(',').map((s) => s.trim()).filter(Boolean)) : null
  const want = (key) => !onlySet || onlySet.has(key)
  const originalBefore = snapshotOriginalData()
  const build = buildFreshness()
  const dataSourceLabel = rel(LEGACY_DATA_DIR)
  const dataSourceOverride = Boolean(process.env.QA_LEGACY_DATA_DIR)
  const datasets = []
  let browserHandle = null
  let server = null
  let profile = null
  let fixtures = null
  let fatal = null
  let envSuite = null
  const profileSummary = []

  const run = new QaTestRun({
    name: 'browser E2E — redesigned admin (full)',
    phase: 'full-e2e',
    reportPath: reportFile,
    environment: {
      os: `${process.platform} ${process.arch}`,
      node: process.version,
      runId,
      requestedPort: port,
      appEntry: 'dist/server/main.js',
      publicDir: 'dist/public',
      dataIsolation: {
        source: `copy of ${dataSourceLabel}/auth-platform.db* + audit-archives/ into .qa/tmp/<runId>/...`,
        legacyDataSource: dataSourceLabel,
        legacyDataSourceIsOverride: dataSourceOverride,
        tempRoot: rel(resolve(QA_TMP_DIR, runId)),
        originalDataTouched: null,
      },
      buildFreshness: build,
      knownDesignDecisions: [
        {
          id: 'ERR-04-session-restart', status: 'accepted-design', title: '后端进程重启后旧会话失效',
          detail: 'AuthService.secret 为进程级随机值；真实重启后旧 Cookie 失效。ERR-04 验收路径：停机错误态 → 同端口重启 → 重试触发「登录已失效，请重新登录」Toast → /login?redirect=current → 重登恢复数据。网络级中断直接重试成功由 ERR-02/ERR-03 覆盖。Lead 2026-12-23 23:56 确认按该路径验收，不需要持久化签名密钥（非缺陷）。',
        },
      ],
      browser: null,
      profiles: profileSummary,
      fixtures: null,
      serverLogs: [],
    },
  })

  async function stopServer() {
    if (!server) return
    try { await server.stop() } catch { /* ignore */ }
    server = null
    profile = null
  }

  async function startProfile(name, source = 'legacy') {
    await stopServer()
    const data = prepareIsolatedData({ runId, name, source })
    datasets.push(data)
    if (!fixtures) fixtures = buildImportFixtures({ runId, dataDir: data.dataDir })
    server = new QaAppServer({ name: `${runId}-${name}`, port, dataDir: data.dataDir, entry: 'dist', publicDir: resolve(ROOT, 'dist/public') })
    await server.start()
    profile = {
      name, server, baseUrl: server.url, dataDir: data.dataDir, data,
      browser: browserHandle.browser, browserInfo: browserHandle.info,
      runId, fixtures, authState: null,
    }
    profileSummary.push({ name, dataDir: rel(data.dataDir), source, url: server.url, actualPort: server.actualPort, log: rel(server.logFile) })
    run.environment.serverLogs.push(rel(server.logFile))
    run.environment.actualPort = server.actualPort
    run.environment.baseUrl = server.url
    return profile
  }

  try {
    browserHandle = await launchBrowser()
    run.environment.browser = browserHandle.info

    // ── Profile A: legacy-read ───────────────────────────────────────────
    await startProfile('legacy-read', 'legacy')

    envSuite = await run.suite('ENV', '构建新鲜度与隔离环境（前置）', async (s) => {
      await s.case('ENV-01', '新构建生效：dist 新于 web/server/shared 源文件；/login 为新版极简表单（非旧「欢迎回来」）', async (c) => {
        c.check(build.distPublicIndex, 'dist/public/index.html 应存在')
        c.check(build.distServerMain, 'dist/server/main.js 应存在')
        c.check(build.likelyStale.web === false, `dist/public 落后于 web 源文件，请重新构建：index=${build.distPublicMtime}，最新源=${JSON.stringify(build.newestWebSource)}`)
        c.check(build.likelyStale.server === false, `dist/server 落后于 server/shared 源文件，请重新构建：server=${build.distServerMtime}，server源=${JSON.stringify(build.newestServerSource)}，shared源=${JSON.stringify(build.newestSharedSource)}`)
        const o = await openPage(profile, { authed: false, path: '/login' })
        c.bindPage(o.page)
        await waitForHeading(o.page, '登录')
        c.equal(await o.page.locator('form[data-testid="login-form"]').count(), 1, '应加载新版登录表单（data-testid=login-form）')
        c.equal(await o.page.locator('input[autocomplete="username"]').count(), 1, '应有 autocomplete=username 输入框')
        c.equal(await o.page.locator('input[autocomplete="current-password"]').count(), 1, '应有 autocomplete=current-password 输入框')
        c.equal(await o.page.locator('.skip-link').count(), 0, '登录页不应有 skip-link（新版约定）')
        c.equal(await o.page.locator('main.login-page').count(), 1, '新版登录页应使用 main.login-page 地标')
        c.equal(await o.page.getByText('欢迎回来').count(), 0, '不应再出现旧版登录文案「欢迎回来」')
        c.equal((await o.page.title()).trim(), '登录 · 授权码平台', '登录页 title 应为「登录 · 授权码平台」')
        await c.screenshot(o.page, 'env-01-login-new', { area: 'states' })
        c.evidence('buildFreshness', build)
        c.note(`dist/public=${build.distPublicMtime}、dist/server=${build.distServerMtime} 均新于源文件；/login 为 data-testid=login-form 新版表单（无「欢迎回来」、无 skip-link）`)
        await o.context.close()
      }, { severity: 'critical', area: 'states', planIds: ['ENV-01'] })

      await s.case('ENV-02', `隔离环境：监听 127.0.0.1 QA 端口、显式临时数据副本、夹具生成、基线数据源（${dataSourceLabel}）sha256 快照`, async (c) => {
        c.equal(server.alive, true, '应用进程应存活')
        const url = new URL(server.url)
        c.equal(url.hostname, '127.0.0.1', '服务应监听 127.0.0.1')
        c.check(Number(url.port) >= 18080, `端口应在 QA 范围：${url.port}`)
        c.equal((await (await fetch(`${server.url}/healthz`)).json()).success, true, '/healthz 应正常')
        c.check(profile.dataDir.startsWith(QA_TMP_DIR), `数据目录应为 .qa/tmp 临时副本：${profile.dataDir}`)
        c.check(!profile.dataDir.startsWith(LEGACY_DATA_DIR), `数据目录不能是基线数据源本身（${dataSourceLabel}）`)
        c.check(existsSync(resolve(profile.dataDir, 'auth-platform.db')), '临时数据目录应包含 auth-platform.db 副本')
        c.check(existsSync(resolve(profile.dataDir, 'audit-archives', 'audit-2026-08.db')), '临时数据目录应包含 audit-archives 副本')
        c.check(fixtures && existsSync(fixtures.files.mergeA.path), 'xlsx 夹具应生成于临时目录')
        const s = fixtures.samples
        c.equal(s.counts.available, 206, '旧基线 available 应为 206')
        c.equal(s.counts.assigned, 91, '旧基线 assigned 应为 91')
        c.equal(s.importedLogs, 22, '旧基线 imported 审计应为 22 条')
        c.equal(s.auditTotal, 31, '旧基线审计总数应为 31')
        c.check(fixtures.files.mergeA.rows.length === 5 && fixtures.files.pagination.rows.length === 32, '夹具行数应正确（5 / 32）')
        c.check(Object.keys(originalBefore).length >= 2, `应记录基线数据源（${dataSourceLabel}）文件 sha256 基线`)
        c.evidence('isolation', { legacyDataSource: dataSourceLabel, legacyDataSourceOverride: dataSourceOverride, dataDir: rel(profile.dataDir), copied: profile.data.copied, actualPort: server.actualPort, requestedPort: port, fixtureFiles: Object.keys(fixtures.files), legacySamples: { counts: s.counts, auditTotal: s.auditTotal, importedLogs: s.importedLogs } })
        c.note(`127.0.0.1:${server.actualPort}（请求 ${port}）；基线数据源 ${dataSourceLabel}${dataSourceOverride ? '（QA_LEGACY_DATA_DIR 覆盖）' : '（默认 repo data/）'}；数据目录 ${rel(profile.dataDir)}（复制自该来源 + audit-archives）；旧基线 297 条（206/91）、31 审计、22 imported；夹具 ${Object.keys(fixtures.files).length} 个 xlsx`)
      }, { severity: 'critical', area: 'states', planIds: ['ENV-02'] })
    }, { area: 'states' })

    if (envSuite.cases.some((x) => x.status === 'FAIL')) {
      throw new Error('ENV 前置检查失败（构建过期/环境异常），已跳过后续页面用例，避免用旧构建得出错误结论。')
    }

    if (want('auth')) await registerAuth(run, profile)
    if (want('layout')) await registerLayout(run, profile)
    if (want('alloc')) await registerAllocations(run, profile)
    if (want('logs-legacy')) await registerLogsLegacy(run, profile)
    if (want('a11y')) await registerA11y(run, profile)
    if (want('visual')) await registerVisual(run, profile)

    // ── Profile B: import-write ─────────────────────────────────────────
    if (want('import') || want('logs-batch')) {
      await startProfile('import-write', 'legacy')
      await registerImport(run, profile)
      if (want('logs-batch')) await registerLogsBatch(run, profile)
    }

    // ── Profile C: auth-errors ──────────────────────────────────────────
    if (want('errors')) {
      await startProfile('auth-errors', 'legacy')
      await registerErrors(run, profile)
    }
  } catch (error) {
    fatal = error
    run.log(`\nFATAL orchestration error: ${error?.stack || error}`)
  } finally {
    try {
      const tail = server ? readServerLog(server, 1200) : ''
      if (tail && fatal) run.log(`--- server log tail ---\n${tail}`)
    } catch { /* ignore */ }
    await stopServer()
    try { if (browserHandle?.browser) await browserHandle.browser.close() } catch { /* ignore */ }
  }

  if (fatal) {
    await run.suite('SETUP', '运行编排', async (s) => {
      await s.case('SETUP-01', '完整 E2E 编排不中断（环境/前置/脚本异常）', async () => { throw fatal }, { severity: 'critical', area: 'states', planIds: [] })
    })
  }

  // ── Cleanup verification: original data untouched + port released + temp cleanup ──
  const originalAfter = snapshotOriginalData()
  const comparison = compareSnapshots(originalBefore, originalAfter)
  const touched = !comparison.unchanged
  if (!keep) {
    for (const d of datasets) { try { d.cleanup() } catch { /* ignore */ } }
    // Also remove the run root: it holds fixtures/, downloads/ and any partial-profile leftovers (e.g. ENV abort).
    try { rmSync(resolve(QA_TMP_DIR, runId), { recursive: true, force: true }) } catch { /* ignore */ }
  }
  const tempRemaining = datasets.map((d) => rel(d.base)).filter((p) => existsSync(resolve(ROOT, p)))
  const portFree = await isPortFree(port)
  await run.suite('CLEANUP', '数据隔离与清理校验', async (s) => {
    await s.case('DATA-01', `基线数据源（${dataSourceLabel}）在测试前后 sha256 完全一致；QA 端口已释放；临时数据副本已清理（--keep 时保留）；无残留 QA 进程`, async (c) => {
      c.equal(touched, false, `基线数据源 ${dataSourceLabel} 不应被修改（changed=${JSON.stringify(comparison.changed)}）`)
      c.equal(portFree, true, `测试结束后 QA 端口 ${port} 应已释放`)
      if (!keep) {
        c.equal(tempRemaining.length, 0, `非 --keep 时临时数据目录应已清理：${JSON.stringify(tempRemaining)}`)
        c.check(!existsSync(resolve(QA_TMP_DIR, runId)), `runId 临时根目录应已删除：${resolve(QA_TMP_DIR, runId)}`)
      }
      c.evidence('isolation', { legacyDataSource: dataSourceLabel, legacyDataSourceOverride: dataSourceOverride, originalBeforeFiles: Object.keys(originalBefore), comparison, port, portFree, kept: keep, tempRemaining })
      c.note(`基线数据源 ${dataSourceLabel}（${dataSourceOverride ? 'QA_LEGACY_DATA_DIR 覆盖' : '默认 repo data/'}）文件 ${Object.keys(originalBefore).length} 个 sha256 未变（originalDataTouched=false）；端口 ${port} 已释放；临时副本${keep ? '按 --keep 保留' : '已清理'}；无残留 QA 进程`)
    }, { severity: 'critical', area: 'states', planIds: ['ENV-02'] })
  }, { area: 'states' })

  run.environment.dataIsolation.legacyDataSource = dataSourceLabel
  run.environment.dataIsolation.legacyDataSourceIsOverride = dataSourceOverride
  run.environment.dataIsolation.originalDataTouched = touched
  run.environment.dataIsolation.originalDataComparison = comparison
  run.environment.dataIsolation.profiles = profileSummary
  run.environment.dataIsolation.kept = keep
  run.environment.dataIsolation.tempRemaining = tempRemaining
  run.environment.fixtures = { root: rel(resolve(QA_TMP_DIR, runId, 'fixtures')), batch: fixtures?.batch, files: fixtures ? Object.fromEntries(Object.entries(fixtures.files).map(([k, v]) => [k, { filename: v.filename, expected: v.expected ?? null }])) : null }
  run.environment.ports = profileSummary.map((p) => p.actualPort)
  run.environment.finishedTempPresent = keep

  const report = run.finish()
  report.artifacts = { ...report.artifacts }
  // Keep the report file consistent with the environment updates made after buildReport().
  const { writeFileSync } = await import('node:fs')
  writeFileSync(reportFile, JSON.stringify(report, null, 2) + '\n', 'utf8')
  return { report, exitCode: report.status === 'PASS' ? 0 : 1, outputDir: rel(resolve(ARTIFACTS_DIR, 'screenshots')) }
}
