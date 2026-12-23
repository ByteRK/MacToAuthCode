/**
 * Geometry-level regression for the form alignment bug reported after the main delivery:
 * when only one field in a two-column form has a bottom hint/error, the paired inputs must
 * still share the same top edge and control height.
 *
 * Usage: start the app on BASE_URL, then run with ADMIN_USER/ADMIN_PASSWORD env vars.
 * Playwright-core is resolved from the isolated QA tooling directory (.qa/node_modules).
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { chromium } = require('../.qa/node_modules/playwright-core')

const baseUrl = process.env.BASE_URL || 'http://127.0.0.1:18112'
const username = process.env.ADMIN_USER || 'admin'
const password = process.env.ADMIN_PASSWORD || 'Smoke-Password-1!'
const chromePath = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const outputDir = 'artifacts/form-alignment'
mkdirSync(outputDir, { recursive: true })

const browser = await chromium.launch({ headless: true, executablePath: chromePath })
const page = await browser.newPage({ viewport: { width: 1848, height: 918 } })
const checks = []

async function login() {
  await page.goto(`${baseUrl}/login`)
  await page.locator('input[autocomplete="username"]').fill(username)
  await page.locator('input[type="password"]').fill(password)
  await page.locator('[data-testid="login-submit"]').click()
  await page.waitForURL((url) => new URL(url).pathname === '/', { timeout: 12000 })
}

async function snapshotFields(selector) {
  return page.evaluate((selector) => {
    return [...document.querySelectorAll(selector)].map((stack, index) => {
      const control = stack.querySelector('.el-input__wrapper, .el-select__wrapper, .el-textarea__inner')
      const label = stack.querySelector('.field-label, .el-form-item__label')
      const hint = stack.querySelector('.field-hint, .field-error, .el-form-item__error')
      if (!control) return null
      const rect = control.getBoundingClientRect()
      const stackRect = stack.getBoundingClientRect()
      return {
        index,
        label: (label?.innerText || '').trim(),
        inputTop: Math.round(rect.top * 10) / 10,
        inputLeft: Math.round(rect.left * 10) / 10,
        inputHeight: Math.round(rect.height * 10) / 10,
        stackTop: Math.round(stackRect.top * 10) / 10,
        hint: hint ? hint.innerText.trim() : '',
      }
    }).filter(Boolean)
  }, selector)
}

function checkRows(name, fields, { requireAllPairs = false } = {}) {
  const rows = []
  for (const field of fields) {
    const existing = rows.find((row) => Math.abs(row[0].stackTop - field.stackTop) <= 2)
    if (existing) existing.push(field)
    else rows.push([field])
  }
  for (const row of rows) {
    if (row.length < 2) continue
    const tops = row.map((f) => f.inputTop)
    const heights = row.map((f) => f.inputHeight)
    const topDelta = Math.round((Math.max(...tops) - Math.min(...tops)) * 10) / 10
    const heightDelta = Math.round((Math.max(...heights) - Math.min(...heights)) * 10) / 10
    check(name, `row ${row.map((f) => f.label).join(' / ')}`, topDelta <= 1 && heightDelta <= 1, {
      topDelta,
      heightDelta,
      inputs: row.map((f) => ({ label: f.label, top: f.inputTop, height: f.inputHeight, hint: f.hint })),
    })
  }
  if (requireAllPairs && fields.length % 2 !== 0) {
    check(name, 'expected paired two-column fields', false, { count: fields.length })
  }
}

function check(scope, name, ok, details) {
  checks.push({ scope, name, ok: Boolean(ok), details })
}

try {
  await login()

  // Telnet writer — includes one-field-only hints (port / NIC / path) and an error below host.
  await page.goto(`${baseUrl}/telnet-writer`)
  await page.waitForTimeout(700)
  checkRows('telnet', await snapshotFields('.writer-form .field-stack'), { requireAllPairs: true })
  await page.screenshot({ path: `${outputDir}/telnet-aligned.png` })

  // Trigger host error while port still has its hint; paired inputs must remain aligned.
  const host = page.locator('#telnet-host')
  await host.focus()
  await page.keyboard.press('Tab')
  await page.waitForTimeout(350)
  const telnetWithError = await snapshotFields('.writer-form .field-stack')
  const hostError = telnetWithError.find((field) => field.label === '设备 IP 地址')
  check('telnet', 'host error shown while corresponding port hint remains', /请输入设备 IP 地址或主机名/.test(hostError?.hint ?? ''), {
    hostHint: hostError?.hint,
    portHint: telnetWithError.find((field) => field.label === 'Telnet 端口')?.hint,
  })
  checkRows('telnet-error', telnetWithError, { requireAllPairs: true })
  await page.screenshot({ path: `${outputDir}/telnet-host-error-aligned.png` })

  // ADB writer — PID has no hint; ADB device has a hint. NIC/path both have hints.
  await page.goto(`${baseUrl}/adb-writer`)
  await page.waitForTimeout(700)
  checkRows('adb', await snapshotFields('.writer-form .field-stack'))
  await page.screenshot({ path: `${outputDir}/adb-aligned.png` })

  // Import — default PID has a hint below; batch has its short note beside the label.
  await page.goto(`${baseUrl}/import`)
  await page.waitForTimeout(700)
  checkRows('import', await snapshotFields('.import-fields .field-stack'))
  await page.screenshot({ path: `${outputDir}/import-aligned.png` })

  // Inventory create dialog — show required-field errors under some fields only.
  await page.goto(`${baseUrl}/inventory`)
  await page.waitForTimeout(800)
  await page.getByRole('button', { name: /新增授权码/ }).click()
  await page.waitForTimeout(350)
  await page.locator('.app-dialog:visible').getByRole('button', { name: /保存/ }).click()
  await page.waitForTimeout(450)
  const inventoryFields = await snapshotFields('.schema-form .el-form-item')
  checkRows('inventory-dialog', inventoryFields)
  check('inventory-dialog', 'required errors are visible for PID/DID/License', inventoryFields.filter((field) => /^请输入/.test(field.hint)).length >= 3, {
    hints: inventoryFields.map((field) => `${field.label}: ${field.hint}`),
  })
  await page.screenshot({ path: `${outputDir}/inventory-errors-aligned.png` })

  const failed = checks.filter((item) => !item.ok)
  const report = {
    checkedAt: new Date().toISOString(),
    baseUrl,
    viewport: { width: 1848, height: 918 },
    rule: 'Paired inputs in the same form row must share top (delta <= 1px) and control height (delta <= 1px), regardless of per-field hints/errors.',
    total: checks.length,
    passed: checks.length - failed.length,
    failed: failed.length,
    checks,
    screenshots: [
      'artifacts/form-alignment/telnet-aligned.png',
      'artifacts/form-alignment/telnet-host-error-aligned.png',
      'artifacts/form-alignment/adb-aligned.png',
      'artifacts/form-alignment/import-aligned.png',
      'artifacts/form-alignment/inventory-errors-aligned.png',
    ],
  }
  writeFileSync('artifacts/form-alignment-verification.json', JSON.stringify(report, null, 2))
  console.log(JSON.stringify({ total: report.total, passed: report.passed, failed: report.failed, checks: checks.map(({ scope, name, ok, details }) => ({ scope, name, ok, topDelta: details?.topDelta, heightDelta: details?.heightDelta })) }, null, 2))
  if (failed.length) process.exitCode = 1
} finally {
  await browser.close()
}
