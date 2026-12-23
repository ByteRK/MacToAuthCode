#!/usr/bin/env node
// Browser E2E entry point (real system Chrome via playwright-core in .qa/).
//   node tests/e2e/run.mjs --suite=full [--port=18081] [--keep] [--only=auth,layout,...] [--report=artifacts/other.json]
//   --suite=all is an alias of full.
//
// Note (2026-12-24): the pre-refactor `baseline` smoke suite was RETIRED together with the legacy admin
// compatibility endpoints; only the full suite remains. Use QA_LEGACY_DATA_DIR to point the full suite at an
// isolated old-baseline data directory (see tests/e2e/README.md and .agents/development.md).
//
// Requires: cd .qa && yarn add playwright-core axe-core (see .qa/README.md). Root package.json/yarn.lock untouched.
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { argValue, hasFlag } from './lib/config.mjs'
import { E2E_DIR } from './lib/config.mjs'

const argv = process.argv.slice(2)
const suite = argValue(argv, 'suite', 'full')
const port = Number(argValue(argv, 'port', '18081'))
const keep = hasFlag(argv, 'keep')
const only = argValue(argv, 'only', undefined)
const reportPath = argValue(argv, 'report', undefined)

async function main() {
  if (suite === 'baseline') {
    console.error('`--suite=baseline` 已退役：旧构建/旧管理接口的基线冒烟套件已随 2026-12-24 旧接口移除一并删除；请使用 `--suite=full`（必要时用 QA_LEGACY_DATA_DIR 指向独立旧基线数据源）。')
    process.exitCode = 2
    return
  }
  if (suite === 'full' || suite === 'all') {
    const fullEntry = resolve(E2E_DIR, 'suites/full.mjs')
    if (!existsSync(fullEntry)) {
      console.error('完整 E2E 套件入口缺失：tests/e2e/suites/full.mjs')
      process.exitCode = 2
      return
    }
    const { runFull } = await import('./suites/full.mjs')
    const result = await runFull({ port, keep, only, reportPath })
    process.exitCode = result.exitCode
    return
  }
  console.error(`Unknown --suite=${suite}. Supported: full | all（baseline 已退役）`)
  process.exitCode = 2
}

main().catch((error) => {
  console.error('E2E runner crashed:', error)
  process.exitCode = 1
})
