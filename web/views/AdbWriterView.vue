<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import AppIcon from '../components/AppIcon.vue'
import ConfirmDialog from '../components/ConfirmDialog.vue'
import ContentCard from '../components/ContentCard.vue'
import PageHeader from '../components/PageHeader.vue'
import type { AppIconName } from '../components/icons'
import { adbApi, errorMessage, pidsApi } from '../api'
import type { AdbDevice, AdbWriteResult, PidOption } from '../api/types'
import { useAutoRefresh } from '../composables/useAutoRefresh'
import { toast } from '../composables/useToast'
import { ensureServerTimeZone, formatTimeOfDay } from '../utils/time'

const STORAGE_KEY = 'auth-platform:adb-writer-settings'
const ACTIVITY_LIMIT = 40
const COMMON_INTERFACES = ['wlan0', 'eth0', 'usb0', 'rndis0', 'en0']
const REQUIRED_SLOTS = ['{{pid}}', '{{did}}', '{{license}}'] as const
const PLATFORM_TOOLS_URL = 'https://developer.android.com/tools/releases/platform-tools'

interface AdbForm {
  pid: string
  serial: string
  networkInterface: string
  targetPath: string
  template: string
}

const defaults: AdbForm = {
  pid: '',
  serial: '',
  networkInterface: 'wlan0',
  targetPath: '/sdcard/license.txt',
  template: 'pid={{pid}}\ndid={{did}}\nlicense={{license}}',
}

type ActivityTone = 'info' | 'success' | 'warning' | 'error'
interface ActivityEntry {
  id: number
  time: string
  message: string
  tone: ActivityTone
}

const form = reactive<AdbForm>({ ...defaults })
const touched = reactive({ networkInterface: false, targetPath: false })

const devices = ref<AdbDevice[]>([])
const pids = ref<PidOption[]>([])
const adbInstalled = ref(true)
const deviceError = ref('')
const deviceCheckFailed = ref(false)
const checking = ref(false)
const checkedOnce = ref(false)
const manualChecking = ref(false)
const pidsLoading = ref(false)
const pidsError = ref('')

const writing = ref(false)
const writeError = ref('')
const lastResult = ref<AdbWriteResult | null>(null)

const rebootDialog = ref(false)
const rebootTargetSerial = ref('')
const rebootError = ref('')
const rebooting = ref(false)

const activity = ref<ActivityEntry[]>([])
let activitySeq = 0
let alive = true
let checkInFlight: Promise<void> | null = null

function appendActivity(message: string, tone: ActivityTone = 'info') {
  activity.value.unshift({ id: ++activitySeq, time: formatTimeOfDay(), message, tone })
  // Keep only the most recent entries so a long-lived page never grows without bound.
  if (activity.value.length > ACTIVITY_LIMIT) activity.value.splice(ACTIVITY_LIMIT)
}

/* -------------------------------------------------------------------------- */
/* Settings persistence (explicit field whitelist; storage may be unavailable) */
/* -------------------------------------------------------------------------- */

function restore() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return
    const saved: unknown = JSON.parse(raw)
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return
    const data = saved as Record<string, unknown>
    const text = (key: keyof AdbForm) => (typeof data[key] === 'string' ? (data[key] as string) : defaults[key])
    form.pid = text('pid')
    form.serial = text('serial')
    form.networkInterface = text('networkInterface') || defaults.networkInterface
    form.targetPath = text('targetPath') || defaults.targetPath
    form.template = text('template') || defaults.template
  } catch {
    // Private browsing or blocked storage: keep the in-memory defaults.
  }
}

watch(
  form,
  (value) => {
    try {
      const payload: AdbForm = {
        pid: value.pid,
        serial: value.serial,
        networkInterface: value.networkInterface,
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
/* ADB device detection (auto every 3s, pauses while writing / rebooting)     */
/* -------------------------------------------------------------------------- */

const selectedDevice = computed(() => devices.value.find((device) => device.serial === form.serial))
const formLocked = computed(() => writing.value || rebooting.value)

function reconcileSelection() {
  if (form.serial && !devices.value.some((device) => device.serial === form.serial)) form.serial = ''
  if (!form.serial) {
    const firstReady = devices.value.find((device) => device.ready)
    if (firstReady) form.serial = firstReady.serial
  }
}

async function runDeviceCheck(source: 'auto' | 'manual'): Promise<void> {
  if (checkInFlight) return checkInFlight
  checking.value = true
  checkInFlight = (async () => {
    try {
      const state = await adbApi.devices()
      if (!alive) return
      adbInstalled.value = state.installed !== false
      devices.value = Array.isArray(state.devices) ? state.devices : []
      deviceError.value = typeof state.error === 'string' ? state.error : ''
      deviceCheckFailed.value = false
      reconcileSelection()
      if (source === 'manual') {
        if (!adbInstalled.value) {
          appendActivity(`设备检测：${deviceError.value || '运行环境未安装 ADB'}`, 'warning')
          toast.warning(deviceError.value || '运行环境未安装 ADB')
        } else if (deviceError.value) {
          appendActivity(`设备检测异常：${deviceError.value}`, 'error')
          toast.error(deviceError.value)
        } else if (devices.value.length) {
          appendActivity(`检测到 ${devices.value.length} 台 ADB 设备`, 'info')
        } else {
          appendActivity('未发现已连接的 ADB 设备', 'info')
        }
      }
    } catch (error) {
      if (!alive) return
      deviceCheckFailed.value = true
      deviceError.value = errorMessage(error, 'ADB 设备检测失败')
      if (source === 'manual') {
        appendActivity(`设备检测失败：${deviceError.value}`, 'error')
        toast.error(deviceError.value)
      }
    } finally {
      checking.value = false
      checkedOnce.value = true
      checkInFlight = null
    }
  })()
  return checkInFlight
}

async function refreshDevices() {
  if (manualChecking.value) return
  manualChecking.value = true
  try {
    if (checkInFlight) await checkInFlight
    await runDeviceCheck('manual')
    markRun()
  } finally {
    manualChecking.value = false
  }
}

// The shared timer ticks on a fixed interval while `lastRun` is stamped after a request settles,
// so the throttle must stay below the interval or every other tick would be skipped.
const { markRun } = useAutoRefresh(() => runDeviceCheck('auto'), 3000, {
  pause: () => writing.value || rebooting.value,
  throttleMs: 1500,
})

/* -------------------------------------------------------------------------- */
/* Validation                                                                 */
/* -------------------------------------------------------------------------- */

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

const writeBlockedReason = computed(() => {
  if (!adbInstalled.value) return '运行环境未安装 ADB，无法写入'
  if (deviceCheckFailed.value) return '设备检测失败，请刷新设备后重试'
  if (deviceError.value) return 'ADB 设备状态异常，请刷新设备后重试'
  if (rebooting.value) return '设备正在重启'
  if (!form.pid) return '请选择 PID'
  if (!form.serial) return '请选择已连接的 ADB 设备'
  const device = selectedDevice.value
  if (!device) return '所选 ADB 设备已断开，请重新选择'
  if (!device.ready) return '所选 ADB 设备未就绪或未授权'
  if (!form.networkInterface.trim()) return '请填写网卡名称'
  if (!interfaceValid.value) return '网卡名称格式不正确'
  if (!form.targetPath.trim()) return '请填写推送路径'
  if (!pathValid.value) return '推送路径必须是设备端完整绝对路径'
  if (!form.template.trim()) return '请填写文本格式模板'
  if (missingSlots.value.length) return `模板缺少槽位：${missingSlots.value.join('、')}`
  return ''
})

const writeButtonTitle = computed(() => (writing.value ? '正在写入授权文件…' : writeBlockedReason.value || '写入授权文件'))

const rebootBlockedReason = computed(() => {
  if (rebooting.value) return '设备正在重启'
  if (writing.value) return '正在写入授权文件，请稍候'
  if (!adbInstalled.value) return '运行环境未安装 ADB'
  if (deviceCheckFailed.value) return '设备检测失败，请刷新设备后重试'
  if (deviceError.value) return 'ADB 设备状态异常，请刷新设备后重试'
  if (!selectedDevice.value) return '请先选择 ADB 设备'
  if (!selectedDevice.value.ready) return '所选设备未就绪'
  return ''
})

const connection = computed<{ icon: AppIconName; tone: 'success' | 'warning' | 'danger' | 'info' | 'neutral'; title: string; detail: string }>(() => {
  if (!checkedOnce.value && !deviceCheckFailed.value) {
    return { icon: 'spinner', tone: 'info', title: '正在检测设备', detail: '每 3 秒自动检测 ADB 设备' }
  }
  if (deviceCheckFailed.value) {
    return { icon: 'error', tone: 'danger', title: '设备检测失败', detail: deviceError.value || '请检查服务状态后刷新设备' }
  }
  if (!adbInstalled.value) {
    return { icon: 'warning', tone: 'danger', title: 'ADB 未安装', detail: deviceError.value || '运行环境未找到 adb 命令' }
  }
  if (deviceError.value) {
    return { icon: 'warning', tone: 'warning', title: '设备检测异常', detail: deviceError.value }
  }
  const device = selectedDevice.value
  if (device?.ready) {
    return {
      icon: 'plug',
      tone: 'success',
      title: '设备已连接',
      detail: `${device.model || device.product || 'Android 设备'} · ${device.serial}`,
    }
  }
  if (devices.value.length) {
    return {
      icon: 'warning',
      tone: 'warning',
      title: '设备未就绪',
      detail: device ? `设备 ${device.serial} 状态：${device.state || '未授权'}` : '请选择设备并允许 USB 调试授权',
    }
  }
  return { icon: 'wifiSlash', tone: 'neutral', title: '未连接设备', detail: '请连接设备并允许 USB 调试授权' }
})

/* -------------------------------------------------------------------------- */
/* Write, reboot and device selection                                         */
/* -------------------------------------------------------------------------- */

// Hardware writes and reboots are triggered only by explicit buttons: pressing Enter in a
// field (especially the template textarea) must never start a write.
function ignoreSubmit() {}

function selectDevice(device: AdbDevice) {
  if (!device.ready || formLocked.value) return
  form.serial = device.serial
}

async function writeAuthorization() {
  if (writing.value || writeBlockedReason.value) return
  const snapshot = {
    serial: form.serial,
    pid: form.pid,
    networkInterface: form.networkInterface.trim(),
    targetPath: form.targetPath.trim(),
    template: form.template,
  }
  writing.value = true
  writeError.value = ''
  lastResult.value = null
  appendActivity(`开始写入：设备 ${snapshot.serial}，PID ${snapshot.pid}，网卡 ${snapshot.networkInterface}`, 'info')
  try {
    const result = await adbApi.write(snapshot)
    if (!alive) return
    lastResult.value = result
    appendActivity(`授权分配完成：PID=${result.pid}，MAC=${result.mac}，DID=${result.did}`, 'success')
    appendActivity(
      `已写入 ${result.targetPath}${result.output ? `；ADB 输出：${result.output}` : ''}`,
      'success',
    )
    toast.success('授权文件写入成功')
  } catch (error) {
    if (!alive) return
    // The server keeps the allocation when push/sync fails; surface its message verbatim.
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
  rebootTargetSerial.value = form.serial
  rebootError.value = ''
  rebootDialog.value = true
}

function closeReboot() {
  if (rebooting.value) return
  rebootDialog.value = false
}

async function confirmReboot() {
  const serial = rebootTargetSerial.value
  if (!serial || rebooting.value) return
  rebooting.value = true
  rebootError.value = ''
  try {
    await adbApi.reboot(serial)
    if (!alive) return
    rebootDialog.value = false
    appendActivity(`已向设备 ${serial} 发送重启命令`, 'warning')
    toast.success('设备正在重启')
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
  await Promise.all([loadPids(), runDeviceCheck('auto')])
  markRun()
})

onBeforeUnmount(() => {
  alive = false
})
</script>

<template>
  <div class="writer-page adb-page">
    <PageHeader title="ADB 授权写入">
      <template #actions>
        <el-button
          type="danger"
          plain
          :loading="rebooting"
          :disabled="Boolean(rebootBlockedReason)"
          :title="rebootBlockedReason || '重启所选 ADB 设备'"
          data-testid="adb-reboot"
          @click="askReboot"
        >
          <AppIcon v-if="!rebooting" name="power" size="sm" />重启设备
        </el-button>
        <el-button
          :loading="manualChecking"
          :disabled="writing || rebooting"
          title="重新检测 ADB 设备"
          data-testid="adb-refresh"
          @click="refreshDevices"
        >
          <AppIcon v-if="!manualChecking" name="refresh" size="sm" />刷新设备
        </el-button>
      </template>
    </PageHeader>

    <div v-if="!adbInstalled" class="inline-banner inline-banner--warning writer-install-banner" role="alert" data-testid="adb-install-warning">
      <AppIcon name="warning" size="sm" />
      <div class="inline-banner__body">
        <strong>运行环境未安装 ADB</strong>
        <p>请安装 Android SDK Platform Tools 并将 <code>adb</code> 加入 PATH，安装后重启本服务。</p>
      </div>
      <div class="inline-banner__actions">
        <a
          class="writer-install-link"
          :href="PLATFORM_TOOLS_URL"
          target="_blank"
          rel="noopener noreferrer"
        >
          下载 Platform Tools<AppIcon name="external" size="xs" />
        </a>
      </div>
    </div>

    <div class="writer-grid">
      <ContentCard title="写入设置" class="writer-form-card">
        <el-form class="writer-form" label-position="top" @submit.prevent="ignoreSubmit">
          <div class="form-grid">
            <div class="field-stack">
              <label class="field-label" for="adb-pid">PID</label>
              <el-select
                id="adb-pid"
                v-model="form.pid"
                filterable
                :loading="pidsLoading"
                :disabled="formLocked || pidsLoading"
                placeholder="选择 PID"
                aria-label="PID"
                data-testid="adb-pid"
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
              <label class="field-label" for="adb-serial">ADB 设备</label>
              <el-select
                id="adb-serial"
                v-model="form.serial"
                :disabled="formLocked || !devices.length"
                placeholder="选择设备"
                aria-label="ADB 设备"
                data-testid="adb-serial"
              >
                <el-option
                  v-for="item in devices"
                  :key="item.serial"
                  :value="item.serial"
                  :disabled="!item.ready"
                  :label="`${item.model || item.product || 'Android 设备'} · ${item.serial} · ${item.ready ? '已连接' : item.state || '未就绪'}`"
                />
              </el-select>
              <p class="field-hint">{{ devices.length ? '仅可选择已连接且已授权的设备。' : '请连接设备并允许 USB 调试授权。' }}</p>
            </div>

            <div class="field-stack">
              <label class="field-label" for="adb-interface">网卡名称</label>
              <el-select
                id="adb-interface"
                v-model="form.networkInterface"
                filterable
                allow-create
                default-first-option
                :disabled="formLocked"
                placeholder="选择或输入网卡名称"
                aria-label="网卡名称"
                data-testid="adb-interface"
                @blur="touched.networkInterface = true"
              >
                <el-option v-for="item in COMMON_INTERFACES" :key="item" :value="item" :label="item" />
              </el-select>
              <p v-if="touched.networkInterface && !interfaceValid" class="field-error" role="alert">
                {{ !form.networkInterface.trim() ? '请填写网卡名称' : '网卡名称格式不正确' }}
              </p>
              <p v-else class="field-hint">可从常用项选择，也可输入自定义网卡名称。</p>
            </div>

            <div class="field-stack">
              <label class="field-label" for="adb-path">推送路径</label>
              <el-input
                id="adb-path"
                v-model="form.targetPath"
                class="writer-mono-input"
                :disabled="formLocked"
                placeholder="/sdcard/license.txt"
                autocomplete="off"
                spellcheck="false"
                aria-label="推送路径"
                data-testid="adb-path"
                @blur="touched.targetPath = true"
              >
                <template #prefix><AppIcon name="file" size="sm" /></template>
              </el-input>
              <p v-if="touched.targetPath && !pathValid" class="field-error" role="alert">
                {{ !form.targetPath.trim() ? '请填写推送路径' : '推送路径必须是设备端完整绝对路径' }}
              </p>
              <p v-else class="field-hint">设备端完整路径，以 / 开头。</p>
            </div>
          </div>

          <div class="field-stack writer-template-field">
            <label class="field-label" for="adb-template">文本格式模板</label>
            <el-input
              id="adb-template"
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
              :aria-describedby="templateError ? 'adb-template-error' : 'adb-slot-help'"
              data-testid="adb-template"
            />
            <div id="adb-slot-help" class="slot-help">
              <span class="slot-help__label">可用槽位</span>
              <code v-pre>{{pid}}</code>
              <code v-pre>{{did}}</code>
              <code v-pre>{{license}}</code>
            </div>
            <p v-if="templateError" id="adb-template-error" class="field-error" role="alert">{{ templateError }}</p>
          </div>

          <div v-if="writeError" class="inline-banner inline-banner--danger writer-write-error" role="alert" data-testid="adb-write-error">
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
              data-testid="adb-write"
              @click="writeAuthorization"
            >
              <AppIcon v-if="!writing" name="upload" size="sm" />写入授权文件
            </el-button>
            <p v-if="writeBlockedReason && !writing" class="field-hint writer-submit__hint">{{ writeBlockedReason }}</p>
            <p v-else class="field-hint writer-submit__hint">写入即分配授权码；若推送或同步失败，授权码保持已分配状态。</p>
          </div>
        </el-form>

        <div v-if="lastResult" class="writer-result" role="status" data-testid="adb-result">
          <div class="writer-result__head">
            <span class="writer-result__icon"><AppIcon name="success" size="sm" /></span>
            <strong>授权文件写入成功</strong>
            <span class="writer-result__path mono" :title="lastResult.targetPath">{{ lastResult.targetPath }}</span>
          </div>
          <dl class="writer-result__grid">
            <div>
              <dt>DID</dt>
              <dd class="mono">{{ lastResult.did }}</dd>
            </div>
            <div>
              <dt>MAC</dt>
              <dd class="mono">{{ lastResult.mac }}</dd>
            </div>
            <div class="writer-result__item--wide">
              <dt>路径</dt>
              <dd class="mono">{{ lastResult.targetPath }}</dd>
            </div>
            <div class="writer-result__item--wide">
              <dt>ADB 输出</dt>
              <dd class="mono">{{ lastResult.output || '—' }}</dd>
            </div>
          </dl>
        </div>
      </ContentCard>

      <div class="writer-side">
        <ContentCard title="连接状态" class="writer-connection-card">
          <template #actions>
            <span class="writer-poll-note"><AppIcon name="clock" size="xs" />每 3 秒检测</span>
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

          <ul v-if="devices.length" class="writer-devices" aria-label="ADB 设备列表">
            <li v-for="(device, index) in devices" :key="device.serial">
              <button
                type="button"
                class="writer-device"
                :class="{ 'is-selected': form.serial === device.serial, 'is-ready': device.ready }"
                :disabled="!device.ready || formLocked"
                :aria-pressed="form.serial === device.serial"
                :aria-label="`选择设备 ${device.serial}，${device.model || device.product || 'Android 设备'}，${device.ready ? '已连接' : device.state || '未授权'}`"
                @click="selectDevice(device)"
              >
                <span class="writer-device__index numeric">{{ index + 1 }}</span>
                <span class="writer-device__copy">
                  <strong class="mono">{{ device.serial }}</strong>
                  <span>{{ device.model || device.product || 'Android 设备' }}</span>
                </span>
                <span class="badge" :class="device.ready ? 'badge--success' : 'badge--warning'">
                  <span class="badge__dot" aria-hidden="true" />{{ device.ready ? '已连接' : device.state || '未授权' }}
                </span>
              </button>
            </li>
          </ul>
          <p v-else-if="checkedOnce && adbInstalled && !deviceError && !deviceCheckFailed" class="writer-device-empty">
            未发现已连接的 ADB 设备。
          </p>
        </ContentCard>

        <ContentCard title="活动记录" class="writer-activity-card">
          <template #actions>
            <span class="writer-activity-count numeric">{{ activity.length }} 条</span>
          </template>
          <div class="writer-activity" aria-live="polite">
            <ol v-if="activity.length" class="activity-list" data-testid="adb-activity">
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
              <span>设备检测、写入与重启结果会显示在这里。</span>
            </div>
          </div>
        </ContentCard>
      </div>
    </div>

    <ConfirmDialog
      v-model="rebootDialog"

      title="重启 ADB 设备"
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
      <p>
        将重启 ADB 设备 <strong class="mono">{{ rebootTargetSerial }}</strong>，重启期间设备会断开连接，稍后自动重新检测。
      </p>
      <div v-if="rebootError" class="inline-banner inline-banner--danger writer-confirm-error" role="alert">
        <AppIcon name="error" size="sm" />
        <div class="inline-banner__body">{{ rebootError }}</div>
      </div>
    </ConfirmDialog>
  </div>
</template>
