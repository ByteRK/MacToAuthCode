<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import AppIcon from './AppIcon.vue'
import { AUDIT_ACTIONS, type FilterDef, type FilterOptionsSource, type SelectOption } from '../../shared/record-config'

const props = withDefaults(
  defineProps<{
    filters: FilterDef[]
    model: Record<string, any>
    options?: Partial<Record<FilterOptionsSource, SelectOption[]>>
    disabled?: boolean
    showReset?: boolean
    resetDisabled?: boolean
  }>(),
  { disabled: false, showReset: true, resetDisabled: false },
)

const emit = defineEmits<{
  change: [key: string, value: unknown]
  submit: []
  reset: []
}>()

const actionOptions = computed<SelectOption[]>(() =>
  AUDIT_ACTIONS.filter((item) => item.filterable !== false).map((item) => ({ label: item.label, value: item.key })),
)
const searchFilter = computed(() => props.filters.find((filter) => filter.kind === 'search'))
const selectFilters = computed(() => props.filters.filter((filter) => filter.kind !== 'search'))
const searchInputRef = ref<{ focus: () => void } | null>(null)

function editableTarget(target: EventTarget | null) {
  const element = target as HTMLElement | null
  if (!element) return false
  const tag = element.tagName?.toLowerCase()
  return tag === 'input' || tag === 'textarea' || tag === 'select' || element.isContentEditable
}

/** Closed Element Plus drawers stay in the DOM; only an actually visible overlay should block shortcuts. */
function hasVisibleOverlay() {
  if (document.querySelector('.app-shell.nav-open')) return true
  const candidates = document.querySelectorAll<HTMLElement>('.el-overlay, .el-drawer, .app-dialog')
  return Array.from(candidates).some((element) => {
    const style = getComputedStyle(element)
    const rect = element.getBoundingClientRect()
    return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0
  })
}

function onGlobalKeydown(event: KeyboardEvent) {
  if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return
  if (editableTarget(event.target) || !searchFilter.value) return
  if (hasVisibleOverlay()) return
  event.preventDefault()
  searchInputRef.value?.focus()
}

onMounted(() => window.addEventListener('keydown', onGlobalKeydown))
onBeforeUnmount(() => window.removeEventListener('keydown', onGlobalKeydown))

function optionsFor(filter: FilterDef): SelectOption[] {
  if (filter.options?.length) return filter.options
  if (filter.optionsSource === 'actions') return actionOptions.value
  if (filter.optionsSource) return props.options?.[filter.optionsSource] ?? []
  return []
}

function filterClass(filter: FilterDef) {
  if (filter.kind === 'search') return 'filter-search'
  if (filter.kind === 'multi-select' || (filter.width ?? 0) >= 230) return 'filter-select filter-select--action'
  if ((filter.width ?? 0) >= 190 || filter.optionsSource === 'pids' || filter.optionsSource === 'batches' || filter.optionsSource === 'archives') {
    return 'filter-select filter-select--wide'
  }
  return 'filter-select'
}

function setInput(filter: FilterDef, value: unknown) {
  props.model[filter.key] = value
}

function onClear(filter: FilterDef) {
  props.model[filter.key] = ''
  emit('change', filter.key, '')
  emit('submit')
}

function setSelect(filter: FilterDef, value: unknown) {
  const normalized = filter.kind === 'multi-select' ? (Array.isArray(value) ? value : []) : (value ?? '')
  props.model[filter.key] = normalized
  emit('change', filter.key, normalized)
}

function reset() {
  emit('reset')
}
</script>

<template>
  <div class="toolbar record-filters" role="search">
    <el-input
      v-if="searchFilter"
      ref="searchInputRef"
      :model-value="model[searchFilter.key] ?? ''"
      :class="filterClass(searchFilter)"
      :placeholder="searchFilter.placeholder ?? searchFilter.label"
      :aria-label="searchFilter.label"
      :disabled="disabled"
      clearable
      @update:model-value="setInput(searchFilter, $event)"
      @keyup.enter="emit('submit')"
      @clear="onClear(searchFilter)"
    >
      <template #prefix><AppIcon name="search" size="sm" /></template>
    </el-input>
    <template v-for="filter in selectFilters" :key="filter.key">
      <el-select
        :model-value="model[filter.key] ?? (filter.kind === 'multi-select' ? [] : '')"
        :class="filterClass(filter)"
        :placeholder="filter.placeholder ?? filter.label"
        :aria-label="filter.label"
        :disabled="disabled"
        :multiple="filter.kind === 'multi-select'"
        :collapse-tags="filter.kind === 'multi-select'"
        collapse-tags-tooltip
        :max-collapse-tags="2"
        clearable
        @update:model-value="setSelect(filter, $event)"
      >
        <el-option
          v-for="option in optionsFor(filter)"
          :key="option.value"
          :label="option.label"
          :value="option.value"
        />
      </el-select>
    </template>
    <slot name="actions" />
    <el-button v-if="showReset" text :disabled="resetDisabled || disabled" @click="reset">
      <AppIcon name="reset" size="sm" />重置
    </el-button>
  </div>
</template>
