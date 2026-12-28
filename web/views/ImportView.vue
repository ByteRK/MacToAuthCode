<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import type { ImportBatchSummary, ImportDuplicate, ImportPreview, ImportResult } from '../../shared/contracts'
import {
  DEFAULT_IMPORT_ENVIRONMENT,
  IMPORT_ENVIRONMENT_OPTIONS,
  importEnvironmentOption,
  type ImportEnvironment,
} from '../../shared/import-environment'
import { IMPORT_BATCH_STATUS_LABELS, type FieldDef } from '../../shared/record-config'
import { errorDetails, errorMessage, exportsApi, importApi } from '../api'
import AppIcon from '../components/AppIcon.vue'
import ContentCard from '../components/ContentCard.vue'
import FileDropzone from '../components/FileDropzone.vue'
import PageHeader from '../components/PageHeader.vue'
import RecordCell from '../components/RecordCell.vue'
import StatePanel from '../components/StatePanel.vue'
import { toast } from '../composables/useToast'
import { session } from '../stores/session'
import { formatDateTime } from '../utils/time'

type DownloadKind = 'template' | 'assigned'

const router = useRouter()

const file = ref<File | null>(null)
const defaultPid = ref('')
const sourceBatch = ref('')
const environment = ref<ImportEnvironment>(DEFAULT_IMPORT_ENVIRONMENT)
const preview = ref<ImportPreview | null>(null)
const result = ref<ImportResult | null>(null)
const resultEnvironment = ref<ImportEnvironment>(DEFAULT_IMPORT_ENVIRONMENT)
const checking = ref(false)
const committing = ref(false)
const downloading = ref<DownloadKind | ''>('')
const flowError = ref('')
const flowDetails = ref<string[]>([])
const previewInput = ref({ defaultPid: '', sourceBatch: '', environment: DEFAULT_IMPORT_ENVIRONMENT })
const runKey = ref('')

const batches = ref<ImportBatchSummary[]>([])
const batchesLoading = ref(false)
const batchesError = ref('')

const batchStatusField: FieldDef = { key: 'status', label: '状态', renderer: 'batchStatus' }

let previewSeq = 0
let batchesSeq = 0

const existingBatch = computed(() => preview.value?.existingBatch ?? null)
const existingBatchText = computed(() => {
  const batch = existingBatch.value
  if (!batch) return ''
  return `将追加至已有批次（已导入 ${batch.insertedCount}、跳过 ${batch.skippedCount}、导入 ${batch.runCount} 次）`
})
const previewErrors = computed(() => {
  const current = preview.value
  if (!current) return 0
  return Math.max(0, current.totalRows - current.validCount - current.duplicateCount)
})
const resultErrors = computed(() => {
  const current = result.value
  if (!current) return 0
  return Math.max(0, current.totalRows - current.inserted - current.skipped)
})
const resultTone = computed(() => {
  const status = result.value?.status
  if (status === 'partial') return 'warning'
  if (status === 'failed') return 'danger'
  return 'success'
})
const resultStatusLabel = computed(() => IMPORT_BATCH_STATUS_LABELS[result.value?.status ?? ''] ?? '已完成')
const environmentEnabled = computed(() => session.state.importEnvironmentEnabled === true)
const effectiveEnvironment = computed<ImportEnvironment>(() =>
  environmentEnabled.value ? environment.value : DEFAULT_IMPORT_ENVIRONMENT,
)
const selectedEnvironment = computed(() => importEnvironmentOption(effectiveEnvironment.value))
const environmentHint = computed(() => {
  const option = selectedEnvironment.value
  return option.pidSuffix
    ? `${option.label}：最终 PID 自动追加 ${option.pidSuffix}（如 abcdefg${option.pidSuffix}）`
    : '正式环境：PID 保持不变'
})
const resultEnvironmentLabel = computed(() => importEnvironmentOption(resultEnvironment.value).label)
const canCheck = computed(() => Boolean(file.value) && !checking.value && !committing.value)
const canCommit = computed(
  () => Boolean(preview.value && preview.value.validCount > 0 && runKey.value) && !committing.value && !checking.value,
)

function durationText(milliseconds: number) {
  const value = Number.isFinite(milliseconds) ? Math.max(0, milliseconds) : 0
  if (value < 1000) return `${Math.round(value)} ms`
  return `${(value / 1000).toFixed(1)} s`
}

function duplicateTone(item: ImportDuplicate) {
  if (item.duplicateWith === 'assigned') return 'danger'
  if (item.duplicateWith === 'file') return 'warning'
  return 'info'
}

function createRunKey() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  return `run-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

/**
 * Changing a parameter invalidates the preview it was computed from, so a stale
 * preview can never be committed with different inputs. The runKey is rotated too.
 */
function invalidatePreview() {
  previewSeq += 1
  checking.value = false
  preview.value = null
  runKey.value = ''
  flowError.value = ''
  flowDetails.value = []
  previewInput.value = { defaultPid: '', sourceBatch: '', environment: DEFAULT_IMPORT_ENVIRONMENT }
}

function onFileChange(next: File | null) {
  if (committing.value) return
  previewSeq += 1
  checking.value = false
  file.value = next
  preview.value = null
  result.value = null
  runKey.value = ''
  flowError.value = ''
  flowDetails.value = []
  previewInput.value = { defaultPid: '', sourceBatch: '', environment: DEFAULT_IMPORT_ENVIRONMENT }
}

watch([defaultPid, sourceBatch], () => {
  if (checking.value) {
    // A check is in flight for the previous inputs: ignore its response.
    previewSeq += 1
    checking.value = false
  }
  if (!preview.value) return
  const pid = defaultPid.value.trim()
  const batch = sourceBatch.value.trim()
  if (
    pid === previewInput.value.defaultPid &&
    batch === previewInput.value.sourceBatch &&
    environment.value === previewInput.value.environment
  ) return
  invalidatePreview()
})

// The environment changes the final PID, so duplicate checks must rerun after a preview exists.
watch(environment, () => {
  if (committing.value) return
  if (checking.value) {
    previewSeq += 1
    checking.value = false
    void checkFile()
    return
  }
  if (!preview.value) return
  if (environment.value === previewInput.value.environment) return
  invalidatePreview()
  void checkFile()
})

// The selector only lives in this page (no persisted preference). If the feature is turned off
// while a non-production choice is still remembered, reset it so the next import is production.
watch(environmentEnabled, (enabled) => {
  if (!enabled) environment.value = DEFAULT_IMPORT_ENVIRONMENT
})

async function checkFile() {
  const current = file.value
  if (!current || checking.value || committing.value) return
  if (!/\.xlsx$/i.test(current.name)) {
    preview.value = null
    runKey.value = ''
    flowError.value = '仅支持 .xlsx 文件，请重新选择'
    flowDetails.value = []
    toast.error(flowError.value)
    return
  }
  const mySeq = ++previewSeq
  const pid = defaultPid.value.trim()
  const batch = sourceBatch.value.trim()
  const selected = effectiveEnvironment.value
  checking.value = true
  flowError.value = ''
  flowDetails.value = []
  const attemptKey = createRunKey()
  try {
    const inspected = await importApi.preview(current, { defaultPid: pid, sourceBatch: batch, environment: selected })
    if (mySeq !== previewSeq || file.value !== current) return
    previewInput.value = { defaultPid: pid, sourceBatch: inspected.sourceBatch, environment: inspected.environment }
    runKey.value = attemptKey
    preview.value = inspected
    // An auto-generated batch name is shown back in the field so it can be reused or edited.
    if (!sourceBatch.value.trim()) sourceBatch.value = inspected.sourceBatch
  } catch (error) {
    if (mySeq !== previewSeq) return
    preview.value = null
    runKey.value = ''
    flowError.value = errorMessage(error, '检查文件失败')
    flowDetails.value = errorDetails(error)
    toast.error(flowError.value)
  } finally {
    if (mySeq === previewSeq) checking.value = false
  }
}

function resetPreviewState() {
  previewSeq += 1
  checking.value = false
  preview.value = null
  runKey.value = ''
  flowError.value = ''
  flowDetails.value = []
  previewInput.value = { defaultPid: '', sourceBatch: '', environment: DEFAULT_IMPORT_ENVIRONMENT }
}

function cancelPreview() {
  if (committing.value) return
  resetPreviewState()
}

function chooseAnother() {
  if (committing.value) return
  resetPreviewState()
  file.value = null
}

async function commitImport() {
  const current = file.value
  const currentPreview = preview.value
  if (!current || !currentPreview || committing.value || checking.value) return
  if (currentPreview.validCount <= 0) return
  if (!runKey.value) runKey.value = createRunKey()
  const attemptKey = runKey.value
  committing.value = true
  flowError.value = ''
  flowDetails.value = []
  try {
    const imported = await importApi.commit(current, {
      defaultPid: previewInput.value.defaultPid,
      sourceBatch: previewInput.value.sourceBatch,
      environment: previewInput.value.environment,
      runKey: attemptKey,
    })
    if (imported.status === 'failed') {
      // The idempotency key was already consumed by a failed run; rotate it so the next click starts a fresh attempt.
      runKey.value = ''
      if (!flowError.value) flowError.value = '上次导入未成功，请检查文件或批次后重试'
      toast.error(flowError.value)
      void loadBatches()
      return
    }
    resultEnvironment.value = previewInput.value.environment
    result.value = imported
    preview.value = null
    runKey.value = ''
    previewInput.value = { defaultPid: '', sourceBatch: '', environment: DEFAULT_IMPORT_ENVIRONMENT }
    toast.success(`已导入 ${imported.inserted} 条授权码`)
    void loadBatches()
  } catch (error) {
    flowError.value = errorMessage(error, '导入失败')
    flowDetails.value = errorDetails(error)
    toast.error(flowError.value)
    void loadBatches()
  } finally {
    committing.value = false
  }
}

function resetFlow() {
  if (committing.value || checking.value) return
  previewSeq += 1
  file.value = null
  preview.value = null
  result.value = null
  runKey.value = ''
  flowError.value = ''
  flowDetails.value = []
  previewInput.value = { defaultPid: '', sourceBatch: '', environment: DEFAULT_IMPORT_ENVIRONMENT }
}

function viewBatch() {
  const id = result.value?.batchId
  if (!id) {
    toast.error('批次编号无效，请先在操作记录中查看')
    return
  }
  void router.push({ path: '/logs', query: { batch: String(id) } })
}

async function loadBatches() {
  if (batchesLoading.value) return
  const mySeq = ++batchesSeq
  batchesLoading.value = true
  batchesError.value = ''
  try {
    const page = await importApi.listBatches({ page: 1, pageSize: 5 })
    if (mySeq !== batchesSeq) return
    batches.value = page.items
  } catch (error) {
    if (mySeq !== batchesSeq) return
    batchesError.value = errorMessage(error, '加载最近批次失败')
  } finally {
    if (mySeq === batchesSeq) batchesLoading.value = false
  }
}

function openBatch(batch: ImportBatchSummary) {
  if (!batch.id) return
  void router.push({ path: '/logs', query: { batch: String(batch.id) } })
}

async function download(kind: DownloadKind) {
  if (downloading.value) return
  downloading.value = kind
  try {
    const saved = kind === 'template' ? await exportsApi.template() : await exportsApi.assigned()
    toast.success(`已开始下载 ${saved.filename}`)
  } catch (error) {
    toast.error(errorMessage(error, kind === 'template' ? '模板下载失败' : '导出失败'))
  } finally {
    downloading.value = ''
  }
}

onMounted(() => {
  void loadBatches()
})

onBeforeUnmount(() => {
  previewSeq += 1
  batchesSeq += 1
})
</script>

<template>
  <div class="records-page records-import">
    <PageHeader title="批量导入">
      <template #actions>
        <el-button
          data-testid="import-download-template"
          :loading="downloading === 'template'"
          :disabled="Boolean(downloading)"
          @click="download('template')"
        >
          <AppIcon v-if="downloading !== 'template'" name="download" size="sm" />下载模板
        </el-button>
        <el-button
          data-testid="import-export-assigned"
          :loading="downloading === 'assigned'"
          :disabled="Boolean(downloading)"
          @click="download('assigned')"
        >
          <AppIcon v-if="downloading !== 'assigned'" name="download" size="sm" />导出已分配
        </el-button>
      </template>
    </PageHeader>

    <div class="import-grid">
      <div class="import-main">
        <ContentCard>
          <!-- Result state: file, preview and form are replaced by the outcome. -->
          <section v-if="result" class="import-result" data-testid="import-result" aria-labelledby="import-result-title">
            <div class="import-result__head">
              <span class="import-result__icon" aria-hidden="true"><AppIcon name="success" size="md" /></span>
              <div class="import-result__copy">
                <h2 id="import-result-title">导入完成</h2>
                <p>
                  批次 <span class="batch-tag">{{ result.sourceBatch }}</span>
                  <span v-if="environmentEnabled" class="badge badge--info">{{ resultEnvironmentLabel }}</span>
                  <span v-if="result.runCount > 1" class="badge badge--accent">合并 {{ result.runCount }} 次</span>
                </p>
              </div>
              <span class="badge" :class="`badge--${resultTone}`">
                <span class="badge__dot" aria-hidden="true" />{{ resultStatusLabel }}
              </span>
            </div>

            <dl class="stat-grid">
              <div class="stat-tile">
                <dt>总行数</dt>
                <dd>{{ result.totalRows }}</dd>
              </div>
              <div class="stat-tile stat-tile--success">
                <dt>已导入</dt>
                <dd>{{ result.inserted }}</dd>
              </div>
              <div class="stat-tile">
                <dt>已跳过</dt>
                <dd>{{ result.skipped }}</dd>
              </div>
              <div class="stat-tile" :class="{ 'stat-tile--danger': resultErrors > 0 }">
                <dt>失败</dt>
                <dd>{{ resultErrors }}</dd>
              </div>
              <div class="stat-tile">
                <dt>耗时</dt>
                <dd>{{ durationText(result.durationMs) }}</dd>
              </div>
            </dl>

            <p v-if="result.runCount > 1" class="import-result__note">
              <AppIcon name="info" size="xs" />同一批次已累计 {{ result.runCount }} 次导入，操作记录中只保留一条批次摘要。
            </p>

            <div class="import-result__actions">
              <el-button type="primary" data-testid="import-view-batch" @click="viewBatch">
                <AppIcon name="eye" size="sm" />查看批次明细
              </el-button>
              <el-button data-testid="import-continue" @click="resetFlow">
                <AppIcon name="plus" size="sm" />继续导入
              </el-button>
            </div>
          </section>

          <template v-else>
            <FileDropzone
              accept=".xlsx"
              hint="仅支持 .xlsx 文件，最大 50 MB"
              :file="file"
              input-test-id="import-file-input"
              data-testid="import-dropzone"
              @change="onFileChange"
            />

            <div class="import-fields">
              <div class="field-stack">
                <label class="field-label" for="import-default-pid">默认 PID</label>
                <el-input
                  id="import-default-pid"
                  v-model="defaultPid"
                  data-testid="import-default-pid"
                  placeholder="文件没有 pid 列时使用"
                  aria-label="默认 PID"
                  autocomplete="off"
                  :disabled="checking || committing"
                />
                <span class="field-hint">仅当文件缺少 pid 列时生效</span>
              </div>
              <div class="field-stack">
                <div class="field-label-row">
                  <label class="field-label" for="import-source-batch">导入批次</label>
                  <span class="field-hint">同批次自动合并</span>
                </div>
                <el-input
                  id="import-source-batch"
                  v-model="sourceBatch"
                  data-testid="import-source-batch"
                  placeholder="留空自动生成，如 20260826_1243"
                  aria-label="导入批次"
                  autocomplete="off"
                  :disabled="checking || committing"
                />
              </div>
              <div v-if="environmentEnabled" class="field-stack">
                <label class="field-label" for="import-environment">导入环境</label>
                <el-select
                  id="import-environment"
                  v-model="environment"
                  data-testid="import-environment"
                  aria-label="导入环境"
                  placeholder="选择导入环境"
                  :disabled="checking || committing"
                >
                  <el-option
                    v-for="option in IMPORT_ENVIRONMENT_OPTIONS"
                    :key="option.value"
                    :label="option.label"
                    :value="option.value"
                  />
                </el-select>
                <span class="field-hint">{{ environmentHint }}</span>
              </div>
            </div>

            <div class="import-actions">
              <template v-if="!preview">
                <el-button
                  type="primary"
                  data-testid="import-check"
                  :loading="checking"
                  :disabled="!canCheck"
                  @click="checkFile"
                >
                  <AppIcon v-if="!checking" name="search" size="sm" />检查文件
                </el-button>
                <span class="toolbar-note">先检查，再确认导入</span>
              </template>
              <template v-else>
                <el-button
                  type="primary"
                  data-testid="import-confirm"
                  :loading="committing"
                  :disabled="!canCommit"
                  @click="commitImport"
                >
                  <AppIcon v-if="!committing" name="check" size="sm" />确认导入 {{ preview.validCount }} 条
                </el-button>
                <el-button data-testid="import-cancel" :disabled="committing || checking" @click="cancelPreview">取消</el-button>
                <el-button data-testid="import-reselect" :disabled="committing || checking" @click="chooseAnother">重新选择</el-button>
              </template>
            </div>

            <div v-if="flowError" class="inline-banner inline-banner--danger import-error" role="alert">
              <AppIcon name="error" size="sm" />
              <div class="inline-banner__body">
                <strong>{{ flowError }}</strong>
                <ul v-if="flowDetails.length" class="error-list">
                  <li v-for="(item, index) in flowDetails" :key="`${index}-${item}`">{{ item }}</li>
                </ul>
              </div>
            </div>

            <section v-if="preview" class="import-preview" data-testid="import-preview" aria-labelledby="import-preview-title">
              <div class="import-preview__head">
                <div>
                  <h2 id="import-preview-title">检查结果</h2>
                  <p>
                    批次 <span class="batch-tag">{{ preview.sourceBatch }}</span>
                    <span v-if="environmentEnabled" class="badge badge--info" data-testid="import-preview-environment">
                      {{ importEnvironmentOption(preview.environment).label }}
                    </span>
                  </p>
                </div>
                <span class="badge badge--info">尚未导入</span>
              </div>

              <p v-if="environmentEnabled && importEnvironmentOption(preview.environment).pidSuffix" class="import-preview__note">
                <AppIcon name="info" size="xs" />已在 PID 后追加
                {{ importEnvironmentOption(preview.environment).pidSuffix }}；重复检查与确认导入均按追加后的 PID 处理。
              </p>

              <dl class="stat-grid">
                <div class="stat-tile">
                  <dt>总行数</dt>
                  <dd>{{ preview.totalRows }}</dd>
                </div>
                <div class="stat-tile stat-tile--success">
                  <dt>可导入</dt>
                  <dd>{{ preview.validCount }}</dd>
                </div>
                <div class="stat-tile" :class="{ 'stat-tile--warning': preview.duplicateCount > 0 }">
                  <dt>重复</dt>
                  <dd>{{ preview.duplicateCount }}</dd>
                </div>
                <div v-if="previewErrors > 0" class="stat-tile stat-tile--danger">
                  <dt>错误</dt>
                  <dd>{{ previewErrors }}</dd>
                </div>
              </dl>

              <div v-if="existingBatchText" class="inline-banner inline-banner--info" role="status">
                <AppIcon name="info" size="sm" />
                <div class="inline-banner__body">{{ existingBatchText }}</div>
              </div>

              <div v-if="preview.validCount === 0" class="inline-banner inline-banner--warning" role="status">
                <AppIcon name="warning" size="sm" />
                <div class="inline-banner__body">没有可导入的新记录，请更换文件。</div>
              </div>

              <div v-if="preview.duplicates.length" class="import-preview__duplicates">
                <div class="import-preview__duplicates-head">
                  <h3>重复明细</h3>
                  <span class="toolbar-note">重复项不会覆盖已有数据</span>
                </div>
                <div class="table-shell table-scroll duplicate-table-wrap">
                  <table class="duplicate-table">
                    <caption class="sr-only">检查发现的重复项</caption>
                    <thead>
                      <tr>
                        <th scope="col">Excel 行</th>
                        <th scope="col">PID</th>
                        <th scope="col">DID</th>
                        <th scope="col">类型</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr v-for="item in preview.duplicates" :key="`${item.row}-${item.pid}-${item.did}`">
                        <td class="numeric">{{ item.row }}</td>
                        <td class="mono">{{ item.pid || '—' }}</td>
                        <td class="mono">{{ item.did || '—' }}</td>
                        <td>
                          <span class="badge" :class="`badge--${duplicateTone(item)}`">
                            <span class="badge__dot" aria-hidden="true" />{{ item.duplicateLabel }}
                          </span>
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>
              <p v-else class="import-preview__quiet">没有重复项，确认后将导入全部 {{ preview.validCount }} 条。</p>
            </section>
          </template>
        </ContentCard>
      </div>

      <aside class="import-side" aria-label="最近批次">
        <ContentCard title="最近批次">
          <template #actions>
            <el-button
              text
              size="small"
              data-testid="import-batches-refresh"
              :loading="batchesLoading"
              :disabled="batchesLoading"
              @click="loadBatches"
            >
              <AppIcon v-if="!batchesLoading" name="refresh" size="xs" />刷新
            </el-button>
          </template>

          <div data-testid="import-recent-batches">
            <StatePanel v-if="batchesLoading && !batches.length" type="loading" title="正在加载最近批次" />
            <StatePanel
              v-else-if="batchesError && !batches.length"
              type="error"
              title="加载最近批次失败"
              :description="batchesError"
              action-label="重试"
              @action="loadBatches"
            />
            <StatePanel v-else-if="!batches.length" type="empty" title="暂无导入批次" />
            <template v-else>
              <div v-if="batchesError" class="inline-banner inline-banner--warning import-batches-error" role="alert">
                <AppIcon name="warning" size="sm" />
                <div class="inline-banner__body">{{ batchesError }}</div>
                <div class="inline-banner__actions">
                  <el-button size="small" @click="loadBatches">重试</el-button>
                </div>
              </div>
              <ul class="recent-batches">
                <li v-for="batch in batches" :key="batch.id">
                  <button
                    type="button"
                    class="recent-batch"
                    :data-testid="`import-batch-${batch.id}`"
                    @click="openBatch(batch)"
                  >
                    <span class="recent-batch__head">
                      <span class="recent-batch__name">{{ batch.sourceBatch }}</span>
                      <RecordCell :field="batchStatusField" :row="{ status: batch.legacy ? 'legacy' : batch.status }" />
                    </span>
                    <span class="recent-batch__meta">
                      <span class="batch-stat batch-stat--success">新增 <strong>{{ batch.insertedCount }}</strong></span>
                      <span class="batch-stat">跳过 <strong>{{ batch.skippedCount }}</strong></span>
                      <span class="batch-stat" :class="{ 'batch-stat--danger': batch.errorCount > 0 }">
                        失败 <strong>{{ batch.errorCount }}</strong>
                      </span>
                      <span class="recent-batch__time">
                        <AppIcon name="clock" size="xs" />{{ formatDateTime(batch.lastImportedAt ?? batch.createdAt) }}
                      </span>
                      <AppIcon name="chevronRight" size="xs" />
                    </span>
                  </button>
                </li>
              </ul>
            </template>
          </div>
        </ContentCard>
      </aside>
    </div>
  </div>
</template>
