<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter, type LocationQuery } from 'vue-router'
import type { ImportBatchSummary, OperationRecord } from '../../shared/contracts'
import {
  AUDIT_ACTIONS,
  AUDIT_ACTION_MAP,
  recordSchemaResponse,
  type FilterOptionsSource,
  type RecordResourceConfig,
  type RecordSchemaResponse,
  type SelectOption,
} from '../../shared/record-config'
import { errorMessage, importApi, recordsApi, type ArchiveOption, type LogQuery } from '../api'
import AppDrawer from '../components/AppDrawer.vue'
import AppIcon from '../components/AppIcon.vue'
import AppPagination from '../components/AppPagination.vue'
import BatchDetailDrawer from '../components/BatchDetailDrawer.vue'
import ContentCard from '../components/ContentCard.vue'
import PageHeader from '../components/PageHeader.vue'
import RecordDetail from '../components/RecordDetail.vue'
import RecordFilters from '../components/RecordFilters.vue'
import RecordTable from '../components/RecordTable.vue'
import StatePanel from '../components/StatePanel.vue'
import { useAutoRefresh } from '../composables/useAutoRefresh'
import { toast } from '../composables/useToast'
import { mergeOperationRecordPage } from '../utils/mergeRecords'
import { formatDateTime, formatTimeOfDay } from '../utils/time'

type LogSortDir = 'asc' | 'desc'

type LogState = {
  page: number
  pageSize: number
  search: string
  actions: string[]
  archive: string
  sortDir: LogSortDir
  batch: string
}

const FILTERABLE_ACTION_KEYS = new Set(
  AUDIT_ACTIONS.filter((item) => item.filterable !== false).map((item) => item.key),
)
const fallbackLogs = recordSchemaResponse().resources.logs!

const route = useRoute()
const router = useRouter()

const schema = ref<RecordSchemaResponse>(recordSchemaResponse())
const config = computed<RecordResourceConfig>(() => schema.value.resources.logs ?? fallbackLogs)
const pageSizes = computed<number[]>(() => (config.value.pageSizes?.length ? config.value.pageSizes : [20, 50, 100]))

function queryText(value: unknown): string {
  if (Array.isArray(value)) return value.length ? String(value[0] ?? '') : ''
  return value === undefined || value === null ? '' : String(value)
}

function positiveInt(value: unknown, fallback: number): number {
  const parsed = Number(queryText(value))
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback
}

function readQuery(source: LocationQuery): LogState {
  const sizes = pageSizes.value
  const requestedSize = positiveInt(source.pageSize, 20)
  const archive = queryText(source.archive)
  const rawBatch = queryText(source.batch).trim()
  const batch = !archive && /^\d+$/.test(rawBatch) && Number(rawBatch) > 0 ? String(Number(rawBatch)) : ''
  const actionsRaw = queryText(source.actions)
  const actions = Array.from(
    new Set(
      actionsRaw
        .split(',')
        .map((item) => item.trim())
        .filter((item) => FILTERABLE_ACTION_KEYS.has(item)),
    ),
  ).sort()
  return {
    page: positiveInt(source.page, 1),
    pageSize: sizes.includes(requestedSize) ? requestedSize : (sizes[0] ?? 20),
    search: queryText(source.search),
    actions,
    archive,
    sortDir: queryText(source.sortDir) === 'asc' ? 'asc' : 'desc',
    batch,
  }
}

function stateEquals(left: LogState, right: LogState) {
  return (
    left.page === right.page &&
    left.pageSize === right.pageSize &&
    left.search === right.search &&
    left.actions.join(',') === right.actions.join(',') &&
    left.archive === right.archive &&
    left.sortDir === right.sortDir &&
    left.batch === right.batch
  )
}

function listParts(state: LogState) {
  return [state.page, state.pageSize, state.search.trim(), state.actions, state.archive, state.sortDir]
}

function snapshotState(): LogState {
  return { ...query, actions: [...query.actions] }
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

const query = reactive<LogState>(readQuery(route.query))

function buildUrlQuery(): Record<string, string> {
  const next: Record<string, string> = { page: String(query.page), pageSize: String(query.pageSize) }
  if (query.search !== '') next.search = query.search
  if (query.actions.length) next.actions = query.actions.join(',')
  if (query.archive) next.archive = query.archive
  if (query.sortDir === 'asc') next.sortDir = 'asc'
  if (query.batch && !query.archive) next.batch = query.batch
  return next
}

const rows = ref<OperationRecord[]>([])
const total = ref(0)
const loading = ref(true)
const refreshing = ref(false)
const error = ref('')
const lastSyncAt = ref<Date | null>(null)
const archives = ref<ArchiveOption[]>([])
const exporting = ref(false)

const batchDrawerOpen = ref(false)
const batchRecord = ref<OperationRecord | null>(null)
const auditOpen = ref(false)
const auditRecord = ref<OperationRecord | null>(null)
const batchOpening = ref(false)

const detailOpen = computed(() => batchDrawerOpen.value || auditOpen.value)
// A 3s throttle keeps a 5s cadence even when the initial/query load finishes a little after a
// timer tick; the shared throttle at exactly the interval would otherwise skip every other tick.
const { autoRefresh, markRun } = useAutoRefresh(() => loadBackground(), 5000, {
  pause: () => detailOpen.value || query.archive !== '',
  throttleMs: 3000,
})

const isArchive = computed(() => query.archive !== '')
const autoRefreshActive = computed(() => autoRefresh.value && !isArchive.value)
const hasLogFilters = computed(() => Boolean(query.search.trim() || query.actions.length || query.archive))
const emptyTitle = computed(() => (hasLogFilters.value ? '没有符合条件的记录' : '还没有操作记录'))
const emptyDescription = computed(() => (hasLogFilters.value ? '调整筛选条件后再试' : ''))
const emptyActionLabel = computed(() => (hasLogFilters.value ? '清除筛选' : ''))

const sortDirLabel = computed(() => (query.sortDir === 'asc' ? '升序' : '降序'))
const sortFieldLabel = computed(() => config.value.columns.find((item) => item.key === 'createdAt')?.label ?? '时间')
const sortSummary = computed(() => `${sortFieldLabel.value} · ${sortDirLabel.value}`)
const initialSort = computed(() => ({ field: 'createdAt', order: query.sortDir }))
// Re-keying the table keeps Element's header indicator in sync when the server fallback or a
// direction toggle changes the sort outside Element's own cycle.
const tableSortKey = computed(() => `createdAt:${query.sortDir}`)
const lastSyncText = computed(() => (lastSyncAt.value ? `已同步 ${formatTimeOfDay(lastSyncAt.value)}` : '尚未同步'))

const selectedArchive = computed(() => archives.value.find((item) => item.file === query.archive) ?? null)
const archiveSummary = computed(() => {
  if (!query.archive) return ''
  const info = selectedArchive.value
  if (!info) return `归档文件：${query.archive}`
  const range = info.oldestAt || info.newestAt ? ` · ${formatDateTime(info.oldestAt)} 至 ${formatDateTime(info.newestAt)}` : ''
  return `${info.label}，共 ${info.count} 条${range}`
})

const filterOptions = computed<Partial<Record<FilterOptionsSource, SelectOption[]>>>(() => {
  const list: SelectOption[] = [{ label: '当前日志', value: '' }]
  for (const item of archives.value) list.push({ label: `${item.label}（${item.count} 条）`, value: item.file })
  if (query.archive && !list.some((option) => option.value === query.archive)) {
    list.push({ label: query.archive, value: query.archive })
  }
  return { archives: list }
})

const auditAction = computed(() => {
  const key = auditRecord.value?.action ?? ''
  return AUDIT_ACTION_MAP[key] ?? { key, label: key || '—', tone: 'neutral' as const }
})

let listSeq = 0
let pendingList: { key: string; seq: number; promise: Promise<void> } | null = null
let searchTimer: ReturnType<typeof setTimeout> | undefined
let suppressSearchWatch = false
let clearEmitsSubmit = false
let archivesSeq = 0
let batchOpenSeq = 0

function buildLogQuery(): LogQuery {
  return {
    page: query.page,
    pageSize: query.pageSize,
    search: query.search.trim(),
    actions: [...query.actions],
    archive: query.archive,
    sortDir: query.sortDir,
  }
}

function listKey() {
  return JSON.stringify(listParts(query))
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
    await router.replace({ path: '/logs', query: next })
  } catch {
    // A route guard redirected (for example after the session expired); the view is unmounting.
  }
}

function loadLogs(kind: 'query' | 'refresh' = 'query'): Promise<void> {
  const key = listKey()
  if (pendingList && pendingList.key === key) return pendingList.promise
  const mySeq = ++listSeq
  loading.value = true
  const snapshot = buildLogQuery()
  const task = (async () => {
    try {
      const data = await recordsApi.listLogs(snapshot)
      if (mySeq !== listSeq) return
      rows.value = data.items
      total.value = data.total
      error.value = ''
      lastSyncAt.value = new Date()
      markRun()
      if (data.items.length === 0 && data.total > 0 && query.page > 1) {
        const maxPage = Math.max(1, Math.ceil(data.total / query.pageSize))
        if (maxPage < query.page) {
          query.page = maxPage
          void syncRoute()
          void loadLogs('query')
        }
      }
    } catch (err) {
      if (mySeq !== listSeq) return
      error.value = errorMessage(err, '加载操作记录失败')
    } finally {
      if (mySeq === listSeq) loading.value = false
      if (pendingList?.seq === mySeq) pendingList = null
    }
  })()
  pendingList = { key, seq: mySeq, promise: task }
  return task
}

async function reload() {
  await syncRoute()
  await loadLogs('query')
}

/**
 * Five-second background sync: merge the fresh page so an import batch keeps one row whose
 * counters update in place (new rows on page 1 enter from the top). Failures keep the data.
 */
async function loadBackground() {
  if (pendingList || loading.value || query.archive) return
  const mySeq = listSeq
  const snapshot = buildLogQuery()
  const snapshotKey = JSON.stringify(listParts(query))
  try {
    const data = await recordsApi.listLogs(snapshot)
    if (mySeq !== listSeq || pendingList || loading.value) return
    if (listKey() !== snapshotKey) return
    rows.value = mergeOperationRecordPage(rows.value, data.items, {
      page: snapshot.page,
      pageSize: snapshot.pageSize,
      sortDir: snapshot.sortDir,
    })
    total.value = data.total
    error.value = ''
    lastSyncAt.value = new Date()
    markRun()
  } catch (err) {
    if (mySeq !== listSeq) return
    error.value = errorMessage(err, '自动同步失败')
  }
}

function retryList() {
  void loadLogs('refresh')
}

async function manualRefresh() {
  if (refreshing.value) return
  refreshing.value = true
  try {
    await loadLogs('refresh')
  } finally {
    refreshing.value = false
  }
}

async function loadSchema() {
  try {
    const remote = await recordsApi.schema()
    if (remote?.resources?.logs) schema.value = remote
  } catch {
    // Keep the bundled metadata; the page remains usable without the schema endpoint.
  }
}

async function loadArchives(silent = false) {
  const mySeq = ++archivesSeq
  try {
    const list = await recordsApi.archives()
    if (mySeq !== archivesSeq) return
    archives.value = list
  } catch (err) {
    if (mySeq !== archivesSeq) return
    if (!silent) {
      toast.error(errorMessage(err, '加载归档列表失败'), {
        actionLabel: '重试',
        onAction: () => loadArchives(),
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
    if (route.path !== '/logs') return
    const next = readQuery(route.query)
    if (stateEquals(next, query)) return
    const previous = snapshotState()
    const previousListKey = JSON.stringify(listParts(previous))
    suppressSearchWatch = true
    Object.assign(query, next)
    suppressSearchWatch = false
    clearSearchTimer()
    clearEmitsSubmit = false
    if (previousListKey !== JSON.stringify(listParts(next))) {
      error.value = ''
      void loadLogs('query')
    }
    if (next.archive) {
      if (batchDrawerOpen.value) closeBatchDrawer(false)
      return
    }
    if (next.batch && next.batch !== previous.batch) {
      void openBatchFromQuery(next.batch)
    } else if (!next.batch && batchDrawerOpen.value) {
      closeBatchDrawer(false)
    }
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
  if (key === 'actions') {
    const list = Array.isArray(value) ? value.map((item) => String(item)) : []
    query.actions = Array.from(new Set(list.filter((item) => FILTERABLE_ACTION_KEYS.has(item)))).sort()
  } else if (key === 'archive') {
    const nextArchive = String(value ?? '')
    query.archive = nextArchive
    query.batch = ''
    if (batchDrawerOpen.value) closeBatchDrawer(false)
  }
  if (value === '' || value === null || value === undefined || (Array.isArray(value) && value.length === 0)) {
    clearEmitsSubmit = true
  }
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
  query.actions = []
  query.archive = ''
  query.batch = ''
  suppressSearchWatch = false
  if (batchDrawerOpen.value) closeBatchDrawer(false)
  query.page = 1
  void reload()
}

function onFiltersReset() {
  clearFilters()
}

function onEmptyAction() {
  if (hasLogFilters.value) clearFilters()
}

function onSortChange(payload: { field: string; order: 'asc' | 'desc' | null }) {
  clearSearchTimer()
  clearEmitsSubmit = false
  if (payload.field === 'createdAt' && payload.order) {
    query.sortDir = payload.order
  } else if (query.sortDir === 'desc') {
    // Element cycles the active default column to "unsorted" first; treat that click as a
    // direction toggle so the first header click reverses the order. Any other null resets to desc.
    query.sortDir = 'asc'
  } else {
    query.sortDir = 'desc'
  }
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

function isArchiveBatch(batch: ImportBatchSummary) {
  return Boolean(batch.archiveFile || batch.archiveDate || batch.archiveMessage) || batch.id === 0
}

function isBatchRow(row: OperationRecord) {
  return row.kind === 'import_batch' || Boolean(row.batch)
}

function makeBatchRecord(batch: ImportBatchSummary): OperationRecord {
  const archive = isArchiveBatch(batch)
  return {
    key: archive
      ? `archive-batch:${batch.archiveFile ?? ''}:${batch.archiveDate ?? ''}:${batch.archiveMessage ?? ''}`
      : `batch:${batch.id}`,
    numericId: batch.id,
    kind: 'import_batch',
    action: 'imported',
    entityType: 'import_batch',
    entityId: batch.id || null,
    createdAt: batch.lastImportedAt ?? batch.createdAt ?? '',
    pid: null,
    pidRemark: '',
    mac: null,
    did: null,
    clientIp: batch.clientIp ?? null,
    message: '',
    sourceBatch: batch.sourceBatch ?? null,
    snapshotJson: null,
    batch,
  }
}

/** Opens a live batch referenced by `?batch=`. Only the summary is fetched here; the drawer loads rows lazily. */
async function openBatchFromQuery(raw: string) {
  if (!raw || query.archive) return
  const id = Number(raw)
  if (!Number.isInteger(id) || id <= 0) {
    query.batch = ''
    await syncRoute()
    return
  }
  const mySeq = ++batchOpenSeq
  batchOpening.value = true
  try {
    const detail = await importApi.getBatch(id)
    if (mySeq !== batchOpenSeq || query.archive || query.batch !== raw) return
    if (!detail?.batch) throw new Error('未找到批次明细')
    batchRecord.value = makeBatchRecord(detail.batch)
    batchDrawerOpen.value = true
  } catch (err) {
    if (mySeq !== batchOpenSeq) return
    if (query.batch === raw) {
      toast.error(errorMessage(err, '打开批次明细失败'))
      query.batch = ''
      await syncRoute()
    }
  } finally {
    if (mySeq === batchOpenSeq) batchOpening.value = false
  }
}

function openRecord(row: OperationRecord) {
  if (row.batch) {
    batchRecord.value = row
    batchDrawerOpen.value = true
    if (!isArchiveBatch(row.batch) && query.batch !== String(row.batch.id)) {
      query.batch = String(row.batch.id)
      void syncRoute()
    }
    return
  }
  auditRecord.value = row
  auditOpen.value = true
}

function closeBatchDrawer(sync = true) {
  batchDrawerOpen.value = false
  batchRecord.value = null
  batchOpenSeq += 1
  batchOpening.value = false
  if (query.batch) {
    query.batch = ''
    if (sync) void syncRoute()
  }
}

function onBatchDrawerVisibility(value: boolean) {
  if (value) batchDrawerOpen.value = true
  else closeBatchDrawer()
}

function onAuditVisibility(value: boolean) {
  auditOpen.value = value
  if (!value) auditRecord.value = null
}

async function writeClipboard(text: string, successMessage: string) {
  if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
    toast.error('当前环境不支持剪贴板，请手动复制')
    return
  }
  try {
    await navigator.clipboard.writeText(text)
    toast.success(successMessage)
  } catch {
    toast.error('复制失败，请手动选择文本复制')
  }
}

async function copySnapshot() {
  const record = auditRecord.value
  if (!record) return
  const raw = record.snapshotJson
  if (!raw) {
    toast.info('该记录没有审计快照')
    return
  }
  let text = raw
  try {
    text = JSON.stringify(JSON.parse(raw), null, 2)
  } catch {
    // Non-JSON snapshots are copied verbatim.
  }
  await writeClipboard(text, '审计快照已复制')
}

async function exportLogs() {
  if (exporting.value || query.archive) return
  exporting.value = true
  try {
    const saved = await recordsApi.exportLogs(buildLogQuery())
    toast.success(`已导出 ${saved.filename}`)
  } catch (err) {
    toast.error(errorMessage(err, '导出失败'))
  } finally {
    exporting.value = false
  }
}

onMounted(() => {
  void loadSchema()
  void loadArchives()
  void (async () => {
    await syncRoute()
    await loadLogs('query')
  })()
  if (query.batch && !query.archive) void openBatchFromQuery(query.batch)
})

onBeforeUnmount(() => {
  clearSearchTimer()
  listSeq += 1
  archivesSeq += 1
  batchOpenSeq += 1
})
</script>

<template>
  <div class="records-page records-logs">
    <PageHeader title="操作记录">
      <template #actions>
        <span class="button-guard" :title="isArchive ? '历史归档只读，暂不支持导出' : undefined">
          <el-button
            data-testid="logs-export"
            :loading="exporting"
            :disabled="isArchive || exporting"
            :title="isArchive ? '历史归档只读，暂不支持导出' : undefined"
            @click="exportLogs"
          >
            <AppIcon v-if="!exporting" name="download" size="sm" />导出
          </el-button>
        </span>
        <el-button data-testid="logs-refresh" :loading="refreshing" :disabled="refreshing" @click="manualRefresh">
          <AppIcon v-if="!refreshing" name="refresh" size="sm" />刷新
        </el-button>
      </template>
    </PageHeader>

    <ContentCard>
      <RecordFilters
        data-testid="logs-filters"
        :filters="config.filters"
        :model="query"
        :options="filterOptions"
        :reset-disabled="!hasLogFilters"
        @change="onFilterChange"
        @submit="onFiltersSubmit"
        @reset="onFiltersReset"
      />

      <div v-if="isArchive" class="inline-banner inline-banner--info archive-banner logs-notice" data-testid="logs-archive-banner" role="status">
        <AppIcon name="lock" size="sm" />
        <div class="inline-banner__body">
          <strong>历史归档 · 只读</strong>
          <span>{{ archiveSummary }}</span>
        </div>
      </div>

      <div v-if="batchOpening" class="inline-banner inline-banner--info logs-notice" data-testid="logs-batch-opening" role="status">
        <AppIcon name="spinner" spin size="sm" />
        <div class="inline-banner__body">正在打开批次明细…</div>
      </div>

      <div class="list-meta">
        <div class="list-meta__group">
          <span class="sort-note" data-testid="logs-sort-note"><AppIcon name="sort" size="xs" />排序：{{ sortSummary }}</span>
        </div>
        <div class="list-meta__group">
          <button
            type="button"
            class="toggle-switch"
            role="switch"
            data-testid="logs-auto-refresh"
            :aria-checked="autoRefreshActive"
            :disabled="isArchive"
            :title="isArchive ? '历史归档只读，自动刷新已暂停' : '每 5 秒自动同步当前页'"
            @click="autoRefresh = !autoRefresh"
          >
            <span class="toggle-switch__track" aria-hidden="true"><span class="toggle-switch__thumb" /></span>
            <span>自动刷新</span>
          </button>
          <span class="sync-note" role="status" aria-live="polite" data-testid="logs-last-sync">
            <AppIcon name="clock" size="xs" />{{ lastSyncText }}
          </span>
        </div>
      </div>

      <div v-if="error && rows.length" class="inline-banner inline-banner--warning list-error" role="alert">
        <AppIcon name="warning" size="sm" />
        <div class="inline-banner__body">同步失败：{{ error }}</div>
        <div class="inline-banner__actions">
          <el-button size="small" @click="retryList">重试</el-button>
        </div>
      </div>

      <StatePanel
        v-if="error && !rows.length && !loading"
        type="error"
        title="加载操作记录失败"
        :description="error"
        action-label="重试"
        @action="retryList"
      />

      <template v-else>
        <RecordTable
          :key="tableSortKey"
          data-testid="logs-table"
          :columns="config.columns"
          :rows="rows"
          :loading="loading"
          row-key="key"
          :page="query.page"
          :page-size="query.pageSize"
          :initial-sort="initialSort"
          :actions-width="104"
          :empty-title="emptyTitle"
          :empty-description="emptyDescription"
          :empty-action-label="emptyActionLabel"
          @sort-change="onSortChange"
          @empty-action="onEmptyAction"
        >
          <template #actions="{ row }">
            <button
              type="button"
              class="row-action row-action--accent"
              :data-testid="isBatchRow(row) ? 'logs-open-batch' : 'logs-open-audit'"
              :aria-label="isBatchRow(row) ? `查看批次 ${row.sourceBatch ?? ''} 明细` : '查看操作详情'"
              @click="openRecord(row)"
            >
              <AppIcon name="eye" size="xs" /><span>{{ isBatchRow(row) ? '明细' : '详情' }}</span>
            </button>
          </template>
        </RecordTable>

        <AppPagination
          v-if="total > 0"
          data-testid="logs-pagination"
          :page="query.page"
          :page-size="query.pageSize"
          :total="total"
          :page-sizes="pageSizes"
          :disabled="loading"
          @change="onPageChange"
        />
      </template>
    </ContentCard>

    <BatchDetailDrawer
      :model-value="batchDrawerOpen"
      :record="batchRecord"
      @update:model-value="onBatchDrawerVisibility"
    />

    <AppDrawer
      :model-value="auditOpen"
      title="操作详情"
      eyebrow="操作记录"
      icon="logs"
      :description="auditRecord ? formatDateTime(auditRecord.createdAt) : ''"
      size="min(680px, 100vw)"
      @update:model-value="onAuditVisibility"
    >
      <div v-if="auditRecord" class="audit-detail" data-testid="logs-audit-detail">
        <div class="audit-head">
          <div class="audit-head__meta">
            <span class="badge" :class="`badge--${auditAction.tone}`">{{ auditAction.label }}</span>
            <span v-if="auditRecord.pid" class="batch-tag">{{ auditRecord.pid }}</span>
          </div>
          <p v-if="auditRecord.message" class="audit-head__message">{{ auditRecord.message }}</p>
        </div>
        <RecordDetail :fields="config.detailFields" :record="auditRecord" />
      </div>
      <template #footer>
        <el-button data-testid="logs-copy-snapshot" :disabled="!auditRecord?.snapshotJson" @click="copySnapshot">
          <AppIcon name="copy" size="sm" />复制快照
        </el-button>
        <el-button data-testid="logs-audit-close" @click="onAuditVisibility(false)">关闭</el-button>
      </template>
    </AppDrawer>
  </div>
</template>
