<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { ImportBatchDetail, ImportBatchRow, ImportBatchSummary, OperationRecord } from '../../shared/contracts'
import {
  IMPORT_BATCH_STATUS_LABELS,
  recordSchemaResponse,
  type RecordResourceConfig,
  type RecordSchemaResponse,
  type SelectOption,
} from '../../shared/record-config'
import { errorMessage, importApi, recordsApi } from '../api'
import AppDrawer from './AppDrawer.vue'
import AppIcon from './AppIcon.vue'
import AppPagination from './AppPagination.vue'
import RecordDetail from './RecordDetail.vue'
import RecordTable from './RecordTable.vue'
import StatePanel from './StatePanel.vue'
import { formatDateTime } from '../utils/time'

const props = defineProps<{
  modelValue: boolean
  record: OperationRecord | null
}>()

const emit = defineEmits<{ 'update:modelValue': [value: boolean] }>()

const ROW_PAGE_SIZE = 20
const ROW_PAGE_SIZES = [20, 50, 100]

const fallbackLogs = recordSchemaResponse().resources.logs!

const schema = ref<RecordSchemaResponse>(recordSchemaResponse())
const config = computed<RecordResourceConfig>(() => schema.value.resources.logs ?? fallbackLogs)

const detail = ref<ImportBatchDetail | null>(null)
const detailLoading = ref(false)
const detailError = ref('')

const outcome = ref('all')
const searchText = ref('')
const search = ref('')
const page = ref(1)
const pageSize = ref(ROW_PAGE_SIZE)
const rows = ref<ImportBatchRow[]>([])
const rowsTotal = ref(0)
const rowsLoading = ref(false)
const rowsError = ref('')
const rowsLoaded = ref(false)

let detailSeq = 0
let rowsSeq = 0
let searchTimer: ReturnType<typeof setTimeout> | undefined
let pendingRows: { key: string; promise: Promise<void> } | null = null
let activeKey = ''

const baseBatch = computed<ImportBatchSummary | null>(() => props.record?.batch ?? null)
const summary = computed<ImportBatchSummary | null>(() => detail.value?.batch ?? baseBatch.value)
const runs = computed(() => detail.value?.runs ?? [])

function isArchiveBatch(batch: ImportBatchSummary) {
  return Boolean(batch.archiveFile || batch.archiveDate || batch.archiveMessage) || batch.id === 0
}

const isArchive = computed(() => (summary.value ? isArchiveBatch(summary.value) : false))
const runCount = computed(() => Math.max(1, Number(summary.value?.runCount ?? 1)))
const showRuns = computed(() => runCount.value > 1 || runs.value.length > 1)
const insertedCount = computed(() => Number(summary.value?.insertedCount ?? 0))
const skippedCount = computed(() => Number(summary.value?.skippedCount ?? 0))
const errorCount = computed(() => Number(summary.value?.errorCount ?? 0))

const outcomeOptions = computed<SelectOption[]>(
  () =>
    config.value.batchRowFilters ?? [
      { label: '全部', value: 'all' },
      { label: '已导入', value: 'inserted' },
      { label: '已跳过', value: 'skipped' },
      { label: '失败', value: 'error' },
    ],
)

const outcomeCounts = computed<Record<string, number>>(() => {
  const total = Number(summary.value?.totalRows ?? 0)
  return {
    all: Math.max(total, insertedCount.value + skippedCount.value + errorCount.value),
    inserted: insertedCount.value,
    skipped: skippedCount.value,
    error: errorCount.value,
  }
})

function countFor(value: string): number | null {
  return outcomeCounts.value[value] ?? null
}

const statusMeta = computed(() => {
  const status = summary.value?.status ?? ''
  const label = IMPORT_BATCH_STATUS_LABELS[status] ?? (status || '—')
  const tone = status === 'completed' ? 'success' : status === 'partial' ? 'warning' : status === 'failed' ? 'danger' : 'neutral'
  return { label, tone }
})

const title = computed(() => summary.value?.sourceBatch || '批次明细')
const subtitle = computed(() => {
  const current = summary.value
  if (!current) return ''
  if (isArchive.value) return current.archiveDate ? `归档日期 ${current.archiveDate}` : '历史归档'
  const at = current.lastImportedAt ?? current.updatedAt ?? current.createdAt
  return at ? `最近导入 ${formatDateTime(at)}` : ''
})

const rowsEmptyTitle = computed(() => {
  if (search.value) return '没有符合条件的明细'
  if (!isArchive.value && outcome.value !== 'all') return '该结果下暂无明细'
  return '暂无导入明细'
})
const rowsEmptyDescription = computed(() => (search.value ? '调整搜索关键词后再试' : ''))

function durationText(milliseconds: number) {
  const value = Number.isFinite(milliseconds) ? Math.max(0, milliseconds) : 0
  if (value < 1000) return `${Math.round(value)} ms`
  return `${(value / 1000).toFixed(1)} s`
}

function clearSearchTimer() {
  if (searchTimer !== undefined) {
    clearTimeout(searchTimer)
    searchTimer = undefined
  }
}

/** Invalidate every in-flight request and stop timers; called on close and unmount. */
function teardown() {
  detailSeq += 1
  rowsSeq += 1
  pendingRows = null
  detailLoading.value = false
  rowsLoading.value = false
  clearSearchTimer()
}

function initialize() {
  const base = baseBatch.value
  if (!base) return
  activeKey = props.record?.key ?? ''
  teardown()
  detail.value = null
  detailError.value = ''
  outcome.value = 'all'
  searchText.value = ''
  search.value = ''
  page.value = 1
  pageSize.value = ROW_PAGE_SIZE
  rows.value = []
  rowsTotal.value = 0
  rowsError.value = ''
  rowsLoaded.value = false
  if (!isArchiveBatch(base)) void loadDetail()
  void loadRows({ clear: true })
}

async function loadDetail() {
  const base = baseBatch.value
  if (!base || isArchiveBatch(base)) return
  const mySeq = ++detailSeq
  detailLoading.value = true
  detailError.value = ''
  try {
    const data = await importApi.getBatch(base.id)
    if (mySeq !== detailSeq) return
    detail.value = data
  } catch (err) {
    if (mySeq !== detailSeq) return
    detailError.value = errorMessage(err, '加载批次摘要失败')
  } finally {
    if (mySeq === detailSeq) detailLoading.value = false
  }
}

function rowsKey() {
  const base = baseBatch.value
  return JSON.stringify([
    base?.id ?? 0,
    base?.archiveFile ?? '',
    base?.archiveDate ?? '',
    base?.archiveMessage ?? '',
    outcome.value,
    search.value,
    page.value,
    pageSize.value,
  ])
}

/**
 * Rows are fetched only while the drawer is open. Filter/search/page changes start a new
 * request whose sequence wins over any older response; a same-key request is shared.
 */
function loadRows(options: { clear?: boolean } = {}): Promise<void> {
  const base = baseBatch.value
  if (!base) return Promise.resolve()
  const key = rowsKey()
  if (pendingRows?.key === key) return pendingRows.promise
  const mySeq = ++rowsSeq
  const archive = isArchiveBatch(base)
  if (options.clear) {
    rows.value = []
    rowsTotal.value = 0
    rowsLoaded.value = false
  }
  rowsLoading.value = true
  rowsError.value = ''
  const task = (async () => {
    try {
      if (archive) {
        if (!base.archiveFile || !base.archiveDate || !base.archiveMessage) {
          throw new Error('归档批次缺少定位信息，无法加载明细')
        }
        const data = await importApi.archiveRows({
          archive: base.archiveFile,
          date: base.archiveDate,
          message: base.archiveMessage,
          page: page.value,
          pageSize: pageSize.value,
          outcome: 'all',
          search: search.value,
        })
        if (mySeq !== rowsSeq) return
        rows.value = data.items
        rowsTotal.value = data.total
        rowsLoaded.value = true
      } else {
        const data = await importApi.getRows(base.id, {
          page: page.value,
          pageSize: pageSize.value,
          outcome: outcome.value,
          search: search.value,
        })
        if (mySeq !== rowsSeq) return
        rows.value = data.items
        rowsTotal.value = data.total
        rowsLoaded.value = true
        if (data.items.length === 0 && data.total > 0 && page.value > 1) {
          const maxPage = Math.max(1, Math.ceil(data.total / pageSize.value))
          if (maxPage < page.value) {
            page.value = maxPage
            // A filter may have shrunk the result while the page number stayed behind.
            void loadRows()
          }
        }
      }
    } catch (err) {
      if (mySeq !== rowsSeq) return
      rowsError.value = errorMessage(err, '加载批次明细失败')
    } finally {
      if (mySeq === rowsSeq) {
        rowsLoading.value = false
        pendingRows = null
      }
    }
  })()
  pendingRows = { key, promise: task }
  return task
}

function refreshRows() {
  if (rowsLoading.value) return
  void loadRows()
}

function setOutcome(value: string) {
  if (outcome.value === value) return
  clearSearchTimer()
  outcome.value = value
  page.value = 1
  void loadRows({ clear: true })
}

function onPageChange(payload: { page: number; pageSize: number }) {
  const sizeChanged = payload.pageSize !== pageSize.value
  page.value = payload.page
  pageSize.value = payload.pageSize
  void loadRows({ clear: sizeChanged })
}

function commitSearch() {
  clearSearchTimer()
  const next = searchText.value.trim()
  if (next === search.value) return
  search.value = next
  page.value = 1
  void loadRows({ clear: true })
}

function onSearchInput(value: string) {
  searchText.value = value
  clearSearchTimer()
  const next = value.trim()
  if (next === search.value) return
  if (next === '') {
    commitSearch()
    return
  }
  searchTimer = setTimeout(() => {
    searchTimer = undefined
    commitSearch()
  }, 300)
}

function onVisibility(value: boolean) {
  emit('update:modelValue', value)
}

function close() {
  emit('update:modelValue', false)
}

async function loadSchema() {
  try {
    const remote = await recordsApi.schema()
    if (remote?.resources?.logs) schema.value = remote
  } catch {
    // Keep the bundled metadata; the drawer still renders from the local config.
  }
}

watch(
  () => props.modelValue,
  (open) => {
    if (open) initialize()
    else teardown()
  },
)

watch(
  () => props.record,
  (next) => {
    if (!props.modelValue) return
    const key = next?.key ?? ''
    if (key !== activeKey) initialize()
  },
)

onMounted(() => {
  void loadSchema()
})

onBeforeUnmount(() => {
  teardown()
})
</script>

<template>
  <AppDrawer
    :model-value="modelValue"
    :title="title"
    eyebrow="导入批次"
    icon="import"
    :description="subtitle"
    size="min(880px, 100vw)"
    @update:model-value="onVisibility"
  >
    <div v-if="!summary" class="batch-drawer" data-testid="batch-drawer">
      <StatePanel type="info" title="未选择批次" />
    </div>

    <div v-else class="batch-drawer" data-testid="batch-drawer">
      <div class="batch-drawer__top">
        <span class="badge" :class="`badge--${statusMeta.tone}`" data-testid="batch-status">
          <span class="badge__dot" aria-hidden="true" />{{ statusMeta.label }}
        </span>
        <span v-if="isArchive" class="badge badge--outline">历史归档 · 只读</span>
        <span v-if="summary.legacy" class="badge badge--outline">历史迁移</span>
        <span v-if="runCount > 1" class="badge badge--accent">合并 {{ runCount }} 次</span>
        <span v-if="detailLoading" class="toolbar-note">
          <AppIcon name="spinner" spin size="xs" />正在同步摘要
        </span>
      </div>

      <div v-if="detailError" class="inline-banner inline-banner--warning" role="alert">
        <AppIcon name="warning" size="sm" />
        <div class="inline-banner__body">批次摘要同步失败：{{ detailError }}</div>
        <div class="inline-banner__actions">
          <el-button size="small" @click="loadDetail">重试</el-button>
        </div>
      </div>

      <div v-if="isArchive" class="inline-banner inline-banner--info" role="status">
        <AppIcon name="lock" size="sm" />
        <div class="inline-banner__body">历史归档 · 只读，明细来自归档库。</div>
      </div>

      <RecordDetail :fields="config.batchDetailFields ?? []" :record="summary" />

      <div v-if="!isArchive && (errorCount > 0 || skippedCount > 0)" class="batch-quick">
        <span class="batch-quick__label">快速查看</span>
        <button
          v-if="errorCount > 0"
          type="button"
          class="row-action row-action--danger"
          data-testid="batch-quick-error"
          @click="setOutcome('error')"
        >
          <AppIcon name="error" size="xs" />查看失败项 {{ errorCount }}
        </button>
        <button
          v-if="skippedCount > 0"
          type="button"
          class="row-action"
          data-testid="batch-quick-skipped"
          @click="setOutcome('skipped')"
        >
          <AppIcon name="minus" size="xs" />查看已跳过 {{ skippedCount }}
        </button>
      </div>

      <section v-if="showRuns" class="batch-runs">
        <div class="batch-runs__head">
          <h3 class="detail-section__title">导入记录</h3>
          <span class="toolbar-note"><AppIcon name="info" size="xs" />同一批次追加合并</span>
        </div>
        <ul v-if="runs.length" class="batch-run-list">
          <li v-for="run in runs" :key="run.id" class="batch-run">
            <div class="batch-run__head">
              <span class="batch-run__time"><AppIcon name="clock" size="xs" />{{ formatDateTime(run.createdAt) }}</span>
              <span class="batch-run__file" :title="run.fileName">{{ run.fileName || '—' }}</span>
            </div>
            <div class="batch-run__stats">
              <span class="batch-stat batch-stat--success">新增 <strong>{{ run.insertedCount }}</strong></span>
              <span class="batch-stat">跳过 <strong>{{ run.skippedCount }}</strong></span>
              <span class="batch-stat" :class="{ 'batch-stat--danger': run.errorCount > 0 }">
                失败 <strong>{{ run.errorCount }}</strong>
              </span>
              <span class="batch-stat">{{ durationText(run.durationMs) }}</span>
            </div>
          </li>
        </ul>
        <p v-else class="batch-runs__empty">暂无运行明细</p>
      </section>

      <section class="batch-rows">
        <div class="batch-rows__head">
          <h3 class="detail-section__title">导入明细</h3>
          <span v-if="rowsLoaded" class="batch-rows__total" data-testid="batch-rows-total">共 {{ rowsTotal }} 条</span>
        </div>

        <div class="batch-rows__toolbar toolbar">
          <div v-if="!isArchive" class="segmented" role="group" aria-label="按导入结果筛选">
            <button
              v-for="option in outcomeOptions"
              :key="option.value"
              type="button"
              class="segmented__item"
              :class="{ 'is-active': outcome === option.value }"
              :aria-pressed="outcome === option.value"
              :data-testid="`batch-outcome-${option.value}`"
              @click="setOutcome(option.value)"
            >
              {{ option.label }}
              <span v-if="countFor(option.value) !== null" class="segmented__count">{{ countFor(option.value) }}</span>
            </button>
          </div>

          <el-input
            :model-value="searchText"
            class="filter-search batch-search"
            data-testid="batch-row-search"
            :placeholder="isArchive ? '搜索 PID / DID' : '搜索 PID / DID / 说明'"
            aria-label="搜索批次明细"
            clearable
            @update:model-value="onSearchInput"
            @keyup.enter="commitSearch"
          >
            <template #prefix><AppIcon name="search" size="sm" /></template>
          </el-input>

          <span class="toolbar__spacer" />

          <el-button
            v-if="!isArchive"
            data-testid="batch-row-refresh"
            :loading="rowsLoading"
            :disabled="rowsLoading"
            @click="refreshRows"
          >
            <AppIcon v-if="!rowsLoading" name="refresh" size="sm" />刷新
          </el-button>
        </div>

        <StatePanel
          v-if="rowsError && !rows.length && !rowsLoading"
          type="error"
          title="加载明细失败"
          :description="rowsError"
          action-label="重试"
          @action="refreshRows"
        />

        <template v-else>
          <div v-if="rowsError && rows.length" class="inline-banner inline-banner--warning list-error" role="alert">
            <AppIcon name="warning" size="sm" />
            <div class="inline-banner__body">刷新失败：{{ rowsError }}</div>
            <div class="inline-banner__actions">
              <el-button size="small" @click="refreshRows">重试</el-button>
            </div>
          </div>

          <RecordTable
            data-testid="batch-rows-table"
            :columns="config.batchRowColumns ?? []"
            :rows="rows"
            :loading="rowsLoading"
            row-key="id"
            :show-index="false"
            :page="page"
            :page-size="pageSize"
            :empty-title="rowsEmptyTitle"
            :empty-description="rowsEmptyDescription"
          />

          <AppPagination
            v-if="rowsTotal > 0"
            data-testid="batch-rows-pagination"
            :page="page"
            :page-size="pageSize"
            :total="rowsTotal"
            :page-sizes="ROW_PAGE_SIZES"
            :disabled="rowsLoading"
            @change="onPageChange"
          />
        </template>
      </section>
    </div>

    <template #footer>
      <el-button @click="close">关闭</el-button>
    </template>
  </AppDrawer>
</template>
