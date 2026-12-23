<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import AppIcon from '../components/AppIcon.vue'
import ConfirmDialog from '../components/ConfirmDialog.vue'
import ContentCard from '../components/ContentCard.vue'
import PageHeader from '../components/PageHeader.vue'
import type { AppIconName } from '../components/icons'
import { errorMessage, pidsApi, telnetApi } from '../api'
import type { PidOption, TelnetSettings, TelnetWriteInput } from '../api/types'
import { toast } from '../composables/useToast'
import { ensureServerTimeZone, formatTimeOfDay } from '../utils/time'

const STORAGE_KEY = 'auth-platform:telnet-writer-settings'
const ACTIVITY_LIMIT = 40
const DEFAULT_PORT = 23
const COMMON_INTERFACES = ['eth0', 'wlan0', 'usb0', 'br0', 'en0']
const REQUIRED_SLOTS = ['{{pid}}', '{{did}}', '{{license}}'] as const

interface TelnetForm {
  host: string
  port: number | undefined
  username: string
  password: string
  networkInterface: string
  pid: string
  targetPath: string
  template: string
}

const defaults: TelnetForm = {
  host: '',
  port: DEFAULT_PORT,
  username: 'root',
  password: '',
  networkInterface: 'eth0',
  pid: '',
  targetPath: '/etc/license.txt',
  template: 'pid={{pid}}\ndid={{did}}\nlicense={{license}}',
}

interface TelnetWriteResult {
  host?: string
  port?: number | string
  networkInterface?: string
  targetPath?: string
  pid?: string
  mac?: string
  did?: string
  license?: string
  mode?: string
  content?: string
  output?: string
}

type ConnectionState = 'idle' | 'checking' | 'connected' | 'failed' | 'stale' | 'rebooting'

type ActivityTone = 'info' | 'success' | 'warning' | 'error'
interface ActivityEntry {
  id: number
  time: string
  message: string
  tone: ActivityTone
}

interface RebootTarget extends TelnetSettings {
  label: string
}

const form = reactive<TelnetForm>({ ...defaults })
const touched = reactive({ host: false, port: false, networkInterface: false, targetPath: false })
const showPassword = ref(false)

const pids = ref<PidOption[]>([])
const pidsLoading = ref(false)
const pidsError = ref('')

const connectionState = ref<ConnectionState>('idle')
const connectionError = ref('')
const checkedEndpoint = ref('')
const connectedKey = ref('')
const checking = ref(false)
const writing = ref(false)
const writeError = ref('')
const lastResult = ref<TelnetWriteResult | null>(null)
const rebooting = ref(false)

const rebootDialog = ref(false)
const rebootTarget = ref<RebootTarget | null>(null)
const rebootError = ref('')

const activity = ref<ActivityEntry[]>([])
let activitySeq = 0
let alive = true
let checkSeq = 0

function appendActivity(message: string, tone: ActivityTone = 'info') {
  activity.value.unshift({ id: ++activitySeq, time: formatTimeOfDay(), message, tone })
  // Keep only the most recent entries; the password never enters this list.
  if (activity.value.length > ACTIVITY_LIMIT) activity.value.splice(ACTIVITY_LIMIT)
}

/* -------------------------------------------------------------------------- */
/* Settings persistence (explicit field whitelist; password is persisted too)  */
/* -------------------------------------------------------------------------- */

function restore() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return
    const saved: unknown = JSON.parse(raw)
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return
    const data = saved as Record<string, unknown>
    const text = (key: 'host' | 'username' | 'password' | 'networkInterface' | 'pid' | 'targetPath' | 'template') =>
      typeof data[key] === 'string' ? (data[key] as string) : defaults[key]
    form.host = text('host')
    form.username = text('username')
    form.password = text('password')
    form.networkInterface = text('networkInterface') || defaults.networkInterface
    form.pid = text('pid')
    form.targetPath = text('targetPath') || defaults.targetPath
    form.template = text('template') || defaults.template
    const savedPort = data.port
    if (typeof savedPort === 'number' && Number.isInteger(savedPort) && savedPort >= 1 && savedPort <= 65535) {
      form.port = savedPort
    } else if (typeof savedPort === 'string' && /^\d+$/.test(savedPort)) {
      const parsed = Number(savedPort)
      if (parsed >= 1 && parsed <= 65535) form.port = parsed
    }
  } catch {
    // Private browsing or blocked storage: keep the in-memory defaults.
  }
}

watch(
  form,
  (value) => {
    try {
      const port = currentPort()
      const payload: TelnetForm = {
        host: value.host,
        port: port ?? DEFAULT_PORT,
        username: value.username,
        password: value.password,
        networkInterface: value.networkInterface,
        pid: value.pid,
        targetPath: value.targetPath,
        template: value.template,
      }
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload))
    } catch {
      // Persisting settings is best-effort; the page keeps working without storage.
    }
  },
  { deep: true },
)

/* -------------------------------------------------------------------------- */
/* PID options                                                                */
/* -------------------------------------------------------------------------- */

async function loadPids() {
  if (pidsLoading.value) return
  pidsLoading.value = true
  pidsError.value = ''
  try {
    const data = await pidsApi.options()
    if (!alive) return
    pids.value = Array.isArray(data) ? data : []
    if (pids.value.length) {
      if (!form.pid || !pids.value.some((item) => item.pid === form.pid)) form.pid = pids.value[0]!.pid
    } else {
      form.pid = ''
    }
  } catch (error) {
    if (!alive) return
    pidsError.value = errorMessage(error, 'PID 列表加载失败')
  } finally {
    if (alive) pidsLoading.value = false
  }
}

/* -------------------------------------------------------------------------- */
/* Connection parameters & validation                                         */
/* -------------------------------------------------------------------------- */

function currentPort(): number | undefined {
  const value = form.port
  if (typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 65535) return value
  return undefined
}

const portValid = computed(() => currentPort() !== undefined)

function settingsSnapshot(): TelnetSettings | null {
  const host = form.host.trim()
  const port = currentPort()
  if (!host || port === undefined) return null
  return { host, port, username: form.username, password: form.password }
}

function configKey(settings: TelnetSettings) {
  return JSON.stringify([settings.host, settings.port, settings.username, settings.password])
}

const connected = computed(() => {
  if (connectionState.value !== 'connected') return false
  const snapshot = settingsSnapshot()
  return Boolean(snapshot) && configKey(snapshot!) === connectedKey.value
})

const formLocked = computed(() => checking.value || writing.value || rebooting.value)

// Changing any connection parameter invalidates the verified session immediately.
watch(
  () => [form.host, form.port, form.username, form.password] as const,
  () => {
    if (connectionState.value === 'idle' || connectionState.value === 'stale') return
    checkSeq += 1
    connectionState.value = 'stale'
    connectionError.value = '连接参数已变化，请重新检测'
    checkedEndpoint.value = ''
    connectedKey.value = ''
  },
)

const interfaceValid = computed(() => /^[A-Za-z0-9_.:-]{1,64}$/.test(form.networkInterface.trim()))
const pathValid = computed(() => {
  const value = form.targetPath.trim()
  return value.startsWith('/') && !value.includes('\0') && !/[\r\n]/.test(value)
})
const missingSlots = computed(() => REQUIRED_SLOTS.filter((slot) => !form.template.includes(slot)))
const templateError = computed(() => {
  if (!form.template.trim()) return '请填写文本格式模板'
  if (missingSlots.value.length) return `模板缺少槽位：${missingSlots.value.join('、')}`
  return ''
})

const connection = computed<{
  icon: AppIconName
  tone: 'success' | 'warning' | 'danger' | 'info' | 'neutral'
  title: string
  detail: string
}>(() => {
  switch (connectionState.value) {
    case 'checking':
      return {
        icon: 'spinner',
        tone: 'info',
        title: '正在检测连接',
        detail: settingsSnapshot() ? `${form.host.trim()}:${form.port}` : '正在连接设备',
      }
    case 'connected':
      return {
        icon: 'plug',
        tone: 'success',
        title: '设备已连接',
        detail: checkedEndpoint.value || `${form.host.trim()}:${form.port ?? '—'}`,
      }
    case 'failed':
      return {
        icon: 'error',
        tone: 'danger',
        title: '连接失败',
        detail: connectionError.value || '请检查连接参数后重试',
      }
    case 'stale':
      return { icon: 'warning', tone: 'warning', title: '连接参数已变更', detail: '请重新检测连接' }
    case 'rebooting':
      return {
        icon: 'power',
        tone: 'warning',
        title: '设备正在重启',
        detail: checkedEndpoint.value ? `${checkedEndpoint.value} · 请稍后重新检测` : '请稍后重新检测连接',
      }
    default:
      return {
        icon: 'wifiSlash',
        tone: 'neutral',
        title: '尚未检测连接',
        detail: form.host.trim() ? `${form.host.trim()}:${form.port ?? '—'}` : '填写连接参数后检测连接',
      }
  }
})

const checkBlockedReason = computed(() => {
  if (writing.value) return '正在写入授权文件，请稍候'
  if (rebooting.value) return '设备正在重启'
  if (!form.host.trim()) return '请填写设备 IP 地址或主机名'
  if (!portValid.value) return '端口需为 1–65535 的整数'
  return ''
})

const canCheck = computed(() => !checkBlockedReason.value && !checking.value)

const writeBlockedReason = computed(() => {
  if (rebooting.value) return '设备正在重启'
  if (checking.value) return '正在检测连接，请稍候'
  if (!form.host.trim()) return '请填写设备 IP 地址或主机名'
  if (!portValid.value) return '端口需为 1–65535 的整数'
  if (!connected.value) {
    if (connectionState.value === 'failed') return '连接失败，请先重新检测连接'
    if (connectionState.value === 'stale' || connectionState.value === 'connected') return '连接参数已变化，请重新检测连接'
    if (connectionState.value === 'rebooting') return '设备正在重启，请稍后重新检测连接'
    return '请先检测并确认连接'
  }
  if (!form.pid) return '请选择 PID'
  if (!form.networkInterface.trim()) return '请填写网卡名称'
  if (!interfaceValid.value) return '网卡名称格式不正确'
  if (!form.targetPath.trim()) return '请填写设备端文件路径'
  if (!pathValid.value) return '文件路径必须是设备端完整绝对路径'
  if (!form.template.trim()) return '请填写文本格式模板'
  if (missingSlots.value.length) return `模板缺少槽位：${missingSlots.value.join('、')}`
  return ''
})

const writeButtonTitle = computed(() => (writing.value ? '正在写入授权文件…' : writeBlockedReason.value || '写入授权文件'))

const rebootBlockedReason = computed(() => {
  if (rebooting.value) return '设备正在重启'
  if (writing.value) return '正在写入授权文件，请稍候'
  if (checking.value) return '正在检测连接，请稍候'
  if (!connected.value) return '请先检测并确认连接'
  return ''
})

/* -------------------------------------------------------------------------- */
/* Connection check                                                           */
/* -------------------------------------------------------------------------- */

async function checkConnection() {
  if (!canCheck.value) return
  const snapshot = settingsSnapshot()
  if (!snapshot) return
  const key = configKey(snapshot)
  const seq = ++checkSeq
  checking.value = true
  connectionState.value = 'checking'
  connectionError.value = ''
  checkedEndpoint.value = ''
  connectedKey.value = ''
  appendActivity(`正在连接 ${snapshot.host}:${snapshot.port}`, 'info')
  try {
    const result = await telnetApi.check(snapshot)
    if (!alive || seq !== checkSeq) return
    const current = settingsSnapshot()
    if (!current || configKey(current) !== key) {
      connectionState.value = 'stale'
      connectionError.value = '连接参数已变化，请重新检测'
      return
    }
    if (!result?.connected) throw new Error('设备未确认连接')
    checkedEndpoint.value = `${result.host ?? snapshot.host}:${result.port ?? snapshot.port}`
    connectedKey.value = key
    connectionState.value = 'connected'
    appendActivity('Telnet 登录成功', 'success')
    toast.success('Telnet 连接成功')
  } catch (error) {
    if (!alive || seq !== checkSeq) return
    const current = settingsSnapshot()
    if (!current || configKey(current) !== key) {
      connectionState.value = 'stale'
      connectionError.value = '连接参数已变化，请重新检测'
      return
    }
    // Server error text is shown verbatim; it never contains the password.
    const message = errorMessage(error, 'Telnet 连接失败')
    connectionState.value = 'failed'
    connectionError.value = message
    appendActivity(`连接失败：${message}`, 'error')
    toast.error(message)
  } finally {
    if (alive && seq === checkSeq) checking.value = false
  }
}

/* -------------------------------------------------------------------------- */
/* Write and reboot                                                           */
/* -------------------------------------------------------------------------- */

// Hardware writes and reboots are triggered only by explicit buttons: pressing Enter in a
// field (especially the template textarea) must never start a write.
function ignoreSubmit() {}

async function writeAuthorization() {
  if (writing.value || writeBlockedReason.value) return
  const snapshot = settingsSnapshot()
  if (!snapshot || !connected.value || configKey(snapshot) !== connectedKey.value) {
    connectionState.value = 'stale'
    connectionError.value = '连接参数已变化，请重新检测'
    return
  }
  const input: TelnetWriteInput = {
    ...snapshot,
    pid: form.pid,
    networkInterface: form.networkInterface.trim(),
    targetPath: form.targetPath.trim(),
    template: form.template,
  }
  writing.value = true
  writeError.value = ''
  lastResult.value = null
  appendActivity(`开始写入：${snapshot.host}:${snapshot.port}，PID ${input.pid}，网卡 ${input.networkInterface}`, 'info')
  try {
    const result = await telnetApi.write(input)
    if (!alive) return
    lastResult.value = result
    appendActivity(
      `授权分配完成：PID=${result.pid || input.pid}，MAC=${result.mac || '—'}，DID=${result.did || '—'}`,
      'success',
    )
    appendActivity(
      `已写入 ${result.targetPath || input.targetPath}${result.output ? `；同步输出：${result.output}` : ''}`,
      'success',
    )
    toast.success('授权文件写入成功')
  } catch (error) {
    if (!alive) return
    // The server keeps the allocation when write/sync fails; surface its message verbatim.
    const message = errorMessage(error, '授权文件写入失败')
    writeError.value = message
    appendActivity(`写入失败：${message}`, 'error')
    toast.error(message)
  } finally {
    writing.value = false
  }
}

function askReboot() {
  if (rebootBlockedReason.value) return
  const snapshot = settingsSnapshot()
  if (!snapshot || !connected.value) return
  // Snapshot includes the password only in memory for the API call; it is never displayed or logged.
  rebootTarget.value = { ...snapshot, label: `${snapshot.host}:${snapshot.port}` }
  rebootError.value = ''
  rebootDialog.value = true
}

function closeReboot() {
  if (rebooting.value) return
  rebootDialog.value = false
}

async function confirmReboot() {
  const target = rebootTarget.value
  if (!target || rebooting.value) return
  const settings: TelnetSettings = {
    host: target.host,
    port: target.port,
    username: target.username,
    password: target.password,
  }
  rebooting.value = true
  rebootError.value = ''
  try {
    await telnetApi.reboot(settings)
    if (!alive) return
    rebootDialog.value = false
    appendActivity(`已向设备 ${target.label} 发送重启命令`, 'warning')
    toast.success('设备正在重启')
    // A successful reboot drops the Telnet session; require a fresh connection check.
    checkSeq += 1
    connectedKey.value = ''
    connectionError.value = ''
    checkedEndpoint.value = target.label
    connectionState.value = 'rebooting'
  } catch (error) {
    if (!alive) return
    const message = errorMessage(error, '设备重启失败')
    rebootError.value = message
    appendActivity(`设备重启失败：${message}`, 'error')
    toast.error(message)
  } finally {
    if (alive) rebooting.value = false
  }
}

onMounted(async () => {
  restore()
  void ensureServerTimeZone()
  await loadPids()
})

onBeforeUnmount(() => {
  alive = false
  checkSeq += 1
})
</script>

<template>
  <div class="writer-page telnet-page">
    <PageHeader title="Telnet 授权写入">
      <template #actions>
        <el-button
          type="danger"
          plain
          :loading="rebooting"
          :disabled="Boolean(rebootBlockedReason)"
          :title="rebootBlockedReason || '重启所选 Telnet 设备'"
          data-testid="telnet-reboot"
          @click="askReboot"
        >
          <AppIcon v-if="!rebooting" name="power" size="sm" />重启设备
        </el-button>
        <el-button
          :loading="checking"
          :disabled="!canCheck"
          :title="checkBlockedReason || '检测 Telnet 连接'"
          data-testid="telnet-check"
          @click="checkConnection"
        >
          <AppIcon v-if="!checking" name="plug" size="sm" />检测连接
        </el-button>
      </template>
    </PageHeader>

    <div class="writer-grid">
      <ContentCard title="连接与写入设置" class="writer-form-card">
        <el-form class="writer-form" label-position="top" @submit.prevent="ignoreSubmit">
          <div class="form-grid">
            <div class="field-stack">
              <label class="field-label" for="telnet-host">设备 IP 地址</label>
              <el-input
                id="telnet-host"
                v-model="form.host"
                :disabled="formLocked"
                placeholder="例如 192.168.1.20"
                autocomplete="off"
                spellcheck="false"
                aria-label="设备 IP 地址"
                data-testid="telnet-host"
                @blur="touched.host = true"
              >
                <template #prefix><AppIcon name="server" size="sm" /></template>
              </el-input>
              <p v-if="touched.host && !form.host.trim()" class="field-error" role="alert">请输入设备 IP 地址或主机名</p>
            </div>

            <div class="field-stack">
              <label class="field-label" for="telnet-port">Telnet 端口</label>
              <el-input-number
                id="telnet-port"
                v-model="form.port"
                class="writer-number-input"
                :min="1"
                :max="65535"
                :step="1"
                :precision="0"
                :controls="false"
                :disabled="formLocked"
                aria-label="Telnet 端口"
                data-testid="telnet-port"
                @blur="touched.port = true"
              />
              <p v-if="touched.port && !portValid" class="field-error" role="alert">端口需为 1–65535 的整数</p>
              <p v-else class="field-hint">1–65535，默认 23。</p>
            </div>

            <div class="field-stack">
              <label class="field-label" for="telnet-username">用户名（可留空）</label>
              <el-input
                id="telnet-username"
                v-model="form.username"
                :disabled="formLocked"
                autocomplete="username"
                placeholder="可留空"
                aria-label="用户名（可留空）"
                data-testid="telnet-username"
              >
                <template #prefix><AppIcon name="userShield" size="sm" /></template>
              </el-input>
            </div>

            <div class="field-stack">
              <label class="field-label" for="telnet-password">密码（可留空）</label>
              <el-input
                id="telnet-password"
                v-model="form.password"
                class="writer-password-input"
                :type="showPassword ? 'text' : 'password'"
                autocomplete="current-password"
                :disabled="formLocked"
                placeholder="可留空"
                aria-label="密码（可留空）"
                data-testid="telnet-password"
              >
                <template #prefix><AppIcon name="lock" size="sm" /></template>
                <template #suffix>
                  <button
                    type="button"
                    class="writer-eye"
                    :aria-label="showPassword ? '隐藏密码' : '显示密码'"
                    :aria-pressed="showPassword"
                    :title="showPassword ? '隐藏密码' : '显示密码'"
                    @click="showPassword = !showPassword"
                  >
                    <AppIcon :name="showPassword ? 'eyeOff' : 'eye'" size="sm" />
                  </button>
                </template>
              </el-input>
            </div>

            <div class="field-stack">
              <label class="field-label" for="telnet-pid">PID</label>
              <el-select
                id="telnet-pid"
                v-model="form.pid"
                filterable
                :loading="pidsLoading"
                :disabled="formLocked || pidsLoading"
                placeholder="选择 PID"
                aria-label="PID"
                data-testid="telnet-pid"
              >
                <el-option
                  v-for="item in pids"
                  :key="item.pid"
                  :label="item.remark ? `${item.pid} · ${item.remark}` : item.pid"
                  :value="item.pid"
                />
              </el-select>
              <div v-if="pidsError" class="inline-banner inline-banner--warning writer-field-banner" role="alert">
                <AppIcon name="warning" size="sm" />
                <div class="inline-banner__body">PID 列表加载失败：{{ pidsError }}</div>
                <div class="inline-banner__actions">
                  <button type="button" class="row-action row-action--accent" :disabled="pidsLoading" @click="loadPids">
                    <AppIcon name="refresh" size="xs" :spin="pidsLoading" />重试
                  </button>
                </div>
              </div>
              <p v-else-if="!pids.length && !pidsLoading" class="field-hint">暂无可选 PID，请先导入授权码。</p>
            </div>

            <div class="field-stack">
              <label class="field-label" for="telnet-interface">网卡名称</label>
              <el-select
                id="telnet-interface"
                v-model="form.networkInterface"
                filterable
                allow-create
                default-first-option
                :disabled="formLocked"
                placeholder="选择或输入网卡名称"
                aria-label="网卡名称"
                data-testid="telnet-interface"
                @blur="touched.networkInterface = true"
              >
                <el-option v-for="item in COMMON_INTERFACES" :key="item" :value="item" :label="item" />
              </el-select>
              <p v-if="touched.networkInterface && !interfaceValid" class="field-error" role="alert">
                {{ !form.networkInterface.trim() ? '请填写网卡名称' : '网卡名称格式不正确' }}
              </p>
              <p v-else class="field-hint">可从常用项选择，也可输入自定义网卡名称。</p>
            </div>

            <div class="field-stack writer-span-2">
              <label class="field-label" for="telnet-path">设备端文件路径</label>
              <el-input
                id="telnet-path"
                v-model="form.targetPath"
                class="writer-mono-input"
                :disabled="formLocked"
                placeholder="/etc/license.txt"
                autocomplete="off"
                spellcheck="false"
                aria-label="设备端文件路径"
                data-testid="telnet-path"
                @blur="touched.targetPath = true"
              >
                <template #prefix><AppIcon name="file" size="sm" /></template>
              </el-input>
              <p v-if="touched.targetPath && !pathValid" class="field-error" role="alert">
                {{ !form.targetPath.trim() ? '请填写设备端文件路径' : '文件路径必须是设备端完整绝对路径' }}
              </p>
              <p v-else class="field-hint">设备端完整绝对路径，以 / 开头。</p>
            </div>
          </div>

          <div class="field-stack writer-template-field">
            <label class="field-label" for="telnet-template">文本格式模板</label>
            <el-input
              id="telnet-template"
              v-model="form.template"
              class="is-code-input writer-template"
              type="textarea"
              :rows="8"
              :disabled="formLocked"
              resize="vertical"
              spellcheck="false"
              placeholder="必须包含 {{pid}}、{{did}}、{{license}}"
              aria-label="文本格式模板"
              :aria-invalid="templateError ? 'true' : undefined"
              :aria-describedby="templateError ? 'telnet-template-error' : 'telnet-slot-help'"
              data-testid="telnet-template"
            />
            <div id="telnet-slot-help" class="slot-help">
              <span class="slot-help__label">可用槽位</span>
              <code v-pre>{{pid}}</code>
              <code v-pre>{{did}}</code>
              <code v-pre>{{license}}</code>
            </div>
            <p v-if="templateError" id="telnet-template-error" class="field-error" role="alert">{{ templateError }}</p>
          </div>

          <div v-if="writeError" class="inline-banner inline-banner--danger writer-write-error" role="alert" data-testid="telnet-write-error">
            <AppIcon name="error" size="sm" />
            <div class="inline-banner__body">{{ writeError }}</div>
          </div>

          <div class="writer-submit">
            <el-button
              type="primary"
              size="large"
              class="writer-submit__button"
              :loading="writing"
              :disabled="Boolean(writeBlockedReason) || writing"
              :title="writeButtonTitle"
              data-testid="telnet-write"
              @click="writeAuthorization"
            >
              <AppIcon v-if="!writing" name="upload" size="sm" />写入授权文件
            </el-button>
            <p v-if="writeBlockedReason && !writing" class="field-hint writer-submit__hint">{{ writeBlockedReason }}</p>
            <p v-else class="field-hint writer-submit__hint">写入即分配授权码；若写入失败，授权码保持已分配状态。</p>
          </div>
        </el-form>

        <div v-if="lastResult" class="writer-result" role="status" data-testid="telnet-result">
          <div class="writer-result__head">
            <span class="writer-result__icon"><AppIcon name="success" size="sm" /></span>
            <strong>授权文件写入成功</strong>
            <span class="writer-result__path mono" :title="lastResult.targetPath">{{ lastResult.targetPath || '—' }}</span>
          </div>
          <dl class="writer-result__grid">
            <div>
              <dt>DID</dt>
              <dd class="mono">{{ lastResult.did || '—' }}</dd>
            </div>
            <div>
              <dt>MAC</dt>
              <dd class="mono">{{ lastResult.mac || '—' }}</dd>
            </div>
            <div class="writer-result__item--wide">
              <dt>路径</dt>
              <dd class="mono">{{ lastResult.targetPath || '—' }}</dd>
            </div>
            <div class="writer-result__item--wide">
              <dt>同步输出</dt>
              <dd class="mono">{{ lastResult.output || '—' }}</dd>
            </div>
          </dl>
        </div>
      </ContentCard>

      <div class="writer-side">
        <ContentCard title="连接状态" class="writer-connection-card">
          <template #actions>
            <span class="writer-poll-note"><AppIcon name="clock" size="xs" />手动检测</span>
          </template>

          <div class="writer-connection" :class="`writer-connection--${connection.tone}`" role="status">
            <span class="writer-connection__icon">
              <AppIcon :name="connection.icon" size="lg" :spin="connection.icon === 'spinner'" />
            </span>
            <div class="writer-connection__copy">
              <strong>{{ connection.title }}</strong>
              <span>{{ connection.detail }}</span>
            </div>
          </div>

          <div class="writer-endpoint">
            <span class="writer-endpoint__label">目标</span>
            <code class="writer-endpoint__value mono">{{ form.host.trim() ? `${form.host.trim()}:${form.port ?? '—'}` : '尚未填写主机' }}</code>
            <span v-if="form.host.trim() && form.username.trim()" class="writer-endpoint__user">
              <AppIcon name="userShield" size="xs" />{{ form.username.trim() }}
            </span>
          </div>

          <p class="writer-card-note">每次写入前会重新连接设备并读取网卡 MAC。</p>
        </ContentCard>

        <ContentCard title="活动记录" class="writer-activity-card">
          <template #actions>
            <span class="writer-activity-count numeric">{{ activity.length }} 条</span>
          </template>
          <div class="writer-activity" aria-live="polite">
            <ol v-if="activity.length" class="activity-list" data-testid="telnet-activity">
              <li
                v-for="entry in activity"
                :key="entry.id"
                class="activity-item"
                :class="`activity-item--${entry.tone}`"
              >
                <span class="activity-item__dot" aria-hidden="true" />
                <time class="activity-item__time numeric">{{ entry.time }}</time>
                <span class="activity-item__message">{{ entry.message }}</span>
              </li>
            </ol>
            <div v-else class="activity-empty">
              <span class="activity-empty__icon"><AppIcon name="list" size="lg" /></span>
              <strong>暂无活动记录</strong>
              <span>连接检测、写入与重启结果会显示在这里。</span>
            </div>
          </div>
        </ContentCard>
      </div>
    </div>

    <ConfirmDialog
      v-model="rebootDialog"

      title="重启 Telnet 设备"
      description="设备会暂时断开连接"
      tone="warning"
      icon="power"
      confirm-text="确认重启"
      cancel-text="取消"
      :loading="rebooting"
      :confirm-disabled="rebooting"
      width="440px"
      @confirm="confirmReboot"
    >
      <p v-if="rebootTarget">
        将重启 Telnet 设备 <strong class="mono">{{ rebootTarget.label }}</strong>，重启后连接会断开，需要重新检测连接。
      </p>
      <div v-if="rebootError" class="inline-banner inline-banner--danger writer-confirm-error" role="alert">
        <AppIcon name="error" size="sm" />
        <div class="inline-banner__body">{{ rebootError }}</div>
      </div>
    </ConfirmDialog>
  </div>
</template>
