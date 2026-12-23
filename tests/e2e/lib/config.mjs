// Shared constants and path resolution for the browser E2E harness.
// Everything here is QA-only: no production file is modified by the harness.
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { existsSync, readdirSync } from 'node:fs'

export const LIB_DIR = dirname(fileURLToPath(import.meta.url))
export const E2E_DIR = resolve(LIB_DIR, '..')
export const ROOT = resolve(E2E_DIR, '../..')
export const QA_DIR = resolve(ROOT, '.qa')
export const ARTIFACTS_DIR = resolve(ROOT, 'artifacts')
export const SCREENSHOTS_DIR = resolve(ARTIFACTS_DIR, 'screenshots')
export const QA_TMP_DIR = resolve(QA_DIR, 'tmp')
export const QA_LOGS_DIR = resolve(QA_DIR, 'logs')

/** Dedicated QA-only instance credentials. Never reuse real production secrets here. */
export const ADMIN_USER = process.env.QA_ADMIN_USER || 'admin'
export const ADMIN_PASSWORD = process.env.QA_ADMIN_PASSWORD || 'Qa-Login-Only-2026!'
export const OPERATION_PASSWORD = process.env.QA_OPERATION_PASSWORD || 'Qa-Ops-Only-2026!'
export const WRONG_PASSWORD = 'definitely-wrong-password'

export const HOST = '127.0.0.1'
// Full E2E port. (The historical 18080 baseline suite was retired on 2026-12-24 with the legacy admin endpoints.)
export const DEFAULT_PORT = 18081
export const TIMEZONE = 'Asia/Shanghai'

export const VIEWPORTS = {
  desktop: { width: 1440, height: 1000 },
  mobile: { width: 390, height: 844 },
}

export const CHROME_CANDIDATES = [
  process.env.QA_CHROME,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
].filter(Boolean)

export function resolveChromePath() {
  const found = CHROME_CANDIDATES.find((p) => existsSync(p))
  if (!found) throw new Error(`No Chrome/Edge executable found. Tried: ${CHROME_CANDIDATES.join(', ')}`)
  return found
}

/** Chrome version from the version-named folder next to chrome.exe (no process spawn). */
export function chromeVersion(chromePath = resolveChromePath()) {
  try {
    const dir = dirname(chromePath)
    const versions = readdirSync(dir).filter((name) => /^\d+\.\d+\.\d+\.\d+$/.test(name))
    return versions.sort().at(-1) || null
  } catch {
    return null
  }
}

export function argValue(argv, name, fallback = undefined) {
  const prefix = `--${name}=`
  const hit = argv.find((a) => a.startsWith(prefix))
  if (hit) return hit.slice(prefix.length)
  const idx = argv.indexOf(`--${name}`)
  if (idx >= 0 && argv[idx + 1] && !argv[idx + 1].startsWith('--')) return argv[idx + 1]
  return fallback
}

export function hasFlag(argv, name) {
  return argv.includes(`--${name}`) || argv.some((a) => a.startsWith(`--${name}=`))
}

export function timestampSlug(date = new Date()) {
  const p = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`
}
