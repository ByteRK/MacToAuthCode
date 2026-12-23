<script setup lang="ts">
import AppDialog from './AppDialog.vue'
import type { AppIconName } from './icons'

withDefaults(
  defineProps<{
    modelValue: boolean
    title: string
    description?: string
    confirmText?: string
    cancelText?: string
    tone?: 'accent' | 'warning' | 'danger'
    icon?: AppIconName
    loading?: boolean
    confirmDisabled?: boolean
    width?: string
  }>(),
  { confirmText: '确认', cancelText: '取消', tone: 'warning', loading: false, confirmDisabled: false, width: '450px' },
)

const emit = defineEmits<{ 'update:modelValue': [value: boolean]; confirm: []; cancel: [] }>()

function cancel() {
  emit('update:modelValue', false)
  emit('cancel')
}
</script>

<template>
  <AppDialog
    :model-value="modelValue"
    :title="title"
    :description="description"
    :width="width"
    :tone="tone"
    :icon="icon ?? 'warning'"
    :loading="loading"
    @update:model-value="emit('update:modelValue', $event)"
    @close="emit('cancel')"
  >
    <div class="confirm-copy">
      <slot />
    </div>
    <template #footer>
      <el-button :disabled="loading" @click="cancel">{{ cancelText }}</el-button>
      <el-button
        :type="tone === 'danger' ? 'danger' : 'primary'"
        :loading="loading"
        :disabled="confirmDisabled || loading"
        @click="emit('confirm')"
      >
        {{ confirmText }}
      </el-button>
    </template>
  </AppDialog>
</template>
