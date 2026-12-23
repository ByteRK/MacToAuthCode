import { createApp } from 'vue'
import ElementPlus from 'element-plus'
import 'element-plus/dist/index.css'
import 'element-plus/theme-chalk/dark/css-vars.css'
import './styles/index.css'
import App from './App.vue'
import { router } from './router'
import { session } from './stores/session'
import { toast } from './composables/useToast'

const prefersDark = window.matchMedia('(prefers-color-scheme: dark)')
function syncAppearance() {
  document.documentElement.classList.toggle('dark', prefersDark.matches)
}
syncAppearance()
prefersDark.addEventListener('change', syncAppearance)

// A protected API call returning 401 emits one signal; the shell redirects without a hard reload.
window.addEventListener('auth:expired', () => {
  const current = router.currentRoute.value
  session.clear()
  if (current.path !== '/login') {
    toast.warning('登录已失效，请重新登录')
    void router.replace({ path: '/login', query: current.fullPath && current.fullPath !== '/' ? { redirect: current.fullPath } : {} })
  }
})

createApp(App).use(ElementPlus).use(router).mount('#app')
