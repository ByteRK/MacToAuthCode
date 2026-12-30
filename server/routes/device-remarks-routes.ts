import type { FastifyInstance, FastifyReply } from 'fastify'
import type { DeviceRemarksPullService } from '../services/device-remarks-pull-service.js'

export interface DeviceRemarksRouteDeps {
  pull: DeviceRemarksPullService
}

/** `{success:false,message,errors?}` envelope; unexpected failures become 500. */
function sendRouteError(reply: FastifyReply, error: unknown) {
  const typed = error as Error & { statusCode?: number; status?: number; details?: string[] }
  const message = typed?.message || '操作失败'
  const status = typeof typed?.statusCode === 'number' ? typed.statusCode : typeof typed?.status === 'number' ? typed.status : 500
  const body: Record<string, unknown> = { success: false, message }
  if (Array.isArray(typed?.details)) body.errors = typed.details
  return reply.code(status).send(body)
}

/**
 * Cloud product-remark status/manual-pull routes. Registered after the global `/api/admin/*`
 * session preHandler in app.ts, so both endpoints require the admin cookie. They are registered in
 * every deployment mode (the pull itself is allowed in normal and mirror mode alike).
 */
export function registerDeviceRemarksRoutes(app: FastifyInstance, deps: DeviceRemarksRouteDeps) {
  const { pull } = deps

  app.get('/api/admin/device-remarks/status', async () => ({ success: true, data: pull.status() }))

  app.post('/api/admin/device-remarks/sync', async (_request, reply) => {
    try {
      if (!pull.configured) return reply.code(400).send({ success: false, message: '未配置云端备注拉取' })
      const outcome = await pull.runOnce()
      if (outcome.status === 'disabled') return reply.code(400).send({ success: false, message: '未配置云端备注拉取' })
      if (outcome.status === 'busy') return reply.code(409).send({ success: false, message: '云端备注拉取正在进行中' })
      if (outcome.status === 'error') return reply.code(502).send({ success: false, message: `拉取失败：${outcome.message}` })
      return { success: true, data: { status: pull.status(), result: outcome.result } }
    } catch (error) {
      return sendRouteError(reply, error)
    }
  })

  return app
}
