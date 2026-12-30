<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import AppDialog from '../components/AppDialog.vue'
import AppIcon from '../components/AppIcon.vue'
import AppPagination from '../components/AppPagination.vue'
import ConfirmDialog from '../components/ConfirmDialog.vue'
import ContentCard from '../components/ContentCard.vue'
import PageHeader from '../components/PageHeader.vue'
import StatePanel from '../components/StatePanel.vue'
import { deviceRemarksApi, errorDetails, errorMessage, exportsApi, pidsApi } from '../api'
import type { ApplyAuthorizationResult } from '../api/pidsApi'
import type { DeviceRemarksPullStatus, PidItem } from '../api/types'
import { useMediaQuery } from '../composables/useMediaQuery'
import { toast } from '../composables/useToast'
import { session } from '../stores/session'
import { formatDateTime } from '../utils/time'

const router = useRouter()
const isMobile = useMediaQuery('(max-width: 760px)')
const rootRef = ref<HTMLElement | null>(null)

const items = ref<PidItem[]>([])
const total = ref(0)
const query = reactive({ page: 1, pageSize: 20 })
const searchInput = ref('')
const appliedSearch = ref('')
const initialLoading = ref(true)
const loading = ref(false)
const error = ref('')
const hasSearch = computed(() => Boolean(searchInput.value.trim()))
const distributionEnabled = computed(() => session.state.distributionEnabled)

let alive = true
let requestSeq = 0
let searchTimer: number | undefined

function clearSearchTimer() {
  if (searchTimer !== undefined) {
    window.clearTimeout(searchTimer)
    searchTimer = undefined
  }
}

function seqOf(index: number) {
  return (query.page - 1) * query.pageSize + index + 1
}

async function load(): Promise<void> {
  const seq = ++requestSeq
  loading.value = true
  try {
    const data = await pidsApi.list({ page: query.page, pageSize: query.pageSize, search: appliedSearch.value })
    if (seq !== requestSeq || !alive) return
    items.value = data.items
    total.value = data.total
    error.value = ''
    const editingRow = editingPid.value ? items.value.find((item) => item.pid === editingPid.value) : undefined
    if (editingPid.value && !remarkSaving.value && (!editingRow || editingRow.remarkSource === 'cloud')) {
      editingPid.value = null
      remarkDraft.value = ''
    }
    // A refresh can shrink the result set (for example after filtering elsewhere); fall back to the last page.
    const lastPage = Math.max(1, Math.ceil(data.total / query.pageSize))
    if (query.page > lastPage) {
      query.page = lastPage
      return load()
    }
  } catch (err) {
    if (seq !== requestSeq || !alive) return
    // Keep previously rendered rows visible; the view shows an inline retry banner above them.
    error.value = errorMessage(err, 'PID 清单加载失败')
  } finally {
    if (seq === requestSeq) {
      loading.value = false
      initialLoading.value = false
    }
  }
}

function applySearch() {
  clearSearchTimer()
  appliedSearch.value = searchInput.value.trim()
  query.page = 1
  void load()
}

function clearSearch() {
  clearSearchTimer()
  searchInput.value = ''
  appliedSearch.value = ''
  query.page = 1
  void load()
}

function refreshList() {
  if (loading.value && !initialLoading.value) return
  clearSearchTimer()
  if (searchInput.value.trim() !== appliedSearch.value) {
    applySearch()
    return
  }
  void load()
  void loadCloudStatus()
}

function retryList() {
  if (loading.value) return
  error.value = ''
  initialLoading.value = !items.value.length
  void load()
  void loadCloudStatus()
}

watch(searchInput, (value) => {
  clearSearchTimer()
  const next = value.trim()
  if (next === appliedSearch.value) return
  searchTimer = window.setTimeout(() => {
    searchTimer = undefined
    applySearch()
  }, 350)
})

function onPageChange(payload: { page: number; pageSize: number }) {
  if (payload.page === query.page && payload.pageSize === query.pageSize) return
  query.page = payload.page
  query.pageSize = payload.pageSize
  void load()
}

/* -------------------------------------------------------------------------- */
/* Inline product remark editing                                              */
/* -------------------------------------------------------------------------- */

const editingPid = ref<string | null>(null)
const remarkDraft = ref('')
const remarkSaving = ref(false)
let remarkOriginal = ''
let skipNextBlur = false

async function focusRemarkInput() {
  await nextTick()
  rootRef.value?.querySelector<HTMLInputElement>('.remark-editor__input input')?.focus()
}

function startRemarkEdit(row: PidItem) {
  // Cloud remarks are read-only locally: they can only be changed on the Casdon device-remarks page.
  if (remarkSaving.value || row.remarkSource === 'cloud') return
  editingPid.value = row.pid
  remarkOriginal = row.remark || ''
  remarkDraft.value = row.remark || ''
  skipNextBlur = false
  void focusRemarkInput()
}

function cancelRemarkEdit() {
  if (remarkSaving.value) return
  // Mark the blur caused by unmounting the editor so it cannot commit the draft.
  skipNextBlur = true
  editingPid.value = null
  remarkDraft.value = ''
  void nextTick(() => {
    skipNextBlur = false
  })
}

function onRemarkEnter(event: KeyboardEvent, row: PidItem) {
  if (event.isComposing) return
  event.preventDefault()
  void commitRemark(row)
}

function onRemarkEscape(event: KeyboardEvent) {
  if (event.isComposing) return
  event.preventDefault()
  event.stopPropagation()
  cancelRemarkEdit()
}

function onRemarkBlur(row: PidItem) {
  if (skipNextBlur) {
    skipNextBlur = false
    return
  }
  if (editingPid.value !== row.pid) return
  void commitRemark(row)
}

async function commitRemark(row: PidItem) {
  if (remarkSaving.value || editingPid.value !== row.pid) return
  if (row.remarkSource === 'cloud') {
    editingPid.value = null
    remarkDraft.value = ''
    return
  }
  const pid = row.pid
  const next = remarkDraft.value.trim()
  const previous = remarkOriginal
  if (next === previous) {
    editingPid.value = null
    remarkDraft.value = ''
    return
  }

  remarkSaving.value = true
  try {
    const result = await pidsApi.updateRemark(pid, next)
    const returnedSource: PidItem['remarkSource'] =
      result?.remarkSource === 'cloud' || result?.remarkSource === 'local' || result?.remarkSource === 'none'
        ? result.remarkSource
        : 'local'
    const localSaved = typeof result?.localRemark === 'string' ? result.localRemark : next
    const saved = typeof result?.remark === 'string' ? result.remark : localSaved
    const target = items.value.find((item) => item.pid === pid)
    if (target) {
      target.remark = saved
      target.remarkSource = returnedSource
    }
    if (editingPid.value === pid) {
      editingPid.value = null
      remarkDraft.value = ''
    }
    if (returnedSource === 'cloud') {
      // A concurrent pull shadowed the local fallback: cloud wins and the row becomes read-only.
      if (saved !== localSaved) toast.warning('云端备注优先，已显示云端备注')
      else toast.success('备注已保存，云端备注优先')
      void load()
      void loadCloudStatus()
      return
    }
    toast.success('备注已保存', {
      actionLabel: '撤销',
      onAction: async () => {
        const current = items.value.find((item) => item.pid === pid)
        if (current?.remarkSource === 'cloud') {
          toast.warning('云端备注优先，无法撤销')
          return
        }
        if (current && current.remark !== saved) {
          toast.warning('备注已再次变更，无法撤销')
          return
        }
        try {
          const undoResult = await pidsApi.updateRemark(pid, previous)
          const undoSource: PidItem['remarkSource'] =
            undoResult?.remarkSource === 'cloud' || undoResult?.remarkSource === 'local' || undoResult?.remarkSource === 'none'
              ? undoResult.remarkSource
              : 'local'
          const targetRow = items.value.find((item) => item.pid === pid)
          if (targetRow) {
            targetRow.remark = typeof undoResult?.remark === 'string' ? undoResult.remark : previous
            targetRow.remarkSource = undoSource
          }
          if (undoSource === 'cloud') {
            toast.warning('云端备注优先，已显示云端备注')
            void load()
          } else {
            toast.success('已撤销')
          }
          void loadCloudStatus()
        } catch (error) {
          toast.error(errorMessage(error, '撤销失败'))
        }
      },
    })
  } catch (error) {
    // Keep the editor open with the draft so the user can correct and retry.
    toast.error(errorMessage(error, '备注保存失败'))
  } finally {
    remarkSaving.value = false
  }
}

/* -------------------------------------------------------------------------- */
/* Cloud remark sync status                                                   */
/* -------------------------------------------------------------------------- */

const cloudStatus = ref<DeviceRemarksPullStatus | null>(null)
const cloudStatusLoading = ref(false)
const cloudSyncing = ref(false)
const cloudStatusError = ref('')
let cloudStatusSeq = 0

const cloudConfigured = computed(() => cloudStatus.value?.configured === true)
const cloudRunning = computed(() => cloudSyncing.value || cloudStatus.value?.running === true)
const cloudCanSync = computed(() => cloudConfigured.value && !cloudRunning.value && !cloudStatusLoading.value)
const cloudSyncLabel = computed(() => (cloudRunning.value ? '拉取中' : '立即拉取'))
const cloudErrorText = computed(() => cloudStatus.value?.lastError || cloudStatusError.value)
const cloudErrorShort = computed(() => {
  const text = cloudErrorText.value
  return text.length > 72 ? `${text.slice(0, 72)}…` : text
})
const cloudLastSyncText = computed(() =>
  cloudStatus.value?.lastSuccessAt ? formatDateTime(cloudStatus.value.lastSuccessAt) : '尚未同步',
)

async function loadCloudStatus(): Promise<void> {
  const seq = ++cloudStatusSeq
  cloudStatusLoading.value = true
  try {
    const data = await deviceRemarksApi.status()
    if (seq !== cloudStatusSeq || !alive) return
    cloudStatus.value = data
    cloudStatusError.value = ''
  } catch (err) {
    if (seq !== cloudStatusSeq || !alive) return
    cloudStatusError.value = errorMessage(err, '云端备注状态加载失败')
  } finally {
    if (seq === cloudStatusSeq) cloudStatusLoading.value = false
  }
}

async function syncCloudRemarks(): Promise<void> {
  if (cloudSyncing.value || !cloudConfigured.value) return
  cloudSyncing.value = true
  cloudStatusError.value = ''
  try {
    const data = await deviceRemarksApi.sync()
    if (!alive) return
    if (data?.status) cloudStatus.value = data.status
    const count = data?.result?.count ?? data?.status?.count ?? 0
    toast.success(`云端备注已拉取：${count} 条`)
    await load()
  } catch (err) {
    if (!alive) return
    toast.error(errorMessage(err, '云端备注拉取失败'))
    // The status endpoint carries the persisted error so the bar can show it inline.
    await loadCloudStatus()
  } finally {
    if (alive) cloudSyncing.value = false
  }
}

/* -------------------------------------------------------------------------- */
/* Distribution toggle                                                        */
/* -------------------------------------------------------------------------- */

interface DistributionTarget {
  pid: string
  nextActive: boolean
}

const toggleDialog = ref(false)
const toggleTarget = ref<DistributionTarget | null>(null)
const toggleLoading = ref(false)
const distributionPendingPid = ref<string | null>(null)

function rowBusy(row: PidItem) {
  return distributionPendingPid.value === row.pid || (remarkSaving.value && editingPid.value === row.pid)
}

function inventoryStatus(count: number): { label: string; tone: 'success' | 'warning' | 'danger' } {
  if (count <= 0) return { label: '无库存', tone: 'danger' }
  if (count <= 10) return { label: '库存偏低', tone: 'warning' }
  return { label: '库存充足', tone: 'success' }
}

function openToggleDialog(row: PidItem) {
  if (rowBusy(row)) return
  toggleTarget.value = { pid: row.pid, nextActive: row.distributionActive !== 1 }
  toggleDialog.value = true
}

async function confirmToggleDistribution() {
  const target = toggleTarget.value
  if (!target || toggleLoading.value) return
  toggleLoading.value = true
  distributionPendingPid.value = target.pid
  try {
    const result = await pidsApi.setDistribution(target.pid, target.nextActive)
    const active = typeof result?.distributionActive === 'boolean' ? result.distributionActive : target.nextActive
    const row = items.value.find((item) => item.pid === target.pid)
    if (row) row.distributionActive = active ? 1 : 0
    toggleDialog.value = false
    toast.success(active ? '已启动授权码分发' : '已停止授权码分发')
  } catch (error) {
    toast.error(errorMessage(error, target.nextActive ? '启动分发失败' : '停止分发失败'))
  } finally {
    toggleLoading.value = false
    distributionPendingPid.value = null
  }
}

/* -------------------------------------------------------------------------- */
/* Apply authorization code                                                   */
/* -------------------------------------------------------------------------- */

const applyDialog = ref(false)
const applyPid = ref('')
const applyRemark = ref('')
const applyMac = ref('')
const applyLoading = ref(false)
const applyError = ref('')
const applyResult = ref<ApplyAuthorizationResult | null>(null)
const applyMacInput = ref<{ focus: () => void } | null>(null)
const didCopied = ref(false)
let didCopyTimer: number | undefined

function applyDisabled(row: PidItem) {
  if (!distributionEnabled.value) return true
  return row.availableCodes <= 0 || row.distributionActive !== 1
}

function applyDisabledReason(row: PidItem) {
  if (!distributionEnabled.value) return '镜像模式已禁用分发'
  if (row.distributionActive !== 1) return '分发已停止，请先启动分发'
  if (row.availableCodes <= 0) return '当前无可用库存'
  return ''
}

function openApply(row: PidItem) {
  if (rowBusy(row) || applyDisabled(row)) return
  applyPid.value = row.pid
  applyRemark.value = row.remark || ''
  applyMac.value = ''
  applyError.value = ''
  applyResult.value = null
  applyLoading.value = false
  didCopied.value = false
  applyDialog.value = true
  window.setTimeout(() => {
    if (applyDialog.value && !applyResult.value) applyMacInput.value?.focus()
  }, 80)
}

function closeApply() {
  if (applyLoading.value) return
  applyDialog.value = false
}

const prettyPayload = computed(() => JSON.stringify(applyResult.value?.payload ?? {}, null, 2))

const applyMode = computed(() => {
  const mode = applyResult.value?.mode
  if (mode === 'reused') return { label: '已有分配 · 返回原记录', tone: 'badge--info' }
  if (mode === 'assigned') return { label: '新分配', tone: 'badge--success' }
  return { label: mode || '—', tone: 'badge--neutral' }
})

async function submitApply() {
  if (applyLoading.value || applyResult.value) return
  if (!applyPid.value) return
  const mac = applyMac.value.trim()
  if (!mac) {
    applyError.value = '请输入设备 MAC 地址'
    applyMacInput.value?.focus()
    return
  }
  applyLoading.value = true
  applyError.value = ''
  try {
    // This adapter targets the frozen device endpoint and returns its compatible data envelope.
    const result = await pidsApi.applyCode(applyPid.value, mac)
    if (!alive) return
    applyResult.value = result
    applyMac.value = result.mac || mac
    toast.success('授权码申请成功')
    // Refresh stock figures behind the dialog without clearing the displayed result.
    void load()
  } catch (error) {
    if (!alive) return
    const message = errorDetails(error)[0] ?? errorMessage(error, '授权码申请失败')
    applyError.value = message
    toast.error(message)
  } finally {
    if (alive) applyLoading.value = false
  }
}

async function writeClipboard(text: string) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text)
    return
  }
  const textarea = document.createElement('textarea')
  textarea.value = text
  textarea.setAttribute('readonly', '')
  textarea.style.position = 'fixed'
  textarea.style.opacity = '0'
  document.body.appendChild(textarea)
  textarea.select()
  const ok = document.execCommand('copy')
  textarea.remove()
  if (!ok) throw new Error('copy failed')
}

async function copyDid() {
  const did = applyResult.value?.display_code
  if (!did) return
  try {
    await writeClipboard(did)
    didCopied.value = true
    toast.success('DID 已复制')
    if (didCopyTimer !== undefined) window.clearTimeout(didCopyTimer)
    didCopyTimer = window.setTimeout(() => {
      didCopied.value = false
      didCopyTimer = undefined
    }, 1600)
  } catch {
    toast.error('复制失败，请手动选择复制')
  }
}

/* -------------------------------------------------------------------------- */
/* Remark import / export and navigation                                      */
/* -------------------------------------------------------------------------- */

const remarkFileInput = ref<HTMLInputElement | null>(null)
const importingRemarks = ref(false)
const exportingRemarks = ref(false)

function triggerRemarkImport() {
  if (importingRemarks.value) return
  remarkFileInput.value?.click()
}

async function onRemarkFileChange(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file || importingRemarks.value) {
    input.value = ''
    return
  }
  importingRemarks.value = true
  try {
    const result = await pidsApi.importRemarks(file)
    if (!alive) return
    const cloudHint =
      typeof result.cloudOverridden === 'number' && result.cloudOverridden > 0
        ? `，${result.cloudOverridden} 条由云端备注优先`
        : ''
    toast.success(`备注导入完成：新增 ${result.created}，更新 ${result.updated}，未变化 ${result.unchanged}${cloudHint}`)
    query.page = 1
    void load()
    void loadCloudStatus()
  } catch (error) {
    if (!alive) return
    const details = errorDetails(error)
    const summary = errorMessage(error, '备注导入失败')
    const message = details.length
      ? `${summary}：${details[0]}${details.length > 1 ? `（共 ${details.length} 项问题）` : ''}`
      : summary
    toast.error(message)
  } finally {
    input.value = ''
    importingRemarks.value = false
  }
}

async function exportRemarks() {
  if (exportingRemarks.value) return
  exportingRemarks.value = true
  try {
    const result = await exportsApi.pidRemarks()
    if (!alive) return
    toast.success(result?.filename ? `产品备注已导出：${result.filename}` : '产品备注已导出')
  } catch (error) {
    if (!alive) return
    toast.error(errorMessage(error, '导出产品备注失败'))
  } finally {
    exportingRemarks.value = false
  }
}

function showDetails(row: PidItem) {
  void router.push({ path: '/inventory', query: { pid: row.pid } })
}

onMounted(() => {
  void load()
  void loadCloudStatus()
})

onBeforeUnmount(() => {
  alive = false
  requestSeq += 1
  clearSearchTimer()
  if (didCopyTimer !== undefined) window.clearTimeout(didCopyTimer)
})
</script>

<template>
  <div ref="rootRef" class="pids-page">
    <PageHeader title="PID 清单">
      <template #actions>
        <input
          ref="remarkFileInput"
          class="pids-file-input"
          type="file"
          accept="application/json,.json"
          tabindex="-1"
          aria-hidden="true"
          data-testid="pids-import-input"
          @change="onRemarkFileChange"
        />
        <el-button :loading="importingRemarks" :disabled="importingRemarks" data-testid="pids-import" @click="triggerRemarkImport">
          <AppIcon v-if="!importingRemarks" name="upload" size="sm" />导入备注
        </el-button>
        <el-button :loading="exportingRemarks" :disabled="exportingRemarks" data-testid="pids-export" @click="exportRemarks">
          <AppIcon v-if="!exportingRemarks" name="download" size="sm" />导出备注
        </el-button>
        <button
          type="button"
          class="icon-button icon-button--bordered page-icon-button"
          aria-label="刷新 PID 清单"
          title="刷新 PID 清单"
          :disabled="loading"
          data-testid="pids-refresh"
          @click="refreshList"
        >
          <AppIcon name="refresh" :spin="loading && !initialLoading" />
        </button>
      </template>
    </PageHeader>

    <ContentCard class="pids-surface">
      <div v-if="cloudConfigured && cloudStatus" class="pids-cloud-bar" data-testid="pids-cloud-bar">
        <div class="pids-cloud-bar__main">
          <span class="pids-cloud-bar__icon" aria-hidden="true"><AppIcon name="database" size="sm" /></span>
          <div class="pids-cloud-bar__text">
            <div class="pids-cloud-bar__title">
              <strong>云端备注 {{ cloudStatus.count }} 条</strong>
              <span class="pids-cloud-bar__hint" title="云端备注优先于本地备注，本地备注仅作兜底">云端备注优先</span>
            </div>
            <div class="pids-cloud-bar__meta">
              <span class="pids-cloud-bar__time numeric">已同步：{{ cloudLastSyncText }}</span>
              <span
                v-if="cloudErrorText"
                class="pids-cloud-bar__error"
                role="status"
                :title="cloudErrorText"
                data-testid="pids-cloud-error"
              >{{ cloudErrorShort }}</span>
            </div>
          </div>
        </div>
        <el-button
          class="pids-cloud-bar__sync"
          :loading="cloudRunning"
          :disabled="!cloudCanSync"
          data-testid="pids-cloud-sync"
          @click="syncCloudRemarks"
        >
          <AppIcon v-if="!cloudRunning" name="refresh" size="sm" />{{ cloudSyncLabel }}
        </el-button>
      </div>

      <div class="toolbar pids-toolbar" role="search">
        <el-input
          v-model="searchInput"
          class="filter-search pids-search"
          clearable
          placeholder="搜索 PID 或产品备注"
          aria-label="搜索 PID 或产品备注"
          data-testid="pids-search"
          @keyup.enter="applySearch"
          @clear="clearSearch"
        >
          <template #prefix><AppIcon name="search" size="sm" /></template>
        </el-input>
        <button v-if="hasSearch" type="button" class="quiet-button" @click="clearSearch">
          <AppIcon name="reset" size="sm" />重置
        </button>
        <span class="toolbar__spacer" />
        <span class="toolbar-note pids-total" aria-live="polite">共 <strong class="numeric">{{ total }}</strong> 个 PID</span>
      </div>

      <div v-if="initialLoading" class="pids-skeleton" aria-busy="true">
        <span class="sr-only">正在加载 PID 清单</span>
        <div v-for="n in 6" :key="n" class="pids-skeleton__row">
          <span class="skeleton-bar pids-skeleton__index" />
          <span class="skeleton-bar pids-skeleton__pid" />
          <span class="skeleton-bar pids-skeleton__remark" />
          <span class="skeleton-bar pids-skeleton__num" />
          <span class="skeleton-bar pids-skeleton__num" />
          <span class="skeleton-bar pids-skeleton__badge" />
        </div>
      </div>

      <template v-else>
        <div v-if="error && items.length" class="inline-banner inline-banner--warning pids-banner" role="alert">
          <AppIcon name="warning" size="sm" />
          <div class="inline-banner__body">刷新失败：{{ error }}。当前显示上次加载的 PID 数据。</div>
          <div class="inline-banner__actions">
            <button type="button" class="row-action row-action--accent" :disabled="loading" @click="retryList">
              <AppIcon name="refresh" size="xs" :spin="loading" />重试
            </button>
          </div>
        </div>

        <StatePanel
          v-if="error && !items.length"
          type="error"
          title="PID 清单加载失败"
          :description="error"
          action-label="重试"
          @action="retryList"
        />
        <StatePanel v-else-if="!items.length && loading" type="loading" title="正在查询 PID" />
        <StatePanel
          v-else-if="!items.length && appliedSearch"
          type="empty"
          icon="search"
          :title="`未找到匹配“${appliedSearch}”的 PID`"
          description="试试更换关键词，或清除搜索查看全部 PID。"
          action-label="清除搜索"
          secondary-action-label="刷新"
          @action="clearSearch"
          @secondary="refreshList"
        />
        <StatePanel
          v-else-if="!items.length"
          type="empty"
          icon="pids"
          title="暂无 PID 数据"
          description="导入授权码后，这里会列出对应的 PID。"
          action-label="刷新"
          secondary-action-label="批量导入"
          @action="refreshList"
          @secondary="router.push('/import')"
        />

        <template v-else>
          <div class="pids-results" :aria-busy="loading ? 'true' : undefined">
            <span v-if="loading" class="table-refreshing"><AppIcon name="spinner" spin size="xs" />更新中</span>

            <!-- Mobile: touch-friendly cards -->
            <div v-if="isMobile" class="pids-cards" data-testid="pids-cards">
              <article v-for="(row, index) in items" :key="row.pid" class="pids-card">
                <header class="pids-card__head">
                  <div class="pids-card__identity">
                    <span class="record-card__index numeric">{{ seqOf(index) }}</span>
                    <strong class="pids-pid mono">{{ row.pid }}</strong>
                  </div>
                  <span class="badge" :class="row.distributionActive === 1 ? 'badge--success' : 'badge--neutral'">
                    <span class="badge__dot" aria-hidden="true" />{{ row.distributionActive === 1 ? '分发中' : '已停止' }}
                  </span>
                </header>

                <div class="pids-card__remark">
                  <span class="pids-card__label">产品备注</span>
                  <div
                    v-if="row.remarkSource === 'cloud'"
                    class="remark-cloud remark-cloud--card"
                    :title="`${row.remark} · 云端备注优先，请在 Casdon 设备备注页修改`"
                    data-testid="pids-cloud-remark"
                  >
                    <span class="remark-cloud__text">{{ row.remark }}</span>
                    <span class="badge badge--accent remark-cloud__badge"><AppIcon name="database" size="xs" />云端</span>
                  </div>
                  <el-input
                    v-else-if="editingPid === row.pid"
                    v-model="remarkDraft"
                    class="remark-editor__input"
                    maxlength="200"
                    placeholder="填写产品备注"
                    :disabled="remarkSaving"
                    :aria-label="`编辑 PID ${row.pid} 的产品备注`"
                    @keydown.enter="onRemarkEnter($event, row)"
                    @keydown.esc="onRemarkEscape"
                    @blur="onRemarkBlur(row)"
                  />
                  <button
                    v-else
                    type="button"
                    class="remark-editor"
                    :class="{ 'is-empty': !row.remark }"
                    :aria-label="`编辑 PID ${row.pid} 的产品备注`"
                    :title="row.remark ? `${row.remark} · 点击编辑` : '点击添加产品备注'"
                    @click="startRemarkEdit(row)"
                  >
                    <span class="remark-editor__text">{{ row.remark || '添加备注' }}</span>
                    <span class="remark-editor__hint" aria-hidden="true"><AppIcon name="edit" size="xs" /></span>
                  </button>
                </div>

                <dl class="pids-card__stats">
                  <div class="pids-card__stat">
                    <dt>库存状态</dt>
                    <dd>
                      <span class="badge" :class="`badge--${inventoryStatus(row.availableCodes).tone}`">
                        <span class="badge__dot" aria-hidden="true" />{{ inventoryStatus(row.availableCodes).label }}
                      </span>
                    </dd>
                  </div>
                  <div class="pids-card__stat">
                    <dt>总数</dt>
                    <dd class="numeric">{{ row.totalCodes }}</dd>
                  </div>
                  <div class="pids-card__stat">
                    <dt>可分配</dt>
                    <dd class="numeric">{{ row.availableCodes }}</dd>
                  </div>
                  <div class="pids-card__stat">
                    <dt>已分配</dt>
                    <dd class="numeric">{{ row.assignedCodes }}</dd>
                  </div>
                  <div class="pids-card__stat pids-card__stat--wide">
                    <dt>数据更新时间</dt>
                    <dd class="numeric">{{ formatDateTime(row.lastDataAt) }}</dd>
                  </div>
                </dl>

                <footer class="pids-card__actions">
                  <template v-if="distributionEnabled">
                    <button
                      type="button"
                      class="row-action"
                      :class="row.distributionActive === 1 ? 'row-action--warning' : 'row-action--accent'"
                      :disabled="rowBusy(row)"
                      @click="openToggleDialog(row)"
                    >
                      <AppIcon
                        :name="distributionPendingPid === row.pid ? 'spinner' : row.distributionActive === 1 ? 'pause' : 'play'"
                        :spin="distributionPendingPid === row.pid"
                        size="sm"
                      />
                      {{ distributionPendingPid === row.pid ? '处理中' : row.distributionActive === 1 ? '停止分发' : '启动分发' }}
                    </button>
                  </template>
                  <button
                    type="button"
                    class="row-action row-action--accent"
                    :disabled="applyDisabled(row) || rowBusy(row)"
                    :title="applyDisabledReason(row) || undefined"
                    @click="openApply(row)"
                  >
                    <AppIcon name="key" size="sm" />申请授权码
                  </button>
                  <button type="button" class="row-action" :disabled="rowBusy(row)" @click="showDetails(row)">
                    <AppIcon name="eye" size="sm" />查看数据
                  </button>
                </footer>
              </article>
            </div>

            <!-- Desktop: Element Plus table with sticky action column -->
            <div v-else class="table-shell table-scroll pids-table-shell" data-testid="pids-table">
              <el-table :data="items" row-key="pid" class="pids-table" aria-label="PID 清单">
                <el-table-column label="序号" width="44" align="center">
                  <template #default="{ $index }">
                    <span class="numeric row-index">{{ seqOf($index) }}</span>
                  </template>
                </el-table-column>
                <el-table-column label="PID" min-width="124">
                  <template #default="{ row }">
                    <span class="pids-pid mono" :title="row.pid">{{ row.pid }}</span>
                  </template>
                </el-table-column>
                <el-table-column label="产品备注" min-width="156">
                  <template #default="{ row }">
                    <div
                      v-if="row.remarkSource === 'cloud'"
                      class="remark-cloud"
                      :title="`${row.remark} · 云端备注优先，请在 Casdon 设备备注页修改`"
                      data-testid="pids-cloud-remark"
                    >
                      <span class="remark-cloud__text">{{ row.remark }}</span>
                      <span class="badge badge--accent remark-cloud__badge"><AppIcon name="database" size="xs" />云端</span>
                    </div>
                    <el-input
                      v-else-if="editingPid === row.pid"
                      v-model="remarkDraft"
                      class="remark-editor__input"
                      maxlength="200"
                      placeholder="填写产品备注"
                      :disabled="remarkSaving"
                      :aria-label="`编辑 PID ${row.pid} 的产品备注`"
                      @keydown.enter="onRemarkEnter($event, row)"
                      @keydown.esc="onRemarkEscape"
                      @blur="onRemarkBlur(row)"
                    />
                    <button
                      v-else
                      type="button"
                      class="remark-editor"
                      :class="{ 'is-empty': !row.remark }"
                      :aria-label="`编辑 PID ${row.pid} 的产品备注`"
                      :title="row.remark ? `${row.remark} · 点击编辑` : '点击添加产品备注'"
                      @click="startRemarkEdit(row)"
                    >
                      <span class="remark-editor__text">{{ row.remark || '添加备注' }}</span>
                      <span class="remark-editor__hint" aria-hidden="true"><AppIcon name="edit" size="xs" /></span>
                    </button>
                  </template>
                </el-table-column>
                <el-table-column label="总数" width="52" align="right">
                  <template #default="{ row }">
                    <span class="numeric pids-num">{{ row.totalCodes }}</span>
                  </template>
                </el-table-column>
                <el-table-column label="可分配" width="62" align="right">
                  <template #default="{ row }">
                    <span class="numeric pids-num pids-num--strong">{{ row.availableCodes }}</span>
                  </template>
                </el-table-column>
                <el-table-column label="已分配" width="62" align="right">
                  <template #default="{ row }">
                    <span class="numeric pids-num">{{ row.assignedCodes }}</span>
                  </template>
                </el-table-column>
                <el-table-column label="库存状态" width="96">
                  <template #default="{ row }">
                    <span class="badge" :class="`badge--${inventoryStatus(row.availableCodes).tone}`">
                      <span class="badge__dot" aria-hidden="true" />{{ inventoryStatus(row.availableCodes).label }}
                    </span>
                  </template>
                </el-table-column>
                <el-table-column label="分发状态" width="84">
                  <template #default="{ row }">
                    <span class="badge" :class="row.distributionActive === 1 ? 'badge--success' : 'badge--neutral'">
                      <span class="badge__dot" aria-hidden="true" />{{ row.distributionActive === 1 ? '分发中' : '已停止' }}
                    </span>
                  </template>
                </el-table-column>
                <el-table-column label="数据更新时间" min-width="152">
                  <template #default="{ row }">
                    <span class="numeric cell-time">{{ formatDateTime(row.lastDataAt) }}</span>
                  </template>
                </el-table-column>
                <el-table-column label="操作" width="218" align="right" fixed="right">
                  <template #default="{ row }">
                    <div class="record-actions">
                      <template v-if="distributionEnabled">
                        <button
                          type="button"
                          class="row-action"
                          :class="row.distributionActive === 1 ? 'row-action--warning' : 'row-action--accent'"
                          :disabled="rowBusy(row)"
                          @click="openToggleDialog(row)"
                        >
                          <AppIcon
                            :name="distributionPendingPid === row.pid ? 'spinner' : row.distributionActive === 1 ? 'pause' : 'play'"
                            :spin="distributionPendingPid === row.pid"
                            size="sm"
                          />
                          {{ distributionPendingPid === row.pid ? '处理中' : row.distributionActive === 1 ? '停止分发' : '启动分发' }}
                        </button>
                      </template>
                      <button
                        type="button"
                        class="row-action row-action--accent"
                        :disabled="applyDisabled(row) || rowBusy(row)"
                        :title="applyDisabledReason(row) || undefined"
                        @click="openApply(row)"
                      >
                        <AppIcon name="key" size="sm" />申请授权码
                      </button>
                      <button type="button" class="row-action" :disabled="rowBusy(row)" @click="showDetails(row)">
                        <AppIcon name="eye" size="sm" />查看数据
                      </button>
                    </div>
                  </template>
                </el-table-column>
              </el-table>
            </div>
          </div>

          <AppPagination
            :page="query.page"
            :page-size="query.pageSize"
            :total="total"
            :page-sizes="[20, 50, 100]"
            :disabled="loading"
            @change="onPageChange"
          />
        </template>
      </template>
    </ContentCard>

    <!-- Apply authorization dialog -->
    <AppDialog
      v-model="applyDialog"

      :title="applyResult ? '申请结果' : '申请授权码'"
      icon="key"
      :loading="applyLoading"
      width="580px"
    >
      <div class="apply-dialog">
        <div class="apply-target">
          <span class="apply-target__label">PID</span>
          <code class="apply-target__pid mono">{{ applyPid }}</code>
          <span v-if="applyRemark" class="apply-target__remark">{{ applyRemark }}</span>
        </div>

        <form v-if="!applyResult" class="apply-form" novalidate @submit.prevent="submitApply">
          <div class="field-stack">
            <label class="field-label" for="apply-mac">设备 MAC 地址</label>
            <el-input
              id="apply-mac"
              ref="applyMacInput"
              v-model="applyMac"
              clearable
              placeholder="例如 AA:BB:CC:11:22:33"
              autocomplete="off"
              spellcheck="false"
              :disabled="applyLoading"
              :aria-invalid="applyError ? 'true' : undefined"
              :aria-describedby="applyError ? 'apply-mac-error' : 'apply-mac-hint'"
              data-testid="apply-mac"
              @input="applyError = ''"
            >
              <template #prefix><AppIcon name="wifi" size="sm" /></template>
            </el-input>
            <p v-if="applyError" id="apply-mac-error" class="field-error" role="alert" data-testid="apply-error">
              {{ applyError }}
            </p>
            <p v-else id="apply-mac-hint" class="field-hint">分配后立即绑定该 MAC；同一 MAC 重复申请返回原授权码。</p>
          </div>
        </form>

        <div v-else class="apply-result" data-testid="apply-result">
          <div class="apply-success">
            <span class="apply-success__icon"><AppIcon name="success" size="md" /></span>
            <div>
              <strong>授权码申请成功</strong>
              <p>已分配给设备 <span class="mono">{{ applyResult.mac }}</span></p>
            </div>
          </div>

          <dl class="apply-summary">
            <div class="apply-summary__item apply-summary__item--wide">
              <dt>DID</dt>
              <dd>
                <div class="detail-code apply-did">
                  <span class="apply-did__value mono">{{ applyResult.display_code }}</span>
                  <button
                    type="button"
                    class="icon-button"
                    :aria-label="didCopied ? '已复制 DID' : '复制 DID'"
                    :title="didCopied ? '已复制' : '复制 DID'"
                    @click="copyDid"
                  >
                    <AppIcon :name="didCopied ? 'check' : 'copy'" size="sm" />
                  </button>
                </div>
              </dd>
            </div>
            <div class="apply-summary__item">
              <dt>MAC</dt>
              <dd class="mono">{{ applyResult.mac }}</dd>
            </div>
            <div class="apply-summary__item">
              <dt>批次</dt>
              <dd>{{ applyResult.source_batch || '—' }}</dd>
            </div>
            <div class="apply-summary__item apply-summary__item--wide">
              <dt>分配模式</dt>
              <dd>
                <span class="badge" :class="applyMode.tone">
                  <span class="badge__dot" aria-hidden="true" />{{ applyMode.label }}
                </span>
              </dd>
            </div>
          </dl>

          <section class="detail-section">
            <p class="detail-section__title">载荷 · PAYLOAD</p>
            <pre class="json-block apply-payload">{{ prettyPayload }}</pre>
          </section>
        </div>
      </div>

      <template #footer>
        <template v-if="!applyResult">
          <el-button :disabled="applyLoading" @click="closeApply">取消</el-button>
          <el-button
            type="primary"
            :loading="applyLoading"
            :disabled="!applyMac.trim() || applyLoading"
            data-testid="apply-submit"
            @click="submitApply"
          >
            确认申请
          </el-button>
        </template>
        <el-button v-else type="primary" data-testid="apply-done" @click="closeApply">完成</el-button>
      </template>
    </AppDialog>

    <!-- Distribution start / stop confirmation -->
    <ConfirmDialog
      v-model="toggleDialog"

      :title="toggleTarget?.nextActive ? '启动授权码分发' : '停止授权码分发'"
      :tone="toggleTarget?.nextActive ? 'accent' : 'warning'"
      :icon="toggleTarget?.nextActive ? 'play' : 'warning'"
      :confirm-text="toggleTarget?.nextActive ? '启动分发' : '停止分发'"
      cancel-text="取消"
      :loading="toggleLoading"
      :confirm-disabled="toggleLoading"
      width="460px"
      @confirm="confirmToggleDistribution"
    >
      <template v-if="toggleTarget">
        <p v-if="toggleTarget.nextActive">
          启动后，PID <strong class="mono">{{ toggleTarget.pid }}</strong> 可继续为新设备发放授权码。
        </p>
        <p v-else>
          停止后，PID <strong class="mono">{{ toggleTarget.pid }}</strong> 的新分配请求将被拒绝；已分配的授权码仍会返回原记录。
        </p>
      </template>
    </ConfirmDialog>
  </div>
</template>
