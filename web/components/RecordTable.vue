<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import type { TableInstance } from 'element-plus'
import type { FieldDef } from '../../shared/record-config'
import AppIcon from './AppIcon.vue'
import RecordCell from './RecordCell.vue'
import StatePanel from './StatePanel.vue'
import { useMediaQuery } from '../composables/useMediaQuery'

const props = withDefaults(
  defineProps<{
    columns: FieldDef[]
    rows: Record<string, any>[]
    loading?: boolean
    rowKey?: string
    page?: number
    pageSize?: number
    showIndex?: boolean
    indexWidth?: number
    selectable?: boolean
    actionsWidth?: string | number
    emptyTitle?: string
    emptyDescription?: string
    emptyActionLabel?: string
    tableLabel?: string
    mobileCards?: boolean
    initialSort?: { field: string; order: 'asc' | 'desc' }
    hideActions?: boolean
  }>(),
  {
    loading: false,
    rowKey: 'id',
    page: 1,
    pageSize: 20,
    showIndex: true,
    indexWidth: 56,
    selectable: false,
    actionsWidth: 132,
    emptyTitle: '暂无数据',
    emptyDescription: '',
    emptyActionLabel: '',
    tableLabel: '数据表格',
    mobileCards: true,
    hideActions: false,
  },
)

const emit = defineEmits<{
  selectionChange: [rows: Record<string, any>[]]
  sortChange: [payload: { field: string; order: 'asc' | 'desc' | null }]
  emptyAction: []
}>()

const tableRef = ref<TableInstance>()
const isMobile = useMediaQuery('(max-width: 768px)')
const selectedRows = ref<Record<string, any>[]>([])
const selectedKeys = ref<Array<string | number>>([])
const showCards = computed(() => props.mobileCards && isMobile.value)

function keyOf(row: Record<string, any>): string | number {
  return row?.[props.rowKey] ?? row?.id ?? row?.key ?? ''
}

function indexOf(row: Record<string, any>, index: number) {
  if (!props.showIndex) return index + 1
  if (props.page > 1 || props.pageSize > 0) return (props.page - 1) * props.pageSize + index + 1
  return index + 1
}

const mobileColumns = computed(() => props.columns.filter((field) => !field.hideOnMobile))
const leadColumn = computed(() => mobileColumns.value[0])
const trailingColumns = computed(() => mobileColumns.value.slice(1))
const defaultSort = computed(() =>
  props.initialSort
    ? { prop: props.initialSort.field, order: props.initialSort.order === 'asc' ? 'ascending' : 'descending' }
    : undefined,
)

function emitSelection(rows: Record<string, any>[]) {
  selectedRows.value = rows
  selectedKeys.value = rows.map(keyOf)
  emit('selectionChange', rows)
}

function onSelectionChange(rows: Record<string, any>[]) {
  emitSelection(rows)
}

function onSortChange(payload: { prop: string | null; order: 'ascending' | 'descending' | null }) {
  if (!payload.prop || !payload.order) {
    emit('sortChange', { field: '', order: null })
    return
  }
  emit('sortChange', { field: payload.prop, order: payload.order === 'ascending' ? 'asc' : 'desc' })
}

function isSelected(row: Record<string, any>) {
  return selectedKeys.value.includes(keyOf(row))
}

const allSelected = computed(() => props.rows.length > 0 && props.rows.every(isSelected))
const partiallySelected = computed(() => selectedRows.value.length > 0 && !allSelected.value)

function refreshSelectedFromKeys() {
  emitSelection(props.rows.filter((row) => selectedKeys.value.includes(keyOf(row))))
}

function toggleMobile(row: Record<string, any>, checked: boolean) {
  const key = keyOf(row)
  selectedKeys.value = checked ? Array.from(new Set([...selectedKeys.value, key])) : selectedKeys.value.filter((item) => item !== key)
  refreshSelectedFromKeys()
}

function toggleAllMobile(checked: boolean) {
  selectedKeys.value = checked ? props.rows.map(keyOf) : []
  refreshSelectedFromKeys()
}

function clearSelection() {
  tableRef.value?.clearSelection()
  selectedKeys.value = []
  emitSelection([])
}

function getSelectedRows() {
  return selectedRows.value
}

watch(
  () => props.rows,
  async () => {
    if (showCards.value) {
      const present = new Set(props.rows.map(keyOf))
      selectedKeys.value = selectedKeys.value.filter((key) => present.has(key))
      selectedRows.value = props.rows.filter((row) => selectedKeys.value.includes(keyOf(row)))
      emit('selectionChange', selectedRows.value)
    } else {
      await nextTick()
      // Element clears selection when data is replaced; keep our mirror in sync.
      const selection = tableRef.value?.getSelectionRows?.() ?? []
      emitSelection(selection)
    }
  },
)

watch(showCards, async () => {
  await nextTick()
  if (showCards.value) {
    selectedKeys.value = selectedRows.value.map(keyOf)
  } else {
    selectedRows.value = []
    selectedKeys.value = []
    emit('selectionChange', [])
  }
})

defineExpose({ clearSelection, getSelectedRows })
</script>

<template>
  <div class="record-table" :aria-busy="loading ? 'true' : undefined">
    <div v-if="loading && rows.length" class="table-refreshing" role="status">
      <AppIcon name="spinner" spin size="xs" />
      <span>同步中</span>
    </div>

    <!-- Initial load: a quiet placeholder instead of an empty table flash. -->
    <div v-if="loading && !rows.length" class="record-skeleton" aria-hidden="true">
      <div class="record-skeleton__row">
        <span class="skeleton-bar" /><span class="skeleton-bar" /><span class="skeleton-bar" /><span class="skeleton-bar" /><span class="skeleton-bar" />
      </div>
      <div v-for="row in 6" :key="row" class="record-skeleton__row">
        <span class="skeleton-bar" /><span class="skeleton-bar" /><span class="skeleton-bar" /><span class="skeleton-bar" /><span class="skeleton-bar" />
      </div>
    </div>

    <!-- Touch layouts: the same configured columns become cards. -->
    <template v-else-if="showCards">
      <div v-if="selectable && rows.length" class="mobile-select-bar">
        <el-checkbox :model-value="allSelected" :indeterminate="partiallySelected" @change="toggleAllMobile(Boolean($event))">
          全选本页
        </el-checkbox>
        <span v-if="selectedRows.length">已选 {{ selectedRows.length }} 项</span>
      </div>
      <div v-if="rows.length" class="record-cards" role="list">
        <article v-for="(row, index) in rows" :key="keyOf(row)" class="record-card" role="listitem">
          <div class="record-card__top">
            <div class="record-card__primary">
              <span v-if="showIndex" class="record-card__index">{{ indexOf(row, index) }}</span>
              <RecordCell v-if="leadColumn" :field="leadColumn" :row="row" />
            </div>
            <el-checkbox
              v-if="selectable"
              :model-value="isSelected(row)"
              :aria-label="`选择第 ${indexOf(row, index)} 条记录`"
              @change="toggleMobile(row, Boolean($event))"
            />
          </div>
          <div v-if="trailingColumns.length" class="record-card__grid">
            <div
              v-for="field in trailingColumns"
              :key="field.key"
              class="record-card__field"
              :class="{ 'is-wide': field.renderer === 'operationSummary' || field.renderer === 'json' }"
            >
              <span class="record-card__label">{{ field.label }}</span>
              <div class="record-card__value"><RecordCell :field="field" :row="row" /></div>
            </div>
          </div>
          <div v-if="$slots.actions && !hideActions" class="record-card__footer">
            <slot name="actions" :row="row" />
          </div>
        </article>
      </div>
      <StatePanel
        v-else
        type="empty"
        :title="emptyTitle"
        :description="emptyDescription"
        :action-label="emptyActionLabel"
        @action="emit('emptyAction')"
      />
    </template>

    <!-- Desktop / tablet table -->
    <div v-else class="table-shell table-scroll">
      <el-table
        ref="tableRef"
        :data="rows"
        :row-key="rowKey"
        :default-sort="defaultSort"
        :aria-label="tableLabel"
        @selection-change="onSelectionChange"
        @sort-change="onSortChange"
      >
        <el-table-column v-if="showIndex" label="序号" :width="indexWidth" align="center">
          <template #default="{ $index }">
            <span class="numeric row-index">{{ indexOf(rows[$index]!, $index) }}</span>
          </template>
        </el-table-column>
        <el-table-column v-if="selectable" type="selection" width="40" :selectable="() => true" />
        <el-table-column
          v-for="field in columns"
          :key="field.key"
          :prop="field.key"
          :label="field.label"
          :width="field.width"
          :min-width="field.minWidth"
          :align="field.align ?? 'left'"
          :sortable="field.sortable ? 'custom' : false"
        >
          <template #default="{ row }">
            <RecordCell :field="field" :row="row" />
          </template>
        </el-table-column>
        <el-table-column
          v-if="$slots.actions && !hideActions"
          label="操作"
          :width="actionsWidth"
          align="right"
          fixed="right"
        >
          <template #default="{ row }">
            <div class="record-actions">
              <slot name="actions" :row="row" />
            </div>
          </template>
        </el-table-column>
        <template #empty>
          <StatePanel
            type="empty"
            :title="emptyTitle"
            :description="emptyDescription"
            :action-label="emptyActionLabel"
            @action="emit('emptyAction')"
          />
        </template>
      </el-table>
    </div>
  </div>
</template>
