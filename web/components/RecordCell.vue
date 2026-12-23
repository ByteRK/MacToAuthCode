<script setup lang="ts">
import { computed } from 'vue'
import AppIcon from './AppIcon.vue'
import {
  AUDIT_ACTION_MAP,
  IMPORT_BATCH_OUTCOME_LABELS,
  IMPORT_BATCH_STATUS_LABELS,
  type FieldDef,
} from '../../shared/record-config'
import { formatDateTime } from '../utils/time'

const props = withDefaults(
  defineProps<{
    field: FieldDef
    row: Record<string, any>
    context?: 'table' | 'detail'
  }>(),
  { context: 'table' },
)

function readPath(source: Record<string, any>, path: string): any {
  return path.split('.').reduce((value, key) => (value == null ? undefined : value[key]), source)
}

const value = computed(() => readPath(props.row, props.field.path ?? props.field.key))
const renderer = computed(() => props.field.renderer ?? 'text')

const displayText = computed(() => {
  const current = value.value
  if (current === null || current === undefined || current === '') return '—'
  return String(current)
})

const licensePreview = computed(() => {
  const characters = Array.from(String(value.value ?? ''))
  return characters.length > 22 ? `${characters.slice(0, 22).join('')}…` : characters.join('')
})

const statusMeta = computed(() => {
  const current = String(value.value ?? '')
  if (current === 'assigned') return { label: '已分配', tone: 'success' }
  if (current === 'available') return { label: '可分配', tone: 'info' }
  return { label: current || '—', tone: 'neutral' }
})

const actionMeta = computed(() => {
  const key = String(value.value ?? '')
  return AUDIT_ACTION_MAP[key] ?? { key, label: key || '—', tone: 'neutral' as const }
})

const batchStatusMeta = computed(() => {
  const current = String(value.value ?? '')
  const tone = current === 'completed' ? 'success' : current === 'partial' ? 'warning' : current === 'failed' ? 'danger' : 'neutral'
  return { label: IMPORT_BATCH_STATUS_LABELS[current] ?? current ?? '—', tone }
})

const outcomeMeta = computed(() => {
  const current = String(value.value ?? '')
  const tone = current === 'inserted' ? 'success' : current === 'skipped' ? 'warning' : current === 'error' ? 'danger' : 'neutral'
  return { label: IMPORT_BATCH_OUTCOME_LABELS[current] ?? current ?? '—', tone }
})

const prettyJson = computed(() => {
  const current = value.value
  if (current === null || current === undefined || current === '') return '—'
  if (typeof current === 'string') {
    try {
      return JSON.stringify(JSON.parse(current), null, 2)
    } catch {
      return current
    }
  }
  try {
    return JSON.stringify(current, null, 2)
  } catch {
    return String(current)
  }
})

const durationText = computed(() => {
  const milliseconds = Number(value.value ?? 0)
  if (!Number.isFinite(milliseconds)) return '—'
  if (milliseconds < 1000) return `${Math.max(0, Math.round(milliseconds))} ms`
  return `${(milliseconds / 1000).toFixed(1)} s`
})

const batch = computed(() => props.row.batch as Record<string, any> | null | undefined)
const summaryBatch = computed(() => {
  if (!batch.value) return null
  const current = batch.value
  const status = current.legacy ? 'legacy' : current.status
  return {
    sourceBatch: current.sourceBatch ?? current.archiveDate ?? '历史批次',
    status,
    insertedCount: Number(current.insertedCount ?? 0),
    skippedCount: Number(current.skippedCount ?? 0),
    errorCount: Number(current.errorCount ?? 0),
    runCount: Number(current.runCount ?? 1),
    durationMs: Number(current.durationMs ?? 0),
    legacy: Boolean(current.legacy),
  }
})

const summaryDuration = computed(() => {
  const ms = summaryBatch.value?.durationMs ?? 0
  if (!summaryBatch.value || ms <= 0) return ''
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`
})
</script>

<template>
  <!-- Plain text -->
  <span v-if="renderer === 'text'" class="cell-message" :class="{ 'cell-muted': displayText === '—' }">{{ displayText }}</span>

  <!-- Monospace data -->
  <span v-else-if="renderer === 'mono'" class="cell-mono mono" :class="{ 'cell-muted': displayText === '—' }">{{ displayText }}</span>

  <!-- PID + optional product remark -->
  <div v-else-if="renderer === 'pid'" class="cell-pid">
    <strong :class="{ 'cell-muted': displayText === '—' }">{{ displayText }}</strong>
    <span v-if="row.pidRemark">{{ row.pidRemark }}</span>
  </div>

  <!-- Availability status -->
  <span v-else-if="renderer === 'status'" class="badge" :class="`badge--${statusMeta.tone}`">
    <span class="badge__dot" aria-hidden="true" />{{ statusMeta.label }}
  </span>

  <!-- Long license value: preview in table, full value in detail or on hover -->
  <span
    v-else-if="renderer === 'license'"
    class="cell-license mono"
    :class="{ 'cell-muted': displayText === '—' }"
    :title="context === 'table' && displayText.length > 22 ? displayText : undefined"
  >{{ context === 'detail' ? displayText : licensePreview }}</span>

  <!-- MAC -->
  <span v-else-if="renderer === 'mac'" class="cell-mono mono" :class="{ 'cell-muted': displayText === '—' }">{{ displayText }}</span>

  <!-- Source batch -->
  <template v-else-if="renderer === 'batch'">
    <span v-if="displayText !== '—'" class="batch-tag" :title="displayText">{{ displayText }}</span>
    <span v-else class="cell-muted">—</span>
  </template>

  <!-- UTC stored timestamp rendered through the single display-timezone boundary -->
  <span v-else-if="renderer === 'datetime'" class="numeric cell-time" :class="{ 'cell-muted': displayText === '—' }">
    {{ displayText === '—' ? '—' : formatDateTime(value) }}
  </span>

  <!-- Counts -->
  <span v-else-if="renderer === 'number'" class="numeric" :class="{ 'cell-muted': displayText === '—' }">{{ displayText }}</span>

  <!-- JSON blocks (payload / audit snapshot) -->
  <template v-else-if="renderer === 'json'">
    <pre v-if="context === 'detail'" class="json-block">{{ prettyJson }}</pre>
    <span v-else class="cell-mono mono cell-json-preview" :title="prettyJson">{{ prettyJson === '—' ? '—' : prettyJson.replace(/\s+/g, ' ') }}</span>
  </template>

  <!-- Audit action label -->
  <span v-else-if="renderer === 'action'" class="badge" :class="`badge--${actionMeta.tone}`">{{ actionMeta.label }}</span>

  <!-- Import batch summary or regular audit message -->
  <template v-else-if="renderer === 'operationSummary'">
    <div v-if="summaryBatch" class="batch-summary">
      <div class="batch-summary__head">
        <span class="batch-summary__name">{{ summaryBatch.sourceBatch }}</span>
        <span v-if="summaryBatch.legacy" class="badge badge--outline">历史</span>
        <span v-if="summaryBatch.runCount > 1 && !summaryBatch.legacy" class="badge badge--accent">合并 {{ summaryBatch.runCount }} 次</span>
      </div>
      <div class="batch-summary__stats">
        <span class="batch-stat batch-stat--success">新增 <strong>{{ summaryBatch.insertedCount }}</strong></span>
        <span class="batch-stat">跳过 <strong>{{ summaryBatch.skippedCount }}</strong></span>
        <span v-if="summaryBatch.errorCount" class="batch-stat batch-stat--danger">失败 <strong>{{ summaryBatch.errorCount }}</strong></span>
        <span v-if="summaryDuration" class="batch-stat">{{ summaryDuration }}</span>
      </div>
    </div>
    <span v-else class="cell-message" :title="displayText">{{ displayText }}</span>
  </template>

  <span v-else-if="renderer === 'batchStatus'" class="badge" :class="`badge--${batchStatusMeta.tone}`">
    <span class="badge__dot" aria-hidden="true" />{{ batchStatusMeta.label }}
  </span>

  <span v-else-if="renderer === 'batchOutcome'" class="badge" :class="`badge--${outcomeMeta.tone}`">
    <span class="badge__dot" aria-hidden="true" />{{ outcomeMeta.label }}
  </span>

  <span v-else-if="renderer === 'duration'" class="numeric cell-time">{{ durationText }}</span>

  <span v-else-if="renderer === 'boolean'" class="badge" :class="value ? 'badge--warning' : 'badge--neutral'">{{ value ? '是' : '否' }}</span>

  <span v-else class="cell-message">{{ displayText }}</span>
</template>
