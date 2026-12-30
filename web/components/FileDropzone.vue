<script setup lang="ts">
import { computed, ref, useId } from 'vue'
import AppIcon from './AppIcon.vue'
import type { AppIconName } from './icons'

const props = withDefaults(
  defineProps<{
    accept: string
    hint?: string
    file?: File | null
    /** Optional test hook for the native file input; the root accepts fallthrough attrs. */
    inputTestId?: string
    /** Empty-state title; defaults keep the bulk-import Excel copy unchanged. */
    title?: string
    icon?: AppIconName
  }>(),
  { hint: '', file: null, inputTestId: 'dropzone-input', title: '选择 Excel 文件', icon: 'excel' },
)

const emit = defineEmits<{ change: [file: File | null] }>()

const inputId = `dropzone-${useId()}`
const inputRef = ref<HTMLInputElement | null>(null)
const dragActive = ref(false)
let dragDepth = 0

const fileSize = computed(() => {
  const bytes = props.file?.size ?? 0
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
})

const fileMeta = computed(() => (props.hint ? `${fileSize.value} · ${props.hint}` : fileSize.value))

function openPicker() {
  inputRef.value?.click()
}

function onInputChange(event: Event) {
  const input = event.target as HTMLInputElement
  const next = input.files?.[0] ?? null
  if (next) emit('change', next)
  // Reset the native value so choosing the same file again still emits a change.
  input.value = ''
}

function onKeydown(event: KeyboardEvent) {
  if (event.key !== 'Enter' && event.key !== ' ') return
  event.preventDefault()
  openPicker()
}

function hasFiles(event: DragEvent) {
  return Array.from(event.dataTransfer?.types ?? []).includes('Files')
}

function onDragEnter(event: DragEvent) {
  if (!hasFiles(event)) return
  event.preventDefault()
  dragDepth += 1
  dragActive.value = true
}

function onDragOver(event: DragEvent) {
  if (!hasFiles(event)) return
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
}

function onDragLeave(event: DragEvent) {
  if (!hasFiles(event)) return
  dragDepth = Math.max(0, dragDepth - 1)
  if (!dragDepth) dragActive.value = false
}

function onDrop(event: DragEvent) {
  if (!hasFiles(event)) return
  event.preventDefault()
  dragDepth = 0
  dragActive.value = false
  const next = event.dataTransfer?.files?.[0] ?? null
  if (next) emit('change', next)
}

function removeFile() {
  if (inputRef.value) inputRef.value.value = ''
  emit('change', null)
}
</script>

<template>
  <div
    class="dropzone"
    :class="{ 'is-dragging': dragActive, 'has-file': Boolean(file) }"
    @dragenter="onDragEnter"
    @dragover="onDragOver"
    @dragleave="onDragLeave"
    @drop="onDrop"
  >
    <input
      :id="inputId"
      ref="inputRef"
      class="sr-only"
      type="file"
      :data-testid="inputTestId"
      :accept="accept"
      :aria-label="file ? '更换已选文件' : '选择文件'"
      @change="onInputChange"
      @keydown="onKeydown"
    />

    <label v-if="!file" :for="inputId" class="dropzone__empty" @click.prevent="openPicker">
      <span class="dropzone__icon" aria-hidden="true"><AppIcon :name="icon" size="lg" /></span>
      <span class="dropzone__copy">
        <strong>{{ title }}</strong>
        <span>点击选择，或将文件拖到此处</span>
      </span>
      <span v-if="hint" class="dropzone__hint">{{ hint }}</span>
    </label>

    <div v-else class="dropzone__file">
      <span class="dropzone__icon dropzone__icon--file" aria-hidden="true"><AppIcon :name="icon" size="lg" /></span>
      <div class="dropzone__file-copy">
        <strong class="dropzone__file-name" :title="file.name">{{ file.name }}</strong>
        <span class="dropzone__file-meta">{{ fileMeta }}</span>
      </div>
      <div class="dropzone__file-actions">
        <el-button size="small" @click="openPicker">更换</el-button>
        <el-button size="small" text @click="removeFile"><AppIcon name="close" size="xs" />移除</el-button>
      </div>
    </div>
  </div>
</template>
