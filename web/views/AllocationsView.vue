<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter, type LocationQuery } from 'vue-router'
import type { AllocationFacets, AuthCodeRecord } from '../../shared/contracts'
import {
  recordSchemaResponse,
  type FilterOptionsSource,
  type RecordResourceConfig,
  type RecordSchemaResponse,
  type SelectOption,
} from '../../shared/record-config'
import { errorMessage, recordsApi, type AllocationQueryParams } from '../api'
import AppDrawer from '../components/AppDrawer.vue'
import AppIcon from '../components/AppIcon.vue'
import AppPagination from '../components/AppPagination.vue'
import ContentCard from '../components/ContentCard.vue'
import PageHeader from '../components/PageHeader.vue'
import RecordDetail from '../components/RecordDetail.vue'
import RecordFilters from '../components/RecordFilters.vue'
import RecordTable from '../components/RecordTable.vue'
import StatePanel from '../components/StatePanel.vue'
import { useAutoRefresh } from '../composables/useAutoRefresh'
import { toast } from '../composables/useToast'
import { formatTimeOfDay } from '../utils/time'

type SortField = 'assignedAt' | 'createdAt' | 'pid' | 'did' | 'sourceBatch'
type SortDir = 'asc' | 'desc'

type AllocationState = {
  page: number
  pageSize: number
  search: string
  pid: string
  sourceBatch: string
  sortBy: SortField
  sortDir: SortDir
}

const SORT_FIELDS: SortField[] = ['assignedAt', 'createdAt', 'pid', 'did', 'sourceBatch']
const fallbackAllocations = recordSchemaResponse().resources.allocations!

const route = useRoute()
const router = useRouter()

const schema = ref<RecordSchemaResponse>(recordSchemaResponse())
const config = computed<RecordResourceConfig>(() => schema.value.resources.allocations ?? fallbackAllocations)
const pageSizes = computed<number[]>(() => (config.value.pageSizes?.length ? config.value.pageSizes : [20, 50, 100]))
const defaultSort = computed<{ field: SortField; order: SortDir }>(() => {
  const candidate = config.value.defaultSort
  if (candidate && SORT_FIELDS.includes(candidate.field as SortField)) {
    return { field: candidate.field as SortField, order: candidate.order === 'asc' ? 'asc' : 'desc' }
  }
  return { field: 'assignedAt', order: 'desc' }
})

function queryText(value: unknown): string {
  if (Array.isArray(value)) return value.length ? String(value[0] ?? '') : ''
  return value === undefined || value === null ? '' : String(value)
}

function positiveInt(value: unknown, fallback: number): number {
  const parsed = Number(queryText(value))
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback
}

function readQuery(source: LocationQuery): AllocationState {
  const sizes = pageSizes.value
  const requestedSize = positiveInt(source.pageSize, 20)
  const fallback = defaultSort.value
  const sortByRaw = queryText(source.sortBy)
  const sortDirRaw = queryText(source.sortDir)
  const sortBy = SORT_FIELDS.includes(sortByRaw as SortField) ? (sortByRaw as SortField) : fallback.field
  const sortDir: SortDir = sortDirRaw === 'asc' || sortDirRaw === 'desc' ? sortDirRaw : fallback.order
  return {
    page: positiveInt(source.page, 1),
    pageSize: sizes.includes(requestedSize) ? requestedSize : (sizes[0] ?? 20),
    search: queryText(source.search),
    pid: queryText(source.pid),
    sourceBatch: queryText(source.sourceBatch),
    sortBy,
    sortDir,
  }
}

function stateEquals(left: AllocationState, right: AllocationState) {
  return (
    left.page === right.page &&
    left.pageSize === right.pageSize &&
    left.search === right.search &&
    left.pid === right.pid &&
    left.sourceBatch === right.sourceBatch &&
    left.sortBy === right.sortBy &&
    left.sortDir === right.sortDir
  )
}

function locationRecord(source: LocationQuery): Record<string, string> {
  const record: Record<string, string> = {}
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined || value === null) continue
    record[key] = Array.isArray(value) ? String(value[0] ?? '') : String(value)
  }
  return record
}

function recordsEqual(left: Record<string, string>, right: Record<string, string>) {
  const leftKeys = Object.keys(left)
  const rightKeys = Object.keys(right)
  if (leftKeys.length !== rightKeys.length) return false
  return leftKeys.every((key) => left[key] === right[key])
}

const query = reactive<AllocationState>(readQuery(route.query))

function buildUrlQuery(): Record<string, string> {
  const next: Record<string, string> = { page: String(query.page), pageSize: String(query.pageSize) }
  if (query.search !== '') next.search = query.search
  if (query.pid) next.pid = query.pid
  if (query.sourceBatch) next.sourceBatch = query.sourceBatch
  const defaults = defaultSort.value
  if (query.sortBy !== defaults.field || query.sortDir !== defaults.order) {
    next.sortBy = query.sortBy
    next.sortDir = query.sortDir
  }
  return next
}

const rows = ref<AuthCodeRecord[]>([])
const total = ref(0)
const loading = ref(true)
const refreshing = ref(false)
const error = ref('')
const lastSyncAt = ref<Date | null>(null)
const facets = ref<AllocationFacets>({ pids: [], batches: [] })

const selectedIds = ref<number[]>([])
const tableRef = ref<{ clearSelection: () => void } | null>(null)
const exportingCurrent = ref(false)
const exportingSelected = ref(false)

const detailOpen = ref(false)
const detailRecord = ref<AuthCodeRecord | null>(null)

// A 3s throttle keeps a 5s cadence even when the initial/query load finishes a little after a
// timer tick; the shared throttle at exactly the interval would otherwise skip every other tick.
const { autoRefresh, markRun } = useAutoRefresh(() => fetchAllocations('background'), 5000, {
  pause: () => detailOpen.value,
  throttleMs: 3000,
})

const filterOptions = computed<Partial<Record<FilterOptionsSource, SelectOption[]>>>(() => {
  const pids: SelectOption[] = facets.value.pids.map((item) => ({
    label: item.remark ? `${item.pid} · ${item.remark}` : item.pid,
    value: item.pid,
  }))
  if (query.pid && !pids.some((option) => option.value === query.pid)) pids.unshift({ label: query.pid, value: query.pid })
  const batches: SelectOption[] = facets.value.batches.map((item) => ({
    label: `${item.sourceBatch}（${item.count}）`,
    value: item.sourceBatch,
  }))
  if (query.sourceBatch && !batches.some((option) => option.value === query.sourceBatch)) {
    batches.unshift({ label: query.sourceBatch, value: query.sourceBatch })
  }
  return { pids, batches }
})

const hasActiveFilters = computed(() => Boolean(query.search.trim() || query.pid || query.sourceBatch))
const emptyTitle = '暂无分配记录'
const emptyDescription = computed(() => (hasActiveFilters.value ? '调整筛选条件后再试' : ''))
const emptyActionLabel = computed(() => (hasActiveFilters.value ? '清除筛选' : ''))

const sortFieldLabel = computed(() => {
  const column = config.value.columns.find((item) => item.key === query.sortBy)
  if (column) return column.label
  if (query.sortBy === 'createdAt') return '创建时间'
  return query.sortBy
})
const sortDirLabel = computed(() => (query.sortDir === 'asc' ? '升序' : '降序'))
const sortSummary = computed(() => `${sortFieldLabel.value} · ${sortDirLabel.value}`)
const initialSort = computed(() => ({ field: query.sortBy, order: query.sortDir }))
// Re-keying the table keeps Element's header indicator in sync when the server fallback or a
// direction toggle changes the sort outside Element's own cycle.
const tableSortKey = computed(() => `${query.sortBy}:${query.sortDir}`)
const lastSyncText = computed(() => (lastSyncAt.value ? `已同步 ${formatTimeOfDay(lastSyncAt.value)}` : '尚未同步'))

let requestSeq = 0
let pending: { key: string; seq: number; promise: Promise<void> } | null = null
let searchTimer: ReturnType<typeof setTimeout> | undefined
let suppressSearchWatch = false
let clearEmitsSubmit = false

function currentKey() {
  return JSON.stringify([
    query.page,
    query.pageSize,
    query.search.trim(),
    query.pid,
    query.sourceBatch,
    query.sortBy,
    query.sortDir,
  ])
}

function apiQuery(ids?: number[]): AllocationQueryParams {
  return {
    page: query.page,
    pageSize: query.pageSize,
    search: query.search.trim(),
    pid: query.pid,
    sourceBatch: query.sourceBatch,
    sortBy: query.sortBy,
    sortDir: query.sortDir,
    ...(ids && ids.length ? { ids } : {}),
  }
}

function clearSearchTimer() {
  if (searchTimer !== undefined) {
    clearTimeout(searchTimer)
    searchTimer = undefined
  }
}

async function syncRoute() {
  const next = buildUrlQuery()
  if (recordsEqual(locationRecord(route.query), next)) return
  try {
    await router.replace({ path: '/allocations', query: next })
  } catch {
    // A route guard redirected (for example after the session expired); the view is unmounting.
  }
}

/**
 * One request pipeline for query loads, manual refreshes and auto-refresh ticks.
 * Older responses are ignored by sequence; a background tick never overlaps an in-flight load.
 */
function fetchAllocations(kind: 'query' | 'refresh' | 'background' = 'query'): Promise<void> {
  const key = currentKey()
  if (kind === 'background') {
    if (pending || loading.value) return Promise.resolve()
  } else if (pending && pending.key === key) {
    return pending.promise
  }
  const mySeq = ++requestSeq
  if (kind !== 'background') loading.value = true
  const task = (async () => {
    try {
      const data = await recordsApi.listAllocations(apiQuery())
      if (mySeq !== requestSeq) return
      rows.value = data.items
      total.value = data.total
      error.value = ''
      lastSyncAt.value = new Date()
      markRun()
    } catch (err) {
      if (mySeq !== requestSeq) return
      error.value = errorMessage(err, '加载分配记录失败')
    } finally {
      if (mySeq === requestSeq) loading.value = false
      if (pending && pending.seq === mySeq) pending = null
    }
  })()
  pending = { key, seq: mySeq, promise: task }
  return task
}

async function reload() {
  await syncRoute()
  await fetchAllocations('query')
}

function retryLoad() {
  void fetchAllocations('refresh')
}

async function manualRefresh() {
  if (refreshing.value) return
  refreshing.value = true
  try {
    await fetchAllocations('refresh')
  } finally {
    refreshing.value = false
  }
}

async function loadSchema() {
  try {
    const remote = await recordsApi.schema()
    if (remote?.resources?.allocations) schema.value = remote
  } catch {
    // Keep the bundled metadata; the page remains usable without the schema endpoint.
  }
}

async function loadFacets(silent = false) {
  try {
    facets.value = await recordsApi.allocationFacets()
  } catch (err) {
    if (!silent) {
      toast.error(errorMessage(err, '筛选选项加载失败'), {
        actionLabel: '重试',
        onAction: () => loadFacets(),
      })
    }
  }
}

watch(
  () => query.search,
  () => {
    if (suppressSearchWatch) return
    clearSearchTimer()
    searchTimer = setTimeout(() => {
      searchTimer = undefined
      query.page = 1
      void reload()
    }, 350)
  },
  { flush: 'sync' },
)

watch(
  () => route.query,
  () => {
    if (route.path !== '/allocations') return
    const next = readQuery(route.query)
    if (stateEquals(next, query)) return
    suppressSearchWatch = true
    Object.assign(query, next)
    suppressSearchWatch = false
    clearSearchTimer()
    error.value = ''
    void fetchAllocations('query')
  },
)

function onFilterChange(key: string, value: unknown) {
  clearSearchTimer()
  clearEmitsSubmit = false
  if (key === 'search') {
    suppressSearchWatch = true
    query.search = ''
    suppressSearchWatch = false
    clearEmitsSubmit = true
    query.page = 1
    void reload()
    return
  }
  if (key === 'pid') query.pid = String(value ?? '')
  else if (key === 'sourceBatch') query.sourceBatch = String(value ?? '')
  if (value === '' || value === null || value === undefined) clearEmitsSubmit = true
  query.page = 1
  void reload()
}

function onFiltersSubmit() {
  clearSearchTimer()
  if (clearEmitsSubmit) {
    clearEmitsSubmit = false
    return
  }
  clearEmitsSubmit = false
  query.page = 1
  void reload()
}

function clearFilters() {
  clearSearchTimer()
  clearEmitsSubmit = false
  suppressSearchWatch = true
  query.search = ''
  query.pid = ''
  query.sourceBatch = ''
  suppressSearchWatch = false
  query.page = 1
  void reload()
}

function onFiltersReset() {
  clearFilters()
}

function onEmptyAction() {
  if (hasActiveFilters.value) clearFilters()
}

function onSortChange(payload: { field: string; order: 'asc' | 'desc' | null }) {
  clearSearchTimer()
  clearEmitsSubmit = false
  const defaults = defaultSort.value
  const validField = payload.field && SORT_FIELDS.includes(payload.field as SortField)
  if (validField && payload.order) {
    query.sortBy = payload.field as SortField
    query.sortDir = payload.order
  } else if (query.sortBy === defaults.field && query.sortDir === defaults.order) {
    // Element first cycles the active default column to "unsorted". Treating that click as a
    // direction toggle makes the first header click actually reverse the order; the sort note
    // keeps the effective sort (and the re-keyed header indicator) visible.
    query.sortDir = defaults.order === 'desc' ? 'asc' : 'desc'
  } else {
    query.sortBy = defaults.field
    query.sortDir = defaults.order
  }
  selectedIds.value = []
  query.page = 1
  void reload()
}

function onPageChange(payload: { page: number; pageSize: number }) {
  clearEmitsSubmit = false
  if (searchTimer !== undefined) {
    clearSearchTimer()
    query.page = 1
    void reload()
    return
  }
  query.page = payload.page
  query.pageSize = payload.pageSize
  void reload()
}

function onSelectionChange(selected: Record<string, any>[]) {
  selectedIds.value = selected.map((row) => Number(row.id)).filter((id) => Number.isFinite(id))
}

function clearSelection() {
  tableRef.value?.clearSelection()
  selectedIds.value = []
}

async function exportCurrent() {
  if (exportingCurrent.value || exportingSelected.value) return
  exportingCurrent.value = true
  try {
    const saved = await recordsApi.exportAllocations(apiQuery())
    toast.success(`已导出 ${saved.filename}`)
  } catch (err) {
    toast.error(errorMessage(err, '导出失败'))
  } finally {
    exportingCurrent.value = false
  }
}

async function exportSelected() {
  if (exportingSelected.value || exportingCurrent.value) return
  const ids = [...selectedIds.value]
  if (!ids.length) return
  exportingSelected.value = true
  try {
    await recordsApi.exportAllocations(apiQuery(ids))
    toast.success(`已导出 ${ids.length} 条所选记录`)
  } catch (err) {
    toast.error(errorMessage(err, '导出所选失败'))
  } finally {
    exportingSelected.value = false
  }
}

function openDetail(row: AuthCodeRecord) {
  detailRecord.value = row
  detailOpen.value = true
}

function onDetailVisible(value: boolean) {
  detailOpen.value = value
}

async function copyPayload() {
  const record = detailRecord.value
  if (!record) return
  const text = JSON.stringify(record.payload ?? {}, null, 2)
  if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
    toast.error('当前环境不支持剪贴板，请手动复制')
    return
  }
  try {
    await navigator.clipboard.writeText(text)
    toast.success('载荷已复制')
  } catch {
    toast.error('复制失败，请手动选择文本复制')
  }
}

onMounted(() => {
  void loadSchema()
  void loadFacets()
  void (async () => {
    await syncRoute()
    await fetchAllocations('query')
  })()
})

onBeforeUnmount(() => {
  clearSearchTimer()
  requestSeq += 1
})
</script>

<template>
  <div class="records-page records-allocations">
    <PageHeader title="分配记录">
      <template #actions>
        <el-button
          data-testid="alloc-export-current"
          :loading="exportingCurrent"
          :disabled="exportingCurrent || exportingSelected"
          @click="exportCurrent"
        >
          <AppIcon v-if="!exportingCurrent" name="download" size="sm" />导出当前
        </el-button>
        <el-button data-testid="alloc-refresh" :loading="refreshing" :disabled="refreshing" @click="manualRefresh">
          <AppIcon v-if="!refreshing" name="refresh" size="sm" />刷新
        </el-button>
      </template>
    </PageHeader>

    <ContentCard>
      <RecordFilters
        data-testid="alloc-filters"
        :filters="config.filters"
        :model="query"
        :options="filterOptions"
        :reset-disabled="!hasActiveFilters"
        @change="onFilterChange"
        @submit="onFiltersSubmit"
        @reset="onFiltersReset"
      />

      <div class="list-meta">
        <div class="list-meta__group">
          <span class="sort-note" data-testid="alloc-sort-note"><AppIcon name="sort" size="xs" />排序：{{ sortSummary }}</span>
        </div>
        <div class="list-meta__group">
          <button
            type="button"
            class="toggle-switch"
            role="switch"
            data-testid="alloc-auto-refresh"
            :aria-checked="autoRefresh"
            title="每 5 秒自动同步当前页"
            @click="autoRefresh = !autoRefresh"
          >
            <span class="toggle-switch__track" aria-hidden="true"><span class="toggle-switch__thumb" /></span>
            <span>自动刷新</span>
          </button>
          <span class="sync-note" role="status" aria-live="polite" data-testid="alloc-last-sync">
            <AppIcon name="clock" size="xs" />{{ lastSyncText }}
          </span>
        </div>
      </div>

      <div v-if="selectedIds.length" class="selection-bar" data-testid="alloc-selection-bar" role="status">
        <span class="selection-bar__count">已选 {{ selectedIds.length }} 条</span>
        <span class="selection-bar__spacer" />
        <el-button text size="small" data-testid="alloc-clear-selection" @click="clearSelection">清除选择</el-button>
        <el-button
          type="primary"
          plain
          data-testid="alloc-export-selected"
          :loading="exportingSelected"
          :disabled="exportingSelected || exportingCurrent"
          @click="exportSelected"
        >
          <AppIcon v-if="!exportingSelected" name="download" size="sm" />导出所选
        </el-button>
      </div>

      <div v-if="error && rows.length" class="inline-banner inline-banner--warning list-error" role="alert">
        <AppIcon name="warning" size="sm" />
        <div class="inline-banner__body">刷新失败：{{ error }}</div>
        <div class="inline-banner__actions">
          <el-button size="small" @click="retryLoad">重试</el-button>
        </div>
      </div>

      <StatePanel
        v-if="error && !rows.length && !loading"
        type="error"
        title="加载分配记录失败"
        :description="error"
        action-label="重试"
        @action="retryLoad"
      />

      <template v-else>
        <RecordTable
          ref="tableRef"
          :key="tableSortKey"
          data-testid="alloc-table"
          :columns="config.columns"
          :rows="rows"
          :loading="loading"
          selectable
          row-key="id"
          :page="query.page"
          :page-size="query.pageSize"
          :initial-sort="initialSort"
          :actions-width="104"
          :empty-title="emptyTitle"
          :empty-description="emptyDescription"
          :empty-action-label="emptyActionLabel"
          @selection-change="onSelectionChange"
          @sort-change="onSortChange"
          @empty-action="onEmptyAction"
        >
          <template #actions="{ row }">
            <button
              type="button"
              class="row-action row-action--accent"
              :data-testid="`alloc-detail-${row.id}`"
              :aria-label="`查看 ${row.did} 详情`"
              @click="openDetail(row)"
            >
              <AppIcon name="eye" size="xs" /><span>详情</span>
            </button>
          </template>
        </RecordTable>

        <AppPagination
          v-if="total > 0"
          data-testid="alloc-pagination"
          :page="query.page"
          :page-size="query.pageSize"
          :total="total"
          :page-sizes="pageSizes"
          :disabled="loading"
          @change="onPageChange"
        />
      </template>
    </ContentCard>

    <AppDrawer
      :model-value="detailOpen"
      title="分配详情"
      eyebrow="分配记录"
      icon="allocations"
      :description="detailRecord ? `${detailRecord.pid} · ${detailRecord.did}` : ''"
      size="min(680px, 100vw)"
      @update:model-value="onDetailVisible"
    >
      <template v-if="detailRecord">
        <RecordDetail :fields="config.detailFields" :record="detailRecord" />
      </template>
      <template #footer>
        <el-button data-testid="alloc-copy-payload" @click="copyPayload">
          <AppIcon name="copy" size="sm" />复制载荷
        </el-button>
        <el-button data-testid="alloc-detail-close" @click="onDetailVisible(false)">关闭</el-button>
      </template>
    </AppDrawer>
  </div>
</template>
