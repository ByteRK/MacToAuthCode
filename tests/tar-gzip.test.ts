import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { gzipSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import {
  PackageError,
  assertSafeTarName,
  extractTarGz,
  packTarGz,
  readSmallJsonFile,
  saveUploadBody,
} from '../server/services/tar-gzip.js'
import { buildRawPackage, buildRawTar, sha256 } from './helpers/data-link.js'

describe('safe tar.gz package utilities', () => {
  const dirs: string[] = []
  afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }) })
  const workspace = () => {
    const dir = mkdtempSync(join(tmpdir(), 'auth-tar-test-'))
    dirs.push(dir)
    return dir
  }

  it('packs and extracts manifest.json/main.db/archives entries byte-for-byte', async () => {
    const dir = workspace()
    const entries = [
      { name: 'manifest.json', data: Buffer.from('{"format":"macauth.snapshot"}', 'utf8') },
      { name: 'main.db', data: Buffer.alloc(0) },
      { name: 'archives/audit-2026-08.db', data: Buffer.from('archive-bytes', 'utf8') },
    ]
    const buffer = packTarGz(entries)
    const target = join(dir, 'out')
    const result = await extractTarGz({ buffer }, target)
    expect(result.files.map((file) => file.name).sort()).toEqual(entries.map((entry) => entry.name).sort())
    for (const entry of entries) {
      const extracted = result.files.find((file) => file.name === entry.name)!
      expect(extracted.bytes).toBe(entry.data.length)
      expect(extracted.sha256).toBe(sha256(entry.data))
      expect(readFileSync(extracted.path).equals(entry.data)).toBe(true)
      expect(extracted.path.startsWith(target)).toBe(true)
    }
    expect(result.compressedBytes).toBe(buffer.length)
    expect(result.decompressedBytes).toBeGreaterThan(1024)
    // Extraction from a file path behaves identically.
    const file = join(dir, 'package.tar.gz')
    writeFileSync(file, buffer)
    const second = join(dir, 'out2')
    const fromFile = await extractTarGz({ filePath: file }, second)
    expect(fromFile.files.map((item) => item.name).sort()).toEqual(result.files.map((item) => item.name).sort())
    expect(readFileSync(join(second, 'archives', 'audit-2026-08.db'), 'utf8')).toBe('archive-bytes')
  })

  it('accepts allow-listed directories and rejects entries outside the allow-list', async () => {
    const dir = workspace()
    const tar = buildRawTar([
      { name: 'archives/', type: '5' },
      { name: 'manifest.json', data: Buffer.from('{}') },
      { name: 'main.db', data: Buffer.from('db') },
      { name: 'archives/audit-2026-08.db', data: Buffer.from('a') },
    ])
    const result = await extractTarGz({ buffer: gzipSync(tar) }, join(dir, 'ok'), {
      allowEntry: (name, type) => type === 'directory' ? name === 'archives' : name === 'manifest.json' || name === 'main.db' || name.startsWith('archives/'),
    })
    expect(result.directories).toEqual(['archives'])
    expect(result.files.map((file) => file.name)).toEqual(['manifest.json', 'main.db', 'archives/audit-2026-08.db'])
    await expect(extractTarGz({ buffer: gzipSync(tar) }, join(dir, 'bad'), {
      allowEntry: (name) => name === 'manifest.json',
    })).rejects.toMatchObject({ statusCode: 400, message: expect.stringContaining('不允许的条目') })
  })

  it('rejects path traversal, absolute paths, backslashes, drive letters and duplicate entries', async () => {
    const dir = workspace()
    const unsafeNames = ['../evil.txt', '/tmp/evil.txt', 'archives/../../evil.txt', 'C:/evil.txt', 'a\\b.txt', './manifest.json', 'archives//audit-2026-08.db']
    for (const name of unsafeNames) {
      const buffer = buildRawPackage([{ name, data: Buffer.from('x') }])
      await expect(extractTarGz({ buffer }, join(dir, 'unsafe')), name).rejects.toMatchObject({ statusCode: 400 })
    }
    const duplicate = buildRawPackage([
      { name: 'manifest.json', data: Buffer.from('one') },
      { name: 'manifest.json', data: Buffer.from('two') },
    ])
    await expect(extractTarGz({ buffer: duplicate }, join(dir, 'dup'))).rejects.toMatchObject({ message: expect.stringContaining('重复条目') })
    // Directory traversal via a directory entry is rejected too.
    const dirTraversal = buildRawPackage([{ name: '../outside/', type: '5' }])
    await expect(extractTarGz({ buffer: dirTraversal }, join(dir, 'dirtrav'))).rejects.toMatchObject({ statusCode: 400 })
    // Nothing was written outside the extraction directories.
    for (const candidate of [join(dir, 'evil.txt'), join(dir, 'unsafe', 'evil.txt'), join(dir, 'outside')]) expect(existsSync(candidate)).toBe(false)
    // Rejecting one invalid entry must not leave a partially written disallowed file behind.
    const mixed = buildRawPackage([
      { name: 'manifest.json', data: Buffer.from('ok') },
      { name: 'other.txt', data: Buffer.from('no') },
    ])
    await expect(extractTarGz({ buffer: mixed }, join(dir, 'mixed'), { allowEntry: (name) => name === 'manifest.json' })).rejects.toMatchObject({ statusCode: 400 })
    expect(existsSync(join(dir, 'mixed', 'other.txt'))).toBe(false)
  })

  it('rejects symlink/hardlink/device entries, bad checksums and malformed tar streams', async () => {
    const dir = workspace()
    for (const type of ['1', '2', '3', '4', '6']) {
      const buffer = buildRawPackage([{ name: 'link', type, linkname: '/etc/passwd', data: Buffer.alloc(0) }])
      await expect(extractTarGz({ buffer }, join(dir, `link-${type}`)), type).rejects.toMatchObject({ message: expect.stringContaining('不支持的 tar 条目类型') })
    }
    const badChecksum = buildRawPackage([{ name: 'manifest.json', data: Buffer.from('{}'), corruptChecksum: true }])
    await expect(extractTarGz({ buffer: badChecksum }, join(dir, 'checksum'))).rejects.toMatchObject({ message: expect.stringContaining('校验和') })
    // Missing tar terminator.
    const missingTerminator = buildRawPackage([{ name: 'manifest.json', data: Buffer.from('{}') }], { terminator: false })
    await expect(extractTarGz({ buffer: missingTerminator }, join(dir, 'noterm'))).rejects.toMatchObject({ message: expect.stringContaining('结束块') })
    // Trailing non-zero bytes after the terminator.
    const trailing = buildRawPackage([{ name: 'manifest.json', data: Buffer.from('{}') }], { trailing: Buffer.from('garbage!') })
    await expect(extractTarGz({ buffer: trailing }, join(dir, 'trailing'))).rejects.toMatchObject({ message: expect.stringContaining('尾部') })
    // Truncated header and truncated gzip streams.
    const completeTar = buildRawTar([{ name: 'manifest.json', data: Buffer.from('{}') }])
    await expect(extractTarGz({ buffer: gzipSync(completeTar.subarray(0, 300)) }, join(dir, 'short-header'))).rejects.toMatchObject({ statusCode: 400 })
    const truncatedGzip = gzipSync(completeTar).subarray(0, 20)
    await expect(extractTarGz({ buffer: truncatedGzip }, join(dir, 'short-gzip'))).rejects.toMatchObject({ statusCode: 400 })
    const truncatedData = buildRawTar([{ name: 'main.db', data: Buffer.alloc(2048, 1), size: 4096 }]).subarray(0, 1024)
    await expect(extractTarGz({ buffer: gzipSync(truncatedData) }, join(dir, 'short-data'))).rejects.toMatchObject({ statusCode: 400 })
    // Non-gzip bytes.
    await expect(extractTarGz({ buffer: Buffer.from('not gzip') }, join(dir, 'notgzip'))).rejects.toMatchObject({ statusCode: 400 })
  })

  it('enforces compressed, decompressed, per-entry and entry-count limits', async () => {
    const dir = workspace()
    const small = packTarGz([{ name: 'manifest.json', data: Buffer.from('{}') }])
    await expect(extractTarGz({ buffer: small }, join(dir, 'c1'), { maxCompressedBytes: small.length - 1 })).rejects.toMatchObject({ statusCode: 413 })
    await expect(extractTarGz({ buffer: small }, join(dir, 'e1'), { maxDecompressedBytes: 100 })).rejects.toMatchObject({ statusCode: 413 })
    await expect(extractTarGz({ buffer: small }, join(dir, 'n1'), { maxEntries: 0 })).rejects.toMatchObject({ statusCode: 413 })
    // A highly compressible "gzip bomb" is aborted by the decompressed ceiling.
    const bomb = packTarGz([{ name: 'main.db', data: Buffer.alloc(400_000, 0x61) }])
    expect(bomb.length).toBeLessThan(10_000)
    await expect(extractTarGz({ buffer: bomb }, join(dir, 'bomb'), { maxDecompressedBytes: 64 * 1024 })).rejects.toMatchObject({ statusCode: 413 })
    const bombOut = join(dir, 'bomb', 'main.db')
    expect(!existsSync(bombOut) || readFileSync(bombOut).length < 400_000).toBe(true)
    // Trailing zeros beyond the ceiling are still counted (no silent over-limit tar).
    const bigTerminator = buildRawPackage([{ name: 'manifest.json', data: Buffer.from('{}') }], { trailing: Buffer.alloc(200_000, 0) })
    await expect(extractTarGz({ buffer: bigTerminator }, join(dir, 'trail-limit'), { maxDecompressedBytes: 100_000 })).rejects.toMatchObject({ statusCode: 413 })
    // Writer-side checks.
    expect(() => packTarGz([{ name: '../evil', data: Buffer.from('x') }])).toThrow(PackageError)
    expect(() => packTarGz([{ name: '/abs', data: Buffer.from('x') }])).toThrow(PackageError)
    expect(() => packTarGz([{ name: 'a.txt', data: Buffer.from('1') }, { name: 'a.txt', data: Buffer.from('2') }])).toThrow(/重复条目/)
    expect(() => packTarGz([{ name: 'x'.repeat(120), data: Buffer.from('x') }])).toThrow(/名称过长/)
    expect(() => packTarGz([{ name: 'a', data: Buffer.from('x') }], { maxExtractedBytes: 600 })).toThrow(PackageError)
    expect(() => packTarGz([{ name: 'main.db', data: Buffer.alloc(200_000, 0x61) }], { maxCompressedBytes: 100 })).toThrow(PackageError)
    for (const unsafe of ['../x', '/x', 'a\\b', 'a/../b', '', 'C:/x']) expect(() => assertSafeTarName(unsafe)).toThrow(PackageError)
  })

  it('saveUploadBody streams request bodies to disk with a size cap and cleans up on failure', async () => {
    const dir = workspace()
    const payload = Buffer.from('hello-streamed-world'.repeat(1000))
    const stream = Readable.from([payload.subarray(0, 500), payload.subarray(500)])
    const target = join(dir, 'stream.bin')
    const saved = await saveUploadBody(stream, target, { maxBytes: payload.length })
    expect(saved.bytes).toBe(payload.length)
    expect(saved.sha256).toBe(sha256(payload))
    expect(readFileSync(target).equals(payload)).toBe(true)
    // Buffer and empty bodies.
    const savedBuffer = await saveUploadBody(payload, join(dir, 'buffer.bin'))
    expect(savedBuffer.bytes).toBe(payload.length)
    expect(savedBuffer.sha256).toBe(sha256(payload))
    const empty = await saveUploadBody(undefined, join(dir, 'empty.bin'))
    expect(empty.bytes).toBe(0)
    // Over the cap: 413 and no partial file left behind.
    const tooBigPath = join(dir, 'too-big.bin')
    await expect(saveUploadBody(Readable.from([payload]), tooBigPath, { maxBytes: 100 })).rejects.toMatchObject({ statusCode: 413 })
    expect(existsSync(tooBigPath)).toBe(false)
    // Stream errors produce a readable 400 and remove the partial target.
    async function* failing(): AsyncGenerator<Buffer> {
      yield Buffer.from('partial')
      throw new Error('socket closed')
    }
    const failingPath = join(dir, 'failing.bin')
    await expect(saveUploadBody(failing(), failingPath)).rejects.toMatchObject({ statusCode: 400, message: expect.stringContaining('socket closed') })
    expect(existsSync(failingPath)).toBe(false)
    // Unsupported body shape.
    await expect(saveUploadBody({ nope: true }, join(dir, 'bad.bin'))).rejects.toMatchObject({ statusCode: 400 })
  })

  it('reads small JSON files with a size ceiling and readable errors', () => {
    const dir = workspace()
    const good = join(dir, 'good.json')
    writeFileSync(good, JSON.stringify({ ok: true }))
    expect(readSmallJsonFile(good)).toEqual({ ok: true })
    const bad = join(dir, 'bad.json')
    writeFileSync(bad, '{not-json')
    expect(() => readSmallJsonFile(bad)).toThrow(/不是有效的 JSON/)
    const large = join(dir, 'large.json')
    writeFileSync(large, JSON.stringify({ value: 'x'.repeat(2000) }))
    expect(() => readSmallJsonFile(large, 100)).toThrow(/过大/)
    expect(() => readSmallJsonFile(join(dir, 'missing.json'))).toThrow(/缺少 manifest.json/)
  })
})
