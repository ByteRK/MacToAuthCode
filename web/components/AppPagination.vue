<script setup lang="ts">
import { nextTick, onMounted, ref, watch } from 'vue'

const props = withDefaults(
  defineProps<{
    page: number
    pageSize: number
    total: number
    pageSizes?: number[]
    disabled?: boolean
  }>(),
  { pageSizes: () => [20, 50, 100], disabled: false },
)

const emit = defineEmits<{
  'update:page': [value: number]
  'update:pageSize': [value: number]
  change: [payload: { page: number; pageSize: number }]
}>()

const root = ref<HTMLElement | null>(null)

// Element Plus generates its page-size select internally without an accessible name. Add one
// after each paint so keyboard/screen-reader users can identify what the combo box controls.
function labelPageSizeSelect() {
  const input = root.value?.querySelector<HTMLInputElement>('.el-pagination__sizes .el-select__input')
  if (input && !input.getAttribute('aria-label')) input.setAttribute('aria-label', '每页条数')
}

onMounted(async () => {
  await nextTick()
  labelPageSizeSelect()
})

watch(
  () => [props.page, props.pageSize, props.total],
  async () => {
    await nextTick()
    labelPageSizeSelect()
  },
  { flush: 'post' },
)

function onCurrent(page: number) {
  emit('update:page', page)
  emit('change', { page, pageSize: props.pageSize })
}

function onSize(pageSize: number) {
  emit('update:pageSize', pageSize)
  emit('update:page', 1)
  emit('change', { page: 1, pageSize })
}
</script>

<template>
  <div ref="root" class="pagination-bar">
    <span class="pagination-meta">共 {{ total }} 条</span>
    <el-pagination
      :current-page="page"
      :page-size="pageSize"
      :page-sizes="pageSizes"
      :total="total"
      :disabled="disabled"
      layout="sizes, prev, pager, next"
      @current-change="onCurrent"
      @size-change="onSize"
    />
  </div>
</template>
