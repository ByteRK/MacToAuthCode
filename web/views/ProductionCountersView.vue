<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import AppDialog from '../components/AppDialog.vue'
import AppIcon from '../components/AppIcon.vue'
import ConfirmDialog from '../components/ConfirmDialog.vue'
import ContentCard from '../components/ContentCard.vue'
import PageHeader from '../components/PageHeader.vue'
import StatePanel from '../components/StatePanel.vue'
import { countersApi, errorDetails, errorMessage, pidsApi } from '../api'
import type { PidOption, ProductionCounter } from '../api/types'
import { useAutoRefresh } from '../composables/useAutoRefresh'
import { useMediaQuery } from '../composables/useMediaQuery'
import { toast } from '../composables/useToast'
import { session } from '../stores/session'
import { formatDateTime } from '../utils/time'

type CounterStatus = 'all' | 'active' | 'closed'

const isMobile = useMediaQuery('(max-width: 760px)')

const items = ref<ProductionCounter[]>([])
const options = ref<PidOption[]>([])
const initialLoading = ref(true)
const manualLoading = ref(false)
const optionsLoading = ref(false)
const optionsError = ref('')
const error = ref('')
const search = ref('')
const statusFilter = ref<CounterStatus>('all')
const distributionEnabled = computed(() => session.state.distributionEnabled)

let alive = true
let inFlight: Promise<void> | null = null

// The shared timer ticks on a fixed interval while `lastRun` is stamped after a request settles,
// so the throttle must stay below the interval or every other tick would be skipped.
const { markRun } = useAutoRefresh(() => fetchCounters(), 2000, { throttleMs: 1000 })

async function fetchCounters(): Promise<void> {
  if (inFlight) return inFlight
  inFlight = (async () => {
    try {
      const data = await countersApi.list()
      if (!alive) return
      items.value = Array.isArray(data.items) ? data.items : []
      error.value = ''
    } catch (err) {
      // Keep the last snapshot on screen; the view shows a retry banner above it.
      if (!alive) return
      error.value = errorMessage(err, '生产计数加载失败')
    } finally {
      inFlight = null
      initialLoading.value = false
    }
  })()
  return inFlight
}

async function manualRefresh() {
  if (manualLoading.value) return
  manualLoading.value = true
  try {
    await fetchCounters()
    if (!error.value) markRun()
  } finally {
    manualLoading.value = false
  }
}

function retryLoad() {
  if (inFlight) return
  error.value = ''
  initialLoading.value = !items.value.length
  void fetchCounters()
}

async function loadOptions() {
  if (optionsLoading.value) return
  optionsLoading.value = true
  optionsError.value = ''
  try {
    const data = await pidsApi.options()
    if (!alive) return
    options.value = Array.isArray(data) ? data : []
  } catch (err) {
    if (!alive) return
    optionsError.value = errorMessage(err, 'PID 选项加载失败')
  } finally {
    if (alive) optionsLoading.value = false
  }
}

/* -------------------------------------------------------------------------- */
/* Filtering                                                                  */
/* -------------------------------------------------------------------------- */

const statusOptions: { value: CounterStatus; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'active', label: '计数中' },
  { value: 'closed', label: '已关闭' },
]

const counts = computed(() => {
  const active = items.value.filter((item) => item.active).length
  return { all: items.value.length, active, closed: items.value.length - active }
})

const filtered = computed(() => {
  const key = search.value.trim().toLocaleLowerCase()
  return items.value.filter((item) => {
    if (statusFilter.value === 'active' && !item.active) return false
    if (statusFilter.value === 'closed' && item.active) return false
    if (!key) return true
    return (
      item.pid.toLocaleLowerCase().includes(key) ||
      (item.remark || '').toLocaleLowerCase().includes(key) ||
      (item.note || '').toLocaleLowerCase().includes(key)
    )
  })
})

const hasFilters = computed(() => statusFilter.value !== 'all' || Boolean(search.value.trim()))

function resetFilters() {
  search.value = ''
  statusFilter.value = 'all'
}

function counterPercent(item: ProductionCounter) {
  if (!(item.targetCount > 0)) return 0
  return Math.max(0, Math.min(100, Math.round((item.count / item.targetCount) * 100)))
}

function counterOver(item: ProductionCounter) {
  return Math.max(0, item.count - item.targetCount)
}

/* -------------------------------------------------------------------------- */
/* Start counter dialog                                                       */
/* -------------------------------------------------------------------------- */

const startDialog = ref(false)
const starting = ref(false)
const startTouched = ref(false)
const startError = ref('')
const startForm = reactive<{ pid: string; targetCount: number | undefined; note: string }>({
  pid: '',
  targetCount: 1,
  note: '',
})
// Remember the last successful target/note to reduce repeat entry; note stays editable and required.
const lastStart = reactive({ targetCount: 1, note: '' })

const targetValid = computed(() => {
  const value = startForm.targetCount
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 10_000_000
})
const noteValid = computed(() => startForm.note.trim().length > 0)
const pidAvailable = computed(
  () =>
    Boolean(startForm.pid) &&
    options.value.some((option) => option.pid === startForm.pid) &&
    !items.value.some((item) => item.pid === startForm.pid),
)
const canStart = computed(() => pidAvailable.value && targetValid.value && noteValid.value && !starting.value)

watch(
  [() => startForm.pid, () => startForm.targetCount, () => startForm.note],
  () => {
    if (startError.value) startError.value = ''
  },
)

function optionLabel(option: PidOption) {
  return option.remark ? `${option.pid} · ${option.remark}` : option.pid
}

function optionDisabled(option: PidOption) {
  return items.value.some((item) => item.pid === option.pid)
}

function openStart() {
  if (starting.value) return
  startForm.pid = ''
  startForm.targetCount = lastStart.targetCount
  startForm.note = lastStart.note
  startTouched.value = false
  startError.value = ''
  startDialog.value = true
  if (!optionsLoading.value && (optionsError.value || !options.value.length)) void loadOptions()
}

function closeStart() {
  if (starting.value) return
  startDialog.value = false
}

async function submitStart() {
  if (starting.value) return
  startTouched.value = true
  if (!canStart.value) return
  const targetCount = Number(startForm.targetCount)
  const note = startForm.note.trim()
  starting.value = true
  startError.value = ''
  try {
    await countersApi.start({ pid: startForm.pid, targetCount, note })
    lastStart.targetCount = targetCount
    lastStart.note = note
    startDialog.value = false
    toast.success('生产计数已启动')
    if (alive) await fetchCounters()
  } catch (err) {
    if (!alive) return
    const message = errorDetails(err)[0] ?? errorMessage(err, '启动生产计数失败')
    startError.value = message
    toast.error(message)
  } finally {
    if (alive) starting.value = false
  }
}

/* -------------------------------------------------------------------------- */
/* Cancel counter dialog                                                      */
/* -------------------------------------------------------------------------- */

const cancelDialog = ref(false)
const cancelTarget = ref<ProductionCounter | null>(null)
const cancelling = ref(false)
const cancellingPid = ref<string | null>(null)
const cancelError = ref('')

function openCancel(row: ProductionCounter) {
  if (cancelling.value) return
  // Snapshot the row so background polling cannot rewrite what the confirmation describes.
  cancelTarget.value = { ...row }
  cancelError.value = ''
  cancelDialog.value = true
}

async function confirmCancel() {
  const target = cancelTarget.value
  if (!target || cancelling.value) return
  cancelling.value = true
  cancellingPid.value = target.pid
  cancelError.value = ''
  try {
    await countersApi.cancel(target.pid)
    cancelDialog.value = false
    toast.success('计数任务已取消并删除')
    if (alive) await fetchCounters()
  } catch (err) {
    if (!alive) return
    const message = errorDetails(err)[0] ?? errorMessage(err, '取消计数失败')
    cancelError.value = message
    toast.error(message)
  } finally {
    cancelling.value = false
    cancellingPid.value = null
  }
}

onMounted(() => {
  void fetchCounters()
  void loadOptions()
})

onBeforeUnmount(() => {
  alive = false
})
</script>

<template>
  <div class="counters-page">
    <PageHeader title="生产计数">
      <template #actions>
        <button
          type="button"
          class="icon-button icon-button--bordered page-icon-button"
          aria-label="刷新生产计数"
          title="刷新生产计数"
          :disabled="initialLoading || manualLoading"
          data-testid="counters-refresh"
          @click="manualRefresh"
        >
          <AppIcon name="refresh" :spin="manualLoading" />
        </button>
        <el-button v-if="distributionEnabled" type="primary" data-testid="counters-start" @click="openStart">
          <AppIcon name="plus" size="sm" />启动计数
        </el-button>
      </template>
    </PageHeader>

    <ContentCard class="counters-surface" title="计数任务">
      <template #actions>
        <span class="counters-live"><span class="counters-live__dot" aria-hidden="true" />每 2 秒自动更新</span>
      </template>

      <div class="toolbar counters-toolbar" role="search">
        <el-input
          v-model="search"
          class="filter-search counters-search"
          clearable
          placeholder="搜索 PID 或备注"
          aria-label="搜索 PID 或备注"
          data-testid="counters-search"
        >
          <template #prefix><AppIcon name="search" size="sm" /></template>
        </el-input>
        <div class="segmented counters-segmented" role="group" aria-label="按状态筛选">
          <button
            v-for="option in statusOptions"
            :key="option.value"
            type="button"
            class="segmented__item"
            :class="{ 'is-active': statusFilter === option.value }"
            :aria-pressed="statusFilter === option.value"
            @click="statusFilter = option.value"
          >
            {{ option.label }}<span class="segmented__count numeric">{{ counts[option.value] }}</span>
          </button>
        </div>
        <button v-if="hasFilters" type="button" class="quiet-button" @click="resetFilters">
          <AppIcon name="reset" size="sm" />重置
        </button>
        <span class="toolbar__spacer" />
        <span class="toolbar-note counters-total" aria-live="polite">
          显示 <strong class="numeric">{{ filtered.length }}</strong> / {{ items.length }} 条
        </span>
      </div>

      <div v-if="error && items.length" class="inline-banner inline-banner--warning counters-banner" role="alert">
        <AppIcon name="warning" size="sm" />
        <div class="inline-banner__body">同步失败：{{ error }}。当前显示上次同步的数据。</div>
        <div class="inline-banner__actions">
          <button type="button" class="row-action row-action--accent" :disabled="manualLoading" @click="manualRefresh">
            <AppIcon name="refresh" size="xs" :spin="manualLoading" />重试
          </button>
        </div>
      </div>

      <div v-if="initialLoading" class="counters-skeleton" aria-busy="true">
        <span class="sr-only">正在加载生产计数</span>
        <div v-for="n in 5" :key="n" class="counters-skeleton__row">
          <span class="skeleton-bar counters-skeleton__index" />
          <span class="skeleton-bar counters-skeleton__pid" />
          <span class="skeleton-bar counters-skeleton__meta" />
          <span class="skeleton-bar counters-skeleton__progress" />
          <span class="skeleton-bar counters-skeleton__num" />
        </div>
      </div>

      <template v-else>
        <StatePanel
          v-if="error && !items.length"
          type="error"
          title="生产计数加载失败"
          :description="error"
          action-label="重试"
          @action="retryLoad"
        />
        <StatePanel
          v-else-if="!items.length"
          type="empty"
          icon="counters"
          title="暂无生产计数"
          :description="distributionEnabled ? '启动计数后，这里会实时显示分发进度。' : '镜像模式下仅保留计数任务查看。'"
          :action-label="distributionEnabled ? '启动计数' : undefined"
          @action="openStart"
        />
        <StatePanel
          v-else-if="!filtered.length"
          type="empty"
          icon="search"
          title="没有匹配的计数任务"
          description="调整搜索关键词或状态筛选后再试。"
          action-label="清除筛选"
          @action="resetFilters"
        />

        <div v-else class="counters-results" :aria-busy="manualLoading ? 'true' : undefined">
          <span v-if="manualLoading" class="table-refreshing"><AppIcon name="spinner" spin size="xs" />更新中</span>

          <!-- Mobile: touch-friendly cards -->
          <div v-if="isMobile" class="counter-cards" data-testid="counters-cards">
            <article v-for="(item, index) in filtered" :key="item.pid" class="counter-card">
              <header class="counter-card__head">
                <div class="counter-card__identity">
                  <span class="record-card__index numeric">{{ index + 1 }}</span>
                  <div class="counter-card__pid">
                    <strong class="mono">{{ item.pid }}</strong>
                    <span>{{ item.remark || '—' }}</span>
                  </div>
                </div>
                <span class="badge" :class="item.active ? 'badge--success' : 'badge--neutral'">
                  <span class="badge__dot" aria-hidden="true" />{{ item.active ? '计数中' : '已关闭' }}
                </span>
              </header>

              <div class="counter-card__figure">
                <div class="counter-card__count">
                  <span>本轮已分发</span>
                  <strong class="counter-count numeric" :class="{ 'is-muted': !item.active }">{{ item.count }}</strong>
                </div>
                <div class="counter-card__progress">
                  <div class="counter-progress__meta">
                    <span class="numeric counter-progress__ratio">{{ item.count }} / {{ item.targetCount }}</span>
                    <span class="counter-progress__aside">
                      <span class="numeric counter-progress__pct">{{ counterPercent(item) }}%</span>
                      <span v-if="counterOver(item) > 0" class="badge badge--warning">超出 {{ counterOver(item) }}</span>
                    </span>
                  </div>
                  <div
                    class="progress-track"
                    :class="{ 'is-reached': item.count >= item.targetCount }"
                    role="progressbar"
                    :aria-valuemin="0"
                    :aria-valuemax="100"
                    :aria-valuenow="counterPercent(item)"
                    :aria-label="`${item.pid} 计数进度`"
                  >
                    <span class="progress-track__fill" :style="{ width: `${counterPercent(item)}%` }" />
                  </div>
                </div>
              </div>

              <dl class="counter-card__meta">
                <div class="counter-card__meta-item counter-card__meta-item--wide">
                  <dt>生产备注</dt>
                  <dd>{{ item.note || '—' }}</dd>
                </div>
                <div class="counter-card__meta-item">
                  <dt>启动时间</dt>
                  <dd class="numeric">{{ formatDateTime(item.startedAt) }}</dd>
                </div>
              </dl>

              <footer v-if="distributionEnabled" class="counter-card__actions">
                <el-button
                  class="counter-card__cancel"
                  size="small"
                  type="danger"
                  plain
                  :loading="cancellingPid === item.pid"
                  :disabled="cancellingPid === item.pid"
                  @click="openCancel(item)"
                >
                  <AppIcon v-if="cancellingPid !== item.pid" name="trash" size="sm" />取消计数
                </el-button>
              </footer>
            </article>
          </div>

          <!-- Desktop: Element Plus table with sticky action column -->
          <div v-else class="table-shell table-scroll counters-table-shell" data-testid="counters-table">
            <el-table :data="filtered" row-key="pid" class="counters-table" aria-label="生产计数任务">
              <el-table-column label="序号" width="44" align="center">
                <template #default="{ $index }">
                  <span class="numeric row-index">{{ $index + 1 }}</span>
                </template>
              </el-table-column>
              <el-table-column label="PID" min-width="122">
                <template #default="{ row }">
                  <span class="counter-pid mono" :title="row.pid">{{ row.pid }}</span>
                </template>
              </el-table-column>
              <el-table-column label="产品备注" min-width="120">
                <template #default="{ row }">
                  <span class="counters-text" :class="{ 'is-muted': !row.remark }" :title="row.remark">{{ row.remark || '—' }}</span>
                </template>
              </el-table-column>
              <el-table-column label="状态" width="86">
                <template #default="{ row }">
                  <span class="badge" :class="row.active ? 'badge--success' : 'badge--neutral'">
                    <span class="badge__dot" aria-hidden="true" />{{ row.active ? '计数中' : '已关闭' }}
                  </span>
                </template>
              </el-table-column>
              <el-table-column label="本轮已分发" width="90" align="right">
                <template #default="{ row }">
                  <strong class="counter-count numeric" :class="{ 'is-muted': !row.active }">{{ row.count }}</strong>
                </template>
              </el-table-column>
              <el-table-column label="目标与进度" min-width="206">
                <template #default="{ row }">
                  <div class="counter-progress">
                    <div class="counter-progress__meta">
                      <span class="numeric counter-progress__ratio">{{ row.count }} / {{ row.targetCount }}</span>
                      <span class="counter-progress__aside">
                        <span class="numeric counter-progress__pct">{{ counterPercent(row) }}%</span>
                        <span v-if="counterOver(row) > 0" class="badge badge--warning">超出 {{ counterOver(row) }}</span>
                      </span>
                    </div>
                    <div
                      class="progress-track"
                      :class="{ 'is-reached': row.count >= row.targetCount }"
                      role="progressbar"
                      :aria-valuemin="0"
                      :aria-valuemax="100"
                      :aria-valuenow="counterPercent(row)"
                      :aria-label="`${row.pid} 计数进度`"
                    >
                      <span class="progress-track__fill" :style="{ width: `${counterPercent(row)}%` }" />
                    </div>
                  </div>
                </template>
              </el-table-column>
              <el-table-column label="生产备注" min-width="128">
                <template #default="{ row }">
                  <span class="counters-text" :class="{ 'is-muted': !row.note }" :title="row.note">{{ row.note || '—' }}</span>
                </template>
              </el-table-column>
              <el-table-column label="启动时间" min-width="150">
                <template #default="{ row }">
                  <span class="numeric cell-time">{{ formatDateTime(row.startedAt) }}</span>
                </template>
              </el-table-column>
              <el-table-column v-if="distributionEnabled" label="操作" width="104" align="right" fixed="right">
                <template #default="{ row }">
                  <div class="record-actions">
                    <el-button
                      size="small"
                      type="danger"
                      plain
                      :loading="cancellingPid === row.pid"
                      :disabled="cancellingPid === row.pid"
                      data-testid="counter-cancel"
                      @click="openCancel(row)"
                    >
                      <AppIcon v-if="cancellingPid !== row.pid" name="trash" size="sm" />取消计数
                    </el-button>
                  </div>
                </template>
              </el-table-column>
            </el-table>
          </div>
        </div>
      </template>
    </ContentCard>

    <!-- Start counter dialog -->
    <AppDialog v-model="startDialog" title="启动计数" icon="play" :loading="starting" width="540px">
      <form class="start-form" novalidate @submit.prevent="submitStart">
        <div v-if="startError" class="inline-banner inline-banner--danger" role="alert">
          <AppIcon name="error" size="sm" />
          <div class="inline-banner__body">{{ startError }}</div>
        </div>

        <div v-if="optionsError" class="inline-banner inline-banner--warning" role="alert">
          <AppIcon name="warning" size="sm" />
          <div class="inline-banner__body">PID 列表加载失败：{{ optionsError }}</div>
          <div class="inline-banner__actions">
            <button type="button" class="row-action row-action--accent" :disabled="optionsLoading" @click="loadOptions">
              <AppIcon name="refresh" size="xs" :spin="optionsLoading" />重试
            </button>
          </div>
        </div>

        <div class="field-stack">
          <label class="field-label" for="counter-pid">PID</label>
          <el-select
            id="counter-pid"
            v-model="startForm.pid"
            filterable
            :loading="optionsLoading"
            :disabled="starting || optionsLoading"
            placeholder="选择 PID"
            aria-label="PID"
            no-data-text="暂无可选 PID"
            data-testid="start-pid"
          >
            <el-option
              v-for="option in options"
              :key="option.pid"
              :label="optionLabel(option)"
              :value="option.pid"
              :disabled="optionDisabled(option)"
            />
          </el-select>
          <p v-if="startTouched && !startForm.pid" class="field-error" role="alert">请选择 PID</p>
          <p v-else-if="startForm.pid && !pidAvailable" class="field-error" role="alert">该 PID 已不可用，请重新选择</p>
          <p v-else-if="!options.length && !optionsLoading && !optionsError" class="field-hint">
            库存中暂无可选 PID，请先导入授权码。
          </p>
          <p v-else class="field-hint">仅列出库存中有授权码数据的 PID；已有任务的 PID 不可重复启动。</p>
        </div>

        <div class="field-stack">
          <label class="field-label" for="counter-target">目标数量</label>
          <el-input-number
            id="counter-target"
            v-model="startForm.targetCount"
            class="counters-number-input"
            :min="1"
            :max="10000000"
            :step="1"
            :precision="0"
            :controls="false"
            :disabled="starting"
            aria-label="目标数量"
            placeholder="1–10000000"
            data-testid="start-target"
          />
          <p v-if="startTouched && !targetValid" class="field-error" role="alert">目标数量需为 1–10000000 的整数</p>
          <p v-else class="field-hint">1–10000000 的整数</p>
        </div>

        <div class="field-stack">
          <label class="field-label" for="counter-note">生产备注</label>
          <el-input
            id="counter-note"
            v-model="startForm.note"
            type="textarea"
            :rows="3"
            maxlength="200"
            show-word-limit
            resize="vertical"
            :disabled="starting"
            placeholder="例如：白班生产任务"
            aria-label="生产备注"
            data-testid="start-note"
          />
          <p v-if="startTouched && !noteValid" class="field-error" role="alert">请填写生产备注</p>
        </div>
      </form>

      <template #footer>
        <el-button :disabled="starting" @click="closeStart">取消</el-button>
        <el-button
          type="primary"
          :loading="starting"
          :disabled="!canStart || starting"
          data-testid="start-submit"
          @click="submitStart"
        >
          确认启动
        </el-button>
      </template>
    </AppDialog>

    <!-- Cancel counter confirmation: irreversible, snapshot keeps the description stable while polling -->
    <ConfirmDialog
      v-model="cancelDialog"

      title="取消计数任务"
      description="永久删除任务与进度"
      tone="danger"
      icon="warning"
      confirm-text="取消并删除"
      cancel-text="返回"
      :loading="cancelling"
      :confirm-disabled="cancelling"
      width="480px"
      @confirm="confirmCancel"
    >
      <template v-if="cancelTarget">
        <p class="dialog-warning dialog-warning--danger counters-cancel-warning">
          <AppIcon name="warning" size="sm" />
          <span>将永久删除该计数任务及全部进度，无法恢复。</span>
        </p>
        <dl class="counters-cancel-summary">
          <div>
            <dt>PID</dt>
            <dd class="mono">{{ cancelTarget.pid }}</dd>
          </div>
          <div>
            <dt>产品备注</dt>
            <dd>{{ cancelTarget.remark || '—' }}</dd>
          </div>
          <div>
            <dt>当前进度</dt>
            <dd class="numeric">{{ cancelTarget.count }} / {{ cancelTarget.targetCount }}（{{ counterPercent(cancelTarget) }}%）</dd>
          </div>
          <div>
            <dt>生产备注</dt>
            <dd>{{ cancelTarget.note || '—' }}</dd>
          </div>
        </dl>
        <div v-if="cancelError" class="inline-banner inline-banner--danger counters-cancel-error" role="alert">
          <AppIcon name="error" size="sm" />
          <div class="inline-banner__body">{{ cancelError }}</div>
        </div>
      </template>
    </ConfirmDialog>
  </div>
</template>
