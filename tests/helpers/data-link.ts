import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { gunzipSync, gzipSync } from 'node:zlib'
import {
  ARCHIVE_FILE_PATTERN,
  MAIN_DB_FILE_NAME,
  MANIFEST_FILE_NAME,
  SNAPSHOT_FORMAT,
  SNAPSHOT_FORMAT_VERSION,
  type SnapshotArchive,
  type SnapshotManifest,
} from '../../shared/data-link.js'
import {
  archiveRowCount,
  listLocalArchives,
  quickCheckFile,
  readSchemaVersionFromFile,
  sha256File,
  summarizeFile,
  vacuumIntoFile,
  vacuumLiveToFile,
} from '../../server/services/snapshot-utils.js'
import { extractTarGz, packTarGz } from '../../server/services/tar-gzip.js'

export function sha256(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex')
}

export function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } })
}

/** Independent raw tar writer used to craft malformed/malicious packages (the server writer validates names). */
export interface RawTarEntry {
  name: string
  data?: Buffer
  type?: string
  mode?: number
  linkname?: string
  size?: number
  corruptChecksum?: boolean
}

function octal(value: number, length: number): string {
  return `${value.toString(8).padStart(length - 1, '0')}\0`
}

export function buildRawTar(entries: RawTarEntry[], options: { terminator?: boolean; trailing?: Buffer } = {}): Buffer {
  const chunks: Buffer[] = []
  for (const entry of entries) {
    const data = entry.data ?? Buffer.alloc(0)
    const size = entry.size ?? (entry.type === '5' || entry.type === '2' ? 0 : data.length)
    const header = Buffer.alloc(512, 0)
    header.write(entry.name, 0, Math.min(100, Buffer.byteLength(entry.name, 'utf8')), 'utf8')
    header.write(octal(entry.mode ?? 0o644, 8), 100, 8, 'ascii')
    header.write(octal(0, 8), 108, 8, 'ascii')
    header.write(octal(0, 8), 116, 8, 'ascii')
    header.write(octal(size, 12), 124, 12, 'ascii')
    header.write(octal(0, 12), 136, 12, 'ascii')
    header.fill(0x20, 148, 156)
    header.write(entry.type ?? '0', 156, 1, 'ascii')
    if (entry.linkname) header.write(entry.linkname, 157, Math.min(100, Buffer.byteLength(entry.linkname, 'utf8')), 'utf8')
    header.write('ustar\0', 257, 6, 'ascii')
    header.write('00', 263, 2, 'ascii')
    let checksum = 0
    for (let index = 0; index < 512; index++) checksum += header[index]
    const checksumText = checksum.toString(8).padStart(6, '0') + '\0 '
    header.write(checksumText, 148, 8, 'ascii')
    if (entry.corruptChecksum) header.write('000000\0 ', 148, 8, 'ascii')
    chunks.push(header)
    if (size > 0) {
      chunks.push(data.subarray(0, Math.min(data.length, size)))
      if (data.length < size) chunks.push(Buffer.alloc(size - data.length, 0))
      const padding = (512 - (size % 512)) % 512
      if (padding) chunks.push(Buffer.alloc(padding, 0))
    }
  }
  if (options.terminator !== false) chunks.push(Buffer.alloc(1024, 0))
  if (options.trailing) chunks.push(options.trailing)
  return Buffer.concat(chunks)
}

export function buildRawPackage(entries: RawTarEntry[], options: { terminator?: boolean; trailing?: Buffer; tarOverride?: Buffer } = {}): Buffer {
  return gzipSync(options.tarOverride ?? buildRawTar(entries, options))
}

/** Creates an archive-compatible SQLite database (audit_logs with the same shape AuditArchiveService writes). */
export function createArchiveDatabase(path: string, rows: { createdAt: string; pid?: string; did?: string; action?: string; message?: string; sourceId?: number }[]): number {
  mkdirSync(dirname(path), { recursive: true })
  const db = new DatabaseSync(path)
  try {
    db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=30000;
      CREATE TABLE IF NOT EXISTS audit_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT, source_id INTEGER NOT NULL, action TEXT NOT NULL, entity_type TEXT NOT NULL, entity_id INTEGER,
        pid TEXT, pid_remark TEXT NOT NULL DEFAULT '', mac TEXT, did TEXT, client_ip TEXT,
        message TEXT NOT NULL, snapshot_json TEXT, created_at TEXT NOT NULL, UNIQUE(source_id, created_at)
      );
      CREATE INDEX IF NOT EXISTS idx_archive_created ON audit_logs(created_at DESC,id DESC);`)
    const insert = db.prepare('INSERT INTO audit_logs(source_id,action,entity_type,entity_id,pid,pid_remark,mac,did,client_ip,message,snapshot_json,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
    rows.forEach((row, index) => {
      insert.run(row.sourceId ?? index + 1, row.action ?? 'assigned', 'auth_code', null, row.pid ?? 'P1', '', null, row.did ?? null, null, row.message ?? '归档日志', null, row.createdAt)
    })
  } finally {
    db.close()
  }
  return rows.length
}

export interface BuiltArchive {
  file: string
  path: string
  sha256: string
  bytes: number
  rows: number
  data: Buffer
}

export interface BuiltSnapshotPackage {
  buffer: Buffer
  manifest: SnapshotManifest
  mainPath: string
  mainData: Buffer
  archives: BuiltArchive[]
}

export interface BuildSnapshotOptions {
  workDir: string
  databasePath?: string
  liveDatabase?: DatabaseSync
  archiveDir?: string
  snapshotId?: string
  generatedAt?: string
  appVersion?: string
  uploadIntervalMinutes?: number
  schemaVersionOverride?: number
  /** Use these bytes as main.db and derive manifest.mainDatabase from them. */
  mainDataOverride?: Buffer
  /** Replace archive payload bytes (manifest hash/bytes follow the replacement unless overridden). */
  archiveDataOverrides?: Record<string, Buffer>
  archiveRowsOverrides?: Record<string, number>
  transformManifest?: (manifest: SnapshotManifest, context: { mainPath: string; mainData: Buffer; archives: BuiltArchive[] }) => void
  omitEntries?: string[]
  extraEntries?: { name: string; data: Buffer }[]
  manifestText?: string
}

/**
 * Builds a contract-shaped snapshot package from a (synthetic) main database and archive directory.
 * Hashes/bytes are computed from the actual snapshot files, exactly like the uploader does.
 */
export function buildSnapshotPackage(options: BuildSnapshotOptions): BuiltSnapshotPackage {
  mkdirSync(options.workDir, { recursive: true })
  const mainPath = join(options.workDir, MAIN_DB_FILE_NAME)
  let mainData: Buffer
  if (options.mainDataOverride) {
    mainData = options.mainDataOverride
    writeFileSync(mainPath, mainData)
  } else if (options.liveDatabase) {
    vacuumLiveToFile(options.liveDatabase, mainPath)
    mainData = readFileSync(mainPath)
  } else if (options.databasePath) {
    vacuumIntoFile(options.databasePath, mainPath)
    mainData = readFileSync(mainPath)
  } else {
    throw new Error('buildSnapshotPackage requires databasePath, liveDatabase or mainDataOverride')
  }

  const archivesOut: BuiltArchive[] = []
  if (options.archiveDir) {
    const archiveWorkDir = join(options.workDir, 'archives')
    mkdirSync(archiveWorkDir, { recursive: true })
    for (const file of listLocalArchives(options.archiveDir)) {
      const target = join(archiveWorkDir, file)
      vacuumIntoFile(join(options.archiveDir, file), target)
      const originalRows = archiveRowCount(target)
      let data = readFileSync(target)
      if (options.archiveDataOverrides?.[file] !== undefined) {
        data = options.archiveDataOverrides[file]!
        writeFileSync(target, data)
      }
      archivesOut.push({
        file,
        path: target,
        sha256: sha256(data),
        bytes: data.length,
        rows: options.archiveRowsOverrides?.[file] ?? originalRows,
        data,
      })
    }
  }

  let schemaVersion = options.schemaVersionOverride
  if (schemaVersion === undefined) {
    const detected = options.mainDataOverride ? null : readSchemaVersionFromFile(mainPath)
    if (detected === null) throw new Error('schemaVersionOverride is required when mainDataOverride is not a platform database')
    schemaVersion = detected
  }

  const manifest: SnapshotManifest = {
    format: SNAPSHOT_FORMAT,
    formatVersion: SNAPSHOT_FORMAT_VERSION,
    snapshotId: options.snapshotId ?? randomUUID(),
    generatedAt: options.generatedAt ?? new Date().toISOString(),
    appVersion: options.appVersion ?? '2.2.0',
    schemaVersion,
    uploadIntervalMinutes: options.uploadIntervalMinutes ?? 300,
    mainDatabase: { fileName: MAIN_DB_FILE_NAME, bytes: mainData.length, sha256: sha256(mainData) },
    archiveSet: archivesOut.map(({ file, sha256: hash, bytes, rows }) => ({ file, sha256: hash, bytes, rows })),
  }
  options.transformManifest?.(manifest, { mainPath, mainData, archives: archivesOut })
  const manifestText = options.manifestText ?? JSON.stringify(manifest, null, 2)
  const omitted = new Set(options.omitEntries ?? [])
  const entries: { name: string; data: Buffer }[] = [
    { name: MANIFEST_FILE_NAME, data: Buffer.from(manifestText, 'utf8') },
    { name: MAIN_DB_FILE_NAME, data: mainData },
    ...archivesOut.map((archive) => ({ name: `archives/${archive.file}`, data: archive.data })),
    ...(options.extraEntries ?? []),
  ].filter((entry) => !omitted.has(entry.name))
  return { buffer: packTarGz(entries), manifest, mainPath, mainData, archives: archivesOut }
}

export interface FakeArchive {
  file: string
  sha256: string
  bytes: number
  rows: number
  data: Buffer
}

export interface FakeSnapshot {
  id: number
  snapshotId: string
  manifest: SnapshotManifest
  manifestText: string
  mainData: Buffer
  receivedAt: string
  snapshotSha256: string
}

export interface FakeCall {
  url: string
  path: string
  method: string
  headers: Record<string, string>
  body: Buffer
}

export interface FakeCasdonOptions {
  token?: string
  /** Clears uploaded archives just before the first snapshot validation (simulates a reset server → 422 once). */
  resetArchivesBeforeFirstSnapshot?: boolean
  holdArchive?: () => Promise<void>
  holdSnapshot?: () => Promise<void>
  /** Return a Response to short-circuit archive/snapshot requests (e.g. 500/409/422); call index starts at 1. */
  onArchive?: (call: number) => Response | null | undefined
  onSnapshot?: (call: number) => Response | null | undefined
}

/** Minimal in-memory Casdon receiver for uploader + download-package round-trip tests. */
export class FakeCasdon {
  readonly calls: FakeCall[] = []
  readonly archivesBySha = new Map<string, FakeArchive>()
  readonly snapshots = new Map<string, FakeSnapshot>()
  readonly workRoot: string
  archiveRequests = 0
  snapshotRequests = 0
  private readonly options: FakeCasdonOptions
  private archivesReset = false
  private nextSnapshotId = 1
  private tempCounter = 0

  constructor(options: FakeCasdonOptions = {}, workRoot?: string) {
    this.options = options
    this.workRoot = workRoot ?? mkdtempSync(join(tmpdir(), 'fake-casdon-'))
    mkdirSync(this.workRoot, { recursive: true })
  }

  dispose(): void {
    try { rmSync(this.workRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }) } catch { /* best effort */ }
  }

  fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const path = new URL(url).pathname
    const method = (init?.method ?? 'GET').toUpperCase()
    const headers = new Headers(init?.headers)
    const rawBody = init?.body
    const body = rawBody === undefined || rawBody === null
      ? Buffer.alloc(0)
      : Buffer.isBuffer(rawBody)
        ? rawBody
        : rawBody instanceof Uint8Array
          ? Buffer.from(rawBody)
          : Buffer.from(String(rawBody))
    this.calls.push({ url, path, method, headers: Object.fromEntries(headers.entries()), body })
    if (this.options.token && headers.get('authorization') !== `Bearer ${this.options.token}`) {
      return jsonResponse({ success: false, message: '未授权' }, 401)
    }
    if (path.endsWith('/archives')) return this.handleArchive(headers, body)
    if (path.endsWith('/snapshots')) return this.handleSnapshot(body)
    return jsonResponse({ success: false, message: '接口不存在' }, 404)
  }

  private async handleArchive(headers: Headers, body: Buffer): Promise<Response> {
    this.archiveRequests += 1
    await this.options.holdArchive?.()
    const override = this.options.onArchive?.(this.archiveRequests)
    if (override) return override
    const file = headers.get('x-macauth-archive-name') ?? ''
    const declaredSha = headers.get('x-macauth-archive-sha256') ?? ''
    if (!ARCHIVE_FILE_PATTERN.test(file) || !/^[0-9a-f]{64}$/.test(declaredSha)) return jsonResponse({ success: false, message: '归档请求头无效' }, 400)
    let raw: Buffer
    try { raw = gunzipSync(body) } catch { return jsonResponse({ success: false, message: '归档不是有效的 gzip' }, 400) }
    if (sha256(raw) !== declaredSha) return jsonResponse({ success: false, message: '归档哈希与请求头不一致' }, 400)
    const tempPath = join(this.workRoot, `tmp-archive-${++this.tempCounter}.db`)
    writeFileSync(tempPath, raw)
    let rows: number
    try {
      if (quickCheckFile(tempPath) !== 'ok') return jsonResponse({ success: false, message: '归档完整性校验失败' }, 400)
      rows = archiveRowCount(tempPath)
    } catch {
      return jsonResponse({ success: false, message: '归档缺少 audit_logs 表' }, 400)
    } finally {
      try { rmSync(tempPath, { force: true }) } catch { /* ignore */ }
    }
    const existing = this.archivesBySha.get(declaredSha)
    if (existing) {
      if (existing.file !== file) return jsonResponse({ success: false, message: '同一哈希的归档文件名不一致' }, 409)
      return jsonResponse({ success: true, data: { file: existing.file, sha256: existing.sha256, bytes: existing.bytes, rows: existing.rows } })
    }
    const archive: FakeArchive = { file, sha256: declaredSha, bytes: raw.length, rows, data: raw }
    this.archivesBySha.set(declaredSha, archive)
    return jsonResponse({ success: true, data: { file: archive.file, sha256: archive.sha256, bytes: archive.bytes, rows: archive.rows } })
  }

  private async handleSnapshot(packageBuffer: Buffer): Promise<Response> {
    this.snapshotRequests += 1
    await this.options.holdSnapshot?.()
    const override = this.options.onSnapshot?.(this.snapshotRequests)
    if (override) return override
    if (this.options.resetArchivesBeforeFirstSnapshot && !this.archivesReset) {
      this.archivesReset = true
      this.archivesBySha.clear()
    }
    const extractRoot = join(this.workRoot, `tmp-snapshot-${++this.tempCounter}`)
    mkdirSync(extractRoot, { recursive: true })
    try {
      const packagePath = join(extractRoot, 'package.tar.gz')
      writeFileSync(packagePath, packageBuffer)
      const extractedDir = join(extractRoot, 'extracted')
      let extraction
      try {
        extraction = await extractTarGz({ filePath: packagePath }, extractedDir, {
          allowEntry: (name, type) => type === 'directory' ? true : name === MANIFEST_FILE_NAME || name === MAIN_DB_FILE_NAME || name.startsWith('archives/'),
        })
      } catch (error) {
        return jsonResponse({ success: false, message: `数据包无效：${(error as Error).message}` }, 400)
      }
      const files = new Map(extraction.files.map((file) => [file.name, file]))
      const manifestFile = files.get(MANIFEST_FILE_NAME)
      const mainFile = files.get(MAIN_DB_FILE_NAME)
      if (!manifestFile || !mainFile) return jsonResponse({ success: false, message: '数据包缺少 manifest.json 或 main.db' }, 400)
      let manifest: SnapshotManifest
      let manifestText: string
      try {
        manifestText = readFileSync(manifestFile.path, 'utf8')
        manifest = JSON.parse(manifestText) as SnapshotManifest
      } catch {
        return jsonResponse({ success: false, message: 'manifest.json 无效' }, 400)
      }
      if (sha256(readFileSync(mainFile.path)) !== manifest.mainDatabase.sha256) return jsonResponse({ success: false, message: 'main.db 哈希与清单不一致' }, 400)
      const missing: string[] = []
      for (const archive of manifest.archiveSet ?? []) {
        const stored = this.archivesBySha.get(archive.sha256)
        if (!stored || stored.file !== archive.file || stored.bytes !== archive.bytes || stored.rows !== archive.rows) missing.push(`${archive.file}:${archive.sha256}`)
      }
      if (missing.length) return jsonResponse({ success: false, message: '快照引用的归档尚未上传', errors: missing }, 422)
      const mainData = readFileSync(mainFile.path)
      const mainTemp = join(extractRoot, 'validate-main.db')
      writeFileSync(mainTemp, mainData)
      if (quickCheckFile(mainTemp) !== 'ok') return jsonResponse({ success: false, message: 'main.db 完整性校验失败' }, 400)
      const existing = this.snapshots.get(manifest.snapshotId)
      if (existing) {
        if (existing.manifest.mainDatabase.sha256 === manifest.mainDatabase.sha256 && existing.manifestText === manifestText) {
          return jsonResponse({ success: true, data: { id: existing.id, snapshotId: existing.snapshotId, snapshotSha256: existing.snapshotSha256, receivedAt: existing.receivedAt } })
        }
        return jsonResponse({ success: false, message: '同一 snapshotId 内容不一致' }, 409)
      }
      const id = this.nextSnapshotId++
      const receivedAt = new Date().toISOString()
      const snapshot: FakeSnapshot = {
        id,
        snapshotId: manifest.snapshotId,
        manifest,
        manifestText,
        mainData,
        receivedAt,
        snapshotSha256: sha256(packageBuffer),
      }
      this.snapshots.set(manifest.snapshotId, snapshot)
      return jsonResponse({ success: true, data: { id, snapshotId: snapshot.snapshotId, snapshotSha256: snapshot.snapshotSha256, receivedAt } })
    } finally {
      try { rmSync(extractRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }) } catch { /* best effort */ }
    }
  }

  /** Rebuilds the full download package (manifest + main.db + every referenced archive) for mirror tests. */
  fullPackage(snapshotId: string): Buffer {
    const snapshot = this.snapshots.get(snapshotId)
    if (!snapshot) throw new Error(`未知快照：${snapshotId}`)
    const entries: { name: string; data: Buffer }[] = [
      { name: MANIFEST_FILE_NAME, data: Buffer.from(snapshot.manifestText, 'utf8') },
      { name: MAIN_DB_FILE_NAME, data: snapshot.mainData },
    ]
    for (const archive of snapshot.manifest.archiveSet) {
      const stored = this.archivesBySha.get(archive.sha256)
      if (!stored || stored.file !== archive.file) throw new Error(`缺少归档：${archive.file}`)
      entries.push({ name: `archives/${stored.file}`, data: stored.data })
    }
    return packTarGz(entries)
  }

  summaryFor(snapshotId: string): ReturnType<typeof summarizeFile> | null {
    const snapshot = this.snapshots.get(snapshotId)
    if (!snapshot) return null
    const temp = join(this.workRoot, `summary-${++this.tempCounter}.db`)
    writeFileSync(temp, snapshot.mainData)
    try { return summarizeFile(temp) } finally { try { rmSync(temp, { force: true }) } catch { /* ignore */ } }
  }
}
