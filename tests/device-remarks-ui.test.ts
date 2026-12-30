import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { deviceRemarksApi } from '../web/api/deviceRemarksApi.js'
import { pidsApi } from '../web/api/pidsApi.js'
import type { DeviceRemarksPullStatus, DeviceRemarksPullSyncData } from '../web/api/types.js'

function jsonResponse(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } })
}
function fetchReturning(payload: unknown, status = 200) {
  return vi.fn(async (_url: string, _init?: RequestInit) => jsonResponse(payload, status))
}

const statusPayload: DeviceRemarksPullStatus = {
  configured: true,
  url: 'https://casdon.example.com/api/device/auth_code/device_remarks/v1',
  intervalMinutes: 30,
  running: false,
  lastAttemptAt: '2026-12-30T08:00:00.000Z',
  lastSuccessAt: '2026-12-30T08:00:00.000Z',
  lastError: null,
  nextScheduledAt: '2026-12-30T08:30:00.000Z',
  version: 'v1',
  count: 2,
}
const syncPayload: DeviceRemarksPullSyncData = { status: statusPayload, result: { count: 2, version: 'v1' } }

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('device remarks API adapter', () => {
  it('reads status and triggers a manual pull without a request body', async () => {
    const fetchMock = vi
      .fn(async (url: string, _init?: RequestInit) => jsonResponse({ success: true, data: url.endsWith('/status') ? statusPayload : syncPayload }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(deviceRemarksApi.status()).resolves.toEqual(statusPayload)
    const [statusUrl, statusInit] = fetchMock.mock.calls[0]!
    expect(statusUrl).toBe('/api/admin/device-remarks/status')
    expect(statusInit?.method).toBeUndefined()
    expect(statusInit?.credentials).toBe('same-origin')
    expect((statusInit?.headers as Record<string, string>).accept).toBe('application/json')

    await expect(deviceRemarksApi.sync()).resolves.toEqual(syncPayload)
    const [syncUrl, syncInit] = fetchMock.mock.calls[1]!
    expect(syncUrl).toBe('/api/admin/device-remarks/sync')
    expect(syncInit?.method).toBe('POST')
    expect(syncInit?.body).toBeUndefined()
    expect((syncInit?.headers as Record<string, string>).accept).toBe('application/json')
  })

  it('propagates unconfigured, busy and failure responses from the sync endpoint', async () => {
    vi.stubGlobal('fetch', fetchReturning({ success: false, message: '未配置云端备注拉取' }, 400))
    await expect(deviceRemarksApi.sync()).rejects.toMatchObject({ message: '未配置云端备注拉取', status: 400 })

    vi.stubGlobal('fetch', fetchReturning({ success: false, message: '云端备注拉取正在进行中' }, 409))
    await expect(deviceRemarksApi.sync()).rejects.toMatchObject({ message: '云端备注拉取正在进行中', status: 409 })

    vi.stubGlobal('fetch', fetchReturning({ success: false, message: '拉取失败：HTTP 500' }, 502))
    await expect(deviceRemarksApi.sync()).rejects.toMatchObject({ message: '拉取失败：HTTP 500', status: 502 })
  })

  it('keeps the PID adapters on the camelCase update/import contract', async () => {
    const updateResult = { pid: 'P1', remark: '云端一', remarkSource: 'cloud', localRemark: '本地新' }
    const fetchMock = fetchReturning({ success: true, data: updateResult })
    vi.stubGlobal('fetch', fetchMock)
    await expect(pidsApi.updateRemark('P1', '本地新')).resolves.toEqual(updateResult)
    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe('/api/admin/pids/P1/remark')
    expect(init?.method).toBe('PUT')
    expect(init?.body).toBe(JSON.stringify({ remark: '本地新' }))
    expect((init?.headers as Record<string, string>)['content-type']).toBe('application/json')

    const importResult = { total: 2, created: 1, updated: 1, unchanged: 0, cloudOverridden: 2 }
    vi.stubGlobal('fetch', fetchReturning({ success: true, data: importResult }))
    const file = new File(['[]'], 'remarks.json', { type: 'application/json' })
    await expect(pidsApi.importRemarks(file)).resolves.toEqual(importResult)
  })
})

describe('PID page cloud remark constraints (static)', () => {
  const view = readFileSync('web/views/PidManagementView.vue', 'utf8')
  const css = readFileSync('web/styles/pages-workbench.css', 'utf8')
  const adapter = readFileSync('web/api/deviceRemarksApi.ts', 'utf8')
  const apiIndex = readFileSync('web/api/index.ts', 'utf8')
  const types = readFileSync('web/api/types.ts', 'utf8')

  it('wires the cloud status bar through the adapter only, with no direct API calls or raw styles', () => {
    expect(adapter).toContain("'/api/admin/device-remarks/status'")
    expect(adapter).toContain("'/api/admin/device-remarks/sync'")
    expect(adapter).toContain("method: 'POST'")
    expect(apiIndex).toContain("export { deviceRemarksApi } from './deviceRemarksApi'")
    expect(types).toContain('remarkSource: PidRemarkSource')

    expect(view).toContain('deviceRemarksApi.status')
    expect(view).toContain('deviceRemarksApi.sync')
    expect(view).toContain('import { deviceRemarksApi, errorDetails, errorMessage, exportsApi, pidsApi } from \'../api\'')
    expect(view).not.toMatch(/['"`]\/api\//)
    expect(view).not.toMatch(/\bfetch\s*\(/)
    expect(view).not.toMatch(/ElMessage(Box)?\b/)
    expect(view).not.toMatch(/<style[\s>]/i)
    expect(view).not.toMatch(/\sstyle="[^"]*(?:color|background|font-size|padding|margin|border-radius)\s*:/i)
    expect(view).not.toMatch(/<(?:PageHeader|ContentCard|AppDialog|ConfirmDialog)\b[^>]*\b:?description=/)
  })

  it('shows the configured-only status bar, sync action, failure text and cloud-first wording', () => {
    expect(view).toContain('v-if="cloudConfigured && cloudStatus"')
    expect(view).toContain('pids-cloud-bar')
    expect(view).toContain('云端备注 {{ cloudStatus.count }} 条')
    expect(view).toContain('已同步：{{ cloudLastSyncText }}')
    expect(view).toContain('尚未同步')
    expect(view).toContain('云端备注优先')
    expect(view).toContain('立即拉取')
    expect(view).toContain(':loading="cloudRunning"')
    expect(view).toContain(':disabled="!cloudCanSync"')
    expect(view).toContain('data-testid="pids-cloud-sync"')
    expect(view).toContain('data-testid="pids-cloud-bar"')
    expect(view).toContain('data-testid="pids-cloud-error"')
    expect(view).toContain('cloudErrorShort')
    expect(view).toContain(':title="cloudErrorText"')
    expect(view).toContain('toast.error(errorMessage(err, \'云端备注拉取失败\'))')
    expect(view).toContain('await load()')
    expect(view).toContain('void loadCloudStatus()')
  })

  it('renders cloud rows as read-only text + 云端 badge on desktop and mobile while other rows stay editable', () => {
    const cloudBranches = view.split("row.remarkSource === 'cloud'").length - 1
    // One condition in the script guard + one template branch per breakpoint (desktop table and mobile cards).
    expect(cloudBranches).toBeGreaterThanOrEqual(3)
    expect(view).toContain("if (remarkSaving.value || row.remarkSource === 'cloud') return")
    expect(view).toMatch(/v-if="row\.remarkSource === 'cloud'"[\s\S]*?class="remark-cloud[^"]*"[\s\S]*?data-testid="pids-cloud-remark"/)
    expect(view).toMatch(/v-else-if="editingPid === row\.pid"/)
    expect(view).toContain('云端备注优先，请在 Casdon 设备备注页修改')
    expect(view).toContain('remark-cloud__badge')
    expect(view).toContain('<AppIcon name="database" size="xs" />云端')
    // No new glyphs / no inline svg: the cloud badge reuses the existing database/refresh icons.
    expect(view).not.toMatch(/<svg[\s>]/i)
    expect(view).toContain('<AppIcon name="database" size="sm" />')
    expect(view).toContain('<AppIcon v-if="!cloudRunning" name="refresh" size="sm" />')
  })

  it('updates remarkSource from the update response and mentions cloudOverridden in the import toast', () => {
    expect(view).toContain('const returnedSource')
    expect(view).toContain('target.remarkSource = returnedSource')
    expect(view).toContain('if (returnedSource === \'cloud\')')
    expect(view).toContain('云端备注优先，已显示云端备注')
    expect(view).toContain('undoSource')
    expect(view).toContain('targetRow.remarkSource = undoSource')
    expect(view).toContain('result.cloudOverridden')
    expect(view).toContain('条由云端备注优先')
    expect(view).toContain('备注导入完成：新增 ${result.created}，更新 ${result.updated}，未变化 ${result.unchanged}${cloudHint}')
  })

  it('keeps cloud styles in pages-workbench.css using tokens/color-mix only, with responsive mobile rules', () => {
    expect(css).toContain('.pids-cloud-bar {')
    expect(css).toContain('.pids-cloud-bar__error {')
    expect(css).toContain('.remark-cloud {')
    expect(css).toContain('.remark-cloud__badge {')
    expect(css).toContain('.remark-cloud--card {')
    expect(css).toContain('color-mix(')
    expect(css).toContain('var(--accent-soft)')
    expect(css).toContain('var(--danger-ink)')
    expect(css).toContain('var(--radius-pill)')
    // No raw visual colour values anywhere in the workbench stylesheet.
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/)
    // Mobile: the bar wraps and the error/remark text can grow instead of truncating.
    expect(css).toMatch(/@media \(max-width: 760px\) \{[\s\S]*?\.pids-cloud-bar \{[\s\S]*?flex-wrap: wrap;/)
    expect(css).toContain('.pids-cloud-bar__sync.el-button {')
    expect(css).toContain('overflow-wrap: anywhere;')
  })

  it('does not add a page, route or navigation entry for cloud remarks', () => {
    const navigation = readFileSync('web/navigation.ts', 'utf8')
    const router = readFileSync('web/router.ts', 'utf8')
    expect(navigation).not.toContain('device-remarks')
    expect(router).not.toContain('device-remarks')
    expect(readFileSync('web/components/icons.ts', 'utf8')).toContain("database: 'fa-solid fa-database'")
  })
})
