<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import AppIcon from '../components/AppIcon.vue'
import ContentCard from '../components/ContentCard.vue'
import PageHeader from '../components/PageHeader.vue'
import StatePanel from '../components/StatePanel.vue'
import type { AppIconName } from '../components/icons'
import { dashboardApi, dataUploadApi, errorMessage } from '../api'
import type { DataUploadStatus, OverviewSummary, ProductionCounter } from '../api/types'
import { useAutoRefresh } from '../composables/useAutoRefresh'
import { toast } from '../composables/useToast'
import { session } from '../stores/session'
import { formatDateTime, formatTimeOfDay } from '../utils/time'

const router = useRouter()
const route = useRoute()
const appVersion = __APP_VERSION__

/** Frozen device endpoint shown on the access card; copied verbatim. */
const DEVICE_ENDPOINT = 'POST /api/device/authorize'

const summary = ref<OverviewSummary | null>(null)
const activeCounters = ref<ProductionCounter[]>([])
const initialLoading = ref(true)
const manualLoading = ref(false)
const error = ref('')
const lastSyncedAt = ref<Date | null>(null)
const copied = ref(false)

let copyTimer: number | undefined
let inFlight: Promise<void> | null = null

const isMirror = computed(() => session.state.deploymentMode === 'mirror')
const distributionEnabled = computed(() => session.state.distributionEnabled)

// The shared timer ticks on a fixed interval while `lastRun` is stamped after a request settles,
// so the throttle must stay below the interval or every other tick would be skipped.
const { markRun } = useAutoRefresh(() => fetchOverview(), 5000, { throttleMs: 3000 })

async function fetchOverview(): Promise<void> {
  if (inFlight) return inFlight
  inFlight = (async () => {
    try {
      const data = await dashboardApi.overview()
      summary.value = data.summary
      activeCounters.value = Array.isArray(data.activeProductionCounters) ? data.activeProductionCounters : []
      lastSyncedAt.value = new Date()
      error.value = ''
    } catch (err) {
      // Keep the last rendered snapshot; the page shows a retry banner above it.
      error.value = errorMessage(err, '运行总览加载失败')
    } finally {
      initialLoading.value = false
      inFlight = null
    }
  })()
  return inFlight
}

/* -------------------------------------------------------------------------- */
/* Data upload status (normal mode only)                                      */
/* -------------------------------------------------------------------------- */

const uploadStatus = ref<DataUploadStatus | null>(null)
const uploadLoading = ref(false)
const uploadError = ref('')
const uploadSubmitting = ref(false)
let uploadInFlight: Promise<void> | null = null

async function fetchUploadStatus(): Promise<void> {
  if (isMirror.value) {
    uploadStatus.value = null
    uploadError.value = ''
    return
  }
  if (uploadInFlight) return uploadInFlight
  uploadInFlight = (async () => {
    uploadLoading.value = true
    try {
      uploadStatus.value = await dataUploadApi.status()
      uploadError.value = ''
    } catch (err) {
      // Keep the last rendered status; the upload card shows a retry banner above it.
      uploadError.value = errorMessage(err, '数据上报状态加载失败')
    } finally {
      uploadLoading.value = false
      uploadInFlight = null
    }
  })()
  return uploadInFlight
}

const uploadConfigured = computed(() => uploadStatus.value?.configured === true)
const uploadRunning = computed(() => uploadSubmitting.value || uploadStatus.value?.running === true)
const canRunUpload = computed(
  () =>
    !isMirror.value &&
    uploadStatus.value?.available === true &&
    uploadStatus.value.configured &&
    !uploadStatus.value.running &&
    !uploadSubmitting.value &&
    !uploadLoading.value,
)
const uploadDisabledReason = computed(() => {
  if (!uploadStatus.value) return '数据上报状态尚未就绪'
  if (!uploadStatus.value.configured) return '未配置数据上报'
  if (!uploadStatus.value.available) return '数据上报不可用'
  if (uploadRunning.value) return '上报正在进行中'
  return ''
})

async function runUpload() {
  if (!canRunUpload.value) return
  uploadSubmitting.value = true
  try {
    const data = await dataUploadApi.run()
    if (data?.status) uploadStatus.value = data.status
    uploadError.value = ''
    const uploaded = data?.result?.archivesUploaded ?? 0
    toast.success(uploaded > 0 ? `上报成功，已上传 ${uploaded} 个归档` : '上报成功')
  } catch (err) {
    toast.error(errorMessage(err, '数据上报失败'))
  } finally {
    uploadSubmitting.value = false
  }
  // Refresh after both outcomes so the failure reason or the next scheduled run is server-authoritative.
  await fetchUploadStatus()
}

async function manualRefresh() {
  if (manualLoading.value) return
  manualLoading.value = true
  try {
    await Promise.all([fetchOverview(), isMirror.value ? Promise.resolve() : fetchUploadStatus()])
    if (!error.value) markRun()
  } finally {
    manualLoading.value = false
  }
}

function retry() {
  if (inFlight) return
  error.value = ''
  initialLoading.value = true
  void fetchOverview()
  if (!isMirror.value) void fetchUploadStatus()
}

const lastSyncText = computed(() => (lastSyncedAt.value ? formatTimeOfDay(lastSyncedAt.value) : '—'))
const buildTime = computed(() => formatDateTime(__BUILD_TIME__, '—'))

const metricCards = computed<{ key: string; label: string; value: number; icon: AppIconName; hint: string }[]>(() => {
  const data = summary.value
  return [
    { key: 'totalCodes', label: '库存总量', value: data?.totalCodes ?? 0, icon: 'inventory', hint: '全部授权码库存' },
    { key: 'availableCodes', label: '可分配', value: data?.availableCodes ?? 0, icon: 'fileCheck', hint: '尚未分配的可用授权码' },
    { key: 'assignedCodes', label: '已分配', value: data?.assignedCodes ?? 0, icon: 'allocations', hint: '已绑定设备的授权码' },
    { key: 'pidCount', label: 'PID 数量', value: data?.pidCount ?? 0, icon: 'pids', hint: '存在授权码数据的 PID 数量' },
    { key: 'distributionRequests', label: '授权请求', value: data?.distributionRequests ?? 0, icon: 'signal', hint: '设备接口累计授权请求次数' },
  ]
})

const stockTotal = computed(() => Math.max(0, summary.value?.totalCodes ?? 0))
const stockAvailable = computed(() => Math.max(0, summary.value?.availableCodes ?? 0))
const stockAssigned = computed(() => Math.max(0, summary.value?.assignedCodes ?? 0))
const availablePct = computed(() => {
  if (stockTotal.value <= 0) return 0
  return Math.max(0, Math.min(100, Math.round((stockAvailable.value / stockTotal.value) * 100)))
})
const assignedPct = computed(() => (stockTotal.value > 0 ? 100 - availablePct.value : 0))

const inventoryBarLabel = computed(() =>
  stockTotal.value > 0
    ? `可用 ${stockAvailable.value}（${availablePct.value}%），已分配 ${stockAssigned.value}（${assignedPct.value}%）`
    : '暂无库存数据',
)

const health = computed<{ label: string; tone: 'neutral' | 'success' | 'warning' | 'danger'; description: string }>(() => {
  if (stockTotal.value <= 0) {
    return { label: '暂无库存', tone: 'neutral', description: '导入授权码后显示库存占比。' }
  }
  if (stockAvailable.value <= 0) {
    return { label: '库存耗尽', tone: 'danger', description: '可用库存为 0，请导入新的授权码。' }
  }
  if (availablePct.value >= 50) {
    return { label: '库存健康', tone: 'success', description: '可用库存充足，可继续分配。' }
  }
  return { label: '库存偏紧', tone: 'warning', description: '可用库存偏紧，建议及时补充。' }
})

const serviceStatus = computed<{ label: string; tone: 'neutral' | 'success' | 'danger' }>(() => {
  if (error.value) return summary.value ? { label: '服务离线', tone: 'danger' } : { label: '状态未知', tone: 'neutral' }
  if (!summary.value) return { label: '检测中', tone: 'neutral' }
  return { label: '服务在线', tone: 'success' }
})

function counterPercent(item: ProductionCounter) {
  if (!(item.targetCount > 0)) return 0
  return Math.max(0, Math.min(100, Math.round((item.count / item.targetCount) * 100)))
}

function counterOver(item: ProductionCounter) {
  return Math.max(0, item.count - item.targetCount)
}

async function copyEndpoint() {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(DEVICE_ENDPOINT)
    } else {
      // Clipboard API requires a secure context; fall back to a temporary selection on LAN HTTP.
      const textarea = document.createElement('textarea')
      textarea.value = DEVICE_ENDPOINT
      textarea.setAttribute('readonly', '')
      textarea.style.position = 'fixed'
      textarea.style.opacity = '0'
      document.body.appendChild(textarea)
      textarea.select()
      const ok = document.execCommand('copy')
      textarea.remove()
      if (!ok) throw new Error('copy failed')
    }
    copied.value = true
    toast.success('已复制设备接入地址')
    if (copyTimer !== undefined) window.clearTimeout(copyTimer)
    copyTimer = window.setTimeout(() => {
      copied.value = false
      copyTimer = undefined
    }, 1600)
  } catch {
    toast.error('复制失败，请手动选择复制')
  }
}

// The router guard appends `?denied=1` when a permission is missing; surface it once and clean the URL.
watch(
  () => route.query.denied,
  (denied) => {
    if (!denied) return
    toast.warning('无权访问该页面')
    const query = { ...route.query }
    delete query.denied
    void router.replace({ path: route.path, query })
  },
  { immediate: true },
)

onMounted(() => {
  void fetchOverview()
  if (!isMirror.value) void fetchUploadStatus()
})

onBeforeUnmount(() => {
  if (copyTimer !== undefined) window.clearTimeout(copyTimer)
})
</script>

<template>
  <div class="overview-page">
    <PageHeader title="运行总览">
      <template #actions>
        <span v-if="lastSyncedAt" class="overview-sync">
          最后同步 <span class="numeric">{{ lastSyncText }}</span>
        </span>
        <button
          type="button"
          class="icon-button icon-button--bordered page-icon-button"
          aria-label="刷新运行总览"
          title="刷新运行总览"
          :disabled="initialLoading || manualLoading"
          data-testid="overview-refresh"
          @click="manualRefresh"
        >
          <AppIcon name="refresh" :spin="manualLoading" />
        </button>
        <el-button type="primary" data-testid="overview-import" @click="router.push('/import')">
          <AppIcon name="upload" size="sm" />批量导入
        </el-button>
      </template>
    </PageHeader>

    <div v-if="summary && error" class="inline-banner inline-banner--warning overview-banner" role="alert">
      <AppIcon name="warning" size="sm" />
      <div class="inline-banner__body">同步失败：{{ error }}。当前显示上次同步的数据。</div>
      <div class="inline-banner__actions">
        <button type="button" class="row-action row-action--accent" :disabled="manualLoading" @click="manualRefresh">
          <AppIcon name="refresh" size="xs" :spin="manualLoading" />重试
        </button>
      </div>
    </div>

    <div v-if="initialLoading" class="overview-skeleton" aria-busy="true">
      <span class="sr-only">正在加载运行总览</span>
      <div class="overview-skeleton__metrics">
        <div v-for="n in 5" :key="n" class="overview-skeleton__card">
          <span class="skeleton-bar overview-skeleton__label" />
          <span class="skeleton-bar overview-skeleton__value" />
        </div>
      </div>
      <div class="overview-skeleton__card overview-skeleton__wide">
        <span class="skeleton-bar overview-skeleton__label" />
        <span class="skeleton-bar overview-skeleton__bar" />
        <span class="skeleton-bar overview-skeleton__line" />
      </div>
      <div class="overview-skeleton__grid">
        <div v-for="n in 2" :key="n" class="overview-skeleton__card overview-skeleton__panel">
          <span class="skeleton-bar overview-skeleton__label" />
          <span class="skeleton-bar overview-skeleton__line" />
          <span class="skeleton-bar overview-skeleton__line" />
          <span class="skeleton-bar overview-skeleton__line" />
        </div>
      </div>
    </div>

    <ContentCard v-else-if="!summary" class="overview-error-card">
      <StatePanel
        type="error"
        title="运行总览加载失败"
        :description="error || '暂时无法获取总览数据，请稍后重试。'"
        action-label="重试"
        @action="retry"
      />
    </ContentCard>

    <template v-else>
      <div class="overview-metrics" aria-label="关键指标">
        <article v-for="metric in metricCards" :key="metric.key" class="metric-card" :title="metric.hint">
          <div class="metric-card__top">
            <span class="metric-card__icon"><AppIcon :name="metric.icon" size="md" /></span>
            <span class="metric-card__label">{{ metric.label }}</span>
          </div>
          <strong class="metric-card__value numeric">{{ metric.value }}</strong>
        </article>
      </div>

      <ContentCard class="overview-card inventory-card" title="库存结构" description="可用与已分配占比">
        <template #actions>
          <span class="badge" :class="`badge--${health.tone}`">
            <span class="badge__dot" aria-hidden="true" />{{ health.label }}
          </span>
        </template>

        <div
          class="inventory-bar"
          :class="{ 'is-empty': stockTotal === 0 }"
          role="img"
          :aria-label="inventoryBarLabel"
        >
          <span
            v-if="stockTotal > 0 && availablePct > 0"
            class="inventory-bar__available"
            :style="{ width: `${availablePct}%` }"
          />
          <span
            v-if="stockTotal > 0 && assignedPct > 0"
            class="inventory-bar__assigned"
            :style="{ width: `${assignedPct}%` }"
          />
        </div>

        <ul class="inventory-legend">
          <li class="inventory-legend__item">
            <span class="inventory-legend__dot inventory-legend__dot--available" aria-hidden="true" />
            <span class="inventory-legend__label">可分配</span>
            <strong class="inventory-legend__count numeric">{{ stockAvailable }}</strong>
            <span class="inventory-legend__pct numeric">{{ availablePct }}%</span>
          </li>
          <li class="inventory-legend__item">
            <span class="inventory-legend__dot inventory-legend__dot--assigned" aria-hidden="true" />
            <span class="inventory-legend__label">已分配</span>
            <strong class="inventory-legend__count numeric">{{ stockAssigned }}</strong>
            <span class="inventory-legend__pct numeric">{{ assignedPct }}%</span>
          </li>
        </ul>

        <div class="inventory-foot">
          <span class="inventory-foot__rate">可用率 <strong class="numeric">{{ availablePct }}%</strong></span>
          <span class="inventory-foot__hint">{{ health.description }}</span>
        </div>
      </ContentCard>

      <ContentCard v-if="!isMirror" class="overview-card overview-upload" title="数据上报" data-testid="overview-upload">
        <template #actions>
          <template v-if="uploadStatus">
            <span class="badge" :class="uploadConfigured ? 'badge--success' : 'badge--neutral'">
              <span class="badge__dot" aria-hidden="true" />{{ uploadConfigured ? '已配置' : '未配置' }}
            </span>
            <span v-if="uploadRunning" class="badge badge--info">
              <AppIcon name="spinner" spin size="xs" />上报中
            </span>
            <el-button
              type="primary"
              :loading="uploadSubmitting"
              :disabled="!canRunUpload"
              :title="uploadDisabledReason || undefined"
              data-testid="overview-upload-run"
              @click="runUpload"
            >
              <AppIcon v-if="!uploadSubmitting" name="send" size="sm" />立即上报
            </el-button>
          </template>
        </template>

        <div v-if="uploadLoading && !uploadStatus" class="overview-upload__state">
          <StatePanel type="loading" title="正在读取上报状态" />
        </div>

        <StatePanel
          v-else-if="uploadError && !uploadStatus"
          class="overview-upload__state"
          type="error"
          title="上报状态加载失败"
          :description="uploadError"
          action-label="重试"
          @action="fetchUploadStatus"
        />

        <template v-else-if="uploadStatus">
          <div v-if="uploadError" class="inline-banner inline-banner--warning overview-upload__banner" role="alert">
            <AppIcon name="warning" size="sm" />
            <div class="inline-banner__body">刷新失败：{{ uploadError }}。当前显示上次读取的状态。</div>
            <div class="inline-banner__actions">
              <button type="button" class="row-action row-action--accent" :disabled="uploadLoading" @click="fetchUploadStatus">
                <AppIcon name="refresh" size="xs" :spin="uploadLoading" />重试
              </button>
            </div>
          </div>

          <dl class="overview-upload__facts">
            <div class="overview-upload__fact">
              <dt>最近成功</dt>
              <dd class="numeric">{{ formatDateTime(uploadStatus.lastSuccessAt) }}</dd>
            </div>
            <div class="overview-upload__fact">
              <dt>最近失败</dt>
              <dd class="numeric">{{ uploadStatus.lastError ? formatDateTime(uploadStatus.lastAttemptAt) : '—' }}</dd>
            </div>
            <div class="overview-upload__fact">
              <dt>下次上报</dt>
              <dd class="numeric">{{ formatDateTime(uploadStatus.nextScheduledAt) }}</dd>
            </div>
            <div class="overview-upload__fact">
              <dt>上报周期</dt>
              <dd class="numeric">{{ uploadStatus.intervalMinutes }} 分钟</dd>
            </div>
            <div class="overview-upload__fact">
              <dt>归档文件</dt>
              <dd class="numeric">{{ uploadStatus.archiveCount }} 个</dd>
            </div>
            <div
              class="overview-upload__fact overview-upload__fact--wide"
              :class="{ 'is-error': Boolean(uploadStatus.lastError) }"
            >
              <dt>失败原因</dt>
              <dd>{{ uploadStatus.lastError || '—' }}</dd>
            </div>
          </dl>

          <p v-if="!uploadStatus.configured || !uploadStatus.available" class="overview-upload__hint">
            {{ uploadStatus.configured ? '数据上报不可用。' : '未配置数据上报，请在服务端配置文件中设置。' }}
          </p>
        </template>
      </ContentCard>

      <div class="overview-grid" :class="{ 'overview-grid--single': !distributionEnabled }">
        <ContentCard class="overview-card overview-counters" title="生产计数">
          <template #actions>
            <span v-if="activeCounters.length" class="badge badge--accent">
              <span class="badge__dot" aria-hidden="true" />计数中 {{ activeCounters.length }}
            </span>
            <button type="button" class="text-link" @click="router.push('/production-counters')">
              进入生产计数<AppIcon name="arrowRight" size="xs" />
            </button>
          </template>

          <StatePanel
            v-if="!activeCounters.length"
            class="overview-empty"
            type="empty"
            icon="counters"
            title="暂无进行中的计数"
            :action-label="distributionEnabled ? '启动计数' : undefined"
            @action="router.push('/production-counters')"
          />

          <div v-else class="counter-list">
            <button
              v-for="item in activeCounters"
              :key="item.pid"
              type="button"
              class="counter-mini"
              @click="router.push('/production-counters')"
            >
              <div class="counter-mini__head">
                <div class="counter-mini__id">
                  <strong class="mono">{{ item.pid }}</strong>
                  <span v-if="item.remark" class="counter-mini__remark">{{ item.remark }}</span>
                </div>
                <span v-if="counterOver(item) > 0" class="badge badge--warning">超出 {{ counterOver(item) }}</span>
              </div>
              <p class="counter-mini__note">{{ item.note || '—' }}</p>
              <div class="counter-mini__progress">
                <div class="counter-mini__numbers">
                  <span class="numeric"><strong>{{ item.count }}</strong> / {{ item.targetCount }}</span>
                  <span class="numeric counter-mini__pct">{{ counterPercent(item) }}%</span>
                </div>
                <div
                  class="progress-track"
                  :class="{ 'is-reached': item.count >= item.targetCount }"
                  aria-hidden="true"
                >
                  <span class="progress-track__fill" :style="{ width: `${counterPercent(item)}%` }" />
                </div>
              </div>
            </button>
          </div>
        </ContentCard>

        <ContentCard v-if="distributionEnabled" class="overview-card overview-device" title="设备接入">
          <template #actions>
            <span class="badge" :class="`badge--${serviceStatus.tone}`">
              <span class="badge__dot" aria-hidden="true" />{{ serviceStatus.label }}
            </span>
          </template>

          <div class="endpoint-box">
            <code class="endpoint-box__code mono">POST /api/device/authorize</code>
            <button
              type="button"
              class="icon-button icon-button--bordered endpoint-copy"
              :aria-label="copied ? '已复制设备接入地址' : '复制设备接入地址'"
              :title="copied ? '已复制' : '复制设备接入地址'"
              @click="copyEndpoint"
            >
              <AppIcon :name="copied ? 'check' : 'copy'" size="sm" />
            </button>
          </div>
          <div class="endpoint-params">
            <span class="endpoint-params__label">参数</span>
            <code>mac</code>
            <code>pid</code>
          </div>
        </ContentCard>
      </div>
    </template>

    <footer class="overview-footer">
      <span>授权码平台 <span class="mono">v{{ appVersion }}</span></span>
      <span class="overview-footer__dot" aria-hidden="true">·</span>
      <span>构建于 <span class="numeric">{{ buildTime }}</span></span>
    </footer>
  </div>
</template>
