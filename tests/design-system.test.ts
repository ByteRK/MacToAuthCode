import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

function walk(dir: string, filter: (path: string) => boolean, output: string[] = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) walk(full, filter, output)
    else if (filter(full)) output.push(full)
  }
  return output
}

const webFiles = walk('web', (path) => /\.(vue|ts|css)$/.test(path) && !path.endsWith('fontawesome.css'))
const vueFiles = webFiles.filter((path) => path.endsWith('.vue'))
const viewFiles = readdirSync('web/views').filter((file) => file.endsWith('.vue')).map((file) => join('web/views', file))

describe('design system constraints', () => {
  it('uses only FontAwesome 7 Pro for application icons and registers every glyph locally', () => {
    const packageJson = JSON.parse(readFileSync('package.json', 'utf8')) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> }
    const deps = { ...packageJson.dependencies, ...packageJson.devDependencies }
    expect(deps['lucide-vue-next']).toBeUndefined()
    expect(deps['@element-plus/icons-vue']).toBeUndefined()

    const iconSource = readFileSync('web/components/icons.ts', 'utf8')
    const classes = [...new Set([...iconSource.matchAll(/fa-solid fa-([a-z0-9-]+)/g)].map((match) => match[1]))]
    const subset = readFileSync('web/styles/fontawesome.css', 'utf8')
    expect(classes.length).toBeGreaterThan(60)
    for (const name of classes) {
      expect(new RegExp(`\\.fa-${name}(?=[,{])`).test(subset), `FontAwesome subset misses ${name}`).toBe(true)
    }
    for (const file of vueFiles) {
      const source = readFileSync(file, 'utf8')
      expect(source, `${file} imports lucide`).not.toMatch(/lucide/i)
      expect(source, `${file} imports another icon package`).not.toMatch(/@element-plus\/icons-vue|heroicons|iconify|font-awesome-vue/i)
    }
  })

  it('keeps page styles centralized in tokens + global/component styles', () => {
    for (const file of vueFiles) {
      const source = readFileSync(file, 'utf8')
      expect(source, `${file} should not define page-scoped <style>`).not.toMatch(/<style[\s>]/i)
      expect(source, `${file} should not use inline visual style for static styling`).not.toMatch(/\sstyle="[^"]*(?:color|background|font-size|padding|margin|border-radius)\s*:/i)
    }
    const tokens = readFileSync('web/styles/tokens.css', 'utf8')
    expect(tokens).toContain('--canvas:')
    expect(tokens).toContain('--accent:')
    expect(tokens).toContain('--space-4: 16px')
    expect(tokens).toContain('--text-base: 14px')
    expect(tokens).toContain('prefers-color-scheme: dark')
    expect(tokens).toContain('prefers-reduced-motion: reduce')
    for (const sheet of ['base.css', 'components.css', 'element.css', 'pages-common.css', 'pages-workbench.css', 'pages-records.css', 'pages-writers.css', 'pages-snapshots.css']) {
      expect(statSync(join('web/styles', sheet)).size, `${sheet} should exist and not be empty`).toBeGreaterThan(40)
    }
    const indexCss = readFileSync('web/styles/index.css', 'utf8')
    for (const sheet of ['tokens.css', 'fontawesome.css', 'base.css', 'components.css', 'element.css', 'pages-common.css', 'pages-workbench.css', 'pages-records.css', 'pages-writers.css', 'pages-snapshots.css']) {
      expect(indexCss).toContain(sheet)
    }
    const snapshotsCss = readFileSync('web/styles/pages-snapshots.css', 'utf8')
    expect(snapshotsCss, 'pages-snapshots.css should consume tokens instead of raw colours').not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/)
  })

  it('isolates pages from raw transport URLs and toast/message implementations', () => {
    for (const file of viewFiles) {
      const source = readFileSync(file, 'utf8')
      expect(source, `${file} should call API adapters`).not.toMatch(/['"`]\/api\//)
      expect(source, `${file} still uses ElMessage`).not.toMatch(/ElMessage(Box)?\b/)
      expect(source, `${file} still uses fetch directly`).not.toMatch(/\bfetch\s*\(/)
    }
    const adapterFiles = ['authApi.ts', 'codesApi.ts', 'pidsApi.ts', 'importApi.ts', 'recordsApi.ts', 'countersApi.ts', 'hardwareApi.ts', 'exportsApi.ts', 'dashboardApi.ts', 'mirrorApi.ts', 'dataUploadApi.ts', 'deviceRemarksApi.ts']
    for (const file of adapterFiles) {
      expect(statSync(join('web/api', file)).size, `${file} should exist`).toBeGreaterThan(100)
    }
  })

  it('keeps the snapshot and data-upload surfaces on the auth-data contract', () => {
    const snapshotView = readFileSync('web/views/SnapshotsView.vue', 'utf8')
    expect(snapshotView).toContain('mirrorApi.preview')
    expect(snapshotView).toContain('mirrorApi.import')
    expect(snapshotView).toContain("'.tar.gz,.tgz")
    expect(snapshotView).toContain('将清除本地全部数据并替换为所选快照')
    expect(snapshotView).toContain('AppDialog')
    expect(snapshotView).not.toMatch(/<(?:PageHeader|ContentCard|AppDialog|ConfirmDialog)\b[^>]*\b:?description=/)
    expect(snapshotView).not.toMatch(/\b(?:window\.)?(?:confirm|alert|prompt)\s*\(/)

    const mirrorApiSource = readFileSync('web/api/mirrorApi.ts', 'utf8')
    expect(mirrorApiSource).toContain("'/api/admin/mirror/status'")
    expect(mirrorApiSource).toContain("'/api/admin/mirror/preview'")
    expect(mirrorApiSource).toContain("'/api/admin/mirror/import'")
    expect(mirrorApiSource).toContain("'content-type': 'application/gzip'")
    expect(mirrorApiSource).not.toMatch(/FormData|multipart/i)

    const dataUploadSource = readFileSync('web/api/dataUploadApi.ts', 'utf8')
    expect(dataUploadSource).toContain("'/api/admin/data-upload/status'")
    expect(dataUploadSource).toContain("'/api/admin/data-upload/run'")

    const apiIndex = readFileSync('web/api/index.ts', 'utf8')
    expect(apiIndex).toContain("export { mirrorApi } from './mirrorApi'")
    expect(apiIndex).toContain("export { dataUploadApi } from './dataUploadApi'")

    const overview = readFileSync('web/views/OverviewView.vue', 'utf8')
    expect(overview).toContain('dataUploadApi.status')
    expect(overview).toContain('dataUploadApi.run')
    expect(overview).toContain('立即上报')
    expect(overview).toContain('失败原因')
  })

  it('supports keyboard search and respects open overlays', () => {
    const filters = readFileSync('web/components/RecordFilters.vue', 'utf8')
    expect(filters).toContain("event.key !== '/'")
    expect(filters).toContain('hasVisibleOverlay')
    expect(filters).toContain(".el-overlay, .el-drawer, .app-dialog")
    expect(filters).toContain(".app-shell.nav-open")
    const layout = readFileSync('web/layouts/AppLayout.vue', 'utf8')
    expect(layout).toContain('class="skip-link"')
    expect(layout).toContain('aria-current')
    expect(layout).toContain(':inert="sidebarInert"')
  })

  it('keeps form controls top-aligned when only one field has a hint or error', () => {
    const components = readFileSync('web/styles/components.css', 'utf8')
    const fieldStack = /\.field-stack\s*\{([\s\S]*?)\}/.exec(components)?.[1] ?? ''
    expect(fieldStack).toMatch(/display:\s*flex/)
    expect(fieldStack).toMatch(/flex-direction:\s*column/)
    expect(fieldStack).toMatch(/justify-content:\s*flex-start/)
    // A flex column keeps spare row height below the field; CSS grid rows previously stretched the
    // input row and pushed one control down when its neighbour had a bottom hint.
    expect(fieldStack).not.toMatch(/display:\s*grid/)
    const formGrid = /\.form-grid\s*\{([\s\S]*?)\}/.exec(components)?.[1] ?? ''
    expect(formGrid).toMatch(/align-items:\s*start/)
    const records = readFileSync('web/styles/pages-records.css', 'utf8')
    const importFields = /\.import-fields\s*\{([\s\S]*?)\}/.exec(records)?.[1] ?? ''
    expect(importFields).toMatch(/align-items:\s*start/)
  })
})
