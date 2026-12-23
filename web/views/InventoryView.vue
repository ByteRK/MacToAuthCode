<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter, type LocationQuery } from 'vue-router'
import type { AuthCodeRecord } from '../../shared/contracts'
import {
  recordSchemaResponse,
  type FilterOptionsSource,
  type RecordResourceConfig,
  type RecordSchemaResponse,
  type SelectOption,
} from '../../shared/record-config'
import { codesApi, errorDetails, errorMessage, pidsApi, recordsApi } from '../api'
import AppDialog from '../components/AppDialog.vue'
import AppDrawer from '../components/AppDrawer.vue'
import AppIcon from '../components/AppIcon.vue'
import AppPagination from '../components/AppPagination.vue'
import ContentCard from '../components/ContentCard.vue'
import PageHeader from '../components/PageHeader.vue'
import RecordDetail from '../components/RecordDetail.vue'
import RecordFilters from '../components/RecordFilters.vue'
import RecordTable from '../components/RecordTable.vue'
import SchemaForm from '../components/SchemaForm.vue'
import StatePanel from '../components/StatePanel.vue'
import { toast } from '../composables/useToast'

type CodeStatusFilter = 'all' | 'available' | 'assigned'

type CodeQueryState = {
  page: number
  pageSize: number
  search: string
  status: CodeStatusFilter
  pid: string
}

type CodeForm = {
  pid: string
  did: string
  license: string
  sourceBatch: string
  payloadText: string
}

const FORM_KEYS: (keyof CodeForm)[] = ['pid', 'did', 'license', 'sourceBatch', 'payloadText']
const DEFAULT_PAYLOAD = '{}'
const fallbackCodes = recordSchemaResponse().resources.codes!

const route = useRoute()
const router = useRouter()

const schema = ref<RecordSchemaResponse>(recordSchemaResponse())
const config = computed<RecordResourceConfig>(() => schema.value.resources.codes ?? fallbackCodes)
const pageSizes = computed<number[]>(() => (config.value.pageSizes?.length ? config.value.pageSizes : [20, 50, 100]))

function emptyForm(): CodeForm {
  return { pid: '', did: '', license: '', sourceBatch: '', payloadText: DEFAULT_PAYLOAD }
}

function queryText(value: unknown): string {
  if (Array.isArray(value)) return value.length ? String(value[0] ?? '') : ''
  return value === undefined || value === null ? '' : String(value)
}

function positiveInt(value: unknown, fallback: number): number {
  const parsed = Number(queryText(value))
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback
}

function readQuery(source: LocationQuery): CodeQueryState {
  const sizes = pageSizes.value
  const requestedSize = positiveInt(source.pageSize, 20)
  const statusRaw = queryText(source.status)
  const status: CodeStatusFilter = statusRaw === 'available' || statusRaw === 'assigned' ? statusRaw : 'all'
  return {
    page: positiveInt(source.page, 1),
    pageSize: sizes.includes(requestedSize) ? requestedSize : (sizes[0] ?? 20),
    search: queryText(source.search),
    status,
    pid: queryText(source.pid),
  }
}

function stateEquals(left: CodeQueryState, right: CodeQueryState) {
  return (
    left.page === right.page &&
    left.pageSize === right.pageSize &&
    left.search === right.search &&
    left.status === right.status &&
    left.pid === right.pid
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

function buildUrlQuery(): Record<string, string> {
  const next: Record<string, string> = { page: String(query.page), pageSize: String(query.pageSize) }
  if (query.status !== 'all') next.status = query.status
  if (query.search !== '') next.search = query.search
  if (query.pid) next.pid = query.pid
  return next
}

const query = reactive<CodeQueryState>(readQuery(route.query))

const items = ref<AuthCodeRecord[]>([])
const total = ref(0)
const loading = ref(true)
const refreshing = ref(false)
const loadError = ref('')

const pidOptions = ref<SelectOption[]>([])
const filterOptions = computed<Partial<Record<FilterOptionsSource, SelectOption[]>>>(() => {
  const pids = [...pidOptions.value]
  if (query.pid && !pids.some((option) => option.value === query.pid)) {
    pids.unshift({ label: query.pid, value: query.pid })
  }
  return { pids }
})

const hasActiveFilters = computed(() => Boolean(query.search.trim() || query.status !== 'all' || query.pid))
const emptyTitle = computed(() =>
  hasActiveFilters.value ? '暂无符合条件的授权码' : config.value.emptyText || '暂无授权码数据',
)
const emptyDescription = computed(() => (hasActiveFilters.value ? '调整筛选条件后再试' : ''))
const emptyActionLabel = computed(() => (hasActiveFilters.value ? '清除筛选' : ''))

let requestSeq = 0
let pendingKey: string | null = null
let searchTimer: ReturnType<typeof setTimeout> | undefined
let suppressSearchWatch = false
let clearEmitsSubmit = false

function currentKey() {
  return JSON.stringify([query.page, query.pageSize, query.search.trim(), query.status, query.pid])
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
    await router.replace({ path: '/inventory', query: next })
  } catch {
    // A route guard redirected (for example after the session expired); the view is unmounting.
  }
}

async function load(options: { force?: boolean } = {}) {
  const key = currentKey()
  if (!options.force && pendingKey === key) return
  const mySeq = ++requestSeq
  pendingKey = key
  loading.value = true
  try {
    const data = await codesApi.list({
      page: query.page,
      pageSize: query.pageSize,
      search: query.search.trim(),
      status: query.status,
      pid: query.pid,
    })
    if (mySeq !== requestSeq) return
    items.value = data.items
    total.value = data.total
    loadError.value = ''
  } catch (error) {
    if (mySeq !== requestSeq) return
    loadError.value = errorMessage(error, '加载授权码失败')
  } finally {
    if (mySeq === requestSeq) {
      loading.value = false
      pendingKey = null
    }
  }
}

async function reload(options: { force?: boolean } = {}) {
  await syncRoute()
  await load(options)
}

async function reloadAndClamp() {
  await syncRoute()
  await load({ force: true })
  if (loadError.value) return
  const maxPage = Math.max(1, Math.ceil(total.value / query.pageSize))
  if (query.page > maxPage) {
    query.page = maxPage
    await syncRoute()
    await load({ force: true })
  }
}

function retryLoad() {
  void load({ force: true })
}

async function manualRefresh() {
  if (refreshing.value || loading.value) return
  refreshing.value = true
  try {
    await reload({ force: true })
  } finally {
    refreshing.value = false
  }
}

async function loadSchema() {
  try {
    const remote = await recordsApi.schema()
    if (remote?.resources?.codes) schema.value = remote
  } catch {
    // Keep the bundled record metadata so the page still works when the schema endpoint is unavailable.
  }
}

async function loadPidOptions() {
  try {
    const list = await pidsApi.options()
    pidOptions.value = list.map((item) => ({
      label: item.remark ? `${item.pid} · ${item.remark}` : item.pid,
      value: item.pid,
    }))
  } catch {
    // Filter options are supplementary; an active PID from the URL stays selectable through the merge above.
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
    if (route.path !== '/inventory') return
    const next = readQuery(route.query)
    if (stateEquals(next, query)) return
    suppressSearchWatch = true
    Object.assign(query, next)
    suppressSearchWatch = false
    clearSearchTimer()
    loadError.value = ''
    void load({ force: true })
  },
)

function onFilterChange(key: string, value: unknown) {
  clearSearchTimer()
  clearEmitsSubmit = false
  if (key === 'search') {
    // Typing updates the shared model directly; only the clear affordance emits a change for search.
    suppressSearchWatch = true
    query.search = ''
    suppressSearchWatch = false
    clearEmitsSubmit = true
    query.page = 1
    void reload()
    return
  }
  if (key === 'status') {
    query.status = value === 'available' || value === 'assigned' ? value : 'all'
  } else if (key === 'pid') {
    query.pid = String(value ?? '')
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
  void reload({ force: true })
}

function onFiltersReset() {
  clearSearchTimer()
  clearEmitsSubmit = false
  suppressSearchWatch = true
  query.search = ''
  query.status = 'all'
  query.pid = ''
  suppressSearchWatch = false
  query.page = 1
  void reload()
}

function clearPidFilter() {
  if (!query.pid) return
  query.pid = ''
  query.page = 1
  void reload()
}

function onEmptyAction() {
  if (hasActiveFilters.value) onFiltersReset()
}

function onPageChange(payload: { page: number; pageSize: number }) {
  if (searchTimer !== undefined) {
    // A pending search wins over a quick pagination click; it resets to page 1 anyway.
    clearSearchTimer()
    query.page = 1
    void reload({ force: true })
    return
  }
  query.page = payload.page
  query.pageSize = payload.pageSize
  void reload()
}

// Selection, detail and dialogs
const tableRef = ref<{ clearSelection: () => void } | null>(null)
const selectedIds = ref<number[]>([])

function onSelectionChange(rows: Record<string, any>[]) {
  selectedIds.value = rows.map((row) => Number(row.id)).filter((id) => Number.isFinite(id))
}

function clearSelection() {
  tableRef.value?.clearSelection()
  selectedIds.value = []
}

const detailOpen = ref(false)
const detailRecord = ref<AuthCodeRecord | null>(null)

function openDetail(row: AuthCodeRecord) {
  detailRecord.value = row
  detailOpen.value = true
}

function onDetailVisible(value: boolean) {
  detailOpen.value = value
}

// Create / edit dialog
const editOpen = ref(false)
const editingId = ref<number | null>(null)
const form = reactive<CodeForm>(emptyForm())
const original = ref<CodeForm | null>(null)
const formErrors = ref<Record<string, string>>({})
const editPassword = ref('')
const saving = ref(false)
const saveError = ref('')
const saveDetails = ref<string[]>([])

const hasChanges = computed(() => {
  const base = original.value
  if (!base) return false
  return FORM_KEYS.some((key) => form[key] !== base[key])
})
const isCreateDirty = computed(
  () => form.pid !== '' || form.did !== '' || form.license !== '' || form.sourceBatch !== '' || form.payloadText !== DEFAULT_PAYLOAD,
)
const canReset = computed(() => {
  if (saving.value) return false
  if (editingId.value !== null) return hasChanges.value || editPassword.value.length > 0
  return isCreateDirty.value
})
const canSave = computed(() => {
  if (saving.value) return false
  // Editing an existing code needs a real change plus the operation password; creating stays
  // clickable so missing required fields and an invalid payload surface as inline field errors.
  if (editingId.value !== null) return hasChanges.value && editPassword.value.length > 0
  return true
})

function resetDraft() {
  editingId.value = null
  original.value = null
  Object.assign(form, emptyForm())
  formErrors.value = {}
  editPassword.value = ''
  saveError.value = ''
  saveDetails.value = []
}

function openCreate() {
  resetDraft()
  editOpen.value = true
}

function openEdit(row: AuthCodeRecord) {
  if (row.status !== 'available') {
    toast.info('已分配记录需先解除绑定后再编辑')
    return
  }
  const next: CodeForm = {
    pid: row.pid,
    did: row.did,
    license: row.license,
    sourceBatch: row.sourceBatch ?? '',
    payloadText: JSON.stringify(row.payload ?? {}, null, 2),
  }
  editingId.value = row.id
  Object.assign(form, next)
  original.value = { ...next }
  formErrors.value = {}
  editPassword.value = ''
  saveError.value = ''
  saveDetails.value = []
  editOpen.value = true
}

function closeEdit() {
  if (saving.value) return
  editOpen.value = false
  resetDraft()
}

function onEditVisible(value: boolean) {
  if (!value) closeEdit()
  else editOpen.value = true
}

function resetFormDraft() {
  if (!canReset.value) return
  if (original.value) Object.assign(form, original.value)
  else Object.assign(form, emptyForm())
  editPassword.value = ''
  formErrors.value = {}
  saveError.value = ''
  saveDetails.value = []
}

function onFormFieldChange(key: string) {
  if (formErrors.value[key]) {
    const next = { ...formErrors.value }
    delete next[key]
    formErrors.value = next
  }
  if (saveError.value) {
    saveError.value = ''
    saveDetails.value = []
  }
}

function parsePayload(text: string): { value?: Record<string, unknown>; error?: string } {
  const trimmed = text.trim()
  if (!trimmed) return { error: '请输入 JSON 对象（可为 {}）' }
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    return { error: 'JSON 格式有误，请检查引号、括号和逗号' }
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { error: '载荷必须是 JSON 对象，例如 {"key": "value"}' }
  }
  return { value: parsed as Record<string, unknown> }
}

function validateForm(): Record<string, unknown> | null {
  const errors: Record<string, string> = {}
  if (!form.pid.trim()) errors.pid = '请输入 PID'
  if (!form.did.trim()) errors.did = '请输入 DID'
  if (!form.license.trim()) errors.license = '请输入 License'
  const payload = parsePayload(form.payloadText)
  if (payload.error) errors.payloadText = payload.error
  formErrors.value = errors
  if (Object.keys(errors).length || !payload.value) return null
  return payload.value
}

function onEditKeydown(event: KeyboardEvent) {
  if (event.key !== 'Enter' || event.isComposing) return
  const target = event.target as HTMLElement | null
  if (!target || target.tagName !== 'INPUT') return
  // Select filter/combobox inputs and textareas keep their native Enter behaviour.
  if (target.closest('.el-select') || target.closest('textarea')) return
  event.preventDefault()
  void submitForm()
}

async function submitForm() {
  if (saving.value) return
  if (editingId.value !== null) {
    if (!hasChanges.value) return
    if (!editPassword.value) {
      saveError.value = '请输入授权码操作密码后再保存'
      saveDetails.value = []
      return
    }
  }
  const payload = validateForm()
  if (!payload) return
  const editing = editingId.value
  const password = editPassword.value
  saving.value = true
  saveError.value = ''
  saveDetails.value = []
  let succeeded = false
  try {
    const body = {
      pid: form.pid.trim(),
      did: form.did.trim(),
      license: form.license.trim(),
      sourceBatch: form.sourceBatch.trim(),
      payload,
    }
    if (editing !== null) await codesApi.update(editing, { ...body, password })
    else await codesApi.create(body)
    succeeded = true
    toast.success(editing !== null ? '授权码已更新' : '授权码已新增')
  } catch (error) {
    saveError.value = errorMessage(error, '保存失败')
    saveDetails.value = errorDetails(error)
  } finally {
    saving.value = false
  }
  if (succeeded) {
    editOpen.value = false
    resetDraft()
    void loadPidOptions()
    await reloadAndClamp()
  }
}

// Unbind dialog
const unbindOpen = ref(false)
const unbindTarget = ref<AuthCodeRecord | null>(null)
const unbindPassword = ref('')
const unbinding = ref(false)
const unbindError = ref('')
const unbindDetails = ref<string[]>([])

function openUnbind(row: AuthCodeRecord) {
  if (row.status !== 'assigned') return
  unbindTarget.value = { ...row }
  unbindPassword.value = ''
  unbindError.value = ''
  unbindDetails.value = []
  unbindOpen.value = true
}

function closeUnbind() {
  if (unbinding.value) return
  unbindOpen.value = false
  unbindTarget.value = null
  unbindPassword.value = ''
  unbindError.value = ''
  unbindDetails.value = []
}

function onUnbindVisible(value: boolean) {
  if (!value) closeUnbind()
  else unbindOpen.value = true
}

async function confirmUnbind() {
  const target = unbindTarget.value
  if (!target || unbinding.value) return
  const password = unbindPassword.value
  if (!password) return
  unbinding.value = true
  unbindError.value = ''
  unbindDetails.value = []
  try {
    await codesApi.unbind(target.id, password)
    toast.success('已解除绑定')
    unbindOpen.value = false
    unbindTarget.value = null
    unbindPassword.value = ''
    await reloadAndClamp()
  } catch (error) {
    unbindError.value = errorMessage(error, '解除绑定失败')
    unbindDetails.value = errorDetails(error)
  } finally {
    unbinding.value = false
  }
}

// Delete dialog — IDs are snapshotted when the dialog opens.
const deleteOpen = ref(false)
const pendingDeleteIds = ref<number[]>([])
const deletePassword = ref('')
const deleting = ref(false)
const deleteError = ref('')
const deleteDetails = ref<string[]>([])

function openDeleteDialog() {
  if (!selectedIds.value.length) return
  pendingDeleteIds.value = [...selectedIds.value]
  deletePassword.value = ''
  deleteError.value = ''
  deleteDetails.value = []
  deleteOpen.value = true
}

function resetDeleteDialog() {
  pendingDeleteIds.value = []
  deletePassword.value = ''
  deleteError.value = ''
  deleteDetails.value = []
}

function onDeleteVisible(value: boolean) {
  if (!value) {
    if (deleting.value) return
    deleteOpen.value = false
    resetDeleteDialog()
    return
  }
  deleteOpen.value = true
}

async function confirmDelete() {
  if (deleting.value) return
  const ids = [...pendingDeleteIds.value]
  if (!ids.length) return
  const password = deletePassword.value
  if (!password) return
  deleting.value = true
  deleteError.value = ''
  deleteDetails.value = []
  try {
    const result = await codesApi.remove(ids, password)
    if (!result.deleted) throw new Error('未删除任何授权码，请刷新后重试')
    toast.success(`已删除 ${result.deleted} 条授权码`)
    deleteOpen.value = false
    resetDeleteDialog()
    clearSelection()
    await reloadAndClamp()
  } catch (error) {
    deleteError.value = errorMessage(error, '删除失败')
    deleteDetails.value = errorDetails(error)
  } finally {
    deleting.value = false
  }
}

onMounted(() => {
  void loadSchema()
  void loadPidOptions()
  void (async () => {
    await syncRoute()
    await load({ force: true })
  })()
})

onBeforeUnmount(() => {
  clearSearchTimer()
  requestSeq += 1
})
</script>

<template>
  <div class="records-page records-inventory">
    <PageHeader title="授权码管理">
      <template #actions>
        <el-button data-testid="inventory-refresh" :loading="refreshing" :disabled="refreshing" @click="manualRefresh">
          <AppIcon v-if="!refreshing" name="refresh" size="sm" />刷新
        </el-button>
        <el-button type="primary" data-testid="inventory-create" @click="openCreate">
          <AppIcon name="plus" size="sm" />新增授权码
        </el-button>
      </template>
    </PageHeader>

    <ContentCard>
      <RecordFilters
        data-testid="inventory-filters"
        :filters="config.filters"
        :model="query"
        :options="filterOptions"
        :reset-disabled="!hasActiveFilters"
        @change="onFilterChange"
        @submit="onFiltersSubmit"
        @reset="onFiltersReset"
      />

      <div v-if="query.pid" class="active-filter" data-testid="inventory-active-pid" role="status">
        <span class="active-filter__label"><AppIcon name="filter" size="xs" />PID 筛选</span>
        <strong>{{ query.pid }}</strong>
        <button
          type="button"
          class="row-action row-action--accent"
          data-testid="inventory-clear-pid"
          aria-label="清除 PID 筛选"
          @click="clearPidFilter"
        >
          <AppIcon name="close" size="xs" />清除
        </button>
      </div>

      <div v-if="selectedIds.length" class="selection-bar" data-testid="inventory-selection-bar" role="status">
        <span class="selection-bar__count">已选 {{ selectedIds.length }} 条</span>
        <span class="selection-bar__spacer" />
        <el-button text size="small" data-testid="inventory-clear-selection" @click="clearSelection">清除选择</el-button>
        <el-button type="danger" plain data-testid="inventory-delete" @click="openDeleteDialog">
          <AppIcon name="trash" size="sm" />删除所选
        </el-button>
      </div>

      <StatePanel
        v-if="loadError && !items.length && !loading"
        type="error"
        title="加载授权码失败"
        :description="loadError"
        action-label="重试"
        @action="retryLoad"
      />

      <template v-else>
        <div v-if="loadError && items.length" class="inline-banner inline-banner--warning list-error" role="alert">
          <AppIcon name="warning" size="sm" />
          <div class="inline-banner__body">{{ loadError }}</div>
          <div class="inline-banner__actions">
            <el-button size="small" @click="retryLoad">重试</el-button>
          </div>
        </div>

        <RecordTable
          ref="tableRef"
          data-testid="inventory-table"
          :columns="config.columns"
          :rows="items"
          :loading="loading"
          selectable
          row-key="id"
          :page="query.page"
          :page-size="query.pageSize"
          :actions-width="176"
          :empty-title="emptyTitle"
          :empty-description="emptyDescription"
          :empty-action-label="emptyActionLabel"
          @selection-change="onSelectionChange"
          @empty-action="onEmptyAction"
        >
          <template #actions="{ row }">
            <button
              type="button"
              class="row-action"
              :data-testid="`inventory-view-${row.id}`"
              :aria-label="`查看 ${row.did} 详情`"
              @click="openDetail(row)"
            >
              <AppIcon name="eye" size="xs" /><span>查看</span>
            </button>
            <button
              v-if="row.status === 'available'"
              type="button"
              class="row-action row-action--accent"
              :data-testid="`inventory-edit-${row.id}`"
              :aria-label="`编辑 ${row.did}`"
              @click="openEdit(row)"
            >
              <AppIcon name="edit" size="xs" /><span>编辑</span>
            </button>
            <button
              v-else
              type="button"
              class="row-action row-action--danger"
              :data-testid="`inventory-unbind-${row.id}`"
              :aria-label="`解除绑定 ${row.did}`"
              @click="openUnbind(row)"
            >
              <AppIcon name="unbind" size="xs" /><span>解除绑定</span>
            </button>
          </template>
        </RecordTable>

        <AppPagination
          v-if="total > 0"
          data-testid="inventory-pagination"
          :page="query.page"
          :page-size="query.pageSize"
          :total="total"
          :page-sizes="pageSizes"
          :disabled="loading"
          @change="onPageChange"
        />
      </template>
    </ContentCard>

    <!-- Detail -->
    <AppDrawer
      :model-value="detailOpen"
      title="授权码详情"
      eyebrow="授权码管理"
      icon="inventory"
      :description="detailRecord ? `${detailRecord.pid} · ${detailRecord.did}` : ''"
      size="min(620px, 100vw)"
      @update:model-value="onDetailVisible"
    >
      <template v-if="detailRecord">
        <RecordDetail :fields="config.detailFields" :record="detailRecord" />
      </template>
      <template #footer>
        <el-button @click="onDetailVisible(false)">关闭</el-button>
      </template>
    </AppDrawer>

    <!-- Create / edit -->
    <AppDialog
      :model-value="editOpen"
      :title="editingId !== null ? '编辑授权码' : '新增授权码'"
      icon="edit"
      width="660px"
      :loading="saving"
      @update:model-value="onEditVisible"
    >
      <div class="edit-dialog-body" @keydown="onEditKeydown">
        <SchemaForm
          :fields="config.formFields ?? []"
          :model="form"
          :original="original"
          :errors="formErrors"
          :disabled="saving"
          @change="onFormFieldChange"
        />

        <div v-if="editingId !== null" class="edit-password">
          <div class="field-stack">
            <label class="field-label" for="inventory-edit-password">授权码操作密码</label>
            <el-input
              id="inventory-edit-password"
              v-model="editPassword"
              data-testid="inventory-edit-password"
              type="password"
              show-password
              autocomplete="current-password"
              aria-label="授权码操作密码"
              placeholder="修改已保存记录需要二次确认"
              :disabled="saving"
            />
          </div>
        </div>

        <div v-if="editingId !== null && hasChanges" class="inline-banner inline-banner--info edit-change-hint">
          <AppIcon name="info" size="xs" />
          <div class="inline-banner__body">高亮字段已修改，可重置恢复原值。</div>
        </div>

        <div v-if="saveError" class="inline-banner inline-banner--danger dialog-error" role="alert">
          <AppIcon name="error" size="sm" />
          <div class="inline-banner__body">
            <div>{{ saveError }}</div>
            <ul v-if="saveDetails.length" class="error-list">
              <li v-for="(item, index) in saveDetails" :key="`${index}-${item}`">{{ item }}</li>
            </ul>
          </div>
        </div>
      </div>

      <template #footer>
        <el-button :disabled="saving" @click="closeEdit">取消</el-button>
        <el-button data-testid="inventory-reset" :disabled="!canReset" @click="resetFormDraft">
          <AppIcon name="reset" size="sm" />重置
        </el-button>
        <el-button
          type="primary"
          data-testid="inventory-save"
          :loading="saving"
          :disabled="!canSave"
          @click="submitForm"
        >
          <AppIcon v-if="!saving" name="save" size="sm" />保存
        </el-button>
      </template>
    </AppDialog>

    <!-- Unbind -->
    <AppDialog
      :model-value="unbindOpen"
      title="解除设备绑定"
      icon="unbind"
      tone="warning"
      width="480px"
      :loading="unbinding"
      @update:model-value="onUnbindVisible"
    >
      <p class="dialog-warning">解除后该授权码恢复为可分配状态；原设备再次请求时可能获得其他授权码。</p>
      <div v-if="unbindTarget" class="dialog-target">
        <span>目标</span>
        <strong>{{ unbindTarget.pid }} / {{ unbindTarget.did }}</strong>
        <span v-if="unbindTarget.assignedMac" class="mono">{{ unbindTarget.assignedMac }}</span>
      </div>
      <div class="field-stack">
        <label class="field-label" for="inventory-unbind-password">授权码操作密码</label>
        <el-input
          id="inventory-unbind-password"
          v-model="unbindPassword"
          data-testid="inventory-unbind-password"
          type="password"
          show-password
          autocomplete="current-password"
          aria-label="授权码操作密码"
          placeholder="请输入授权码操作密码"
          :disabled="unbinding"
          @keyup.enter="confirmUnbind"
        />
      </div>
      <div v-if="unbindError" class="inline-banner inline-banner--danger dialog-error" role="alert">
        <AppIcon name="error" size="sm" />
        <div class="inline-banner__body">
          <div>{{ unbindError }}</div>
          <ul v-if="unbindDetails.length" class="error-list">
            <li v-for="(item, index) in unbindDetails" :key="`${index}-${item}`">{{ item }}</li>
          </ul>
        </div>
      </div>
      <template #footer>
        <el-button :disabled="unbinding" @click="onUnbindVisible(false)">取消</el-button>
        <el-button
          type="primary"
          data-testid="inventory-unbind-confirm"
          :loading="unbinding"
          :disabled="!unbindPassword || unbinding"
          @click="confirmUnbind"
        >
          确认解除绑定
        </el-button>
      </template>
    </AppDialog>

    <!-- Delete -->
    <AppDialog
      :model-value="deleteOpen"
      title="删除授权码"
      icon="trash"
      tone="danger"
      width="480px"
      :loading="deleting"
      @update:model-value="onDeleteVisible"
    >
      <p class="dialog-warning dialog-warning--danger">
        将删除选中的 {{ pendingDeleteIds.length }} 条授权码，已分配关系一并删除且无法恢复；操作会写入审计日志。
      </p>
      <div class="field-stack">
        <label class="field-label" for="inventory-delete-password">授权码操作密码</label>
        <el-input
          id="inventory-delete-password"
          v-model="deletePassword"
          data-testid="inventory-delete-password"
          type="password"
          show-password
          autocomplete="current-password"
          aria-label="授权码操作密码"
          placeholder="请输入授权码操作密码"
          :disabled="deleting"
          @keyup.enter="confirmDelete"
        />
      </div>
      <div v-if="deleteError" class="inline-banner inline-banner--danger dialog-error" role="alert">
        <AppIcon name="error" size="sm" />
        <div class="inline-banner__body">
          <div>{{ deleteError }}</div>
          <ul v-if="deleteDetails.length" class="error-list">
            <li v-for="(item, index) in deleteDetails" :key="`${index}-${item}`">{{ item }}</li>
          </ul>
        </div>
      </div>
      <template #footer>
        <el-button :disabled="deleting" @click="onDeleteVisible(false)">取消</el-button>
        <el-button
          type="danger"
          data-testid="inventory-delete-confirm"
          :loading="deleting"
          :disabled="!deletePassword || deleting"
          @click="confirmDelete"
        >
          确认删除
        </el-button>
      </template>
    </AppDialog>
  </div>
</template>
