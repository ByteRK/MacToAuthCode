import { createRouter, createWebHistory } from 'vue-router'
import LoginView from './views/LoginView.vue'
import AppLayout from './layouts/AppLayout.vue'
import { session } from './stores/session'
import { rememberRedirect } from './utils/authRedirect'
import { allowsDeploymentMode } from './utils/deployment'
import type { DeploymentMode } from './api/types'

declare module 'vue-router' {
  interface RouteMeta {
    title?: string
    permission?: string
    public?: boolean
    /** Deployment modes allowed to open the route; omitted means every mode. */
    modes?: readonly DeploymentMode[]
  }
}

export const router = createRouter({
  history: createWebHistory(),
  scrollBehavior: (to, from, savedPosition) => savedPosition ?? { top: 0 },
  routes: [
    { path: '/login', component: LoginView, meta: { title: '登录', public: true } },
    {
      path: '/',
      component: AppLayout,
      children: [
        { path: '', component: () => import('./views/OverviewView.vue'), meta: { title: '运行总览', permission: 'dashboard.read' } },
        { path: 'production-counters', component: () => import('./views/ProductionCountersView.vue'), meta: { title: '生产计数', permission: 'counters.read' } },
        { path: 'pids', component: () => import('./views/PidManagementView.vue'), meta: { title: 'PID 清单', permission: 'pids.read' } },
        { path: 'inventory', component: () => import('./views/InventoryView.vue'), meta: { title: '授权码管理', permission: 'codes.read' } },
        { path: 'import', component: () => import('./views/ImportView.vue'), meta: { title: '批量导入', permission: 'import.write' } },
        { path: 'adb-writer', component: () => import('./views/AdbWriterView.vue'), meta: { title: 'ADB 授权写入', permission: 'adb.write', modes: ['normal'] } },
        { path: 'telnet-writer', component: () => import('./views/TelnetWriterView.vue'), meta: { title: 'Telnet 授权写入', permission: 'telnet.write', modes: ['normal'] } },
        { path: 'allocations', component: () => import('./views/AllocationsView.vue'), meta: { title: '分配记录', permission: 'allocations.read' } },
        { path: 'logs', component: () => import('./views/LogsView.vue'), meta: { title: '操作记录', permission: 'logs.read' } },
        { path: 'snapshots', component: () => import('./views/SnapshotsView.vue'), meta: { title: '数据快照', permission: 'mirror.read', modes: ['mirror'] } },
        { path: ':pathMatch(.*)*', component: () => import('./views/NotFoundView.vue'), meta: { title: '页面不存在' } },
      ],
    },
  ],
})

router.beforeEach(async (to) => {
  if (to.meta.public) {
    if (to.path === '/login') {
      try {
        await session.ensure()
        if (session.state.loaded) return { path: '/' }
      } catch {
        // Not logged in: keep the login screen.
      }
    }
    return true
  }

  try {
    await session.ensure()
    // Mirror-only / normal-only screens fall back to the workbench instead of rendering a dead page.
    if (!allowsDeploymentMode(to.meta.modes, session.state.deploymentMode)) return { path: '/' }
    if (to.meta.permission && !session.can(to.meta.permission)) {
      return { path: '/', query: { denied: '1' } }
    }
    return true
  } catch {
    if (to.fullPath && to.fullPath !== '/' && to.fullPath !== '/login') rememberRedirect(to.fullPath)
    return { path: '/login', query: to.fullPath && to.fullPath !== '/' ? { redirect: to.fullPath } : {} }
  }
})

router.afterEach((to) => {
  if (typeof document !== 'undefined') {
    document.title = to.meta.title ? `${to.meta.title} · 授权码平台` : '授权码平台'
  }
})
