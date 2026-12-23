/**
 * Validate relative Markdown links in the documentation entry points.
 * Scans README.md, AGENTS.md, .agents/ and docs/ recursively; ignores external URLs,
 * pure anchors, and code spans/fences (where [text](...) is usually an example).
 *
 * Usage: node scripts/check-doc-links.mjs
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, extname, join, relative, resolve } from 'node:path'

const root = process.cwd()
const targets = ['README.md', 'AGENTS.md']

function walk(dir) {
  if (!existsSync(dir)) return []
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walk(full))
    else if (extname(entry.name).toLowerCase() === '.md') out.push(full)
  }
  return out
}

for (const dir of ['.agents', 'docs']) {
  for (const file of walk(resolve(root, dir))) targets.push(relative(root, file).replaceAll('\\', '/'))
}

const linkPattern = /!?\[[^\]]*\]\(\s*(<[^>]+>|[^)\s]+)(?:\s+["'][^"']*["'])?\s*\)/g
const broken = []
let checked = 0

for (const relativeFile of [...new Set(targets)]) {
  const file = resolve(root, relativeFile)
  if (!existsSync(file)) continue
  const lines = readFileSync(file, 'utf8').split(/\r?\n/)
  let inFence = false
  lines.forEach((rawLine, index) => {
    const line = rawLine.replace(/`[^`]*`/g, '')
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence
      return
    }
    if (inFence) return
    for (const match of line.matchAll(linkPattern)) {
      let target = match[1].trim()
      if (target.startsWith('<') && target.endsWith('>')) target = target.slice(1, -1)
      if (/^(?:https?:|mailto:|tel:|data:|javascript:)/i.test(target) || target.startsWith('#')) continue
      target = target.split('#')[0].split('?')[0]
      if (!target) continue
      let decoded = target
      try { decoded = decodeURIComponent(target) } catch { /* keep raw */ }
      const resolved = resolve(dirname(file), decoded)
      checked += 1
      if (!existsSync(resolved)) {
        broken.push({ file: relativeFile, line: index + 1, target, expected: relative(root, resolved).replaceAll('\\', '/') })
      }
    }
  })
}

if (broken.length) {
  console.error(`Found ${broken.length} broken relative link(s) across ${checked} checked target(s):`)
  for (const item of broken) console.error(`- ${item.file}:${item.line} -> ${item.target} (expected ${item.expected})`)
  process.exitCode = 1
} else {
  console.log(`OK: ${checked} relative Markdown links checked across ${new Set(targets).size} docs; no broken targets.`)
}
