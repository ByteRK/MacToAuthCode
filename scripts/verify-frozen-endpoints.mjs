/**
 * Acceptance evidence for the two frozen endpoints.
 *
 * Compares the current server/app.ts fragments and invariant dependency files against
 * tests/fixtures/frozen-endpoint-baseline.json captured from the pre-change commit. This is
 * intentionally separate from the behavioural tests in tests/device-api.test.ts.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'

const baseline = JSON.parse(readFileSync('tests/fixtures/frozen-endpoint-baseline.json', 'utf8'))
mkdirSync('artifacts', { recursive: true })
const normalize = (value) => value.replace(/\r\n/g, '\n')
const current = normalize(readFileSync('server/app.ts', 'utf8'))
const sha256 = (value) => createHash('sha256').update(value).digest('hex')

const checks = []
for (const [name, fragment] of Object.entries(baseline.frozen)) {
  if (name === 'files') continue
  const present = current.includes(fragment)
  checks.push({ name, unchanged: present, expectedSha256: sha256(fragment), currentPresent: present })
}

const fileChecks = baseline.frozen.files.map((item) => {
  const exists = existsSync(item.path)
  const currentSha = exists ? sha256(normalize(readFileSync(item.path, 'utf8'))) : null
  return { path: item.path, unchanged: currentSha === item.sha256, expectedSha256: item.sha256, currentSha256: currentSha }
})

let gitDiff = ''
try {
  gitDiff = execFileSync('git', ['diff', '--unified=0', '--', 'server/app.ts'], { encoding: 'utf8' })
} catch {
  gitDiff = ''
}

// Every removed line in app.ts must not touch the frozen fragments.
const frozenLines = Object.entries(baseline.frozen)
  .filter(([name]) => name !== 'files' && !name.includes('Payload') && !name.includes('Text') && !name.includes('Exchange'))
  .map(([, fragment]) => fragment.trim())
const removedLines = gitDiff
  .split(/\r?\n/)
  .filter((line) => line.startsWith('-') && !line.startsWith('---'))
  .map((line) => line.slice(1).trim())
const frozenRemoved = removedLines.filter((line) => frozenLines.includes(line))

const report = {
  verifiedAt: new Date().toISOString(),
  baselineCommit: baseline.baseCommit,
  appFileChanged: sha256(current) !== baseline.appFileSha256,
  routeAndHelperChecks: checks,
  invariantFiles: fileChecks,
  frozenRouteLinesRemovedInGitDiff: frozenRemoved,
  ok: checks.every((item) => item.unchanged) && fileChecks.every((item) => item.unchanged) && frozenRemoved.length === 0,
}
writeFileSync('artifacts/frozen-endpoint-verification.json', JSON.stringify(report, null, 2))
console.log(JSON.stringify(report, null, 2))
if (!report.ok) process.exitCode = 1
