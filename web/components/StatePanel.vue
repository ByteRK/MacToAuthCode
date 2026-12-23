<script setup lang="ts">
import { computed } from 'vue'
import AppIcon from './AppIcon.vue'
import type { AppIconName } from './icons'

const props = withDefaults(
  defineProps<{
    type?: 'empty' | 'error' | 'loading' | 'info' | 'warning'
    title: string
    description?: string
    actionLabel?: string
    secondaryActionLabel?: string
    icon?: AppIconName
  }>(),
  { type: 'empty' },
)

const emit = defineEmits<{ action: []; secondary: [] }>()
const defaultIcon = computed<AppIconName>(() => {
  if (props.icon) return props.icon
  if (props.type === 'error') return 'error'
  if (props.type === 'loading') return 'spinner'
  if (props.type === 'warning') return 'warning'
  if (props.type === 'info') return 'info'
  return 'inbox'
})
</script>

<template>
  <div
    class="state-panel"
    :class="`state-panel--${type}`"
    :role="type === 'error' ? 'alert' : 'status'"
    :aria-busy="type === 'loading' ? 'true' : undefined"
  >
    <div class="state-panel__icon">
      <AppIcon :name="defaultIcon" :spin="type === 'loading'" size="lg" />
    </div>
    <div class="state-panel__copy">
      <strong>{{ title }}</strong>
      <p v-if="description">{{ description }}</p>
    </div>
    <div v-if="type === 'loading'" class="state-panel__skeleton" aria-hidden="true">
      <span class="skeleton-bar" /><span class="skeleton-bar" /><span class="skeleton-bar" />
    </div>
    <div v-if="actionLabel || secondaryActionLabel || $slots.actions" class="state-panel__actions">
      <slot name="actions">
        <el-button v-if="secondaryActionLabel" @click="emit('secondary')">{{ secondaryActionLabel }}</el-button>
        <el-button v-if="actionLabel" type="primary" @click="emit('action')">{{ actionLabel }}</el-button>
      </slot>
    </div>
  </div>
</template>
