import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { dataUploadApi } from '../web/api/dataUploadApi.js'
import { mirrorApi } from '../web/api/mirrorApi.js'
import type {
  DataUploadStatus,
  MirrorImportData,
  MirrorPreviewData,
  MirrorSnapshotMeta,
} from '../web/api/types.js'
import { navigationFor } from '../web/navigation.js'
import { session } from '../web/stores/session.js'
import { allowsDeploymentMode, normalizeDeploymentMode, normalizeDistributionEnabled } from '../web/utils/deployment.js'
import type { DeploymentMode } from '../web/api/types.js'

function jsonResponse(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } })
}

function fetchReturning(payload: unknown, status = 200) {
  return vi.fn(async (_url: string, _init?: RequestInit) => jsonResponse(payload, status))
}

const summary = {
  totalCodes: 297,
  availableCodes: 206,
  assignedCodes: 91,
  pidCount: 22,
  auditCount: 31,
  importBatchCount: 2,
}

const currentSnapshot: MirrorSnapshotMeta = {
  snapshotId: '11111111-2222-3333-4444-555555555555',
  generatedAt: '2026-12-30T05:35:00.000Z',
  importedAt: '2026-12-30T05:40:00.000Z',
  appVersion: '2.2.0',
  schemaVersion: 3,
  mainSha256: 'a'.repeat(64),
  mainBytes: 2048,
  archiveCount: 1,
  summary,
}

const previewPayload: MirrorPreviewData = {
  previewId: 'preview-1',
  expiresAt: '2026-12-30T06:10:00.000Z',
  incoming: {
    snapshotId: '99999999-8888-7777-6666-555555555555',
    generatedAt: '2026-12-30T06:00:00.000Z',
    appVersion: '2.2.0',
    schemaVersion: 3,
    mainSha256: 'b'.repeat(64),
    mainBytes: 4096,
    archiveCount: 1,
    archives: [{ file: 'audit-2026-08.db', sha256: 'c'.repeat(64), bytes: 512, rows: 3 }],
    summary,
  },
  current: currentSnapshot,
  warnings: ['将清除本地全部数据'],
}

const importPayload: MirrorImportData = {
  current: { ...currentSnapshot, snapshotId: previewPayload.incoming.snapshotId },
  history: [currentSnapshot],
}

const uploadStatus: DataUploadStatus = {
  available: true,
  mirrorMode: false,
  configured: true,
  url: 'https://casdon.example.com/api/device/auth_code/auth_data/v1',
  intervalMinutes: 300,
  running: false,
  lastAttemptAt: '2026-12-30T05:35:00.000Z',
  lastSuccessAt: '2026-12-30T05:35:00.000Z',
  lastError: null,
  nextScheduledAt: '2026-12-30T10:35:00.000Z',
  lastSnapshotId: currentSnapshot.snapshotId,
  archiveCount: 1,
}

const allowAll = () => true

function pathsFor(mode: DeploymentMode) {
  return navigationFor(mode, allowAll).flatMap((section) => section.items.map((item) => item.path))
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('deployment mode helpers', () => {
  it('admits routes and navigation entries only for their declared modes', () => {
    expect(allowsDeploymentMode(['mirror'], 'mirror')).toBe(true)
    expect(allowsDeploymentMode(['mirror'], 'normal')).toBe(false)
    expect(allowsDeploymentMode(['normal'], 'mirror')).toBe(false)
    expect(allowsDeploymentMode(undefined, 'mirror')).toBe(true)
    expect(allowsDeploymentMode([], 'normal')).toBe(true)
  })

  it('normalises legacy payloads to classic behaviour', () => {
    expect(normalizeDeploymentMode('mirror')).toBe('mirror')
    expect(normalizeDeploymentMode('normal')).toBe('normal')
    expect(normalizeDeploymentMode('unexpected')).toBe('normal')
    expect(normalizeDeploymentMode(undefined)).toBe('normal')
    expect(normalizeDistributionEnabled('mirror', undefined)).toBe(false)
    expect(normalizeDistributionEnabled('normal', undefined)).toBe(true)
    expect(normalizeDistributionEnabled('normal', false)).toBe(false)
    expect(normalizeDistributionEnabled('mirror', true)).toBe(true)
  })
})

describe('session deployment mode state', () => {
  beforeEach(() => {
    session.clear()
  })

  it('reads deploymentMode and distributionEnabled from the session endpoint', async () => {
    const fetchMock = fetchReturning({
      success: true,
      data: {
        username: 'admin',
        permissions: ['*'],
        importEnvironmentEnabled: false,
        deploymentMode: 'mirror',
        distributionEnabled: false,
      },
    })
    vi.stubGlobal('fetch', fetchMock)

    await session.ensure()

    expect(String(fetchMock.mock.calls[0]?.[0])).toBe('/api/admin/session')
    expect(session.state.loaded).toBe(true)
    expect(session.state.deploymentMode).toBe('mirror')
    expect(session.state.distributionEnabled).toBe(false)
  })

  it('defaults older session payloads to normal mode with distribution enabled', async () => {
    vi.stubGlobal('fetch', fetchReturning({ success: true, data: { username: 'admin', permissions: ['*'] } }))

    await session.ensure()

    expect(session.state.deploymentMode).toBe('normal')
    expect(session.state.distributionEnabled).toBe(true)
  })

  it('updates mode state from login and resets it on clear', async () => {
    vi.stubGlobal(
      'fetch',
      fetchReturning({
        success: true,
        data: {
          username: 'admin',
          importEnvironmentEnabled: false,
          deploymentMode: 'mirror',
          distributionEnabled: false,
        },
      }),
    )

    await session.login('admin', 'secret')
    expect(session.state.loaded).toBe(true)
    expect(session.state.deploymentMode).toBe('mirror')
    expect(session.state.distributionEnabled).toBe(false)

    session.clear()
    expect(session.state.loaded).toBe(false)
    expect(session.state.deploymentMode).toBe('normal')
    expect(session.state.distributionEnabled).toBe(true)
  })
})

describe('deployment-aware navigation', () => {
  it('keeps the original normal-mode navigation unchanged', () => {
    expect(pathsFor('normal')).toEqual([
      '/',
      '/production-counters',
      '/pids',
      '/inventory',
      '/import',
      '/adb-writer',
      '/telnet-writer',
      '/allocations',
      '/logs',
    ])
  })

  it('adds 数据快照 to the mirror workbench and hides ADB/Telnet writers', () => {
    const sections = navigationFor('mirror', allowAll)
    const workbench = sections.find((section) => section.label === '工作台')
    expect(workbench?.items.map((item) => item.label)).toContain('数据快照')

    const paths = pathsFor('mirror')
    expect(paths).toContain('/snapshots')
    expect(paths).not.toContain('/adb-writer')
    expect(paths).not.toContain('/telnet-writer')
    for (const kept of ['/', '/production-counters', '/pids', '/inventory', '/import', '/allocations', '/logs']) {
      expect(paths).toContain(kept)
    }
  })

  it('keeps permission filtering alongside deployment mode', () => {
    const mirrorPaths = navigationFor('mirror', (permission) => permission !== 'mirror.read').flatMap((section) =>
      section.items.map((item) => item.path),
    )
    expect(mirrorPaths).not.toContain('/snapshots')

    const normalPaths = navigationFor('normal', (permission) => permission !== 'adb.write').flatMap((section) =>
      section.items.map((item) => item.path),
    )
    expect(normalPaths).not.toContain('/adb-writer')
    expect(normalPaths).toContain('/telnet-writer')
  })

  it('marks mode-restricted routes and enforces them in the router guard', () => {
    const routerSource = readFileSync('web/router.ts', 'utf8')
    expect(routerSource).toMatch(/path: 'snapshots'[^\n]*modes: \['mirror'\]/)
    expect(routerSource).toMatch(/path: 'adb-writer'[^\n]*modes: \['normal'\]/)
    expect(routerSource).toMatch(/path: 'telnet-writer'[^\n]*modes: \['normal'\]/)
    expect(routerSource).toContain("if (!allowsDeploymentMode(to.meta.modes, session.state.deploymentMode)) return { path: '/' }")
    expect(routerSource).toContain('modes?: readonly DeploymentMode[]')

    const layout = readFileSync('web/layouts/AppLayout.vue', 'utf8')
    expect(layout).toContain('navigationFor(session.state.deploymentMode')
    expect(layout).toContain('镜像模式')
  })
})

describe('mirror API adapter', () => {
  it('uploads the package bytes as application/gzip when previewing', async () => {
    const fetchMock = fetchReturning({ success: true, data: previewPayload })
    vi.stubGlobal('fetch', fetchMock)
    const file = new File([new Uint8Array([31, 139, 8, 0])], 'snapshot.tar.gz', { type: 'application/gzip' })

    await expect(mirrorApi.preview(file)).resolves.toEqual(previewPayload)

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe('/api/admin/mirror/preview')
    expect(init?.method).toBe('POST')
    expect(init?.body).toBe(file)
    expect(init?.credentials).toBe('same-origin')
    const headers = init?.headers as Record<string, string>
    expect(headers['content-type']).toBe('application/gzip')
    expect(headers['accept']).toBe('application/json')
  })

  it('reads status and confirms with a JSON previewId', async () => {
    const statusPayload = { mirrorMode: true, current: currentSnapshot, history: [currentSnapshot] }
    const fetchMock = vi
      .fn(async (_url: string, _init?: RequestInit) => jsonResponse({ success: true, data: statusPayload }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(mirrorApi.status()).resolves.toEqual(statusPayload)
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/admin/mirror/status')

    const importFetch = fetchReturning({ success: true, data: importPayload })
    vi.stubGlobal('fetch', importFetch)
    await expect(mirrorApi.import('preview-1')).resolves.toEqual(importPayload)
    const [url, init] = importFetch.mock.calls[0]!
    expect(url).toBe('/api/admin/mirror/import')
    expect(init?.method).toBe('POST')
    expect(init?.body).toBe(JSON.stringify({ previewId: 'preview-1' }))
    expect((init?.headers as Record<string, string>)['content-type']).toBe('application/json')
  })

  it('surfaces server validation errors with their message and status', async () => {
    vi.stubGlobal(
      'fetch',
      fetchReturning({ success: false, message: '快照引用的归档尚未上传', errors: ['audit-2026-08.db:abc'] }, 422),
    )

    await expect(mirrorApi.preview(new Blob(['broken']))).rejects.toMatchObject({
      message: '快照引用的归档尚未上传',
      status: 422,
      details: ['audit-2026-08.db:abc'],
    })
  })
})

describe('data upload API adapter', () => {
  it('reads status and triggers a manual run without a request body', async () => {
    const runPayload = {
      status: uploadStatus,
      result: { snapshotId: currentSnapshot.snapshotId, receivedAt: '2026-12-30T05:35:00.000Z', archivesUploaded: 2 },
    }
    const fetchMock = vi
      .fn(async (url: string, _init?: RequestInit) =>
        jsonResponse({ success: true, data: url.endsWith('/status') ? uploadStatus : runPayload }),
      )
    vi.stubGlobal('fetch', fetchMock)

    await expect(dataUploadApi.status()).resolves.toEqual(uploadStatus)
    const [statusUrl, statusInit] = fetchMock.mock.calls[0]!
    expect(statusUrl).toBe('/api/admin/data-upload/status')
    expect(statusInit?.method).toBeUndefined()

    await expect(dataUploadApi.run()).resolves.toEqual(runPayload)
    const [runUrl, runInit] = fetchMock.mock.calls[1]!
    expect(runUrl).toBe('/api/admin/data-upload/run')
    expect(runInit?.method).toBe('POST')
    expect(runInit?.body).toBeUndefined()
    expect((runInit?.headers as Record<string, string>)['accept']).toBe('application/json')
  })

  it('propagates single-flight and unconfigured errors from the run endpoint', async () => {
    vi.stubGlobal('fetch', fetchReturning({ success: false, message: '上报正在进行中' }, 409))
    await expect(dataUploadApi.run()).rejects.toMatchObject({ message: '上报正在进行中', status: 409 })

    vi.stubGlobal('fetch', fetchReturning({ success: false, message: '未配置数据上报' }, 400))
    await expect(dataUploadApi.run()).rejects.toMatchObject({ message: '未配置数据上报', status: 400 })
  })
})
