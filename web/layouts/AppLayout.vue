<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import AppIcon from '../components/AppIcon.vue'
import type { AppIconName } from '../components/icons'
import { navigationFor } from '../navigation'
import { session } from '../stores/session'
import { useMediaQuery } from '../composables/useMediaQuery'
import { toast } from '../composables/useToast'
import { errorMessage } from '../api/client'
import { clearRememberedRedirect } from '../utils/authRedirect'

const route = useRoute()
const router = useRouter()
const isMobile = useMediaQuery('(max-width: 1024px)')
const navOpen = ref(false)
const loggingOut = ref(false)
const sidebarRef = ref<HTMLElement | null>(null)
const menuButtonRef = ref<HTMLButtonElement | null>(null)
const appVersion = __APP_VERSION__
const isMirror = computed(() => session.state.deploymentMode === 'mirror')

const sections = computed(() => navigationFor(session.state.deploymentMode, (permission) => session.can(permission)))

const sidebarInert = computed(() => isMobile.value && !navOpen.value)
const mainInert = computed(() => isMobile.value && navOpen.value)

function isActive(path: string) {
  return path === '/' ? route.path === '/' : route.path === path || route.path.startsWith(`${path}/`)
}

async function openNav() {
  navOpen.value = true
  await nextTick()
  sidebarRef.value?.querySelector<HTMLElement>('.nav-link, .sidebar-close')?.focus()
}

function closeNav(restoreFocus = false) {
  navOpen.value = false
  if (restoreFocus) void nextTick(() => menuButtonRef.value?.focus())
}

function onDocumentKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && navOpen.value) {
    event.preventDefault()
    closeNav(true)
    return
  }
  if (navOpen.value && event.key === 'Tab') {
    const root = sidebarRef.value
    if (!root) return
    const focusable = Array.from(
      root.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])'),
    ).filter((element) => element.offsetParent !== null)
    if (!focusable.length) {
      event.preventDefault()
      return
    }
    const first = focusable[0]!
    const last = focusable[focusable.length - 1]!
    if (event.shiftKey && (document.activeElement === first || !root.contains(document.activeElement))) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && (document.activeElement === last || !root.contains(document.activeElement))) {
      event.preventDefault()
      first.focus()
    }
  }
}

async function logout() {
  if (loggingOut.value) return
  loggingOut.value = true
  try {
    clearRememberedRedirect()
    await session.logout()
    await router.replace('/login')
  } catch (error) {
    toast.error(errorMessage(error, '退出登录失败'))
  } finally {
    loggingOut.value = false
  }
}

watch(
  () => route.fullPath,
  () => closeNav(),
)

watch(isMobile, (mobile) => {
  if (!mobile) closeNav()
})

watch(
  () => route.query.denied,
  (denied) => {
    if (!denied) return
    toast.warning('当前账号无权访问该页面')
    const query = { ...route.query }
    delete query.denied
    void router.replace({ path: route.path, query })
  },
  { immediate: true },
)

watch(navOpen, (open) => {
  if (typeof document !== 'undefined') document.body.style.overflow = open && isMobile.value ? 'hidden' : ''
})

onMounted(async () => {
  document.addEventListener('keydown', onDocumentKeydown)
  try {
    await session.ensure()
  } catch {
    // The router guard handles redirection; the shell simply stays quiet.
  }
})

onBeforeUnmount(() => {
  document.removeEventListener('keydown', onDocumentKeydown)
  document.body.style.overflow = ''
})

const brandIcon: AppIconName = 'shield'
</script>

<template>
  <div class="app-shell" :class="{ 'nav-open': navOpen }">
    <a class="skip-link" href="#main-content">跳到主要内容</a>

    <aside
      id="app-sidebar"
      ref="sidebarRef"
      class="app-sidebar"
      aria-label="主导航"
      :inert="sidebarInert"
      :aria-hidden="sidebarInert ? 'true' : undefined"
    >
      <div class="sidebar-brand">
        <router-link to="/" class="brand-mark" aria-label="授权码平台首页">
          <AppIcon :name="brandIcon" />
        </router-link>
        <div class="brand-copy">
          <div class="brand-copy__line">
            <strong>授权码平台</strong>
            <span class="brand-version">v{{ appVersion }}</span>
          </div>
          <span v-if="isMirror" class="brand-mode"><AppIcon name="database" size="xs" />镜像模式</span>
        </div>
        <button type="button" class="icon-button sidebar-close" aria-label="关闭导航" @click="closeNav(true)">
          <AppIcon name="close" size="sm" />
        </button>
      </div>

      <nav class="sidebar-nav" aria-label="功能导航">
        <div v-for="section in sections" :key="section.label" class="nav-section">
          <p class="nav-section__label">{{ section.label }}</p>
          <router-link
            v-for="item in section.items"
            :key="item.path"
            :to="item.path"
            class="nav-link"
            :class="{ active: isActive(item.path) }"
            :aria-current="isActive(item.path) ? 'page' : undefined"
            @click="closeNav()"
          >
            <AppIcon :name="item.icon" />
            <span>{{ item.label }}</span>
          </router-link>
        </div>
      </nav>

      <div class="sidebar-footer">
        <div class="sidebar-account">
          <div class="avatar" aria-hidden="true">{{ (session.state.username || 'A').slice(0, 1).toUpperCase() }}</div>
          <div class="account-copy">
            <strong>{{ session.state.username || '管理员' }}</strong>
            <span>管理员</span>
          </div>
          <button
            type="button"
            class="icon-button"
            aria-label="退出登录"
            title="退出登录"
            :disabled="loggingOut"
            @click="logout"
          >
            <AppIcon name="logout" size="sm" />
          </button>
        </div>
      </div>
    </aside>

    <div class="sidebar-scrim" aria-hidden="true" @click="closeNav(true)" />

    <div class="app-main-wrap" :inert="mainInert ? true : undefined" :aria-hidden="mainInert ? 'true' : undefined">
      <div class="mobile-topbar" role="region" aria-label="移动端顶部栏">
        <button
          ref="menuButtonRef"
          type="button"
          class="icon-button"
          aria-label="打开导航"
          aria-controls="app-sidebar"
          :aria-expanded="navOpen"
          @click="openNav"
        >
          <AppIcon name="menu" size="md" />
        </button>
        <router-link to="/" class="mobile-brand" aria-label="授权码平台首页">
          <span class="brand-mark brand-mark--sm"><AppIcon :name="brandIcon" /></span>
          <strong>授权码平台</strong>
        </router-link>
        <span v-if="isMirror" class="brand-mode mobile-brand__mode">镜像模式</span>
      </div>

      <main id="main-content" class="app-main" tabindex="-1">
        <div class="page-container">
          <router-view v-slot="{ Component }">
            <transition name="page" mode="out-in">
              <component :is="Component" />
            </transition>
          </router-view>
        </div>
      </main>
    </div>
  </div>
</template>
