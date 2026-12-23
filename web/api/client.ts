/**
 * Transport adapter shared by every page-facing API module.
 *
 * Views never call fetch() or assemble `/api/admin/...` paths directly. This boundary
 * normalises transport/HTTP errors, keeps the session-expiry signal in one place and
 * centralises authenticated file downloads.
 */

export class ApiError extends Error {
  readonly status: number
  readonly details?: string[]
  readonly code?: string

  constructor(message: string, options: { status?: number; details?: string[]; code?: string } = {}) {
    super(message)
    this.name = 'ApiError'
    this.status = options.status ?? 0
    this.details = options.details
    this.code = options.code
  }
}

function isLoginRequest(url: string) {
  return url.includes('/api/admin/login')
}

function isSessionProbe(url: string) {
  return url.endsWith('/api/admin/session') || url.endsWith('/api/admin/logout')
}

function signalExpired() {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('auth:expired'))
}

async function readError(response: Response) {
  try {
    const payload = (await response.json()) as { message?: string; errors?: string[]; code?: string }
    return {
      message: payload.message || `请求失败（HTTP ${response.status}）`,
      details: Array.isArray(payload.errors) ? payload.errors : undefined,
      code: payload.code,
    }
  } catch {
    return { message: `请求失败（HTTP ${response.status}）`, details: undefined, code: undefined }
  }
}

export async function api<T>(url: string, init?: RequestInit): Promise<T> {
  // `json()` produces a JSON string; only form / blob / URLSearchParams bodies must keep the browser's
  // own Content-Type. Missing this header makes Fastify treat JSON as plain text (breaking login and writes).
  const rawBody = init?.body
  const hasJsonBody =
    rawBody !== undefined &&
    !(typeof FormData !== 'undefined' && rawBody instanceof FormData) &&
    !(typeof URLSearchParams !== 'undefined' && rawBody instanceof URLSearchParams) &&
    !(typeof Blob !== 'undefined' && rawBody instanceof Blob)
  let response: Response
  try {
    response = await fetch(url, {
      credentials: 'same-origin',
      ...init,
      headers: {
        accept: 'application/json',
        ...(hasJsonBody ? { 'content-type': 'application/json' } : {}),
        ...init?.headers,
      },
    })
  } catch (error) {
    if ((error as Error).name === 'AbortError') throw new ApiError('请求已取消', { status: 0, code: 'ABORTED' })
    throw new ApiError('无法连接服务，请检查网络或服务状态', { status: 0, code: 'NETWORK_ERROR' })
  }

  if (response.status === 401 && !isLoginRequest(url)) {
    if (!isSessionProbe(url)) signalExpired()
    throw new ApiError('登录已失效，请重新登录', { status: 401, code: 'UNAUTHORIZED' })
  }

  if (!response.ok) {
    const info = await readError(response)
    throw new ApiError(info.message, { status: response.status, details: info.details, code: info.code })
  }

  let payload: { success?: boolean; data?: T; message?: string; errors?: string[]; code?: string }
  try {
    payload = (await response.json()) as typeof payload
  } catch {
    throw new ApiError('服务返回了无法识别的响应', { status: response.status, code: 'INVALID_RESPONSE' })
  }

  if (!payload?.success) {
    throw new ApiError(payload?.message || '请求失败', {
      status: response.status,
      details: payload?.errors,
      code: payload?.code,
    })
  }
  return payload.data as T
}

export const json = (method: string, body: unknown): RequestInit => ({
  method,
  body: JSON.stringify(body),
})

/** Fetch a protected file and hand it to the browser as a download. */
export async function downloadFile(url: string, init?: RequestInit): Promise<{ filename: string; bytes: number }> {
  let response: Response
  try {
    response = await fetch(url, { credentials: 'same-origin', ...init, headers: { accept: '*/*', ...init?.headers } })
  } catch {
    throw new ApiError('无法连接服务，请检查网络或服务状态', { status: 0, code: 'NETWORK_ERROR' })
  }

  if (response.status === 401) {
    signalExpired()
    throw new ApiError('登录已失效，请重新登录', { status: 401, code: 'UNAUTHORIZED' })
  }
  if (!response.ok) {
    const info = await readError(response)
    throw new ApiError(info.message, { status: response.status, details: info.details, code: info.code })
  }

  const blob = await response.blob()
  const disposition = response.headers.get('content-disposition') ?? ''
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1]
  const plain = /filename="?([^";]+)"?/i.exec(disposition)?.[1]
  let filename = plain ?? 'download.bin'
  if (encoded) {
    try {
      filename = decodeURIComponent(encoded)
    } catch {
      filename = encoded
    }
  }
  if (!filename) filename = url.split('/').pop()?.split('?')[0] || 'download.bin'

  const objectUrl = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = objectUrl
  anchor.download = filename
  anchor.rel = 'noopener'
  anchor.style.display = 'none'
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1500)
  return { filename, bytes: blob.size }
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError
}

export function errorMessage(error: unknown, fallback = '操作失败') {
  if (error instanceof Error && error.message) return error.message
  return fallback
}

export function errorDetails(error: unknown): string[] {
  return error instanceof ApiError && error.details?.length ? error.details : []
}
