import { reactive } from 'vue'

export type ToastKind = 'success' | 'error' | 'warning' | 'info'

export interface ToastItem {
  id: number
  kind: ToastKind
  message: string
  actionLabel?: string
  onAction?: () => void | Promise<void>
}

export interface ToastOptions {
  actionLabel?: string
  onAction?: () => void | Promise<void>
  duration?: number
}

const items = reactive<ToastItem[]>([])
const timers = new Map<number, ReturnType<typeof setTimeout>>()
let sequence = 0

function clearTimer(id: number) {
  const timer = timers.get(id)
  if (timer !== undefined) {
    clearTimeout(timer)
    timers.delete(id)
  }
}

export function dismissToast(id: number) {
  clearTimer(id)
  const index = items.findIndex((item) => item.id === id)
  if (index >= 0) items.splice(index, 1)
}

function push(kind: ToastKind, message: string, options: ToastOptions = {}) {
  const id = ++sequence
  items.push({ id, kind, message, actionLabel: options.actionLabel, onAction: options.onAction })
  // Errors stay longer so users have time to read a recovery hint; actionable toasts stay longer still.
  const duration = options.duration ?? (kind === 'error' ? 6500 : options.actionLabel ? 5600 : 3800)
  timers.set(
    id,
    setTimeout(() => dismissToast(id), duration),
  )
  return id
}

export const toast = {
  success: (message: string, options?: ToastOptions) => push('success', message, options),
  error: (message: string, options?: ToastOptions) => push('error', message, options),
  warning: (message: string, options?: ToastOptions) => push('warning', message, options),
  info: (message: string, options?: ToastOptions) => push('info', message, options),
  dismiss: dismissToast,
}

export function useToast() {
  return { items, dismiss: dismissToast }
}
