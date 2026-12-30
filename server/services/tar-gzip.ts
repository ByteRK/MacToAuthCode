/**
 * Dependency-free, safety-focused tar.gz helpers for the auth_data link.
 *
 * - `packTarGz` writes deterministic ustar archives (manifest.json / main.db / archives/*.db)
 *   and compresses them with gzip.
 * - `extractTarGz` streams a gzip body through gunzip into a tar state machine, enforcing
 *   compressed/decompressed size caps, rejecting unsafe paths, duplicate entries, unsupported
 *   link/device entries and trailing garbage before writing allow-listed regular files.
 * - `saveUploadBody` receives a raw request body (Readable) to disk with a hard byte cap so large
 *   packages never go through the JSON body parser or an in-memory buffer.
 *
 * Both repositories implement their own package handling; this module is intentionally standalone.
 */

import { createHash } from 'node:crypto'
import { closeSync, createReadStream, mkdirSync, openSync, readFileSync, rmSync, statSync, writeSync } from 'node:fs'
import { dirname, resolve, sep } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { createGunzip, gzipSync } from 'node:zlib'
import {
  MAX_PACKAGE_COMPRESSED_BYTES,
  MAX_PACKAGE_EXTRACTED_BYTES,
} from '../../shared/data-link.js'
import { HttpError } from '../domain/errors.js'

const BLOCK_SIZE = 512
const DEFAULT_MAX_ENTRIES = 10_000
const CHUNK_SIZE = 64 * 1024
const MAX_MANIFEST_BYTES = 4 * 1024 * 1024

export class PackageError extends HttpError {
  constructor(statusCode: number, message: string) {
    super(statusCode, message)
    this.name = 'PackageError'
  }
}

const invalidPackage = (message: string) => new PackageError(400, message)
const packageTooLarge = (message: string) => new PackageError(413, message)

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GiB`
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Reject absolute paths, `..`, empty segments, backslashes, drive letters and control characters. */
export function assertSafeTarName(name: string): string {
  if (typeof name !== 'string' || !name) throw invalidPackage('数据包条目路径为空')
  if (Buffer.byteLength(name, 'utf8') > 400) throw invalidPackage('数据包条目路径过长')
  if (/[\u0000-\u001f\u007f]/.test(name)) throw invalidPackage('数据包条目路径包含非法字符')
  if (name.includes('\\')) throw invalidPackage(`数据包条目路径不允许反斜杠：${name}`)
  if (name.startsWith('/') || /^[A-Za-z]:/.test(name)) throw invalidPackage(`数据包不允许绝对路径：${name}`)
  if (name.endsWith('/')) throw invalidPackage(`数据包文件条目不能以 / 结尾：${name}`)
  const segments = name.split('/')
  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..') throw invalidPackage(`数据包条目路径不安全：${name}`)
  }
  return name
}

interface TarEntryInput {
  name: string
  data: Buffer
}

function writeOctal(target: Buffer, offset: number, length: number, value: number): void {
  const text = value.toString(8)
  if (text.length > length - 1) throw invalidPackage('tar 头部数值超出范围')
  target.write(text.padStart(length - 1, '0') + '\0', offset, length, 'ascii')
}

function createTarHeader(name: string, size: number, type: '0' | '5'): Buffer {
  assertSafeTarName(name)
  if (Buffer.byteLength(name, 'utf8') > 100) throw invalidPackage(`tar 条目名称过长：${name}`)
  const header = Buffer.alloc(BLOCK_SIZE, 0)
  header.write(name, 0, 100, 'utf8')
  writeOctal(header, 100, 8, type === '5' ? 0o755 : 0o644)
  writeOctal(header, 108, 8, 0)
  writeOctal(header, 116, 8, 0)
  writeOctal(header, 124, 12, size)
  writeOctal(header, 136, 12, 0)
  header.fill(0x20, 148, 156)
  header.write(type, 156, 1, 'ascii')
  header.write('ustar\0', 257, 6, 'ascii')
  header.write('00', 263, 2, 'ascii')
  header.write('macauth', 265, 32, 'ascii')
  header.write('macauth', 297, 32, 'ascii')
  let checksum = 0
  for (let index = 0; index < BLOCK_SIZE; index++) checksum += header[index]
  header.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii')
  return header
}

export interface PackTarGzOptions {
  maxExtractedBytes?: number
  maxCompressedBytes?: number
}

/** Packs regular-file entries into a gzip-compressed ustar archive. Entry names are validated. */
export function packTarGz(entries: TarEntryInput[], options: PackTarGzOptions = {}): Buffer {
  const maxExtracted = options.maxExtractedBytes ?? MAX_PACKAGE_EXTRACTED_BYTES
  const maxCompressed = options.maxCompressedBytes ?? MAX_PACKAGE_COMPRESSED_BYTES
  const seen = new Set<string>()
  const chunks: Buffer[] = []
  let total = 2 * BLOCK_SIZE
  for (const entry of entries) {
    const name = assertSafeTarName(entry.name)
    if (seen.has(name)) throw invalidPackage(`数据包包含重复条目：${name}`)
    seen.add(name)
    if (!Buffer.isBuffer(entry.data)) throw invalidPackage(`数据包条目内容无效：${name}`)
    const padding = (BLOCK_SIZE - (entry.data.length % BLOCK_SIZE)) % BLOCK_SIZE
    total += BLOCK_SIZE + entry.data.length + padding
    if (total > maxExtracted) throw packageTooLarge(`数据包解压后超过大小上限（${formatBytes(maxExtracted)}）`)
    chunks.push(createTarHeader(name, entry.data.length, '0'))
    chunks.push(entry.data)
    if (padding) chunks.push(Buffer.alloc(padding, 0))
  }
  chunks.push(Buffer.alloc(2 * BLOCK_SIZE, 0))
  // Packing is synchronous: snapshots are bounded by the 512 MiB compressed cap and typical
  // databases are far smaller. Extraction stays streaming so uploads never sit in memory.
  const compressed = gzipSync(Buffer.concat(chunks), { level: 6 })
  if (compressed.length > maxCompressed) throw packageTooLarge(`数据包压缩后超过大小上限（${formatBytes(maxCompressed)}）`)
  return compressed
}

/** Reads a NUL/space terminated string field. */
function readTarString(field: Buffer): string {
  let end = field.length
  for (let index = 0; index < field.length; index++) {
    if (field[index] === 0) { end = index; break }
  }
  return field.subarray(0, end).toString('utf8')
}

function parseTarNumber(field: Buffer, label: string): number {
  if (field.length && (field[0] & 0x80) !== 0) throw invalidPackage(`tar 头部 ${label} 使用了不支持的编码`)
  const text = field.toString('ascii').replace(/[\0 ]+$/g, '').replace(/^ +/g, '')
  if (!text) return 0
  if (!/^[0-7]+$/.test(text)) throw invalidPackage(`tar 头部 ${label} 数值无效`)
  const value = Number.parseInt(text, 8)
  if (!Number.isSafeInteger(value) || value < 0) throw invalidPackage(`tar 头部 ${label} 数值无效`)
  return value
}

interface TarHeaderInfo {
  name: string
  type: 'file' | 'directory'
  size: number
}

function parseTarHeader(header: Buffer): TarHeaderInfo {
  let sum = 0
  for (let index = 0; index < BLOCK_SIZE; index++) sum += index >= 148 && index < 156 ? 0x20 : header[index]
  const stored = parseTarNumber(header.subarray(148, 156), 'checksum')
  if (stored !== sum) throw invalidPackage('数据包 tar 头部校验和错误')
  const rawName = readTarString(header.subarray(0, 100))
  const prefix = readTarString(header.subarray(345, 500))
  const magic = header.subarray(257, 263).toString('ascii')
  const combined = magic.startsWith('ustar') && prefix ? `${prefix}/${rawName}` : rawName
  const typeFlag = header[156]
  const size = parseTarNumber(header.subarray(124, 136), 'size')
  if (typeFlag === 0x30 || typeFlag === 0x00) {
    const name = assertSafeTarName(combined)
    return { name, type: 'file', size }
  }
  if (typeFlag === 0x35) {
    const trimmed = combined.replace(/\/+$/, '')
    const name = assertSafeTarName(trimmed)
    if (size !== 0) throw invalidPackage(`tar 目录条目大小非法：${name}`)
    return { name, type: 'directory', size: 0 }
  }
  throw invalidPackage('数据包包含不支持的 tar 条目类型（仅允许普通文件与目录）')
}

/** Buffered reader over the decompressed gzip stream; enforces the decompressed size ceiling. */
class ByteReader {
  private buffer: Buffer = Buffer.alloc(0)
  private offset = 0
  private ended = false
  private iterator: AsyncIterator<Buffer>
  public consumed = 0
  constructor(iterator: AsyncIterator<Buffer>) { this.iterator = iterator }

  private async fill(required: number): Promise<void> {
    while (this.buffer.length - this.offset < required && !this.ended) {
      const next = await this.iterator.next()
      if (next.done) { this.ended = true; break }
      const chunk = next.value
      if (!chunk || !chunk.length) continue
      const remaining = this.buffer.length - this.offset
      if (remaining > 0) {
        this.buffer = Buffer.concat([this.buffer.subarray(this.offset), chunk])
        this.offset = 0
      } else {
        this.buffer = chunk
        this.offset = 0
      }
    }
  }

  /** Returns exactly `count` bytes, throwing when the stream ends early. */
  async readExact(count: number): Promise<Buffer> {
    if (count === 0) return Buffer.alloc(0)
    await this.fill(count)
    if (this.buffer.length - this.offset < count) throw invalidPackage('数据包不完整（tar 数据被截断）')
    const output = this.buffer.subarray(this.offset, this.offset + count)
    this.offset += count
    this.consumed += count
    if (this.offset >= this.buffer.length) { this.buffer = Buffer.alloc(0); this.offset = 0 }
    return output
  }

  /** Reads a 512-byte header, or returns null at a clean EOF. */
  async readHeader(): Promise<Buffer | null> {
    await this.fill(1)
    if (this.buffer.length - this.offset === 0) return null
    return this.readExact(BLOCK_SIZE)
  }

  /** Returns whatever bytes are currently available (at most `max`), or an empty buffer at EOF. */
  async readSome(max: number): Promise<Buffer> {
    await this.fill(1)
    const available = this.buffer.length - this.offset
    if (available <= 0) return Buffer.alloc(0)
    const take = Math.min(available, max)
    const output = this.buffer.subarray(this.offset, this.offset + take)
    this.offset += take
    this.consumed += take
    if (this.offset >= this.buffer.length) { this.buffer = Buffer.alloc(0); this.offset = 0 }
    return output
  }

  async skipExact(count: number): Promise<void> {
    let remaining = count
    while (remaining > 0) {
      await this.fill(1)
      const available = this.buffer.length - this.offset
      if (available <= 0) throw invalidPackage('数据包不完整（tar 数据被截断）')
      const take = Math.min(available, remaining)
      this.offset += take
      this.consumed += take
      remaining -= take
      if (this.offset >= this.buffer.length) { this.buffer = Buffer.alloc(0); this.offset = 0 }
    }
  }
}

interface DecompressedSource {
  iterator: AsyncIterator<Buffer>
}

/**
 * Builds an async iterator of decompressed chunks with limits applied at the boundary:
 * compressed bytes are counted while reading the source, decompressed bytes before a chunk is
 * handed to the tar parser (so a gzip bomb aborts early and its excess never reaches the parser).
 */
function decompressedChunks(
  source: { buffer?: Buffer; filePath?: string },
  maxCompressedBytes: number,
  maxDecompressedBytes: number,
): DecompressedSource {
  const generator = (async function* (): AsyncGenerator<Buffer> {
    let input: Readable
    if (source.buffer) {
      if (source.buffer.length > maxCompressedBytes) throw packageTooLarge(`数据包压缩后超过大小上限（${formatBytes(maxCompressedBytes)}）`)
      input = Readable.from(source.buffer.length ? [source.buffer] : [])
    } else if (source.filePath) {
      let size = 0
      try { size = statSync(source.filePath).size } catch { throw invalidPackage('上传的数据包不存在或无法读取') }
      if (size > maxCompressedBytes) throw packageTooLarge(`数据包压缩后超过大小上限（${formatBytes(maxCompressedBytes)}）`)
      input = createReadStream(source.filePath, { highWaterMark: CHUNK_SIZE })
    } else {
      throw invalidPackage('缺少数据包来源')
    }
    let compressed = 0
    let decompressed = 0
    const counter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        compressed += chunk.length
        if (compressed > maxCompressedBytes) callback(packageTooLarge(`数据包压缩后超过大小上限（${formatBytes(maxCompressedBytes)}）`))
        else callback(null, chunk)
      },
    })
    const gunzip = createGunzip()
    input.on('error', (error) => counter.destroy(error))
    counter.on('error', (error) => gunzip.destroy(error))
    input.pipe(counter).pipe(gunzip)
    try {
      for await (const chunk of gunzip) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array)
        if (!buffer.length) continue
        decompressed += buffer.length
        if (decompressed > maxDecompressedBytes) throw packageTooLarge(`数据包解压后超过大小上限（${formatBytes(maxDecompressedBytes)}）`)
        yield buffer
      }
    } catch (error) {
      if (error instanceof HttpError) throw error
      throw invalidPackage(`数据包不是有效的 gzip 压缩文件：${errorMessage(error)}`)
    } finally {
      input.destroy()
      counter.destroy()
      gunzip.destroy()
    }
  })()
  return { iterator: generator }
}

export interface ExtractTarGzOptions {
  maxCompressedBytes?: number
  maxDecompressedBytes?: number
  maxEntries?: number
  /** Return false to reject a path/type; extraction never writes non-allow-listed entries. */
  allowEntry?: (name: string, type: 'file' | 'directory') => boolean
}

export interface ExtractedTarFile {
  name: string
  path: string
  bytes: number
  sha256: string
}

export interface ExtractTarGzResult {
  files: ExtractedTarFile[]
  directories: string[]
  compressedBytes: number
  decompressedBytes: number
}

/**
 * Streams `source` (gzip Buffer or file path) through gunzip and extracts regular files into
 * `targetDir`. Paths are validated before any file is opened, duplicates are rejected and all
 * output stays inside `targetDir`. On error the caller is responsible for removing `targetDir`.
 */
export async function extractTarGz(
  source: { buffer?: Buffer; filePath?: string },
  targetDir: string,
  options: ExtractTarGzOptions = {},
): Promise<ExtractTarGzResult> {
  const maxCompressed = options.maxCompressedBytes ?? MAX_PACKAGE_COMPRESSED_BYTES
  const maxDecompressed = options.maxDecompressedBytes ?? MAX_PACKAGE_EXTRACTED_BYTES
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES
  const allowEntry = options.allowEntry ?? (() => true)
  const root = resolve(targetDir)
  mkdirSync(root, { recursive: true })
  const rootPrefix = root.endsWith(sep) ? root : root + sep
  if (source.buffer && source.buffer.length > maxCompressed) throw packageTooLarge(`数据包压缩后超过大小上限（${formatBytes(maxCompressed)}）`)
  let compressedBytes = 0
  if (source.buffer) compressedBytes = source.buffer.length
  else if (source.filePath) {
    try { compressedBytes = statSync(source.filePath).size } catch { throw invalidPackage('上传的数据包不存在或无法读取') }
    if (compressedBytes > maxCompressed) throw packageTooLarge(`数据包压缩后超过大小上限（${formatBytes(maxCompressed)}）`)
  }

  const stream = decompressedChunks(source, maxCompressed, maxDecompressed)
  const reader = new ByteReader(stream.iterator)
  const files: ExtractedTarFile[] = []
  const directories: string[] = []
  const seen = new Set<string>()
  let sawTerminator = false
  let entryCount = 0

  try {
    for (;;) {
      const headerBuffer = await reader.readHeader()
      if (headerBuffer === null) break
      if (headerBuffer.every((byte) => byte === 0)) {
        sawTerminator = true
        // Everything after the first zero block must be zero padding; non-zero trailing data is invalid.
        for (;;) {
          const trailing = await reader.readSome(CHUNK_SIZE)
          if (!trailing.length) break
          if (trailing.some((byte) => byte !== 0)) throw invalidPackage('数据包 tar 尾部包含多余数据')
        }
        break
      }
      entryCount += 1
      if (entryCount > maxEntries) throw packageTooLarge(`数据包条目数量超过上限（${maxEntries}）`)
      const entry = parseTarHeader(headerBuffer)
      if (seen.has(entry.name)) throw invalidPackage(`数据包包含重复条目：${entry.name}`)
      seen.add(entry.name)
      if (!allowEntry(entry.name, entry.type)) throw invalidPackage(`数据包包含不允许的条目：${entry.name}`)
      if (entry.type === 'directory') {
        const destination = resolve(root, entry.name)
        if (!destination.startsWith(rootPrefix)) throw invalidPackage(`数据包条目路径越界：${entry.name}`)
        mkdirSync(destination, { recursive: true })
        directories.push(entry.name)
        continue
      }
      if (entry.size > maxDecompressed) throw packageTooLarge(`数据包条目超过解压大小上限：${entry.name}`)
      const destination = resolve(root, entry.name)
      if (!destination.startsWith(rootPrefix)) throw invalidPackage(`数据包条目路径越界：${entry.name}`)
      mkdirSync(dirname(destination), { recursive: true })
      const handle = openSync(destination, 'wx')
      const hash = createHash('sha256')
      let remaining = entry.size
      try {
        while (remaining > 0) {
          const piece = await reader.readExact(Math.min(CHUNK_SIZE, remaining))
          writeSync(handle, piece)
          hash.update(piece)
          remaining -= piece.length
        }
      } finally {
        closeSync(handle)
      }
      const padding = (BLOCK_SIZE - (entry.size % BLOCK_SIZE)) % BLOCK_SIZE
      if (padding) await reader.skipExact(padding)
      files.push({ name: entry.name, path: destination, bytes: entry.size, sha256: hash.digest('hex') })
    }
    if (!sawTerminator) throw invalidPackage('数据包不完整（tar 缺少结束块）')
    return { files, directories, compressedBytes, decompressedBytes: reader.consumed }
  } finally {
    // Close the generator promptly when validation fails mid-stream so the file handle is released.
    try { await stream.iterator.return?.() } catch { /* ignore cleanup errors */ }
  }
}

export interface SaveUploadBodyOptions {
  maxBytes?: number
}

export interface SavedUpload {
  path: string
  bytes: number
  sha256: string
}

/**
 * Writes a raw request body to disk without buffering it in memory. `body` may be a Readable
 * (the Fastify raw request from the gzip content-type parser), Buffer/Uint8Array, string or empty.
 * Exceeding `maxBytes` aborts immediately with 413.
 */
export async function saveUploadBody(body: unknown, targetPath: string, options: SaveUploadBodyOptions = {}): Promise<SavedUpload> {
  const maxBytes = options.maxBytes ?? MAX_PACKAGE_COMPRESSED_BYTES
  const destination = resolve(targetPath)
  mkdirSync(dirname(destination), { recursive: true })
  const hash = createHash('sha256')
  let bytes = 0
  const handle = openSync(destination, 'wx')
  const write = (chunk: Buffer) => {
    if (!chunk.length) return
    if (bytes + chunk.length > maxBytes) throw packageTooLarge(`上传数据包超过大小上限（${formatBytes(maxBytes)}）`)
    writeSync(handle, chunk)
    hash.update(chunk)
    bytes += chunk.length
  }
  try {
    if (body === undefined || body === null) {
      // Empty upload: leave a zero-byte file; callers report a readable validation error.
    } else if (Buffer.isBuffer(body)) {
      write(body)
    } else if (body instanceof Uint8Array) {
      write(Buffer.from(body))
    } else if (typeof body === 'string') {
      write(Buffer.from(body, 'utf8'))
    } else if (typeof (body as { [Symbol.asyncIterator]?: unknown })[Symbol.asyncIterator] === 'function') {
      for await (const raw of body as AsyncIterable<unknown>) {
        const chunk = Buffer.isBuffer(raw) ? raw : raw instanceof Uint8Array ? Buffer.from(raw) : typeof raw === 'string' ? Buffer.from(raw, 'latin1') : undefined
        if (!chunk) throw invalidPackage('收到的上传数据格式无效')
        write(chunk)
      }
    } else {
      throw invalidPackage('无法读取上传数据包')
    }
  } catch (error) {
    try { closeSync(handle) } catch { /* ignore */ }
    try { rmSync(destination, { force: true }) } catch { /* ignore */ }
    if (error instanceof HttpError) throw error
    throw invalidPackage(`接收上传数据包失败：${errorMessage(error)}`)
  }
  closeSync(handle)
  return { path: destination, bytes, sha256: hash.digest('hex') }
}

/** Reads a small JSON file (manifest.json) while enforcing a size ceiling. */
export function readSmallJsonFile(path: string, maxBytes = MAX_MANIFEST_BYTES): unknown {
  let size = 0
  try { size = statSync(path).size } catch { throw invalidPackage('数据包缺少 manifest.json') }
  if (size > maxBytes) throw packageTooLarge(`manifest.json 过大（上限 ${formatBytes(maxBytes)}）`)
  let text: string
  try { text = readFileSync(path, 'utf8') } catch (error) { throw invalidPackage(`无法读取 manifest.json：${errorMessage(error)}`) }
  try { return JSON.parse(text) } catch (error) { throw invalidPackage(`manifest.json 不是有效的 JSON：${errorMessage(error)}`) }
}
