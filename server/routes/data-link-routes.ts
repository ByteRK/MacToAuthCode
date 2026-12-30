import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { badRequest, conflict } from '../domain/errors.js'
import type { DataUploadService } from '../services/data-upload-service.js'
import type { MirrorService } from '../services/mirror-service.js'

export interface DataLinkRouteDeps {
  upload: DataUploadService
  mirror: MirrorService
}

/** `{success:false,message,errors?}` envelope; HttpError status wins, unexpected failures are 500. */
function sendRouteError(reply: FastifyReply, error: unknown) {
  const typed = error as Error & { statusCode?: number; status?: number; details?: string[] }
  const message = typed?.message || '操作失败'
  const status = typeof typed?.statusCode === 'number' ? typed.statusCode : typeof typed?.status === 'number' ? typed.status : 500
  const body: Record<string, unknown> = { success: false, message }
  if (Array.isArray(typed?.details)) body.errors = typed.details
  return reply.code(status).send(body)
}

/**
 * Releases an unread raw request body (the streaming `application/gzip` parser) so early error
 * responses (unauthenticated is handled before the handler, normal mode, wrong content type) do
 * not leave the upload stream pending. Non-stream bodies are ignored.
 */
function discardBody(body: unknown): void {
  if (!body || typeof body !== 'object') return
  const stream = body as { resume?: () => void; destroyed?: boolean }
  if (typeof stream.resume === 'function' && !stream.destroyed) {
    try { stream.resume() } catch { /* ignore */ }
  }
}

function isGzipContentType(request: FastifyRequest): boolean {
  const value = String(request.headers['content-type'] ?? '').toLowerCase().trim()
  return /^application\/(x-)?gzip(\s*;.*)?$/.test(value)
}

/**
 * Auth-scoped data-link and mirror routes. Registered after the global `/api/admin/*` session
 * preHandler in app.ts, so every endpoint here requires the admin cookie.
 */
export function registerDataLinkRoutes(app: FastifyInstance, deps: DataLinkRouteDeps) {
  const { upload, mirror } = deps

  app.get('/api/admin/data-upload/status', async () => ({ success: true, data: upload.status() }))

  app.post('/api/admin/data-upload/run', async (_request, reply) => {
    try {
      if (upload.mirrorMode) throw badRequest('镜像模式已禁用数据上报')
      if (!upload.configured) throw badRequest('未配置数据上报')
      const outcome = await upload.runOnce()
      if (outcome.status === 'busy') throw conflict('上报正在进行中')
      if (outcome.status === 'disabled') throw badRequest(outcome.reason === 'mirror' ? '镜像模式已禁用数据上报' : '未配置数据上报')
      if (outcome.status === 'error') return reply.code(502).send({ success: false, message: `上报失败：${outcome.message}` })
      return { success: true, data: { status: upload.status(), result: outcome.result } }
    } catch (error) {
      return sendRouteError(reply, error)
    }
  })

  app.get('/api/admin/mirror/status', async () => ({ success: true, data: mirror.status() }))

  app.post('/api/admin/mirror/preview', async (request, reply) => {
    try {
      if (!mirror.mirrorMode) throw badRequest('仅镜像模式支持数据导入')
      if (!isGzipContentType(request)) throw badRequest('请使用 Content-Type: application/gzip 上传 .tar.gz 数据包')
      const data = await mirror.previewFromStream(request.body)
      return { success: true, data }
    } catch (error) {
      discardBody(request.body)
      return sendRouteError(reply, error)
    }
  })

  app.post('/api/admin/mirror/import', async (request, reply) => {
    try {
      const body = request.body
      const previewId = body && typeof body === 'object' && !Array.isArray(body) ? (body as { previewId?: unknown }).previewId : undefined
      const data = await mirror.importPreview(previewId)
      return { success: true, data }
    } catch (error) {
      return sendRouteError(reply, error)
    }
  })

  return app
}
