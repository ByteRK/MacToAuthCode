<script setup lang="ts">
import { nextTick, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import AppIcon from '../components/AppIcon.vue'
import { errorMessage } from '../api'
import { session } from '../stores/session'
import { clearRememberedRedirect, readRememberedRedirect, safeInternalPath } from '../utils/authRedirect'
import { clearRememberedLogin, readRememberedLogin, saveRememberedLogin } from '../utils/rememberedLogin'

const router = useRouter()
const route = useRoute()
const appVersion = __APP_VERSION__

const remembered = readRememberedLogin()
const form = reactive({ username: remembered?.username ?? '', password: remembered?.password ?? '' })
const rememberCredentials = ref(remembered !== null)
const fieldErrors = reactive({ username: '', password: '' })
const serverError = ref('')
const loading = ref(false)
const showPassword = ref(false)
const usernameInput = ref<{ focus: () => void } | null>(null)
const passwordInput = ref<{ focus: () => void } | null>(null)
const visibilityButton = ref<HTMLButtonElement | null>(null)

watch(rememberCredentials, (enabled) => {
  if (!enabled) clearRememberedLogin()
})

async function togglePasswordVisibility() {
  showPassword.value = !showPassword.value
  // Element Plus rebuilds part of the input when type flips between password/text; keep keyboard
  // focus on the visibility toggle so the next Tab lands on the remember option.
  await nextTick()
  visibilityButton.value?.focus()
}

/**
 * Only in-app absolute paths are accepted as a post-login destination.
 * Rejecting `//host` and `/\host` prevents protocol-relative open redirects.
 */
function safeRedirect(): string {
  return safeInternalPath(route.query.redirect) ?? readRememberedRedirect() ?? '/'
}

function clearFieldError(field: 'username' | 'password') {
  if (fieldErrors[field]) fieldErrors[field] = ''
  if (serverError.value) serverError.value = ''
}

function validate() {
  fieldErrors.username = form.username.trim() ? '' : '请输入管理员账号'
  fieldErrors.password = form.password ? '' : '请输入密码'
  return !fieldErrors.username && !fieldErrors.password
}

async function focusFirstInvalid() {
  await nextTick()
  if (fieldErrors.username) usernameInput.value?.focus()
  else if (fieldErrors.password) passwordInput.value?.focus()
}

async function submit() {
  if (loading.value) return
  serverError.value = ''
  if (!validate()) {
    await focusFirstInvalid()
    return
  }

  loading.value = true
  const username = form.username.trim()
  let signedIn = false
  try {
    await session.login(username, form.password)
    if (rememberCredentials.value) saveRememberedLogin(username, form.password)
    else clearRememberedLogin()
    signedIn = true
  } catch (error) {
    // 401 from the login endpoint is shown inline; the shared client only broadcasts
    // session expiry for protected APIs, so no global redirect is triggered here.
    serverError.value = errorMessage(error, '登录失败，请稍后重试')
    // Re-enable the inputs before moving focus back to the password field. Focusing while the
    // controls are still disabled (loading=true) drops focus onto <body> and makes retry harder.
    loading.value = false
    await nextTick()
    passwordInput.value?.focus()
  }

  if (!signedIn) return

  try {
    const destination = safeRedirect()
    clearRememberedRedirect()
    await router.replace(destination)
  } catch {
    serverError.value = '登录成功，但页面跳转失败，请重试'
  } finally {
    loading.value = false
  }
}

onMounted(async () => {
  await nextTick()
  usernameInput.value?.focus()
})
</script>

<template>
  <main class="login-page">
    <div class="login-shell">
      <section class="login-card" aria-labelledby="login-title">
        <div class="login-brand">
          <div class="login-brand__top">
            <span class="login-brand__mark" aria-hidden="true"><AppIcon name="shield" size="lg" /></span>
            <div class="login-brand__name">
              <strong>授权码平台</strong>
              <span>管理员控制台</span>
            </div>
          </div>

          <div class="login-brand__showcase" aria-hidden="true">
            <span class="login-brand__ring login-brand__ring--outer" />
            <span class="login-brand__ring login-brand__ring--inner" />
            <span class="login-brand__seal"><AppIcon name="key" size="xl" /></span>
            <span class="login-brand__orbit login-brand__orbit--a"><AppIcon name="shield" size="sm" /></span>
            <span class="login-brand__orbit login-brand__orbit--b"><AppIcon name="lock" size="sm" /></span>
            <span class="login-brand__orbit login-brand__orbit--c"><AppIcon name="database" size="sm" /></span>
          </div>

          <div class="login-brand__foot">
            <p class="login-brand__tagline">授权分发中枢</p>
            <span class="login-brand__version numeric">v{{ appVersion }}</span>
          </div>
        </div>

        <div class="login-panel">
          <header class="login-panel__head">
            <p class="login-eyebrow"><AppIcon name="lock" size="xs" />管理员登录</p>
            <h1 id="login-title">登录</h1>
          </header>

          <form class="login-form" data-testid="login-form" novalidate @submit.prevent="submit">
            <div
              v-if="serverError"
              class="inline-banner inline-banner--danger login-alert"
              role="alert"
              aria-live="assertive"
              data-testid="login-error"
            >
              <AppIcon name="error" size="sm" />
              <div class="inline-banner__body">{{ serverError }}</div>
            </div>

            <div class="login-field">
              <label class="field-label" for="login-username">管理员账号</label>
              <el-input
                id="login-username"
                ref="usernameInput"
                v-model="form.username"
                size="large"
                autocomplete="username"
                placeholder="请输入管理员账号"
                :disabled="loading"
                :aria-invalid="fieldErrors.username ? 'true' : undefined"
                :aria-describedby="fieldErrors.username ? 'login-username-error' : undefined"
                data-testid="login-username"
                @input="clearFieldError('username')"
              >
                <template #prefix><AppIcon name="userShield" size="sm" /></template>
              </el-input>
              <p v-if="fieldErrors.username" id="login-username-error" class="field-error" role="alert">
                {{ fieldErrors.username }}
              </p>
            </div>

            <div class="login-field">
              <label class="field-label" for="login-password">密码</label>
              <el-input
                id="login-password"
                ref="passwordInput"
                v-model="form.password"
                class="login-password-input"
                size="large"
                :type="showPassword ? 'text' : 'password'"
                autocomplete="current-password"
                placeholder="请输入密码"
                :disabled="loading"
                :aria-invalid="fieldErrors.password ? 'true' : undefined"
                :aria-describedby="fieldErrors.password ? 'login-password-error' : undefined"
                data-testid="login-password"
                @input="clearFieldError('password')"
              >
                <template #prefix><AppIcon name="key" size="sm" /></template>
                <template #suffix>
                  <button
                    ref="visibilityButton"
                    type="button"
                    class="login-eye"
                    :aria-label="showPassword ? '隐藏密码' : '显示密码'"
                    :aria-pressed="showPassword"
                    :title="showPassword ? '隐藏密码' : '显示密码'"
                    :disabled="loading"
                    @click="togglePasswordVisibility"
                  >
                    <AppIcon :name="showPassword ? 'eyeOff' : 'eye'" size="sm" />
                  </button>
                </template>
              </el-input>
              <p v-if="fieldErrors.password" id="login-password-error" class="field-error" role="alert">
                {{ fieldErrors.password }}
              </p>
            </div>

            <div class="login-remember">
              <el-checkbox
                v-model="rememberCredentials"
                class="login-remember__checkbox"
                :disabled="loading"
                data-testid="login-remember"
              >
                记住账号和密码
              </el-checkbox>
              <p class="login-remember__hint">仅保存在当前浏览器，下次自动填入；公用设备请勿勾选。</p>
            </div>

            <el-button
              class="login-submit"
              type="primary"
              size="large"
              native-type="submit"
              :loading="loading"
              :disabled="loading"
              data-testid="login-submit"
            >
              <AppIcon v-if="!loading" name="arrowRight" size="sm" />
              登录
            </el-button>
          </form>
        </div>
      </section>
    </div>
  </main>
</template>
