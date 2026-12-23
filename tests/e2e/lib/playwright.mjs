// Load playwright-core from the isolated .qa harness dependency directory.
// The project's root package.json / yarn.lock are intentionally left untouched.
import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { QA_DIR, ROOT } from './config.mjs'

function load() {
  const candidates = [
    resolve(QA_DIR, 'node_modules/playwright-core'),
    resolve(ROOT, 'node_modules/playwright-core'),
  ]
  const hit = candidates.find((p) => existsSync(resolve(p, 'package.json')))
  if (!hit) {
    throw new Error(
      'playwright-core is not installed. Run: cd .qa && yarn add playwright-core (see .qa/README.md). ' +
        'Alternative: the harness can run against the Chrome DevTools Protocol driver in .qa/cdp-smoke.mjs.',
    )
  }
  const require = createRequire(resolve(hit, 'package.json'))
  return require(hit)
}

const pw = load()
export const chromium = pw.chromium
export const playwrightVersion = (() => {
  try {
    return createRequire(resolve(QA_DIR, 'package.json'))('playwright-core/package.json').version
  } catch {
    return 'unknown'
  }
})()
