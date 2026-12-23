import { onBeforeUnmount, onMounted, ref, watch } from 'vue'

export interface AutoRefreshOptions {
  /** Additional pause condition, e.g. an open detail drawer or dirty form. */
  pause?: () => boolean
  /** Minimum gap between background refreshes. Defaults to the base interval. */
  throttleMs?: number
}

/**
 * Shared polling lifecycle: pause in background, never overlap requests, and throttle
 * bursts so a quick visibility/manual refresh cannot spam the server.
 */
export function useAutoRefresh(refresh: () => Promise<void>, intervalMs = 5_000, options: AutoRefreshOptions = {}) {
  const autoRefresh = ref(true)
  let timer: number | undefined
  let running = false
  let mounted = false
  let lastRun = 0

  async function tick(force = false) {
    if (running || document.hidden || !autoRefresh.value) return
    if (options.pause?.()) return
    const throttle = options.throttleMs ?? intervalMs
    if (!force && Date.now() - lastRun < throttle) return
    running = true
    // Measure the throttle window from request start, not completion. Otherwise a request that
    // takes a few hundred milliseconds makes the next interval tick fall just short of the
    // threshold and every other tick is skipped (a 5s poll silently becomes 10s).
    lastRun = Date.now()
    try {
      await refresh()
    } catch (error) {
      console.error('[auto-refresh] refresh failed', error)
    } finally {
      running = false
    }
  }

  function stop() {
    if (timer !== undefined) {
      window.clearInterval(timer)
      timer = undefined
    }
  }

  function start() {
    stop()
    if (mounted && autoRefresh.value && !document.hidden) timer = window.setInterval(() => void tick(), intervalMs)
  }

  function visibilityChanged() {
    if (document.hidden) stop()
    else {
      void tick()
      start()
    }
  }

  watch(autoRefresh, (value) => {
    if (value) {
      void tick(true)
      start()
    } else stop()
  })

  onMounted(() => {
    mounted = true
    document.addEventListener('visibilitychange', visibilityChanged)
    start()
  })

  onBeforeUnmount(() => {
    mounted = false
    stop()
    document.removeEventListener('visibilitychange', visibilityChanged)
  })

  return { autoRefresh, trigger: () => tick(true), markRun: () => (lastRun = Date.now()) }
}
