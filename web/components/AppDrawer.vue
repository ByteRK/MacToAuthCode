<script setup lang="ts">
import AppIcon from './AppIcon.vue'
import type { AppIconName } from './icons'

const props = withDefaults(
  defineProps<{
    modelValue: boolean
    title: string
    eyebrow?: string
    description?: string
    icon?: AppIconName
    size?: string
    loading?: boolean
    closeOnClickModal?: boolean
  }>(),
  { size: 'min(680px, 100vw)', loading: false, closeOnClickModal: true },
)

const emit = defineEmits<{ 'update:modelValue': [value: boolean]; close: [] }>()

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
  <el-drawer
    :model-value="modelValue"
    :title="title"
    :size="size"
    :with-header="false"
    :close-on-click-modal="closeOnClickModal && !loading"
    :close-on-press-escape="!loading"
    append-to-body
    class="app-drawer"
    @update:model-value="update"
  >
    <div class="drawer-panel">
      <header class="drawer-head">
        <div class="drawer-head__copy">
          <div v-if="eyebrow" class="drawer-head__eyebrow">
            <AppIcon v-if="icon" :name="icon" size="xs" />
            {{ eyebrow }}
          </div>
          <h2>{{ title }}</h2>
          <p v-if="description">{{ description }}</p>
        </div>
        <button type="button" class="icon-button app-dialog__close" aria-label="关闭详情" :disabled="loading" @click="close">
          <AppIcon name="close" size="sm" />
        </button>
      </header>
      <div class="drawer-body">
        <slot />
      </div>
      <footer v-if="$slots.footer" class="drawer-foot">
        <slot name="footer" />
      </footer>
    </div>
  </el-drawer>
</template>
