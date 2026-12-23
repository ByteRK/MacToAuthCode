<script setup lang="ts">
import { computed } from 'vue'
import AppIcon from './AppIcon.vue'
import type { AppIconName } from './icons'

const props = withDefaults(
  defineProps<{
    modelValue: boolean
    title: string
    description?: string
    width?: string
    icon?: AppIconName
    tone?: 'accent' | 'warning' | 'danger'
    loading?: boolean
    closeOnClickModal?: boolean
  }>(),
  { width: '560px', tone: 'accent', loading: false, closeOnClickModal: false },
)

const emit = defineEmits<{ 'update:modelValue': [value: boolean]; close: [] }>()

const iconName = computed<AppIconName>(() => props.icon ?? (props.tone === 'danger' ? 'warning' : props.tone === 'warning' ? 'warning' : 'edit'))

function close() {
  if (props.loading) return
  emit('update:modelValue', false)
  emit('close')
}

function update(value: boolean) {
  emit('update:modelValue', value)
}
</script>

<template>
  <el-dialog
    :model-value="modelValue"
    :title="title"
    :width="width"
    :show-close="false"
    :close-on-click-modal="closeOnClickModal && !loading"
    :close-on-press-escape="!loading"
    append-to-body
    align-center
    class="app-dialog"
    @update:model-value="update"
  >
    <template #header>
      <div class="app-dialog__header">
        <div class="app-dialog__heading">
          <span class="app-dialog__icon" :class="`app-dialog__icon--${tone}`">
            <AppIcon :name="iconName" size="md" />
          </span>
          <div class="app-dialog__titles">
            <h2>{{ title }}</h2>
            <p v-if="description">{{ description }}</p>
          </div>
        </div>
        <button type="button" class="icon-button app-dialog__close" aria-label="关闭对话框" :disabled="loading" @click="close">
          <AppIcon name="close" size="sm" />
        </button>
      </div>
    </template>
    <slot />
    <template v-if="$slots.footer" #footer>
      <div class="dialog-footer">
        <slot name="footer" />
      </div>
    </template>
  </el-dialog>
</template>
