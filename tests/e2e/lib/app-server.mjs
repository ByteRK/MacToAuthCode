// Managed, isolated application server for browser E2E.
// - Binds only 127.0.0.1 on a QA port (never 8080/8090).
// - Always uses an explicit temporary --data-dir (never the repo's data/).
// - Captures stdout/stderr into .qa/logs/ and supports stop/restart for outage tests.
import { spawn, spawnSync } from 'node:child_process'
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, statSync, writeSync } from 'node:fs'
import { createServer } from 'node:net'
import { resolve } from 'node:path'
import {
  ADMIN_PASSWORD, ADMIN_USER, DEFAULT_PORT, HOST, OPERATION_PASSWORD, QA_LOGS_DIR, ROOT, TIMEZONE,
} from './config.mjs'

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function canListen(port, host = HOST) {
  return new Promise((resolvePromise) => {
    const srv = createServer()
    srv.unref()
    srv.once('error', () => resolvePromise(false))
    srv.listen({ port, host, exclusive: true }, () => {
      srv.close(() => resolvePromise(true))
    })
  })
}

/** Find a free TCP port in [preferred, preferred+span]. Throws when the whole QA range is busy. */
export async function findFreePort(preferred = DEFAULT_PORT, span = 12) {
  for (let p = preferred; p <= preferred + span; p += 1) {
    if (await canListen(p)) return p
  }
  throw new Error(`No free QA port in range ${preferred}-${preferred + span}. Refusing to touch production ports.`)
}

export async function isPortFree(port) {
  return canListen(port)
}

export async function waitForHealth(url, { timeoutMs = 30000, intervalMs = 200, isDead = () => false } = {}) {
  const deadline = Date.now() + timeoutMs
  let lastError = null
  while (Date.now() < deadline) {
    if (isDead()) throw new Error('Server process exited before becoming healthy')
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 1500)
      const res = await fetch(`${url}/healthz`, { signal: controller.signal })
      clearTimeout(timer)
      if (res.ok) {
        const body = await res.json().catch(() => null)
        if (body?.success) return true
      }
      lastError = new Error(`healthz returned HTTP ${res.status}`)
    } catch (error) {
      lastError = error
    }
    await sleep(intervalMs)
  }
  throw new Error(`Server did not become healthy at ${url} within ${timeoutMs}ms: ${lastError?.message || 'timeout'}`)
}

/** Compare build artifacts with sources so a stale build is surfaced in the report. */
export function buildFreshness() {
  const newestMtime = (dir, exts) => {
    let newest = 0
    let newestFile = null
    const walk = (d) => {
      if (!existsSync(d)) return
      for (const entry of readdirSync(d, { withFileTypes: true })) {
        const full = resolve(d, entry.name)
        if (entry.isDirectory()) walk(full)
        else if (!exts || exts.some((e) => entry.name.endsWith(e))) {
          const m = statSync(full).mtimeMs
          if (m > newest) { newest = m; newestFile = full }
        }
      }
    }
    walk(dir)
    return { mtime: newest, file: newestFile }
  }
  const index = resolve(ROOT, 'dist/public/index.html')
  const serverMain = resolve(ROOT, 'dist/server/main.js')
  const web = newestMtime(resolve(ROOT, 'web'))
  const server = newestMtime(resolve(ROOT, 'server'))
  const shared = newestMtime(resolve(ROOT, 'shared'))
  const webBuilt = existsSync(index) ? statSync(index).mtimeMs : 0
  const serverBuilt = existsSync(serverMain) ? statSync(serverMain).mtimeMs : 0
  const sourcesNewest = Math.max(web.mtime, server.mtime, shared.mtime)
  return {
    distPublicIndex: existsSync(index),
    distServerMain: existsSync(serverMain),
    distPublicMtime: webBuilt ? new Date(webBuilt).toISOString() : null,
    distServerMtime: serverBuilt ? new Date(serverBuilt).toISOString() : null,
    newestWebSource: web.file ? { file: web.file.replace(ROOT, '').replaceAll('\\', '/'), mtime: new Date(web.mtime).toISOString() } : null,
    newestServerSource: server.file ? { file: server.file.replace(ROOT, '').replaceAll('\\', '/'), mtime: new Date(server.mtime).toISOString() } : null,
    newestSharedSource: shared.file ? { file: shared.file.replace(ROOT, '').replaceAll('\\', '/'), mtime: new Date(shared.mtime).toISOString() } : null,
    likelyStale: {
      web: webBuilt > 0 ? web.mtime > webBuilt : true,
      server: serverBuilt > 0 ? Math.max(server.mtime, shared.mtime) > serverBuilt : true,
    },
  }
}

export class QaAppServer {
  /**
   * @param {object} opts
   * @param {string} opts.name        unique server/log name
   * @param {number} [opts.port]      preferred port in the QA range (default 18080)
   * @param {string} opts.dataDir     temporary data directory (must live under .qa/tmp or artifacts)
   * @param {'dist'|'source'} [opts.entry='dist']  dist/server/main.js or server/main.ts via tsx
   * @param {string} [opts.publicDir] directory containing built web assets
   * @param {string} [opts.logDir]
   */
  constructor(opts) {
    if (!opts?.dataDir) throw new Error('QaAppServer requires an isolated dataDir')
    const guarded = resolve(opts.dataDir)
    const baselineSource = process.env.QA_LEGACY_DATA_DIR ? resolve(process.env.QA_LEGACY_DATA_DIR) : null
    if (guarded === resolve(ROOT, 'data') || guarded === resolve(ROOT, 'data').toLowerCase()) {
      throw new Error('Refusing to start with the repository data/ directory; use an isolated temp copy.')
    }
    if (baselineSource && (guarded === baselineSource || guarded === baselineSource.toLowerCase())) {
      throw new Error('Refusing to start with the QA_LEGACY_DATA_DIR baseline source; use an isolated temp copy under .qa/tmp/<runId>/.')
    }
    this.name = opts.name || 'app'
    this.preferredPort = opts.port ?? DEFAULT_PORT
    this.port = this.preferredPort
    this.actualPort = null
    this.dataDir = guarded
    this.entry = opts.entry || 'dist'
    this.publicDir = resolve(opts.publicDir || resolve(ROOT, 'dist/public'))
    this.logDir = opts.logDir || QA_LOGS_DIR
    this.logFile = resolve(this.logDir, `${this.name}.log`)
    this.child = null
    this.lines = []
    this.startedAt = null
    this.startCount = 0
    this._exitHandler = null
  }

  get url() {
    return `http://${HOST}:${this.actualPort ?? this.port}`
  }

  get pid() {
    return this.child?.pid ?? null
  }

  get alive() {
    return !!this.child && this.child.exitCode === null && this.child.signalCode === null
  }

  get isDead() {
    return !!this.child && (this.child.exitCode !== null || this.child.signalCode !== null)
  }

  tail(n = 40) {
    return this.lines.slice(-n).join('\n')
  }

  _record(kind, chunk) {
    const text = chunk.toString('utf8')
    for (const line of text.split(/\r?\n/)) {
      if (line.trim()) this.lines.push(`[${kind}] ${line}`)
    }
    if (this.lines.length > 400) this.lines.splice(0, this.lines.length - 400)
    try {
      appendFileSync(this.logFile, text)
    } catch {
      /* logging must never crash the test run */
    }
  }

  _buildArgs(port) {
    const tsxCli = resolve(ROOT, 'node_modules/tsx/dist/cli.mjs')
    const args = ['--experimental-sqlite']
    if (this.entry === 'source') args.push(tsxCli, resolve(ROOT, 'server/main.ts'))
    else if (this.entry === 'dist') args.push(resolve(ROOT, 'dist/server/main.js'))
    else throw new Error(`Unsupported QA server entry: ${this.entry}`)
    args.push(
      '--host', HOST,
      '--port', String(port),
      '--admin-user', ADMIN_USER,
      '--admin-password', ADMIN_PASSWORD,
      '--operation-password', OPERATION_PASSWORD,
      '--data-dir', this.dataDir,
      '--public-dir', this.publicDir,
      '--timezone', TIMEZONE,
    )
    return args
  }

  async start() {
    if (this.alive) throw new Error(`${this.name} is already running`)
    mkdirSync(this.dataDir, { recursive: true })
    mkdirSync(this.logDir, { recursive: true })
    const freePort = await findFreePort(this.preferredPort)
    this.port = freePort
    this.actualPort = null
    this.startCount += 1
    this.lines = []
    appendFileSync(
      this.logFile,
      `\n===== [${new Date().toISOString()}] ${this.name} start #${this.startCount} entry=${this.entry} port=${this.port} dataDir=${this.dataDir} =====\n`,
    )
    const env = { ...process.env }
    for (const key of Object.keys(env)) if (key.startsWith('AUTH_PLATFORM_')) delete env[key]
    env.NODE_NO_WARNINGS = env.NODE_NO_WARNINGS || '0'

    const args = this._buildArgs(this.port)
    this.child = spawn(process.execPath, args, {
      cwd: ROOT,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    this.child.stdout.on('data', (chunk) => this._record('out', chunk))
    this.child.stderr.on('data', (chunk) => this._record('err', chunk))
    this.child.once('error', (error) => this._record('err', `spawn error: ${error.message}`))

    this._exitHandler = () => {
      if (this.child && this.child.exitCode === null) {
        try { spawnSync('taskkill', ['/PID', String(this.child.pid), '/T', '/F'], { stdio: 'ignore' }) } catch { /* ignore */ }
      }
    }
    process.once('exit', this._exitHandler)

    this.startedAt = Date.now()
    try {
      await waitForHealth(`http://${HOST}:${this.port}`, { timeoutMs: 35000, isDead: () => this.isDead })
    } catch (error) {
      const detail = `\n--- server log tail ---\n${this.tail(60)}`
      await this.stop().catch(() => {})
      throw new Error(`${error.message}${detail}`)
    }
    // The app may silently fall back to the next port when the preferred one is reserved.
    const switched = this.lines.join('\n').match(/已自动切换到端口\s*(\d+)/)
    if (switched) {
      this.actualPort = Number(switched[1])
      await waitForHealth(this.url, { timeoutMs: 15000, isDead: () => this.isDead })
    } else {
      this.actualPort = this.port
    }
    // Confirm the frontend shell is actually served, not just /healthz.
    try {
      const res = await fetch(`${this.url}/`)
      if (!res.ok) this._record('err', `GET / returned HTTP ${res.status} after startup`)
    } catch (error) {
      this._record('err', `GET / failed after startup: ${error.message}`)
    }
    return this
  }

  /**
   * Stop the server process and wait until the port is released.
   * Used both for cleanup and for "backend unavailable" state tests.
   */
  async stop() {
    const child = this.child
    if (!child) return
    if (child.exitCode === null && child.signalCode === null) {
      await new Promise((resolvePromise) => {
        let settled = false
        const finish = () => { if (!settled) { settled = true; resolvePromise() } }
        child.once('exit', finish)
        try { child.kill() } catch { finish() }
        const force = setTimeout(() => {
          if (child.exitCode === null) {
            try { spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }) } catch { /* ignore */ }
          }
          setTimeout(finish, 300)
        }, 2500)
        force.unref?.()
      })
    }
    // Wait for the listening socket to go away so an immediate restart can rebind.
    const port = this.actualPort ?? this.port
    const deadline = Date.now() + 6000
    while (Date.now() < deadline) {
      if (await isPortFree(port)) break
      await sleep(100)
    }
    if (this._exitHandler) {
      process.removeListener('exit', this._exitHandler)
      this._exitHandler = null
    }
    this.child = null
  }

  /** Stop and start again on the same QA port (used by outage → retry tests). */
  async restart() {
    await this.stop()
    return this.start()
  }
}

/** Read a text tail from the server's log file (for report evidence after teardown). */
export function readServerLog(server, maxChars = 4000) {
  try {
    const text = readFileSync(server.logFile, 'utf8')
    return text.slice(-maxChars)
  } catch {
    return ''
  }
}

// Keep linter quiet about intentionally unused imports for future extensions.
void [closeSync, openSync, writeSync]
