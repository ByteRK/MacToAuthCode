<script setup lang="ts">
import { computed } from 'vue'
import AppIcon from './AppIcon.vue'
import type { AppIconName } from './icons'
import { useToast, type ToastKind } from '../composables/useToast'

const { items, dismiss } = useToast()
const icons: Record<ToastKind, AppIconName> = { success: 'success', error: 'error', warning: 'warning', info: 'info' }

async function runAction(item: { id: number; onAction?: () => void | Promise<void> }) {
  try {
    await item.onAction?.()
  } finally {
    dismiss(item.id)
  }
}

const liveMode = computed(() => (items.some((item) => item.kind === 'error' || item.kind === 'warning') ? 'assertive' : 'polite'))
</script>

<template>
  <div class="toast-viewport" :aria-live="liveMode" aria-atomic="false">
    <TransitionGroup name="toast">
      <div
        v-for="item in items"
        :key="item.id"
        class="toast-item"
        :class="`toast-item--${item.kind}`"
        :role="item.kind === 'error' || item.kind === 'warning' ? 'alert' : 'status'"
      >
        <span class="toast-item__icon"><AppIcon :name="icons[item.kind]" size="sm" /></span>
        <span class="toast-item__body">{{ item.message }}</span>
        <button v-if="item.actionLabel" type="button" class="toast-item__action" @click="runAction(item)">
          {{ item.actionLabel }}
        </button>
        <button type="button" class="icon-button toast-item__close" aria-label="关闭提示" @click="dismiss(item.id)">
          <AppIcon name="close" size="xs" />
        </button>
      </div>
    </TransitionGroup>
  </div>
</template>
