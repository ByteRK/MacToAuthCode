<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import AppDialog from '../components/AppDialog.vue'
import AppIcon from '../components/AppIcon.vue'
import ContentCard from '../components/ContentCard.vue'
import FileDropzone from '../components/FileDropzone.vue'
import PageHeader from '../components/PageHeader.vue'
import StatePanel from '../components/StatePanel.vue'
import { errorDetails, errorMessage, mirrorApi } from '../api'
import type { MirrorPreviewData, MirrorSnapshotMeta, SnapshotSummary } from '../api/types'
import { toast } from '../composables/useToast'
import { session } from '../stores/session'
import { formatDateTime } from '../utils/time'

const router = useRouter()

const SNAPSHOT_ACCEPT = '.tar.gz,.tgz,application/gzip'
/** The server always sends this warning; the dialog states it explicitly before listing extras. */
const CLEAR_DATA_WARNING = '将清除本地全部数据'

const current = ref<MirrorSnapshotMeta | null>(null)
const history = ref<MirrorSnapshotMeta[]>([])
const mirrorMode = ref(false)
const hasStatus = ref(false)
const loaded = ref(false)
const loading = ref(false)
const error = ref('')

const selectedFile = ref<File | null>(null)
const fileError = ref('')
const previewing = ref(false)
const previewError = ref('')
const preview = ref<MirrorPreviewData | null>(null)
const previewDialog = ref(false)
const importing = ref(false)
const importError = ref('')

let alive = true
let inFlight: Promise<void> | null = null

function describeError(err: unknown, fallback: string) {
  const details = errorDetails(err)
  const base = errorMessage(err, fallback)
  return details.length ? `${base}：${details[0]}${details.length > 1 ? `（共 ${details.length} 项）` : ''}` : base
}

async function fetchStatus(): Promise<void> {
  if (inFlight) return inFlight
  loading.value = true
  inFlight = (async () => {
    try {
      const data = await mirrorApi.status()
      if (!alive) return
      // The route guard already limits this page to mirror sessions; the response flag is authoritative
      // when present, and older payloads fall back to the session mode.
      mirrorMode.value =
        typeof data.mirrorMode === 'boolean' ? data.mirrorMode : session.state.deploymentMode === 'mirror'
      current.value = data.current ?? null
      history.value = Array.isArray(data.history) ? data.history : []
      hasStatus.value = true
      error.value = ''
    } catch (err) {
      if (!alive) return
      // Keep the last rendered snapshot state; the page shows an inline retry banner above it.
      error.value = errorMessage(err, '快照状态加载失败')
    } finally {
      if (alive) {
        loading.value = false
        loaded.value = true
      }
      inFlight = null
    }
  })()
  return inFlight
}

async function manualRefresh() {
  if (loading.value) return
  await fetchStatus()
}

function retry() {
  if (loading.value) return
  error.value = ''
  loaded.value = false
  void fetchStatus()
}

const isMirrorMode = computed(() => mirrorMode.value === true)
const initialLoading = computed(() => !loaded.value)
const fatalError = computed(() => Boolean(error.value) && !hasStatus.value)

const extraWarnings = computed(() => {
  const warnings = preview.value?.warnings
  return Array.isArray(warnings)
    ? warnings.filter((item) => typeof item === 'string' && item.trim() !== CLEAR_DATA_WARNING)
    : []
})

function summaryTiles(summary: SnapshotSummary) {
  return [
    { key: 'totalCodes', label: '授权码总数', value: summary.totalCodes },
    { key: 'availableCodes', label: '可用', value: summary.availableCodes },
    { key: 'assignedCodes', label: '已分配', value: summary.assignedCodes },
    { key: 'pidCount', label: 'PID 数', value: summary.pidCount },
    { key: 'auditCount', label: '审计记录', value: summary.auditCount },
    { key: 'importBatchCount', label: '导入批次', value: summary.importBatchCount },
  ]
}

function formatBytes(bytes: number | null | undefined) {
  const value = typeof bytes === 'number' && Number.isFinite(bytes) && bytes > 0 ? bytes : 0
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
  if (value < 1024 * 1024 * 1024) return `${(value / 1024 / 1024).toFixed(1)} MB`
  return `${(value / 1024 / 1024 / 1024).toFixed(2)} GB`
}

function archiveBytes(archives: { bytes: number }[] | undefined) {
  return (archives ?? []).reduce((total, item) => total + (Number.isFinite(item.bytes) ? item.bytes : 0), 0)
}

function shortId(value: string) {
  return value.length > 12 ? `${value.slice(0, 8)}…` : value
}

function historyKey(row: MirrorSnapshotMeta) {
  return `${row.snapshotId}:${row.importedAt}`
}

/** `history` is the newest-first list of recent imports and includes the current snapshot. */
function isCurrentHistory(row: MirrorSnapshotMeta) {
  return current.value?.snapshotId === row.snapshotId && current.value?.importedAt === row.importedAt
}

function isSnapshotPackage(file: File) {
  const name = file.name.toLowerCase()
  return name.endsWith('.tar.gz') || name.endsWith('.tgz')
}

function onFileChange(file: File | null) {
  if (previewing.value || importing.value) return
  fileError.value = ''
  previewError.value = ''
  if (!file) {
    selectedFile.value = null
    return
  }
  if (!isSnapshotPackage(file)) {
    selectedFile.value = null
    fileError.value = '仅支持 .tar.gz 或 .tgz 快照包'
    return
  }
  if (file.size === 0) {
    selectedFile.value = null
    fileError.value = '快照包为空文件'
    return
  }
  selectedFile.value = file
}

async function previewSelected() {
  const file = selectedFile.value
  if (!file || previewing.value || importing.value) return
  previewing.value = true
  previewError.value = ''
  importError.value = ''
  try {
    const result = await mirrorApi.preview(file)
    if (!alive) return
    preview.value = result
    previewDialog.value = true
  } catch (err) {
    if (!alive) return
    previewError.value = describeError(err, '快照预览失败')
  } finally {
    if (alive) previewing.value = false
  }
}

async function confirmImport() {
  const active = preview.value
  if (!active || importing.value) return
  importing.value = true
  importError.value = ''
  try {
    const result = await mirrorApi.import(active.previewId)
    if (!alive) return
    current.value = result.current
    history.value = Array.isArray(result.history) ? result.history : []
    hasStatus.value = true
    previewDialog.value = false
    selectedFile.value = null
    fileError.value = ''
    previewError.value = ''
    toast.success('快照导入成功', {
      actionLabel: '查看授权码',
      onAction: () => {
        void router.push('/inventory')
      },
    })
    // Re-read the authoritative status (current, history and mirror flag) after the replacement.
    await fetchStatus()
  } catch (err) {
    if (!alive) return
    const message = describeError(err, '快照导入失败')
    importError.value = message
    toast.error(message)
  } finally {
    if (alive) importing.value = false
  }
}

watch(previewDialog, (open) => {
  if (!open) importError.value = ''
})

onMounted(() => {
  void fetchStatus()
})

onBeforeUnmount(() => {
  alive = false
})
</script>

<template>
  <div class="snapshots-page">
    <PageHeader title="数据快照">
      <template #actions>
        <button
          type="button"
          class="icon-button icon-button--bordered page-icon-button"
          aria-label="刷新数据快照"
          title="刷新数据快照"
          :disabled="loading"
          data-testid="snapshots-refresh"
          @click="manualRefresh"
        >
          <AppIcon name="refresh" :spin="loading" />
        </button>
      </template>
    </PageHeader>

    <div v-if="error && hasStatus" class="inline-banner inline-banner--warning snapshots-banner" role="alert">
      <AppIcon name="warning" size="sm" />
      <div class="inline-banner__body">刷新失败：{{ error }}。当前显示上次读取的快照状态。</div>
      <div class="inline-banner__actions">
        <button type="button" class="row-action row-action--accent" :disabled="loading" @click="manualRefresh">
          <AppIcon name="refresh" size="xs" :spin="loading" />重试
        </button>
      </div>
    </div>

    <ContentCard v-if="initialLoading" class="snapshots-card">
      <StatePanel type="loading" title="正在读取快照状态" />
    </ContentCard>

    <ContentCard v-else-if="fatalError" class="snapshots-card">
      <StatePanel
        type="error"
        title="快照状态加载失败"
        :description="error"
        action-label="重试"
        @action="retry"
      />
    </ContentCard>

    <template v-else-if="hasStatus && isMirrorMode">
      <ContentCard class="snapshots-card" title="当前快照" data-testid="snapshots-current">
        <template v-if="current" #actions>
          <button type="button" class="text-link" data-testid="snapshots-go-inventory" @click="router.push('/inventory')">
            授权码管理<AppIcon name="arrowRight" size="xs" />
          </button>
          <button type="button" class="text-link" data-testid="snapshots-go-logs" @click="router.push('/logs')">
            操作记录<AppIcon name="arrowRight" size="xs" />
          </button>
        </template>

        <StatePanel
          v-if="!current"
          type="empty"
          icon="database"
          title="尚未导入快照"
          description="导入镜像快照后显示当前数据摘要。"
        />

        <template v-else>
          <dl class="stat-grid snapshot-stats" aria-label="当前快照统计">
            <div v-for="tile in summaryTiles(current.summary)" :key="tile.key" class="stat-tile">
              <dt>{{ tile.label }}</dt>
              <dd>{{ tile.value }}</dd>
            </div>
          </dl>

          <dl class="snapshot-facts">
            <div class="snapshot-fact snapshot-fact--wide">
              <dt>快照 ID</dt>
              <dd class="mono">{{ current.snapshotId }}</dd>
            </div>
            <div class="snapshot-fact">
              <dt>导入时间</dt>
              <dd class="numeric">{{ formatDateTime(current.importedAt) }}</dd>
            </div>
            <div class="snapshot-fact">
              <dt>来源时间</dt>
              <dd class="numeric">{{ formatDateTime(current.generatedAt) }}</dd>
            </div>
            <div class="snapshot-fact">
              <dt>来源版本</dt>
              <dd>{{ current.appVersion }}</dd>
            </div>
            <div class="snapshot-fact">
              <dt>Schema 版本</dt>
              <dd class="numeric">{{ current.schemaVersion }}</dd>
            </div>
            <div class="snapshot-fact">
              <dt>归档文件</dt>
              <dd class="numeric">{{ current.archiveCount }} 个</dd>
            </div>
            <div class="snapshot-fact">
              <dt>主库大小</dt>
              <dd class="numeric">{{ formatBytes(current.mainBytes) }}</dd>
            </div>
            <div class="snapshot-fact snapshot-fact--wide">
              <dt>主库 SHA-256</dt>
              <dd class="mono snapshot-hash">{{ current.mainSha256 }}</dd>
            </div>
          </dl>
        </template>
      </ContentCard>

      <ContentCard class="snapshots-card snapshots-import" title="导入快照" data-testid="snapshots-import">
        <div class="snapshots-import__body">
          <FileDropzone
            :accept="SNAPSHOT_ACCEPT"
            title="选择快照包"
            icon="database"
            hint="仅支持 .tar.gz / .tgz"
            :file="selectedFile"
            input-test-id="snapshots-file-input"
            data-testid="snapshots-dropzone"
            @change="onFileChange"
          />

          <p v-if="fileError" class="field-error snapshots-import__error" role="alert" data-testid="snapshots-file-error">
            {{ fileError }}
          </p>

          <div v-if="previewError" class="inline-banner inline-banner--danger snapshots-import__error" role="alert">
            <AppIcon name="error" size="sm" />
            <div class="inline-banner__body">预览失败：{{ previewError }}</div>
          </div>

          <div class="snapshots-import__actions">
            <el-button
              type="primary"
              :loading="previewing"
              :disabled="!selectedFile || previewing || importing"
              data-testid="snapshots-preview"
              @click="previewSelected"
            >
              <AppIcon v-if="!previewing" name="eye" size="sm" />预览快照
            </el-button>
          </div>
        </div>
      </ContentCard>

      <ContentCard class="snapshots-card snapshots-history" title="导入历史" data-testid="snapshots-history">
        <template v-if="history.length" #actions>
          <span class="toolbar-note">最近 <strong class="numeric">{{ history.length }}</strong> 次导入</span>
        </template>

        <StatePanel v-if="!history.length" type="empty" icon="history" title="暂无导入历史" />

        <div v-else class="table-shell table-scroll">
          <el-table :data="history" :row-key="historyKey" class="snapshots-table" aria-label="导入历史">
            <el-table-column label="序号" width="54" align="center">
              <template #default="{ $index }">
                <span class="numeric row-index">{{ $index + 1 }}</span>
              </template>
            </el-table-column>
            <el-table-column label="快照 ID" min-width="130">
              <template #default="{ row }">
                <span class="snapshot-id-cell">
                  <span class="mono snapshot-id" :title="row.snapshotId">{{ shortId(row.snapshotId) }}</span>
                  <span v-if="isCurrentHistory(row)" class="badge badge--accent">当前</span>
                </span>
              </template>
            </el-table-column>
            <el-table-column label="来源时间" min-width="160">
              <template #default="{ row }">
                <span class="numeric cell-time">{{ formatDateTime(row.generatedAt) }}</span>
              </template>
            </el-table-column>
            <el-table-column label="导入时间" min-width="160">
              <template #default="{ row }">
                <span class="numeric cell-time">{{ formatDateTime(row.importedAt) }}</span>
              </template>
            </el-table-column>
            <el-table-column label="授权码（总 / 可用 / 已分配）" min-width="190">
              <template #default="{ row }">
                <span class="numeric snapshot-counts">
                  {{ row.summary.totalCodes }} / {{ row.summary.availableCodes }} / {{ row.summary.assignedCodes }}
                </span>
              </template>
            </el-table-column>
            <el-table-column label="PID 数" width="84" align="right">
              <template #default="{ row }">
                <span class="numeric snapshot-num">{{ row.summary.pidCount }}</span>
              </template>
            </el-table-column>
            <el-table-column label="归档" width="74" align="right">
              <template #default="{ row }">
                <span class="numeric snapshot-num">{{ row.archiveCount }}</span>
              </template>
            </el-table-column>
            <el-table-column label="版本" min-width="96">
              <template #default="{ row }">
                <span class="snapshot-version">{{ row.appVersion }}</span>
              </template>
            </el-table-column>
            <el-table-column label="Schema" width="82" align="right">
              <template #default="{ row }">
                <span class="numeric snapshot-num">{{ row.schemaVersion }}</span>
              </template>
            </el-table-column>
          </el-table>
        </div>
      </ContentCard>
    </template>

    <ContentCard v-else-if="hasStatus" class="snapshots-card">
      <StatePanel type="info" icon="database" title="当前为正常模式" description="数据快照仅在镜像模式可用。" />
    </ContentCard>

    <AppDialog
      v-model="previewDialog"
      title="确认导入快照"
      icon="warning"
      tone="warning"
      :loading="importing"
      width="640px"
      data-testid="snapshot-preview-dialog"
    >
      <div v-if="preview" class="snapshot-preview">
        <div class="dialog-warning dialog-warning--danger snapshot-preview__warning" role="alert">
          <AppIcon name="warning" size="sm" />
          <span>将清除本地全部数据并替换为所选快照，操作不可撤销。</span>
        </div>

        <ul v-if="extraWarnings.length" class="snapshot-preview__warnings" aria-label="警告">
          <li v-for="(warning, index) in extraWarnings" :key="index">{{ warning }}</li>
        </ul>

        <section class="snapshot-preview__section">
          <h3 class="snapshot-preview__heading">来源</h3>
          <dl class="snapshot-facts snapshot-facts--compact">
            <div class="snapshot-fact snapshot-fact--wide">
              <dt>快照 ID</dt>
              <dd class="mono">{{ preview.incoming.snapshotId }}</dd>
            </div>
            <div class="snapshot-fact">
              <dt>来源版本</dt>
              <dd>{{ preview.incoming.appVersion }}</dd>
            </div>
            <div class="snapshot-fact">
              <dt>Schema 版本</dt>
              <dd class="numeric">{{ preview.incoming.schemaVersion }}</dd>
            </div>
            <div class="snapshot-fact">
              <dt>生成时间</dt>
              <dd class="numeric">{{ formatDateTime(preview.incoming.generatedAt) }}</dd>
            </div>
            <div class="snapshot-fact">
              <dt>主库大小</dt>
              <dd class="numeric">{{ formatBytes(preview.incoming.mainBytes) }}</dd>
            </div>
            <div class="snapshot-fact">
              <dt>归档文件</dt>
              <dd class="numeric">
                {{ preview.incoming.archiveCount }} 个 · {{ formatBytes(archiveBytes(preview.incoming.archives)) }}
              </dd>
            </div>
          </dl>
        </section>

        <section class="snapshot-preview__section">
          <h3 class="snapshot-preview__heading">统计</h3>
          <dl class="stat-grid snapshot-stats">
            <div v-for="tile in summaryTiles(preview.incoming.summary)" :key="tile.key" class="stat-tile">
              <dt>{{ tile.label }}</dt>
              <dd>{{ tile.value }}</dd>
            </div>
          </dl>
        </section>

        <p class="snapshot-preview__replace">
          <template v-if="preview.current">
            当前快照 <span class="mono">{{ shortId(preview.current.snapshotId) }}</span> 将被替换
            <span class="numeric">（导入于 {{ formatDateTime(preview.current.importedAt) }}）</span>
          </template>
          <template v-else>当前无本地快照。</template>
        </p>

        <p class="snapshot-preview__expiry">
          预览有效期至 <span class="numeric">{{ formatDateTime(preview.expiresAt) }}</span>
        </p>

        <div
          v-if="importError"
          class="inline-banner inline-banner--danger snapshot-preview__error"
          role="alert"
          data-testid="snapshot-import-error"
        >
          <AppIcon name="error" size="sm" />
          <div class="inline-banner__body">导入失败：{{ importError }}</div>
        </div>
      </div>

      <template #footer>
        <el-button :disabled="importing" @click="previewDialog = false">取消</el-button>
        <el-button
          type="danger"
          :loading="importing"
          :disabled="importing || !preview"
          data-testid="snapshot-import-confirm"
          @click="confirmImport"
        >
          <AppIcon v-if="!importing" name="warning" size="sm" />确认导入
        </el-button>
      </template>
    </AppDialog>
  </div>
</template>
