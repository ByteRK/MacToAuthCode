import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Database } from './database.js'
import { getMigrationStatus, LATEST_SCHEMA_VERSION } from './migrations.js'
import { restoreDatabaseBackup } from './restore.js'

/**
 * Database maintenance CLI (run with tsx):
 *   node ./node_modules/tsx/dist/cli.mjs server/db/cli.ts status
 *   node ./node_modules/tsx/dist/cli.mjs server/db/cli.ts migrate
 *   node ./node_modules/tsx/dist/cli.mjs server/db/cli.ts restore <backup.db> [--force]
 *
 * Options: --db <file> | --data-dir <dir> | --json | --force
 * Defaults: data dir from --data-dir or AUTH_PLATFORM_DATA_DIR or ./data; database <dataDir>/auth-platform.db.
 */

const USAGE = `用法：
  tsx server/db/cli.ts status   [--db <文件>] [--data-dir <目录>] [--json]
  tsx server/db/cli.ts migrate  [--db <文件>] [--data-dir <目录>] [--json]
  tsx server/db/cli.ts restore <备份文件> [--db <文件>] [--data-dir <目录>] [--force] [--json]

说明：
  status   只读查看当前 schema 版本、迁移台账、待执行迁移与备份（不会自动迁移）。
  migrate  执行所有待执行迁移；旧库会先自动备份到 <dataDir>/backups/。
  restore  先校验备份，再给当前库做安全备份（pre-restore-*.db），最后覆盖目标库并校验。
           请先停止正在使用目标数据库的服务；检测到 WAL/SHM 文件时需加 --force。
  默认数据库：<dataDir>/auth-platform.db，dataDir 取 --data-dir / AUTH_PLATFORM_DATA_DIR / ./data。
  程序启动时会自动执行与 migrate 相同的迁移；如需查看/恢复请使用本命令。`

interface ParsedArgs {
  command: string
  positional: string[]
  db?: string
  dataDir?: string
  force: boolean
  json: boolean
  help: boolean
}

function parseArgs(argv: string[]): ParsedArgs {
  const parsed: ParsedArgs = { command: '', positional: [], force: false, json: false, help: false }
  const takeValue = (index: number, inline: string | undefined, name: string): [string, number] => {
    if (inline !== undefined) return [inline, index]
    const next = argv[index + 1]
    if (next === undefined || next.startsWith('--')) throw new Error(`参数 ${name} 缺少取值`)
    return [next, index + 1]
  }
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    if (arg === '--help' || arg === '-h') { parsed.help = true; continue }
    if (arg === '--force') { parsed.force = true; continue }
    if (arg === '--json') { parsed.json = true; continue }
    const eq = arg.indexOf('=')
    const name = eq >= 0 ? arg.slice(0, eq) : arg
    const inline = eq >= 0 ? arg.slice(eq + 1) : undefined
    if (name === '--db') { const [value, next] = takeValue(index, inline, '--db'); parsed.db = value; index = next; continue }
    if (name === '--data-dir') { const [value, next] = takeValue(index, inline, '--data-dir'); parsed.dataDir = value; index = next; continue }
    if (arg.startsWith('-')) throw new Error(`未知参数：${arg}`)
    if (!parsed.command) parsed.command = arg
    else parsed.positional.push(arg)
  }
  return parsed
}

function resolvePaths(args: ParsedArgs): { databasePath: string; dataDir: string } {
  const explicitDataDir = args.dataDir ? resolve(args.dataDir) : undefined
  const defaultDataDir = resolve(process.env.AUTH_PLATFORM_DATA_DIR ?? join(process.cwd(), 'data'))
  const dataDir = explicitDataDir ?? (args.db ? dirname(resolve(args.db)) : defaultDataDir)
  const databasePath = args.db ? resolve(args.db) : join(dataDir, 'auth-platform.db')
  return { databasePath, dataDir }
}

function printStatus(databasePath: string, dataDir: string, json: boolean): number {
  const status = getMigrationStatus(databasePath, { dataDir })
  if (json) {
    console.log(JSON.stringify({ ok: status.checksumErrors.length === 0, latestVersion: LATEST_SCHEMA_VERSION, ...status }, null, 2))
    return status.checksumErrors.length ? 1 : 0
  }
  console.log(`数据库：${status.databasePath}`)
  console.log(`数据目录：${status.dataDir ?? '-'}`)
  console.log(`文件状态：${status.exists ? '存在' : '不存在（首次启动/执行 migrate 时会创建并迁移到最新版本）'}`)
  console.log(`schema_meta：${status.schemaVersion ?? '无'}；实际结构检测：v${status.detectedVersion}；当前有效版本：v${status.effectiveVersion}；程序支持最新：v${LATEST_SCHEMA_VERSION}`)
  console.log(`待执行迁移：${status.pending.length ? status.pending.map((item) => `v${item.version} ${item.name}`).join('、') : '无'}`)
  console.log('迁移台账：')
  if (!status.ledger.length) console.log('  （暂无记录）')
  for (const row of status.ledger) {
    const parts = [`#${row.id} v${row.version} ${row.name} [${row.status}]`, `started=${row.started_at}`, `applied=${row.applied_at ?? '-'}`, `duration=${row.duration_ms}ms`]
    if (row.backup_path) parts.push(`backup=${row.backup_path}`)
    if (row.error_message) parts.push(`error=${row.error_message}`)
    console.log(`  ${parts.join(' | ')}`)
  }
  console.log(`迁移前备份（${status.backups.length}）：${status.backups.length ? status.backups.join('、') : '无'}`)
  console.log(`迁移日志：${status.logFile ?? '-'}`)
  console.log(`checksum 校验：${status.checksumErrors.length ? `失败：${status.checksumErrors.join('；')}` : '通过'}`)
  return status.checksumErrors.length ? 1 : 0
}

function printMigrate(databasePath: string, dataDir: string, json: boolean): number {
  const database = new Database(databasePath, { dataDir })
  try {
    const outcome = database.migration
    const result = outcome ?? { fromVersion: 0, toVersion: 0, applied: [], seeded: [], backupPath: null, logFile: null }
    if (json) {
      console.log(JSON.stringify({ ok: true, databasePath, dataDir, latestVersion: LATEST_SCHEMA_VERSION, ...result }, null, 2))
    } else {
      console.log(`数据库：${databasePath}`)
      console.log(`迁移前版本：v${result.fromVersion}；迁移后版本：v${result.toVersion}（程序最新 v${LATEST_SCHEMA_VERSION}）`)
      console.log(`本次执行：${result.applied.length ? result.applied.map((v) => `v${v}`).join('、') : '无（已是最新）'}`)
      if (result.seeded.length) console.log(`已有结构基线登记：${result.seeded.map((v) => `v${v}`).join('、')}`)
      console.log(`迁移前备份：${result.backupPath ?? '无（新库或无需备份）'}`)
      console.log(`迁移日志：${result.logFile ?? '-'}`)
    }
    return 0
  } finally {
    database.close()
  }
}

async function main(argv = process.argv.slice(2)): Promise<number> {
  let args: ParsedArgs
  try { args = parseArgs(argv) } catch (error) {
    console.error((error as Error).message)
    console.error(USAGE)
    return 2
  }
  if (args.help || !args.command) { console.log(USAGE); return args.help ? 0 : 2 }
  const { databasePath, dataDir } = resolvePaths(args)

  if (args.command === 'status') return printStatus(databasePath, dataDir, args.json)

  if (args.command === 'migrate') {
    try {
      return printMigrate(databasePath, dataDir, args.json)
    } catch (error) {
      if (args.json) console.error(JSON.stringify({ ok: false, error: (error as Error).message }, null, 2))
      else console.error(`迁移失败：${(error as Error).message}`)
      return 1
    }
  }

  if (args.command === 'restore') {
    const backup = args.positional[0]
    if (!backup) {
      console.error('restore 需要指定备份文件：restore <backup.db>')
      return 2
    }
    if (!existsSync(backup)) {
      console.error(`备份文件不存在：${resolve(backup)}`)
      return 1
    }
    try {
      const result = restoreDatabaseBackup({ backupPath: backup, databasePath, dataDir, force: args.force })
      if (args.json) console.log(JSON.stringify({ ok: true, ...result }, null, 2))
      else {
        console.log(`已恢复数据库：${result.databasePath}`)
        console.log(`使用备份：${result.backupPath}（schema v${result.schemaVersion ?? '?'}）`)
        console.log(`恢复前安全备份：${result.safetyBackup ?? '无（目标原先不存在）'}`)
        console.log('提示：若恢复的是迁移前备份（如 v2），下次启动程序会自动重新迁移并回填历史导入批次。')
      }
      return 0
    } catch (error) {
      if (args.json) console.error(JSON.stringify({ ok: false, error: (error as Error).message }, null, 2))
      else console.error(`恢复失败：${(error as Error).message}`)
      return 1
    }
  }

  console.error(`未知命令：${args.command}`)
  console.error(USAGE)
  return 2
}

const isDirectRun = process.argv[1] ? resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url)) : false
if (isDirectRun) {
  main().then((code) => { process.exitCode = code }).catch((error) => { console.error(error); process.exitCode = 1 })
}

export { main, parseArgs }
